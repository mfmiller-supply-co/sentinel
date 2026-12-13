import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    AlignJustify,
    Bookmark,
    ChevronLeft,
    ChevronRight,
    Film,
    Play,
    RefreshCw,
    Repeat,
    SlidersHorizontal,
} from "lucide-react";
import type { CameraTimelineEvent } from "../../api/client";
import { hapticTap } from "../../pwa/nativeCapabilities";
import {
    EventIcon,
    WINDOW_OPTIONS,
    eventAppearance,
    formatClock,
    formatDuration,
    formatShortTime,
    type TimelineFilter,
} from "./securityHelpers";

const TIMELINE_ORIENTATION_PREF_KEY = "sentinel.cameras.timeline_orientation.v1";

interface CameraTimelineScrubberProps {
    cameraId: string;
    windowHours: number;
    windowStart: number;
    windowEnd: number;
    scrubTs: number;
    isScrubbing: boolean;
    timelineFilter: TimelineFilter;
    clipSpeed: 1 | 2 | 4 | 8;
    autoPlayNext: boolean;
    filteredTimelineEvents: CameraTimelineEvent[];
    timelineLoading: boolean;
    timelineError: unknown;
    effectiveClipEventId?: string;
    onSelectWindowHours: (hours: number) => void;
    onChangeTimelineFilter: (filter: TimelineFilter) => void;
    onChangeClipSpeed: (speed: 1 | 2 | 4 | 8) => void;
    onToggleAutoPlayNext: () => void;
    onJumpDetection: (delta: -1 | 1) => void;
    onSeekClipBy: (deltaSeconds: number) => void;
    onOpenBookmark: () => void;
    onRefreshTimeline: () => void;
    onScrubStart: (ts: number) => void;
    onScrubMove: (ts: number) => void;
    onScrubEnd: (ts: number) => void;
    onPlayEvent: (ts: number, label: string, eventId: string, explicitEnd?: number | null) => void;
}

/** Computes total vertical track height & major tick interval for the selected time window. */
function getVerticalScaleConfig(windowHours: number): { totalHeightPx: number; tickIntervalMs: number } {
    if (windowHours <= 0.25) {
        // 15 minutes: 56px per minute, major ticks every 2 minutes
        return { totalHeightPx: 840, tickIntervalMs: 2 * 60_000 };
    }
    if (windowHours <= 1) {
        // 1 hour: 20px per minute, major ticks every 10 minutes
        return { totalHeightPx: 1200, tickIntervalMs: 10 * 60_000 };
    }
    if (windowHours <= 6) {
        // 6 hours: 260px per hour, major ticks every 30 minutes
        return { totalHeightPx: 1560, tickIntervalMs: 30 * 60_000 };
    }
    if (windowHours <= 24) {
        // 24 hours: 92px per hour, major ticks every 2 hours
        return { totalHeightPx: 2208, tickIntervalMs: 2 * 3_600_000 };
    }
    // 3 days: 38px per hour, major ticks every 6 hours
    return { totalHeightPx: 2736, tickIntervalMs: 6 * 3_600_000 };
}

