import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Lock, SlidersHorizontal, Tv } from "lucide-react";
import { tvApi, type TvFeedbackVerdict, type TvIntermissionLayout } from "../api/tvApi";
import { TvAmbientBackdrop, type TvAmbientMood } from "../components/tv/TvAmbientBackdrop";
import { TvNowPlayingHero } from "../components/tv/TvNowPlayingHero";
import { TvPrecisionPanel } from "../components/tv/TvPrecisionPanel";
import { TvSwitchHistoryFeed } from "../components/tv/TvSwitchHistoryFeed";
import { toast } from "../store/toastStore";
import "../theme/tvCanvas.css";

type CompanionTab = "live" | "training";

function moodFromLayout(layout: TvIntermissionLayout | undefined): TvAmbientMood {
    if (layout === "golf_leaderboard") return "golf";
    if (layout === "sports_gamecast" || layout === "multi_league_ticker") return "sports";
    return "ambient";
}

function isAuthError(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const rec = err as { status?: number; message?: string };
    return (
        rec.status === 401 ||
        rec.status === 403 ||
        (typeof rec.message === "string" &&
            (rec.message.includes("401") || rec.message.includes("Unauthorized")))
    );
}

/**
 * Dedicated standalone `/tv` PWA companion app.
 * Opens fast from an iOS/Android Home Screen icon with zero Sentinel sidebar chrome:
 * live room status, what you're watching, recent switches with 1-tap 👍/👎 training, and precision stats.
 */
