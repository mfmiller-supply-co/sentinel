import { ExternalLink, Flag, Moon, Play, RotateCcw, Tv } from "lucide-react";
import type { TvRoomSummary, TvShowProfile } from "../../api/tvApi";

interface TvNowPlayingHeroProps {
    rooms: TvRoomSummary[];
    activeRoom: TvRoomSummary;
    profiles: TvShowProfile[];
    busy: boolean;
    onSelectRoom: (slug: string) => void;
    onChangeProfile: (profileId: string) => void;
    onReturnToTv: () => void;
    onMarkMissedAd: () => void;
    onToggleSnooze: () => void;
}

function humanStateLabel(room: TvRoomSummary): { label: string; tone: "accent" | "warm" | "muted" } {
    if (!room.connected) {
        return { label: "Offline", tone: "muted" };
    }
    if (room.dormant_reason) {
        return { label: "Snoozed", tone: "muted" };
    }
    switch (room.active_state) {
        case "commercial_active":
            return { label: "Commercial Break", tone: "warm" };
        case "commercial_candidate":
            return { label: "Checking Break…", tone: "warm" };
        case "program_return_candidate":
            return { label: "Returning to Show…", tone: "accent" };
        case "program_active":
            return { label: "Watching Live", tone: "accent" };
        default:
            return { label: "Standby", tone: "muted" };
    }
}

export function TvNowPlayingHero({
    rooms,
    activeRoom,
    profiles,
    busy,
    onSelectRoom,
    onChangeProfile,
    onReturnToTv,
    onMarkMissedAd,
    onToggleSnooze,
}: TvNowPlayingHeroProps) {
    const state = humanStateLabel(activeRoom);
    const isSnoozed = Boolean(activeRoom.dormant_reason);
    const isCommercial = activeRoom.active_state === "commercial_active";

    return (
        <section className="sentinel-tv-card space-y-5 p-5 sm:p-6">
            {rooms.length > 1 && (
                <div className="flex flex-wrap gap-2" role="tablist" aria-label="TV rooms">
                    {rooms.map((room) => {
                        const active = room.room_slug === activeRoom.room_slug;
                        return (
                            <button
                                key={room.room_slug}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                onClick={() => onSelectRoom(room.room_slug)}
                                className="rounded-full px-3.5 py-1.5 text-sm font-medium transition"
                                style={{
                                    backgroundColor: active
                                        ? "var(--tv-accent-soft)"
                                        : "var(--tv-surface-subtle)",
                                    color: active ? "var(--tv-accent)" : "var(--tv-ink-secondary)",
                                    border: `1px solid ${active ? "var(--tv-accent-border)" : "var(--tv-border)"}`,
                                }}
                            >
                                {room.display_name}
                            </button>
                        );
                    })}
                </div>
            )}

            <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <span
                            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
                            style={{
                                backgroundColor:
                                    state.tone === "warm"
                                        ? "var(--tv-warm-soft)"
                                        : state.tone === "accent"
                                          ? "var(--tv-accent-soft)"
                                          : "var(--tv-surface-subtle)",
                                color:
                                    state.tone === "warm"
                                        ? "var(--tv-warm)"
                                        : state.tone === "accent"
                                          ? "var(--tv-accent)"
                                          : "var(--tv-ink-secondary)",
                            }}
                        >
                            <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{
                                    backgroundColor:
                                        state.tone === "warm"
                                            ? "var(--tv-warm)"
                                            : state.tone === "accent"
                                              ? "var(--tv-accent)"
                                              : "var(--tv-ink-muted)",
                                }}
                            />
                            {state.label}
                        </span>
                        <span className="text-xs font-medium text-[var(--tv-ink-muted)]">
                            {activeRoom.display_name}
                        </span>
                    </div>

                    <h1 className="text-2xl font-semibold tracking-tight text-[var(--tv-ink)] sm:text-3xl">
                        {activeRoom.detected_program?.title ?? "Ready for live TV"}
                    </h1>

                    <p className="text-sm text-[var(--tv-ink-secondary)]">
                        {activeRoom.detected_program?.network
                            ? `${activeRoom.detected_program.network} · `
                            : ""}
                        {activeRoom.active_profile?.name ?? "Calm Ambient House"}
                    </p>
                </div>

                <a
                    href={`/tv/${encodeURIComponent(activeRoom.room_slug)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--tv-border-strong)] bg-[var(--tv-surface-subtle)] px-3.5 text-sm font-medium text-[var(--tv-ink-secondary)] transition hover:text-[var(--tv-ink)]"
                >
                    <Tv className="h-4 w-4" />
                    4K Screen
                    <ExternalLink className="h-3.5 w-3.5" />
                </a>
            </div>

            {profiles.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--tv-border)] bg-[var(--tv-surface-subtle)] px-4 py-3">
                    <label
                        htmlFor="tv-companion-profile"
                        className="text-sm font-medium text-[var(--tv-ink-secondary)]"
                    >
                        Intermission Mode
                    </label>
                    <select
                        id="tv-companion-profile"
                        value={activeRoom.active_profile?.id ?? ""}
                        disabled={busy}
                        onChange={(e) => {
                            if (e.target.value) {
                                onChangeProfile(e.target.value);
                            }
                        }}
                        className="h-9 rounded-xl border border-[var(--tv-border-strong)] bg-[var(--tv-bg)] px-3 text-sm font-medium text-[var(--tv-ink)]"
                    >
                        {profiles.map((prof) => (
                            <option key={prof.id} value={prof.id}>
                                {prof.name}
                            </option>
                        ))}
                    </select>
                </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <button
                    type="button"
                    disabled={busy}
                    onClick={onReturnToTv}
                    className="inline-flex h-12 items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold transition disabled:opacity-50"
                    style={{
                        backgroundColor: isCommercial ? "var(--tv-accent)" : "var(--tv-accent-soft)",
                        color: isCommercial ? "var(--tv-bg)" : "var(--tv-accent)",
                        border: "1px solid var(--tv-accent-border)",
                    }}
                >
                    <RotateCcw className="h-4 w-4" />
                    Back to TV
                </button>

                <button
                    type="button"
                    disabled={busy}
                    onClick={onMarkMissedAd}
                    className="inline-flex h-12 items-center justify-center gap-2 rounded-2xl border border-[var(--tv-border-strong)] bg-[var(--tv-surface-subtle)] px-4 text-sm font-medium text-[var(--tv-ink)] transition hover:border-[var(--tv-warm)] disabled:opacity-50"
                >
                    <Flag className="h-4 w-4 text-[var(--tv-warm)]" />
                    Missed Ad (Last 5s)
                </button>

                <button
                    type="button"
                    disabled={busy}
                    onClick={onToggleSnooze}
                    className="inline-flex h-12 items-center justify-center gap-2 rounded-2xl border border-[var(--tv-border-strong)] bg-[var(--tv-surface-subtle)] px-4 text-sm font-medium text-[var(--tv-ink)] transition hover:border-[var(--tv-accent-secondary)] disabled:opacity-50"
                >
                    {isSnoozed ? (
                        <>
                            <Play className="h-4 w-4 text-[var(--tv-accent)]" />
                            Resume Auto-Switch
                        </>
                    ) : (
                        <>
                            <Moon className="h-4 w-4 text-[var(--tv-accent-secondary)]" />
                            Snooze 2 Hours
                        </>
                    )}
                </button>
            </div>
        </section>
    );
}
