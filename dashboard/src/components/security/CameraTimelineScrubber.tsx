import { useCallback, useRef, useState } from "react";
import { Bookmark, ChevronLeft, ChevronRight, Film, Play, RefreshCw } from "lucide-react";
import type { CameraTimelineEvent } from "../../api/client";
import {
    EventIcon,
    WINDOW_OPTIONS,
    eventAppearance,
    formatClock,
    formatDuration,
    formatShortTime,
    type TimelineFilter,
} from "./securityHelpers";

interface CameraTimelineScrubberProps {
    cameraId: string;
    windowHours: number;
    windowStart: number;
    windowEnd: number;
    scrubTs: number;
    isScrubbing: boolean;
    timelineFilter: TimelineFilter;
    clipSpeed: 1 | 2 | 4 | 8;
    filteredTimelineEvents: CameraTimelineEvent[];
    timelineLoading: boolean;
    timelineError: unknown;
    effectiveClipEventId?: string;
    onSelectWindowHours: (hours: number) => void;
    onChangeTimelineFilter: (filter: TimelineFilter) => void;
    onChangeClipSpeed: (speed: 1 | 2 | 4 | 8) => void;
    onJumpDetection: (delta: -1 | 1) => void;
    onSeekClipBy: (deltaSeconds: number) => void;
    onOpenBookmark: () => void;
    onRefreshTimeline: () => void;
    onScrubStart: (ts: number) => void;
    onScrubMove: (ts: number) => void;
    onScrubEnd: (ts: number) => void;
    onPlayEvent: (ts: number, label: string, eventId: string, explicitEnd?: number | null) => void;
}

