import { useEffect, useRef, useState } from "react";
import { Clock, FastForward, Pause, Play, Rewind, SkipBack, SkipForward, X } from "lucide-react";
import type { Resource } from "../api/client";

function formatSyncClock(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
    });
}

function formatSyncDate(ms: number): string {
    return new Date(ms).toLocaleDateString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
    });
}

export function MultiCamSyncModal({
    cameras,
    onOpenCameraAt,
    onClose,
}: {
    cameras: Resource[];
    onOpenCameraAt: (cam: Resource, timestampMs: number) => void;
    onClose: () => void;
}) {
    const [windowHours, setWindowHours] = useState<number>(6);
    const [anchorNow] = useState<number>(() => Date.now());
    const windowStart = anchorNow - windowHours * 3_600 * 1000;
    const windowEnd = anchorNow;

    const [scrubTs, setScrubTs] = useState<number>(() => Date.now() - 120_000);
    const [commitTs, setCommitTs] = useState<number>(() => Date.now() - 120_000);
    const [playing, setPlaying] = useState(false);
    const [stepSpeed, setStepSpeed] = useState<number>(2);
    const debounceRef = useRef<number | null>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
            if (e.key === " ") {
                e.preventDefault();
                setPlaying((p) => !p);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    useEffect(() => {
        if (!playing) return;
        const id = window.setInterval(() => {
            setScrubTs((prev) => {
                const next = Math.min(windowEnd - 2_000, prev + stepSpeed * 1_000);
                setCommitTs(next);
                if (next >= windowEnd - 2_000) {
                    setPlaying(false);
                }
                return next;
            });
        }, 1_000);
        return () => window.clearInterval(id);
    }, [playing, stepSpeed, windowEnd]);

    useEffect(() => {
        return () => {
            if (debounceRef.current !== null) {
                window.clearTimeout(debounceRef.current);
            }
        };
    }, []);

    const jumpBy = (deltaMs: number) => {
        setPlaying(false);
        const next = Math.min(windowEnd - 2_000, Math.max(windowStart, scrubTs + deltaMs));
        setScrubTs(next);
        setCommitTs(next);
    };

    const handleSliderChange = (nextTs: number) => {
        setPlaying(false);
        setScrubTs(nextTs);
        if (debounceRef.current !== null) {
            window.clearTimeout(debounceRef.current);
        }
        debounceRef.current = window.setTimeout(() => {
            setCommitTs(nextTs);
        }, 120);
    };

    return (
        <div className="fixed inset-0 z-[72] flex h-[var(--app-height)] w-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
            {/* Top Bar */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/92 px-3 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5 backdrop-blur-xl sm:px-5">
                <div className="flex min-w-0 items-center gap-2.5">
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close synchronized timeline"
                        className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-5 w-5" />
                    </button>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold">
                            Synchronized Multi-Camera Timeline
                        </div>
                        <div className="flex items-center gap-1.5 font-mono text-[12px] text-[var(--accent)]">
                            <Clock className="h-3 w-3" />
                            <span>
                                {formatSyncDate(scrubTs)} · {formatSyncClock(scrubTs)}
                            </span>
                        </div>
                    </div>
                </div>

                <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 text-[11.5px]">
                    {[1, 6, 12, 24].map((hrs) => (
                        <button
                            key={hrs}
                            type="button"
                            onClick={() => {
                                setWindowHours(hrs);
                                const minStart = anchorNow - hrs * 3_600 * 1000;
                                if (scrubTs < minStart) {
                                    setScrubTs(minStart);
                                    setCommitTs(minStart);
                                }
                            }}
                            className={`cursor-pointer rounded-full px-2.5 py-1 font-mono font-semibold transition ${
                                windowHours === hrs
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {hrs}h
                        </button>
                    ))}
                </div>
            </div>

            {/* Synchronized Camera Grid */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
                <div className="mx-auto grid max-w-[1600px] grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-4">
                    {cameras.map((cam) => (
                        <button
                            key={cam.id}
                            type="button"
                            onClick={() => onOpenCameraAt(cam, commitTs)}
                            className="sentinel-surface-card group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl text-left transition hover:border-[var(--accent)]/65"
                        >
                            <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
                                <img
                                    src={`/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot-at?ts=${commitTs}`}
                                    alt={`${cam.name} at ${formatSyncClock(commitTs)}`}
                                    className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.015]"
                                />
                                <span className="sentinel-glass-bar pointer-events-none absolute right-2.5 bottom-2.5 rounded-full px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] opacity-90 transition group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)]">
                                    Play Clip →
                                </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-3.5 py-2">
                                <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                    {cam.name}
                                </span>
                                <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                                    {formatSyncClock(commitTs)}
                                </span>
                            </div>
                        </button>
                    ))}
                </div>
            </div>

            {/* Master Scrubber Dock */}
            <div className="shrink-0 space-y-2.5 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/95 px-4 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:px-6">
                <div className="mx-auto max-w-4xl space-y-2.5">
                    <input
                        type="range"
                        min={windowStart}
                        max={windowEnd - 2_000}
                        step={1_000}
                        value={Math.min(windowEnd - 2_000, Math.max(windowStart, scrubTs))}
                        onChange={(e) => handleSliderChange(Number(e.target.value))}
                        aria-label="Synchronized timeline scrubber"
                        className="w-full cursor-pointer accent-[var(--accent)]"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {formatSyncClock(windowStart)}
                        </span>

                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={() => jumpBy(-5 * 60_000)}
                                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                <Rewind className="h-3.5 w-3.5" />
                                5m
                            </button>
                            <button
                                type="button"
                                onClick={() => jumpBy(-30_000)}
                                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                <SkipBack className="h-3.5 w-3.5" />
                                30s
                            </button>
                            <button
                                type="button"
                                onClick={() => setPlaying((p) => !p)}
                                className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[12.5px] font-semibold text-[var(--accent-fg)] shadow-sm transition active:scale-95"
                            >
                                {playing ? (
                                    <>
                                        <Pause className="h-4 w-4" />
                                        Pause
                                    </>
                                ) : (
                                    <>
                                        <Play className="h-4 w-4 fill-current" />
                                        Step {stepSpeed}×
                                    </>
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={() => setStepSpeed((s) => (s === 1 ? 2 : s === 2 ? 5 : 1))}
                                title="Change step speed"
                                className="inline-flex h-9 cursor-pointer items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--accent)]"
                            >
                                {stepSpeed}×
                            </button>
                            <button
                                type="button"
                                onClick={() => jumpBy(30_000)}
                                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                30s
                                <SkipForward className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                onClick={() => jumpBy(5 * 60_000)}
                                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                5m
                                <FastForward className="h-3.5 w-3.5" />
                            </button>
                        </div>

                        <span className="font-mono text-[11px] text-[var(--text-muted)]">Now</span>
                    </div>
                </div>
            </div>
        </div>
    );
}
