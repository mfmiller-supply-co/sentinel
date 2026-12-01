import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import {
    Bell,
    Car,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Clock,
    Film,
    LayoutGrid,
    Package,
    Pause,
    PawPrint,
    Play,
    RefreshCw,
    RotateCcw,
    RotateCw,
    Rows2,
    User,
    X,
} from "lucide-react";
import { api, type CameraTimelineEvent, type Resource } from "../api/client";

type DetectionKind = "person" | "vehicle" | "animal" | "package" | "ring" | "motion";
type FilterKind = "all" | "person" | "vehicle" | "package" | "animal" | "ring";

interface UnifiedSyncEvent {
    id: string;
    cameraId: string;
    cameraName: string;
    startMs: number;
    endMs: number | null;
    hasThumbnail: boolean;
    kind: DetectionKind;
    label: string;
    color: string;
}

const SPEED_OPTIONS = [1, 2, 5, 10] as const;

function classifyTimelineEvent(ev: CameraTimelineEvent): {
    kind: DetectionKind;
    label: string;
    color: string;
} {
    if (ev.event_type === "ring") {
        return { kind: "ring", label: "Doorbell", color: "var(--status-err)" };
    }
    const smart = ev.smart_detect_types.map((s) => s.toLowerCase());
    if (smart.includes("person")) {
        return { kind: "person", label: "Person", color: "var(--accent)" };
    }
    if (smart.includes("vehicle")) {
        return { kind: "vehicle", label: "Vehicle", color: "var(--status-info)" };
    }
    if (smart.includes("package")) {
        return { kind: "package", label: "Package", color: "var(--status-ok)" };
    }
    if (smart.includes("animal")) {
        return { kind: "animal", label: "Animal", color: "var(--chart-6)" };
    }
    return { kind: "motion", label: "Motion", color: "var(--status-warn)" };
}

function DetectionGlyph({ kind, className = "h-3 w-3" }: { kind: DetectionKind; className?: string }) {
    switch (kind) {
        case "person":
            return <User className={className} />;
        case "vehicle":
            return <Car className={className} />;
        case "package":
            return <Package className={className} />;
        case "animal":
            return <PawPrint className={className} />;
        case "ring":
            return <Bell className={className} />;
        default:
            return <Film className={className} />;
    }
}

function formatSyncClock(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
    });
}

function formatShortClock(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

function formatSyncDate(ms: number): string {
    const target = new Date(ms);
    const today = new Date();
    if (
        target.getFullYear() === today.getFullYear() &&
        target.getMonth() === today.getMonth() &&
        target.getDate() === today.getDate()
    ) {
        return "Today";
    }
    return target.toLocaleDateString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
    });
}

/**
 * Double-buffered historical frame viewer: keeps the last decoded frame visible
 * while the next scrubbed timestamp decodes off-screen so scrubbing never flashes blank.
 */
function SyncFrameImage({
    cameraId,
    timestampMs,
    alt,
}: {
    cameraId: string;
    timestampMs: number;
    alt: string;
}) {
    const targetSrc = `/api/v1/resources/${encodeURIComponent(cameraId)}/snapshot-at?ts=${Math.floor(timestampMs)}`;
    const [displayedSrc, setDisplayedSrc] = useState<string>(targetSrc);
    const [loadedFirst, setLoadedFirst] = useState(false);

    useEffect(() => {
        if (targetSrc === displayedSrc) return;
        let cancelled = false;
        const img = new Image();
        img.decoding = "async";
        img.onload = () => {
            if (!cancelled) {
                setDisplayedSrc(targetSrc);
                setLoadedFirst(true);
            }
        };
        img.onerror = () => {
            if (!cancelled) {
                setLoadedFirst(true);
            }
        };
        img.src = targetSrc;
        return () => {
            cancelled = true;
        };
    }, [displayedSrc, targetSrc]);

    const isUpdating = loadedFirst && displayedSrc !== targetSrc;

    return (
        <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
            {!loadedFirst && <div className="sentinel-shimmer absolute inset-0 opacity-70" />}
            <img
                src={displayedSrc}
                alt={alt}
                draggable={false}
                decoding="async"
                onLoad={() => setLoadedFirst(true)}
                className={`h-full w-full select-none object-cover transition-transform duration-200 group-hover:scale-[1.015] ${
                    loadedFirst ? "opacity-100" : "opacity-0"
                }`}
            />
            {isUpdating && (
                <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-2 right-2 h-2 w-2 animate-pulse rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                />
            )}
        </div>
    );
}

