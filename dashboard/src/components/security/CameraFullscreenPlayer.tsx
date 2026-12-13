import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent as ReactTouchEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    ArrowLeftRight,
    ArrowUpDown,
    Bookmark,
    Camera,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Download,
    MessageSquare,
    MoreHorizontal,
    Package,
    Pause,
    PictureInPicture2,
    Play,
    Radio,
    RefreshCw,
    Repeat,
    RotateCcw,
    Share2,
    SlidersHorizontal,
    Volume2,
    VolumeX,
    X,
    ZoomIn,
    ZoomOut,
} from "lucide-react";
import { api, type CameraTimelineEvent, type Resource } from "../../api/client";
import {
    getTactileTickAudioEnabled,
    hapticTap,
    playTactileTick,
    setTactileTickAudioEnabled,
    shareNativeOrCopy,
} from "../../pwa/nativeCapabilities";
import { toast } from "../../store/toastStore";
import { useUiStore } from "../../store/uiStore";
import { CameraBookmarkModal } from "../CameraBookmarkModal";
import { CameraHardwareDrawer } from "../CameraQuickControls";
import { LiveCameraPlayer, type LiveStreamTelemetry, type LiveTransportMode } from "../LiveCameraPlayer";
import { HapticTapButton } from "../shellPrimitives";
import { SmoothCameraSnapshot, cameraSnapshotUrl, type CameraLens } from "../SmoothCameraSnapshot";
import { CameraTimelineScrubber, TIMELINE_ORIENTATION_PREF_KEY } from "./CameraTimelineScrubber";
import { InPlayerIntercomBar } from "./InPlayerIntercomBar";
import {
    eventAppearance,
    formatClock,
    resourceSupportsTimeline,
    type TimelineFilter,
} from "./securityHelpers";

