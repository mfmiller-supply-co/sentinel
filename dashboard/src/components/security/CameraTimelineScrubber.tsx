import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Film, Filter, Play, Radio } from "lucide-react";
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

const FILTER_OPTIONS: ReadonlyArray<{ id: TimelineFilter; label: string }> = [
    { id: "all", label: "All" },
    { id: "person", label: "Person" },
    { id: "package", label: "Package" },
    { id: "vehicle", label: "Vehicle" },
    { id: "animal", label: "Animal" },
    { id: "ring", label: "Ring" },
];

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
    onJumpLive?: () => void;
    onScrubStart: (ts: number) => void;
    onScrubMove: (ts: number) => void;
    onScrubEnd: (ts: number) => void;
    onPlayEvent: (ts: number, label: string, eventId: string, explicitEnd?: number | null) => void;
}

/** Computes vertical track height, major tick interval, minor subdivisions, and blame slice size. */
function getVerticalScaleConfig(windowHours: number): {
    totalHeightPx: number;
    tickIntervalMs: number;
    minorSubdivisions: number;
    blameSliceMs: number;
} {
    if (windowHours <= 0.25) {
        return {
            totalHeightPx: 760,
            tickIntervalMs: 2 * 60_000,
            minorSubdivisions: 4,
            blameSliceMs: 60_000,
        };
    }
    if (windowHours <= 1) {
        return {
            totalHeightPx: 1020,
            tickIntervalMs: 10 * 60_000,
            minorSubdivisions: 5,
            blameSliceMs: 5 * 60_000,
        };
    }
    if (windowHours <= 6) {
        return {
            totalHeightPx: 1320,
            tickIntervalMs: 30 * 60_000,
            minorSubdivisions: 6,
            blameSliceMs: 15 * 60_000,
        };
    }
    if (windowHours <= 24) {
        return {
            totalHeightPx: 1860,
            tickIntervalMs: 2 * 3_600_000,
            minorSubdivisions: 4,
            blameSliceMs: 3_600_000,
        };
    }
    return {
        totalHeightPx: 2340,
        tickIntervalMs: 6 * 3_600_000,
        minorSubdivisions: 6,
        blameSliceMs: 3 * 3_600_000,
    };
}

function formatTickParts(ms: number, windowHours: number): { main: string; suffix: string } {
    const d = new Date(ms);
    if (windowHours > 24) {
        const day = d.toLocaleString([], { weekday: "short" });
        const hr = d.toLocaleTimeString([], { hour: "numeric" }).replace(/\s+/g, "");
        return { main: day, suffix: hr };
    }
    const raw = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const match = raw.match(/^([\d:]+)\s*([AP]M)?$/i);
    if (match) {
        return { main: match[1] ?? raw, suffix: (match[2] ?? "").toUpperCase() };
    }
    return { main: raw, suffix: "" };
}

function formatTickerReadout(ms: number): { hm: string; sec: string } {
    const d = new Date(ms);
    let h = d.getHours() % 12;
    if (h === 0) h = 12;
    const m = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    return { hm: `${h}:${m}`, sec: s };
}

