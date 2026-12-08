import { useCallback, useRef, useState } from "react";
import {
    Bell,
    Camera,
    Car,
    Crosshair,
    Footprints,
    Package,
    Pause,
    PawPrint,
    Play,
    Radar,
    Radio,
    SkipBack,
    SkipForward,
    Sun,
    Video,
    Volume2,
    VolumeX,
    X,
} from "lucide-react";
import type { TwinDetectionKind, TwinLiveCameraDetection } from "./twinCameraPresence";

export type TwinReplayRangeHours = 1 | 6 | 24;
export type TwinReplaySpeed = 1 | 5 | 20 | 60;

const SPEEDS: readonly TwinReplaySpeed[] = [1, 5, 20, 60];
const RANGES: readonly TwinReplayRangeHours[] = [1, 6, 24];

function formatReplayClock(ms: number): string {
    const d = new Date(ms);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

function formatShortTime(ms: number): string {
    const d = new Date(ms);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function DetectionKindIcon({ kind, className = "h-3 w-3" }: { kind: TwinDetectionKind; className?: string }) {
    switch (kind) {
        case "person":
            return <Footprints className={className} />;
        case "vehicle":
            return <Car className={className} />;
        case "animal":
            return <PawPrint className={className} />;
        case "package":
            return <Package className={className} />;
        case "doorbell":
            return <Bell className={className} />;
        default:
            return <Radar className={className} />;
    }
}

function resolveEventThumbUrl(ev: TwinLiveCameraDetection): string {
    if (ev.protectEventId) {
        return `/api/v1/resources/${encodeURIComponent(ev.resourceId)}/events/${encodeURIComponent(ev.protectEventId)}/thumbnail`;
    }
    return `/api/v1/resources/${encodeURIComponent(ev.resourceId)}/snapshot-at?ts=${Math.round(ev.timestampMs)}`;
}

function resolveEventClipUrl(ev: TwinLiveCameraDetection): string {
    const startMs = Math.max(0, Math.round(ev.timestampMs - 4_000));
    const endMs = Math.min(Date.now(), Math.round(ev.timestampMs + 16_000));
    return `/api/v1/resources/${encodeURIComponent(ev.resourceId)}/clip?start=${startMs}&end=${Math.max(startMs + 5_000, endMs)}`;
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
    selectedClipEvent = null,
    activeCount,
    fullscreen = false,
    onCursorChange,
    onPlayEvent,
    onDismissClipEvent,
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
    selectedClipEvent?: TwinLiveCameraDetection | null;
    activeCount: number;
    fullscreen?: boolean;
    onCursorChange: (ms: number) => void;
    onPlayEvent?: (ev: TwinLiveCameraDetection) => void;
    onDismissClipEvent?: () => void;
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
    const [failedClipIds, setFailedClipIds] = useState<string[]>([]);
    const [clipMuted, setClipMuted] = useState(true);
    const [isScrubbing, setIsScrubbing] = useState(false);
    const [hoveredEvent, setHoveredEvent] = useState<{
        event: TwinLiveCameraDetection;
        leftPct: number;
    } | null>(null);
    const trackRef = useRef<HTMLDivElement | null>(null);

    const spanMs = Math.max(1000, windowEndMs - windowStartMs);
    const pct = Math.max(0, Math.min(100, ((cursorMs - windowStartMs) / spanMs) * 100));

    const pointerToTimestamp = useCallback(
        (clientX: number): number => {
            const rect = trackRef.current?.getBoundingClientRect();
            if (!rect || rect.width <= 0) return cursorMs;
            const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
            return Math.round(windowStartMs + ratio * spanMs);
        },
        [cursorMs, spanMs, windowStartMs],
    );

    const cycleSpeed = () => {
        const idx = SPEEDS.indexOf(speed);
        const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
        onSpeedChange(next);
    };

    const markThumbFailed = (id: string) => {
        setFailedThumbIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    };

    const markClipFailed = (id: string) => {
        setFailedClipIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    };

    // Prioritize explicitly clicked/playing event clip; otherwise show the active detection card
    const activeCardDet = selectedClipEvent ?? activeDetections[0] ?? null;
    const isClipPlayingCard = Boolean(selectedClipEvent);
    const cardThumbUrl = activeCardDet ? resolveEventThumbUrl(activeCardDet) : null;
    const cardClipUrl = activeCardDet && isClipPlayingCard ? resolveEventClipUrl(activeCardDet) : null;
    const canShowClipVideo = Boolean(
        activeCardDet && cardClipUrl && !failedClipIds.includes(activeCardDet.id) && !activeCardDet.simulated,
    );
    const canShowCardThumb = Boolean(
        activeCardDet && cardThumbUrl && !failedThumbIds.includes(activeCardDet.id),
    );

    const handleTriggerPlayEvent = (ev: TwinLiveCameraDetection) => {
        setHoveredEvent(null);
        if (onPlayEvent) {
            onPlayEvent(ev);
        } else {
            onCursorChange(ev.timestampMs);
            if (!isPlaying) onTogglePlay();
        }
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
            {/* Floating Auto-Playing Clip / Active Event Preview Card (hidden while hovering another tick) */}
            {activeCardDet && !hoveredEvent && !isScrubbing && (
                <div
                    aria-label={`Event preview: ${activeCardDet.label} on ${activeCardDet.cameraName}`}
                    className={`sentinel-glass-sheet pointer-events-auto overflow-hidden rounded-2xl border border-[var(--border-strong)]/85 shadow-2xl transition-all ${
                        isClipPlayingCard ? "w-[288px] sm:w-[320px]" : "w-[268px]"
                    }`}
                >
                    {isClipPlayingCard ? (
                        <>
                            <div className="relative aspect-video w-full overflow-hidden bg-zinc-950">
                                {canShowClipVideo && cardClipUrl ? (
                                    <video
                                        key={activeCardDet.id}
                                        src={cardClipUrl}
                                        poster={canShowCardThumb && cardThumbUrl ? cardThumbUrl : undefined}
                                        autoPlay
                                        muted={clipMuted}
                                        playsInline
                                        loop
                                        onError={() => markClipFailed(activeCardDet.id)}
                                        className="h-full w-full object-cover"
                                    />
                                ) : canShowCardThumb && cardThumbUrl ? (
                                    <img
                                        src={cardThumbUrl}
                                        alt={`${activeCardDet.label} on ${activeCardDet.cameraName}`}
                                        onError={() => markThumbFailed(activeCardDet.id)}
                                        className="h-full w-full object-cover"
                                    />
                                ) : (
                                    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[var(--text-muted)]">
                                        <DetectionKindIcon kind={activeCardDet.kind} className="h-6 w-6" />
                                        <span className="text-[10.5px]">3D Replay Playing</span>
                                    </div>
                                )}

                                {/* Top Left Event Badge */}
                                <span
                                    style={{ backgroundColor: activeCardDet.accentHex }}
                                    className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-zinc-950 shadow-sm"
                                >
                                    <DetectionKindIcon kind={activeCardDet.kind} className="h-3 w-3" />
                                    <span>{activeCardDet.label}</span>
                                    {activeCardDet.confidence ? (
                                        <span className="font-mono text-[9.5px] opacity-80">
                                            {Math.round(activeCardDet.confidence)}%
                                        </span>
                                    ) : null}
                                </span>

                                {/* Top Right Controls: Mute + Close */}
                                <div className="absolute top-2 right-2 flex items-center gap-1">
                                    {canShowClipVideo && (
                                        <button
                                            type="button"
                                            onClick={() => setClipMuted((m) => !m)}
                                            aria-label={clipMuted ? "Unmute clip" : "Mute clip"}
                                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-sm transition hover:bg-black/85"
                                        >
                                            {clipMuted ? (
                                                <VolumeX className="h-3 w-3" />
                                            ) : (
                                                <Volume2 className="h-3 w-3" />
                                            )}
                                        </button>
                                    )}
                                    {onDismissClipEvent && (
                                        <button
                                            type="button"
                                            onClick={onDismissClipEvent}
                                            aria-label="Close event clip preview"
                                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-sm transition hover:bg-black/85"
                                        >
                                            <X className="h-3 w-3" />
                                        </button>
                                    )}
                                </div>

                                {/* Bottom Right Timestamp Pill */}
                                <span className="absolute right-2 bottom-1.5 rounded-full bg-black/70 px-2 py-0.5 font-mono text-[10px] font-semibold text-white backdrop-blur-sm">
                                    {formatReplayClock(activeCardDet.timestampMs)}
                                </span>
                            </div>

                            <div className="flex items-center justify-between gap-2 px-3 py-2">
                                <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                    <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate">{activeCardDet.cameraName}</span>
                                </div>
                                {onSelectCamera && (
                                    <button
                                        type="button"
                                        onClick={() => onSelectCamera(activeCardDet.resourceId)}
                                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                    >
                                        <Crosshair className="h-3 w-3" />
                                        <span>Inspect Cam</span>
                                    </button>
                                )}
                            </div>
                        </>
                    ) : (
                        <button
                            type="button"
                            onClick={() => handleTriggerPlayEvent(activeCardDet)}
                            className="flex w-full cursor-pointer items-center gap-2.5 p-1.5 pr-3 text-left transition hover:bg-[var(--bg-hover)]/50 active:scale-98"
                        >
                            <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-canvas)]">
                                {canShowCardThumb && cardThumbUrl ? (
                                    <img
                                        src={cardThumbUrl}
                                        alt={`${activeCardDet.label} on ${activeCardDet.cameraName}`}
                                        onError={() => markThumbFailed(activeCardDet.id)}
                                        className="h-full w-full object-cover"
                                    />
                                ) : (
                                    <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                                        <Video className="h-4 w-4" />
                                    </div>
                                )}
                                <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-white">
                                    <Play className="h-3.5 w-3.5 fill-current drop-shadow" />
                                </span>
                                <span
                                    className="absolute bottom-1 left-1 h-2 w-2 rounded-full ring-1 ring-black/60"
                                    style={{ backgroundColor: activeCardDet.accentHex }}
                                />
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                    {activeCardDet.label} · {activeCardDet.cameraName}
                                </div>
                                <div className="flex items-center gap-1 font-mono text-[10px] text-[var(--text-muted)]">
                                    <span>{formatReplayClock(activeCardDet.timestampMs)}</span>
                                    {activeCardDet.confidence ? (
                                        <span>· {Math.round(activeCardDet.confidence)}%</span>
                                    ) : null}
                                </div>
                                <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--accent)]">
                                    <Play className="h-2.5 w-2.5 fill-current" />
                                    <span>Tap to play clip</span>
                                </div>
                            </div>
                        </button>
                    )}
                </div>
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
                            title="Previous event (auto-play)"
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
                            title="Next event (auto-play)"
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

                {/* Interactive Scrubber Rail with Hoverable & Clickable Event Ticks (matches Cameras playback) */}
                <div className="space-y-1">
                    <div
                        role="slider"
                        tabIndex={0}
                        aria-label="Scrub motion replay timeline"
                        aria-valuemin={windowStartMs}
                        aria-valuemax={windowEndMs}
                        aria-valuenow={Math.max(windowStartMs, Math.min(windowEndMs, Math.round(cursorMs)))}
                        onPointerDown={(e) => {
                            try {
                                e.currentTarget.setPointerCapture(e.pointerId);
                            } catch {
                                // ignore synthetic capture failure
                            }
                            setHoveredEvent(null);
                            setIsScrubbing(true);
                            onCursorChange(pointerToTimestamp(e.clientX));
                        }}
                        onPointerMove={(e) => {
                            if (!isScrubbing) return;
                            onCursorChange(pointerToTimestamp(e.clientX));
                        }}
                        onPointerUp={(e) => {
                            if (!isScrubbing) return;
                            setIsScrubbing(false);
                            onCursorChange(pointerToTimestamp(e.clientX));
                        }}
                        onPointerCancel={() => setIsScrubbing(false)}
                        onMouseLeave={() => setHoveredEvent(null)}
                        className="relative flex h-9 cursor-ew-resize touch-none items-center rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/85 px-2"
                    >
                        <div ref={trackRef} className="relative flex h-full w-full items-center">
                            {/* Floating Hover Preview Popover directly above hovered event tick */}
                            {!isScrubbing &&
                                hoveredEvent &&
                                (() => {
                                    const hev = hoveredEvent.event;
                                    const thumb = resolveEventThumbUrl(hev);
                                    const showHoverThumb = !failedThumbIds.includes(hev.id);
                                    return (
                                        <div
                                            key={hev.id}
                                            role="tooltip"
                                            style={{
                                                left: `${Math.min(84, Math.max(16, hoveredEvent.leftPct))}%`,
                                            }}
                                            className="pointer-events-none absolute bottom-full z-40 mb-14 w-56 -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)]/96 shadow-2xl backdrop-blur-xl"
                                        >
                                            <div className="relative aspect-video w-full overflow-hidden bg-zinc-950">
                                                {showHoverThumb ? (
                                                    <img
                                                        src={thumb}
                                                        alt={`${hev.label} on ${hev.cameraName}`}
                                                        onError={() => markThumbFailed(hev.id)}
                                                        className="h-full w-full object-cover"
                                                    />
                                                ) : (
                                                    <div className="flex h-full w-full items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                                                        <DetectionKindIcon
                                                            kind={hev.kind}
                                                            className="h-6 w-6"
                                                        />
                                                    </div>
                                                )}
                                                <span
                                                    style={{ backgroundColor: hev.accentHex }}
                                                    className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-zinc-950 shadow-sm"
                                                >
                                                    <DetectionKindIcon kind={hev.kind} className="h-3 w-3" />
                                                    <span>{hev.label}</span>
                                                </span>
                                                {hev.confidence ? (
                                                    <span className="absolute right-2 bottom-1.5 rounded-full bg-black/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white backdrop-blur-sm">
                                                        {Math.round(hev.confidence)}%
                                                    </span>
                                                ) : null}
                                            </div>
                                            <div className="space-y-1 px-2.5 py-2">
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="flex min-w-0 items-center gap-1 text-[11.5px] font-semibold text-[var(--text-primary)]">
                                                        <Camera className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                                                        <span className="truncate">{hev.cameraName}</span>
                                                    </span>
                                                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                                                        {formatReplayClock(hev.timestampMs)}
                                                    </span>
                                                </div>
                                                <div className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--accent)]">
                                                    <Play className="h-2.5 w-2.5 fill-current" />
                                                    <span>Click to play clip &amp; 3D replay</span>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })()}

                            {/* Floating Timestamp Pill While Drag-Scrubbing */}
                            {isScrubbing && (
                                <div
                                    style={{ left: `${Math.min(88, Math.max(12, pct))}%` }}
                                    className="sentinel-glass-bar pointer-events-none absolute -top-9 z-30 -translate-x-1/2 rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)] shadow-md"
                                >
                                    {formatReplayClock(cursorMs)}
                                </div>
                            )}

                            {/* Base Track + Elapsed Fill */}
                            <div className="pointer-events-none relative h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                <div
                                    className="h-full rounded-full bg-[var(--accent)]/55"
                                    style={{ width: `${pct}%` }}
                                />
                            </div>

                            {/* Interactive Color-Coded Event Ticks */}
                            {timeline.map((ev) => {
                                const leftPct = Math.max(
                                    0,
                                    Math.min(100, ((ev.timestampMs - windowStartMs) / spanMs) * 100),
                                );
                                const isHovered = hoveredEvent?.event.id === ev.id;
                                const isSelected = selectedClipEvent?.id === ev.id;
                                return (
                                    <button
                                        key={ev.id}
                                        type="button"
                                        aria-label={`${ev.label} on ${ev.cameraName} at ${formatReplayClock(ev.timestampMs)}`}
                                        style={{ left: `${leftPct}%`, minWidth: "12px" }}
                                        onPointerDown={(e) => e.stopPropagation()}
                                        onMouseEnter={() => setHoveredEvent({ event: ev, leftPct })}
                                        onFocus={() => setHoveredEvent({ event: ev, leftPct })}
                                        onBlur={() => setHoveredEvent(null)}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleTriggerPlayEvent(ev);
                                        }}
                                        className="group/tick absolute top-1/2 z-10 flex h-8 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center px-1 focus:outline-none"
                                    >
                                        <span
                                            style={{ backgroundColor: ev.accentHex }}
                                            className={`block w-1.5 rounded-full transition-all duration-150 ${
                                                isHovered || isSelected
                                                    ? "h-5 scale-y-110 ring-2 ring-white/85 shadow-md"
                                                    : "h-3.5 opacity-95 group-hover/tick:h-4.5"
                                            }`}
                                        />
                                    </button>
                                );
                            })}

                            {/* Playhead Bar */}
                            <div
                                aria-hidden="true"
                                style={{ left: `${pct}%` }}
                                className="pointer-events-none absolute top-1/2 z-20 flex h-7 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                            >
                                <span className="h-7 w-1 rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]" />
                            </div>
                        </div>
                    </div>

                    <div className="flex items-center justify-between font-mono text-[10.5px] text-[var(--text-muted)]">
                        <span>{formatShortTime(windowStartMs)}</span>
                        <span className="font-sans text-[10px]">Hover events to preview · Click to play</span>
                        <span>Now</span>
                    </div>
                </div>
            </div>
        </div>
    );
}
