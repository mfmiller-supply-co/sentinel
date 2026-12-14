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
    const rawKind = (ev as CameraTimelineEvent & { detection_kind?: unknown }).detection_kind;
    const detKind = typeof rawKind === "string" ? rawKind.toLowerCase() : null;
    if (detKind === "ring" || ev.event_type === "ring") {
        return { kind: "ring", label: "Doorbell", color: "var(--status-err)" };
    }
    if (detKind === "person") {
        return { kind: "person", label: "Person", color: "var(--accent)" };
    }
    if (detKind === "vehicle") {
        return { kind: "vehicle", label: "Vehicle", color: "var(--status-info)" };
    }
    if (detKind === "package") {
        return { kind: "package", label: "Package", color: "var(--status-ok)" };
    }
    if (detKind === "animal") {
        return { kind: "animal", label: "Animal", color: "var(--chart-6)" };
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
        <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)] sm:aspect-auto sm:h-full">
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
                    <span className="rounded-full border border-white/15 bg-black/75 px-2.5 py-1 text-[10.5px] font-medium text-white/85">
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
            className="pointer-events-none absolute bottom-full z-40 mb-2.5 w-56 -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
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
                    <span className="absolute right-2 bottom-1.5 rounded-full bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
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
    const [mobileTwoUp, setMobileTwoUp] = useState<boolean>(false);
    const [eventsStripOpen, setEventsStripOpen] = useState<boolean>(false);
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

    const desktopGridClass =
        cameras.length <= 1
            ? "sm:grid-cols-1 sm:grid-rows-1"
            : cameras.length === 2
              ? "sm:grid-cols-2 sm:grid-rows-1"
              : cameras.length <= 4
                ? "sm:grid-cols-2 sm:grid-rows-2"
                : "sm:grid-cols-2 lg:grid-cols-3 sm:grid-rows-2";

    return (
        <div className="fixed inset-0 z-[72] flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
            {/* Ultra-Slim Top Header Bar */}
            <div className="shrink-0 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-1.5 sm:px-4">
                <div className="flex items-center justify-between gap-2">
                    <div className="sentinel-glass-bar inline-flex min-w-0 items-center gap-1.5 rounded-full py-1 pr-3 pl-1.5 shadow-sm sm:gap-2 sm:pr-3.5">
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close sync timeline"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)]/80 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <X className="h-4 w-4" />
                        </button>
                        <span className="hidden truncate text-[13px] font-semibold tracking-tight text-[var(--text-primary)] sm:inline">
                            Sync Timeline
                        </span>
                        <span
                            className="hidden h-3.5 w-px bg-[var(--border-subtle)] sm:inline-block"
                            aria-hidden="true"
                        />
                        <span className="inline-flex items-center gap-1 font-mono text-[11.5px] font-medium tabular-nums text-[var(--accent)]">
                            <Clock className="h-3 w-3 shrink-0" />
                            <span className="hidden sm:inline">{formatSyncDate(scrubTs)} ·</span>
                            <span>{formatSyncClock(scrubTs)}</span>
                        </span>
                        {playing && (
                            <span className="inline-flex items-center rounded-full bg-[var(--accent)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--accent-fg)]">
                                {stepSpeed}×
                            </span>
                        )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
                        {cameras.length >= 2 && (
                            <button
                                type="button"
                                onClick={() => setMobileTwoUp((v) => !v)}
                                aria-label={mobileTwoUp ? "Switch to stacked view" : "Switch to 2-up grid"}
                                title={mobileTwoUp ? "Stacked 1-up cards" : "Compact 2-up grid"}
                                className="sentinel-glass-bar flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95 sm:hidden"
                            >
                                {mobileTwoUp ? (
                                    <Rows2 className="h-3.5 w-3.5" />
                                ) : (
                                    <LayoutGrid className="h-3.5 w-3.5" />
                                )}
                            </button>
                        )}

                        <div className="sentinel-glass-bar inline-flex items-center rounded-full p-0.5 text-[11px] shadow-sm">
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
                            className="sentinel-glass-bar hidden h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95 sm:flex"
                        >
                            <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Full-Viewport Edge-to-Edge Synchronized Camera Wall */}
            <div className="relative min-h-0 flex-1 overflow-y-auto px-2.5 pt-1 pb-44 sm:overflow-hidden sm:px-3.5 sm:pb-3">
                <div
                    className={`grid w-full gap-2.5 sm:h-full sm:gap-2.5 ${desktopGridClass} ${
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
                                className={`group relative flex min-h-0 cursor-pointer overflow-hidden rounded-2xl border bg-[var(--bg-terminal)] text-left transition active:scale-[0.995] ${
                                    activeEv
                                        ? "border-[var(--accent)]/80 ring-1 ring-[var(--accent)]/60"
                                        : "border-[var(--border-subtle)]/70 hover:border-[var(--accent)]/60"
                                }`}
                            >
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

                                {/* Top-Left Floating Glass Camera Name + Active Detection Pill */}
                                <div className="pointer-events-none absolute top-2.5 left-2.5 z-10 flex flex-wrap items-center gap-1.5">
                                    <span className="sentinel-canvas-hud inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold text-[var(--text-primary)]">
                                        <span
                                            className={`h-1.5 w-1.5 rounded-full ${
                                                activeEv
                                                    ? "bg-[var(--accent)] shadow-[0_0_6px_var(--accent)]"
                                                    : "bg-[var(--status-ok)]"
                                            }`}
                                        />
                                        <span className="max-w-[160px] truncate">{cam.name}</span>
                                    </span>

                                    {activeEv && (
                                        <span
                                            style={{ backgroundColor: activeEv.color }}
                                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-fg)] shadow-sm"
                                        >
                                            <DetectionGlyph kind={activeEv.kind} className="h-3 w-3" />
                                            <span>{activeEv.label}</span>
                                        </span>
                                    )}
                                </div>

                                {/* Top-Right Hover-Revealed Open Full Pill (never obscured by bottom glass dock) */}
                                <span className="sentinel-canvas-hud pointer-events-none absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-semibold text-[var(--text-primary)] opacity-85 transition group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)] group-hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                                    <Play className="h-2.5 w-2.5 fill-current" />
                                    <span>Open</span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Compact Floating Frosted Liquid-Glass Timeline Dock */}
            <div className="pointer-events-none fixed inset-x-2.5 bottom-[max(0.65rem,env(safe-area-inset-bottom,0px))] z-30 flex flex-col items-center gap-2 sm:inset-x-5 sm:bottom-4">
                {/* Pop-Up Frosted Glass Events Drawer (only when toggled open) */}
                {eventsStripOpen && filteredEvents.length > 0 && (
                    <div className="pointer-events-auto w-full max-w-4xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)]/95 p-2 shadow-[0_12px_36px_rgba(0,0,0,0.45)]">
                        <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
                            {filteredEvents.slice(0, 30).map((ev) => {
                                const isNear =
                                    Math.abs(scrubTs - ev.startMs) <= 8_000 ||
                                    (ev.endMs !== null && scrubTs >= ev.startMs && scrubTs <= ev.endMs);
                                return (
                                    <button
                                        key={`${ev.cameraId}-${ev.id}`}
                                        type="button"
                                        onClick={() => startPlaybackAt(ev.startMs, ev.endMs)}
                                        className={`inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border px-2 py-1 text-left transition active:scale-95 ${
                                            isNear
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/70 ring-1 ring-[var(--accent)]/60"
                                                : "border-white/10 bg-[var(--bg-canvas)]/55 hover:border-white/25"
                                        }`}
                                    >
                                        <span
                                            style={{ backgroundColor: ev.color }}
                                            className="flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-md text-[var(--accent-fg)] shadow-sm"
                                        >
                                            <DetectionGlyph kind={ev.kind} className="h-3 w-3" />
                                        </span>
                                        <div className="min-w-0 leading-tight">
                                            <div className="max-w-[110px] truncate text-[11px] font-semibold text-[var(--text-primary)]">
                                                {ev.cameraName}
                                            </div>
                                            <div className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                                {ev.label} · {formatShortClock(ev.startMs)}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* Main Compact 2-Row Control Pill */}
                <div className="pointer-events-auto w-full max-w-4xl space-y-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)]/95 px-3 py-2 shadow-[0_14px_42px_rgba(0,0,0,0.48)] sm:px-3.5">
                    {/* Row 1: Slim Scrubber Rail with Inline Start / Now Labels */}
                    <div className="flex items-center gap-2">
                        <span className="hidden shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)] sm:inline">
                            {formatShortClock(windowStart)}
                        </span>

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
                            className="relative flex h-9 flex-1 cursor-ew-resize touch-none items-center rounded-xl border border-white/10 bg-black/30 px-2 sm:h-8"
                        >
                            {/* Inner coordinate rail */}
                            <div ref={trackRef} className="relative flex h-full w-full items-center">
                                {!isScrubbing && hoveredTick && (
                                    <TimelineEventHoverCard
                                        key={`${hoveredTick.event.cameraId}-${hoveredTick.event.id}`}
                                        event={hoveredTick.event}
                                        overlapCount={hoveredTick.overlapCount}
                                        leftPct={hoveredTick.leftPct}
                                        showCameraName
                                    />
                                )}

                                {isScrubbing && (
                                    <div
                                        style={{
                                            left: `${Math.min(86, Math.max(14, scrubRatio * 100))}%`,
                                        }}
                                        className="sentinel-glass-bar pointer-events-none absolute -top-9 z-30 -translate-x-1/2 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)] shadow-md"
                                    >
                                        {formatSyncClock(scrubTs)}
                                    </div>
                                )}

                                <div className="relative h-2 w-full overflow-hidden rounded-full bg-white/12">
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
                                            className="pointer-events-none absolute top-0 bottom-0 rounded-full bg-[var(--accent)]/35"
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
                                                minWidth: "10px",
                                            }}
                                            onPointerDown={(e) => {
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
                                            className="group/tick absolute top-1/2 z-10 flex h-7 -translate-y-1/2 -translate-x-1 cursor-pointer items-center px-1 focus:outline-none"
                                        >
                                            <span
                                                style={{ backgroundColor: ev.color }}
                                                className={`block w-full min-w-[4px] rounded-full transition-all duration-150 ${
                                                    isHovered
                                                        ? "h-4 scale-y-110 ring-2 ring-white/80 shadow-md"
                                                        : "h-2 opacity-95 group-hover/tick:h-3.5"
                                                }`}
                                            />
                                        </button>
                                    );
                                })}

                                {/* Playhead needle */}
                                <div
                                    style={{ left: `calc(${scrubRatio * 100}% - 8px)` }}
                                    className="pointer-events-none absolute top-1/2 z-20 flex h-7 w-4 -translate-y-1/2 items-center justify-center"
                                >
                                    <span className="h-6 w-1 rounded-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]" />
                                </div>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={() => {
                                setPlaying(false);
                                const freshNow = Date.now();
                                setAnchorNow(freshNow);
                                commitTimestamp(freshNow - 2_000, false);
                            }}
                            className="shrink-0 cursor-pointer font-mono text-[10.5px] font-semibold text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                        >
                            Now
                        </button>
                    </div>

                    {/* Row 2: Mobile-First Thumb Transport + Single Utility Row; Desktop Single Unified Row */}
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        {/* Transport Cluster: Primary centered row on mobile, center on desktop */}
                        <div className="order-1 flex items-center justify-between gap-1.5 sm:order-2 sm:justify-center sm:gap-1">
                            <button
                                type="button"
                                onClick={() => jumpToEvent(-1)}
                                disabled={filteredEvents.length === 0}
                                title="Previous event ([)"
                                aria-label="Previous event"
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/5 text-[var(--text-secondary)] transition hover:border-white/25 hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35 sm:h-7.5 sm:w-7.5"
                            >
                                <ChevronLeft className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            </button>

                            <button
                                type="button"
                                onClick={() => jumpBy(-30_000)}
                                title="Back 30 seconds"
                                aria-label="Back 30 seconds"
                                className="inline-flex h-9 cursor-pointer items-center gap-0.5 rounded-full border border-white/10 bg-white/5 px-3 font-mono text-[11px] font-semibold text-[var(--text-secondary)] transition hover:border-white/25 hover:text-[var(--text-primary)] active:scale-95 sm:h-7.5 sm:px-2 sm:text-[10.5px]"
                            >
                                <RotateCcw className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                                <span>30</span>
                            </button>

                            <button
                                type="button"
                                onClick={togglePlay}
                                aria-label={
                                    playing ? "Pause synchronized playback" : "Play synchronized timeline"
                                }
                                className="inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--accent)] px-5 text-[12.5px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-95 sm:h-8 sm:flex-none sm:px-4 sm:text-[12px]"
                            >
                                {playing ? (
                                    <>
                                        <Pause className="h-3.5 w-3.5 fill-current" />
                                        <span>Pause</span>
                                    </>
                                ) : (
                                    <>
                                        <Play className="h-3.5 w-3.5 fill-current" />
                                        <span>Play</span>
                                    </>
                                )}
                            </button>

                            <button
                                type="button"
                                onClick={() => jumpBy(30_000)}
                                title="Forward 30 seconds"
                                aria-label="Forward 30 seconds"
                                className="inline-flex h-9 cursor-pointer items-center gap-0.5 rounded-full border border-white/10 bg-white/5 px-3 font-mono text-[11px] font-semibold text-[var(--text-secondary)] transition hover:border-white/25 hover:text-[var(--text-primary)] active:scale-95 sm:h-7.5 sm:px-2 sm:text-[10.5px]"
                            >
                                <span>30</span>
                                <RotateCw className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                            </button>

                            <button
                                type="button"
                                onClick={() => jumpToEvent(1)}
                                disabled={filteredEvents.length === 0}
                                title="Next event (])"
                                aria-label="Next event"
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/5 text-[var(--text-secondary)] transition hover:border-white/25 hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35 sm:h-7.5 sm:w-7.5"
                            >
                                <ChevronRight className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            </button>
                        </div>

                        {/* Mobile single non-wrapping utility row; splits left/right on desktop via sm:contents */}
                        <div className="order-2 flex items-center justify-between gap-1.5 sm:contents">
                            {/* Filter Pills */}
                            <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rounded-full border border-white/10 bg-black/25 p-0.5 text-[11px] sm:order-1 sm:flex-none sm:text-[10.5px]">
                                {(
                                    [
                                        { id: "all", label: "All" },
                                        { id: "person", label: "Person" },
                                        { id: "vehicle", label: "Vehicle" },
                                        { id: "package", label: "Pkg" },
                                        { id: "animal", label: "Animal" },
                                        { id: "ring", label: "Ring" },
                                    ] as const
                                ).map((opt) => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => setFilter(opt.id)}
                                        className={`shrink-0 cursor-pointer rounded-full px-2.5 py-1 font-semibold transition sm:px-2 sm:py-0.5 ${
                                            filter === opt.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>

                            {/* Speed · Bookmark · Expandable Events Drawer */}
                            <div className="flex shrink-0 items-center gap-1 sm:order-3">
                                <button
                                    type="button"
                                    onClick={cycleSpeed}
                                    title="Playback speed (1× / 2× / 4× / 8×)"
                                    aria-label={`Change playback speed, currently ${stepSpeed}x`}
                                    className="inline-flex h-8 min-w-[34px] cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/5 px-2 font-mono text-[11px] font-semibold text-[var(--accent)] transition hover:border-[var(--accent)]/60 active:scale-95 sm:h-7.5 sm:text-[10.5px]"
                                >
                                    {stepSpeed}×
                                </button>

                                <button
                                    type="button"
                                    onClick={() => {
                                        setPlaying(false);
                                        setBookmarkOpen(true);
                                    }}
                                    title="Bookmark this timeline moment"
                                    aria-label="Bookmark moment"
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/5 text-[var(--text-secondary)] transition hover:border-[var(--status-warn)]/60 hover:text-[var(--status-warn)] active:scale-95 sm:h-7.5 sm:w-7.5"
                                >
                                    <Bookmark className="h-3.5 w-3.5" />
                                </button>

                                <button
                                    type="button"
                                    onClick={() => setEventsStripOpen((v) => !v)}
                                    className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold transition active:scale-95 sm:h-7.5 sm:text-[10.5px] ${
                                        eventsStripOpen
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-white/10 bg-white/5 text-[var(--text-secondary)] hover:border-white/25 hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span>
                                        {isLoadingTimelines ? (
                                            "…"
                                        ) : (
                                            <>
                                                {filteredEvents.length}
                                                <span className="hidden sm:inline">
                                                    {" "}
                                                    {filteredEvents.length === 1 ? "event" : "events"}
                                                </span>
                                            </>
                                        )}
                                    </span>
                                    {eventsStripOpen ? (
                                        <ChevronDown className="h-3 w-3" />
                                    ) : (
                                        <ChevronUp className="h-3 w-3" />
                                    )}
                                </button>
                            </div>
                        </div>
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
