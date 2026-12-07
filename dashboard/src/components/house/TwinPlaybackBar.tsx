import { useState } from "react";
import { Pause, Play, Radio, SkipBack, SkipForward, Sun, Video } from "lucide-react";
import type { TwinLiveCameraDetection } from "./twinCameraPresence";

export type TwinReplayRangeHours = 1 | 6 | 24;
export type TwinReplaySpeed = 1 | 5 | 20 | 60;

const SPEEDS: readonly TwinReplaySpeed[] = [1, 5, 20, 60];
const RANGES: readonly TwinReplayRangeHours[] = [1, 6, 24];

function formatReplayClock(ms: number): string {
    const d = new Date(ms);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

export function TwinPlaybackBar({
    windowStartMs,
    windowEndMs,
    cursorMs,
    rangeHours,
    isPlaying,
    speed,
    syncSky,
    timeline,
    activeDetections = [],
    activeCount,
    fullscreen = false,
    onCursorChange,
    onTogglePlay,
    onSpeedChange,
    onRangeChange,
    onToggleSyncSky,
    onJumpPrev,
    onJumpNext,
    onSelectCamera,
    onExitReplay,
}: {
    windowStartMs: number;
    windowEndMs: number;
    cursorMs: number;
    rangeHours: TwinReplayRangeHours;
    isPlaying: boolean;
    speed: TwinReplaySpeed;
    syncSky: boolean;
    timeline: ReadonlyArray<TwinLiveCameraDetection>;
    activeDetections?: ReadonlyArray<TwinLiveCameraDetection>;
    activeCount: number;
    fullscreen?: boolean;
    onCursorChange: (ms: number) => void;
    onTogglePlay: () => void;
    onSpeedChange: (speed: TwinReplaySpeed) => void;
    onRangeChange: (hours: TwinReplayRangeHours) => void;
    onToggleSyncSky: () => void;
    onJumpPrev: () => void;
    onJumpNext: () => void;
    onSelectCamera?: (resourceId: string) => void;
    onExitReplay: () => void;
}) {
    const [failedThumbIds, setFailedThumbIds] = useState<string[]>([]);
    const spanMs = Math.max(1000, windowEndMs - windowStartMs);
    const pct = Math.max(0, Math.min(100, ((cursorMs - windowStartMs) / spanMs) * 100));
    const featuredDet = activeDetections[0] ?? null;
    const thumbUrl = featuredDet
        ? featuredDet.protectEventId
            ? `/api/v1/resources/${encodeURIComponent(featuredDet.resourceId)}/events/${encodeURIComponent(featuredDet.protectEventId)}/thumbnail`
            : `/api/v1/resources/${encodeURIComponent(featuredDet.resourceId)}/camera/snapshot`
        : null;
    const showThumbImg = Boolean(featuredDet && thumbUrl && !failedThumbIds.includes(featuredDet.id));

    const cycleSpeed = () => {
        const idx = SPEEDS.indexOf(speed);
        const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
        onSpeedChange(next);
    };

    return (
        <div
            aria-label="3D Motion Playback"
            className={`pointer-events-none absolute inset-x-2.5 z-20 flex flex-col items-center gap-2 md:inset-x-6 ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:bottom-5"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:bottom-5"
            }`}
        >
            {/* Floating Event Snapshot Thumbnail Preview above scrubber when an event is active */}
            {featuredDet && (
                <button
                    type="button"
                    onClick={() => onSelectCamera?.(featuredDet.resourceId)}
                    className="sentinel-glass-sheet pointer-events-auto flex max-w-[260px] cursor-pointer items-center gap-2.5 overflow-hidden rounded-xl border border-[var(--border-strong)]/80 p-1.5 pr-3 text-left shadow-xl transition hover:border-[var(--accent)] active:scale-98"
                >
                    <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-canvas)]">
                        {showThumbImg && thumbUrl ? (
                            <img
                                src={thumbUrl}
                                alt={`${featuredDet.label} on ${featuredDet.cameraName}`}
                                onError={() =>
                                    setFailedThumbIds((prev) =>
                                        prev.includes(featuredDet.id) ? prev : [...prev, featuredDet.id],
                                    )
                                }
                                className="h-full w-full object-cover"
                            />
                        ) : (
                            <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                                <Video className="h-4 w-4" />
                            </div>
                        )}
                        <span
                            className="absolute bottom-1 left-1 h-2 w-2 rounded-full ring-1 ring-black/60"
                            style={{ backgroundColor: featuredDet.accentHex }}
                        />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                            {featuredDet.label} · {featuredDet.cameraName}
                        </div>
                        <div className="font-mono text-[10px] text-[var(--text-muted)]">
                            {formatReplayClock(featuredDet.timestampMs)}
                            {featuredDet.confidence ? ` · ${Math.round(featuredDet.confidence)}%` : ""}
                        </div>
                    </div>
                </button>
            )}

            <div className="sentinel-glass-sheet pointer-events-auto w-full max-w-[680px] space-y-2 rounded-2xl border border-[var(--border-strong)]/80 px-3.5 py-2.5 shadow-2xl">
                {/* Top Controls Row */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                        <button
                            type="button"
                            onClick={onJumpPrev}
                            disabled={timeline.length === 0}
                            aria-label="Previous detection event"
                            title="Previous event"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                        >
                            <SkipBack className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={onTogglePlay}
                            aria-label={isPlaying ? "Pause playback" : "Play motion replay"}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs transition hover:brightness-110 active:scale-95"
                        >
                            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        </button>
                        <button
                            type="button"
                            onClick={onJumpNext}
                            disabled={timeline.length === 0}
                            aria-label="Next detection event"
                            title="Next event"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                        >
                            <SkipForward className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={cycleSpeed}
                            title="Playback speed"
                            className="ml-0.5 inline-flex h-7 min-w-[38px] cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-1.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                        >
                            {speed}×
                        </button>
                    </div>

                    {/* Timestamp + Event Count */}
                    <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            {formatReplayClock(cursorMs)}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                            {activeCount > 0
                                ? `${activeCount} active`
                                : `${timeline.length} event${timeline.length === 1 ? "" : "s"}`}
                        </span>
                    </div>

                    {/* Range + Sky Sync + Return to Live */}
                    <div className="flex items-center gap-1">
                        <div className="hidden items-center rounded-lg bg-[var(--bg-subtle)]/70 p-0.5 sm:inline-flex">
                            {RANGES.map((h) => (
                                <button
                                    key={h}
                                    type="button"
                                    onClick={() => onRangeChange(h)}
                                    className={`h-6 cursor-pointer rounded-md px-2 text-[10.5px] font-semibold transition ${
                                        rangeHours === h
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {h}h
                                </button>
                            ))}
                        </div>
                        <button
                            type="button"
                            aria-pressed={syncSky}
                            onClick={onToggleSyncSky}
                            title="Sync 3D sun & sky lighting to replay timestamp"
                            className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[10.5px] font-semibold transition ${
                                syncSky
                                    ? "border-amber-400/60 bg-amber-500/15 text-amber-200"
                                    : "border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Sun className="h-3 w-3" />
                            <span className="hidden sm:inline">Sky</span>
                        </button>
                        <button
                            type="button"
                            onClick={onExitReplay}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-2.5 text-[10.5px] font-semibold text-emerald-300 transition hover:bg-emerald-500/25"
                        >
                            <Radio className="h-3 w-3" />
                            <span>Live</span>
                        </button>
                    </div>
                </div>

                {/* Scrubber Track with Color-Coded Event Ticks */}
                <div className="relative flex h-6 items-center">
                    <div className="pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                        <div
                            className="h-full rounded-full bg-[var(--accent)]/60"
                            style={{ width: `${pct}%` }}
                        />
                    </div>
                    {/* Event ticks */}
                    <div className="pointer-events-none absolute inset-x-0 top-1/2 h-4 -translate-y-1/2">
                        {timeline.map((ev) => {
                            const leftPct = Math.max(
                                0,
                                Math.min(100, ((ev.timestampMs - windowStartMs) / spanMs) * 100),
                            );
                            return (
                                <span
                                    key={ev.id}
                                    style={{ left: `${leftPct}%`, backgroundColor: ev.accentHex }}
                                    className="absolute top-1/2 h-3.5 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-90 shadow-xs"
                                />
                            );
                        })}
                    </div>
                    <input
                        type="range"
                        aria-label="Scrub motion replay timeline"
                        min={windowStartMs}
                        max={windowEndMs}
                        step={1000}
                        value={Math.max(windowStartMs, Math.min(windowEndMs, Math.round(cursorMs)))}
                        onChange={(e) => onCursorChange(Number(e.target.value))}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                    {/* Visible Thumb Indicator */}
                    <span
                        aria-hidden="true"
                        style={{ left: `${pct}%` }}
                        className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[var(--accent)] shadow-md"
                    />
                </div>
            </div>
        </div>
    );
}