export function CameraTimelineScrubber({
    cameraId,
    windowHours,
    windowStart,
    windowEnd,
    scrubTs,
    isScrubbing,
    timelineFilter,
    clipSpeed,
    filteredTimelineEvents,
    timelineLoading,
    timelineError,
    effectiveClipEventId,
    onSelectWindowHours,
    onChangeTimelineFilter,
    onChangeClipSpeed,
    onJumpDetection,
    onSeekClipBy,
    onOpenBookmark,
    onRefreshTimeline,
    onScrubStart,
    onScrubMove,
    onScrubEnd,
    onPlayEvent,
}: CameraTimelineScrubberProps) {
    const [hoveredTimelineEvent, setHoveredTimelineEvent] = useState<{
        event: CameraTimelineEvent;
        leftPct: number;
    } | null>(null);
    const trackRef = useRef<HTMLDivElement>(null);

    const pointerToTimestamp = useCallback(
        (clientX: number): number => {
            const rect = trackRef.current?.getBoundingClientRect();
            if (!rect || rect.width <= 0) return scrubTs;
            const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
            return Math.floor(windowStart + ratio * (windowEnd - windowStart));
        },
        [scrubTs, windowEnd, windowStart],
    );

    const handleScrubStart = (clientX: number) => {
        onScrubStart(pointerToTimestamp(clientX));
    };

    const handleScrubMove = (clientX: number) => {
        if (!isScrubbing) return;
        onScrubMove(pointerToTimestamp(clientX));
    };

    const handleScrubEnd = (clientX: number) => {
        if (!isScrubbing) return;
        onScrubEnd(pointerToTimestamp(clientX));
    };

    const scrubRatio = Math.min(
        1,
        Math.max(0, (scrubTs - windowStart) / Math.max(1, windowEnd - windowStart)),
    );

    return (
        <div className="max-h-[46dvh] shrink-0 space-y-2.5 overflow-y-auto border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/95 px-3.5 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xl sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5">
                        {WINDOW_OPTIONS.map((w) => (
                            <button
                                key={w.hours}
                                type="button"
                                onClick={() => onSelectWindowHours(w.hours)}
                                className={`min-h-[32px] cursor-pointer rounded-full px-3 text-[12.5px] font-semibold transition-colors ${
                                    windowHours === w.hours
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {w.label}
                            </button>
                        ))}
                    </div>

                    {/* Smart Detection Filter Chips */}
                    <div className="no-scrollbar inline-flex items-center gap-0.5 overflow-x-auto rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 text-[11.5px]">
                        {(
                            [
                                { id: "all", label: "All" },
                                { id: "person", label: "Person" },
                                { id: "package", label: "Package" },
                                { id: "vehicle", label: "Vehicle" },
                                { id: "animal", label: "Animal" },
                                { id: "ring", label: "Ring" },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => onChangeTimelineFilter(opt.id)}
                                className={`cursor-pointer rounded-full px-2.5 py-1 font-semibold transition ${
                                    timelineFilter === opt.id
                                        ? "sentinel-nav-pill-active"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    {/* Playback speed selector (1x / 2x / 4x / 8x) */}
                    <div className="inline-flex items-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 font-mono text-[11px]">
                        {([1, 2, 4, 8] as const).map((spd) => (
                            <button
                                key={spd}
                                type="button"
                                onClick={() => onChangeClipSpeed(spd)}
                                className={`cursor-pointer rounded-full px-2 py-1 font-semibold transition ${
                                    clipSpeed === spd
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {spd}×
                            </button>
                        ))}
                    </div>

                    <button
                        type="button"
                        onClick={() => onJumpDetection(-1)}
                        disabled={filteredTimelineEvents.length === 0}
                        title="Previous detection"
                        aria-label="Previous detection"
                        className="flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-35"
                    >
                        <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                        type="button"
                        onClick={() => onSeekClipBy(-10)}
                        className="min-h-[34px] cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                        −10s
                    </button>
                    <button
                        type="button"
                        onClick={() => onSeekClipBy(10)}
                        className="min-h-[34px] cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                        +10s
                    </button>
                    <button
                        type="button"
                        onClick={() => onJumpDetection(1)}
                        disabled={filteredTimelineEvents.length === 0}
                        title="Next detection"
                        aria-label="Next detection"
                        className="flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-35"
                    >
                        <ChevronRight className="h-4 w-4" />
                    </button>
                    <button
                        type="button"
                        onClick={onOpenBookmark}
                        title="Bookmark this moment with a tag & note"
                        aria-label="Bookmark moment"
                        className="inline-flex h-[34px] cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-amber-400/60 hover:text-amber-400 active:scale-95"
                    >
                        <Bookmark className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Bookmark</span>
                    </button>
                    <button
                        type="button"
                        onClick={onRefreshTimeline}
                        aria-label="Refresh timeline"
                        className="flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                        <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                </div>
            </div>

            {/* Touch-friendly Interactive Scrubber Rail */}
            <div className="space-y-1">
                <div
                    role="slider"
                    tabIndex={0}
                    aria-label="Scrub camera timeline"
                    aria-valuemin={windowStart}
                    aria-valuemax={windowEnd}
                    aria-valuenow={scrubTs}
                    onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setHoveredTimelineEvent(null);
                        handleScrubStart(e.clientX);
                    }}
                    onPointerMove={(e) => handleScrubMove(e.clientX)}
                    onPointerUp={(e) => handleScrubEnd(e.clientX)}
                    onPointerCancel={(e) => handleScrubEnd(e.clientX)}
                    onMouseLeave={() => setHoveredTimelineEvent(null)}
                    className="relative flex h-12 cursor-ew-resize touch-none items-center rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)] px-2"
                >
                    <div ref={trackRef} className="relative flex h-full w-full items-center">
                        {!isScrubbing &&
                            hoveredTimelineEvent &&
                            (() => {
                                const hev = hoveredTimelineEvent.event;
                                const happ = eventAppearance(hev);
                                const durSecs =
                                    hev.end_ms && hev.end_ms > hev.start_ms
                                        ? Math.max(1, Math.round((hev.end_ms - hev.start_ms) / 1000))
                                        : null;
                                const durText =
                                    durSecs !== null
                                        ? durSecs < 60
                                            ? `${durSecs}s`
                                            : `${Math.floor(durSecs / 60)}m ${durSecs % 60}s`
                                        : null;
                                return (
                                    <div
                                        key={hev.id}
                                        style={{
                                            left: `${Math.min(86, Math.max(14, hoveredTimelineEvent.leftPct))}%`,
                                        }}
                                        className="pointer-events-none absolute bottom-full z-40 mb-2.5 w-56 -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)]/96 shadow-2xl backdrop-blur-xl"
                                    >
                                        <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
                                            {hev.has_thumbnail ? (
                                                <img
                                                    src={`/api/v1/resources/${encodeURIComponent(cameraId)}/events/${encodeURIComponent(hev.id)}/thumbnail`}
                                                    alt={`${happ.label} at ${formatClock(hev.start_ms)}`}
                                                    className="h-full w-full object-cover"
                                                />
                                            ) : (
                                                <div className="flex h-full w-full items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                                                    <EventIcon kind={happ.icon} />
                                                </div>
                                            )}
                                            <span
                                                style={{ backgroundColor: happ.color }}
                                                className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-fg)] shadow-sm"
                                            >
                                                <EventIcon kind={happ.icon} />
                                                <span>{happ.label}</span>
                                            </span>
                                            {durText && (
                                                <span className="absolute right-2 bottom-1.5 rounded-full bg-black/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white backdrop-blur-sm">
                                                    {durText}
                                                </span>
                                            )}
                                        </div>
                                        <div className="space-y-1 px-2.5 py-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                                    {happ.label}
                                                </span>
                                                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                                                    {formatClock(hev.start_ms)}
                                                </span>
                                            </div>
                                            <div className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--accent)]">
                                                <Play className="h-2.5 w-2.5 fill-current" />
                                                Click to play from start
                                            </div>
                                        </div>
                                    </div>
                                );
                            })()}

                        {isScrubbing && (
                            <div
                                style={{
                                    left: `${Math.min(86, Math.max(14, scrubRatio * 100))}%`,
                                }}
                                className="sentinel-glass-bar pointer-events-none absolute -top-9 z-30 -translate-x-1/2 rounded-full px-2.5 py-1 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)] shadow-md"
                            >
                                {formatClock(scrubTs)}
                            </div>
                        )}

                        <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]" />

                        {filteredTimelineEvents.map((ev) => {
                            const leftPct =
                                ((Math.max(windowStart, ev.start_ms) - windowStart) /
                                    Math.max(1, windowEnd - windowStart)) *
                                100;
                            const endPos = ev.end_ms ?? ev.start_ms + 15_000;
                            const widthPct = Math.max(
                                0.8,
                                ((Math.min(windowEnd, endPos) - Math.max(windowStart, ev.start_ms)) /
                                    Math.max(1, windowEnd - windowStart)) *
                                    100,
                            );
                            const app = eventAppearance(ev);
                            const isHovered = hoveredTimelineEvent?.event.id === ev.id;
                            return (
                                <button
                                    key={ev.id}
                                    type="button"
                                    aria-label={`${app.label} at ${formatClock(ev.start_ms)}`}
                                    style={{
                                        left: `${leftPct}%`,
                                        width: `${widthPct}%`,
                                        minWidth: "12px",
                                    }}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onMouseEnter={() => setHoveredTimelineEvent({ event: ev, leftPct })}
                                    onFocus={() => setHoveredTimelineEvent({ event: ev, leftPct })}
                                    onBlur={() => setHoveredTimelineEvent(null)}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setHoveredTimelineEvent(null);
                                        onPlayEvent(
                                            ev.start_ms,
                                            `${app.label} • ${formatClock(ev.start_ms)}`,
                                            ev.id,
                                            ev.end_ms ?? null,
                                        );
                                    }}
                                    className="group/tick absolute top-1/2 z-10 flex h-8 -translate-y-1/2 -translate-x-1 cursor-pointer items-center px-1 focus:outline-none"
                                >
                                    <span
                                        style={{ backgroundColor: app.color }}
                                        className={`block w-full min-w-[4px] rounded-full transition-all duration-150 ${
                                            isHovered
                                                ? "h-4.5 scale-y-110 ring-2 ring-white/80 shadow-md"
                                                : "h-2.5 opacity-95 group-hover/tick:h-4"
                                        }`}
                                    />
                                </button>
                            );
                        })}

                        <div
                            style={{ left: `calc(${scrubRatio * 100}% - 10px)` }}
                            className="pointer-events-none absolute top-1/2 z-20 flex h-9 w-5 -translate-y-1/2 items-center justify-center"
                        >
                            <span className="h-9 w-1 rounded-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]" />
                        </div>
                    </div>
                </div>
                <div className="flex justify-between font-mono text-[11px] text-[var(--text-muted)]">
                    <span>{formatShortTime(windowStart)}</span>
                    <span>Hover ticks to preview • Click to play</span>
                    <span>Now</span>
                </div>
            </div>

            {/* Detection Event Clips Carousel */}
            {timelineError ? (
                <div className="rounded-xl border border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] px-3 py-2 text-[12.5px] text-[var(--status-warn)]">
                    {(timelineError as Error).message}
                </div>
            ) : timelineLoading ? (
                <div className="py-2 text-center text-[13px] text-[var(--text-muted)]">
                    Loading recorded events…
                </div>
            ) : filteredTimelineEvents.length === 0 ? (
                <div className="py-1.5 text-center text-[13px] text-[var(--text-muted)]">
                    No {timelineFilter === "all" ? "" : `${timelineFilter} `}detections in the last{" "}
                    {windowHours}h.
                </div>
            ) : (
                <div className="no-scrollbar -mx-3.5 flex gap-2.5 overflow-x-auto px-3.5 pb-0.5 sm:mx-0 sm:px-0">
                    {filteredTimelineEvents.slice(0, 30).map((ev) => {
                        const app = eventAppearance(ev);
                        const isActive = effectiveClipEventId === ev.id;
                        return (
                            <button
                                key={ev.id}
                                type="button"
                                onClick={() =>
                                    onPlayEvent(
                                        ev.start_ms,
                                        `${app.label} • ${formatClock(ev.start_ms)}`,
                                        ev.id,
                                        ev.end_ms,
                                    )
                                }
                                className={`group relative w-36 shrink-0 cursor-pointer overflow-hidden rounded-xl border text-left transition-all active:scale-95 ${
                                    isActive
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent)]"
                                        : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 hover:border-[var(--border-strong)]"
                                }`}
                            >
                                <div className="relative aspect-video w-full bg-[var(--bg-terminal)]">
                                    {ev.has_thumbnail ? (
                                        <img
                                            src={`/api/v1/resources/${encodeURIComponent(cameraId)}/events/${encodeURIComponent(ev.id)}/thumbnail`}
                                            alt={`${app.label} detection`}
                                            loading="lazy"
                                            decoding="async"
                                            className="h-full w-full object-cover"
                                        />
                                    ) : (
                                        <div className="flex h-full items-center justify-center text-[var(--text-muted)]/45">
                                            <Film className="h-5 w-5" />
                                        </div>
                                    )}
                                    <span
                                        style={{ backgroundColor: app.color }}
                                        className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-fg)] shadow-sm"
                                    >
                                        <EventIcon kind={app.icon} />
                                        {app.label}
                                    </span>
                                    <span className="absolute right-1.5 bottom-1.5 rounded-md border border-[var(--border-subtle)]/60 bg-[var(--bg-surface-solid)]/85 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-primary)] backdrop-blur-sm">
                                        {formatDuration(ev.start_ms, ev.end_ms)}
                                    </span>
                                </div>
                                <div className="px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
                                    {formatShortTime(ev.start_ms)}
                                </div>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