function formatVerticalTickLabel(ms: number, windowHours: number): string {
    const d = new Date(ms);
    if (windowHours > 24) {
        return d.toLocaleString([], { weekday: "short", hour: "numeric" });
    }
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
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
    autoPlayNext,
    filteredTimelineEvents,
    timelineLoading,
    timelineError,
    effectiveClipEventId,
    onSelectWindowHours,
    onChangeTimelineFilter,
    onChangeClipSpeed,
    onToggleAutoPlayNext,
    onJumpDetection,
    onSeekClipBy,
    onOpenBookmark,
    onRefreshTimeline,
    onScrubStart,
    onScrubMove,
    onScrubEnd,
    onPlayEvent,
}: CameraTimelineScrubberProps) {
    // Default to UniFi Protect-style Vertical scrubber (persisted if user toggles to compact horizontal rail)
    const [orientation, setOrientation] = useState<"vertical" | "horizontal">(() => {
        try {
            const saved = localStorage.getItem(TIMELINE_ORIENTATION_PREF_KEY);
            if (saved === "horizontal" || saved === "vertical") return saved;
        } catch {
            // ignore
        }
        return "vertical";
    });

    const toggleOrientation = () => {
        hapticTap("light");
        setOrientation((prev) => {
            const next = prev === "vertical" ? "horizontal" : "vertical";
            try {
                localStorage.setItem(TIMELINE_ORIENTATION_PREF_KEY, next);
            } catch {
                // ignore
            }
            return next;
        });
    };

    // ── Horizontal rail state ──────────────────────────────────────────────────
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

    const scrubRatio = Math.min(
        1,
        Math.max(0, (scrubTs - windowStart) / Math.max(1, windowEnd - windowStart)),
    );

    const scrubbingMatchEvent = useMemo(() => {
        if (!isScrubbing || filteredTimelineEvents.length === 0) return null;
        const toleranceMs = Math.max(20_000, Math.round((windowEnd - windowStart) * 0.015));
        let best: CameraTimelineEvent | null = null;
        let bestDist = toleranceMs;
        for (const ev of filteredTimelineEvents) {
            const end = ev.end_ms ?? ev.start_ms + 15_000;
            const dist =
                scrubTs >= ev.start_ms && scrubTs <= end
                    ? 0
                    : Math.min(Math.abs(scrubTs - ev.start_ms), Math.abs(scrubTs - end));
            if (dist <= bestDist) {
                bestDist = dist;
                best = ev;
                if (dist === 0) break;
            }
        }
        return best;
    }, [filteredTimelineEvents, isScrubbing, scrubTs, windowEnd, windowStart]);

    // ── UniFi Protect-style Vertical Scrubber state ────────────────────────────
    const verticalScrollRef = useRef<HTMLDivElement | null>(null);
    const verticalScrollEndTimerRef = useRef<number | null>(null);
    const verticalScrubActiveRef = useRef(false);
    const programmaticScrollUntilRef = useRef(0);
    const lastTickHapticBucketRef = useRef<number | null>(null);

    const { totalHeightPx, tickIntervalMs } = useMemo(
        () => getVerticalScaleConfig(windowHours),
        [windowHours],
    );
    const spanMs = Math.max(1, windowEnd - windowStart);

    // Top (y = 0) is Now (`windowEnd`); bottom (y = totalHeightPx) is `windowStart`
    const tsToVerticalY = useCallback(
        (ts: number): number => {
            const clamped = Math.min(windowEnd, Math.max(windowStart, ts));
            const fromNowRatio = (windowEnd - clamped) / spanMs;
            return fromNowRatio * totalHeightPx;
        },
        [spanMs, totalHeightPx, windowEnd, windowStart],
    );

    const verticalYToTs = useCallback(
        (y: number): number => {
            const ratio = Math.min(1, Math.max(0, y / Math.max(1, totalHeightPx)));
            return Math.floor(windowEnd - ratio * spanMs);
        },
        [spanMs, totalHeightPx, windowEnd],
    );

    // Sync vertical scroll container to `scrubTs` whenever playback jumps programmatically (not while user is dragging)
    useEffect(() => {
        if (orientation !== "vertical" || verticalScrubActiveRef.current) return;
        const el = verticalScrollRef.current;
        if (!el) return;
        const targetTop = tsToVerticalY(scrubTs);
        if (Math.abs(el.scrollTop - targetTop) < 3) return;
        programmaticScrollUntilRef.current = Date.now() + 260;
        el.scrollTop = targetTop;
    }, [orientation, scrubTs, tsToVerticalY]);

    useEffect(() => {
        return () => {
            if (verticalScrollEndTimerRef.current !== null) {
                window.clearTimeout(verticalScrollEndTimerRef.current);
            }
        };
    }, []);

    const handleVerticalScroll = useCallback(() => {
        if (Date.now() < programmaticScrollUntilRef.current) return;
        const el = verticalScrollRef.current;
        if (!el) return;
        const nextTs = verticalYToTs(el.scrollTop);

        // Subtle tactile detent tick as you glide across major clock marks
        const tickBucket = Math.floor(nextTs / tickIntervalMs);
        if (lastTickHapticBucketRef.current !== null && lastTickHapticBucketRef.current !== tickBucket) {
            hapticTap("light");
        }
        lastTickHapticBucketRef.current = tickBucket;

        if (!verticalScrubActiveRef.current) {
            verticalScrubActiveRef.current = true;
            onScrubStart(nextTs);
        } else {
            onScrubMove(nextTs);
        }

        if (verticalScrollEndTimerRef.current !== null) {
            window.clearTimeout(verticalScrollEndTimerRef.current);
        }
        verticalScrollEndTimerRef.current = window.setTimeout(() => {
            verticalScrollEndTimerRef.current = null;
            verticalScrubActiveRef.current = false;
            lastTickHapticBucketRef.current = null;
            const settledY = verticalScrollRef.current?.scrollTop ?? el.scrollTop;
            onScrubEnd(verticalYToTs(settledY));
        }, 280);
    }, [onScrubEnd, onScrubMove, onScrubStart, tickIntervalMs, verticalYToTs]);

    // Generate clean clock ruler marks aligned to round clock boundaries
    const verticalTicks = useMemo(() => {
        const ticks: Array<{ ts: number; y: number; label: string }> = [];
        const firstTick = Math.floor(windowEnd / tickIntervalMs) * tickIntervalMs;
        for (let t = firstTick; t >= windowStart; t -= tickIntervalMs) {
            ticks.push({
                ts: t,
                y: tsToVerticalY(t),
                label: formatVerticalTickLabel(t, windowHours),
            });
            if (ticks.length > 80) break;
        }
        return ticks;
    }, [tickIntervalMs, tsToVerticalY, windowEnd, windowHours, windowStart]);

    // Position detection cards along the vertical timeline with anti-overlap spacing (min 66px apart)
    const positionedVerticalEvents = useMemo(() => {
        const MIN_CARD_GAP_PX = 66;
        const result: Array<{
            ev: CameraTimelineEvent;
            spineTopPx: number;
            spineHeightPx: number;
            cardTopPx: number;
        }> = [];
        let lastCardBottom = -Infinity;
        for (const ev of filteredTimelineEvents.slice(0, 60)) {
            const endMs = ev.end_ms ?? ev.start_ms + 15_000;
            const topY = tsToVerticalY(Math.min(windowEnd, endMs));
            const botY = tsToVerticalY(Math.max(windowStart, ev.start_ms));
            const spineTopPx = Math.min(topY, botY);
            const spineHeightPx = Math.max(8, Math.abs(botY - topY));
            const idealCardTop = Math.max(0, spineTopPx - 14);
            const cardTopPx = Math.max(idealCardTop, lastCardBottom);
            lastCardBottom = cardTopPx + MIN_CARD_GAP_PX;
            result.push({ ev, spineTopPx, spineHeightPx, cardTopPx });
        }
        return result;
    }, [filteredTimelineEvents, tsToVerticalY, windowEnd, windowStart]);

    return (
        <div className="flex max-h-[50dvh] shrink-0 flex-col gap-2 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)] px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:px-5">
            {/* Compact Controls Row 1: Window Zoom + Smart Filter Chips */}
            <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto">
                    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5">
                        {WINDOW_OPTIONS.map((w) => (
                            <button
                                key={w.hours}
                                type="button"
                                onClick={() => onSelectWindowHours(w.hours)}
                                className={`min-h-[30px] cursor-pointer rounded-full px-2.5 text-[12px] font-semibold transition-colors ${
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
                    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 text-[11.5px]">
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

                {/* Compact Controls Row 2: Speed, Jump, Auto-Next, Vertical/Rail Switch, Bookmark */}
                <div className="no-scrollbar flex shrink-0 flex-nowrap items-center gap-1 overflow-x-auto">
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
                        className="flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-35"
                    >
                        <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                        type="button"
                        onClick={() => onSeekClipBy(-10)}
                        className="min-h-[32px] cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2 font-mono text-[11px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                    >
                        −10s
                    </button>
                    <button
                        type="button"
                        onClick={() => onSeekClipBy(10)}
                        className="min-h-[32px] cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2 font-mono text-[11px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                    >
                        +10s
                    </button>
                    <button
                        type="button"
                        onClick={() => onJumpDetection(1)}
                        disabled={filteredTimelineEvents.length === 0}
                        title="Next detection"
                        aria-label="Next detection"
                        className="flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-35"
                    >
                        <ChevronRight className="h-4 w-4" />
                    </button>
                    <button
                        type="button"
                        onClick={onToggleAutoPlayNext}
                        aria-pressed={autoPlayNext}
                        title={
                            autoPlayNext
                                ? "Auto-play next detection enabled"
                                : "Enable auto-play next detection"
                        }
                        className={`inline-flex h-[32px] cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-semibold transition active:scale-95 ${
                            autoPlayNext
                                ? "border-[var(--accent)]/55 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Repeat className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Auto</span>
                    </button>
                    <button
                        type="button"
                        onClick={toggleOrientation}
                        aria-label={
                            orientation === "vertical"
                                ? "Switch to compact horizontal rail"
                                : "Switch to vertical scrubber timeline"
                        }
                        title={
                            orientation === "vertical"
                                ? "Switch to horizontal rail"
                                : "Switch to vertical timeline"
                        }
                        className="inline-flex h-[32px] cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                    >
                        {orientation === "vertical" ? (
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                        ) : (
                            <AlignJustify className="h-3.5 w-3.5" />
                        )}
                        <span className="hidden sm:inline">
                            {orientation === "vertical" ? "Rail" : "Vertical"}
                        </span>
                    </button>
                    <button
                        type="button"
                        onClick={onOpenBookmark}
                        title="Bookmark this moment"
                        aria-label="Bookmark moment"
                        className="flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--status-warn)]/60 hover:text-[var(--status-warn)] active:scale-95"
                    >
                        <Bookmark className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={onRefreshTimeline}
                        aria-label="Refresh timeline"
                        className="flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                    >
                        <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                </div>
            </div>

            {timelineError ? (
                <div className="rounded-xl border border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] px-3 py-2 text-[12.5px] text-[var(--status-warn)]">
                    {(timelineError as Error).message}
                </div>
            ) : orientation === "vertical" ? (
                /* ── UniFi Protect-Style Vertical Thumb-Scrollable Scrubber Timeline ── */
                <div
                    data-timeline-orientation="vertical"
                    className="relative h-[36dvh] min-h-[220px] max-h-[360px] w-full overflow-hidden rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]"
                >
                    {/* Fixed Upper-Quarter Playhead Hairline + Live Clock Pill (leaves ~76% below for detections) */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 top-[24%] z-30 flex -translate-y-1/2 items-center"
                    >
                        <span className="ml-[68px] h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]" />
                        <span className="h-[2px] flex-1 bg-[var(--accent)]/85 shadow-[0_0_8px_var(--accent)]" />
                        <span className="mr-2 rounded-full border border-[var(--accent)]/60 bg-[var(--bg-surface-solid)] px-2.5 py-0.5 font-mono text-[11px] font-bold tabular-nums text-[var(--accent)] shadow-md">
                            {formatClock(scrubTs)}
                        </span>
                    </div>

                    {/* Top & Bottom subtle edge fades */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 top-0 z-20 h-5 bg-gradient-to-b from-[var(--bg-canvas)] to-transparent"
                    />
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-6 bg-gradient-to-t from-[var(--bg-canvas)] to-transparent"
                    />

                    <div
                        ref={verticalScrollRef}
                        onScroll={handleVerticalScroll}
                        role="slider"
                        tabIndex={0}
                        aria-orientation="vertical"
                        aria-label="Scroll vertical camera timeline"
                        aria-valuemin={windowStart}
                        aria-valuemax={windowEnd}
                        aria-valuenow={scrubTs}
                        className="no-scrollbar h-full w-full overflow-y-auto overscroll-contain"
                    >
                        {/* Top 24% spacer so "Now" aligns cleanly to the playhead without wasting half the screen */}
                        <div className="h-[24%]" aria-hidden="true" />

                        <div className="relative w-full" style={{ height: `${totalHeightPx}px` }}>
                            {/* Vertical Time Spine */}
                            <div
                                aria-hidden="true"
                                className="pointer-events-none absolute top-0 bottom-0 left-[72px] w-[3px] rounded-full bg-[var(--bg-subtle)]"
                            />

                            {/* "Now" anchor badge at top of track */}
                            <div className="pointer-events-none absolute top-0 left-2 flex items-center gap-1.5">
                                <span className="rounded-full bg-[var(--status-ok-bg)] px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--status-ok)]">
                                    Now
                                </span>
                            </div>

                            {/* Clock Ruler Ticks */}
                            {verticalTicks.map((tick) => (
                                <div
                                    key={tick.ts}
                                    style={{ top: `${tick.y}px` }}
                                    className="pointer-events-none absolute inset-x-0 flex -translate-y-1/2 items-center"
                                >
                                    <span className="w-[62px] pr-2 text-right font-mono text-[10.5px] font-medium tabular-nums text-[var(--text-muted)]">
                                        {tick.label}
                                    </span>
                                    <span className="h-[1px] w-3.5 bg-[var(--border-strong)]/70" />
                                    <span className="h-[1px] flex-1 bg-[var(--border-subtle)]/35" />
                                </div>
                            ))}

                            {/* Colored Activity Bars along the Vertical Spine */}
                            {positionedVerticalEvents.map(({ ev, spineTopPx, spineHeightPx }) => {
                                const app = eventAppearance(ev);
                                return (
                                    <span
                                        key={`spine-${ev.id}`}
                                        aria-hidden="true"
                                        style={{
                                            top: `${spineTopPx}px`,
                                            height: `${spineHeightPx}px`,
                                            backgroundColor: app.color,
                                        }}
                                        className="pointer-events-none absolute left-[70px] z-10 w-[7px] rounded-full opacity-95"
                                    />
                                );
                            })}

                            {/* Inline Detection Thumbnail Cards Positioned at Their Exact Time */}
                            {positionedVerticalEvents.map(({ ev, cardTopPx }) => {
                                const app = eventAppearance(ev);
                                const isActive = effectiveClipEventId === ev.id;
                                return (
                                    <button
                                        key={ev.id}
                                        type="button"
                                        style={{ top: `${cardTopPx}px` }}
                                        onClick={() => {
                                            hapticTap("light");
                                            onPlayEvent(
                                                ev.start_ms,
                                                `${app.label} • ${formatClock(ev.start_ms)}`,
                                                ev.id,
                                                ev.end_ms,
                                            );
                                        }}
                                        className={`absolute right-2.5 left-[88px] z-20 flex h-[58px] cursor-pointer items-center gap-2.5 overflow-hidden rounded-xl border p-1.5 text-left transition active:scale-[0.98] ${
                                            isActive
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/55 ring-1 ring-[var(--accent)]"
                                                : "border-[var(--border-subtle)]/85 bg-[var(--bg-surface)] hover:border-[var(--border-strong)]"
                                        }`}
                                    >
                                        <div className="relative h-full w-20 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-terminal)]">
                                            {ev.has_thumbnail ? (
                                                <img
                                                    src={`/api/v1/resources/${encodeURIComponent(cameraId)}/events/${encodeURIComponent(ev.id)}/thumbnail`}
                                                    alt={`${app.label} at ${formatClock(ev.start_ms)}`}
                                                    loading="lazy"
                                                    decoding="async"
                                                    onError={(e) => {
                                                        const img = e.currentTarget;
                                                        if (!img.dataset.fallbackApplied) {
                                                            img.dataset.fallbackApplied = "1";
                                                            img.src = `/api/v1/resources/${encodeURIComponent(cameraId)}/snapshot`;
                                                        } else {
                                                            img.style.display = "none";
                                                        }
                                                    }}
                                                    className="h-full w-full object-cover"
                                                />
                                            ) : (
                                                <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]/45">
                                                    <Film className="h-4 w-4" />
                                                </div>
                                            )}
                                            <span className="absolute right-1 bottom-0.5 rounded bg-black/75 px-1 font-mono text-[9px] font-semibold text-white">
                                                {formatDuration(ev.start_ms, ev.end_ms)}
                                            </span>
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-1.5">
                                                <span
                                                    style={{ backgroundColor: app.color }}
                                                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--accent-fg)]"
                                                >
                                                    <EventIcon kind={app.icon} />
                                                </span>
                                                <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                    {app.label}
                                                </span>
                                            </div>
                                            <div className="mt-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                {formatClock(ev.start_ms)}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}

                            {timelineLoading && filteredTimelineEvents.length === 0 && (
                                <div className="pointer-events-none absolute top-8 right-4 left-[92px] text-[12px] text-[var(--text-muted)]">
                                    Loading recorded events…
                                </div>
                            )}

                            {!timelineLoading && filteredTimelineEvents.length === 0 && (
                                <div className="pointer-events-none absolute top-8 right-4 left-[92px] rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3 py-2 text-[12px] text-[var(--text-muted)]">
                                    No {timelineFilter === "all" ? "" : `${timelineFilter} `}detections in
                                    this window — scroll vertically to scrub anywhere.
                                </div>
                            )}
                        </div>

                        {/* Bottom 76% spacer so `windowStart` can scroll cleanly up to the 24% playhead */}
                        <div className="h-[76%]" aria-hidden="true" />
                    </div>
                </div>
            ) : (
                /* ── Compact Horizontal Rail + Carousel Fallback ── */
                <div data-timeline-orientation="horizontal" className="space-y-2 overflow-y-auto">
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
                                onScrubStart(pointerToTimestamp(e.clientX));
                            }}
                            onPointerMove={(e) => {
                                if (!isScrubbing) return;
                                onScrubMove(pointerToTimestamp(e.clientX));
                            }}
                            onPointerUp={(e) => {
                                if (!isScrubbing) return;
                                onScrubEnd(pointerToTimestamp(e.clientX));
                            }}
                            onPointerCancel={(e) => {
                                if (!isScrubbing) return;
                                onScrubEnd(pointerToTimestamp(e.clientX));
                            }}
                            onMouseLeave={() => setHoveredTimelineEvent(null)}
                            className="relative flex h-12 cursor-ew-resize touch-none items-center rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)] px-2"
                        >
                            <div ref={trackRef} className="relative flex h-full w-full items-center">
                                {!isScrubbing &&
                                    hoveredTimelineEvent &&
                                    (() => {
                                        const hev = hoveredTimelineEvent.event;
                                        const happ = eventAppearance(hev);
                                        return (
                                            <div
                                                key={hev.id}
                                                style={{
                                                    left: `${Math.min(86, Math.max(14, hoveredTimelineEvent.leftPct))}%`,
                                                }}
                                                className="pointer-events-none absolute bottom-full z-40 mb-2.5 w-52 -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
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
                                                </div>
                                                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                                                    <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                                        {happ.label}
                                                    </span>
                                                    <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-secondary)]">
                                                        {formatClock(hev.start_ms)}
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })()}

                                {isScrubbing && (
                                    <div
                                        style={{
                                            left: `${Math.min(82, Math.max(18, scrubRatio * 100))}%`,
                                        }}
                                        className="pointer-events-none absolute bottom-full z-40 mb-2 -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
                                    >
                                        {scrubbingMatchEvent && scrubbingMatchEvent.has_thumbnail ? (
                                            <div className="w-40">
                                                <div className="relative aspect-video w-full bg-[var(--bg-terminal)]">
                                                    <img
                                                        src={`/api/v1/resources/${encodeURIComponent(cameraId)}/events/${encodeURIComponent(scrubbingMatchEvent.id)}/thumbnail`}
                                                        alt=""
                                                        className="h-full w-full object-cover"
                                                    />
                                                </div>
                                                <div className="px-2 py-1 text-center font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                                                    {formatClock(scrubTs)}
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="whitespace-nowrap px-2.5 py-1 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)]">
                                                {formatClock(scrubTs)}
                                            </div>
                                        )}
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
                                            onMouseEnter={() =>
                                                setHoveredTimelineEvent({ event: ev, leftPct })
                                            }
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
                                                className="block h-2.5 w-full min-w-[4px] rounded-full opacity-95 transition-all group-hover/tick:h-4"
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
                            <span>Drag rail to scrub • Tap events below</span>
                            <span>Now</span>
                        </div>
                    </div>

                    {filteredTimelineEvents.length > 0 && (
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
                                            <span className="absolute right-1.5 bottom-1.5 rounded-md border border-[var(--border-subtle)]/60 bg-[var(--bg-surface-solid)]/92 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-primary)]">
                                                {formatDuration(ev.start_ms, ev.end_ms)}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between px-2 py-1.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
                                            <span>{formatShortTime(ev.start_ms)}</span>
                                            <Play className="h-3 w-3 text-[var(--accent)]" />
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
