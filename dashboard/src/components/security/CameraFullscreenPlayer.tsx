import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent as ReactTouchEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    ArrowLeftRight,
    Camera,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Clock,
    Download,
    History,
    MessageSquare,
    Package,
    Pause,
    PictureInPicture2,
    Play,
    Radio,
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
import { hapticTap, shareNativeOrCopy } from "../../pwa/nativeCapabilities";
import { toast } from "../../store/toastStore";
import { useUiStore } from "../../store/uiStore";
import { CameraBookmarkModal } from "../CameraBookmarkModal";
import { CameraHardwareDrawer } from "../CameraQuickControls";
import { LiveCameraPlayer, type LiveStreamTelemetry, type LiveTransportMode } from "../LiveCameraPlayer";
import { SmoothCameraSnapshot, cameraSnapshotUrl, type CameraLens } from "../SmoothCameraSnapshot";
import { CameraTimelineScrubber } from "./CameraTimelineScrubber";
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
    const lastTapRef = useRef<number>(0);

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
    const [timelineDrawerOpen, setTimelineDrawerOpen] = useState(() => !initialTimestampMs);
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
        if (mode !== "live") return;
        if (e.touches.length === 2) {
            const t0 = e.touches[0];
            const t1 = e.touches[1];
            if (!t0 || !t1) return;
            const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
            pinchRef.current = { dist, startZoom: zoom };
            setDragging(null);
        }
    };

    const handleTouchMove = (e: ReactTouchEvent<HTMLDivElement>) => {
        if (mode !== "live") return;
        if (e.touches.length === 2 && pinchRef.current) {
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

    useEffect(() => {
        return () => {
            if (scrubTimerRef.current !== null) {
                window.clearTimeout(scrubTimerRef.current);
            }
            if (clipRetryTimerRef.current !== null) {
                window.clearTimeout(clipRetryTimerRef.current);
            }
        };
    }, []);

    const schedulePreviewTs = useCallback((ts: number) => {
        if (scrubTimerRef.current !== null) {
            window.clearTimeout(scrubTimerRef.current);
        }
        scrubTimerRef.current = window.setTimeout(() => {
            setPreviewTs(ts);
        }, 140);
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
            playAroundTimestamp(ts);
        },
        [playAroundTimestamp],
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

    const clipUrl = effectiveClip
        ? `/api/v1/resources/${encodeURIComponent(cam.id)}/clip?start=${effectiveClip.start}&end=${effectiveClip.end}`
        : null;

    const [prevClipUrl, setPrevClipUrl] = useState(clipUrl);
    if (clipUrl !== prevClipUrl) {
        setPrevClipUrl(clipUrl);
        setClipReady(false);
        setClipPaused(false);
        setClipEnded(false);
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

    const seekClipBy = useCallback(
        (deltaSeconds: number) => {
            const v = clipVideoRef.current;
            if (v && Number.isFinite(v.duration) && v.duration > 0) {
                v.currentTime = Math.max(0, Math.min(v.duration - 0.1, v.currentTime + deltaSeconds));
            } else {
                playAroundTimestamp(scrubTs + deltaSeconds * 1_000);
            }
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

    const handleShareClip = async () => {
        if (!clipUrl || savingClip) return;
        hapticTap();
        setSavingClip(true);
        try {
            const resp = await fetch(clipUrl, { credentials: "same-origin" });
            if (!resp.ok) throw new Error(`Clip HTTP ${resp.status}`);
            const blob = await resp.blob();
            const safeName = cam.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "");
            const filename = `${safeName || "camera"}-clip-${new Date(effectiveClip?.start ?? Date.now()).toISOString().replace(/[:.]/g, "-")}.mp4`;
            const file = new File([blob], filename, { type: "video/mp4" });
            const outcome = await shareNativeOrCopy({
                title: `${cam.name} Clip`,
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

    const handleShareSnapshot = async () => {
        hapticTap();
        const snapUrl =
            mode === "timeline"
                ? `/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot-at?ts=${previewTs}`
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
            {/* Themed Optical-Glass Top Control Bar (2 clean rows on mobile/tablet, unified on desktop) */}
            <div className="shrink-0 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/92 px-3 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5 backdrop-blur-xl sm:px-5">
                <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                    {/* Row 1: Close + Camera Name/Status + Live/Timeline Pill */}
                    <div className="flex min-w-0 items-center justify-between gap-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label="Close camera player"
                                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <X className="h-4.5 w-4.5" />
                            </button>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                    <span className="truncate text-[15px] font-semibold leading-tight text-[var(--text-primary)]">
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
                                <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] text-[var(--text-muted)]">
                                    {mode === "live" ? (
                                        <>
                                            <span
                                                className={`h-2 w-2 shrink-0 rounded-full ${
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
                                                <span className="hidden shrink-0 font-mono text-[11px] text-[var(--text-muted)] sm:inline">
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
                                        </>
                                    ) : (
                                        <>
                                            <Clock className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                            <span className="truncate font-mono text-[var(--text-secondary)]">
                                                {isScrubbing
                                                    ? formatClock(scrubTs)
                                                    : effectiveClip
                                                      ? effectiveClip.label
                                                      : formatClock(scrubTs)}
                                            </span>
                                        </>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Live / Timeline Segmented Pill (stays pinned on Row 1 on mobile/tablet) */}
                        <div className="flex shrink-0 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 lg:hidden">
                            <button
                                type="button"
                                onClick={() => {
                                    setStreamReady(false);
                                    setMode("live");
                                }}
                                className={`flex min-h-[30px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11.5px] font-semibold transition-colors sm:px-2.5 sm:text-[12px] ${
                                    mode === "live"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Radio className="h-3 w-3" />
                                <span>Live</span>
                            </button>
                            {supportsTimeline && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setAnchorNow(Date.now());
                                        setMode("timeline");
                                    }}
                                    className={`flex min-h-[30px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11.5px] font-semibold transition-colors sm:px-2.5 sm:text-[12px] ${
                                        mode === "timeline"
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <History className="h-3 w-3" />
                                    <span>Timeline</span>
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Row 2 on mobile/tablet, right-aligned cluster on desktop */}
                    <div className="no-scrollbar flex items-center justify-between gap-1.5 overflow-x-auto lg:justify-end">
                        <div className="flex items-center gap-1.5">
                            {((mode === "live" && transport === "h264") ||
                                (mode === "timeline" && Boolean(clipUrl))) && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        setMuted((m) => {
                                            const next = !m;
                                            setDefaultMuted(next);
                                            return next;
                                        })
                                    }
                                    aria-label={muted ? "Unmute camera audio" : "Mute camera audio"}
                                    title={muted ? "Unmute audio" : "Mute audio"}
                                    className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-semibold transition active:scale-95 sm:h-9 sm:px-3 sm:text-[12px] ${
                                        muted
                                            ? "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                            : "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                    }`}
                                >
                                    {muted ? (
                                        <VolumeX className="h-3.5 w-3.5" />
                                    ) : (
                                        <Volume2 className="h-3.5 w-3.5" />
                                    )}
                                    <span className="lg:hidden">{muted ? "Muted" : "Audio"}</span>
                                </button>
                            )}

                            {mode === "live" && transport === "mjpeg" && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setStreamReady(false);
                                        toggleQuality();
                                    }}
                                    title="Toggle stream quality"
                                    className="inline-flex h-8 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95 sm:h-9 sm:px-3 sm:text-[11.5px]"
                                >
                                    {quality === "hd" ? "HD" : "FAST"}
                                </button>
                            )}

                            {supportsMessages && onOpenMessages && (
                                <button
                                    type="button"
                                    onClick={() => onOpenMessages("screen")}
                                    aria-label={`Message or speak on ${cam.name}`}
                                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95 sm:h-9 sm:gap-1.5 sm:px-3 sm:text-[12px]"
                                >
                                    <MessageSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>Message</span>
                                </button>
                            )}

                            {mode === "timeline" && clipUrl && (
                                <button
                                    type="button"
                                    disabled={savingClip}
                                    onClick={() => void handleShareClip()}
                                    aria-label={`Save or share ${cam.name} video clip`}
                                    title="Save / Share MP4 Clip"
                                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95 disabled:opacity-50 sm:h-9 sm:gap-1.5 sm:px-3 sm:text-[12px]"
                                >
                                    <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>{savingClip ? "Saving…" : "Save"}</span>
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={() => void handleShareSnapshot()}
                                aria-label={`Share or save ${cam.name} snapshot`}
                                title="Share or save snapshot"
                                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95 sm:h-9 sm:gap-1.5 sm:px-3 sm:text-[12px] lg:w-9 lg:justify-center lg:px-0"
                            >
                                <Share2 className="h-3.5 w-3.5" />
                                <span className="lg:hidden">Photo</span>
                            </button>

                            {cameraResource && (
                                <button
                                    type="button"
                                    onClick={() => setControlsOpen((o) => !o)}
                                    aria-label={`Hardware settings for ${cam.name}`}
                                    title="Camera controls (IR, HDR, Privacy, Snooze)"
                                    className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-semibold transition active:scale-95 sm:h-9 sm:gap-1.5 sm:px-3 sm:text-[12px] lg:w-9 lg:justify-center lg:px-0 ${
                                        controlsOpen
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <SlidersHorizontal className="h-3.5 w-3.5" />
                                    <span className="lg:hidden">Controls</span>
                                </button>
                            )}

                            {mode === "live" && transport === "h264" && liveVideoEl && (
                                <button
                                    type="button"
                                    onClick={handlePiP}
                                    aria-label="Picture in Picture"
                                    title="Picture in Picture"
                                    className="hidden h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95 sm:flex"
                                >
                                    <PictureInPicture2 className="h-4 w-4" />
                                </button>
                            )}
                        </div>

                        {/* Desktop Live / Timeline + Zoom Controls */}
                        <div className="hidden shrink-0 items-center gap-1.5 lg:flex">
                            <div className="flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setStreamReady(false);
                                        setMode("live");
                                    }}
                                    className={`flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${
                                        mode === "live"
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Radio className="h-3.5 w-3.5" />
                                    <span>Live</span>
                                </button>
                                {supportsTimeline && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setAnchorNow(Date.now());
                                            setMode("timeline");
                                        }}
                                        className={`flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${
                                            mode === "timeline"
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <History className="h-3.5 w-3.5" />
                                        <span>Timeline</span>
                                    </button>
                                )}
                            </div>

                            {mode === "live" && (
                                <div className="flex items-center gap-1">
                                    <button
                                        type="button"
                                        onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(1)))}
                                        aria-label="Zoom out"
                                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <ZoomOut className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setZoom((z) => Math.min(5, +(z + 0.5).toFixed(1)))}
                                        aria-label="Zoom in"
                                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <ZoomIn className="h-4 w-4" />
                                    </button>
                                    {zoom > 1 && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setZoom(1);
                                                setPan({ x: 0, y: 0 });
                                            }}
                                            aria-label="Reset zoom"
                                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] active:scale-95"
                                        >
                                            <RotateCcw className="h-4 w-4" />
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Video / Live Viewport with Instant Poster Underlay + True Pinch-to-Zoom */}
            <div
                className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--bg-terminal)] select-none"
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
                    <CameraHardwareDrawer camera={cameraResource} onClose={() => setControlsOpen(false)} />
                )}
                {mode === "live" ? (
                    <div
                        style={{
                            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                            cursor: zoom > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in",
                        }}
                        onClick={() => {
                            const now = Date.now();
                            const isDoubleTap = now - lastTapRef.current < 300;
                            lastTapRef.current = now;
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
                            src={`/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot-at?ts=${previewTs}`}
                            alt={`${cam.name} frame at ${formatClock(previewTs)}`}
                            className="h-full w-full object-contain"
                        />
                        <div className="sentinel-glass-bar pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-3.5 py-1 font-mono text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">
                            {formatClock(scrubTs)}
                        </div>
                        {!isScrubbing && (
                            <div className="absolute inset-x-3 bottom-3 flex flex-col items-center gap-2">
                                {clipError && (
                                    <div className="sentinel-glass-bar max-w-md rounded-2xl px-3.5 py-1.5 text-center text-[12px] font-medium text-[var(--status-warn)]">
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
                                            className="sentinel-glass-bar inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold text-[var(--text-primary)] shadow-lg transition hover:brightness-110 active:scale-95"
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
                            src={`/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot-at?ts=${effectiveClip?.start ?? previewTs}`}
                            alt=""
                            aria-hidden="true"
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
                            onClick={toggleClipPlayback}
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
                            <div className="sentinel-glass-bar relative flex items-center gap-2.5 rounded-full px-4 py-2 text-[13px] font-medium text-[var(--text-primary)]">
                                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
                                <span>Buffering clip…</span>
                            </div>
                        </div>
                    </div>
                )}

                {/* Floating Glassmorphic Dual-Lens PiP Window (Package Cam ↔ Main Lens Swap) */}
                {mode === "live" && hasPackageCamera && (
                    <div
                        className="absolute right-4 bottom-4 z-30 sm:right-6 sm:bottom-6"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {pipCollapsed ? (
                            <button
                                type="button"
                                onClick={() => setPipCollapsed(false)}
                                className="sentinel-glass-bar inline-flex cursor-pointer items-center gap-2 rounded-full px-3.5 py-2 text-[12px] font-semibold text-[var(--text-primary)] transition-all hover:border-[var(--accent)] active:scale-95"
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
                                    className="sentinel-glass-bar absolute top-1.5 left-1.5 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] opacity-0 transition-opacity group-hover/pip:opacity-100 hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Live 1-Tap Quick Voice Replies + In-Player Doorbell Intercom Bar */}
            {mode === "live" && supportsMessages && (
                <InPlayerIntercomBar cameraId={cam.id} cameraName={cam.name} />
            )}

            {/* Clean Below-Video Clip Playback Bar (never overlaps the video frame!) */}
            {mode === "timeline" && clipUrl && !isScrubbing && !clipError && (
                <div
                    className={`shrink-0 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/95 px-3.5 py-2 backdrop-blur-xl sm:px-5 ${
                        timelineDrawerOpen ? "" : "pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]"
                    }`}
                >
                    <div className="flex items-center gap-2.5">
                        <button
                            type="button"
                            onClick={toggleClipPlayback}
                            aria-label={clipEnded ? "Replay clip" : clipPaused ? "Play clip" : "Pause clip"}
                            title={clipEnded ? "Replay clip" : clipPaused ? "Play" : "Pause"}
                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm transition hover:brightness-110 active:scale-95"
                        >
                            {clipEnded ? (
                                <RotateCcw className="h-3.5 w-3.5" />
                            ) : clipPaused ? (
                                <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
                            ) : (
                                <Pause className="h-3.5 w-3.5 fill-current" />
                            )}
                        </button>

                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                            {formatClipSec(clipTime)}
                        </span>

                        <input
                            type="range"
                            min={0}
                            max={clipDuration > 0 ? clipDuration : 1}
                            step={0.1}
                            value={Math.min(clipTime, clipDuration > 0 ? clipDuration : 1)}
                            onChange={(e) => {
                                const next = Number(e.target.value);
                                setClipTime(next);
                                if (clipVideoRef.current && Number.isFinite(next)) {
                                    clipVideoRef.current.currentTime = next;
                                }
                            }}
                            aria-label="Seek within clip"
                            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
                        />

                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                            {formatClipSec(clipDuration)}
                        </span>

                        {!timelineDrawerOpen && (
                            <div className="hidden items-center gap-1 sm:flex">
                                <button
                                    type="button"
                                    onClick={() => seekClipBy(-10)}
                                    className="h-7 cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2 font-mono text-[11px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                >
                                    −10s
                                </button>
                                <button
                                    type="button"
                                    onClick={() => seekClipBy(10)}
                                    className="h-7 cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2 font-mono text-[11px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                >
                                    +10s
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setClipSpeed((s) => (s === 1 ? 2 : s === 2 ? 4 : s === 4 ? 8 : 1))
                                    }
                                    title="Playback speed"
                                    className="h-7 cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2 font-mono text-[11px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                >
                                    {clipSpeed}×
                                </button>
                            </div>
                        )}

                        <button
                            type="button"
                            onClick={() => setTimelineDrawerOpen((o) => !o)}
                            aria-expanded={timelineDrawerOpen}
                            className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-semibold transition active:scale-95 ${
                                timelineDrawerOpen
                                    ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <span>
                                {timelineDrawerOpen
                                    ? "Hide"
                                    : filteredTimelineEvents.length > 0
                                      ? `Timeline (${filteredTimelineEvents.length})`
                                      : "Timeline"}
                            </span>
                            {timelineDrawerOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                                <ChevronUp className="h-3.5 w-3.5" />
                            )}
                        </button>
                    </div>
                </div>
            )}

            {/* Bottom Interactive Timeline Scrubber & Detection Events Strip (collapsible on notification clips) */}
            {mode === "timeline" && (timelineDrawerOpen || !clipUrl || Boolean(clipError) || isScrubbing) && (
                <CameraTimelineScrubber
                    cameraId={cam.id}
                    windowHours={windowHours}
                    windowStart={windowStart}
                    windowEnd={windowEnd}
                    scrubTs={scrubTs}
                    isScrubbing={isScrubbing}
                    timelineFilter={timelineFilter}
                    clipSpeed={clipSpeed}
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
                    onChangeClipSpeed={setClipSpeed}
                    onJumpDetection={jumpDetection}
                    onSeekClipBy={seekClipBy}
                    onOpenBookmark={() => setBookmarkOpen(true)}
                    onRefreshTimeline={() => {
                        setAnchorNow(Date.now());
                        void refetchTimeline();
                    }}
                    onScrubStart={handleScrubStart}
                    onScrubMove={handleScrubMove}
                    onScrubEnd={handleScrubEnd}
                    onPlayEvent={(ts, label, eventId, explicitEnd) =>
                        playAroundTimestamp(ts, label, eventId, explicitEnd)
                    }
                />
            )}

            <CameraBookmarkModal
                open={bookmarkOpen}
                onOpenChange={setBookmarkOpen}
                cameras={[{ id: cam.id, name: cam.name }]}
                defaultCameraId={cam.id}
                timestampMs={scrubTs}
            />
        </div>
    );
}
