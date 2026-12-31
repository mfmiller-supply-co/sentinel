import { CheckCircle2, Clock, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import type { TvFeedbackVerdict, TvSwitchActivityItem } from "../../api/tvApi";

interface TvSwitchHistoryFeedProps {
    items: TvSwitchActivityItem[];
    isLoading: boolean;
    ratingEventId: string | null;
    onRate: (eventId: string, verdict: TvFeedbackVerdict) => void;
}

function formatDuration(secs: number | null): string | null {
    if (secs === null || secs <= 0) return null;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return mins > 0 ? `${mins}m ${String(rem).padStart(2, "0")}s` : `${rem}s`;
}

function formatClockTime(iso: string): string {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return "";
    return parsed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function TvSwitchHistoryFeed({ items, isLoading, ratingEventId, onRate }: TvSwitchHistoryFeedProps) {
    return (
        <section className="sentinel-tv-card space-y-4 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h2 className="text-lg font-semibold text-[var(--tv-ink)]">Recent Switches</h2>
                    <p className="text-sm text-[var(--tv-ink-secondary)]">
                        Tap thumbs up or down to sharpen commercial detection over time.
                    </p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--tv-surface-subtle)] px-3 py-1 text-xs font-medium text-[var(--tv-ink-secondary)]">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--tv-accent)]" />
                    Trains live on-device
                </span>
            </div>

            {isLoading ? (
                <div className="rounded-2xl border border-[var(--tv-border)] bg-[var(--tv-surface-subtle)] p-6 text-center text-sm text-[var(--tv-ink-muted)]">
                    Loading recent TV activity…
                </div>
            ) : items.length === 0 ? (
                <div className="rounded-2xl border border-[var(--tv-border)] bg-[var(--tv-surface-subtle)] p-6 text-center">
                    <p className="text-sm font-medium text-[var(--tv-ink)]">No switches recorded yet</p>
                    <p className="mt-1 text-xs text-[var(--tv-ink-muted)]">
                        Once your TV starts catching commercials, every break will appear here for quick
                        thumbs-up or thumbs-down training.
                    </p>
                </div>
            ) : (
                <ul className="space-y-2.5">
                    {items.map((item) => {
                        const dur = formatDuration(item.duration_secs);
                        const isBusy = ratingEventId === item.event_id;
                        const isUp = item.verdict === "thumbs_up";
                        const isDown = item.verdict === "thumbs_down";

                        return (
                            <li
                                key={item.event_id}
                                className="sentinel-tv-card-subtle flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                            >
                                <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="truncate text-[15px] font-semibold text-[var(--tv-ink)]">
                                            {item.program_title ?? item.room_name}
                                        </span>
                                        {dur && (
                                            <span className="rounded-full bg-[var(--tv-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--tv-accent)]">
                                                {dur}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--tv-ink-secondary)]">
                                        <span>{item.action_label}</span>
                                        <span aria-hidden="true">·</span>
                                        <span className="inline-flex items-center gap-1 text-[var(--tv-ink-muted)]">
                                            <Clock className="h-3 w-3" />
                                            {formatClockTime(item.occurred_at)}
                                        </span>
                                        {item.verdict && (
                                            <>
                                                <span aria-hidden="true">·</span>
                                                <span
                                                    className="inline-flex items-center gap-1 font-medium"
                                                    style={{
                                                        color: isDown
                                                            ? "var(--tv-danger)"
                                                            : "var(--tv-accent)",
                                                    }}
                                                >
                                                    <CheckCircle2 className="h-3 w-3" />
                                                    {isDown ? "Marked wrong switch" : "Confirmed good"}
                                                </span>
                                            </>
                                        )}
                                    </div>
                                </div>

                                {item.rateable && (
                                    <div className="flex shrink-0 items-center gap-2">
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            aria-label={`Thumbs up for ${item.program_title ?? item.action_label}`}
                                            aria-pressed={isUp}
                                            onClick={() => onRate(item.event_id, "thumbs_up")}
                                            className="inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-sm font-medium transition disabled:opacity-50"
                                            style={{
                                                backgroundColor: isUp
                                                    ? "var(--tv-accent-soft)"
                                                    : "var(--tv-bg)",
                                                color: isUp ? "var(--tv-accent)" : "var(--tv-ink-secondary)",
                                                border: `1px solid ${isUp ? "var(--tv-accent-border)" : "var(--tv-border-strong)"}`,
                                            }}
                                        >
                                            <ThumbsUp className="h-4 w-4" />
                                            <span>Good</span>
                                        </button>

                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            aria-label={`Thumbs down for ${item.program_title ?? item.action_label}`}
                                            aria-pressed={isDown}
                                            onClick={() => onRate(item.event_id, "thumbs_down")}
                                            className="inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-sm font-medium transition disabled:opacity-50"
                                            style={{
                                                backgroundColor: isDown
                                                    ? "var(--tv-danger-soft)"
                                                    : "var(--tv-bg)",
                                                color: isDown
                                                    ? "var(--tv-danger)"
                                                    : "var(--tv-ink-secondary)",
                                                border: `1px solid ${isDown ? "var(--tv-danger-border)" : "var(--tv-border-strong)"}`,
                                            }}
                                        >
                                            <ThumbsDown className="h-4 w-4" />
                                            <span>Wrong</span>
                                        </button>
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
