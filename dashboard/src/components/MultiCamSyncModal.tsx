import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import {
    Bell,
    Bookmark,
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
import { CameraBookmarkModal } from "./CameraBookmarkModal";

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

interface PlaybackWindow {
    startMs: number;
    endMs: number;
}

const SPEED_OPTIONS = [1, 2, 4, 8] as const;
const CHUNK_DURATION_MS = 60_000;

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

function formatDurationSecs(startMs: number, endMs: number | null): string | null {
    if (!endMs || endMs <= startMs) return null;
    const secs = Math.max(1, Math.round((endMs - startMs) / 1000));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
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
 * Synchronized historical camera viewport:
 * - When a `playbackWindow` is active, plays real hardware-decoded H.264 MP4 footage
 *   kept lock-stepped to `scrubTs` & `playbackRate` (instant 60fps seeking inside the window).
 * - While scrubbing outside a loaded window (or when a camera has no video for that slice),
 *   displays double-buffered historical JPEG frames from `/snapshot-at` without flashing blank.
 */
function SyncCameraViewport({
    cameraId,
    scrubTs,
    commitTs,
    playbackWindow,
    playing,
    playbackRate,
    isScrubbing,
    alt,
}: {
    cameraId: string;
    scrubTs: number;
    commitTs: number;
    playbackWindow: PlaybackWindow | null;
    playing: boolean;
    playbackRate: number;
    isScrubbing: boolean;
    alt: string;
}) {
    // Quantize historical scrub requests to 2s buckets matching the backend frame cache
    const bucketTs = Math.floor(commitTs / 2_000) * 2_000;
    const targetSrc = `/api/v1/resources/${encodeURIComponent(cameraId)}/snapshot-at?ts=${bucketTs}`;
    const [displayedSrc, setDisplayedSrc] = useState<string | null>(null);
    const [noRecording, setNoRecording] = useState(false);

    const videoRef = useRef<HTMLVideoElement | null>(null);
    const [readyClipUrl, setReadyClipUrl] = useState<string | null>(null);
    const [failedClipUrl, setFailedClipUrl] = useState<string | null>(null);

    const clipUrl = playbackWindow
        ? `/api/v1/resources/${encodeURIComponent(cameraId)}/clip?start=${Math.floor(playbackWindow.startMs)}&end=${Math.floor(playbackWindow.endMs)}`
        : null;

    const videoReady = Boolean(clipUrl && readyClipUrl === clipUrl);
    const videoFailed = Boolean(clipUrl && failedClipUrl === clipUrl);

    // Only fetch `/snapshot-at` JPEGs when we don't have a live decoded video window covering us
    const shouldFetchStill = !clipUrl || videoFailed || !videoReady;

    useEffect(() => {
        if (!shouldFetchStill) return;
        if (targetSrc === displayedSrc) return;
        let cancelled = false;
        const img = new Image();
        img.decoding = "async";
        img.onload = () => {
            if (!cancelled) {
                setDisplayedSrc(targetSrc);
                setNoRecording(false);
            }
        };
        img.onerror = () => {
            if (!cancelled) {
                setNoRecording(true);
            }
        };
        img.src = targetSrc;
        return () => {
            cancelled = true;
        };
    }, [displayedSrc, shouldFetchStill, targetSrc]);

    // Synchronize `<video>` playhead, play/pause state, and playbackRate with master timeline clock
    useEffect(() => {
        const video = videoRef.current;
        if (!video || !playbackWindow || !videoReady || videoFailed) return;

        const targetOffsetSec = Math.max(
            0,
            Math.min(
                (playbackWindow.endMs - playbackWindow.startMs) / 1000,
                (scrubTs - playbackWindow.startMs) / 1000,
            ),
        );

        try {
            if (Math.abs(video.playbackRate - playbackRate) > 0.01) {
                video.playbackRate = playbackRate;
            }
        } catch {
            // Safari occasionally rejects extreme playback rates before enough data buffers
        }

        const drift = Math.abs(video.currentTime - targetOffsetSec);
        if (isScrubbing || !playing) {
            if (!video.paused) {
                video.pause();
            }
            if (drift > 0.12 && Number.isFinite(targetOffsetSec)) {
                try {
                    video.currentTime = targetOffsetSec;
                } catch {
                    // ignore seek before ready
                }
            }
        } else {
            // Playing: gently resync only if drifted more than 0.65s so playback stays butter-smooth
            if (drift > 0.65 && Number.isFinite(targetOffsetSec)) {
                try {
                    video.currentTime = targetOffsetSec;
                } catch {
                    // ignore
                }
            }
            if (video.paused && !video.ended) {
                void video.play().catch(() => {
                    // autoplay muted should succeed; ignore transient abort
                });
            }
        }
    }, [isScrubbing, playbackRate, playbackWindow, playing, scrubTs, videoFailed, videoReady]);

    const showVideo = Boolean(clipUrl && videoReady && !videoFailed);
    const isLoadingStill = shouldFetchStill && displayedSrc !== targetSrc && !noRecording;
    const isLoadingVideo = Boolean(clipUrl && !videoReady && !videoFailed);

    return (
        <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
            {!displayedSrc && !showVideo && !noRecording && (
                <div className="sentinel-shimmer absolute inset-0 opacity-70" />
            )}

            {displayedSrc && (
                <img
                    src={displayedSrc}
                    alt={alt}
                    draggable={false}
                    decoding="async"
                    className={`h-full w-full select-none object-cover transition-opacity duration-200 ${
                        showVideo ? "opacity-0" : noRecording ? "opacity-45" : "opacity-100"
                    }`}
                />
            )}

            {clipUrl && !videoFailed && (
                <video
                    key={clipUrl}
                    ref={videoRef}
                    src={clipUrl}
                    muted
                    playsInline
                    preload="auto"
                    onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        if (playbackWindow) {
                            const offset = Math.max(0, (scrubTs - playbackWindow.startMs) / 1000);
                            if (Number.isFinite(offset) && offset < (v.duration || 999)) {
                                v.currentTime = offset;
                            }
                        }
                        try {
                            v.playbackRate = playbackRate;
                        } catch {
                            // ignore
                        }
                    }}
                    onCanPlay={() => {
                        setReadyClipUrl(clipUrl);
                        setNoRecording(false);
                    }}
                    onError={() => {
                        setFailedClipUrl(clipUrl);
                    }}
                    className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
                        showVideo ? "opacity-100" : "opacity-0"
                    }`}
                />
            )}

            {!showVideo && noRecording && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
                    <span className="rounded-full border border-white/15 bg-black/70 px-2.5 py-1 text-[10.5px] font-medium text-white/80 backdrop-blur-md">
                        No recording at this time
                    </span>
                </div>
            )}

            {(isLoadingStill || isLoadingVideo) && (
                <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-2 right-2 h-2 w-2 animate-pulse rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                />
            )}
        </div>
    );
}

/**
 * Floating hover preview card shown when hovering over any event tick on the timeline rail.
 */
function TimelineEventHoverCard({
    event,
    overlapCount,
    leftPct,
    showCameraName = true,
}: {
    event: UnifiedSyncEvent;
    overlapCount: number;
    leftPct: number;
    showCameraName?: boolean;
}) {
    const [thumbErr, setThumbErr] = useState(false);
    const thumbUrl = `/api/v1/resources/${encodeURIComponent(event.cameraId)}/events/${encodeURIComponent(event.id)}/thumbnail`;
    const duration = formatDurationSecs(event.startMs, event.endMs);
    const clampedLeft = Math.min(86, Math.max(14, leftPct));

    return (
        <div
            style={{ left: `${clampedLeft}%` }}
            className="pointer-events-none absolute bottom-full z-40 mb-2.5 w-56 -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)]/96 shadow-2xl backdrop-blur-xl"
        >
            <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
                {event.hasThumbnail && !thumbErr ? (
                    <img
                        src={thumbUrl}
                        alt={`${event.label} on ${event.cameraName}`}
                        onError={() => setThumbErr(true)}
                        className="h-full w-full object-cover"
                    />
                ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                        <DetectionGlyph kind={event.kind} className="h-7 w-7 opacity-60" />
                    </div>
                )}

                <span
                    style={{ backgroundColor: event.color }}
                    className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-fg)] shadow-sm"
                >
                    <DetectionGlyph kind={event.kind} className="h-3 w-3" />
                    <span>{event.label}</span>
                </span>

                {duration && (
                    <span className="absolute right-2 bottom-1.5 rounded-full bg-black/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white backdrop-blur-sm">
                        {duration}
                    </span>
                )}
            </div>

            <div className="space-y-1 px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                        {showCameraName ? event.cameraName : event.label}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                        {formatSyncClock(event.startMs)}
                    </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--accent)]">
                        <Play className="h-2.5 w-2.5 fill-current" />
                        Click to play from start
                    </span>
                    {overlapCount > 1 && (
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            +{overlapCount - 1} more
                        </span>
                    )}
                </div>
            </div>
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
    const [playbackWindow, setPlaybackWindow] = useState<PlaybackWindow | null>(null);
    const [isScrubbing, setIsScrubbing] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [stepSpeed, setStepSpeed] = useState<(typeof SPEED_OPTIONS)[number]>(1);
    const [filter, setFilter] = useState<FilterKind>("all");
    const [mobileTwoUp, setMobileTwoUp] = useState<boolean>(() => cameras.length >= 3);
    const [eventsStripOpen, setEventsStripOpen] = useState<boolean>(true);
    const [bookmarkOpen, setBookmarkOpen] = useState(false);
    const [hoveredTick, setHoveredTick] = useState<{
        event: UnifiedSyncEvent;
        leftPct: number;
        overlapCount: number;
    } | null>(null);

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

    // Map each camera to the detection active around the currently viewed timestamp (±5s window)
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

    const buildWindowFor = useCallback(
        (startTargetMs: number, minEndMs?: number | null): PlaybackWindow => {
            const safeMax = windowEnd - 1_500;
            const startMs = Math.max(windowStart, Math.min(safeMax - 8_000, Math.floor(startTargetMs)));
            const desiredEnd = Math.max(
                startMs + CHUNK_DURATION_MS,
                minEndMs ? minEndMs + 5_000 : startMs + CHUNK_DURATION_MS,
            );
            const endMs = Math.min(safeMax, Math.min(startMs + 90_000, desiredEnd));
            return { startMs, endMs: Math.max(startMs + 8_000, endMs) };
        },
        [windowEnd, windowStart],
    );

    const startPlaybackAt = useCallback(
        (targetTs: number, eventEndMs?: number | null) => {
            const clamped = Math.min(windowEnd - 2_000, Math.max(windowStart, Math.floor(targetTs)));
            setScrubTs(clamped);
            setCommitTs(clamped);
            setHoveredTick(null);
            setPlaybackWindow((prev) => {
                if (
                    prev &&
                    clamped >= prev.startMs &&
                    clamped <= prev.endMs - 4_000 &&
                    (!eventEndMs || eventEndMs <= prev.endMs)
                ) {
                    return prev;
                }
                return buildWindowFor(Math.max(windowStart, clamped - 1_500), eventEndMs);
            });
            setPlaying(true);
        },
        [buildWindowFor, windowEnd, windowStart],
    );

    const commitTimestamp = useCallback(
        (nextTs: number, keepWindowIfInside = true) => {
            const clamped = Math.min(windowEnd - 2_000, Math.max(windowStart, Math.floor(nextTs)));
            setScrubTs(clamped);
            setCommitTs(clamped);
            setPlaybackWindow((prev) => {
                if (keepWindowIfInside && prev && clamped >= prev.startMs && clamped <= prev.endMs) {
                    return prev;
                }
                return null;
            });
        },
        [windowEnd, windowStart],
    );

    const togglePlay = useCallback(() => {
        setPlaying((currentlyPlaying) => {
            if (currentlyPlaying) return false;
            setPlaybackWindow((prev) => {
                if (prev && scrubTs >= prev.startMs && scrubTs <= prev.endMs - 2_000) {
                    return prev;
                }
                return buildWindowFor(Math.max(windowStart, scrubTs - 1_500));
            });
            return true;
        });
    }, [buildWindowFor, scrubTs, windowStart]);

    const jumpBy = useCallback(
        (deltaMs: number) => {
            const next = Math.min(windowEnd - 2_000, Math.max(windowStart, scrubTs + deltaMs));
            if (playing) {
                startPlaybackAt(next);
            } else {
                commitTimestamp(next);
            }
        },
        [commitTimestamp, playing, scrubTs, startPlaybackAt, windowEnd, windowStart],
    );

    const jumpToEvent = useCallback(
        (direction: -1 | 1) => {
            if (filteredEvents.length === 0) return;
            // filteredEvents is newest-first
            if (direction === -1) {
                const older = filteredEvents.find((ev) => ev.startMs < scrubTs - 3_000);
                const target = older ?? filteredEvents[filteredEvents.length - 1];
                if (target) startPlaybackAt(target.startMs, target.endMs);
            } else {
                let newer: UnifiedSyncEvent | undefined;
                for (let i = filteredEvents.length - 1; i >= 0; i -= 1) {
                    const candidate = filteredEvents[i];
                    if (candidate && candidate.startMs > scrubTs + 3_000) {
                        newer = candidate;
                        break;
                    }
                }
                const target = newer ?? filteredEvents[0];
                if (target) startPlaybackAt(target.startMs, target.endMs);
            }
        },
        [filteredEvents, scrubTs, startPlaybackAt],
    );

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                onClose();
            } else if (e.key === " ") {
                e.preventDefault();
                togglePlay();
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
    }, [jumpBy, jumpToEvent, onClose, togglePlay]);

    // Smooth synchronized master timeline clock (250ms tick -> 4Hz playhead glide, auto-rolls 60s MP4 chunks)
    useEffect(() => {
        if (!playing) return;
        const tickMs = 250;
        const id = window.setInterval(() => {
            setScrubTs((prev) => {
                const maxTs = windowEnd - 2_000;
                const next = Math.min(maxTs, prev + tickMs * stepSpeed);
                if (next >= maxTs) {
                    setPlaying(false);
                    setCommitTs(next);
                    return next;
                }
                setPlaybackWindow((win) => {
                    if (!win || next >= win.endMs - 400) {
                        return buildWindowFor(next);
                    }
                    return win;
                });
                return next;
            });
        }, tickMs);
        return () => window.clearInterval(id);
    }, [buildWindowFor, playing, stepSpeed, windowEnd]);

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
        }, 160);
    }, []);

    const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setHoveredTick(null);
        setPlaying(false);
        setIsScrubbing(true);
        const ts = pointerToTs(e.clientX);
        setScrubTs(ts);
        setPlaybackWindow((prev) => (prev && ts >= prev.startMs && ts <= prev.endMs ? prev : null));
        scheduleCommit(ts);
    };

    const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!isScrubbing) return;
        const ts = pointerToTs(e.clientX);
        setScrubTs(ts);
        setPlaybackWindow((prev) => (prev && ts >= prev.startMs && ts <= prev.endMs ? prev : null));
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

    const spanMs = Math.max(1, windowEnd - 2_000 - windowStart);
    const scrubRatio = Math.min(1, Math.max(0, (scrubTs - windowStart) / spanMs));

    const cycleSpeed = () => {
        setStepSpeed((cur) => {
            const idx = SPEED_OPTIONS.indexOf(cur);
            return SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length] ?? 1;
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
            {/* Clean Compact Header */}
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
                                            commitTimestamp(minStart, false);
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
                                onClick={() => onOpenCameraAt(cam, scrubTs, activeEv?.id ?? null)}
                                className={`sentinel-surface-card group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl text-left transition active:scale-[0.99] ${
                                    activeEv
                                        ? "border-[var(--accent)]/75 ring-1 ring-[var(--accent)]/60"
                                        : "hover:border-[var(--accent)]/60"
                                }`}
                            >
                                <div className="relative w-full">
                                    <SyncCameraViewport
                                        cameraId={cam.id}
                                        scrubTs={scrubTs}
                                        commitTs={commitTs}
                                        playbackWindow={playbackWindow}
                                        playing={playing}
                                        playbackRate={stepSpeed}
                                        isScrubbing={isScrubbing}
                                        alt={`${cam.name} at ${formatSyncClock(scrubTs)}`}
                                    />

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
                                            Open Full
                                        </span>
                                    </span>
                                </div>

                                <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-2 sm:px-3.5">
                                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)] sm:text-[13.5px]">
                                        {cam.name}
                                    </span>
                                    <span className="shrink-0 text-[11px] font-medium text-[var(--text-muted)]">
                                        {activeEv ? activeEv.label : "Tap for full view"}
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
                                        onClick={() => startPlaybackAt(ev.startMs, ev.endMs)}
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

                    {/* Row 2: Interactive Scrubber Rail with Hoverable/Clickable Event Ticks */}
                    <div className="space-y-1">
                        <div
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
                            onMouseLeave={() => setHoveredTick(null)}
                            className="relative flex h-11 cursor-ew-resize touch-none items-center rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] px-2.5"
                        >
                            {/* Inner coordinate rail: ticks, hover card, and playhead share the exact 0–100% geometry */}
                            <div ref={trackRef} className="relative flex h-full w-full items-center">
                                {/* Floating event preview card on tick hover */}
                                {!isScrubbing && hoveredTick && (
                                    <TimelineEventHoverCard
                                        key={`${hoveredTick.event.cameraId}-${hoveredTick.event.id}`}
                                        event={hoveredTick.event}
                                        overlapCount={hoveredTick.overlapCount}
                                        leftPct={hoveredTick.leftPct}
                                        showCameraName
                                    />
                                )}

                                {/* Floating time tooltip while dragging */}
                                {isScrubbing && (
                                    <div
                                        style={{
                                            left: `${Math.min(86, Math.max(14, scrubRatio * 100))}%`,
                                        }}
                                        className="sentinel-glass-bar pointer-events-none absolute -top-9 z-30 -translate-x-1/2 rounded-full px-2.5 py-1 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)] shadow-md"
                                    >
                                        {formatSyncClock(scrubTs)}
                                    </div>
                                )}

                                <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                    {playbackWindow && (
                                        <span
                                            style={{
                                                left: `${((Math.max(windowStart, playbackWindow.startMs) - windowStart) / spanMs) * 100}%`,
                                                width: `${Math.max(
                                                    0.6,
                                                    ((Math.min(windowEnd - 2_000, playbackWindow.endMs) -
                                                        Math.max(windowStart, playbackWindow.startMs)) /
                                                        spanMs) *
                                                        100,
                                                )}%`,
                                            }}
                                            className="pointer-events-none absolute top-0 bottom-0 rounded-full bg-[var(--accent)]/25"
                                        />
                                    )}
                                </div>

                                {filteredEvents.map((ev) => {
                                    const clampedStart = Math.max(windowStart, ev.startMs);
                                    const leftPct = ((clampedStart - windowStart) / spanMs) * 100;
                                    const endPos =
                                        ev.endMs && ev.endMs > ev.startMs ? ev.endMs : ev.startMs + 15_000;
                                    const widthPct = Math.max(
                                        0.8,
                                        ((Math.min(windowEnd - 2_000, endPos) - clampedStart) / spanMs) * 100,
                                    );
                                    const isHovered = hoveredTick?.event.id === ev.id;
                                    return (
                                        <button
                                            key={`tick-${ev.cameraId}-${ev.id}`}
                                            type="button"
                                            aria-label={`${ev.label} on ${ev.cameraName} at ${formatSyncClock(ev.startMs)}`}
                                            style={{
                                                left: `${leftPct}%`,
                                                width: `${widthPct}%`,
                                                minWidth: "12px",
                                            }}
                                            onPointerDown={(e) => {
                                                // Prevent rail pointer capture from turning a tick click into a scrub
                                                e.stopPropagation();
                                            }}
                                            onMouseEnter={() => {
                                                const overlapCount = filteredEvents.filter(
                                                    (other) => Math.abs(other.startMs - ev.startMs) <= 20_000,
                                                ).length;
                                                setHoveredTick({ event: ev, leftPct, overlapCount });
                                            }}
                                            onFocus={() => {
                                                const overlapCount = filteredEvents.filter(
                                                    (other) => Math.abs(other.startMs - ev.startMs) <= 20_000,
                                                ).length;
                                                setHoveredTick({ event: ev, leftPct, overlapCount });
                                            }}
                                            onBlur={() => setHoveredTick(null)}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                startPlaybackAt(ev.startMs, ev.endMs);
                                            }}
                                            className="group/tick absolute top-1/2 z-10 flex h-8 -translate-y-1/2 -translate-x-1 cursor-pointer items-center px-1 focus:outline-none"
                                        >
                                            <span
                                                style={{ backgroundColor: ev.color }}
                                                className={`block w-full min-w-[4px] rounded-full transition-all duration-150 ${
                                                    isHovered
                                                        ? "h-4.5 scale-y-110 ring-2 ring-white/80 shadow-md"
                                                        : "h-2.5 opacity-95 group-hover/tick:h-4"
                                                }`}
                                            />
                                        </button>
                                    );
                                })}

                                {/* Playhead needle */}
                                <div
                                    style={{ left: `calc(${scrubRatio * 100}% - 10px)` }}
                                    className="pointer-events-none absolute top-1/2 z-20 flex h-9 w-5 -translate-y-1/2 items-center justify-center"
                                >
                                    <span className="h-8 w-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]" />
                                </div>
                            </div>
                        </div>

                        {/* Clean non-wrapping rail labels */}
                        <div className="flex items-center justify-between px-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                            <span>{formatShortClock(windowStart)}</span>
                            <span className="text-[var(--text-secondary)]">
                                {formatSyncClock(scrubTs)} · Hover ticks to preview, click to play
                            </span>
                            <button
                                type="button"
                                onClick={() => {
                                    setPlaying(false);
                                    const freshNow = Date.now();
                                    setAnchorNow(freshNow);
                                    commitTimestamp(freshNow - 2_000, false);
                                }}
                                className="cursor-pointer font-semibold text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                            >
                                Now
                            </button>
                        </div>
                    </div>

                    {/* Row 3: Single-Line Transport Controls */}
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
                            onClick={togglePlay}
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
                            title="Playback speed (1× / 2× / 4× / 8×)"
                            aria-label={`Change playback speed, currently ${stepSpeed}x`}
                            className="inline-flex h-9 min-w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-semibold text-[var(--accent)] transition hover:border-[var(--accent)]/60 active:scale-95"
                        >
                            {stepSpeed}×
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                setPlaying(false);
                                setBookmarkOpen(true);
                            }}
                            title="Bookmark this timeline moment with a tag & note"
                            aria-label="Bookmark moment"
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-3 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-amber-400/60 hover:text-amber-400 active:scale-95"
                        >
                            <Bookmark className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Bookmark</span>
                        </button>
                    </div>
                </div>
            </div>

            <CameraBookmarkModal
                open={bookmarkOpen}
                onOpenChange={setBookmarkOpen}
                cameras={cameras.map((c) => ({ id: c.id, name: c.name }))}
                defaultCameraId={cameras[0]?.id ?? ""}
                timestampMs={scrubTs}
            />
        </div>
    );
}
