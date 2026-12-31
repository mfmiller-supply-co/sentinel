import { RotateCcw, Sparkles } from "lucide-react";
import type { TvTrainingSummary } from "../../api/tvApi";

interface TvPrecisionPanelProps {
    summary: TvTrainingSummary | null;
    isLoading: boolean;
    resetting: boolean;
    onResetModel: () => void;
}

function formatSavedTime(totalSecs: number): string {
    if (totalSecs <= 0) return "0m";
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    if (mins === 0) return `${secs}s`;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function TvPrecisionPanel({ summary, isLoading, resetting, onResetModel }: TvPrecisionPanelProps) {
    if (isLoading && !summary) {
        return (
            <section className="sentinel-tv-card p-6 text-center text-sm text-[var(--tv-ink-muted)]">
                Loading precision model…
            </section>
        );
    }

    if (!summary) {
        return null;
    }

    const precisionLabel = summary.precision_pct !== null ? `${Math.round(summary.precision_pct)}%` : "New";

    return (
        <div className="space-y-4">
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="sentinel-tv-card p-4">
                    <p className="text-xs font-medium text-[var(--tv-ink-muted)]">Precision</p>
                    <p className="mt-1.5 text-2xl font-semibold text-[var(--tv-accent)]">{precisionLabel}</p>
                    <p className="mt-1 text-xs text-[var(--tv-ink-secondary)]">
                        {summary.model.true_positives} good · {summary.model.false_positives} wrong
                    </p>
                </div>

                <div className="sentinel-tv-card p-4">
                    <p className="text-xs font-medium text-[var(--tv-ink-muted)]">Ads Skipped Today</p>
                    <p className="mt-1.5 text-2xl font-semibold text-[var(--tv-ink)]">
                        {formatSavedTime(summary.ad_seconds_saved_today)}
                    </p>
                    <p className="mt-1 text-xs text-[var(--tv-ink-secondary)]">
                        {summary.switches_today} switches today
                    </p>
                </div>

                <div className="sentinel-tv-card p-4">
                    <p className="text-xs font-medium text-[var(--tv-ink-muted)]">Rated Switches</p>
                    <p className="mt-1.5 text-2xl font-semibold text-[var(--tv-ink)]">
                        {summary.total_rated}
                    </p>
                    <p className="mt-1 text-xs text-[var(--tv-ink-secondary)]">
                        {summary.total_rated >= 3 ? "Custom model active" : "Needs 3 taps to personalize"}
                    </p>
                </div>

                <div className="sentinel-tv-card p-4">
                    <p className="text-xs font-medium text-[var(--tv-ink-muted)]">Learned Ads</p>
                    <p className="mt-1.5 text-2xl font-semibold text-[var(--tv-ink)]">
                        {summary.learned_fingerprints_count}
                    </p>
                    <p className="mt-1 text-xs text-[var(--tv-ink-secondary)]">Shared across all TVs</p>
                </div>
            </section>

            <section className="sentinel-tv-card space-y-4 p-5 sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2">
                            <Sparkles className="h-4 w-4 text-[var(--tv-accent)]" />
                            <h2 className="text-lg font-semibold text-[var(--tv-ink)]">Signal Sensitivity</h2>
                        </div>
                        <p className="mt-0.5 text-sm text-[var(--tv-ink-secondary)]">
                            Every thumbs-up or thumbs-down tunes how much weight your TV gives each audio cue.
                        </p>
                    </div>

                    <button
                        type="button"
                        disabled={resetting}
                        onClick={onResetModel}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--tv-border-strong)] bg-[var(--tv-surface-subtle)] px-3 text-xs font-medium text-[var(--tv-ink-secondary)] transition hover:text-[var(--tv-ink)] disabled:opacity-50"
                    >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reset Model
                    </button>
                </div>

                <div className="space-y-3">
                    {summary.signals.map((sig) => {
                        const pct = Math.max(4, Math.min(100, Math.round(sig.importance_pct)));
                        return (
                            <div key={sig.label} className="space-y-1.5">
                                <div className="flex items-center justify-between text-sm">
                                    <span className="font-medium text-[var(--tv-ink)]">{sig.label}</span>
                                    <span className="text-xs font-medium text-[var(--tv-ink-secondary)]">
                                        {Math.round(sig.importance_pct)}%
                                    </span>
                                </div>
                                <div className="h-2 overflow-hidden rounded-full bg-[var(--tv-surface-subtle)]">
                                    <div
                                        className="h-full rounded-full transition-all duration-300"
                                        style={{
                                            width: `${pct}%`,
                                            backgroundColor:
                                                pct >= 75
                                                    ? "var(--tv-accent)"
                                                    : pct >= 40
                                                      ? "var(--tv-accent-secondary)"
                                                      : "var(--tv-ink-muted)",
                                        }}
                                    />
                                </div>
                            </div>
                        );
                    })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--tv-border)] pt-3 text-xs text-[var(--tv-ink-muted)]">
                    <span>
                        Model v{summary.model.version} · Trigger threshold{" "}
                        {Math.round(summary.model.enter_threshold * 100)}%
                    </span>
                    <span>Synced live to your TV node</span>
                </div>
            </section>
        </div>
    );
}
