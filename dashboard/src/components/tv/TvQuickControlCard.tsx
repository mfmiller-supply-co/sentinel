import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Flag, Moon, RotateCcw, ShieldOff, Tv } from "lucide-react";
import { tvApi, type TvRoomSummary } from "../../api/tvApi";
import { Badge, Button } from "../ui";
import { toast } from "../../store/toastStore";

function stateBadgeTone(state: TvRoomSummary["active_state"]): "ok" | "warn" | "info" | "neutral" {
    switch (state) {
        case "commercial_active":
            return "warn";
        case "program_active":
            return "ok";
        case "dormant":
            return "neutral";
        default:
            return "info";
    }
}

function formatStateLabel(room: TvRoomSummary): string {
    if (room.dormant_reason) {
        return `Snoozed / Bypass`;
    }
    switch (room.active_state) {
        case "commercial_active":
            return "Commercial Active";
        case "commercial_candidate":
            return "Checking Ad…";
        case "program_return_candidate":
            return "Returning to TV…";
        case "program_active":
            return "Armed · Watching";
        default:
            return "Dormant";
    }
}

/**
 * Mobile & Desktop 1-tap Sentinel TV Control Card for `/home` and `/overview`.
 * Shows active room, detected show, active profile, and instant Return / Mark Ad / Not an Ad / Snooze 2h.
 */
export function TvQuickControlCard() {
    const queryClient = useQueryClient();
    const { data: rooms = [] } = useQuery({
        queryKey: ["tv-rooms"],
        queryFn: tvApi.listRooms,
        refetchInterval: 10_000,
    });
    const [selectedSlug, setSelectedSlug] = useState<string>("");

    const activeRoom =
        rooms.find((r) => r.room_slug === selectedSlug) ??
        rooms.find((r) => r.active_state === "commercial_active") ??
        rooms[0] ??
        null;

    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: ["tv-rooms"] });
    };

    const returnMut = useMutation({
        mutationFn: (slug: string) => tvApi.returnToTv(slug),
        onSuccess: () => {
            toast.ok("Returned TV to HDMI 1");
            refresh();
        },
        onError: () => toast.err("Failed to return TV"),
    });

    const markAdMut = useMutation({
        mutationFn: (slug: string) => tvApi.markCommercial(slug, 5),
        onSuccess: () => {
            toast.ok("Learned last 5s as commercial across all TVs");
            refresh();
        },
        onError: () => toast.err("Failed to mark commercial"),
    });

    const falsePosMut = useMutation({
        mutationFn: (slug: string) => tvApi.markFalsePositive(slug),
        onSuccess: () => {
            toast.ok("Marked Not an Ad and returned to TV");
            refresh();
        },
        onError: () => toast.err("Failed to clear false positive"),
    });

    const snoozeMut = useMutation({
        mutationFn: (slug: string) => tvApi.snoozeRoom(slug, 120),
        onSuccess: () => {
            toast.ok("Snoozed TV intermission for 2 hours");
            refresh();
        },
        onError: () => toast.err("Failed to snooze room"),
    });

    if (!activeRoom) {
        return null;
    }

    const busy = returnMut.isPending || markAdMut.isPending || falsePosMut.isPending || snoozeMut.isPending;

    return (
        <div className="sentinel-surface-card space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Tv className="h-4 w-4" />
                    </span>
                    <div>
                        <div className="flex items-center gap-2">
                            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                {activeRoom.display_name}
                            </h3>
                            <Badge tone={stateBadgeTone(activeRoom.active_state)}>
                                {formatStateLabel(activeRoom)}
                            </Badge>
                        </div>
                        <p className="text-[12px] text-[var(--text-muted)]">
                            {activeRoom.detected_program ? `${activeRoom.detected_program.title} · ` : ""}
                            {activeRoom.active_profile?.name ?? "Calm Ambient House"}
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    {rooms.length > 1 && (
                        <select
                            aria-label="Select TV room"
                            value={activeRoom.room_slug}
                            onChange={(e) => setSelectedSlug(e.target.value)}
                            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                        >
                            {rooms.map((r) => (
                                <option key={r.room_slug} value={r.room_slug}>
                                    {r.display_name}
                                </option>
                            ))}
                        </select>
                    )}
                    <a
                        href="/tv"
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                        TV App
                    </a>
                    <a
                        href={`/tv/${encodeURIComponent(activeRoom.room_slug)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                        4K Canvas
                        <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Button
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => returnMut.mutate(activeRoom.room_slug)}
                >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Return to TV
                </Button>
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => markAdMut.mutate(activeRoom.room_slug)}
                >
                    <Flag className="h-3.5 w-3.5" />
                    Mark Ad (Last 5s)
                </Button>
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => falsePosMut.mutate(activeRoom.room_slug)}
                >
                    <ShieldOff className="h-3.5 w-3.5" />
                    Not an Ad
                </Button>
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => snoozeMut.mutate(activeRoom.room_slug)}
                >
                    <Moon className="h-3.5 w-3.5" />
                    Snooze 2h
                </Button>
            </div>
        </div>
    );
}
