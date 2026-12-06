import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type FormEvent,
    type TouchEvent as ReactTouchEvent,
} from "react";
import { DragDropProvider, DragOverlay, KeyboardSensor, PointerSensor } from "@dnd-kit/react";
import { isSortableOperation, useSortable } from "@dnd-kit/react/sortable";
import { move } from "@dnd-kit/helpers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
    ArrowLeftRight,
    ArrowUpDown,
    Bell,
    BellOff,
    Bookmark,
    Camera,
    Car,
    Check,
    ChevronLeft,
    ChevronRight,
    Clock,
    Download,
    Film,
    GripVertical,
    History,
    LayoutGrid,
    Lightbulb,
    MessageSquare,
    Mic,
    Package,
    PawPrint,
    PictureInPicture2,
    Play,
    Radio,
    RefreshCw,
    RotateCcw,
    Search,
    Send,
    Share2,
    SlidersHorizontal,
    Sparkles,
    Square,
    Trash2,
    User,
    Volume2,
    VolumeX,
    X,
    ZoomIn,
    ZoomOut,
} from "lucide-react";
import { api, type CameraTimelineEvent, type DomainEvent, type Resource } from "../api/client";
import { useSession } from "../auth/useSession";
import { CameraBookmarkModal } from "../components/CameraBookmarkModal";
import { CameraAiSearchBar } from "../components/CameraAiSearchBar";
import { CameraDetectionsGallery } from "../components/CameraDetectionsGallery";
import { CameraHardwareDrawer, useCameraSnoozeMap } from "../components/CameraQuickControls";
import {
    DoorbellMessageSheet,
    formatLcdSummary,
    readDoorbellLcd,
    resourceSupportsMessages,
} from "../components/DoorbellMessageSheet";
import {
    LiveCameraPlayer,
    type LiveStreamTelemetry,
    type LiveTransportMode,
} from "../components/LiveCameraPlayer";
import { MultiCamSyncModal } from "../components/MultiCamSyncModal";
import { SmoothCameraSnapshot, cameraSnapshotUrl, type CameraLens } from "../components/SmoothCameraSnapshot";
import { CameraWallSkeleton } from "../components/StateScreens";
import { Badge, EmptyState, SegmentedControl } from "../components/ui";
import { useCameraOrder } from "../hooks/useCameraOrder";
import { hapticTap, shareNativeOrCopy } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { useUiStore } from "../store/uiStore";

const LIVE_GRID_PREF_KEY = "sentinel.cameras.live_grid.v1";

function formatAgeShort(iso: string): string {
    const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (diffSec < 60) return "just now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

const WINDOW_OPTIONS = [
    { label: "1h", hours: 1 },
    { label: "6h", hours: 6 },
    { label: "24h", hours: 24 },
    { label: "3d", hours: 72 },
] as const;

function formatClock(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
    });
}

