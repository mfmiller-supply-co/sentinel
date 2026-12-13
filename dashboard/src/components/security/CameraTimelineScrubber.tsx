import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Film, Play } from "lucide-react";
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

export const TIMELINE_ORIENTATION_PREF_KEY = "sentinel.cameras.timeline_orientation.v1";

interface CameraTimelineScrubberProps {
    cameraId: string;
    windowHours: number;
    windowStart: number;
    windowEnd: number;
    scrubTs: number;
    isScrubbing: boolean;
    timelineFilter: TimelineFilter;
    orientation: "vertical" | "horizontal";
    filteredTimelineEvents: CameraTimelineEvent[];
    timelineLoading: boolean;
    timelineError: unknown;
    effectiveClipEventId?: string;
    onSelectWindowHours: (hours: number) => void;
    onChangeTimelineFilter: (filter: TimelineFilter) => void;
    onJumpDetection: (delta: -1 | 1) => void;
    onScrubStart: (ts: number) => void;
    onScrubMove: (ts: number) => void;
    onScrubEnd: (ts: number) => void;
    onPlayEvent: (ts: number, label: string, eventId: string, explicitEnd?: number | null) => void;
}

/** Computes total vertical track height & major tick interval for the selected time window. */
function getVerticalScaleConfig(windowHours: number): { totalHeightPx: number; tickIntervalMs: number } {
    if (windowHours <= 0.25) {
        return { totalHeightPx: 840, tickIntervalMs: 2 * 60_000 };
    }
    if (windowHours <= 1) {
        return { totalHeightPx: 1200, tickIntervalMs: 10 * 60_000 };
    }
    if (windowHours <= 6) {
        return { totalHeightPx: 1560, tickIntervalMs: 30 * 60_000 };
    }
    if (windowHours <= 24) {
        return { totalHeightPx: 2208, tickIntervalMs: 2 * 3_600_000 };
    }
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
    orientation,
    filteredTimelineEvents,
    timelineLoading,
    timelineError,
    effectiveClipEventId,
    onSelectWindowHours,
    onChangeTimelineFilter,
    onJumpDetection,
    onScrubStart,
    onScrubMove,
    onScrubEnd,
    onPlayEvent,
}: CameraTimelineScrubberProps) {
    const [windowMenuOpen, setWindowMenuOpen] = useState(false);

    // ── Horizontal rail fallback state ─────────────────────────────────────────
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

    // ── Edge-to-Edge UniFi Protect-Style Vertical Scrubber ─────────────────────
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

    // Sync vertical scroll position cleanly to `scrubTs` when jumping to a clip or detection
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

    // Clock ticks aligned to round boundaries; suppress any tick too close to "NOW" (top 28px) so labels never collide
    const verticalTicks = useMemo(() => {
        const ticks: Array<{ ts: number; y: number; label: string }> = [];
        const firstTick = Math.floor(windowEnd / tickIntervalMs) * tickIntervalMs;
        for (let t = firstTick; t >= windowStart; t -= tickIntervalMs) {
            const y = tsToVerticalY(t);
            if (y < 28) continue;
            ticks.push({
                ts: t,
                y,
                label: formatVerticalTickLabel(t, windowHours),
            });
            if (ticks.length > 80) break;
        }
        return ticks;
    }, [tickIntervalMs, tsToVerticalY, windowEnd, windowHours, windowStart]);

    // Position detection rows cleanly along the vertical timeline with anti-overlap spacing
    const positionedVerticalEvents = useMemo(() => {
        const MIN_CARD_GAP_PX = 64;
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
            const idealCardTop = Math.max(4, spineTopPx - 14);
            const cardTopPx = Math.max(idealCardTop, lastCardBottom);
            lastCardBottom = cardTopPx + MIN_CARD_GAP_PX;
            result.push({ ev, spineTopPx, spineHeightPx, cardTopPx });
        }
        return result;
    }, [filteredTimelineEvents, tsToVerticalY, windowEnd, windowStart]);

    const currentWindowLabel =
        WINDOW_OPTIONS.find((w) => w.hours === windowHours)?.label ?? `${windowHours}h`;

    return (
        <div
            className={`flex flex-col bg-[var(--bg-canvas)] ${
                orientation === "vertical" ? "min-h-0 flex-1" : "shrink-0"
            }`}
        >
            {/* Single Ultra-Clean Edge-to-Edge Filter & Range Bar (38px, zero cluttered pill soup) */}
            <div className="relative flex h-[38px] shrink-0 items-center justify-between gap-2 border-y border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)] px-3">
                <div
                    className="no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto pr-4"
                    style={{
                        maskImage: "linear-gradient(to right, black calc(100% - 16px), transparent 100%)",
                        WebkitMaskImage:
                            "linear-gradient(to right, black calc(100% - 16px), transparent 100%)",
                    }}
                >
                    <button
                        type="button"
                        onClick={() => {
                            hapticTap("light");
                            setWindowMenuOpen((v) => !v);
                        }}
                        aria-expanded={windowMenuOpen}
                        aria-label="Change timeline range"
                        className="inline-flex h-6.5 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 font-mono text-[11px] font-semibold text-[var(--text-primary)] active:scale-95"
                    >
                        <span>{currentWindowLabel}</span>
                        <span aria-hidden="true" className="text-[9px] text-[var(--text-muted)]">
                            ▾
                        </span>
                    </button>

                    <span className="mx-0.5 h-3.5 w-[1px] shrink-0 bg-[var(--border-subtle)]" />

                    {(
                        [
                            { id: "all", label: "All" },
                            { id: "person", label: "Person" },
                            { id: "package", label: "Package" },
                            { id: "vehicle", label: "Vehicle" },
                            { id: "animal", label: "Animal" },
                            { id: "ring", label: "Ring" },
                        ] as const
                    ).map((opt) => {
                        const active = timelineFilter === opt.id;
                        return (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    onChangeTimelineFilter(opt.id);
                                }}
                                className={`h-6.5 shrink-0 cursor-pointer rounded-md px-2 text-[11.5px] font-semibold transition ${
                                    active
                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        );
                    })}
                </div>

                {/* Prev / Next Detection Jump Arrows */}
                <div className="flex shrink-0 items-center gap-0.5">
                    <button
                        type="button"
                        onClick={() => {
                            hapticTap("light");
                            onJumpDetection(-1);
                        }}
                        disabled={filteredTimelineEvents.length === 0}
                        title="Previous detection"
                        aria-label="Previous detection"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-30"
                    >
                        <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            hapticTap("light");
                            onJumpDetection(1);
                        }}
                        disabled={filteredTimelineEvents.length === 0}
                        title="Next detection"
                        aria-label="Next detection"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-30"
                    >
                        <ChevronRight className="h-4 w-4" />
                    </button>
                </div>

                {/* Inline Range Picker Dropdown */}
                {windowMenuOpen && (
                    <>
                        <button
                            type="button"
                            aria-label="Close range picker"
                            onClick={() => setWindowMenuOpen(false)}
                            className="fixed inset-0 z-30 cursor-default bg-transparent"
                        />
                        <div className="absolute top-full left-3 z-40 mt-1 flex items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-xl">
                            {WINDOW_OPTIONS.map((w) => (
                                <button
                                    key={w.hours}
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setWindowMenuOpen(false);
                                        onSelectWindowHours(w.hours);
                                    }}
                                    className={`h-7 cursor-pointer rounded-lg px-2.5 font-mono text-[11.5px] font-semibold transition ${
                                        windowHours === w.hours
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {w.label}
                                </button>
                            ))}
                        </div>
                    </>
                )}
            </div>

            {timelineError ? (
                <div className="m-3 rounded-xl border border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] px-3 py-2 text-[12.5px] text-[var(--status-warn)]">
                    {(timelineError as Error).message}
                </div>
            ) : orientation === "vertical" ? (
                /* ── Full-Bleed Edge-to-Edge Vertical Scrubber Timeline ── */
                <div
                    data-timeline-orientation="vertical"
                    className="relative min-h-0 w-full flex-1 overflow-hidden bg-[var(--bg-canvas)]"
                >
                    {/* Background Playhead Hairline (z-10 so it glides cleanly behind detection cards!) */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute right-0 left-[78px] top-[24%] z-10 h-[1.5px] -translate-y-1/2 bg-[var(--accent)]/75"
                    />

                    {/* Foreground Left-Gutter Playhead Clock Pill + Spine Dot (never obscures event cards) */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute left-1.5 top-[24%] z-30 flex -translate-y-1/2 items-center"
                    >
                        <span className="flex h-5 w-[66px] items-center justify-center rounded-md border border-[var(--accent)]/80 bg-[var(--bg-surface-solid)] font-mono text-[10px] font-bold tabular-nums text-[var(--accent)] shadow-md">
                            {formatClock(scrubTs).replace(/\s*[AP]M$/i, "")}
                        </span>
                        <span className="h-[1.5px] w-1 bg-[var(--accent)]" />
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]" />
                    </div>

                    {/* Subtle top/bottom fade edges */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 top-0 z-20 h-4 bg-gradient-to-b from-[var(--bg-canvas)] to-transparent"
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
                        className="no-scrollbar h-full w-full overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom,0px)]"
                    >
                        {/* Top 24% spacer so "NOW" aligns cleanly to the upper-quarter playhead */}
                        <div className="h-[24%]" aria-hidden="true" />

                        <div className="relative w-full" style={{ height: `${totalHeightPx}px` }}>
                            {/* Full-height Vertical Spine */}
                            <div
                                aria-hidden="true"
                                className="pointer-events-none absolute top-0 bottom-0 left-[78px] w-[2px] bg-[var(--border-subtle)]/90"
                            />

                            {/* Clean "NOW" Anchor aligned right on y=0 */}
                            <div className="pointer-events-none absolute top-0 left-0 flex w-[70px] -translate-y-1/2 justify-end pr-2">
                                <span className="rounded bg-[var(--status-ok-bg)] px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-[var(--status-ok)]">
                                    Now
                                </span>
                            </div>

                            {/* Edge-to-Edge Clock Ruler Lines */}
                            {verticalTicks.map((tick) => (
                                <div
                                    key={tick.ts}
                                    style={{ top: `${tick.y}px` }}
                                    className="pointer-events-none absolute inset-x-0 flex -translate-y-1/2 items-center"
                                >
                                    <span className="w-[70px] pr-2 text-right font-mono text-[10px] font-medium tabular-nums text-[var(--text-muted)]">
                                        {tick.label}
                                    </span>
                                    <span className="h-[1px] w-2.5 bg-[var(--border-strong)]/80" />
                                    <span className="h-[1px] flex-1 bg-[var(--border-subtle)]/40" />
                                </div>
                            ))}

                            {/* Colored Activity Bars along the Spine */}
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
                                        className="pointer-events-none absolute left-[76px] z-10 w-[6px] rounded-full"
                                    />
                                );
                            })}

                            {/* Clean Full-Width Inline Detection Rows */}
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
                                        className={`absolute right-2.5 left-[90px] z-20 flex h-[56px] cursor-pointer items-center gap-2.5 overflow-hidden rounded-xl border p-1.5 text-left transition active:scale-[0.985] ${
                                            isActive
                                                ? "border-[var(--accent)] bg-[var(--bg-elevated)] shadow-sm"
                                                : "border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)] hover:border-[var(--border-strong)]"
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
                                <div className="pointer-events-none absolute top-10 right-4 left-[90px] text-[12px] text-[var(--text-muted)]">
                                    Loading recorded events…
                                </div>
                            )}

                            {!timelineLoading && filteredTimelineEvents.length === 0 && (
                                <div className="pointer-events-none absolute top-10 right-4 left-[90px] text-[12px] text-[var(--text-muted)]">
                                    No {timelineFilter === "all" ? "" : `${timelineFilter} `}detections in{" "}
                                    {currentWindowLabel} — scroll to scrub anywhere.
                                </div>
                            )}
                        </div>

                        {/* Bottom 76% spacer so `windowStart` scrolls cleanly to the 24% playhead */}
                        <div className="h-[76%]" aria-hidden="true" />
                    </div>
                </div>
            ) : (
                /* ── Compact Horizontal Rail Fallback (edge-to-edge) ── */
                <div
                    data-timeline-orientation="horizontal"
                    className="space-y-2.5 overflow-y-auto px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]"
                >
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
                            className="relative flex h-12 cursor-ew-resize touch-none items-center rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2"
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
                                                className="pointer-events-none absolute bottom-full z-40 mb-2.5 w-48 -translate-x-1/2 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
                                            >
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
                                        className="pointer-events-none absolute bottom-full z-40 mb-2 -translate-x-1/2 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)] shadow-2xl"
                                    >
                                        {scrubbingMatchEvent
                                            ? `${eventAppearance(scrubbingMatchEvent).label} · ${formatClock(scrubTs)}`
                                            : formatClock(scrubTs)}
                                    </div>
                                )}

                                <div className="relative h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]" />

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
                        <div className="flex justify-between font-mono text-[10.5px] text-[var(--text-muted)]">
                            <span>{formatShortTime(windowStart)}</span>
                            <span>Now</span>
                        </div>
                    </div>

                    {filteredTimelineEvents.length > 0 && (
                        <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3 pb-0.5">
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
                                        className={`group relative w-34 shrink-0 cursor-pointer overflow-hidden rounded-xl border text-left transition active:scale-95 ${
                                            isActive
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]"
                                        }`}
                                    >
                                        <div className="relative aspect-video w-full bg-[var(--bg-terminal)]">
                                            {ev.has_thumbnail ? (
                                                <img
                                                    src={`/api/v1/resources/${encodeURIComponent(cameraId)}/events/${encodeURIComponent(ev.id)}/thumbnail`}
                                                    alt={`${app.label} detection`}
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
                                                <div className="flex h-full items-center justify-center text-[var(--text-muted)]/45">
                                                    <Film className="h-5 w-5" />
                                                </div>
                                            )}
                                            <span
                                                style={{ backgroundColor: app.color }}
                                                className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-fg)]"
                                            >
                                                <EventIcon kind={app.icon} />
                                                {app.label}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between px-2 py-1 font-mono text-[10.5px] text-[var(--text-secondary)]">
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