export function TvCompanionAppPage() {
    const queryClient = useQueryClient();
    const rootRef = useRef<HTMLDivElement | null>(null);
    const [tab, setTab] = useState<CompanionTab>("live");
    const [selectedSlug, setSelectedSlug] = useState<string>("");
    const [ratingEventId, setRatingEventId] = useState<string | null>(null);

    // Swap PWA manifest & page title so "Add to Home Screen" on /tv installs Sentinel TV as its own app
    useEffect(() => {
        const prevTitle = document.title;
        document.title = "Sentinel TV";

        const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
        const prevManifest = manifestLink?.getAttribute("href") ?? null;
        if (manifestLink) {
            manifestLink.setAttribute("href", "/tv-manifest.webmanifest");
        }

        const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
        const prevTheme = themeMeta?.getAttribute("content") ?? null;
        const computedBg = rootRef.current
            ? getComputedStyle(rootRef.current).getPropertyValue("--tv-bg").trim()
            : "";
        if (themeMeta && computedBg) {
            themeMeta.setAttribute("content", computedBg);
        }

        return () => {
            document.title = prevTitle;
            if (manifestLink && prevManifest) {
                manifestLink.setAttribute("href", prevManifest);
            }
            if (themeMeta && prevTheme) {
                themeMeta.setAttribute("content", prevTheme);
            }
        };
    }, []);

    const roomsQuery = useQuery({
        queryKey: ["tv-rooms"],
        queryFn: tvApi.listRooms,
        refetchInterval: 6_000,
        retry: false,
    });

    const profilesQuery = useQuery({
        queryKey: ["tv-profiles"],
        queryFn: tvApi.listProfiles,
        enabled: roomsQuery.isSuccess,
        retry: false,
    });

    const rooms = roomsQuery.data ?? [];
    const activeRoom =
        rooms.find((r) => r.room_slug === selectedSlug) ??
        rooms.find((r) => r.active_state === "commercial_active") ??
        rooms[0] ??
        null;
    const activeSlug = activeRoom?.room_slug ?? "";

    const activityQuery = useQuery({
        queryKey: ["tv-activity", activeSlug],
        queryFn: () => tvApi.listActivity(activeSlug || undefined, 40),
        enabled: Boolean(activeSlug),
        refetchInterval: 8_000,
    });

    const trainingQuery = useQuery({
        queryKey: ["tv-training", activeSlug],
        queryFn: () => tvApi.getTrainingSummary(activeSlug),
        enabled: Boolean(activeSlug),
        refetchInterval: 15_000,
    });

    const refreshAll = () => {
        void queryClient.invalidateQueries({ queryKey: ["tv-rooms"] });
        void queryClient.invalidateQueries({ queryKey: ["tv-activity", activeSlug] });
        void queryClient.invalidateQueries({ queryKey: ["tv-training", activeSlug] });
    };

    const returnMut = useMutation({
        mutationFn: (slug: string) => tvApi.returnToTv(slug),
        onSuccess: () => {
            toast.ok("Returned to TV");
            refreshAll();
        },
        onError: () => toast.err("Could not switch TV back"),
    });

    const missedAdMut = useMutation({
        mutationFn: (slug: string) => tvApi.markCommercial(slug, 5),
        onSuccess: () => {
            toast.ok("Saved last 5s as a commercial across your TVs");
            refreshAll();
        },
        onError: () => toast.err("Could not learn ad snippet"),
    });

    const snoozeMut = useMutation({
        mutationFn: ({ slug, snoozed }: { slug: string; snoozed: boolean }) =>
            snoozed ? tvApi.clearSnooze(slug) : tvApi.snoozeRoom(slug, 120),
        onSuccess: (_data, vars) => {
            toast.ok(vars.snoozed ? "Auto-switching resumed" : "Snoozed for 2 hours");
            refreshAll();
        },
        onError: () => toast.err("Could not update snooze"),
    });

    const profileMut = useMutation({
        mutationFn: ({ slug, profileId }: { slug: string; profileId: string }) =>
            tvApi.assignProfile(slug, profileId),
        onSuccess: (prof) => {
            toast.ok(`Mode set to ${prof.name}`);
            refreshAll();
        },
        onError: () => toast.err("Could not change intermission mode"),
    });

    const rateMut = useMutation({
        mutationFn: ({ eventId, verdict }: { eventId: string; verdict: TvFeedbackVerdict }) => {
            setRatingEventId(eventId);
            return tvApi.rateSwitchEvent(eventId, verdict);
        },
        onSuccess: (summary, vars) => {
            queryClient.setQueryData(["tv-training", activeSlug], summary);
            void queryClient.invalidateQueries({ queryKey: ["tv-activity", activeSlug] });
            void queryClient.invalidateQueries({ queryKey: ["tv-rooms"] });
            toast.ok(
                vars.verdict === "thumbs_up"
                    ? "Saved — detector reinforced"
                    : "Saved — detector tightened against false switches",
            );
        },
        onError: () => toast.err("Could not save feedback"),
        onSettled: () => setRatingEventId(null),
    });

    const resetModelMut = useMutation({
        mutationFn: (slug: string) => tvApi.resetTrainingModel(slug),
        onSuccess: (summary) => {
            queryClient.setQueryData(["tv-training", activeSlug], summary);
            toast.ok("Model reset to baseline");
        },
        onError: () => toast.err("Could not reset model"),
    });

    const mood = moodFromLayout(activeRoom?.active_profile?.intermission_layout);
    const controlsBusy =
        returnMut.isPending || missedAdMut.isPending || snoozeMut.isPending || profileMut.isPending;

    return (
        <div
            ref={rootRef}
            className="sentinel-tv-studio relative flex min-h-screen flex-col overflow-x-hidden"
            data-tv-mood={mood}
        >
            <TvAmbientBackdrop mood={mood} />

            <header className="relative z-10 mx-auto flex w-full max-w-3xl items-center justify-between px-4 pb-3 pt-5 sm:px-6">
                <div className="flex items-center gap-2.5">
                    <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[var(--tv-accent-soft)] text-[var(--tv-accent)]">
                        <Tv className="h-4 w-4" />
                    </span>
                    <div>
                        <span className="text-base font-semibold tracking-tight text-[var(--tv-ink)]">
                            Sentinel TV
                        </span>
                        <p className="text-xs text-[var(--tv-ink-muted)]">Live Companion &amp; Training</p>
                    </div>
                </div>

                <a
                    href="/"
                    className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--tv-border-strong)] bg-[var(--tv-surface)] px-3.5 text-xs font-medium text-[var(--tv-ink-secondary)] transition hover:text-[var(--tv-ink)]"
                >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Sentinel
                </a>
            </header>

            <main className="relative z-10 mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 pb-10 pt-2 sm:px-6">
                {roomsQuery.isError && isAuthError(roomsQuery.error) ? (
                    <section className="sentinel-tv-card mx-auto mt-10 max-w-md space-y-4 p-8 text-center">
                        <Lock className="mx-auto h-9 w-9 text-[var(--tv-warm)]" />
                        <h1 className="text-xl font-semibold text-[var(--tv-ink)]">
                            Sign in to control your TVs
                        </h1>
                        <p className="text-sm text-[var(--tv-ink-secondary)]">
                            Sign in once with your Sentinel Passkey to rate commercial switches and control
                            rooms from your phone.
                        </p>
                        <a
                            href="/"
                            className="inline-flex h-11 items-center justify-center rounded-2xl bg-[var(--tv-accent)] px-6 text-sm font-semibold text-[var(--tv-bg)]"
                        >
                            Sign in with Sentinel
                        </a>
                    </section>
                ) : roomsQuery.isLoading ? (
                    <section className="sentinel-tv-card p-8 text-center text-sm text-[var(--tv-ink-muted)]">
                        Connecting to your TVs…
                    </section>
                ) : !activeRoom ? (
                    <section className="sentinel-tv-card mx-auto mt-8 max-w-lg space-y-3 p-8 text-center">
                        <Tv className="mx-auto h-9 w-9 text-[var(--tv-accent)]" />
                        <h1 className="text-xl font-semibold text-[var(--tv-ink)]">
                            No TV nodes connected yet
                        </h1>
                        <p className="text-sm text-[var(--tv-ink-secondary)]">
                            Once a TV sensor node connects to Sentinel, your active show, switch history, and
                            thumbs-up / thumbs-down training controls appear here automatically.
                        </p>
                    </section>
                ) : (
                    <>
                        <div
                            className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--tv-border)] bg-[var(--tv-surface)] p-1.5"
                            role="tablist"
                            aria-label="Sentinel TV views"
                        >
                            <button
                                type="button"
                                role="tab"
                                aria-selected={tab === "live"}
                                onClick={() => setTab("live")}
                                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl text-sm font-semibold transition"
                                style={{
                                    backgroundColor:
                                        tab === "live" ? "var(--tv-surface-subtle)" : "transparent",
                                    color: tab === "live" ? "var(--tv-ink)" : "var(--tv-ink-secondary)",
                                }}
                            >
                                <Tv className="h-4 w-4" />
                                Live &amp; Switches
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={tab === "training"}
                                onClick={() => setTab("training")}
                                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl text-sm font-semibold transition"
                                style={{
                                    backgroundColor:
                                        tab === "training" ? "var(--tv-surface-subtle)" : "transparent",
                                    color: tab === "training" ? "var(--tv-ink)" : "var(--tv-ink-secondary)",
                                }}
                            >
                                <SlidersHorizontal className="h-4 w-4" />
                                Precision &amp; Learning
                            </button>
                        </div>

                        {tab === "live" ? (
                            <>
                                <TvNowPlayingHero
                                    rooms={rooms}
                                    activeRoom={activeRoom}
                                    profiles={profilesQuery.data ?? []}
                                    busy={controlsBusy}
                                    onSelectRoom={setSelectedSlug}
                                    onChangeProfile={(profileId) =>
                                        profileMut.mutate({ slug: activeRoom.room_slug, profileId })
                                    }
                                    onReturnToTv={() => returnMut.mutate(activeRoom.room_slug)}
                                    onMarkMissedAd={() => missedAdMut.mutate(activeRoom.room_slug)}
                                    onToggleSnooze={() =>
                                        snoozeMut.mutate({
                                            slug: activeRoom.room_slug,
                                            snoozed: Boolean(activeRoom.dormant_reason),
                                        })
                                    }
                                />

                                <TvSwitchHistoryFeed
                                    items={activityQuery.data ?? []}
                                    isLoading={activityQuery.isLoading}
                                    ratingEventId={ratingEventId}
                                    onRate={(eventId, verdict) => rateMut.mutate({ eventId, verdict })}
                                />
                            </>
                        ) : (
                            <TvPrecisionPanel
                                summary={trainingQuery.data ?? null}
                                isLoading={trainingQuery.isLoading}
                                resetting={resetModelMut.isPending}
                                onResetModel={() => resetModelMut.mutate(activeRoom.room_slug)}
                            />
                        )}
                    </>
                )}
            </main>
        </div>
    );
}