function formatShortTime(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

function formatDuration(startMs: number, endMs?: number | null): string {
    if (!endMs || endMs <= startMs) return "Clip";
    const secs = Math.max(1, Math.round((endMs - startMs) / 1000));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function eventAppearance(ev: CameraTimelineEvent): {
    label: string;
    color: string;
    icon: "person" | "vehicle" | "animal" | "package" | "ring" | "motion";
} {
    if (ev.event_type === "ring") {
        return { label: "Doorbell", color: "var(--status-err)", icon: "ring" };
    }
    const smart = ev.smart_detect_types.map((s) => s.toLowerCase());
    if (smart.includes("person")) return { label: "Person", color: "var(--accent)", icon: "person" };
    if (smart.includes("vehicle")) return { label: "Vehicle", color: "var(--status-info)", icon: "vehicle" };
    if (smart.includes("package")) return { label: "Package", color: "var(--status-ok)", icon: "package" };
    if (smart.includes("animal")) return { label: "Animal", color: "var(--chart-6)", icon: "animal" };
    return { label: "Motion", color: "var(--status-warn)", icon: "motion" };
}

function EventIcon({ kind }: { kind: ReturnType<typeof eventAppearance>["icon"] }) {
    switch (kind) {
        case "person":
            return <User className="h-3.5 w-3.5" />;
        case "vehicle":
            return <Car className="h-3.5 w-3.5" />;
        case "animal":
            return <PawPrint className="h-3.5 w-3.5" />;
        case "package":
            return <Package className="h-3.5 w-3.5" />;
        case "ring":
            return <Bell className="h-3.5 w-3.5" />;
        default:
            return <Film className="h-3.5 w-3.5" />;
    }
}

function resourceHasPackageCamera(cam: Resource): boolean {
    const state = (cam.state ?? {}) as Record<string, unknown>;
    const meta = (cam.metadata ?? {}) as Record<string, unknown>;
    if (state.has_package_camera === true || meta.has_package_camera === true) {
        return true;
    }
    const model = (cam.model ?? "").toLowerCase();
    return model.includes("doorbell pro");
}

function resourceSupportsTimeline(cam?: Resource | null): boolean {
    if (!cam) return true;
    const meta = (cam.metadata ?? {}) as Record<string, unknown>;
    return meta.supports_timeline !== false;
}

const QUICK_INTERCOM_PHRASES = [
    { label: "Be right there", text: "Hi! We will be right there." },
    { label: "Leave package", text: "Please leave the package at the door. Thank you!" },
    { label: "No soliciting", text: "No soliciting please. Have a great day." },
] as const;

function InPlayerIntercomBar({ cameraId, cameraName }: { cameraId: string; cameraName: string }) {
    const qc = useQueryClient();
    const [text, setText] = useState("");
    const [recording, setRecording] = useState(false);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const chunksRef = useRef<Blob[]>([]);

    const canRecordMic =
        typeof window !== "undefined" &&
        window.isSecureContext &&
        typeof navigator !== "undefined" &&
        Boolean(navigator.mediaDevices?.getUserMedia) &&
        typeof MediaRecorder !== "undefined";

    const speakMut = useMutation({
        mutationFn: (input: Record<string, unknown>) =>
            api.executeCommand({
                command_name: "camera.speak",
                resource_id: cameraId,
                input,
            }),
        onSuccess: () => {
            setText("");
            toast.ok(`Spoke on ${cameraName}`);
            void qc.invalidateQueries({ queryKey: ["events"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not play voice");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = text.trim();
        if (!trimmed) return;
        speakMut.mutate({ text: trimmed });
    };

    const toggleMic = async () => {
        if (recording) {
            recorderRef.current?.stop();
            setRecording(false);
            return;
        }
        if (!canRecordMic) {
            toast.info("Live mic needs HTTPS — tap any quick reply or type to speak out loud.");
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
                ? "audio/webm;codecs=opus"
                : MediaRecorder.isTypeSupported("audio/mp4")
                  ? "audio/mp4"
                  : "";
            const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
            chunksRef.current = [];
            recorder.ondataavailable = (ev) => {
                if (ev.data.size > 0) chunksRef.current.push(ev.data);
            };
            recorder.onstop = () => {
                for (const track of stream.getTracks()) track.stop();
                const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
                const reader = new FileReader();
                reader.onloadend = () => {
                    const result = typeof reader.result === "string" ? reader.result : "";
                    const comma = result.indexOf(",");
                    const b64 = comma >= 0 ? result.slice(comma + 1) : result;
                    if (b64.length > 0) {
                        speakMut.mutate({
                            audio_base64: b64,
                            audio_mime: blob.type || "audio/webm",
                        });
                    }
                };
                reader.readAsDataURL(blob);
            };
            recorderRef.current = recorder;
            recorder.start();
            setRecording(true);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Microphone permission denied");
        }
    };

    return (
        <div className="shrink-0 space-y-2 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/95 px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xl sm:px-5 sm:py-3">
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                {QUICK_INTERCOM_PHRASES.map((p) => (
                    <button
                        key={p.label}
                        type="button"
                        disabled={speakMut.isPending}
                        onClick={() => speakMut.mutate({ text: p.text })}
                        className="inline-flex min-h-[32px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-3 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95 disabled:opacity-45"
                    >
                        <Volume2 className="h-3 w-3 text-[var(--accent)]" />
                        {p.label}
                    </button>
                ))}
            </div>
            <form onSubmit={handleSubmit} className="flex items-center gap-2">
                {canRecordMic && (
                    <button
                        type="button"
                        disabled={speakMut.isPending}
                        onClick={() => void toggleMic()}
                        aria-label={recording ? "Stop recording voice" : "Record voice clip"}
                        className={`flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border transition active:scale-95 ${
                            recording
                                ? "border-[var(--status-err)] bg-[var(--status-err)] text-[var(--accent-fg)]"
                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                        }`}
                    >
                        {recording ? (
                            <Square className="h-4 w-4 fill-current" />
                        ) : (
                            <Mic className="h-4 w-4 text-[var(--accent)]" />
                        )}
                    </button>
                )}
                <input
                    type="text"
                    maxLength={300}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={`Speak to ${cameraName}…`}
                    className="h-10 min-w-0 flex-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                    type="submit"
                    disabled={speakMut.isPending || !text.trim()}
                    aria-label="Speak message"
                    className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-95 disabled:opacity-40"
                >
                    <Send className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{speakMut.isPending ? "Speaking…" : "Speak"}</span>
                </button>
            </form>
        </div>
    );
}

function CameraFullscreenPlayer({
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
    const [savingClip, setSavingClip] = useState(false);
    const [clipAutoRetried, setClipAutoRetried] = useState(false);
    const [preferMatchedEvent, setPreferMatchedEvent] = useState(false);
    const clipRetryTimerRef = useRef<number | null>(null);
    const clipSeekAppliedRef = useRef<string | null>(null);
    const [timelineFilter, setTimelineFilter] = useState<
        "all" | "person" | "package" | "vehicle" | "animal" | "ring"
    >("all");
    const [hoveredTimelineEvent, setHoveredTimelineEvent] = useState<{
        event: CameraTimelineEvent;
        leftPct: number;
    } | null>(null);
    const clipVideoRef = useRef<HTMLVideoElement | null>(null);

    const trackRef = useRef<HTMLDivElement>(null);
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
        const ts = pointerToTimestamp(clientX);
        setIsScrubbing(true);
        setScrubTs(ts);
        schedulePreviewTs(ts);
    };

    const handleScrubMove = (clientX: number) => {
        if (!isScrubbing) return;
        const ts = pointerToTimestamp(clientX);
        setScrubTs(ts);
        schedulePreviewTs(ts);
    };

    const handleScrubEnd = (clientX: number) => {
        if (!isScrubbing) return;
        setIsScrubbing(false);
        const ts = pointerToTimestamp(clientX);
        playAroundTimestamp(ts);
    };

    const scrubRatio = Math.min(
        1,
        Math.max(0, (scrubTs - windowStart) / Math.max(1, windowEnd - windowStart)),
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
                            {mode === "live" && transport === "h264" && (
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
                                    title={muted ? "Unmute live audio" : "Mute live audio"}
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
                            controls
                            autoPlay
                            muted={muted}
                            playsInline
                            preload="auto"
                            onLoadedMetadata={() => {
                                const v = clipVideoRef.current;
                                if (!v || !clipUrl || !effectiveClip) return;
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
                            className={`absolute inset-0 z-10 h-full w-full bg-[var(--bg-terminal)] object-contain transition-opacity duration-300 ease-out ${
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

            {/* Bottom Interactive Timeline Scrubber & Detection Events Strip */}
            {mode === "timeline" && (
                <div className="max-h-[46dvh] shrink-0 space-y-2.5 overflow-y-auto border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/95 px-3.5 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xl sm:px-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <div className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5">
                                {WINDOW_OPTIONS.map((w) => (
                                    <button
                                        key={w.hours}
                                        type="button"
                                        onClick={() => {
                                            const now = Date.now();
                                            setAnchorNow(now);
                                            setWindowHours(w.hours);
                                            setActiveClip(null);
                                            setClipError(null);
                                            setScrubTs(now - Math.min(60_000, w.hours * 300_000));
                                        }}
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
                                        onClick={() => setTimelineFilter(opt.id)}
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
                                        onClick={() => setClipSpeed(spd)}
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
                                onClick={() => jumpDetection(-1)}
                                disabled={filteredTimelineEvents.length === 0}
                                title="Previous detection"
                                aria-label="Previous detection"
                                className="flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-35"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </button>
                            <button
                                type="button"
                                onClick={() => seekClipBy(-10)}
                                className="min-h-[34px] cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                −10s
                            </button>
                            <button
                                type="button"
                                onClick={() => seekClipBy(10)}
                                className="min-h-[34px] cursor-pointer rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 font-mono text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                +10s
                            </button>
                            <button
                                type="button"
                                onClick={() => jumpDetection(1)}
                                disabled={filteredTimelineEvents.length === 0}
                                title="Next detection"
                                aria-label="Next detection"
                                className="flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-35"
                            >
                                <ChevronRight className="h-4 w-4" />
                            </button>
                            <button
                                type="button"
                                onClick={() => setBookmarkOpen(true)}
                                title="Bookmark this moment with a tag & note"
                                aria-label="Bookmark moment"
                                className="inline-flex h-[34px] cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-amber-400/60 hover:text-amber-400 active:scale-95"
                            >
                                <Bookmark className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Bookmark</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setAnchorNow(Date.now());
                                    void refetchTimeline();
                                }}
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
                                                            src={`/api/v1/resources/${encodeURIComponent(cam.id)}/events/${encodeURIComponent(hev.id)}/thumbnail`}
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
                                            onMouseEnter={() =>
                                                setHoveredTimelineEvent({ event: ev, leftPct })
                                            }
                                            onFocus={() => setHoveredTimelineEvent({ event: ev, leftPct })}
                                            onBlur={() => setHoveredTimelineEvent(null)}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setHoveredTimelineEvent(null);
                                                playAroundTimestamp(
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
                                const isActive = effectiveClip?.eventId === ev.id;
                                return (
                                    <button
                                        key={ev.id}
                                        type="button"
                                        onClick={() =>
                                            playAroundTimestamp(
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
                                                    src={`/api/v1/resources/${encodeURIComponent(cam.id)}/events/${encodeURIComponent(ev.id)}/thumbnail`}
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

const CAMERA_DND_SENSORS = [
    PointerSensor.configure({
        // Activate immediately when grabbing the dedicated drag handle (or any tile in Reorder mode)
        // so touch drags on iPhone/iPad never suffer the default 250ms hold/5px-cancel lag.
        activationConstraints: () => undefined,
        preventActivation: (event, source) => {
            const target = event.target;
            if (!(target instanceof Element)) return true;
            if (source.handle && (source.handle === target || source.handle.contains(target))) {
                return false;
            }
            return true;
        },
    }),
    KeyboardSensor,
];

const CAMERA_SORTABLE_TRANSITION = {
    duration: 240,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    idle: false,
} as const;

const CAMERA_DROP_ANIMATION = {
    duration: 220,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

function SortableCameraTile({
    cam,
    index,
    reorderMode,
    liveGrid,
    activeLens,
    paused,
    manualTick,
    packageDetectedAt,
    snoozeRemainingMin,
    onOpen,
    onOpenAtTimestamp,
    onOpenMessages,
    onToggleLens,
}: {
    cam: Resource;
    index: number;
    reorderMode: boolean;
    liveGrid: boolean;
    activeLens: CameraLens;
    paused: boolean;
    manualTick: number;
    packageDetectedAt?: string | null;
    snoozeRemainingMin?: number;
    onOpen: (mode: "live" | "timeline") => void;
    onOpenAtTimestamp: (tsMs: number) => void;
    onOpenMessages: () => void;
    onToggleLens: () => void;
}) {
    const { ref, handleRef, isDragging } = useSortable({
        id: cam.id,
        index,
        group: "cameras",
        type: "camera",
        transition: CAMERA_SORTABLE_TRANSITION,
    });

    const { canAccessSection, hasScope } = useSession();
    const state = cam.state as Record<string, unknown>;
    const motion = Boolean(state.motion_detected);
    const healthy = cam.health === "healthy";
    const hasPkg = resourceHasPackageCamera(cam);
    const canMessage =
        canAccessSection("doorbell_messages") && hasScope("security") && resourceSupportsMessages(cam);
    const lcdText = resourceSupportsMessages(cam) ? formatLcdSummary(readDoorbellLcd(cam)) : null;
    const pipLens: CameraLens = activeLens === "main" ? "package" : "main";

    const setCardRefs = useCallback(
        (node: HTMLDivElement | null) => {
            ref(node);
            if (reorderMode) {
                handleRef(node);
            }
        },
        [handleRef, ref, reorderMode],
    );

    return (
        <div
            ref={setCardRefs}
            style={reorderMode ? { WebkitTouchCallout: "none" } : undefined}
            className={`sentinel-surface-card group relative flex flex-col overflow-hidden rounded-2xl transition-[opacity,border-color,box-shadow] duration-150 ${
                reorderMode ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""
            } ${
                isDragging
                    ? "opacity-35 ring-2 ring-dashed ring-[var(--accent)]"
                    : reorderMode
                      ? "ring-2 ring-[var(--accent)]/65"
                      : "hover:border-[var(--accent)]/55"
            }`}
        >
            {/* Unobstructed 16:9 Live Camera Viewport */}
            <div className="relative overflow-hidden bg-[var(--bg-terminal)]">
                <button
                    type="button"
                    onClick={() => {
                        if (!reorderMode) onOpen("live");
                    }}
                    className={`block w-full text-left focus:outline-none ${
                        reorderMode ? "pointer-events-none" : "cursor-pointer"
                    }`}
                >
                    <div className="relative">
                        <SmoothCameraSnapshot
                            cameraId={cam.id}
                            lens={activeLens}
                            alt={`${cam.name} ${activeLens === "package" ? "package" : "live"} view`}
                            paused={paused || liveGrid}
                            manualTick={manualTick}
                            className={
                                reorderMode
                                    ? ""
                                    : "transition-transform duration-300 group-hover:scale-[1.015]"
                            }
                        />
                        {liveGrid && !reorderMode && (
                            <LiveCameraPlayer
                                key={`grid-${cam.id}-${activeLens}`}
                                cameraId={cam.id}
                                lens={activeLens}
                                alt={`${cam.name} live feed`}
                                muted
                                fallbackQuality="mobile"
                                fit="cover"
                                compact
                                paused={paused}
                                autoPauseOffscreen
                            />
                        )}
                    </div>
                </button>

                {/* Subtle drag grip icon (quiet visual cue, zero hand-holding text) */}
                {reorderMode ? (
                    <div className="sentinel-glass-bar pointer-events-none absolute top-2.5 left-2.5 z-20 inline-flex h-8 w-8 items-center justify-center rounded-full border-[var(--accent)]/60 text-[var(--accent)]">
                        <GripVertical className="h-4 w-4" />
                    </div>
                ) : (
                    !motion && (
                        <button
                            ref={handleRef}
                            type="button"
                            onClick={(e) => e.stopPropagation()}
                            aria-label={`Drag to reorder ${cam.name}`}
                            title="Drag to reorder"
                            className="sentinel-glass-bar absolute top-2.5 left-2.5 z-20 hidden h-8 w-8 cursor-grab touch-none items-center justify-center rounded-full text-[var(--text-secondary)] opacity-0 transition-opacity group-hover:opacity-100 hover:border-[var(--accent)] hover:text-[var(--accent)] active:cursor-grabbing md:inline-flex"
                        >
                            <GripVertical className="h-4 w-4" />
                        </button>
                    )
                )}

                {!reorderMode && motion && (
                    <span className="pointer-events-none absolute top-2.5 left-2.5 z-20 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent-fg)] shadow">
                        Motion
                    </span>
                )}

                {/* Package Detected Pill (1-tap jump to delivery clip) + Snoozed Badge */}
                {!reorderMode && (Boolean(packageDetectedAt) || (snoozeRemainingMin ?? 0) > 0) && (
                    <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1.5">
                        {packageDetectedAt && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const ts = Date.parse(packageDetectedAt);
                                    if (Number.isFinite(ts)) onOpenAtTimestamp(ts);
                                }}
                                title="Jump to package delivery clip"
                                className="sentinel-glass-bar inline-flex cursor-pointer items-center gap-1 rounded-full border-[var(--accent)]/60 px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] active:scale-95"
                            >
                                <Package className="h-3 w-3" />
                                <span>Package · {formatAgeShort(packageDetectedAt)}</span>
                            </button>
                        )}
                        {snoozeRemainingMin !== undefined && snoozeRemainingMin > 0 && (
                            <span className="sentinel-glass-bar inline-flex items-center gap-1 rounded-full px-2 py-1 font-mono text-[10.5px] font-semibold text-[var(--status-warn)]">
                                <BellOff className="h-3 w-3" />
                                {snoozeRemainingMin}m
                            </span>
                        )}
                    </div>
                )}

                {reorderMode && (
                    <span className="sentinel-glass-bar pointer-events-none absolute top-2.5 right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-full font-mono text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {index + 1}
                    </span>
                )}

                {/* Dual-Lens Package Camera PiP Thumbnail (1-click Main ↔ Package Swap) */}
                {!reorderMode && hasPkg && (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggleLens();
                        }}
                        title={
                            pipLens === "package"
                                ? "Click to swap to Package Camera"
                                : "Click to swap back to Main Camera"
                        }
                        aria-label={
                            pipLens === "package"
                                ? `Swap ${cam.name} to Package Camera`
                                : `Swap ${cam.name} to Main Camera`
                        }
                        className="group/pip absolute right-2.5 bottom-2.5 z-20 w-[30%] min-w-[104px] max-w-[150px] cursor-pointer overflow-hidden rounded-xl border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] shadow-[var(--shadow-md)] transition-all duration-200 hover:scale-[1.04] hover:border-[var(--accent)] active:scale-[0.97]"
                    >
                        <SmoothCameraSnapshot
                            cameraId={cam.id}
                            lens={pipLens}
                            alt={`${cam.name} ${pipLens === "package" ? "package" : "main"} lens preview`}
                            paused={paused}
                            manualTick={manualTick}
                            aspectClassName="aspect-[4/3]"
                        />
                        <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)]/95 px-2 py-1">
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-tight text-[var(--text-primary)]">
                                {pipLens === "package" ? (
                                    <Package className="h-2.5 w-2.5 text-[var(--accent)]" />
                                ) : (
                                    <Camera className="h-2.5 w-2.5 text-[var(--accent)]" />
                                )}
                                {pipLens === "package" ? "Pkg" : "Main"}
                            </span>
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors group-hover/pip:bg-[var(--accent)] group-hover/pip:text-[var(--accent-fg)]">
                                <ArrowLeftRight className="h-2.5 w-2.5" />
                            </span>
                        </div>
                    </button>
                )}
            </div>

            {/* Themed Card Control Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-3.5 py-2.5">
                <button
                    type="button"
                    onClick={() => {
                        if (!reorderMode) onOpen("live");
                    }}
                    className={`flex min-w-0 flex-1 items-center gap-2.5 text-left focus:outline-none ${
                        reorderMode ? "pointer-events-none" : "cursor-pointer"
                    }`}
                >
                    <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                            healthy
                                ? "bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]"
                                : "bg-[var(--status-err)]"
                        }`}
                    />
                    <div className="min-w-0">
                        <div className="truncate text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-[14px]">
                            {cam.name}
                        </div>
                        {hasPkg && activeLens === "package" ? (
                            <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--accent)]">
                                <Package className="h-3 w-3" />
                                Package Camera
                            </div>
                        ) : (
                            lcdText && (
                                <div className="flex items-center gap-1 truncate text-[11.5px] font-medium text-[var(--text-muted)]">
                                    <MessageSquare className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate">{lcdText}</span>
                                </div>
                            )
                        )}
                    </div>
                </button>

                {!reorderMode && (
                    <div className="flex shrink-0 items-center gap-1.5">
                        {canMessage && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenMessages();
                                }}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                            >
                                <MessageSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span className="hidden sm:inline">Message</span>
                            </button>
                        )}
                        {resourceSupportsTimeline(cam) && (
                            <button
                                type="button"
                                onClick={() => onOpen("timeline")}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                            >
                                <History className="h-3.5 w-3.5" />
                                <span>Timeline</span>
                            </button>
                        )}
                        <Link
                            to="/resources/$resourceId"
                            params={{ resourceId: cam.id }}
                            aria-label={`${cam.name} settings`}
                            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                        </Link>
                    </div>
                )}
            </div>
        </div>
    );
}

function describeCameraLogEvent(
    ev: DomainEvent,
    camById: Map<string, Resource>,
): {
    category: "messages" | "detections";
    title: string;
    detail: string;
    cameraName: string;
    actor: string | null;
} | null {
    const payload = (ev.payload ?? {}) as Record<string, unknown>;
    const cam = ev.resource_id ? camById.get(ev.resource_id) : undefined;
    const cameraName =
        cam?.name ??
        (typeof payload.resource_name === "string"
            ? payload.resource_name
            : typeof payload.camera === "string"
              ? payload.camera
              : "Camera");

    if (ev.event_type === "command.completed") {
        const cmd = typeof payload.command_name === "string" ? payload.command_name : "";
        const input = (payload.input ?? {}) as Record<string, unknown>;
        const actor = typeof payload.actor_label === "string" ? payload.actor_label : null;
        if (cmd === "camera.set_lcd_message") {
            const mt = String(input.message_type ?? "CUSTOM_MESSAGE").toUpperCase();
            const text = typeof input.text === "string" ? input.text : null;
            const mins = typeof input.duration_minutes === "number" ? input.duration_minutes : 0;
            const summary =
                mt === "RESET"
                    ? "Reset screen to Welcome"
                    : mt === "DO_NOT_DISTURB"
                      ? "Set screen: Do Not Disturb"
                      : mt === "LEAVE_PACKAGE_AT_DOOR"
                        ? "Set screen: Leave Package"
                        : `Set screen: "${text ?? "Welcome"}"`;
            return {
                category: "messages",
                title: summary,
                detail: mins > 0 ? `${cameraName} · ${mins}m timer` : cameraName,
                cameraName,
                actor,
            };
        }
        if (cmd === "camera.speak") {
            const text = typeof input.text === "string" ? input.text : null;
            return {
                category: "messages",
                title: text ? `Spoke: "${text}"` : "Played recorded voice clip",
                detail: cameraName,
                cameraName,
                actor,
            };
        }
        if (cmd === "camera.set_speaker_volume") {
            return {
                category: "messages",
                title: `Speaker volume → ${String(input.volume ?? 80)}%`,
                detail: cameraName,
                cameraName,
                actor,
            };
        }
        return null;
    }

    if (ev.event_type === "doorbell.lcd_message_changed") {
        const lcd = (payload.lcd_message ?? null) as Record<string, unknown> | null;
        const summary = lcd
            ? formatLcdSummary({
                  type: typeof lcd.type === "string" ? lcd.type : null,
                  text: typeof lcd.text === "string" ? lcd.text : null,
              })
            : null;
        return {
            category: "messages",
            title: summary ? `Screen changed: "${summary}"` : "Screen reset to Welcome",
            detail: cameraName,
            cameraName,
            actor: null,
        };
    }

    if (ev.event_type === "doorbell.ring") {
        return {
            category: "detections",
            title: "Doorbell rang",
            detail: cameraName,
            cameraName,
            actor: null,
        };
    }

    if (ev.event_type === "motion.detected" || ev.event_type === "smart.detected") {
        const raw =
            payload.raw && typeof payload.raw === "object" ? (payload.raw as Record<string, unknown>) : null;
        if (payload.motion === false || raw?.motion === false) return null;
        const smartTypes = Array.isArray(payload.smart_detect_types)
            ? payload.smart_detect_types
            : Array.isArray(raw?.smart_detect_types)
              ? raw.smart_detect_types
              : [];
        const rawSmart =
            typeof payload.smart_type === "string"
                ? payload.smart_type
                : typeof raw?.smart_type === "string"
                  ? raw.smart_type
                  : typeof smartTypes[0] === "string"
                    ? smartTypes[0]
                    : null;
        return {
            category: "detections",
            title: rawSmart
                ? `${rawSmart.charAt(0).toUpperCase()}${rawSmart.slice(1)} detected`
                : "Motion detected",
            detail: cameraName,
            cameraName,
            actor: null,
        };
    }

    return null;
}

export function SecurityPage() {
    const { canAccessSection, hasScope } = useSession();
    const canUseDoorbellMessages = canAccessSection("doorbell_messages") && hasScope("security");
    const [manualTick, setManualTick] = useState(0);
    const [lensByCam, setLensByCam] = useState<Record<string, CameraLens>>({});
    const [reorderMode, setReorderMode] = useState(false);
    const [isDraggingCam, setIsDraggingCam] = useState(false);
    const [activeView, setActiveView] = useState<"live" | "clips" | "bookmarks" | "log">("live");
    const [aiSearchOpen, setAiSearchOpen] = useState(false);
    const { data: savedBookmarks = [] } = useQuery({
        queryKey: ["camera-bookmarks"],
        queryFn: () => api.listCameraBookmarks({ limit: 50 }),
        staleTime: 20_000,
    });
    const deleteBookmarkMut = useMutation({
        mutationFn: api.deleteCameraBookmark,
        onSuccess: () => {
            toast.ok("Bookmark removed");
            void qc.invalidateQueries({ queryKey: ["camera-bookmarks"] });
            void qc.invalidateQueries({ queryKey: ["daily-briefing"] });
        },
    });
    const [logCategory, setLogCategory] = useState<"all" | "messages" | "detections">("all");
    const [logCamId, setLogCamId] = useState<string>("all");
    const [messageSheet, setMessageSheet] = useState<{
        open: boolean;
        targetId?: string;
        tab: "screen" | "voice" | "timers";
    }>({ open: false, tab: "screen" });
    const navigate = useNavigate();
    const routeSearch = useSearch({ strict: false }) as {
        camera?: string;
        mode?: "live" | "timeline";
        ts?: number;
        event?: string;
        push_action?: string;
    };
    const lastDeepLinkRef = useRef<string | null>(null);
    const [expandedCam, setExpandedCam] = useState<{
        id: string;
        name: string;
        mode: "live" | "timeline";
        lens: CameraLens;
        initialTimestampMs?: number | null;
        initialEventId?: string | null;
        hasPackageCamera: boolean;
        supportsMessages: boolean;
    } | null>(null);
    const [syncOpen, setSyncOpen] = useState(false);
    const [liveGrid, setLiveGrid] = useState<boolean>(() => {
        try {
            return localStorage.getItem(LIVE_GRID_PREF_KEY) === "1";
        } catch {
            return false;
        }
    });
    const toggleLiveGrid = () => {
        setLiveGrid((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(LIVE_GRID_PREF_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            toast.info(next ? "30fps Live Grid enabled" : "Switched to low-power Snapshots");
            return next;
        });
    };

    const qc = useQueryClient();
    const { getSnoozeRemainingMin } = useCameraSnoozeMap();
    const { data: resources = [], isLoading: resourcesLoading } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
    });
    const { data: events = [] } = useQuery({
        queryKey: ["events"],
        queryFn: () => api.listEvents({ limit: 80 }),
    });

    const rawCameras = useMemo(
        () => resources.filter((r) => r.kind === "camera" || r.kind === "doorbell"),
        [resources],
    );
    const floodlights = useMemo(
        () => resources.filter((r) => (r.kind as string) === "floodlight"),
        [resources],
    );
    const floodlightMut = useMutation({
        mutationFn: (fl: { id: string; on: boolean; name: string }) =>
            api
                .executeCommand({
                    command_name: "switch.set_state",
                    resource_id: fl.id,
                    input: { on: fl.on },
                })
                .then(() => fl),
        onSuccess: (fl) => {
            toast.ok(`${fl.name} turned ${fl.on ? "on" : "off"}`);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not toggle floodlight");
        },
    });
    const [pageOpenedAt] = useState(() => Date.now());
    const latestPackageByCam = useMemo(() => {
        const map = new Map<string, string>();
        const cutoffMs = pageOpenedAt - 24 * 3_600 * 1000;
        for (const ev of events) {
            if (ev.event_type !== "smart.detected" || !ev.resource_id) continue;
            if (map.has(ev.resource_id)) continue;
            const payload = (ev.payload ?? {}) as Record<string, unknown>;
            const raw =
                payload.raw && typeof payload.raw === "object"
                    ? (payload.raw as Record<string, unknown>)
                    : null;
            const st = String(payload.smart_type ?? raw?.smart_type ?? "").toLowerCase();
            const rawTypes = Array.isArray(payload.smart_detect_types)
                ? payload.smart_detect_types
                : Array.isArray(raw?.smart_detect_types)
                  ? raw.smart_detect_types
                  : [];
            const isPkg = st === "package" || rawTypes.some((t) => String(t).toLowerCase() === "package");
            if (!isPkg) continue;
            const ts = Date.parse(ev.timestamp);
            if (Number.isFinite(ts) && ts >= cutoffMs) {
                map.set(ev.resource_id, ev.timestamp);
            }
        }
        return map;
    }, [events, pageOpenedAt]);
    const { orderedCameras: cameras, saveOrder, isSaving } = useCameraOrder(rawCameras);
    const timelineCameras = useMemo(() => cameras.filter((c) => resourceSupportsTimeline(c)), [cameras]);
    const doorbells = useMemo(
        () => (canUseDoorbellMessages ? cameras.filter((c) => resourceSupportsMessages(c)) : []),
        [cameras, canUseDoorbellMessages],
    );
    const camById = useMemo(() => new Map(cameras.map((c) => [c.id, c])), [cameras]);

    // Deep-link from Web Push notifications (e.g. /security?camera=<id>&mode=timeline&ts=<ms>&event=<id>)
    // straight into the matching camera's clip or live doorbell player.
    useEffect(() => {
        const targetCamId = routeSearch.camera;
        if (!targetCamId) {
            lastDeepLinkRef.current = null;
            return;
        }
        const cam = camById.get(targetCamId);
        if (!cam) return;

        const targetMode: "live" | "timeline" =
            routeSearch.mode ?? (routeSearch.ts !== undefined ? "timeline" : "live");
        const pushAction = routeSearch.push_action ?? "";
        const key = `${targetCamId}|${targetMode}|${routeSearch.ts ?? ""}|${routeSearch.event ?? ""}|${pushAction}`;
        if (lastDeepLinkRef.current === key) return;
        lastDeepLinkRef.current = key;

        if (pushAction === "snooze_30m") {
            void api
                .snoozeCamera(cam.id, 30)
                .then(() => {
                    toast.ok(`Snoozed ${cam.name} alerts for 30 minutes`);
                })
                .catch(() => {
                    toast.err(`Could not snooze ${cam.name}`);
                });
        } else if (pushAction === "porch_lights") {
            const porchCandidates = resources.filter((r) => {
                if (r.kind !== "light") return false;
                const n = r.name.toLowerCase();
                return (
                    n.includes("porch") ||
                    n.includes("front") ||
                    n.includes("entry") ||
                    n.includes("exterior") ||
                    n.includes("outside") ||
                    n.includes("flood") ||
                    n.includes("driveway") ||
                    n.includes("garage")
                );
            });
            const targets =
                porchCandidates.length > 0
                    ? porchCandidates
                    : resources.filter((r) => r.kind === "light").slice(0, 2);
            if (targets.length > 0) {
                void Promise.allSettled(
                    targets.map((l) =>
                        api.executeCommand({
                            resource_id: l.id,
                            command_name: "switch.set_state",
                            input: { on: true },
                        }),
                    ),
                ).then(() => {
                    toast.ok(
                        `Turned on ${targets
                            .map((t) => t.name)
                            .slice(0, 2)
                            .join(" & ")}${targets.length > 2 ? ` +${targets.length - 2}` : ""}`,
                    );
                });
            }
        }

        const hasPkg = resourceHasPackageCamera(cam);
        const canMsg = canUseDoorbellMessages && resourceSupportsMessages(cam);
        setSyncOpen(false);
        setExpandedCam({
            id: cam.id,
            name: cam.name,
            mode: targetMode,
            lens: "main",
            initialTimestampMs: routeSearch.ts ?? null,
            initialEventId: routeSearch.event ?? null,
            hasPackageCamera: hasPkg,
            supportsMessages: canMsg,
        });
        // Clear query params so closing the player doesn't reopen it and future alerts always trigger
        void navigate({ to: "/security", search: {}, replace: true });
    }, [
        camById,
        canUseDoorbellMessages,
        navigate,
        resources,
        routeSearch.camera,
        routeSearch.event,
        routeSearch.mode,
        routeSearch.push_action,
        routeSearch.ts,
    ]);
    const warmIdsKey = useMemo(
        () =>
            rawCameras
                .map((c) => c.id)
                .sort()
                .join(","),
        [rawCameras],
    );

    // Pre-warm zero-transcode H.264 fMP4 hubs while the Cameras screen is visible so
    // tapping any camera opens live 30fps hardware-decoded video in <100ms.
    useEffect(() => {
        if (!warmIdsKey) return;
        const ids = warmIdsKey.split(",");
        const warm = () => {
            if (document.visibilityState === "hidden") return;
            void api.warmCameras(ids).catch(() => {});
        };
        warm();
        const timer = window.setInterval(warm, 45_000);
        return () => window.clearInterval(timer);
    }, [warmIdsKey]);

    const cameraLog = useMemo(() => {
        const out: Array<{
            id: string;
            timestamp: string;
            clipTimestampMs: number | null;
            clipEventId: string | null;
            resourceId: string | null;
            category: "messages" | "detections";
            title: string;
            detail: string;
            actor: string | null;
        }> = [];
        for (const ev of events) {
            if (ev.resource_id && !camById.has(ev.resource_id) && ev.event_type === "command.completed") {
                continue;
            }
            const parsed = describeCameraLogEvent(ev, camById);
            if (!parsed) continue;
            if (logCategory !== "all" && parsed.category !== logCategory) continue;
            if (logCamId !== "all" && ev.resource_id !== logCamId) continue;
            const payload = (ev.payload ?? {}) as Record<string, unknown>;
            const raw =
                payload.raw && typeof payload.raw === "object"
                    ? (payload.raw as Record<string, unknown>)
                    : null;
            const candidateTs =
                typeof payload.start_ms === "number"
                    ? payload.start_ms
                    : typeof raw?.start_ms === "number"
                      ? raw.start_ms
                      : Date.parse(ev.timestamp);
            const clipTimestampMs =
                Number.isFinite(candidateTs) && candidateTs > 1_000_000_000_000
                    ? Math.floor(candidateTs)
                    : null;
            const clipEventId =
                typeof payload.event_id === "string" && payload.event_id.trim().length > 0
                    ? payload.event_id.trim()
                    : typeof raw?.event_id === "string" && raw.event_id.trim().length > 0
                      ? raw.event_id.trim()
                      : null;
            out.push({
                id: ev.id,
                timestamp: ev.timestamp,
                clipTimestampMs,
                clipEventId,
                resourceId: ev.resource_id ?? null,
                category: parsed.category,
                title: parsed.title,
                detail: parsed.detail,
                actor: parsed.actor,
            });
        }
        return out;
    }, [events, camById, logCategory, logCamId]);

    return (
        <div className="w-full space-y-3 sm:space-y-4">
            {/* Compact Top View Switcher: Instant 1-Tap Access to Live Feeds, Clips, Saved & Log */}
            <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
                <div className="hidden items-baseline gap-2.5 md:flex">
                    <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-[28px]">
                        Cameras
                    </h1>
                    <p className="text-[13px] font-medium text-[var(--text-muted)]">
                        {cameras.length} {cameras.length === 1 ? "camera" : "cameras"}
                        {liveGrid ? " · Live 30fps" : ""}
                    </p>
                </div>

                <SegmentedControl
                    ariaLabel="Camera section"
                    value={activeView}
                    onChange={(next) => {
                        setActiveView(next);
                        if (next !== "live" && reorderMode) setReorderMode(false);
                    }}
                    tone="accent"
                    size="sm"
                    pill
                    scrollable={false}
                    className="w-full md:w-[370px]"
                    options={[
                        {
                            value: "live",
                            label: (
                                <>
                                    <Camera className="h-3.5 w-3.5 shrink-0" />
                                    <span>Feeds</span>
                                </>
                            ),
                        },
                        {
                            value: "clips",
                            label: (
                                <>
                                    <Film className="h-3.5 w-3.5 shrink-0" />
                                    <span>Clips</span>
                                </>
                            ),
                        },
                        {
                            value: "bookmarks",
                            label: (
                                <>
                                    <Bookmark className="h-3.5 w-3.5 shrink-0" />
                                    <span>
                                        Saved
                                        {savedBookmarks.length > 0 ? ` ${savedBookmarks.length}` : ""}
                                    </span>
                                </>
                            ),
                        },
                        {
                            value: "log",
                            label: (
                                <>
                                    <Bell className="h-3.5 w-3.5 shrink-0" />
                                    <span>Log</span>
                                </>
                            ),
                        },
                    ]}
                />
            </div>

            {/* Single-Row Horizontally Scrollable Action Pill Strip (No Wrapping, No Stacked Buttons) */}
            {cameras.length > 0 && (
                <div className="no-scrollbar -mx-4 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                    {activeView === "live" && (
                        <button
                            type="button"
                            onClick={toggleLiveGrid}
                            title={liveGrid ? "Switch to low-power Snapshots" : "Switch wall to Live 30fps"}
                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                liveGrid
                                    ? "border-[var(--status-ok)]/50 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {liveGrid ? (
                                <>
                                    <Radio className="h-3.5 w-3.5 shrink-0 animate-pulse" />
                                    <span>Live 30fps</span>
                                </>
                            ) : (
                                <>
                                    <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span>Snapshots</span>
                                </>
                            )}
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => setAiSearchOpen((v) => !v)}
                        className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                            aiSearchOpen
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {aiSearchOpen ? (
                            <Sparkles className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        )}
                        <span>AI Search</span>
                    </button>

                    {doorbells.length > 0 && (
                        <button
                            type="button"
                            onClick={() =>
                                setMessageSheet({
                                    open: true,
                                    targetId: doorbells[0]?.id,
                                    tab: "screen",
                                })
                            }
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition hover:bg-[var(--accent-hover)] active:scale-95"
                        >
                            <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                            <span>Messages</span>
                        </button>
                    )}

                    {timelineCameras.length > 1 && (
                        <button
                            type="button"
                            onClick={() => setSyncOpen(true)}
                            title="Scrub all cameras together at the exact same timestamp"
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            <span>Sync</span>
                        </button>
                    )}

                    {floodlights.map((fl) => {
                        const flState = (
                            typeof fl.state === "object" && fl.state !== null ? fl.state : {}
                        ) as Record<string, unknown>;
                        const isOn = Boolean(flState.on);
                        return (
                            <button
                                key={fl.id}
                                type="button"
                                disabled={floodlightMut.isPending}
                                onClick={() => floodlightMut.mutate({ id: fl.id, on: !isOn, name: fl.name })}
                                title={`Toggle ${fl.name}`}
                                className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                    isOn
                                        ? "border-[var(--status-warn)]/60 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                                <span className="max-w-[120px] truncate">{fl.name}</span>
                            </button>
                        );
                    })}

                    {activeView === "live" && cameras.length > 1 && (
                        <button
                            type="button"
                            onClick={() => setReorderMode((v) => !v)}
                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                reorderMode
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {reorderMode ? (
                                <>
                                    <Check className="h-3.5 w-3.5 shrink-0" />
                                    <span>{isSaving ? "Saving…" : "Done"}</span>
                                </>
                            ) : (
                                <>
                                    <ArrowUpDown className="h-3.5 w-3.5 shrink-0" />
                                    <span>Reorder</span>
                                </>
                            )}
                        </button>
                    )}

                    {activeView === "live" && (
                        <button
                            type="button"
                            onClick={() => setManualTick((k) => k + 1)}
                            aria-label="Refresh cameras"
                            title="Refresh snapshots"
                            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>
            )}

            {/* Collapsible AI Camera Semantic Timeline Search & Live Vision Analysis */}
            {aiSearchOpen && cameras.length > 0 && (
                <CameraAiSearchBar
                    cameras={cameras}
                    defaultExpanded
                    onClose={() => setAiSearchOpen(false)}
                    onOpenClip={(cam, tsMs, eventId) => {
                        setSyncOpen(false);
                        setExpandedCam({
                            id: cam.id,
                            name: cam.name,
                            mode: "timeline",
                            lens: "main",
                            initialTimestampMs: tsMs,
                            initialEventId: eventId ?? null,
                            hasPackageCamera: resourceHasPackageCamera(cam),
                            supportsMessages: canUseDoorbellMessages && resourceSupportsMessages(cam),
                        });
                    }}
                />
            )}

            {/* Active View Content: Immediately Visible Above the Fold */}
            {activeView === "live" ? (
                resourcesLoading ? (
                    <CameraWallSkeleton count={4} />
                ) : cameras.length === 0 ? (
                    <EmptyState
                        title="No cameras discovered"
                        description="Connect UniFi Protect, Wyze Bridge, go2rtc, Frigate, or RTSP IP cameras in Integrations to view live feeds and recordings."
                    />
                ) : (
                    <>
                        <DragDropProvider
                            sensors={CAMERA_DND_SENSORS}
                            onDragStart={() => {
                                setIsDraggingCam(true);
                            }}
                            onDragEnd={(event) => {
                                setIsDraggingCam(false);
                                if (event.canceled || !isSortableOperation(event.operation)) {
                                    return;
                                }
                                const currentIds = cameras.map((c) => c.id);
                                const nextIds = move(currentIds, event);
                                const changed =
                                    nextIds.length === currentIds.length &&
                                    nextIds.some((id, idx) => id !== currentIds[idx]);
                                if (changed) {
                                    saveOrder(nextIds);
                                    toast.ok("Camera order saved");
                                }
                            }}
                        >
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-4">
                                {cameras.map((cam, index) => {
                                    const hasPkg = resourceHasPackageCamera(cam);
                                    const canMsg = canUseDoorbellMessages && resourceSupportsMessages(cam);
                                    const activeLens: CameraLens = hasPkg
                                        ? (lensByCam[cam.id] ?? "main")
                                        : "main";
                                    return (
                                        <SortableCameraTile
                                            key={cam.id}
                                            cam={cam}
                                            index={index}
                                            reorderMode={reorderMode}
                                            liveGrid={liveGrid}
                                            activeLens={activeLens}
                                            paused={Boolean(expandedCam) || syncOpen || isDraggingCam}
                                            manualTick={manualTick}
                                            packageDetectedAt={latestPackageByCam.get(cam.id) ?? null}
                                            snoozeRemainingMin={getSnoozeRemainingMin(cam.id)}
                                            onOpen={(mode) =>
                                                setExpandedCam({
                                                    id: cam.id,
                                                    name: cam.name,
                                                    mode,
                                                    lens: activeLens,
                                                    initialTimestampMs: null,
                                                    hasPackageCamera: hasPkg,
                                                    supportsMessages: canMsg,
                                                })
                                            }
                                            onOpenAtTimestamp={(tsMs) =>
                                                setExpandedCam({
                                                    id: cam.id,
                                                    name: cam.name,
                                                    mode: "timeline",
                                                    lens: activeLens,
                                                    initialTimestampMs: tsMs,
                                                    hasPackageCamera: hasPkg,
                                                    supportsMessages: canMsg,
                                                })
                                            }
                                            onOpenMessages={() =>
                                                setMessageSheet({
                                                    open: true,
                                                    targetId: cam.id,
                                                    tab: "screen",
                                                })
                                            }
                                            onToggleLens={() =>
                                                setLensByCam((prev) => ({
                                                    ...prev,
                                                    [cam.id]: prev[cam.id] === "package" ? "main" : "package",
                                                }))
                                            }
                                        />
                                    );
                                })}
                            </div>

                            <DragOverlay dropAnimation={CAMERA_DROP_ANIMATION}>
                                {(source) => {
                                    const dragged = cameras.find((c) => c.id === String(source.id));
                                    if (!dragged) return null;
                                    const draggedLens: CameraLens = resourceHasPackageCamera(dragged)
                                        ? (lensByCam[dragged.id] ?? "main")
                                        : "main";
                                    return (
                                        <div className="sentinel-surface-card pointer-events-none w-[min(86vw,360px)] overflow-hidden rounded-2xl shadow-[var(--shadow-md)] ring-2 ring-[var(--accent)]">
                                            <img
                                                src={cameraSnapshotUrl(dragged.id, draggedLens)}
                                                alt={dragged.name}
                                                draggable={false}
                                                className="aspect-video w-full select-none bg-[var(--bg-terminal)] object-cover"
                                            />
                                            <div className="flex items-center gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface-solid)] px-3.5 py-2.5 text-[13px] font-semibold text-[var(--text-primary)]">
                                                <GripVertical className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                <span className="truncate">{dragged.name}</span>
                                            </div>
                                        </div>
                                    );
                                }}
                            </DragOverlay>
                        </DragDropProvider>

                        {/* Quick jump to Clips at bottom of feeds for muscle memory */}
                        <div className="flex justify-center pt-1">
                            <button
                                type="button"
                                onClick={() => setActiveView("clips")}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)] active:scale-95"
                            >
                                <Film className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span>Browse Recent Detection Clips</span>
                            </button>
                        </div>
                    </>
                )
            ) : activeView === "clips" ? (
                cameras.length > 0 ? (
                    <CameraDetectionsGallery
                        cameras={cameras}
                        onSelectClip={(cam, tsMs, eventId) =>
                            setExpandedCam({
                                id: cam.id,
                                name: cam.name,
                                mode: "timeline",
                                lens: "main",
                                initialTimestampMs: tsMs,
                                initialEventId: eventId,
                                hasPackageCamera: resourceHasPackageCamera(cam),
                                supportsMessages: canUseDoorbellMessages && resourceSupportsMessages(cam),
                            })
                        }
                    />
                ) : (
                    <EmptyState
                        title="No cameras discovered"
                        description="Connect a camera integration to browse smart detection clips."
                    />
                )
            ) : activeView === "bookmarks" ? (
                savedBookmarks.length === 0 ? (
                    <div className="sentinel-surface-card rounded-2xl px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                        No saved timeline bookmarks yet. Open any camera timeline or Sync Timeline and tap{" "}
                        <span className="font-semibold text-[var(--text-primary)]">Bookmark</span> to pin
                        deliveries, contractors, or notable moments.
                    </div>
                ) : (
                    <div className="sentinel-surface-card divide-y divide-[var(--border-subtle)]/65 overflow-hidden rounded-2xl">
                        {savedBookmarks.map((bm) => {
                            const targetCam = camById.get(bm.resource_id);
                            return (
                                <div
                                    key={bm.id}
                                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]"
                                >
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (!targetCam) return;
                                            setExpandedCam({
                                                id: targetCam.id,
                                                name: targetCam.name,
                                                mode: resourceSupportsTimeline(targetCam)
                                                    ? "timeline"
                                                    : "live",
                                                lens: "main",
                                                initialTimestampMs: bm.timestamp_ms,
                                                initialEventId: bm.event_id ?? null,
                                                hasPackageCamera: resourceHasPackageCamera(targetCam),
                                                supportsMessages:
                                                    canUseDoorbellMessages &&
                                                    resourceSupportsMessages(targetCam),
                                            });
                                        }}
                                        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left transition hover:text-[var(--accent)]"
                                    >
                                        <Bookmark className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="truncate font-semibold text-[var(--text-primary)]">
                                                    {bm.title}
                                                </span>
                                                <Badge tone="accent">{bm.tag}</Badge>
                                                <span className="text-[11.5px] text-[var(--text-muted)]">
                                                    {bm.camera_name}
                                                </span>
                                            </div>
                                            {bm.note && (
                                                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                                                    {bm.note}
                                                </p>
                                            )}
                                            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                                {new Date(bm.timestamp_ms).toLocaleString()} · saved by{" "}
                                                {bm.created_by}
                                            </div>
                                        </div>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => deleteBookmarkMut.mutate(bm.id)}
                                        aria-label={`Delete bookmark ${bm.title}`}
                                        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--status-err)]"
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )
            ) : (
                <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex h-8 items-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                            {(
                                [
                                    { id: "all", label: "All" },
                                    { id: "messages", label: "Messages" },
                                    { id: "detections", label: "Rings & Motion" },
                                ] as const
                            ).map((opt) => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setLogCategory(opt.id)}
                                    className={`h-full cursor-pointer rounded-full px-2.5 font-semibold transition ${
                                        logCategory === opt.id
                                            ? "sentinel-nav-pill-active"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                        {cameras.length > 1 && (
                            <select
                                value={logCamId}
                                onChange={(e) => setLogCamId(e.target.value)}
                                aria-label="Filter events by camera"
                                className="h-8 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)]"
                            >
                                <option value="all">All Cameras</option>
                                {cameras.map((c) => (
                                    <option key={c.id} value={c.id}>
                                        {c.name}
                                    </option>
                                ))}
                            </select>
                        )}
                    </div>

                    {cameraLog.length === 0 ? (
                        <div className="sentinel-surface-card rounded-2xl px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                            No logged camera events yet. Doorbell rings, motion, screen messages, and voice
                            announcements appear here.
                        </div>
                    ) : (
                        <div className="sentinel-surface-card divide-y divide-[var(--border-subtle)]/65 overflow-hidden rounded-2xl">
                            {cameraLog.slice(0, 25).map((ev) => {
                                const targetCam = ev.resourceId ? camById.get(ev.resourceId) : undefined;
                                const evTs = Date.parse(ev.timestamp);
                                const canOpenClip =
                                    ev.category === "detections" &&
                                    Boolean(targetCam) &&
                                    Number.isFinite(evTs);

                                const rowContent = (
                                    <>
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <span
                                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                                                    ev.category === "messages"
                                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                                }`}
                                            >
                                                {ev.category === "messages" ? (
                                                    <MessageSquare className="h-3.5 w-3.5" />
                                                ) : (
                                                    <Bell className="h-3.5 w-3.5" />
                                                )}
                                            </span>
                                            <div className="min-w-0 text-left">
                                                <div className="truncate font-medium text-[var(--text-primary)]">
                                                    {ev.title}
                                                </div>
                                                <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                                    {ev.detail}
                                                    {ev.actor ? ` · ${ev.actor}` : ""}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-2">
                                            {canOpenClip && (
                                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                                                    <Play className="h-2.5 w-2.5 fill-current" />
                                                    Clip
                                                </span>
                                            )}
                                            <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                                                {new Date(ev.timestamp).toLocaleTimeString([], {
                                                    hour: "numeric",
                                                    minute: "2-digit",
                                                })}
                                            </span>
                                        </div>
                                    </>
                                );

                                if (canOpenClip && targetCam) {
                                    return (
                                        <button
                                            key={ev.id}
                                            type="button"
                                            onClick={() =>
                                                setExpandedCam({
                                                    id: targetCam.id,
                                                    name: targetCam.name,
                                                    mode: "timeline",
                                                    lens: "main",
                                                    initialTimestampMs: ev.clipTimestampMs ?? evTs,
                                                    initialEventId: ev.clipEventId,
                                                    hasPackageCamera: resourceHasPackageCamera(targetCam),
                                                    supportsMessages:
                                                        canUseDoorbellMessages &&
                                                        resourceSupportsMessages(targetCam),
                                                })
                                            }
                                            className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-[13.5px] transition hover:bg-[var(--bg-subtle)]/55 sm:py-2.5 sm:text-[13px]"
                                        >
                                            {rowContent}
                                        </button>
                                    );
                                }

                                return (
                                    <div
                                        key={ev.id}
                                        className="flex items-center justify-between gap-3 px-4 py-3 text-[13.5px] sm:py-2.5 sm:text-[13px]"
                                    >
                                        {rowContent}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>
            )}

            {expandedCam && (
                <CameraFullscreenPlayer
                    key={`${expandedCam.id}-${expandedCam.mode}-${expandedCam.initialTimestampMs ?? "live"}-${expandedCam.initialEventId ?? ""}`}
                    cam={{ id: expandedCam.id, name: expandedCam.name }}
                    cameraResource={camById.get(expandedCam.id)}
                    allCameras={cameras}
                    initialMode={expandedCam.mode}
                    initialLens={expandedCam.lens}
                    initialTimestampMs={expandedCam.initialTimestampMs ?? null}
                    initialEventId={expandedCam.initialEventId ?? null}
                    hasPackageCamera={expandedCam.hasPackageCamera}
                    supportsMessages={expandedCam.supportsMessages}
                    onSelectCamera={(nextCam, currentMode) =>
                        setExpandedCam({
                            id: nextCam.id,
                            name: nextCam.name,
                            mode: resourceSupportsTimeline(nextCam) ? currentMode : "live",
                            lens: "main",
                            initialTimestampMs: null,
                            initialEventId: null,
                            hasPackageCamera: resourceHasPackageCamera(nextCam),
                            supportsMessages: canUseDoorbellMessages && resourceSupportsMessages(nextCam),
                        })
                    }
                    onOpenMessages={(tab) => {
                        const target = expandedCam.id;
                        setExpandedCam(null);
                        setMessageSheet({ open: true, targetId: target, tab });
                    }}
                    onClose={() => setExpandedCam(null)}
                />
            )}

            {syncOpen && timelineCameras.length > 1 && (
                <MultiCamSyncModal
                    cameras={timelineCameras}
                    onOpenCameraAt={(cam, tsMs, eventId) => {
                        setSyncOpen(false);
                        const hasPkg = resourceHasPackageCamera(cam);
                        const canMsg = canUseDoorbellMessages && resourceSupportsMessages(cam);
                        setExpandedCam({
                            id: cam.id,
                            name: cam.name,
                            mode: "timeline",
                            lens: "main",
                            initialTimestampMs: tsMs,
                            initialEventId: eventId ?? null,
                            hasPackageCamera: hasPkg,
                            supportsMessages: canMsg,
                        });
                    }}
                    onClose={() => setSyncOpen(false)}
                />
            )}

            {doorbells.length > 0 && (
                <DoorbellMessageSheet
                    open={messageSheet.open}
                    onOpenChange={(open) => setMessageSheet((prev) => ({ ...prev, open }))}
                    doorbells={doorbells}
                    initialTargetId={messageSheet.targetId}
                    initialTab={messageSheet.tab}
                />
            )}
        </div>
    );
}