function formatQuietDuration(durationMs: number): string {
    const mins = Math.round(durationMs / 60_000);
    if (mins < 60) return `${mins}m quiet`;
    const h = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${h}h ${rem}m quiet` : `${h}h quiet`;
}

function formatRelativeAgo(ms: number, nowMs: number): string {
    const diffMin = Math.max(0, Math.round((nowMs - ms) / 60_000));
    if (diffMin < 1) return "just now";
    if (diffMin < 60) return `${diffMin}m ago`;
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    if (h < 24) return m > 0 ? `${h}h ${m}m ago` : `${h}h ago`;
    const days = Math.floor(h / 24);
    return `${days}d ago`;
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
    onJumpLive,
    onScrubStart,
    onScrubMove,
    onScrubEnd,
    onPlayEvent,
}: CameraTimelineScrubberProps) {
    const [openMenu, setOpenMenu] = useState<"range" | "filter" | null>(null);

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

    // ── IDE Blame History Gutter + Machined Vernier Precision Ticker ──────────
    const verticalScrollRef = useRef<HTMLDivElement | null>(null);
    const verticalScrollEndTimerRef = useRef<number | null>(null);
    const verticalScrubActiveRef = useRef(false);
    const programmaticScrollUntilRef = useRef(0);
    const lastTickHapticBucketRef = useRef<number | null>(null);

    const { totalHeightPx, tickIntervalMs, minorSubdivisions, blameSliceMs } = useMemo(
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

        const minorStepMs = tickIntervalMs / minorSubdivisions;
        const tickBucket = Math.floor(nextTs / minorStepMs);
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
    }, [minorSubdivisions, onScrubEnd, onScrubMove, onScrubStart, tickIntervalMs, verticalYToTs]);

    // IDE Blame History Slices: age-graded recency heat + activity count per slice
    const blameSlices = useMemo(() => {
        const slices: Array<{
            key: string;
            topPx: number;
            heightPx: number;
            ageRatio: number; // 0 = newest (NOW), 1 = oldest
            hasActivity: boolean;
            dominantColor: string | null;
            isAltBand: boolean;
        }> = [];
        const alignedEnd = Math.ceil(windowEnd / blameSliceMs) * blameSliceMs;
        let idx = 0;
        for (let tEnd = alignedEnd; tEnd > windowStart; tEnd -= blameSliceMs) {
            const clampedEnd = Math.min(windowEnd, tEnd);
            const clampedStart = Math.max(windowStart, tEnd - blameSliceMs);
            if (clampedEnd <= clampedStart) continue;
            const topPx = tsToVerticalY(clampedEnd);
            const botPx = tsToVerticalY(clampedStart);
            const heightPx = Math.max(2, botPx - topPx);
            const midTs = (clampedEnd + clampedStart) / 2;
            const ageRatio = Math.min(1, Math.max(0, (windowEnd - midTs) / spanMs));

            let dominantColor: string | null = null;
            let count = 0;
            for (const ev of filteredTimelineEvents) {
                const evEnd = ev.end_ms ?? ev.start_ms + 15_000;
                if (ev.start_ms <= clampedEnd && evEnd >= clampedStart) {
                    count += 1;
                    if (!dominantColor) {
                        dominantColor = eventAppearance(ev).color;
                    }
                }
            }
            slices.push({
                key: `bs-${tEnd}`,
                topPx,
                heightPx,
                ageRatio,
                hasActivity: count > 0,
                dominantColor,
                isAltBand: idx % 2 === 1,
            });
            idx += 1;
            if (slices.length > 160) break;
        }
        return slices;
    }, [blameSliceMs, filteredTimelineEvents, spanMs, tsToVerticalY, windowEnd, windowStart]);

    // Precision 3-tier Vernier graduation ticks along the right edge (major, mid, micro)
    const { majorTicks, subTicks } = useMemo(() => {
        const majors: Array<{ ts: number; y: number; main: string; suffix: string }> = [];
        const subs: Array<{ key: string; y: number; isMid: boolean }> = [];
        const minorStepMs = tickIntervalMs / minorSubdivisions;
        const halfStepIdx = Math.floor(minorSubdivisions / 2);
        const firstMinor = Math.floor(windowEnd / minorStepMs) * minorStepMs;

        for (let t = firstMinor; t >= windowStart; t -= minorStepMs) {
            const y = tsToVerticalY(t);
            const remFromMajor = ((t % tickIntervalMs) + tickIntervalMs) % tickIntervalMs;
            const isMajor = remFromMajor < 1_000 || tickIntervalMs - remFromMajor < 1_000;
            if (isMajor) {
                if (y >= 26) {
                    const parts = formatTickParts(t, windowHours);
                    majors.push({ ts: t, y, main: parts.main, suffix: parts.suffix });
                }
            } else if (y >= 10 && y <= totalHeightPx - 4) {
                const stepIndex = Math.round(remFromMajor / minorStepMs);
                subs.push({ key: `t-${t}`, y, isMid: minorSubdivisions >= 4 && stepIndex === halfStepIdx });
            }
            if (majors.length > 80 || subs.length > 480) break;
        }
        return { majorTicks: majors, subTicks: subs };
    }, [
        minorSubdivisions,
        tickIntervalMs,
        totalHeightPx,
        tsToVerticalY,
        windowEnd,
        windowHours,
        windowStart,
    ]);

    // Position borderless detection rows cleanly along the center feed with anti-overlap spacing
    const positionedVerticalEvents = useMemo(() => {
        const MIN_ROW_GAP_PX = 66;
        const result: Array<{
            ev: CameraTimelineEvent;
            spineTopPx: number;
            spineHeightPx: number;
            rowTopPx: number;
        }> = [];
        let lastRowBottom = -Infinity;
        for (const ev of filteredTimelineEvents.slice(0, 60)) {
            const endMs = ev.end_ms ?? ev.start_ms + 15_000;
            const topY = tsToVerticalY(Math.min(windowEnd, endMs));
            const botY = tsToVerticalY(Math.max(windowStart, ev.start_ms));
            const spineTopPx = Math.min(topY, botY);
            const spineHeightPx = Math.max(10, Math.abs(botY - topY));
            const idealRowTop = Math.max(8, spineTopPx - 22);
            const rowTopPx = Math.max(idealRowTop, lastRowBottom);
            lastRowBottom = rowTopPx + MIN_ROW_GAP_PX;
            result.push({ ev, spineTopPx, spineHeightPx, rowTopPx });
        }
        return result;
    }, [filteredTimelineEvents, tsToVerticalY, windowEnd, windowStart]);

    // Quiet-period blame annotations between widely spaced events (keeps quiet stretches purposeful)
    const quietGapLabels = useMemo(() => {
        if (positionedVerticalEvents.length === 0) return [];
        const labels: Array<{ key: string; y: number; text: string }> = [];
        const MIN_GAP_PX = 108;
        const MIN_GAP_MS = Math.max(10 * 60_000, Math.round(spanMs * 0.08));

        for (let i = 0; i < positionedVerticalEvents.length - 1; i += 1) {
            const upper = positionedVerticalEvents[i];
            const lower = positionedVerticalEvents[i + 1];
            if (!upper || !lower) continue;
            const upperBottom = upper.rowTopPx + 62;
            const gapPx = lower.rowTopPx - upperBottom;
            const gapMs = upper.ev.start_ms - (lower.ev.end_ms ?? lower.ev.start_ms);
            if (gapPx >= MIN_GAP_PX && gapMs >= MIN_GAP_MS) {
                labels.push({
                    key: `q-${upper.ev.id}-${lower.ev.id}`,
                    y: upperBottom + gapPx / 2,
                    text: formatQuietDuration(gapMs),
                });
            }
        }
        return labels;
    }, [positionedVerticalEvents, spanMs]);

    const currentWindowLabel =
        WINDOW_OPTIONS.find((w) => w.hours === windowHours)?.label ?? `${windowHours}h`;
    const currentFilterLabel = FILTER_OPTIONS.find((f) => f.id === timelineFilter)?.label ?? "All";
    const showReturnLive = Boolean(onJumpLive) && windowEnd - scrubTs > 20_000;
    const tickerReadout = formatTickerReadout(scrubTs);

    return (
        <div
            className={`relative flex flex-col border-t border-[var(--border-subtle)]/55 bg-[var(--bg-canvas)] ${
                orientation === "vertical" ? "min-h-0 flex-1" : "shrink-0"
            }`}
        >
            {timelineError ? (
                <div className="m-3 rounded-xl border border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] px-3 py-2 text-[12.5px] text-[var(--status-warn)]">
                    {(timelineError as Error).message}
                </div>
            ) : orientation === "vertical" ? (
                /* ── Edge-to-Edge IDE Blame Gutter + High-End Machined Precision Ticker ── */
                <div
                    data-timeline-orientation="vertical"
                    className="relative min-h-0 w-full flex-1 overflow-hidden bg-[var(--bg-canvas)]"
                >
                    {/* Minimal Floating Top-Left Range & Filter Chips */}
                    <div className="absolute top-2.5 left-3.5 z-40 flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setOpenMenu((m) => (m === "range" ? null : "range"));
                            }}
                            aria-expanded={openMenu === "range"}
                            aria-label="Change timeline range"
                            className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-md border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] px-2 font-mono text-[10.5px] font-semibold text-[var(--text-primary)] shadow-md transition hover:border-[var(--accent)]/60 active:scale-95"
                        >
                            <span>{currentWindowLabel}</span>
                            <span aria-hidden="true" className="text-[9px] text-[var(--text-muted)]">
                                ▾
                            </span>
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setOpenMenu((m) => (m === "filter" ? null : "filter"));
                            }}
                            aria-expanded={openMenu === "filter"}
                            aria-label="Filter timeline detections"
                            className={`inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[10.5px] font-semibold shadow-md transition active:scale-95 ${
                                timelineFilter === "all"
                                    ? "border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    : "border-[var(--accent)]/70 bg-[var(--accent)] text-[var(--accent-fg)]"
                            }`}
                        >
                            <Filter className="h-2.5 w-2.5" />
                            <span>{currentFilterLabel}</span>
                        </button>
                    </div>

                    {/* Floating Popover for Range or Filter */}
                    {openMenu && (
                        <>
                            <button
                                type="button"
                                aria-label="Close timeline menu"
                                onClick={() => setOpenMenu(null)}
                                className="fixed inset-0 z-30 cursor-default bg-transparent"
                            />
                            {openMenu === "range" ? (
                                <div className="absolute top-10 left-3.5 z-50 flex items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-xl">
                                    {WINDOW_OPTIONS.map((w) => (
                                        <button
                                            key={w.hours}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setOpenMenu(null);
                                                onSelectWindowHours(w.hours);
                                            }}
                                            className={`h-7 cursor-pointer rounded-lg px-2.5 font-mono text-[11px] font-semibold transition ${
                                                windowHours === w.hours
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {w.label}
                                        </button>
                                    ))}
                                </div>
                            ) : (
                                <div className="absolute top-10 left-3.5 z-50 flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 shadow-xl">
                                    {FILTER_OPTIONS.map((opt) => {
                                        const active = timelineFilter === opt.id;
                                        return (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    setOpenMenu(null);
                                                    onChangeTimelineFilter(opt.id);
                                                }}
                                                className={`h-7 cursor-pointer rounded-lg px-2.5 text-[11px] font-semibold transition ${
                                                    active
                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </>
                    )}

                    {/* Floating Bottom-Right Thumb Cluster (Return Live + Vertical Event Stepper) */}
                    <div className="absolute right-[86px] bottom-[max(0.875rem,env(safe-area-inset-bottom,0px))] z-40 flex items-center gap-1.5">
                        {showReturnLive && onJumpLive && (
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    onJumpLive();
                                }}
                                aria-label="Jump to Live view"
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface-solid)] px-3 text-[11px] font-semibold text-[var(--text-primary)] shadow-lg transition hover:border-[var(--status-ok)]/60 active:scale-95"
                            >
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]" />
                                <span>Live</span>
                            </button>
                        )}
                        <div className="flex items-center overflow-hidden rounded-full border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] shadow-lg">
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    onJumpDetection(1);
                                }}
                                disabled={filteredTimelineEvents.length === 0}
                                title="Newer detection"
                                aria-label="Next detection"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-30"
                            >
                                <ChevronUp className="h-4 w-4" />
                            </button>
                            <span className="h-3.5 w-[1px] bg-[var(--border-subtle)]" />
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    onJumpDetection(-1);
                                }}
                                disabled={filteredTimelineEvents.length === 0}
                                title="Older detection"
                                aria-label="Previous detection"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-30"
                            >
                                <ChevronDown className="h-4 w-4" />
                            </button>
                        </div>
                    </div>

                    {/* Fixed Right Ticker Strip Subtle Architectural Backdrop */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-0 right-0 bottom-0 z-10 w-[76px] border-l border-[var(--border-subtle)]/30 bg-[var(--bg-surface-solid)]/35"
                    />

                    {/* Fixed Left Blame-Bar Playhead Notch */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-[28%] left-0 z-30 h-[3px] w-[7px] -translate-y-1/2 rounded-r-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                    />

                    {/* Background Precision Playhead Laser (z-10 so it passes cleanly behind event thumbnails!) */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-[28%] right-[76px] left-[7px] z-10 h-[1px] -translate-y-1/2 bg-[var(--accent)]/55"
                    />

                    {/* Flush Right-Edge Machined Digital Ticker Readout (Braun / Leica precision dial feel) */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-[28%] right-0 z-30 flex -translate-y-1/2 items-center"
                    >
                        <span className="h-1.5 w-1.5 -mr-[3px] rotate-45 bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]" />
                        <div className="flex h-[24px] w-[74px] items-baseline justify-end gap-0.5 rounded-l-[4px] border-y border-l border-[var(--accent)]/85 bg-[var(--bg-elevated)] pr-2 pl-2 font-mono tabular-nums shadow-lg">
                            <span className="text-[11px] font-bold tracking-tight text-[var(--text-primary)]">
                                {tickerReadout.hm}
                            </span>
                            <span className="text-[9.5px] font-bold text-[var(--accent)]">
                                :{tickerReadout.sec}
                            </span>
                        </div>
                    </div>

                    {/* Subtle Top & Bottom Scroll Edge Fades */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 top-0 z-20 h-6 bg-gradient-to-b from-[var(--bg-canvas)] to-transparent"
                    />
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-8 bg-gradient-to-t from-[var(--bg-canvas)] to-transparent"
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
                        {/* Top 28% spacer so "NOW" aligns cleanly to the ticker playhead */}
                        <div className="h-[28%]" aria-hidden="true" />

                        <div
                            className="relative w-full"
                            style={{ height: `${totalHeightPx}px` }}
                            onClick={(e) => {
                                // Only jump on background/ticker clicks (ignore clicks inside event buttons)
                                if ((e.target as HTMLElement).closest("button")) return;
                                const rect = e.currentTarget.getBoundingClientRect();
                                const relY = e.clientY - rect.top;
                                const targetTs = verticalYToTs(relY);
                                hapticTap("light");
                                onScrubEnd(targetTs);
                            }}
                        >
                            {/* IDE Blame History Gutter (Left Screen Edge: age-graded recency heat slices) */}
                            {blameSlices.map((slice) => {
                                const recencyStrength = Math.round((1 - slice.ageRatio) * 34 + 8);
                                const barBg = slice.hasActivity
                                    ? `color-mix(in srgb, ${slice.dominantColor ?? "var(--accent)"} 42%, var(--bg-subtle))`
                                    : `color-mix(in srgb, var(--status-info) ${recencyStrength}%, var(--bg-subtle))`;
                                return (
                                    <div
                                        key={slice.key}
                                        aria-hidden="true"
                                        style={{
                                            top: `${slice.topPx}px`,
                                            height: `${Math.max(1, slice.heightPx - 1)}px`,
                                        }}
                                        className="pointer-events-none absolute inset-x-0"
                                    >
                                        {/* Left-edge IDE Blame Bar Segment */}
                                        <span
                                            style={{ backgroundColor: barBg }}
                                            className="absolute inset-y-0 left-0 w-[6px] rounded-r-[1.5px]"
                                        />
                                        {/* Whisper-subtle alternating blame-hunk horizontal tint across center */}
                                        {slice.isAltBand && (
                                            <span className="absolute inset-y-0 right-[76px] left-[6px] bg-[var(--bg-surface-solid)]/25" />
                                        )}
                                    </div>
                                );
                            })}

                            {/* Continuous Thin Recording Wire inside the Right Ticker Strip */}
                            <div
                                aria-hidden="true"
                                style={{
                                    backgroundColor:
                                        "color-mix(in srgb, var(--status-info) 30%, var(--border-subtle))",
                                }}
                                className="pointer-events-none absolute top-0 right-[15px] bottom-0 z-10 w-[2.5px] rounded-full"
                            />

                            {/* Clean "NOW" Live Anchor at y=0 on Right Ticker */}
                            <div className="pointer-events-none absolute top-0 right-0 z-20 flex -translate-y-1/2 items-center">
                                <span className="pr-[22px] font-mono text-[9px] font-bold uppercase tracking-widest text-[var(--status-ok)]">
                                    Now
                                </span>
                                <span className="absolute right-[13px] h-[7px] w-[7px] rounded-full bg-[var(--status-ok)] shadow-[0_0_8px_var(--status-ok)]" />
                            </div>

                            {/* 3-Tier Machined Vernier Sub-Ticks (Micro + Mid) Flush Right */}
                            {subTicks.map((st) => (
                                <span
                                    key={st.key}
                                    aria-hidden="true"
                                    style={{ top: `${st.y}px` }}
                                    className={`pointer-events-none absolute right-0 z-10 h-[1px] ${
                                        st.isMid
                                            ? "w-[9px] bg-[var(--border-strong)]/80"
                                            : "w-[5px] bg-[var(--border-strong)]/45"
                                    }`}
                                />
                            ))}

                            {/* Major Clock Ticks + Right-Aligned Tabular Mono Stamps + Hairline Rules */}
                            {majorTicks.map((tick) => (
                                <div
                                    key={tick.ts}
                                    style={{ top: `${tick.y}px` }}
                                    className="pointer-events-none absolute inset-x-0 z-10 flex -translate-y-1/2 items-center"
                                >
                                    <span className="ml-[6px] h-[1px] flex-1 bg-[var(--border-subtle)]/25" />
                                    <span className="flex w-[76px] shrink-0 items-baseline justify-end gap-0.5 pr-[20px] font-mono tabular-nums">
                                        <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                                            {tick.main}
                                        </span>
                                        {tick.suffix && (
                                            <span className="text-[8px] font-medium text-[var(--text-muted)]/75">
                                                {tick.suffix}
                                            </span>
                                        )}
                                    </span>
                                    <span className="absolute right-0 h-[1px] w-[13px] bg-[var(--text-muted)]/85" />
                                </div>
                            ))}

                            {/* Quiet-Period Blame Hunk Micro-Annotations */}
                            {quietGapLabels.map((gap) => (
                                <div
                                    key={gap.key}
                                    aria-hidden="true"
                                    style={{ top: `${gap.y}px` }}
                                    className="pointer-events-none absolute left-4 z-10 flex -translate-y-1/2 items-center gap-2"
                                >
                                    <span className="h-[1px] w-3 bg-[var(--border-subtle)]/50" />
                                    <span className="font-mono text-[9.5px] tracking-wider uppercase text-[var(--text-muted)]/55">
                                        {gap.text}
                                    </span>
                                </div>
                            ))}

                            {/* Vivid Semantic Blame Segments on BOTH Left Blame Gutter & Right Ticker Wire */}
                            {positionedVerticalEvents.map(({ ev, spineTopPx, spineHeightPx }) => {
                                const app = eventAppearance(ev);
                                return (
                                    <div key={`marks-${ev.id}`} aria-hidden="true">
                                        <span
                                            style={{
                                                top: `${spineTopPx}px`,
                                                height: `${spineHeightPx}px`,
                                                backgroundColor: app.color,
                                            }}
                                            className="pointer-events-none absolute left-0 z-20 w-[6px] rounded-r-[2px]"
                                        />
                                        <span
                                            style={{
                                                top: `${spineTopPx}px`,
                                                height: `${spineHeightPx}px`,
                                                backgroundColor: app.color,
                                            }}
                                            className="pointer-events-none absolute right-[14.5px] z-20 w-[3.5px] rounded-full"
                                        />
                                    </div>
                                );
                            })}

                            {/* Sleek Borderless Edge-to-Edge Event Rows (flush between Left Blame Gutter & Right Ticker) */}
                            {positionedVerticalEvents.map(({ ev, rowTopPx }) => {
                                const app = eventAppearance(ev);
                                const isActive = effectiveClipEventId === ev.id;
                                return (
                                    <button
                                        key={ev.id}
                                        type="button"
                                        style={{ top: `${rowTopPx}px` }}
                                        onClick={() => {
                                            hapticTap("light");
                                            onPlayEvent(
                                                ev.start_ms,
                                                `${app.label} • ${formatClock(ev.start_ms)}`,
                                                ev.id,
                                                ev.end_ms,
                                            );
                                        }}
                                        className={`absolute right-[76px] left-[6px] z-20 flex h-[62px] cursor-pointer items-center gap-3 border-b border-[var(--border-subtle)]/25 pr-2.5 pl-2.5 text-left transition active:scale-[0.99] ${
                                            isActive
                                                ? "bg-[var(--bg-surface-solid)]"
                                                : "bg-[var(--bg-canvas)]/95 hover:bg-[var(--bg-surface-solid)]/75"
                                        }`}
                                    >
                                        {/* Crisp Active Blame-Hunk Indicator Hairline */}
                                        {isActive && (
                                            <span
                                                aria-hidden="true"
                                                className="absolute inset-y-0 left-0 w-[2px] bg-[var(--accent)]"
                                            />
                                        )}

                                        {/* Clean Borderless 16:9 Event Thumbnail */}
                                        <div className="relative h-[46px] w-[82px] shrink-0 overflow-hidden rounded-[6px] bg-[var(--bg-terminal)] ring-1 ring-inset ring-white/10">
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
                                            <span
                                                style={{ backgroundColor: app.color }}
                                                className="absolute top-1 left-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--accent-fg)] shadow-sm"
                                            >
                                                <EventIcon kind={app.icon} />
                                            </span>
                                            <span className="absolute right-1 bottom-0.5 rounded bg-black/75 px-1 font-mono text-[9px] font-semibold text-white">
                                                {formatDuration(ev.start_ms, ev.end_ms)}
                                            </span>
                                        </div>

                                        {/* High-Craft Precision Metadata Column */}
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center justify-between gap-2">
                                                <div className="flex min-w-0 items-center gap-1.5">
                                                    <span
                                                        className={`truncate text-[13px] font-semibold tracking-tight ${
                                                            isActive
                                                                ? "text-[var(--text-primary)]"
                                                                : "text-[var(--text-primary)]/90"
                                                        }`}
                                                    >
                                                        {app.label}
                                                    </span>
                                                    {isActive && (
                                                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
                                                    )}
                                                </div>
                                                <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-[var(--text-muted)]/80">
                                                    {formatRelativeAgo(ev.start_ms, windowEnd)}
                                                </span>
                                            </div>
                                            <div className="mt-0.5 flex items-center gap-2 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                <span>{formatClock(ev.start_ms)}</span>
                                                {typeof ev.score === "number" && ev.score > 0 && (
                                                    <span className="text-[9.5px] text-[var(--text-muted)]/60">
                                                        · {Math.round(ev.score)}%
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}

                            {timelineLoading && filteredTimelineEvents.length === 0 && (
                                <div className="pointer-events-none absolute top-14 right-[88px] left-5 text-[12px] text-[var(--text-muted)]">
                                    Loading recorded events…
                                </div>
                            )}

                            {!timelineLoading && filteredTimelineEvents.length === 0 && (
                                <div className="pointer-events-none absolute top-14 right-[88px] left-5 text-[12px] text-[var(--text-muted)]">
                                    No {timelineFilter === "all" ? "" : `${timelineFilter} `}detections in{" "}
                                    {currentWindowLabel} — scroll along the ticker to scrub.
                                </div>
                            )}
                        </div>

                        {/* Bottom 72% spacer so `windowStart` scrolls cleanly to the 28% ticker */}
                        <div className="h-[72%]" aria-hidden="true" />
                    </div>
                </div>
            ) : (
                /* ── Compact Horizontal Rail Fallback (edge-to-edge) ── */
                <div
                    data-timeline-orientation="horizontal"
                    className="space-y-2.5 overflow-y-auto px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]"
                >
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                            {WINDOW_OPTIONS.map((w) => (
                                <button
                                    key={w.hours}
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        onSelectWindowHours(w.hours);
                                    }}
                                    className={`h-6.5 cursor-pointer rounded-md px-2 font-mono text-[11px] font-semibold transition ${
                                        windowHours === w.hours
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {w.label}
                                </button>
                            ))}
                        </div>
                        {onJumpLive && (
                            <button
                                type="button"
                                onClick={onJumpLive}
                                className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)]"
                            >
                                <Radio className="h-3 w-3 text-[var(--status-ok)]" />
                                Live
                            </button>
                        )}
                    </div>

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
                                e.currentTarget.releasePointerCapture(e.pointerId);
                                onScrubEnd(pointerToTimestamp(e.clientX));
                            }}
                            onPointerLeave={() => setHoveredTimelineEvent(null)}
                            className="relative flex h-12 cursor-ew-resize items-center touch-none select-none"
                        >
                            {((isScrubbing && scrubbingMatchEvent) || hoveredTimelineEvent) &&
                                (() => {
                                    const previewEv =
                                        isScrubbing && scrubbingMatchEvent
                                            ? scrubbingMatchEvent
                                            : hoveredTimelineEvent?.event;
                                    if (!previewEv) return null;
                                    const previewApp = eventAppearance(previewEv);
                                    const leftPct = isScrubbing
                                        ? scrubRatio * 100
                                        : (hoveredTimelineEvent?.leftPct ?? 50);
                                    return (
                                        <div
                                            style={{
                                                left: `${Math.min(82, Math.max(18, leftPct))}%`,
                                            }}
                                            className="pointer-events-none absolute bottom-full z-30 mb-2 w-40 -translate-x-1/2 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-solid)] shadow-xl"
                                        >
                                            <div className="relative aspect-video w-full bg-[var(--bg-terminal)]">
                                                {previewEv.has_thumbnail ? (
                                                    <img
                                                        src={`/api/v1/resources/${encodeURIComponent(cameraId)}/events/${encodeURIComponent(previewEv.id)}/thumbnail`}
                                                        alt=""
                                                        className="h-full w-full object-cover"
                                                    />
                                                ) : (
                                                    <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]/40">
                                                        <Film className="h-4 w-4" />
                                                    </div>
                                                )}
                                                <span className="absolute right-1 bottom-1 rounded bg-black/75 px-1 font-mono text-[9.5px] font-semibold text-white">
                                                    {formatDuration(previewEv.start_ms, previewEv.end_ms)}
                                                </span>
                                            </div>
                                            <div className="flex items-center justify-between gap-1 px-2 py-1 text-[10.5px]">
                                                <span className="truncate font-semibold text-[var(--text-primary)]">
                                                    {previewApp.label}
                                                </span>
                                                <span className="shrink-0 font-mono text-[9.5px] text-[var(--text-muted)]">
                                                    {formatShortTime(previewEv.start_ms)}
                                                </span>
                                            </div>
                                        </div>
                                    );
                                })()}

                            <div
                                ref={trackRef}
                                className="relative h-5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
                            >
                                {filteredTimelineEvents.map((ev) => {
                                    const leftPct = Math.max(
                                        0,
                                        Math.min(
                                            99.5,
                                            ((ev.start_ms - windowStart) /
                                                Math.max(1, windowEnd - windowStart)) *
                                                100,
                                        ),
                                    );
                                    const endMs = ev.end_ms ?? ev.start_ms + 15_000;
                                    const widthPct = Math.max(
                                        0.8,
                                        Math.min(
                                            100 - leftPct,
                                            ((endMs - ev.start_ms) / Math.max(1, windowEnd - windowStart)) *
                                                100,
                                        ),
                                    );
                                    const app = eventAppearance(ev);
                                    return (
                                        <span
                                            key={ev.id}
                                            title={`${app.label} • ${formatClock(ev.start_ms)}`}
                                            style={{
                                                left: `${leftPct}%`,
                                                width: `${widthPct}%`,
                                                backgroundColor: app.color,
                                            }}
                                            onPointerEnter={() => {
                                                if (!isScrubbing) {
                                                    setHoveredTimelineEvent({
                                                        event: ev,
                                                        leftPct: leftPct + widthPct / 2,
                                                    });
                                                }
                                            }}
                                            className="absolute inset-y-0 rounded-sm opacity-90"
                                        />
                                    );
                                })}

                                <div
                                    style={{ left: `${scrubRatio * 100}%` }}
                                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 -translate-x-1/2 bg-[var(--text-primary)]"
                                />
                            </div>

                            <div
                                style={{ left: `${scrubRatio * 100}%` }}
                                className="pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface-solid)] bg-[var(--accent)] shadow-[var(--shadow-md)]"
                            />
                        </div>

                        <div className="flex items-center justify-between font-mono text-[10.5px] text-[var(--text-muted)]">
                            <span>{formatShortTime(windowStart)}</span>
                            <span className="font-semibold text-[var(--text-secondary)]">
                                {formatClock(scrubTs)}
                            </span>
                            <span>Now</span>
                        </div>
                    </div>

                    {filteredTimelineEvents.length > 0 && (
                        <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5">
                            {filteredTimelineEvents.slice(0, 24).map((ev) => {
                                const app = eventAppearance(ev);
                                const isActive = effectiveClipEventId === ev.id;
                                return (
                                    <button
                                        key={ev.id}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            onPlayEvent(
                                                ev.start_ms,
                                                `${app.label} • ${formatClock(ev.start_ms)}`,
                                                ev.id,
                                                ev.end_ms,
                                            );
                                        }}
                                        className={`group flex w-36 shrink-0 cursor-pointer flex-col overflow-hidden rounded-xl border text-left transition active:scale-[0.98] ${
                                            isActive
                                                ? "border-[var(--accent)] bg-[var(--bg-elevated)]"
                                                : "border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)]"
                                        }`}
                                    >
                                        <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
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
                                                <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]/40">
                                                    <Play className="h-4 w-4" />
                                                </div>
                                            )}
                                            <span className="absolute right-1 bottom-1 rounded bg-black/75 px-1 font-mono text-[9.5px] font-semibold text-white">
                                                {formatDuration(ev.start_ms, ev.end_ms)}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                                            <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                                                {app.label}
                                            </span>
                                            <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                                                {formatShortTime(ev.start_ms)}
                                            </span>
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
