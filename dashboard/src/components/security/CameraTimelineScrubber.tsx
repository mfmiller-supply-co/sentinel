import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Film, Play } from "lucide-react";
import type { CameraTimelineEvent } from "../../api/client";
import { hapticTap, playTactileTick } from "../../pwa/nativeCapabilities";
import { HapticTapButton } from "../shellPrimitives";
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

const BLAME_SLICE_COUNT = 28;
const VERNIER_TICK_COUNT = 28;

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

function formatRailAnchor(ms: number, windowHours: number): string {
    const d = new Date(ms);
    if (windowHours > 24) {
        return d.toLocaleString([], { weekday: "short" });
    }
    const raw = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return raw.replace(/\s*[AP]M$/i, "");
}

function formatTickerParts(ms: number): { hm: string; sec: string; meridiem: string } {
    const d = new Date(ms);
    const hours24 = d.getHours();
    let h = hours24 % 12;
    if (h === 0) h = 12;
    const m = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    return { hm: `${h}:${m}`, sec: s, meridiem: hours24 >= 12 ? "PM" : "AM" };
}

function formatQuietGap(durationMs: number): string {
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

    // ── Full-height Interactive Right-Edge Blame & Vernier Rail ────────────────
    const railRef = useRef<HTMLDivElement>(null);
    const feedScrollRef = useRef<HTMLDivElement>(null);
    const eventRowRefs = useRef<Map<string, HTMLElement>>(new Map());
    const lastRailHapticSliceRef = useRef<number | null>(null);
    const lastDetentEventIdRef = useRef<string | null>(null);

    // ── Swipe-Down Drawer Gesture (Dismiss Timeline → Live) ───────────────────
    const [drawerDragY, setDrawerDragY] = useState(0);
    const drawerSwipeRef = useRef<{ startX: number; startY: number; fromFeed: boolean } | null>(null);

    const handleDrawerTouchStart = useCallback(
        (e: React.TouchEvent<HTMLDivElement>, fromFeed: boolean) => {
            if (!onJumpLive || e.touches.length !== 1) return;
            if (fromFeed && (feedScrollRef.current?.scrollTop ?? 0) > 2) return;
            const t = e.touches[0];
            if (!t) return;
            drawerSwipeRef.current = { startX: t.clientX, startY: t.clientY, fromFeed };
        },
        [onJumpLive],
    );

    const handleDrawerTouchMove = useCallback(
        (e: React.TouchEvent<HTMLDivElement>) => {
            const sw = drawerSwipeRef.current;
            if (!sw || e.touches.length !== 1) return;
            const t = e.touches[0];
            if (!t) return;
            const dy = t.clientY - sw.startY;
            const dx = Math.abs(t.clientX - sw.startX);
            if (dy <= 0 || dx > Math.abs(dy) * 1.1) {
                if (drawerDragY !== 0) setDrawerDragY(0);
                if (sw.fromFeed && dy < -8) {
                    drawerSwipeRef.current = null;
                }
                return;
            }
            if (sw.fromFeed && (feedScrollRef.current?.scrollTop ?? 0) > 2) {
                drawerSwipeRef.current = null;
                setDrawerDragY(0);
                return;
            }
            // Dampened elastic follow up to 96px downward
            setDrawerDragY(Math.min(96, Math.round(dy * 0.65)));
        },
        [drawerDragY],
    );

    const handleDrawerTouchEnd = useCallback(() => {
        const sw = drawerSwipeRef.current;
        drawerSwipeRef.current = null;
        if (!sw) return;
        const threshold = sw.fromFeed ? 46 : 30;
        const pulled = drawerDragY;
        setDrawerDragY(0);
        if (pulled >= threshold && onJumpLive) {
            hapticTap("medium");
            playTactileTick("detent");
            onJumpLive();
        }
    }, [drawerDragY, onJumpLive]);

    const spanMs = Math.max(1, windowEnd - windowStart);

    const pointerXToTimestamp = useCallback(
        (clientX: number): number => {
            const rect = trackRef.current?.getBoundingClientRect();
            if (!rect || rect.width <= 0) return scrubTs;
            const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
            return Math.floor(windowStart + ratio * spanMs);
        },
        [scrubTs, spanMs, windowStart],
    );

    // Top of rail (0%) = windowEnd (NOW); bottom of rail (100%) = windowStart.
    // Applies subtle magnetic detent pull when thumb passes over a detection block.
    const pointerYToScrubTarget = useCallback(
        (clientY: number): { ts: number; detentEvent: CameraTimelineEvent | null } => {
            const rect = railRef.current?.getBoundingClientRect();
            if (!rect || rect.height <= 0) return { ts: scrubTs, detentEvent: null };
            const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
            const rawTs = Math.floor(windowEnd - ratio * spanMs);

            // Magnetic pull zone (~1.8% of rail height) catches cleanly onto detections
            const pullMs = Math.max(15_000, Math.round(spanMs * 0.018));
            let matched: CameraTimelineEvent | null = null;
            let bestDist = pullMs;
            for (const ev of filteredTimelineEvents) {
                const evEnd = ev.end_ms ?? ev.start_ms + 15_000;
                const dist =
                    rawTs >= ev.start_ms && rawTs <= evEnd
                        ? 0
                        : Math.min(Math.abs(rawTs - ev.start_ms), Math.abs(rawTs - evEnd));
                if (dist <= bestDist) {
                    bestDist = dist;
                    matched = ev;
                    if (dist === 0) break;
                }
            }
            if (matched) {
                return { ts: matched.start_ms, detentEvent: matched };
            }
            return { ts: rawTs, detentEvent: null };
        },
        [filteredTimelineEvents, scrubTs, spanMs, windowEnd],
    );

    const tsToFromNowPct = useCallback(
        (ts: number): number => {
            const clamped = Math.min(windowEnd, Math.max(windowStart, ts));
            return ((windowEnd - clamped) / spanMs) * 100;
        },
        [spanMs, windowEnd, windowStart],
    );

    const scrubRatio = Math.min(1, Math.max(0, (scrubTs - windowStart) / spanMs));
    const playheadFromNowPct = tsToFromNowPct(scrubTs);

    const activeEvent = useMemo(() => {
        if (!effectiveClipEventId) return null;
        return filteredTimelineEvents.find((ev) => ev.id === effectiveClipEventId) ?? null;
    }, [effectiveClipEventId, filteredTimelineEvents]);

    const scrubbingMatchEvent = useMemo(() => {
        if (!isScrubbing || filteredTimelineEvents.length === 0) return null;
        const toleranceMs = Math.max(20_000, Math.round(spanMs * 0.02));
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
    }, [filteredTimelineEvents, isScrubbing, scrubTs, spanMs]);

    // Auto-scroll the left blame-stream smoothly to keep the magnetically hovered detection in view
    useEffect(() => {
        if (!isScrubbing || !scrubbingMatchEvent) return;
        const row = eventRowRefs.current.get(scrubbingMatchEvent.id);
        if (row && typeof row.scrollIntoView === "function") {
            row.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }, [isScrubbing, scrubbingMatchEvent]);

    // 28 IDE Blame History Slices covering the full 0%..100% height with age-graded heat
    const blameSlices = useMemo(() => {
        const sliceMs = spanMs / BLAME_SLICE_COUNT;
        const slices: Array<{
            idx: number;
            ageRatio: number;
            activityCount: number;
            dominantColor: string | null;
        }> = [];
        for (let i = 0; i < BLAME_SLICE_COUNT; i += 1) {
            const sliceEnd = windowEnd - i * sliceMs;
            const sliceStart = sliceEnd - sliceMs;
            let activityCount = 0;
            let dominantColor: string | null = null;
            for (const ev of filteredTimelineEvents) {
                const evEnd = ev.end_ms ?? ev.start_ms + 15_000;
                if (ev.start_ms <= sliceEnd && evEnd >= sliceStart) {
                    activityCount += 1;
                    if (!dominantColor) dominantColor = eventAppearance(ev).color;
                }
            }
            slices.push({
                idx: i,
                ageRatio: i / Math.max(1, BLAME_SLICE_COUNT - 1),
                activityCount,
                dominantColor,
            });
        }
        return slices;
    }, [filteredTimelineEvents, spanMs, windowEnd]);

    // Clean round-clock anchors along the right rail (e.g. 5:00, 4:00, 3:00, 2:00, 1:00 — never colliding with NOW)
    const railAnchors = useMemo(() => {
        const stepMs =
            windowHours <= 0.25
                ? 5 * 60_000
                : windowHours <= 1
                  ? 15 * 60_000
                  : windowHours <= 6
                    ? 90 * 60_000
                    : windowHours <= 24
                      ? 6 * 3_600_000
                      : 24 * 3_600_000;
        const firstAnchor = Math.floor(windowEnd / stepMs) * stepMs;
        const anchors: Array<{ key: string; topPct: number; label: string }> = [];
        for (let t = firstAnchor; t >= windowStart; t -= stepMs) {
            const topPct = tsToFromNowPct(t);
            if (topPct < 10 || topPct > 96) continue;
            anchors.push({
                key: `anc-${t}`,
                topPct,
                label: formatRailAnchor(t, windowHours),
            });
            if (anchors.length >= 6) break;
        }
        return anchors;
    }, [tsToFromNowPct, windowEnd, windowHours, windowStart]);

    // Exact proportional detection markers overlaid on the right-edge IDE blame bar
    const railEventMarks = useMemo(() => {
        return filteredTimelineEvents.slice(0, 80).map((ev) => {
            const endMs = ev.end_ms ?? ev.start_ms + 15_000;
            const topPct = tsToFromNowPct(Math.min(windowEnd, endMs));
            const botPct = tsToFromNowPct(Math.max(windowStart, ev.start_ms));
            const heightPct = Math.max(1.1, Math.abs(botPct - topPct));
            return {
                ev,
                topPct: Math.min(topPct, botPct),
                heightPct,
                color: eventAppearance(ev).color,
            };
        });
    }, [filteredTimelineEvents, tsToFromNowPct, windowEnd, windowStart]);

    // Dense chronological feed items: borderless event rows + compact inline quiet-gap dividers
    const feedItems = useMemo(() => {
        const items: Array<
            { kind: "event"; ev: CameraTimelineEvent } | { kind: "quiet"; key: string; label: string }
        > = [];
        const events = filteredTimelineEvents.slice(0, 80);
        const minQuietMs = Math.max(10 * 60_000, Math.round(spanMs * 0.06));

        for (let i = 0; i < events.length; i += 1) {
            const ev = events[i];
            if (!ev) continue;
            if (i === 0) {
                const sinceNowMs = windowEnd - (ev.end_ms ?? ev.start_ms);
                if (sinceNowMs >= minQuietMs) {
                    items.push({
                        kind: "quiet",
                        key: `q-now-${ev.id}`,
                        label: `${formatQuietGap(sinceNowMs)} since last event`,
                    });
                }
            }
            items.push({ kind: "event", ev });
            const nextEv = events[i + 1];
            if (nextEv) {
                const gapMs = ev.start_ms - (nextEv.end_ms ?? nextEv.start_ms);
                if (gapMs >= minQuietMs) {
                    items.push({
                        kind: "quiet",
                        key: `q-${ev.id}-${nextEv.id}`,
                        label: formatQuietGap(gapMs),
                    });
                }
            }
        }
        return items;
    }, [filteredTimelineEvents, spanMs, windowEnd]);

    const currentWindowLabel =
        WINDOW_OPTIONS.find((w) => w.hours === windowHours)?.label ?? `${windowHours}h`;
    const currentFilterLabel = FILTER_OPTIONS.find((f) => f.id === timelineFilter)?.label ?? "All";
    const showReturnLive = Boolean(onJumpLive) && windowEnd - scrubTs > 20_000;
    const ticker = formatTickerParts(scrubTs);
    const activeEventLabel = isScrubbing
        ? scrubbingMatchEvent
            ? eventAppearance(scrubbingMatchEvent).label
            : "Scrubbing"
        : activeEvent
          ? eventAppearance(activeEvent).label
          : null;

    return (
        <div
            style={
                drawerDragY > 0
                    ? { transform: `translateY(${drawerDragY}px)`, transition: "none" }
                    : {
                          transform: "translateY(0px)",
                          transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                      }
            }
            className={`relative flex flex-col bg-[var(--bg-canvas)] ${
                orientation === "vertical" ? "min-h-0 flex-1" : "shrink-0"
            }`}
        >
            {/* Seamless Drawer Grabber + Authoritative Ticker Strip (swipe down for Live) */}
            <div
                onTouchStart={(e) => handleDrawerTouchStart(e, false)}
                onTouchMove={handleDrawerTouchMove}
                onTouchEnd={handleDrawerTouchEnd}
                onTouchCancel={handleDrawerTouchEnd}
                className="relative shrink-0 border-y border-[var(--border-subtle)]/55 bg-[var(--bg-surface-solid)] px-3 pt-1.5 pb-1.5"
            >
                {onJumpLive && (
                    <div aria-hidden="true" className="mb-1 flex justify-center">
                        <span className="h-[3.5px] w-9 rounded-full bg-[var(--border-strong)]/80" />
                    </div>
                )}
                <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                        <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                isScrubbing
                                    ? "bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                                    : "bg-[var(--accent)]"
                            }`}
                        />
                        <div className="flex items-baseline font-mono tabular-nums">
                            <span className="text-[12px] font-bold tracking-tight text-[var(--text-primary)]">
                                {ticker.hm}
                            </span>
                            <span className="text-[11px] font-bold text-[var(--accent)]">:{ticker.sec}</span>
                            <span className="ml-1 text-[9.5px] font-medium text-[var(--text-muted)]">
                                {ticker.meridiem}
                            </span>
                        </div>
                        {activeEventLabel && (
                            <span className="truncate text-[11px] font-medium text-[var(--text-muted)]">
                                · {activeEventLabel}
                            </span>
                        )}
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                        <HapticTapButton
                            onClick={() => setOpenMenu((m) => (m === "range" ? null : "range"))}
                            ariaExpanded={openMenu === "range"}
                            ariaLabel="Change timeline range"
                            className="inline-flex cursor-pointer items-center gap-0.5 font-mono text-[11px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                        >
                            <span>{currentWindowLabel}</span>
                            <span aria-hidden="true" className="text-[9px] text-[var(--text-muted)]">
                                ▾
                            </span>
                        </HapticTapButton>

                        <HapticTapButton
                            onClick={() => setOpenMenu((m) => (m === "filter" ? null : "filter"))}
                            ariaExpanded={openMenu === "filter"}
                            ariaLabel="Filter timeline detections"
                            className={`inline-flex cursor-pointer items-center gap-0.5 text-[11.5px] font-semibold transition ${
                                timelineFilter === "all"
                                    ? "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    : "text-[var(--accent)]"
                            }`}
                        >
                            <span>{currentFilterLabel}</span>
                            <span aria-hidden="true" className="text-[9px] opacity-70">
                                ▾
                            </span>
                        </HapticTapButton>

                        {showReturnLive && onJumpLive && (
                            <HapticTapButton
                                onClick={onJumpLive}
                                ariaLabel="Jump to Live view"
                                className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[var(--status-ok)] transition hover:brightness-110"
                            >
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />
                                <span>Live</span>
                            </HapticTapButton>
                        )}
                    </div>
                </div>

                {/* Clean Inline Popover for Range or Filter */}
                {openMenu && (
                    <>
                        <button
                            type="button"
                            aria-label="Close timeline menu"
                            onClick={() => setOpenMenu(null)}
                            className="fixed inset-0 z-30 cursor-default bg-transparent"
                        />
                        {openMenu === "range" ? (
                            <div className="absolute top-full right-3 z-50 mt-1 flex items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-xl">
                                {WINDOW_OPTIONS.map((w) => (
                                    <HapticTapButton
                                        key={w.hours}
                                        onClick={() => {
                                            setOpenMenu(null);
                                            onSelectWindowHours(w.hours);
                                        }}
                                        className={`inline-flex h-7 cursor-pointer items-center justify-center rounded-lg px-2.5 font-mono text-[11px] font-semibold transition ${
                                            windowHours === w.hours
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {w.label}
                                    </HapticTapButton>
                                ))}
                            </div>
                        ) : (
                            <div className="absolute top-full right-3 z-50 mt-1 flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 shadow-xl">
                                {FILTER_OPTIONS.map((opt) => {
                                    const active = timelineFilter === opt.id;
                                    return (
                                        <HapticTapButton
                                            key={opt.id}
                                            onClick={() => {
                                                setOpenMenu(null);
                                                onChangeTimelineFilter(opt.id);
                                            }}
                                            className={`inline-flex h-7 cursor-pointer items-center justify-center rounded-lg px-2.5 text-[11px] font-semibold transition ${
                                                active
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {opt.label}
                                        </HapticTapButton>
                                    );
                                })}
                            </div>
                        )}
                    </>
                )}
            </div>

            {timelineError ? (
                <div className="m-3 rounded-xl border border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] px-3 py-2 text-[12.5px] text-[var(--status-warn)]">
                    {(timelineError as Error).message}
                </div>
            ) : orientation === "vertical" ? (
                /* ── Zero-Void Edge-to-Edge Blame Stream + Full-Height Interactive Ticker Rail ── */
                <div
                    data-timeline-orientation="vertical"
                    className="relative flex min-h-0 w-full flex-1 overflow-hidden bg-[var(--bg-canvas)]"
                >
                    {/* Left/Main Pane: Dense, Zero-Void Chronological Blame-Stream of Detections */}
                    <div
                        ref={feedScrollRef}
                        onTouchStart={(e) => handleDrawerTouchStart(e, true)}
                        onTouchMove={handleDrawerTouchMove}
                        onTouchEnd={handleDrawerTouchEnd}
                        onTouchCancel={handleDrawerTouchEnd}
                        className="no-scrollbar min-w-0 flex-1 overflow-y-auto overscroll-contain pb-[max(1rem,env(safe-area-inset-bottom,0px))]"
                    >
                        {timelineLoading && feedItems.length === 0 ? (
                            <div className="px-4 py-8 font-mono text-[11.5px] text-[var(--text-muted)]">
                                Loading recorded timeline…
                            </div>
                        ) : feedItems.length === 0 ? (
                            <div className="px-4 py-8 text-[12.5px] text-[var(--text-muted)]">
                                No {timelineFilter === "all" ? "" : `${timelineFilter} `}detections in{" "}
                                {currentWindowLabel}. Slide along the right blame rail to scrub any moment.
                            </div>
                        ) : (
                            feedItems.map((item) => {
                                if (item.kind === "quiet") {
                                    return (
                                        <div
                                            key={item.key}
                                            className="flex h-7 items-center gap-2.5 border-b border-[var(--border-subtle)]/20 bg-[var(--bg-surface-solid)]/25 px-3"
                                        >
                                            <span className="h-[1px] w-3 bg-[var(--border-strong)]/60" />
                                            <span className="font-mono text-[9.5px] tracking-wider uppercase text-[var(--text-muted)]/70">
                                                {item.label}
                                            </span>
                                            <span className="h-[1px] flex-1 bg-[var(--border-subtle)]/25" />
                                        </div>
                                    );
                                }

                                const { ev } = item;
                                const app = eventAppearance(ev);
                                const isActive = effectiveClipEventId === ev.id;
                                const isScrubHovered = isScrubbing && scrubbingMatchEvent?.id === ev.id;
                                const highlighted = isActive || isScrubHovered;
                                return (
                                    <div
                                        key={ev.id}
                                        ref={(node) => {
                                            if (node) {
                                                eventRowRefs.current.set(ev.id, node);
                                            } else {
                                                eventRowRefs.current.delete(ev.id);
                                            }
                                        }}
                                    >
                                        <HapticTapButton
                                            scrollSafe
                                            hapticStyle="light"
                                            onClick={() => {
                                                playTactileTick("detent");
                                                onPlayEvent(
                                                    ev.start_ms,
                                                    `${app.label} • ${formatClock(ev.start_ms)}`,
                                                    ev.id,
                                                    ev.end_ms,
                                                );
                                            }}
                                            className={`relative flex w-full cursor-pointer items-center gap-3 border-b border-[var(--border-subtle)]/25 py-2 pr-3 pl-3.5 text-left transition active:scale-[0.99] ${
                                                highlighted
                                                    ? "bg-[var(--bg-surface-solid)]"
                                                    : "bg-transparent hover:bg-[var(--bg-surface-solid)]/55"
                                            }`}
                                        >
                                            {/* Flush-left IDE Blame Semantic Bar */}
                                            <span
                                                aria-hidden="true"
                                                style={{
                                                    backgroundColor: highlighted
                                                        ? "var(--accent)"
                                                        : app.color,
                                                    opacity: highlighted ? 1 : 0.72,
                                                }}
                                                className={`absolute inset-y-0 left-0 transition-all ${
                                                    highlighted ? "w-[4px]" : "w-[2.5px]"
                                                }`}
                                            />

                                            {/* Crisp 16:9 Thumbnail */}
                                            <div className="relative h-[50px] w-[88px] shrink-0 overflow-hidden rounded-[5px] bg-[var(--bg-terminal)] ring-1 ring-inset ring-white/10">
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

                                            {/* Crisp 2-Line Typography */}
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="flex min-w-0 items-center gap-1.5">
                                                        <span className="truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                                            {app.label}
                                                        </span>
                                                        {highlighted && (
                                                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
                                                        )}
                                                    </div>
                                                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                                        {formatRelativeAgo(ev.start_ms, windowEnd)}
                                                    </span>
                                                </div>
                                                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                                                    <span>{formatClock(ev.start_ms)}</span>
                                                    {typeof ev.score === "number" && ev.score > 0 && (
                                                        <span className="text-[10px] text-[var(--text-muted)]/70">
                                                            · {Math.round(ev.score)}%
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </HapticTapButton>
                                    </div>
                                );
                            })
                        )}
                        {feedItems.length > 0 && (
                            <div className="px-3.5 pt-3 pb-2 font-mono text-[9.5px] tracking-wide uppercase text-[var(--text-muted)]/55">
                                {filteredTimelineEvents.length}{" "}
                                {filteredTimelineEvents.length === 1 ? "event" : "events"} in{" "}
                                {currentWindowLabel} · Drag right rail to scrub anywhere
                            </div>
                        )}
                    </div>

                    {/* Right Edge (flush right): Full-Height Interactive IDE Blame Heat Bar + Vernier Ticker */}
                    <div
                        ref={railRef}
                        role="slider"
                        tabIndex={0}
                        aria-orientation="vertical"
                        aria-label="Scroll vertical camera timeline"
                        aria-valuemin={windowStart}
                        aria-valuemax={windowEnd}
                        aria-valuenow={scrubTs}
                        onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            const { ts, detentEvent } = pointerYToScrubTarget(e.clientY);
                            lastRailHapticSliceRef.current = Math.floor(
                                ((windowEnd - ts) / spanMs) * BLAME_SLICE_COUNT,
                            );
                            lastDetentEventIdRef.current = detentEvent?.id ?? null;
                            hapticTap(detentEvent ? "medium" : "light");
                            playTactileTick(detentEvent ? "detent" : "tick");
                            onScrubStart(ts);
                        }}
                        onPointerMove={(e) => {
                            if (!isScrubbing) return;
                            const { ts, detentEvent } = pointerYToScrubTarget(e.clientY);
                            if (detentEvent && lastDetentEventIdRef.current !== detentEvent.id) {
                                lastDetentEventIdRef.current = detentEvent.id;
                                hapticTap("medium");
                                playTactileTick("detent");
                            } else if (!detentEvent) {
                                lastDetentEventIdRef.current = null;
                                const slice = Math.floor(((windowEnd - ts) / spanMs) * BLAME_SLICE_COUNT);
                                if (lastRailHapticSliceRef.current !== slice) {
                                    lastRailHapticSliceRef.current = slice;
                                    hapticTap("light");
                                    playTactileTick("tick");
                                }
                            }
                            onScrubMove(ts);
                        }}
                        onPointerUp={(e) => {
                            if (!isScrubbing) return;
                            e.currentTarget.releasePointerCapture(e.pointerId);
                            lastRailHapticSliceRef.current = null;
                            lastDetentEventIdRef.current = null;
                            const { ts, detentEvent } = pointerYToScrubTarget(e.clientY);
                            hapticTap(detentEvent ? "medium" : "light");
                            playTactileTick(detentEvent ? "detent" : "tick");
                            onScrubEnd(ts);
                        }}
                        onPointerCancel={() => {
                            if (!isScrubbing) return;
                            lastRailHapticSliceRef.current = null;
                            lastDetentEventIdRef.current = null;
                            onScrubEnd(scrubTs);
                        }}
                        className="relative w-[68px] shrink-0 cursor-ns-resize border-l border-[var(--border-subtle)]/45 bg-[var(--bg-surface-solid)]/60 touch-none select-none"
                    >
                        {/* 28 Age-Graded IDE Blame Heat Slices (Full-Height Top-to-Bottom Overview Bar) */}
                        <div
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2 bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] left-[7px] flex w-[9px] flex-col gap-[1.5px]"
                        >
                            {blameSlices.map((s) => {
                                const recency = Math.round((1 - s.ageRatio) * 32 + 9);
                                const bg =
                                    s.activityCount > 0
                                        ? `color-mix(in srgb, ${s.dominantColor ?? "var(--accent)"} 45%, var(--bg-subtle))`
                                        : `color-mix(in srgb, var(--status-info) ${recency}%, var(--bg-subtle))`;
                                return (
                                    <span
                                        key={s.idx}
                                        style={{ backgroundColor: bg }}
                                        className="min-h-0 flex-1 rounded-[1px]"
                                    />
                                );
                            })}
                        </div>

                        {/* Vivid Semantic Detection Bars Overlaid Precisely on the IDE Blame Column */}
                        <div
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2 bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] left-[7px] w-[9px]"
                        >
                            {railEventMarks.map((m) => {
                                const isDetent =
                                    (isScrubbing && scrubbingMatchEvent?.id === m.ev.id) ||
                                    effectiveClipEventId === m.ev.id;
                                return (
                                    <span
                                        key={`rm-${m.ev.id}`}
                                        style={{
                                            top: `${m.topPct}%`,
                                            height: `${m.heightPct}%`,
                                            backgroundColor: m.color,
                                            transform: isDetent ? "scaleX(1.35)" : undefined,
                                        }}
                                        className={`absolute inset-x-0 rounded-[1.5px] transition-transform duration-100 ${
                                            isDetent ? "shadow-[0_0_8px_currentColor]" : "shadow-sm"
                                        }`}
                                    />
                                );
                            })}
                        </div>

                        {/* Top "NOW" Cap on the Right Rail */}
                        <div
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2 right-[12px] left-[20px] flex items-center justify-end gap-1"
                        >
                            <span className="font-mono text-[8.5px] font-bold tracking-wider uppercase text-[var(--status-ok)]">
                                Now
                            </span>
                        </div>

                        {/* Clean Evenly Spaced Clock Anchors Along the Right Rail */}
                        <div
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2 right-[12px] bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] left-[18px]"
                        >
                            {railAnchors.map((anc) => (
                                <span
                                    key={anc.key}
                                    style={{ top: `${anc.topPct}%` }}
                                    className="absolute right-0 -translate-y-1/2 font-mono text-[9.5px] font-medium tabular-nums text-[var(--text-muted)]"
                                >
                                    {anc.label}
                                </span>
                            ))}
                        </div>

                        {/* 3-Tier Machined Vernier Ticks with Digital-Crown Gaussian Wave Under Thumb */}
                        <div
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2 right-0 bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] w-[18px]"
                        >
                            {Array.from({ length: VERNIER_TICK_COUNT + 1 }).map((_, idx) => {
                                const pct = (idx / VERNIER_TICK_COUNT) * 100;
                                const isMajor = idx % 7 === 0;
                                const isMid = !isMajor && idx % 7 === 3;
                                const baseW = isMajor ? 10 : isMid ? 6.5 : 4;
                                const dist = Math.abs(pct - playheadFromNowPct);
                                // Smooth Apple Watch Digital Crown wave elongation while dragging
                                const waveBoost = isScrubbing
                                    ? Math.max(0, 8 * Math.exp(-(dist * dist) / 28))
                                    : 0;
                                const widthPx = +(baseW + waveBoost).toFixed(1);
                                const isNearThumb = isScrubbing && dist < 5.5;
                                return (
                                    <span
                                        key={`vt-${idx}`}
                                        style={{
                                            top: `${pct}%`,
                                            width: `${widthPx}px`,
                                        }}
                                        className={`absolute right-0 h-[1px] -translate-y-1/2 transition-[width,background-color] duration-75 ${
                                            isNearThumb
                                                ? "bg-[var(--accent)]"
                                                : isMajor
                                                  ? "bg-[var(--text-muted)]/80"
                                                  : isMid
                                                    ? "bg-[var(--border-strong)]/80"
                                                    : "bg-[var(--border-strong)]/45"
                                        }`}
                                    />
                                );
                            })}
                        </div>

                        {/* Machined Playhead Indicator Gliding Smoothly Along the Full Rail */}
                        <div
                            aria-hidden="true"
                            className="pointer-events-none absolute top-2 right-0 bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] left-0"
                        >
                            <div
                                style={{ top: `${playheadFromNowPct}%` }}
                                className="absolute inset-x-0 z-20 flex -translate-y-1/2 items-center"
                            >
                                <span
                                    className={`-ml-1 rotate-45 bg-[var(--accent)] shadow-[0_0_8px_var(--accent)] transition-transform duration-100 ${
                                        isScrubbing ? "h-2.5 w-2.5 scale-110" : "h-2 w-2"
                                    }`}
                                />
                                <span className="h-[2px] flex-1 bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]" />
                            </div>

                            {/* Magnified Tactile Scrub Loupe with Live Event Thumbnail Floating Left of Thumb */}
                            {isScrubbing && (
                                <div
                                    style={{
                                        top: `${Math.min(90, Math.max(10, playheadFromNowPct))}%`,
                                    }}
                                    className="absolute right-[74px] z-40 flex -translate-y-1/2 items-center gap-2 whitespace-nowrap rounded-xl border border-[var(--accent)]/85 bg-[var(--bg-elevated)] p-1.5 pr-2.5 shadow-2xl"
                                >
                                    {scrubbingMatchEvent?.has_thumbnail && (
                                        <img
                                            src={`/api/v1/resources/${encodeURIComponent(cameraId)}/events/${encodeURIComponent(scrubbingMatchEvent.id)}/thumbnail`}
                                            alt=""
                                            onError={(e) => {
                                                e.currentTarget.style.display = "none";
                                            }}
                                            className="h-8 w-14 shrink-0 rounded-[4px] bg-[var(--bg-terminal)] object-cover"
                                        />
                                    )}
                                    <div className="flex flex-col">
                                        <div className="font-mono text-[12px] font-bold leading-tight tabular-nums text-[var(--text-primary)]">
                                            {ticker.hm}
                                            <span className="text-[var(--accent)]">:{ticker.sec}</span>
                                            <span className="ml-1 text-[10px] font-medium text-[var(--text-muted)]">
                                                {ticker.meridiem}
                                            </span>
                                        </div>
                                        {scrubbingMatchEvent && (
                                            <span className="mt-0.5 text-[10px] font-semibold text-[var(--accent)]">
                                                {eventAppearance(scrubbingMatchEvent).label}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            ) : (
                /* ── Compact Horizontal Rail Fallback (edge-to-edge) ── */
                <div
                    data-timeline-orientation="horizontal"
                    className="space-y-2.5 overflow-y-auto px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]"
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
                                onScrubStart(pointerXToTimestamp(e.clientX));
                            }}
                            onPointerMove={(e) => {
                                if (!isScrubbing) return;
                                onScrubMove(pointerXToTimestamp(e.clientX));
                            }}
                            onPointerUp={(e) => {
                                if (!isScrubbing) return;
                                e.currentTarget.releasePointerCapture(e.pointerId);
                                onScrubEnd(pointerXToTimestamp(e.clientX));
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
                                        Math.min(99.5, ((ev.start_ms - windowStart) / spanMs) * 100),
                                    );
                                    const endMs = ev.end_ms ?? ev.start_ms + 15_000;
                                    const widthPct = Math.max(
                                        0.8,
                                        Math.min(100 - leftPct, ((endMs - ev.start_ms) / spanMs) * 100),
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