export function MultiCamSyncModal({
    cameras,
    onOpenCameraAt,
    onClose,
}: {
    cameras: Resource[];
    onOpenCameraAt: (cam: Resource, timestampMs: number, eventId?: string | null) => void;
    onClose: () => void;
}) {
    const [windowHours, setWindowHours] = useState<number>(6);
    const [anchorNow, setAnchorNow] = useState<number>(() => Date.now());
    const windowStart = anchorNow - windowHours * 3_600 * 1000;
    const windowEnd = anchorNow;

    const [scrubTs, setScrubTs] = useState<number>(() => Date.now() - 60_000);
    const [commitTs, setCommitTs] = useState<number>(() => Date.now() - 60_000);
    const [isScrubbing, setIsScrubbing] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [stepSpeed, setStepSpeed] = useState<(typeof SPEED_OPTIONS)[number]>(2);
    const [filter, setFilter] = useState<FilterKind>("all");
    const [mobileTwoUp, setMobileTwoUp] = useState<boolean>(() => cameras.length >= 3);
    const [eventsStripOpen, setEventsStripOpen] = useState<boolean>(true);

    const trackRef = useRef<HTMLDivElement>(null);
    const debounceRef = useRef<number | null>(null);

    // Fetch recorded timelines across all cameras in parallel
    const timelineQueries = useQueries({
        queries: cameras.map((cam) => ({
            queryKey: ["camera-timeline", cam.id, windowStart, windowEnd],
            queryFn: () => api.cameraTimeline(cam.id, windowStart, windowEnd),
            staleTime: 30_000,
            retry: false,
        })),
    });

    const isLoadingTimelines = timelineQueries.some((q) => q.isLoading);

    const allEvents = useMemo<UnifiedSyncEvent[]>(() => {
        const merged: UnifiedSyncEvent[] = [];
        cameras.forEach((cam, idx) => {
            const rows = timelineQueries[idx]?.data ?? [];
            for (const ev of rows) {
                const cls = classifyTimelineEvent(ev);
                merged.push({
                    id: ev.id,
                    cameraId: cam.id,
                    cameraName: cam.name,
                    startMs: ev.start_ms,
                    endMs: ev.end_ms ?? null,
                    hasThumbnail: ev.has_thumbnail,
                    kind: cls.kind,
                    label: cls.label,
                    color: cls.color,
                });
            }
        });
        merged.sort((a, b) => b.startMs - a.startMs);
        return merged;
    }, [cameras, timelineQueries]);

    const filteredEvents = useMemo(() => {
        if (filter === "all") return allEvents;
        return allEvents.filter((ev) => ev.kind === filter);
    }, [allEvents, filter]);

    // Map each camera to the detection active around the currently viewed timestamp (±6s window)
    const activeEventByCam = useMemo(() => {
        const map = new Map<string, UnifiedSyncEvent>();
        for (const ev of filteredEvents) {
            if (map.has(ev.cameraId)) continue;
            const end = ev.endMs && ev.endMs > ev.startMs ? ev.endMs : ev.startMs + 15_000;
            if (scrubTs >= ev.startMs - 5_000 && scrubTs <= end + 5_000) {
                map.set(ev.cameraId, ev);
            }
        }
        return map;
    }, [filteredEvents, scrubTs]);

    const commitTimestamp = useCallback((nextTs: number) => {
        setScrubTs(nextTs);
        setCommitTs(nextTs);
    }, []);

    const jumpBy = useCallback(
        (deltaMs: number) => {
            setPlaying(false);
            const next = Math.min(windowEnd - 2_000, Math.max(windowStart, scrubTs + deltaMs));
            commitTimestamp(next);
        },
        [commitTimestamp, scrubTs, windowEnd, windowStart],
    );

    const jumpToEvent = useCallback(
        (direction: -1 | 1) => {
            if (filteredEvents.length === 0) return;
            setPlaying(false);
            // filteredEvents is newest-first
            if (direction === -1) {
                // Find the newest event strictly older than current scrubTs - 3s
                const older = filteredEvents.find((ev) => ev.startMs < scrubTs - 3_000);
                const target = older ?? filteredEvents[filteredEvents.length - 1];
                if (target) commitTimestamp(target.startMs);
            } else {
                // Find the oldest event strictly newer than current scrubTs + 3s
                let newer: UnifiedSyncEvent | undefined;
                for (let i = filteredEvents.length - 1; i >= 0; i -= 1) {
                    const candidate = filteredEvents[i];
                    if (candidate && candidate.startMs > scrubTs + 3_000) {
                        newer = candidate;
                        break;
                    }
                }
                const target = newer ?? filteredEvents[0];
                if (target) commitTimestamp(target.startMs);
            }
        },
        [commitTimestamp, filteredEvents, scrubTs],
    );

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                onClose();
            } else if (e.key === " ") {
                e.preventDefault();
                setPlaying((p) => !p);
            } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                jumpBy(-15_000);
            } else if (e.key === "ArrowRight") {
                e.preventDefault();
                jumpBy(15_000);
            } else if (e.key === "[") {
                e.preventDefault();
                jumpToEvent(-1);
            } else if (e.key === "]") {
                e.preventDefault();
                jumpToEvent(1);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [jumpBy, jumpToEvent, onClose]);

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

    const pointerToTs = useCallback(
        (clientX: number): number => {
            const rect = trackRef.current?.getBoundingClientRect();
            if (!rect || rect.width <= 0) return scrubTs;
            const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
            return Math.floor(windowStart + ratio * (windowEnd - 2_000 - windowStart));
        },
        [scrubTs, windowEnd, windowStart],
    );

    const scheduleCommit = useCallback((nextTs: number) => {
        if (debounceRef.current !== null) {
            window.clearTimeout(debounceRef.current);
        }
        debounceRef.current = window.setTimeout(() => {
            setCommitTs(nextTs);
        }, 110);
    }, []);

    const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setPlaying(false);
        setIsScrubbing(true);
        const ts = pointerToTs(e.clientX);
        setScrubTs(ts);
        scheduleCommit(ts);
    };

    const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!isScrubbing) return;
        const ts = pointerToTs(e.clientX);
        setScrubTs(ts);
        scheduleCommit(ts);
    };

    const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!isScrubbing) return;
        setIsScrubbing(false);
        const ts = pointerToTs(e.clientX);
        if (debounceRef.current !== null) {
            window.clearTimeout(debounceRef.current);
            debounceRef.current = null;
        }
        commitTimestamp(ts);
    };

    const scrubRatio = Math.min(
        1,
        Math.max(0, (scrubTs - windowStart) / Math.max(1, windowEnd - 2_000 - windowStart)),
    );

    const cycleSpeed = () => {
        setStepSpeed((cur) => {
            const idx = SPEED_OPTIONS.indexOf(cur);
            return SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length] ?? 2;
        });
    };

    const handleRefreshNow = () => {
        const freshNow = Date.now();
        setAnchorNow(freshNow);
        for (const q of timelineQueries) {
            void q.refetch();
        }
    };

    return (
        <div className="fixed inset-0 z-[72] flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
            {/* Clean Compact Header (zero truncation or awkward wrap on mobile) */}
            <div className="shrink-0 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/94 px-3 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5 backdrop-blur-xl sm:px-5">
                <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close sync timeline"
                            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <X className="h-4.5 w-4.5" />
                        </button>
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <span className="truncate text-[15px] font-semibold tracking-tight">
                                    Sync Timeline
                                </span>
                                {playing && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--accent)]">
                                        {stepSpeed}×
                                    </span>
                                )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11.5px] tabular-nums text-[var(--accent)]">
                                <Clock className="h-3 w-3 shrink-0" />
                                <span className="truncate">
                                    {formatSyncDate(scrubTs)} · {formatSyncClock(scrubTs)}
                                </span>
                            </div>
                        </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                        {/* Mobile 2-up / 1-up grid density toggle */}
                        {cameras.length >= 2 && (
                            <button
                                type="button"
                                onClick={() => setMobileTwoUp((v) => !v)}
                                aria-label={
                                    mobileTwoUp ? "Switch to 1 camera per row" : "Switch to 2 cameras per row"
                                }
                                title={mobileTwoUp ? "Larger 1-up cards" : "Compact 2-up grid"}
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95 sm:hidden"
                            >
                                {mobileTwoUp ? (
                                    <Rows2 className="h-3.5 w-3.5" />
                                ) : (
                                    <LayoutGrid className="h-3.5 w-3.5" />
                                )}
                            </button>
                        )}

                        <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                            {[1, 6, 12, 24].map((hrs) => (
                                <button
                                    key={hrs}
                                    type="button"
                                    onClick={() => {
                                        setWindowHours(hrs);
                                        const minStart = anchorNow - hrs * 3_600 * 1000;
                                        if (scrubTs < minStart) {
                                            commitTimestamp(minStart);
                                        }
                                    }}
                                    className={`cursor-pointer rounded-full px-2 py-1 font-mono font-semibold transition sm:px-2.5 ${
                                        windowHours === hrs
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {hrs}h
                                </button>
                            ))}
                        </div>

                        <button
                            type="button"
                            onClick={handleRefreshNow}
                            aria-label="Refresh timelines"
                            title="Refresh events & latest timestamp"
                            className="hidden h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95 sm:flex"
                        >
                            <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Synchronized Camera Wall */}
            <div className="min-h-0 flex-1 overflow-y-auto p-2.5 sm:p-4">
                <div
                    className={`mx-auto grid max-w-[1600px] gap-2.5 sm:grid-cols-2 sm:gap-3.5 xl:grid-cols-2 ${
                        mobileTwoUp ? "grid-cols-2" : "grid-cols-1"
                    }`}
                >
                    {cameras.map((cam) => {
                        const activeEv = activeEventByCam.get(cam.id);
                        return (
                            <button
                                key={cam.id}
                                type="button"
                                onClick={() => onOpenCameraAt(cam, commitTs, activeEv?.id ?? null)}
                                className={`sentinel-surface-card group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl text-left transition active:scale-[0.99] ${
                                    activeEv
                                        ? "border-[var(--accent)]/75 ring-1 ring-[var(--accent)]/60"
                                        : "hover:border-[var(--accent)]/60"
                                }`}
                            >
                                <div className="relative w-full">
                                    <SyncFrameImage
                                        cameraId={cam.id}
                                        timestampMs={commitTs}
                                        alt={`${cam.name} at ${formatSyncClock(commitTs)}`}
                                    />

                                    {/* Active detection badge on the camera that actually saw activity here */}
                                    {activeEv && (
                                        <span
                                            style={{ backgroundColor: activeEv.color }}
                                            className="pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-fg)] shadow-sm"
                                        >
                                            <DetectionGlyph kind={activeEv.kind} className="h-3 w-3" />
                                            <span>{activeEv.label}</span>
                                        </span>
                                    )}

                                    <span className="sentinel-glass-bar pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text-primary)] opacity-90 transition group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)] sm:px-2.5 sm:py-1 sm:text-[11px]">
                                        <Play className="h-2.5 w-2.5 fill-current" />
                                        <span className={mobileTwoUp ? "hidden sm:inline" : ""}>
                                            Play Clip
                                        </span>
                                    </span>
                                </div>

                                <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-2 sm:px-3.5">
                                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)] sm:text-[13.5px]">
                                        {cam.name}
                                    </span>
                                    <span className="shrink-0 text-[11px] font-medium text-[var(--text-muted)]">
                                        {activeEv ? activeEv.label : "Tap for clip"}
                                    </span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Unified Multi-Camera Timeline Dock */}
            <div className="shrink-0 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/96 px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xl sm:px-5">
                <div className="mx-auto max-w-5xl space-y-2">
                    {/* Row 1: Filter Chips + Detections Strip Toggle */}
                    <div className="flex items-center justify-between gap-2">
                        <div className="no-scrollbar flex items-center gap-0.5 overflow-x-auto rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                            {(
                                [
                                    { id: "all", label: "All" },
                                    { id: "person", label: "Person" },
                                    { id: "vehicle", label: "Vehicle" },
                                    { id: "package", label: "Package" },
                                    { id: "animal", label: "Animal" },
                                    { id: "ring", label: "Ring" },
                                ] as const
                            ).map((opt) => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setFilter(opt.id)}
                                    className={`shrink-0 cursor-pointer rounded-full px-2.5 py-1 font-semibold transition ${
                                        filter === opt.id
                                            ? "sentinel-nav-pill-active"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>

                        <button
                            type="button"
                            onClick={() => setEventsStripOpen((v) => !v)}
                            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                        >
                            <span>
                                {isLoadingTimelines
                                    ? "Loading…"
                                    : `${filteredEvents.length} ${filteredEvents.length === 1 ? "event" : "events"}`}
                            </span>
                            {eventsStripOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                                <ChevronUp className="h-3.5 w-3.5" />
                            )}
                        </button>
                    </div>

                    {/* Optional Compact Unified Cross-Camera Detections Strip */}
                    {eventsStripOpen && filteredEvents.length > 0 && (
                        <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3 pb-0.5 sm:mx-0 sm:px-0">
                            {filteredEvents.slice(0, 30).map((ev) => {
                                const isNear =
                                    Math.abs(scrubTs - ev.startMs) <= 8_000 ||
                                    (ev.endMs !== null && scrubTs >= ev.startMs && scrubTs <= ev.endMs);
                                return (
                                    <button
                                        key={`${ev.cameraId}-${ev.id}`}
                                        type="button"
                                        onClick={() => {
                                            setPlaying(false);
                                            commitTimestamp(ev.startMs);
                                        }}
                                        className={`inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border px-2 py-1.5 text-left transition active:scale-95 ${
                                            isNear
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/60 ring-1 ring-[var(--accent)]/60"
                                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/80 hover:border-[var(--border-strong)]"
                                        }`}
                                    >
                                        <span
                                            style={{ backgroundColor: ev.color }}
                                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[var(--accent-fg)] shadow-sm"
                                        >
                                            <DetectionGlyph kind={ev.kind} className="h-3.5 w-3.5" />
                                        </span>
                                        <div className="min-w-0 leading-tight">
                                            <div className="max-w-[115px] truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                                {ev.cameraName}
                                            </div>
                                            <div className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                {ev.label} · {formatShortClock(ev.startMs)}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    {/* Row 2: Custom Touch-Friendly Event Scrubber Rail */}
                    <div className="space-y-1">
                        <div
                            ref={trackRef}
                            role="slider"
                            tabIndex={0}
                            aria-label="Synchronized multi-camera timeline scrubber"
                            aria-valuemin={windowStart}
                            aria-valuemax={windowEnd - 2_000}
                            aria-valuenow={scrubTs}
                            onPointerDown={handleTrackPointerDown}
                            onPointerMove={handleTrackPointerMove}
                            onPointerUp={handleTrackPointerUp}
                            onPointerCancel={handleTrackPointerUp}
                            className="relative flex h-11 cursor-ew-resize touch-none items-center rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] px-2.5"
                        >
                            {/* Floating time tooltip while dragging */}
                            {isScrubbing && (
                                <div
                                    style={{
                                        left: `${Math.min(86, Math.max(14, scrubRatio * 100))}%`,
                                    }}
                                    className="sentinel-glass-bar pointer-events-none absolute -top-9 -translate-x-1/2 rounded-full px-2.5 py-1 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)] shadow-md"
                                >
                                    {formatSyncClock(scrubTs)}
                                </div>
                            )}

                            {/* Base track + unified color-coded detection ticks */}
                            <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                {filteredEvents.map((ev) => {
                                    const span = Math.max(1, windowEnd - 2_000 - windowStart);
                                    const leftPct =
                                        ((Math.max(windowStart, ev.startMs) - windowStart) / span) * 100;
                                    const endPos =
                                        ev.endMs && ev.endMs > ev.startMs ? ev.endMs : ev.startMs + 15_000;
                                    const widthPct = Math.max(
                                        1.1,
                                        ((Math.min(windowEnd - 2_000, endPos) -
                                            Math.max(windowStart, ev.startMs)) /
                                            span) *
                                            100,
                                    );
                                    return (
                                        <span
                                            key={`tick-${ev.cameraId}-${ev.id}`}
                                            style={{
                                                left: `${leftPct}%`,
                                                width: `${widthPct}%`,
                                                backgroundColor: ev.color,
                                            }}
                                            className="absolute top-0 bottom-0 rounded-full opacity-95"
                                        />
                                    );
                                })}
                            </div>

                            {/* Playhead needle */}
                            <div
                                style={{ left: `calc(${scrubRatio * 100}% - 10px)` }}
                                className="pointer-events-none absolute top-1/2 flex h-9 w-5 -translate-y-1/2 items-center justify-center"
                            >
                                <span className="h-8 w-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]" />
                            </div>
                        </div>

                        {/* Clean non-wrapping rail labels */}
                        <div className="flex items-center justify-between px-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                            <span>{formatShortClock(windowStart)}</span>
                            <span className="text-[var(--text-secondary)]">{formatSyncClock(scrubTs)}</span>
                            <button
                                type="button"
                                onClick={() => {
                                    setPlaying(false);
                                    const freshNow = Date.now();
                                    setAnchorNow(freshNow);
                                    commitTimestamp(freshNow - 2_000);
                                }}
                                className="cursor-pointer font-semibold text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                            >
                                Now
                            </button>
                        </div>
                    </div>

                    {/* Row 3: Single-Line Transport Controls (guaranteed to fit 375px iPhone cleanly) */}
                    <div className="flex items-center justify-between gap-1.5 pt-0.5 sm:justify-center sm:gap-2">
                        <button
                            type="button"
                            onClick={() => jumpToEvent(-1)}
                            disabled={filteredEvents.length === 0}
                            title="Previous event ([)"
                            aria-label="Previous event"
                            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35 sm:w-auto sm:gap-1 sm:px-3"
                        >
                            <ChevronLeft className="h-4 w-4" />
                            <span className="hidden text-[11.5px] font-semibold sm:inline">Prev Event</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => jumpBy(-30_000)}
                            title="Back 30 seconds"
                            aria-label="Back 30 seconds"
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>30s</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setPlaying((p) => !p)}
                            aria-label={
                                playing ? "Pause synchronized playback" : "Play synchronized timeline"
                            }
                            className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-95"
                        >
                            {playing ? (
                                <>
                                    <Pause className="h-4 w-4 fill-current" />
                                    <span>Pause</span>
                                </>
                            ) : (
                                <>
                                    <Play className="h-4 w-4 fill-current" />
                                    <span>Play</span>
                                </>
                            )}
                        </button>

                        <button
                            type="button"
                            onClick={() => jumpBy(30_000)}
                            title="Forward 30 seconds"
                            aria-label="Forward 30 seconds"
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <span>30s</span>
                            <RotateCw className="h-3.5 w-3.5" />
                        </button>

                        <button
                            type="button"
                            onClick={() => jumpToEvent(1)}
                            disabled={filteredEvents.length === 0}
                            title="Next event (])"
                            aria-label="Next event"
                            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35 sm:w-auto sm:gap-1 sm:px-3"
                        >
                            <span className="hidden text-[11.5px] font-semibold sm:inline">Next Event</span>
                            <ChevronRight className="h-4 w-4" />
                        </button>

                        <button
                            type="button"
                            onClick={cycleSpeed}
                            title="Playback step speed (1× / 2× / 5× / 10×)"
                            aria-label={`Change playback speed, currently ${stepSpeed}x`}
                            className="inline-flex h-9 min-w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--accent)] transition hover:border-[var(--accent)]/60 active:scale-95"
                        >
                            {stepSpeed}×
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