export function CameraFullscreenPlayer({
    cam,
    cameraResource,
    allCameras = [],
    initialMode = "live",
    initialLens = "main",
    initialTimestampMs = null,
    initialEventId = null,
    hasPackageCamera = false,
    supportsMessages = false,
    onSelectCamera,
    onOpenMessages,
    onClose,
}: {
    cam: { id: string; name: string };
    cameraResource?: Resource;
    allCameras?: Resource[];
    initialMode?: "live" | "timeline";
    initialLens?: CameraLens;
    initialTimestampMs?: number | null;
    initialEventId?: string | null;
    hasPackageCamera?: boolean;
    supportsMessages?: boolean;
    onSelectCamera?: (nextCam: Resource, currentMode: "live" | "timeline") => void;
    onOpenMessages?: (tab: "screen" | "voice") => void;
    onClose: () => void;
}) {
    const supportsTimeline = resourceSupportsTimeline(cameraResource);
    const [mode, setMode] = useState<"live" | "timeline">(supportsTimeline ? initialMode : "live");
    const [activeLens, setActiveLens] = useState<CameraLens>(hasPackageCamera ? initialLens : "main");
    const [pipCollapsed, setPipCollapsed] = useState(false);
    const [controlsOpen, setControlsOpen] = useState(false);
    const [bookmarkOpen, setBookmarkOpen] = useState(false);
    const [telemetry, setTelemetry] = useState<LiveStreamTelemetry | null>(null);
    const quality = useUiStore((s) => s.cameraQuality);
    const toggleQuality = useUiStore((s) => s.toggleCameraQuality);
    const windowHours = useUiStore((s) => s.cameraTimelineHours);
    const setWindowHours = useUiStore((s) => s.setCameraTimelineHours);
    const defaultMuted = useUiStore((s) => s.cameraMutedDefault);
    const setDefaultMuted = useUiStore((s) => s.setCameraMutedDefault);
    const [transport, setTransport] = useState<LiveTransportMode>("connecting");
    const [streamReady, setStreamReady] = useState(false);
    const [muted, setMuted] = useState(defaultMuted);
    const [liveVideoEl, setLiveVideoEl] = useState<HTMLVideoElement | null>(null);
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [dragging, setDragging] = useState<{ x: number; y: number } | null>(null);
    const pinchRef = useRef<{ dist: number; startZoom: number } | null>(null);
    const swipeRef = useRef<{ x: number; y: number; time: number } | null>(null);
    const jumpDetectionRef = useRef<(delta: -1 | 1) => void>(() => {});
    const lastTapRef = useRef<{ time: number; x: number }>({ time: 0, x: 0 });
    const [seekHud, setSeekHud] = useState<{ label: string; side: "left" | "right" } | null>(null);
    const seekHudTimerRef = useRef<number | null>(null);
    const [autoPlayNext, setAutoPlayNext] = useState(true);
    const [upNextEvent, setUpNextEvent] = useState<CameraTimelineEvent | null>(null);
    const upNextTimerRef = useRef<number | null>(null);

    // Timeline & scrubbing state
    const [anchorNow, setAnchorNow] = useState<number>(() => Date.now());
    const windowStart = Math.min(
        anchorNow - windowHours * 3_600 * 1000,
        initialTimestampMs ? initialTimestampMs - 30 * 60_000 : anchorNow,
    );
    const windowEnd = anchorNow;

    const [scrubTs, setScrubTs] = useState<number>(() => initialTimestampMs ?? Date.now() - 60_000);
    const [isScrubbing, setIsScrubbing] = useState(false);
    const [previewTs, setPreviewTs] = useState<number>(() => initialTimestampMs ?? Date.now() - 60_000);
    const [activeClip, setActiveClip] = useState<{
        start: number;
        end: number;
        label: string;
        eventId?: string;
        targetMs?: number;
    } | null>(() => {
        if (!initialTimestampMs) return null;
        const safeNow = Date.now() - 1_000;
        const targetTs = Math.min(safeNow, initialTimestampMs);
        // Tight 1s pre-roll because Protect events already include pre-motion buffering and
        // Protect's MP4 export aligns backward to the nearest GOP keyframe.
        const start = Math.floor(targetTs - 1_000);
        const end = Math.floor(Math.min(safeNow, Math.max(targetTs + 28_000, start + 14_000)));
        return {
            start,
            end: Math.max(start + 4_000, end),
            label: formatClock(targetTs),
            eventId: initialEventId ?? undefined,
            targetMs: targetTs,
        };
    });
    const [clipError, setClipError] = useState<string | null>(null);
    const [clipReady, setClipReady] = useState(false);
    const [clipSpeed, setClipSpeed] = useState<1 | 2 | 4 | 8>(1);
    const [clipPaused, setClipPaused] = useState(false);
    const [clipEnded, setClipEnded] = useState(false);
    const [clipTime, setClipTime] = useState(0);
    const [clipDuration, setClipDuration] = useState(0);
    const [toolsSheetOpen, setToolsSheetOpen] = useState(false);
    const [tactileAudioOn, setTactileAudioOn] = useState(() => getTactileTickAudioEnabled());
    const [liveDrawerPullY, setLiveDrawerPullY] = useState(0);
    const liveHandleSwipeRef = useRef<{ startX: number; startY: number } | null>(null);
    const [timelineOrientation, setTimelineOrientation] = useState<"vertical" | "horizontal">(() => {
        if (typeof window === "undefined") return "vertical";
        try {
            const saved = window.localStorage.getItem(TIMELINE_ORIENTATION_PREF_KEY);
            return saved === "horizontal" ? "horizontal" : "vertical";
        } catch {
            return "vertical";
        }
    });
    const toggleTimelineOrientation = useCallback(() => {
        hapticTap("light");
        setTimelineOrientation((prev) => {
            const next = prev === "vertical" ? "horizontal" : "vertical";
            try {
                window.localStorage.setItem(TIMELINE_ORIENTATION_PREF_KEY, next);
            } catch {
                // ignore storage errors
            }
            return next;
        });
    }, []);
    const [savingClip, setSavingClip] = useState(false);
    const [clipAutoRetried, setClipAutoRetried] = useState(false);
    const [preferMatchedEvent, setPreferMatchedEvent] = useState(false);
    const clipRetryTimerRef = useRef<number | null>(null);
    const clipSeekAppliedRef = useRef<string | null>(null);
    const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>("all");
    const clipVideoRef = useRef<HTMLVideoElement | null>(null);

    const scrubTimerRef = useRef<number | null>(null);
    const secondaryLens: CameraLens = activeLens === "main" ? "package" : "main";
    const [posterBust] = useState(() => Date.now());
    const posterUrl = cameraSnapshotUrl(cam.id, activeLens, posterBust);

    useEffect(() => {
        const v = clipVideoRef.current;
        if (v) {
            v.playbackRate = clipSpeed;
        }
    }, [clipSpeed]);

    const handleTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
        if (e.touches.length === 2 && mode === "live") {
            const t0 = e.touches[0];
            const t1 = e.touches[1];
            if (!t0 || !t1) return;
            const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
            pinchRef.current = { dist, startZoom: zoom };
            swipeRef.current = null;
            setDragging(null);
            return;
        }
        if (e.touches.length === 1 && zoom <= 1.02 && !isScrubbing) {
            const t = e.touches[0];
            if (t) {
                swipeRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
            }
        }
    };

    const handleTouchMove = (e: ReactTouchEvent<HTMLDivElement>) => {
        if (mode === "live" && e.touches.length === 2 && pinchRef.current) {
            const t0 = e.touches[0];
            const t1 = e.touches[1];
            if (!t0 || !t1) return;
            const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
            const ratio = dist / Math.max(10, pinchRef.current.dist);
            const next = Math.min(5, Math.max(1, +(pinchRef.current.startZoom * ratio).toFixed(2)));
            setZoom(next);
            if (next <= 1.02) {
                setPan({ x: 0, y: 0 });
            }
        }
    };

    const handleTouchEnd = (e: ReactTouchEvent<HTMLDivElement>) => {
        if (e.touches.length < 2) {
            pinchRef.current = null;
        }
        const sw = swipeRef.current;
        swipeRef.current = null;
        if (sw && e.changedTouches.length === 1 && zoom <= 1.02 && !isScrubbing) {
            const end = e.changedTouches[0];
            if (end) {
                const dx = end.clientX - sw.x;
                const dy = end.clientY - sw.y;
                const dt = Date.now() - sw.time;
                if (dt < 500 && Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.8) {
                    if (mode === "live") {
                        stepCamera(dx < 0 ? 1 : -1);
                    } else {
                        // Swipe left = newer/next detection, swipe right = older/previous detection
                        jumpDetectionRef.current(dx < 0 ? 1 : -1);
                    }
                } else if (dt < 550 && Math.abs(dy) > 52 && Math.abs(dy) > Math.abs(dx) * 1.4) {
                    // Drawer-style vertical swipe on video: swipe UP for Timeline, swipe DOWN for Live
                    if (mode === "live" && dy < -52 && supportsTimeline) {
                        hapticTap("medium");
                        playTactileTick("detent");
                        setAnchorNow(Date.now());
                        setMode("timeline");
                    } else if (mode === "timeline" && dy > 52) {
                        hapticTap("medium");
                        playTactileTick("detent");
                        setStreamReady(false);
                        setMode("live");
                    }
                }
            }
        }
    };

    const handleSwapLens = useCallback(() => {
        if (!hasPackageCamera) return;
        setStreamReady(false);
        setZoom(1);
        setPan({ x: 0, y: 0 });
        setActiveLens((prev) => (prev === "main" ? "package" : "main"));
    }, [hasPackageCamera]);

    const {
        data: timelineEvents = [],
        isLoading: timelineLoading,
        error: timelineError,
        refetch: refetchTimeline,
    } = useQuery({
        queryKey: ["camera-timeline", cam.id, windowStart, windowEnd],
        queryFn: () => api.cameraTimeline(cam.id, windowStart, windowEnd),
        enabled: supportsTimeline && mode === "timeline",
        staleTime: 25_000,
        retry: false,
    });

    const camIndex = useMemo(() => allCameras.findIndex((c) => c.id === cam.id), [allCameras, cam.id]);
    const stepCamera = useCallback(
        (delta: -1 | 1) => {
            if (!onSelectCamera || allCameras.length < 2 || camIndex < 0) return;
            const nextIdx = (camIndex + delta + allCameras.length) % allCameras.length;
            const next = allCameras[nextIdx];
            if (next) {
                hapticTap();
                onSelectCamera(next, mode);
            }
        },
        [allCameras, camIndex, mode, onSelectCamera],
    );

    const handlePiP = useCallback(() => {
        if (!liveVideoEl) return;
        const safariVideo = liveVideoEl as HTMLVideoElement & {
            webkitSetPresentationMode?: (mode: string) => void;
            webkitSupportsPresentationMode?: (mode: string) => boolean;
        };
        if (
            typeof document.pictureInPictureEnabled === "boolean" &&
            document.pictureInPictureEnabled &&
            typeof liveVideoEl.requestPictureInPicture === "function"
        ) {
            void liveVideoEl.requestPictureInPicture().catch(() => {});
        } else if (safariVideo.webkitSupportsPresentationMode?.("picture-in-picture")) {
            safariVideo.webkitSetPresentationMode?.("picture-in-picture");
        }
    }, [liveVideoEl]);

    // Pre-warm active camera + immediate neighbors so swiping left/right starts H.264 near-instantly
    useEffect(() => {
        if (mode !== "live") return;
        const ids = new Set<string>([cam.id]);
        if (allCameras.length > 1 && camIndex >= 0) {
            const prev = allCameras[(camIndex - 1 + allCameras.length) % allCameras.length];
            const next = allCameras[(camIndex + 1) % allCameras.length];
            if (prev) ids.add(prev.id);
            if (next) ids.add(next.id);
        }
        void api.warmCameras(Array.from(ids)).catch(() => undefined);
    }, [allCameras, cam.id, camIndex, mode]);

    useEffect(() => {
        return () => {
            if (scrubTimerRef.current !== null) {
                window.clearTimeout(scrubTimerRef.current);
            }
            if (clipRetryTimerRef.current !== null) {
                window.clearTimeout(clipRetryTimerRef.current);
            }
            if (seekHudTimerRef.current !== null) {
                window.clearTimeout(seekHudTimerRef.current);
            }
            if (upNextTimerRef.current !== null) {
                window.clearTimeout(upNextTimerRef.current);
            }
        };
    }, []);

    const schedulePreviewTs = useCallback((ts: number) => {
        if (scrubTimerRef.current !== null) {
            window.clearTimeout(scrubTimerRef.current);
        }
        // 320ms debounce prevents spawning a storm of ffmpeg snapshot extractions during fast drags
        scrubTimerRef.current = window.setTimeout(() => {
            setPreviewTs(ts);
        }, 320);
    }, []);

    const playAroundTimestamp = useCallback(
        (ts: number, label?: string, eventId?: string, explicitEnd?: number | null) => {
            const clampedTs = Math.min(windowEnd - 5_000, Math.max(windowStart, ts));
            const start = Math.max(windowStart, clampedTs - 1_500);
            const rawEnd = explicitEnd && explicitEnd > clampedTs ? explicitEnd + 3_000 : clampedTs + 30_000;
            // Snappy 12s–45s clip bounds so Protect exports native H.264 MP4 fast and starts right near the action
            const end = Math.min(windowEnd, Math.min(start + 45_000, Math.max(start + 12_000, rawEnd)));
            setScrubTs(clampedTs);
            setPreviewTs(clampedTs);
            setClipError(null);
            setClipReady(false);
            setActiveClip({
                start: Math.floor(start),
                end: Math.floor(end),
                label: label ?? formatClock(clampedTs),
                eventId,
                targetMs: clampedTs,
            });
            setMode("timeline");
        },
        [windowEnd, windowStart],
    );

    const handleScrubStart = useCallback(
        (ts: number) => {
            setIsScrubbing(true);
            setScrubTs(ts);
            schedulePreviewTs(ts);
        },
        [schedulePreviewTs],
    );

    const handleScrubMove = useCallback(
        (ts: number) => {
            setScrubTs(ts);
            schedulePreviewTs(ts);
        },
        [schedulePreviewTs],
    );

    const handleScrubEnd = useCallback(
        (ts: number) => {
            setIsScrubbing(false);
            const toleranceMs = Math.max(20_000, Math.round((windowEnd - windowStart) * 0.02));
            let matched: CameraTimelineEvent | null = null;
            let bestDist = toleranceMs;
            for (const ev of timelineEvents) {
                const end = ev.end_ms ?? ev.start_ms + 15_000;
                const dist =
                    ts >= ev.start_ms && ts <= end
                        ? 0
                        : Math.min(Math.abs(ts - ev.start_ms), Math.abs(ts - end));
                if (dist <= bestDist) {
                    bestDist = dist;
                    matched = ev;
                    if (dist === 0) break;
                }
            }
            if (matched) {
                const app = eventAppearance(matched);
                playAroundTimestamp(
                    matched.start_ms,
                    `${app.label} • ${formatClock(matched.start_ms)}`,
                    matched.id,
                    matched.end_ms,
                );
                return;
            }
            playAroundTimestamp(ts);
        },
        [playAroundTimestamp, timelineEvents, windowEnd, windowStart],
    );

    const filteredTimelineEvents = useMemo(() => {
        if (timelineFilter === "all") return timelineEvents;
        return timelineEvents.filter((ev) => {
            const k = eventAppearance(ev).icon;
            return k === timelineFilter;
        });
    }, [timelineEvents, timelineFilter]);

    // Automatically select latest (or closest notification-matched) recorded event on Timeline load
    const latestEvent = filteredTimelineEvents[0] ?? timelineEvents[0] ?? null;
    const effectiveClip = useMemo(() => {
        if (activeClip) {
            if (initialTimestampMs && timelineEvents.length > 0 && !activeClip.label.includes("•")) {
                const matched =
                    (initialEventId ? timelineEvents.find((ev) => ev.id === initialEventId) : undefined) ??
                    timelineEvents.find((ev) => Math.abs(ev.start_ms - initialTimestampMs) <= 15_000);
                if (matched) {
                    const app = eventAppearance(matched);
                    return {
                        ...activeClip,
                        eventId: matched.id,
                        label: `${app.label} • ${formatClock(matched.start_ms)}`,
                    };
                }
            }
            return activeClip;
        }
        if (mode === "timeline" && !isScrubbing) {
            let targetEv = latestEvent;
            if (preferMatchedEvent && initialTimestampMs && timelineEvents.length > 0) {
                const byId = initialEventId
                    ? timelineEvents.find((ev) => ev.id === initialEventId)
                    : undefined;
                let nearest: CameraTimelineEvent | undefined;
                let bestDist = 180_000;
                for (const ev of timelineEvents) {
                    const dist = Math.abs(ev.start_ms - initialTimestampMs);
                    if (dist < bestDist) {
                        bestDist = dist;
                        nearest = ev;
                    }
                }
                targetEv = byId ?? nearest ?? latestEvent;
            }
            if (targetEv) {
                const app = eventAppearance(targetEv);
                const start = Math.max(windowStart, targetEv.start_ms - 1_500);
                const rawEnd =
                    targetEv.end_ms && targetEv.end_ms > targetEv.start_ms
                        ? targetEv.end_ms + 3_000
                        : targetEv.start_ms + 25_000;
                const safeEnd = Math.max(windowEnd, targetEv.start_ms + 12_000);
                const end = Math.min(safeEnd, Math.min(start + 45_000, Math.max(start + 12_000, rawEnd)));
                return {
                    start: Math.floor(start),
                    end: Math.floor(end),
                    label: `${app.label} • ${formatClock(targetEv.start_ms)}`,
                    eventId: targetEv.id,
                    targetMs: targetEv.start_ms,
                };
            }
        }
        return null;
    }, [
        activeClip,
        initialEventId,
        initialTimestampMs,
        isScrubbing,
        latestEvent,
        mode,
        preferMatchedEvent,
        timelineEvents,
        windowEnd,
        windowStart,
    ]);

    // Keep the scrubber playhead and scroll position synced to the currently playing clip
    // whenever the user isn't actively dragging/scrolling the timeline.
    const displayScrubTs = isScrubbing
        ? scrubTs
        : (effectiveClip?.targetMs ?? effectiveClip?.start ?? scrubTs);

    const clipUrl = effectiveClip
        ? `/api/v1/resources/${encodeURIComponent(cam.id)}/clip?start=${effectiveClip.start}&end=${effectiveClip.end}`
        : null;

    // Instant scrub preview: prefer a matching detection's cached Protect thumbnail (0ms ffmpeg!)
    const scrubPreviewUrl = useMemo(() => {
        const toleranceMs = Math.max(20_000, Math.round((windowEnd - windowStart) * 0.015));
        for (const ev of filteredTimelineEvents) {
            if (!ev.has_thumbnail) continue;
            const end = ev.end_ms ?? ev.start_ms + 15_000;
            if (scrubTs >= ev.start_ms - toleranceMs && scrubTs <= end + toleranceMs) {
                return `/api/v1/resources/${encodeURIComponent(cam.id)}/events/${encodeURIComponent(ev.id)}/thumbnail`;
            }
        }
        return `/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot-at?ts=${previewTs}`;
    }, [cam.id, filteredTimelineEvents, previewTs, scrubTs, windowEnd, windowStart]);

    // Instant clip poster: use Protect's pre-generated event thumbnail when available so loading a clip
    // NEVER triggers a competing /snapshot-at MP4 export + ffmpeg decode against the NVR!
    const clipPosterUrl = useMemo(() => {
        if (effectiveClip?.eventId) {
            const matched = timelineEvents.find((ev) => ev.id === effectiveClip.eventId);
            if (!matched || matched.has_thumbnail) {
                return `/api/v1/resources/${encodeURIComponent(cam.id)}/events/${encodeURIComponent(effectiveClip.eventId)}/thumbnail`;
            }
        }
        return `/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot-at?ts=${effectiveClip?.start ?? previewTs}`;
    }, [cam.id, effectiveClip, previewTs, timelineEvents]);

    // 1-Byte server ClipCache pre-warming for Prev & Next detection clips once current clip is playing
    useEffect(() => {
        if (
            mode !== "timeline" ||
            !clipReady ||
            !effectiveClip?.eventId ||
            filteredTimelineEvents.length < 2
        ) {
            return;
        }
        const curIdx = filteredTimelineEvents.findIndex((e) => e.id === effectiveClip.eventId);
        if (curIdx < 0) return;
        const neighbors = [filteredTimelineEvents[curIdx - 1], filteredTimelineEvents[curIdx + 1]].filter(
            (ev): ev is CameraTimelineEvent => Boolean(ev),
        );
        if (neighbors.length === 0) return;
        const ctrl = new AbortController();
        const timer = window.setTimeout(() => {
            for (const ev of neighbors) {
                const start = Math.floor(Math.max(windowStart, ev.start_ms - 1_500));
                const rawEnd =
                    ev.end_ms && ev.end_ms > ev.start_ms ? ev.end_ms + 3_000 : ev.start_ms + 25_000;
                const safeEnd = Math.max(windowEnd, ev.start_ms + 12_000);
                const end = Math.floor(
                    Math.min(safeEnd, Math.min(start + 45_000, Math.max(start + 12_000, rawEnd))),
                );
                const url = `/api/v1/resources/${encodeURIComponent(cam.id)}/clip?start=${start}&end=${end}`;
                void fetch(url, {
                    headers: { Range: "bytes=0-0" },
                    credentials: "same-origin",
                    signal: ctrl.signal,
                }).catch(() => undefined);
            }
        }, 450);
        return () => {
            window.clearTimeout(timer);
            ctrl.abort();
        };
    }, [cam.id, clipReady, effectiveClip?.eventId, filteredTimelineEvents, mode, windowEnd, windowStart]);

    const [prevClipUrl, setPrevClipUrl] = useState(clipUrl);
    if (clipUrl !== prevClipUrl) {
        setPrevClipUrl(clipUrl);
        setClipReady(false);
        setClipPaused(false);
        setClipEnded(false);
        setUpNextEvent(null);
        setClipTime(0);
        setClipDuration(0);
    }

    const toggleClipPlayback = useCallback(() => {
        const v = clipVideoRef.current;
        if (!v) return;
        if (v.ended) {
            v.currentTime = 0;
            void v.play().catch(() => undefined);
            return;
        }
        if (v.paused) {
            void v.play().catch(() => undefined);
        } else {
            v.pause();
        }
    }, []);

    const formatClipSec = (secs: number): string => {
        if (!Number.isFinite(secs) || secs < 0) return "0:00";
        const whole = Math.floor(secs);
        const m = Math.floor(whole / 60);
        const s = whole % 60;
        return `${m}:${String(s).padStart(2, "0")}`;
    };

    const jumpDetection = useCallback(
        (delta: -1 | 1) => {
            if (filteredTimelineEvents.length === 0) return;
            const curIdx = effectiveClip?.eventId
                ? filteredTimelineEvents.findIndex((e) => e.id === effectiveClip.eventId)
                : -1;
            // filteredTimelineEvents is newest-first: -1 moves older (+1 index), +1 moves newer (-1 index)
            const nextIdx =
                curIdx === -1 ? 0 : Math.max(0, Math.min(filteredTimelineEvents.length - 1, curIdx - delta));
            const ev = filteredTimelineEvents[nextIdx];
            if (!ev) return;
            const app = eventAppearance(ev);
            playAroundTimestamp(ev.start_ms, `${app.label} • ${formatClock(ev.start_ms)}`, ev.id, ev.end_ms);
        },
        [effectiveClip, filteredTimelineEvents, playAroundTimestamp],
    );

    useEffect(() => {
        jumpDetectionRef.current = jumpDetection;
    }, [jumpDetection]);

    const seekClipBy = useCallback(
        (deltaSeconds: number) => {
            const v = clipVideoRef.current;
            if (v && Number.isFinite(v.duration) && v.duration > 0) {
                v.currentTime = Math.max(0, Math.min(v.duration - 0.1, v.currentTime + deltaSeconds));
            } else {
                playAroundTimestamp(scrubTs + deltaSeconds * 1_000);
            }
            if (seekHudTimerRef.current !== null) {
                window.clearTimeout(seekHudTimerRef.current);
            }
            setSeekHud({
                label: deltaSeconds > 0 ? `+${deltaSeconds}s` : `${deltaSeconds}s`,
                side: deltaSeconds > 0 ? "right" : "left",
            });
            seekHudTimerRef.current = window.setTimeout(() => setSeekHud(null), 650);
        },
        [playAroundTimestamp, scrubTs],
    );

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (
                target &&
                (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
            ) {
                if (e.key === "Escape") onClose();
                return;
            }
            if (e.key === "Escape") {
                onClose();
            } else if (e.key === "m" || e.key === "M") {
                setMuted((m) => {
                    const next = !m;
                    setDefaultMuted(next);
                    return next;
                });
            } else if ((e.key === "l" || e.key === "L") && supportsTimeline) {
                setMode((prev) => {
                    if (prev === "live") {
                        setAnchorNow(Date.now());
                        return "timeline";
                    }
                    setStreamReady(false);
                    return "live";
                });
            } else if (mode === "timeline" && e.key === " ") {
                e.preventDefault();
                const v = clipVideoRef.current;
                if (v) {
                    if (v.paused) {
                        void v.play().catch(() => undefined);
                    } else {
                        v.pause();
                    }
                }
            } else if (mode === "timeline" && e.key === "ArrowLeft") {
                e.preventDefault();
                seekClipBy(-10);
            } else if (mode === "timeline" && e.key === "ArrowRight") {
                e.preventDefault();
                seekClipBy(10);
            } else if (mode === "timeline" && e.key === "[") {
                e.preventDefault();
                jumpDetection(-1);
            } else if (mode === "timeline" && e.key === "]") {
                e.preventDefault();
                jumpDetection(1);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [jumpDetection, mode, onClose, seekClipBy, setDefaultMuted, supportsTimeline]);

    const handleShareClip = async (customUrl?: string, customLabel?: string) => {
        const targetUrl = customUrl ?? clipUrl;
        if (!targetUrl || savingClip) return;
        hapticTap();
        setSavingClip(true);
        try {
            const resp = await fetch(targetUrl, { credentials: "same-origin" });
            if (!resp.ok) throw new Error(`Clip HTTP ${resp.status}`);
            const blob = await resp.blob();
            const safeName = cam.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "");
            const filename = `${safeName || "camera"}-clip-${new Date(effectiveClip?.start ?? Date.now()).toISOString().replace(/[:.]/g, "-")}.mp4`;
            const file = new File([blob], filename, { type: "video/mp4" });
            const outcome = await shareNativeOrCopy({
                title: `${cam.name} ${customLabel ?? "Clip"}`,
                text: `Recorded clip from Sentinel (${cam.name})`,
                files: [file],
            });
            if (outcome === "copied") {
                const objUrl = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = objUrl;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(objUrl);
                toast.ok(`Saved ${cam.name} MP4 clip`);
            }
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not export clip");
        } finally {
            setSavingClip(false);
        }
    };

    const handleSaveLast30s = async () => {
        const end = Math.floor(Date.now() - 1_500);
        const start = end - 30_000;
        const url = `/api/v1/resources/${encodeURIComponent(cam.id)}/clip?start=${start}&end=${end}`;
        await handleShareClip(url, "Last 30s");
    };

    const handleShareSnapshot = async () => {
        hapticTap();
        const snapUrl =
            mode === "timeline"
                ? `/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot-at?ts=${isScrubbing ? previewTs : displayScrubTs}`
                : cameraSnapshotUrl(cam.id, activeLens);
        try {
            const resp = await fetch(snapUrl, { credentials: "same-origin" });
            if (!resp.ok) throw new Error(`Snapshot HTTP ${resp.status}`);
            const blob = await resp.blob();
            const safeName = cam.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "");
            const filename = `${safeName || "camera"}-${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`;
            const file = new File([blob], filename, { type: blob.type || "image/jpeg" });
            const outcome = await shareNativeOrCopy({
                title: `${cam.name} Snapshot`,
                text: `Captured from Sentinel (${cam.name})`,
                files: [file],
            });
            if (outcome === "copied") {
                const objUrl = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = objUrl;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(objUrl);
                toast.ok(`Saved ${cam.name} snapshot`);
            }
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not capture snapshot");
        }
    };

    return (
        <div className="fixed inset-0 z-[70] flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
            {/* Single Clean Top Header Bar (zero stacked pill clutter, zero backdrop-blur) */}
            <div className="shrink-0 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)] px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-5">
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close camera player"
                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 sm:h-9 sm:w-9"
                        >
                            <X className="h-4 w-4 sm:h-4.5 sm:w-4.5" />
                        </button>
                        <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                                <span className="truncate text-[14.5px] font-semibold leading-tight text-[var(--text-primary)] sm:text-[15px]">
                                    {cam.name}
                                </span>
                                {allCameras.length > 1 && onSelectCamera && (
                                    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] p-0.5">
                                        <button
                                            type="button"
                                            onClick={() => stepCamera(-1)}
                                            aria-label="Previous camera"
                                            title="Previous camera"
                                            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-90"
                                        >
                                            <ChevronLeft className="h-3.5 w-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => stepCamera(1)}
                                            aria-label="Next camera"
                                            title="Next camera"
                                            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-90"
                                        >
                                            <ChevronRight className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                )}
                            </div>
                            {mode === "live" && (
                                <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-[var(--text-muted)]">
                                    <span
                                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                            streamReady
                                                ? "bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]"
                                                : "animate-pulse bg-[var(--accent)]"
                                        }`}
                                    />
                                    <span className="truncate">
                                        {streamReady
                                            ? transport === "h264"
                                                ? activeLens === "package"
                                                    ? "Live · Package"
                                                    : "Live · H.264"
                                                : quality === "hd"
                                                  ? "Live HD"
                                                  : "Live"
                                            : "Connecting…"}
                                    </span>
                                    {streamReady && telemetry && transport === "h264" && (
                                        <span className="hidden shrink-0 font-mono text-[10.5px] text-[var(--text-muted)] sm:inline">
                                            · {(telemetry.latencyMs / 1000).toFixed(1)}s
                                            {telemetry.fps > 0 ? ` · ${telemetry.fps}fps` : ""}
                                            {telemetry.kbps > 0
                                                ? ` · ${
                                                      telemetry.kbps >= 1000
                                                          ? `${(telemetry.kbps / 1000).toFixed(1)}M`
                                                          : `${telemetry.kbps}k`
                                                  }`
                                                : ""}
                                        </span>
                                    )}
                                    {zoom > 1 && (
                                        <span className="shrink-0 font-mono font-semibold text-[var(--accent)]">
                                            · {zoom.toFixed(1)}×
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                        {/* Desktop Live Zoom Controls */}
                        {mode === "live" && (
                            <div className="hidden items-center gap-1 lg:flex">
                                <button
                                    type="button"
                                    onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(1)))}
                                    aria-label="Zoom out"
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <ZoomOut className="h-3.5 w-3.5" />
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setZoom((z) => Math.min(5, +(z + 0.5).toFixed(1)))}
                                    aria-label="Zoom in"
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <ZoomIn className="h-3.5 w-3.5" />
                                </button>
                                {zoom > 1 && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setZoom(1);
                                            setPan({ x: 0, y: 0 });
                                        }}
                                        aria-label="Reset zoom"
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] active:scale-95"
                                    >
                                        <RotateCcw className="h-3.5 w-3.5" />
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Calm Mode Status Indicator (Live ↔ Timeline switched via drawer swipe or handle) */}
                        {mode === "live" ? (
                            <span className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] px-2.5 font-mono text-[10.5px] font-semibold tracking-wider uppercase text-[var(--text-secondary)]">
                                <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                        streamReady
                                            ? "bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]"
                                            : "animate-pulse bg-[var(--accent)]"
                                    }`}
                                />
                                <span>Live</span>
                            </span>
                        ) : (
                            <HapticTapButton
                                onClick={() => setToolsSheetOpen(true)}
                                ariaLabel="Timeline and camera tools"
                                title="More tools"
                                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <MoreHorizontal className="h-4 w-4" />
                            </HapticTapButton>
                        )}
                    </div>
                </div>
            </div>

            {/* Video / Live Viewport (Full-Bleed 16:9 in Vertical Timeline, Full Flex in Live / Horizontal) */}
            <div
                className={`relative flex items-center justify-center overflow-hidden bg-black select-none ${
                    mode === "timeline" && timelineOrientation === "vertical"
                        ? "aspect-video max-h-[38dvh] w-full shrink-0 lg:max-h-[45dvh]"
                        : "min-h-0 flex-1"
                }`}
                style={mode === "live" ? { touchAction: "none" } : undefined}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onWheel={(e) => {
                    if (mode !== "live") return;
                    e.preventDefault();
                    const delta = e.deltaY < 0 ? 0.25 : -0.25;
                    setZoom((z) => {
                        const next = Math.min(5, Math.max(1, +(z + delta).toFixed(2)));
                        if (next === 1) setPan({ x: 0, y: 0 });
                        return next;
                    });
                }}
                onPointerDown={(e) => {
                    if (mode !== "live" || zoom <= 1 || pinchRef.current) return;
                    setDragging({ x: e.clientX - pan.x, y: e.clientY - pan.y });
                }}
                onPointerMove={(e) => {
                    if (!dragging || pinchRef.current) return;
                    setPan({ x: e.clientX - dragging.x, y: e.clientY - dragging.y });
                }}
                onPointerUp={() => setDragging(null)}
                onPointerLeave={() => setDragging(null)}
            >
                {controlsOpen && cameraResource && (
                    <CameraHardwareDrawer
                        camera={cameraResource}
                        mode="sheet"
                        onClose={() => setControlsOpen(false)}
                    />
                )}
                {mode === "live" ? (
                    <div
                        style={{
                            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                            cursor: zoom > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in",
                        }}
                        onClick={(e) => {
                            const now = Date.now();
                            const isDoubleTap = now - lastTapRef.current.time < 300;
                            lastTapRef.current = { time: now, x: e.clientX };
                            if (!isDoubleTap && zoom === 1) return;
                            if (isDoubleTap) {
                                setZoom((z) => {
                                    if (z > 1) {
                                        setPan({ x: 0, y: 0 });
                                        return 1;
                                    }
                                    return 2.2;
                                });
                            }
                        }}
                        className="relative flex h-full w-full items-center justify-center transition-transform duration-75"
                    >
                        {/* Instant RAM-cached snapshot poster shown immediately at t=0ms */}
                        <img
                            src={posterUrl}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="h-full w-full object-contain"
                        />
                        {/* Zero-transcode hardware H.264 + AAC live player (ManagedMediaSource/MSE + MJPEG fallback) */}
                        <LiveCameraPlayer
                            key={`${cam.id}-${activeLens}`}
                            cameraId={cam.id}
                            lens={activeLens}
                            alt={`${cam.name} ${activeLens === "package" ? "package" : "live"} view`}
                            muted={muted}
                            fallbackQuality={quality}
                            onTransportChange={setTransport}
                            onReady={() => setStreamReady(true)}
                            onVideoElement={setLiveVideoEl}
                            onTelemetry={setTelemetry}
                        />
                    </div>
                ) : isScrubbing || !clipUrl || clipError ? (
                    <div className="relative flex h-full w-full items-center justify-center">
                        <img
                            src={scrubPreviewUrl}
                            alt=""
                            aria-hidden="true"
                            onError={(e) => {
                                const img = e.currentTarget;
                                if (!img.dataset.fallbackApplied) {
                                    img.dataset.fallbackApplied = "1";
                                    img.src = posterUrl;
                                } else {
                                    img.style.display = "none";
                                }
                            }}
                            className="h-full w-full object-contain"
                        />
                        {isScrubbing && (
                            <div className="sentinel-canvas-hud pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-3.5 py-1 font-mono text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">
                                {formatClock(scrubTs)}
                            </div>
                        )}
                        {!isScrubbing && (
                            <div className="absolute inset-x-3 bottom-3 flex flex-col items-center gap-2">
                                {clipError && (
                                    <div className="sentinel-canvas-hud max-w-md rounded-2xl px-3.5 py-1.5 text-center text-[12px] font-medium text-[var(--status-warn)]">
                                        {clipError}
                                    </div>
                                )}
                                <div className="flex items-center justify-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setPreferMatchedEvent(false);
                                            playAroundTimestamp(scrubTs);
                                        }}
                                        className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] shadow-lg transition hover:bg-[var(--accent-hover)] active:scale-95"
                                    >
                                        <Play className="h-3.5 w-3.5 fill-current" />
                                        <span>{clipError ? "Retry Clip" : "Play Here"}</span>
                                    </button>
                                    {clipError && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setClipError(null);
                                                setMode("live");
                                            }}
                                            className="sentinel-canvas-hud inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold text-[var(--text-primary)] shadow-lg transition hover:brightness-110 active:scale-95"
                                        >
                                            <Radio className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                            <span>Watch Live</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="relative h-full w-full">
                        <img
                            src={clipPosterUrl}
                            alt=""
                            aria-hidden="true"
                            onError={(e) => {
                                const img = e.currentTarget;
                                if (!img.dataset.fallbackApplied) {
                                    img.dataset.fallbackApplied = "1";
                                    img.src = posterUrl;
                                } else {
                                    img.style.display = "none";
                                }
                            }}
                            className="h-full w-full object-contain"
                        />
                        <video
                            ref={clipVideoRef}
                            key={clipUrl}
                            src={clipUrl}
                            autoPlay
                            muted={muted}
                            playsInline
                            preload="auto"
                            onClick={(e) => {
                                const now = Date.now();
                                const rect = e.currentTarget.getBoundingClientRect();
                                const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
                                const isDoubleTap =
                                    now - lastTapRef.current.time < 280 &&
                                    Math.abs(e.clientX - lastTapRef.current.x) < 70;
                                lastTapRef.current = { time: now, x: e.clientX };
                                if (isDoubleTap && (relX < 0.35 || relX > 0.65)) {
                                    hapticTap("light");
                                    seekClipBy(relX < 0.35 ? -10 : 10);
                                    return;
                                }
                                toggleClipPlayback();
                            }}
                            onLoadedMetadata={() => {
                                const v = clipVideoRef.current;
                                if (!v || !clipUrl || !effectiveClip) return;
                                if (Number.isFinite(v.duration) && v.duration > 0) {
                                    setClipDuration(v.duration);
                                }
                                if (clipSeekAppliedRef.current === clipUrl) return;
                                clipSeekAppliedRef.current = clipUrl;
                                const requestedSpanSec = Math.max(
                                    1,
                                    (effectiveClip.end - effectiveClip.start) / 1000,
                                );
                                // Protect aligns exported MP4s backward to the previous GOP keyframe (often 4–10s early).
                                // Skip past excess dead-air lead-in so motion starts ~1.5s into playback.
                                if (Number.isFinite(v.duration) && v.duration > requestedSpanSec + 2.5) {
                                    const extraLead = v.duration - requestedSpanSec;
                                    const targetSeek = Math.min(
                                        Math.max(0, v.duration - 4),
                                        Math.max(0, extraLead - 1.2),
                                    );
                                    if (targetSeek > 0.8) {
                                        v.currentTime = targetSeek;
                                    }
                                }
                            }}
                            onTimeUpdate={() => {
                                const v = clipVideoRef.current;
                                if (!v) return;
                                setClipTime(v.currentTime);
                                if (Number.isFinite(v.duration) && v.duration > 0) {
                                    setClipDuration(v.duration);
                                }
                            }}
                            onPlay={() => {
                                setClipPaused(false);
                                setClipEnded(false);
                            }}
                            onPause={() => {
                                setClipPaused(true);
                            }}
                            onEnded={() => {
                                setClipPaused(true);
                                setClipEnded(true);
                                if (
                                    autoPlayNext &&
                                    effectiveClip?.eventId &&
                                    filteredTimelineEvents.length > 1
                                ) {
                                    const curIdx = filteredTimelineEvents.findIndex(
                                        (e) => e.id === effectiveClip.eventId,
                                    );
                                    // Advance to the next newer detection (or older if already at newest)
                                    const nextEv =
                                        curIdx > 0
                                            ? filteredTimelineEvents[curIdx - 1]
                                            : curIdx >= 0 && curIdx + 1 < filteredTimelineEvents.length
                                              ? filteredTimelineEvents[curIdx + 1]
                                              : null;
                                    if (nextEv) {
                                        setUpNextEvent(nextEv);
                                        if (upNextTimerRef.current !== null) {
                                            window.clearTimeout(upNextTimerRef.current);
                                        }
                                        upNextTimerRef.current = window.setTimeout(() => {
                                            setUpNextEvent(null);
                                            const app = eventAppearance(nextEv);
                                            playAroundTimestamp(
                                                nextEv.start_ms,
                                                `${app.label} • ${formatClock(nextEv.start_ms)}`,
                                                nextEv.id,
                                                nextEv.end_ms,
                                            );
                                        }, 2_200);
                                    }
                                }
                            }}
                            onLoadedData={() => {
                                setClipReady(true);
                                const v = clipVideoRef.current;
                                if (v) {
                                    v.playbackRate = clipSpeed;
                                    if (v.paused) {
                                        void v.play().catch(() => undefined);
                                    }
                                }
                            }}
                            onCanPlay={() => {
                                setClipReady(true);
                            }}
                            onPlaying={() => {
                                setClipReady(true);
                                setClipPaused(false);
                                setClipEnded(false);
                                if (clipVideoRef.current) {
                                    clipVideoRef.current.playbackRate = clipSpeed;
                                }
                            }}
                            onError={() => {
                                // First, if opened from a notification timestamp that didn't align with Protect's
                                // motion-only recording start (e.g. slight clock skew), auto-snap to the nearest
                                // recorded Protect event in the timeline instead of showing an error.
                                if (initialTimestampMs && !preferMatchedEvent) {
                                    setAnchorNow(Date.now());
                                    setPreferMatchedEvent(true);
                                    setActiveClip(null);
                                    setClipError(null);
                                    setClipReady(false);
                                    void refetchTimeline();
                                    return;
                                }
                                const isVeryRecent =
                                    Boolean(effectiveClip) && Date.now() - (effectiveClip?.end ?? 0) < 30_000;
                                if (isVeryRecent && !clipAutoRetried && effectiveClip) {
                                    setClipAutoRetried(true);
                                    setClipError("Finalizing recent recording… retrying in 2s");
                                    if (clipRetryTimerRef.current !== null) {
                                        window.clearTimeout(clipRetryTimerRef.current);
                                    }
                                    clipRetryTimerRef.current = window.setTimeout(() => {
                                        const freshNow = Date.now();
                                        setAnchorNow(freshNow);
                                        setClipError(null);
                                        setClipReady(false);
                                        setActiveClip({
                                            ...effectiveClip,
                                            end: Math.max(
                                                effectiveClip.start + 6_000,
                                                Math.floor(
                                                    Math.min(freshNow - 1_000, effectiveClip.start + 35_000),
                                                ),
                                            ),
                                        });
                                        void refetchTimeline();
                                    }, 2_200);
                                    return;
                                }
                                setClipError(
                                    "Clip unavailable at this second — pick an event below or watch live.",
                                );
                            }}
                            className={`absolute inset-0 z-10 h-full w-full cursor-pointer bg-[var(--bg-terminal)] object-contain transition-opacity duration-300 ease-out ${
                                clipReady ? "opacity-100" : "opacity-0"
                            }`}
                        />
                        <div
                            aria-hidden={clipReady}
                            data-clear={clipReady ? "true" : "false"}
                            className="sentinel-glass-veil pointer-events-none absolute inset-0 z-20 flex items-center justify-center overflow-hidden"
                        >
                            <div className="sentinel-glass-sheen absolute inset-y-0 left-0 w-1/2" />
                            <div className="sentinel-canvas-hud relative flex items-center gap-2.5 rounded-full px-4 py-2 text-[13px] font-medium text-[var(--text-primary)]">
                                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
                                <span>Buffering clip…</span>
                            </div>
                        </div>

                        {seekHud && (
                            <div
                                aria-live="polite"
                                className={`sentinel-canvas-hud pointer-events-none absolute top-1/2 z-30 -translate-y-1/2 rounded-full px-3.5 py-1.5 font-mono text-[13px] font-bold text-[var(--text-primary)] shadow-lg ${
                                    seekHud.side === "left" ? "left-6" : "right-6"
                                }`}
                            >
                                {seekHud.label}
                            </div>
                        )}

                        {upNextEvent && (
                            <div className="sentinel-canvas-hud absolute inset-x-4 bottom-4 z-30 mx-auto flex max-w-sm items-center justify-between gap-2.5 rounded-2xl border border-[var(--accent)]/55 px-3.5 py-2.5 shadow-xl">
                                <div className="min-w-0">
                                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                        Up Next
                                    </div>
                                    <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        {eventAppearance(upNextEvent).label} ·{" "}
                                        {formatClock(upNextEvent.start_ms)}
                                    </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (upNextTimerRef.current !== null) {
                                                window.clearTimeout(upNextTimerRef.current);
                                            }
                                            const target = upNextEvent;
                                            setUpNextEvent(null);
                                            const app = eventAppearance(target);
                                            playAroundTimestamp(
                                                target.start_ms,
                                                `${app.label} • ${formatClock(target.start_ms)}`,
                                                target.id,
                                                target.end_ms,
                                            );
                                        }}
                                        className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] active:scale-95"
                                    >
                                        <Play className="h-3 w-3 fill-current" />
                                        Play
                                    </button>
                                    <button
                                        type="button"
                                        aria-label="Cancel auto-play next"
                                        onClick={() => {
                                            if (upNextTimerRef.current !== null) {
                                                window.clearTimeout(upNextTimerRef.current);
                                            }
                                            setUpNextEvent(null);
                                        }}
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Floating Dual-Lens PiP Window (Package Cam ↔ Main Lens Swap) */}
                {mode === "live" && hasPackageCamera && (
                    <div
                        className="absolute right-4 bottom-4 z-30 sm:right-6 sm:bottom-6"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {pipCollapsed ? (
                            <button
                                type="button"
                                onClick={() => setPipCollapsed(false)}
                                className="sentinel-canvas-hud inline-flex cursor-pointer items-center gap-2 rounded-full px-3.5 py-2 text-[12px] font-semibold text-[var(--text-primary)] transition-all hover:border-[var(--accent)] active:scale-95"
                            >
                                <Package className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span>
                                    {secondaryLens === "package" ? "Show Package Cam" : "Show Main Lens"}
                                </span>
                            </button>
                        ) : (
                            <div className="group/pip relative w-36 overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] shadow-[var(--shadow-md)] transition-all duration-200 hover:scale-[1.03] hover:border-[var(--accent)] sm:w-52">
                                <button
                                    type="button"
                                    onClick={handleSwapLens}
                                    title={
                                        secondaryLens === "package"
                                            ? "Swap to Package Camera"
                                            : "Swap back to Main Camera"
                                    }
                                    aria-label={
                                        secondaryLens === "package"
                                            ? "Swap to Package Camera"
                                            : "Swap back to Main Camera"
                                    }
                                    className="block w-full cursor-pointer text-left focus:outline-none"
                                >
                                    <SmoothCameraSnapshot
                                        cameraId={cam.id}
                                        lens={secondaryLens}
                                        alt={`${cam.name} ${secondaryLens === "package" ? "package" : "main"} lens`}
                                        aspectClassName="aspect-[4/3]"
                                        refreshIntervalMs={3_000}
                                    />
                                    <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)]/95 px-2.5 py-1.5">
                                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold tracking-tight text-[var(--text-primary)]">
                                            {secondaryLens === "package" ? (
                                                <Package className="h-3 w-3 text-[var(--accent)]" />
                                            ) : (
                                                <Camera className="h-3 w-3 text-[var(--accent)]" />
                                            )}
                                            {secondaryLens === "package" ? "Package" : "Main"}
                                        </span>
                                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors group-hover/pip:bg-[var(--accent)] group-hover/pip:text-[var(--accent-fg)]">
                                            <ArrowLeftRight className="h-3 w-3" />
                                        </span>
                                    </div>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPipCollapsed(true)}
                                    aria-label="Hide picture-in-picture lens"
                                    title="Hide PiP"
                                    className="sentinel-canvas-hud absolute top-1.5 left-1.5 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] opacity-0 transition-opacity group-hover/pip:opacity-100 hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </div>
                        )}
                    </div>
                )}

                {/* Whisper-Quiet On-Video Bottom HUD in Timeline Mode (zero stacked bars below video!) */}
                {mode === "timeline" && (
                    <>
                        {clipUrl && !isScrubbing && !clipError ? (
                            <>
                                <div
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-16 bg-gradient-to-t from-black/85 via-black/35 to-transparent"
                                />
                                <div
                                    className="absolute inset-x-0 bottom-2 z-30 flex items-center justify-between gap-2 px-2.5 sm:px-4"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={toggleClipPlayback}
                                            aria-label={
                                                clipEnded
                                                    ? "Replay clip"
                                                    : clipPaused
                                                      ? "Play clip"
                                                      : "Pause clip"
                                            }
                                            title={clipEnded ? "Replay clip" : clipPaused ? "Play" : "Pause"}
                                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 active:scale-95"
                                        >
                                            {clipEnded ? (
                                                <RotateCcw className="h-3.5 w-3.5" />
                                            ) : clipPaused ? (
                                                <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
                                            ) : (
                                                <Pause className="h-3.5 w-3.5 fill-current" />
                                            )}
                                        </button>
                                        <span className="font-mono text-[11px] font-medium tabular-nums text-white/90">
                                            {formatClipSec(clipTime)}
                                            <span className="text-white/50">
                                                {" "}
                                                / {formatClipSec(clipDuration)}
                                            </span>
                                        </span>
                                    </div>

                                    <div className="flex items-center gap-1">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setClipSpeed((s) =>
                                                    s === 1 ? 2 : s === 2 ? 4 : s === 4 ? 8 : 1,
                                                );
                                            }}
                                            aria-label={`Playback speed ${clipSpeed}x`}
                                            title="Cycle playback speed"
                                            className={`flex h-7 min-w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-full px-2 font-mono text-[11px] font-semibold transition active:scale-95 ${
                                                clipSpeed > 1
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-white/15 text-white hover:bg-white/25"
                                            }`}
                                        >
                                            {clipSpeed}×
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setMuted((m) => {
                                                    const next = !m;
                                                    setDefaultMuted(next);
                                                    return next;
                                                });
                                            }}
                                            aria-label={muted ? "Unmute camera audio" : "Mute camera audio"}
                                            title={muted ? "Unmute audio" : "Mute audio"}
                                            className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition active:scale-95 ${
                                                muted
                                                    ? "bg-white/15 text-white/90 hover:bg-white/25"
                                                    : "bg-[var(--status-ok)] text-white"
                                            }`}
                                        >
                                            {muted ? (
                                                <VolumeX className="h-3.5 w-3.5" />
                                            ) : (
                                                <Volume2 className="h-3.5 w-3.5" />
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={savingClip}
                                            onClick={() => void handleShareClip()}
                                            aria-label={`Save or share ${cam.name} video clip`}
                                            title="Save / Share MP4 Clip"
                                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 active:scale-95 disabled:opacity-40"
                                        >
                                            <Download
                                                className={`h-3.5 w-3.5 ${savingClip ? "animate-pulse text-[var(--accent)]" : ""}`}
                                            />
                                        </button>
                                    </div>
                                </div>

                                {/* Sleek 2.5px Interactive Clip Progress Hairline Flush Along Video Seam */}
                                <div
                                    role="slider"
                                    tabIndex={0}
                                    aria-label="Seek within clip"
                                    aria-valuemin={0}
                                    aria-valuemax={Math.round(clipDuration)}
                                    aria-valuenow={Math.round(clipTime)}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        if (rect.width <= 0 || clipDuration <= 0) return;
                                        const ratio = Math.min(
                                            1,
                                            Math.max(0, (e.clientX - rect.left) / rect.width),
                                        );
                                        const next = ratio * clipDuration;
                                        setClipTime(next);
                                        if (clipVideoRef.current && Number.isFinite(next)) {
                                            clipVideoRef.current.currentTime = next;
                                        }
                                    }}
                                    className="group/prog absolute inset-x-0 bottom-0 z-30 flex h-2.5 cursor-pointer items-end"
                                >
                                    <div className="relative h-[2.5px] w-full bg-white/25 transition-all group-hover/prog:h-1">
                                        <div
                                            style={{
                                                width: `${
                                                    clipDuration > 0
                                                        ? Math.min(100, (clipTime / clipDuration) * 100)
                                                        : 0
                                                }%`,
                                            }}
                                            className="h-full bg-[var(--accent)]"
                                        />
                                    </div>
                                </div>
                            </>
                        ) : null}
                    </>
                )}
            </div>

            {/* Live 1-Tap Quick Voice Replies + In-Player Doorbell Intercom Bar */}
            {mode === "live" && supportsMessages && (
                <InPlayerIntercomBar cameraId={cam.id} cameraName={cam.name} />
            )}

            {/* Swipe-Up Timeline Drawer Handle + Clean Thumb-Reachable Action Dock in Live Mode */}
            {mode === "live" && (
                <div
                    style={
                        liveDrawerPullY < 0
                            ? { transform: `translateY(${liveDrawerPullY}px)`, transition: "none" }
                            : {
                                  transform: "translateY(0px)",
                                  transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                              }
                    }
                    className="shrink-0 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)] pb-[max(0.625rem,env(safe-area-inset-bottom,0px))]"
                >
                    {supportsTimeline && (
                        <div
                            onTouchStart={(e) => {
                                if (e.touches.length !== 1) return;
                                const t = e.touches[0];
                                if (t) liveHandleSwipeRef.current = { startX: t.clientX, startY: t.clientY };
                            }}
                            onTouchMove={(e) => {
                                const sw = liveHandleSwipeRef.current;
                                if (!sw || e.touches.length !== 1) return;
                                const t = e.touches[0];
                                if (!t) return;
                                const dy = t.clientY - sw.startY;
                                if (dy < 0) {
                                    setLiveDrawerPullY(Math.max(-56, Math.round(dy * 0.65)));
                                } else {
                                    setLiveDrawerPullY(0);
                                }
                            }}
                            onTouchEnd={() => {
                                const pulled = liveDrawerPullY;
                                liveHandleSwipeRef.current = null;
                                setLiveDrawerPullY(0);
                                if (pulled <= -24) {
                                    hapticTap("medium");
                                    playTactileTick("detent");
                                    setAnchorNow(Date.now());
                                    setMode("timeline");
                                }
                            }}
                            onTouchCancel={() => {
                                liveHandleSwipeRef.current = null;
                                setLiveDrawerPullY(0);
                            }}
                            className="border-b border-[var(--border-subtle)]/40"
                        >
                            <HapticTapButton
                                onClick={() => {
                                    playTactileTick("detent");
                                    setAnchorNow(Date.now());
                                    setMode("timeline");
                                }}
                                ariaLabel="Open Timeline"
                                className="flex w-full cursor-pointer flex-col items-center gap-1 pt-2 pb-1.5 transition hover:bg-[var(--bg-subtle)]/40"
                            >
                                <span
                                    aria-hidden="true"
                                    className="h-[3.5px] w-9 rounded-full bg-[var(--border-strong)]/85"
                                />
                                <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold tracking-wider uppercase text-[var(--text-muted)]">
                                    <ChevronUp className="h-3 w-3 text-[var(--accent)]" />
                                    <span>Timeline</span>
                                </span>
                            </HapticTapButton>
                        </div>
                    )}

                    <div className="mx-auto flex max-w-xl items-center justify-around gap-1.5 px-3 pt-2 sm:px-5">
                        {transport === "h264" && (
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setMuted((m) => {
                                        const next = !m;
                                        setDefaultMuted(next);
                                        return next;
                                    });
                                }}
                                aria-label={muted ? "Unmute camera audio" : "Mute camera audio"}
                                className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition active:scale-95 ${
                                    muted
                                        ? "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                        : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                }`}
                            >
                                {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                                <span>{muted ? "Muted" : "Audio"}</span>
                            </button>
                        )}

                        {transport === "mjpeg" && (
                            <button
                                type="button"
                                onClick={() => {
                                    setStreamReady(false);
                                    toggleQuality();
                                }}
                                title="Toggle stream quality"
                                className="inline-flex h-9 cursor-pointer items-center rounded-full bg-[var(--bg-subtle)] px-3 font-mono text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                            >
                                {quality === "hd" ? "HD" : "FAST"}
                            </button>
                        )}

                        {supportsTimeline && (
                            <button
                                type="button"
                                disabled={savingClip}
                                onClick={() => void handleSaveLast30s()}
                                aria-label={`Save last 30 seconds from ${cam.name}`}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-subtle)] active:scale-95 disabled:opacity-50"
                            >
                                <Download className="h-4 w-4 text-[var(--accent)]" />
                                <span>{savingClip ? "Saving…" : "Save 30s"}</span>
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={() => void handleShareSnapshot()}
                            aria-label={`Share or save ${cam.name} snapshot`}
                            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <Share2 className="h-4 w-4" />
                            <span>Photo</span>
                        </button>

                        {supportsMessages && onOpenMessages && (
                            <button
                                type="button"
                                onClick={() => onOpenMessages("screen")}
                                aria-label={`Message or speak on ${cam.name}`}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-subtle)] active:scale-95"
                            >
                                <MessageSquare className="h-4 w-4 text-[var(--accent)]" />
                                <span className="hidden sm:inline">Message</span>
                            </button>
                        )}

                        {cameraResource && (
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setControlsOpen(true);
                                }}
                                aria-label={`Hardware settings for ${cam.name}`}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <SlidersHorizontal className="h-4 w-4" />
                                <span className="hidden sm:inline">Controls</span>
                            </button>
                        )}

                        {transport === "h264" && liveVideoEl && (
                            <button
                                type="button"
                                onClick={handlePiP}
                                aria-label="Picture in Picture"
                                title="Picture in Picture"
                                className="hidden h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] active:scale-95 sm:flex"
                            >
                                <PictureInPicture2 className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Full-Bleed Edge-to-Edge Interactive Timeline Scrubber (flows directly from video!) */}
            {mode === "timeline" && (
                <CameraTimelineScrubber
                    cameraId={cam.id}
                    windowHours={windowHours}
                    windowStart={windowStart}
                    windowEnd={windowEnd}
                    scrubTs={displayScrubTs}
                    isScrubbing={isScrubbing}
                    timelineFilter={timelineFilter}
                    orientation={timelineOrientation}
                    filteredTimelineEvents={filteredTimelineEvents}
                    timelineLoading={timelineLoading}
                    timelineError={timelineError}
                    effectiveClipEventId={effectiveClip?.eventId}
                    onSelectWindowHours={(hours) => {
                        const now = Date.now();
                        setAnchorNow(now);
                        setWindowHours(hours);
                        setActiveClip(null);
                        setClipError(null);
                        setScrubTs(now - Math.min(60_000, hours * 300_000));
                    }}
                    onChangeTimelineFilter={setTimelineFilter}
                    onJumpDetection={jumpDetection}
                    onJumpLive={() => {
                        setStreamReady(false);
                        setMode("live");
                    }}
                    onScrubStart={handleScrubStart}
                    onScrubMove={handleScrubMove}
                    onScrubEnd={handleScrubEnd}
                    onPlayEvent={(ts, label, eventId, explicitEnd) =>
                        playAroundTimestamp(ts, label, eventId, explicitEnd)
                    }
                />
            )}

            {/* Clean Bottom Sheet for Secondary Timeline & Camera Tools (`⋯`) */}
            {toolsSheetOpen && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Timeline and camera tools"
                    className="fixed inset-0 z-[80] flex items-end justify-center bg-black/55 sm:items-center"
                    onClick={() => setToolsSheetOpen(false)}
                >
                    <div
                        className="w-full max-w-md rounded-t-3xl border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] p-4 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] shadow-2xl sm:rounded-3xl"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="mb-3 flex items-center justify-between">
                            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                Timeline &amp; Camera Tools
                            </h3>
                            <button
                                type="button"
                                onClick={() => setToolsSheetOpen(false)}
                                aria-label="Close tools"
                                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        {/* Playback Speed + ±10s Seek Quick Row */}
                        <div className="mb-3 flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)] p-2">
                            <div className="flex items-center gap-1">
                                {([1, 2, 4, 8] as const).map((spd) => (
                                    <button
                                        key={spd}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setClipSpeed(spd);
                                        }}
                                        className={`h-7 cursor-pointer rounded-lg px-2 font-mono text-[11.5px] font-semibold transition ${
                                            clipSpeed === spd
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                                        }`}
                                    >
                                        {spd}×
                                    </button>
                                ))}
                            </div>
                            <div className="flex items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => {
                                        seekClipBy(-10);
                                        setToolsSheetOpen(false);
                                    }}
                                    className="h-7 cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] px-2 font-mono text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                >
                                    −10s
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        seekClipBy(10);
                                        setToolsSheetOpen(false);
                                    }}
                                    className="h-7 cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] px-2 font-mono text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                >
                                    +10s
                                </button>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => {
                                    toggleTimelineOrientation();
                                    setToolsSheetOpen(false);
                                }}
                                className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65 px-3 py-2.5 text-left transition hover:border-[var(--border-strong)] active:scale-[0.98]"
                            >
                                <ArrowUpDown className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                <div className="min-w-0">
                                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                        {timelineOrientation === "vertical"
                                            ? "Horizontal Rail"
                                            : "Vertical Scrubber"}
                                    </div>
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        Switch layout
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setAutoPlayNext((v) => !v);
                                }}
                                className={`flex cursor-pointer items-center gap-2.5 rounded-2xl border px-3 py-2.5 text-left transition active:scale-[0.98] ${
                                    autoPlayNext
                                        ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]/50"
                                        : "border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65"
                                }`}
                            >
                                <Repeat
                                    className={`h-4 w-4 shrink-0 ${
                                        autoPlayNext ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                                    }`}
                                />
                                <div className="min-w-0">
                                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                        Auto-Play Next
                                    </div>
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        {autoPlayNext ? "Enabled" : "Off"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setToolsSheetOpen(false);
                                    void handleShareSnapshot();
                                }}
                                className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65 px-3 py-2.5 text-left transition hover:border-[var(--border-strong)] active:scale-[0.98]"
                            >
                                <Share2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                                <div className="min-w-0">
                                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                        Save Photo
                                    </div>
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        Snapshot frame
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setToolsSheetOpen(false);
                                    setBookmarkOpen(true);
                                }}
                                className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65 px-3 py-2.5 text-left transition hover:border-[var(--border-strong)] active:scale-[0.98]"
                            >
                                <Bookmark className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                                <div className="min-w-0">
                                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                        Bookmark
                                    </div>
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        Save timestamp
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setAnchorNow(Date.now());
                                    void refetchTimeline();
                                    setToolsSheetOpen(false);
                                }}
                                className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65 px-3 py-2.5 text-left transition hover:border-[var(--border-strong)] active:scale-[0.98]"
                            >
                                <RefreshCw className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                                <div className="min-w-0">
                                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                        Refresh Events
                                    </div>
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        Reload timeline
                                    </div>
                                </div>
                            </button>

                            <HapticTapButton
                                onClick={() => {
                                    const next = !tactileAudioOn;
                                    setTactileAudioOn(next);
                                    setTactileTickAudioEnabled(next);
                                    if (next) {
                                        playTactileTick("detent");
                                    }
                                }}
                                className={`flex cursor-pointer items-center gap-2.5 rounded-2xl border px-3 py-2.5 text-left transition active:scale-[0.98] ${
                                    tactileAudioOn
                                        ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]/50"
                                        : "border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65"
                                }`}
                            >
                                <Volume2
                                    className={`h-4 w-4 shrink-0 ${
                                        tactileAudioOn ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                                    }`}
                                />
                                <div className="min-w-0">
                                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                        Tactile Tick Clicks
                                    </div>
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        {tactileAudioOn ? "Mechanical audio on" : "Silent"}
                                    </div>
                                </div>
                            </HapticTapButton>

                            {cameraResource && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setToolsSheetOpen(false);
                                        setControlsOpen(true);
                                    }}
                                    className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65 px-3 py-2.5 text-left transition hover:border-[var(--border-strong)] active:scale-[0.98]"
                                >
                                    <SlidersHorizontal className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                                    <div className="min-w-0">
                                        <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                            Camera Controls
                                        </div>
                                        <div className="text-[10.5px] text-[var(--text-muted)]">
                                            IR, HDR, Snooze
                                        </div>
                                    </div>
                                </button>
                            )}

                            {supportsMessages && onOpenMessages && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setToolsSheetOpen(false);
                                        onOpenMessages("screen");
                                    }}
                                    className="col-span-2 flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/65 px-3 py-2.5 text-left transition hover:border-[var(--border-strong)] active:scale-[0.98]"
                                >
                                    <MessageSquare className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                    <div className="min-w-0">
                                        <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                            Doorbell Screen &amp; Voice Message
                                        </div>
                                        <div className="text-[10.5px] text-[var(--text-muted)]">
                                            Display text or play chime message
                                        </div>
                                    </div>
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <CameraBookmarkModal
                open={bookmarkOpen}
                onOpenChange={setBookmarkOpen}
                cameras={[{ id: cam.id, name: cam.name }]}
                defaultCameraId={cam.id}
                timestampMs={displayScrubTs}
            />
        </div>
    );
}
