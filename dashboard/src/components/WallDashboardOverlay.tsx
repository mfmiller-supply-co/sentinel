import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowLeftRight,
    Bell,
    Camera,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Clock,
    Droplets,
    Flame,
    Home,
    Lightbulb,
    Maximize,
    Maximize2,
    MessageSquare,
    Minimize2,
    Minus,
    Moon,
    MoonStar,
    Network,
    Package,
    Plane,
    Plug,
    Plus,
    QrCode,
    Radio,
    Rss,
    Sparkles,
    Sun,
    Thermometer,
    Volume2,
    VolumeX,
    Wrench,
    X,
} from "lucide-react";
import { api, sentinelQueries, type Resource } from "../api/client";
import { useCameraOrder } from "../hooks/useCameraOrder";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { getLocalDeviceIdentity } from "../pwa/deviceIdentity";
import { toast } from "../store/toastStore";
import { QuickVoiceReplyStrip, useCameraSnoozeMap } from "./CameraQuickControls";
import {
    DoorbellMessageSheet,
    formatLcdSummary,
    readDoorbellLcd,
    resourceSupportsMessages,
} from "./DoorbellMessageSheet";
import { GuestWifiPassModal } from "./GuestWifiCard";
import { isLightGroupReachable, isLightReachable } from "./LightControls";
import { LiveCameraPlayer } from "./LiveCameraPlayer";
import { SmoothCameraSnapshot, cameraSnapshotUrl, type CameraLens } from "./SmoothCameraSnapshot";
import { WeatherPillPopover } from "./WeatherPillPopover";
import { IosSwitch } from "./ui";

const WALL_LIVE_PREF_KEY = "sentinel.wall.live_streams.v1";
const WALL_AUTODIM_PREF_KEY = "sentinel.wall.auto_dim.v1";
const WALL_HIDE_HEADER_PREF_KEY = "sentinel.wall.hide_header.v1";
const WALL_SPOTLIGHT_PREF_KEY = "sentinel.wall.auto_spotlight.v1";
const WALL_STANDBY_PREF_KEY = "sentinel.wall.standby_mode.v1";

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function isNightHours(d: Date): boolean {
    const mins = d.getHours() * 60 + d.getMinutes();
    // 10:00 PM (1320) through 6:30 AM (390)
    return mins >= 22 * 60 || mins < 6 * 60 + 30;
}

function formatShortAge(iso: string, nowMs: number): string {
    const diffSec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return "just now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

export function WallDashboardOverlay({
    onExit,
    onNavigate,
}: {
    onExit: () => void;
    onNavigate?: (path: string) => void;
}) {
    const qc = useQueryClient();
    const [now, setNow] = useState(() => new Date());
    const [sceneBusy, setSceneBusy] = useState<string | null>(null);
    const [guestWifiOpen, setGuestWifiOpen] = useState(false);
    const [weatherOpen, setWeatherOpen] = useState(false);
    const [expandedCamId, setExpandedCamId] = useState<string | null>(null);
    const [expandedMuted, setExpandedMuted] = useState(false);
    const [lensByCamId, setLensByCamId] = useState<Record<string, CameraLens>>({});
    const [messageSheet, setMessageSheet] = useState<{ open: boolean; targetId: string }>({
        open: false,
        targetId: "",
    });

    const jumpTo = (path: string) => {
        if (onNavigate) {
            onNavigate(path);
        } else {
            onExit();
        }
    };

    const [liveStreams, setLiveStreams] = useState<boolean>(() => {
        try {
            const raw = localStorage.getItem(WALL_LIVE_PREF_KEY);
            return raw === null ? true : raw === "1";
        } catch {
            return true;
        }
    });
    const [autoDimEnabled, setAutoDimEnabled] = useState<boolean>(() => {
        try {
            const raw = localStorage.getItem(WALL_AUTODIM_PREF_KEY);
            return raw === null ? true : raw === "1";
        } catch {
            return true;
        }
    });
    const [hideHeader, setHideHeader] = useState<boolean>(() => {
        try {
            return localStorage.getItem(WALL_HIDE_HEADER_PREF_KEY) === "1";
        } catch {
            return false;
        }
    });
    const [autoSpotlight, setAutoSpotlight] = useState<boolean>(() => {
        try {
            const raw = localStorage.getItem(WALL_SPOTLIGHT_PREF_KEY);
            return raw === null ? true : raw === "1";
        } catch {
            return true;
        }
    });
    const [standbyMode, setStandbyMode] = useState<boolean>(() => {
        try {
            return localStorage.getItem(WALL_STANDBY_PREF_KEY) === "1";
        } catch {
            return false;
        }
    });
    const [tickerIdx, setTickerIdx] = useState(0);
    const [spotlight, setSpotlight] = useState<{ reason: string; expiresAtMs: number } | null>(null);
    const [spotlightSecLeft, setSpotlightSecLeft] = useState<number>(0);
    const mountedAtRef = useRef<number>(0);
    const seenSpotlightIdsRef = useRef<Set<string>>(new Set());
    const [manualDim, setManualDim] = useState(false);
    const [awakeUntilMs, setAwakeUntilMs] = useState<number>(0);
    const wakeTimerRef = useRef<number | null>(null);

    const { getSnoozeRemainingMin } = useCameraSnoozeMap();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: recentEvents = [] } = useQuery(sentinelQueries.events(25));
    const { data: weatherData, location: weatherLoc } = useLocalWeather();
    const { data: unifiedScenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: () => api.listUnifiedScenes(),
        staleTime: 60_000,
    });
    const { data: standbyHeadlines = [] } = useQuery({
        queryKey: ["wall-standby-rss"],
        queryFn: () => api.listFeedArticles({ unread_only: true, limit: 12 }),
        enabled: standbyMode,
        staleTime: 120_000,
    });
    const activateUnifiedMut = useMutation({
        mutationFn: (id: string) => api.activateUnifiedScene(id),
        onSuccess: (rep) => toast.ok(`${rep.scene_name} activated (${rep.succeeded} devices)`),
        onError: () => toast.err("Could not activate scene"),
    });

    useEffect(() => {
        if (!standbyMode || standbyHeadlines.length <= 1) return;
        const id = window.setInterval(() => {
            setTickerIdx((i) => (i + 1) % standbyHeadlines.length);
        }, 12_000);
        return () => window.clearInterval(id);
    }, [standbyMode, standbyHeadlines.length]);

    const toggleStandbyMode = () => {
        setStandbyMode((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(WALL_STANDBY_PREF_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            return next;
        });
    };

    useEffect(() => {
        mountedAtRef.current = Date.now();
    }, []);

    useEffect(() => {
        const id = window.setInterval(() => setNow(new Date()), 10_000);
        return () => window.clearInterval(id);
    }, []);

    // Keep wall tablet awake using Screen Wake Lock API when supported
    useEffect(() => {
        let sentinel: WakeLockSentinel | null = null;
        let disposed = false;

        const requestLock = async () => {
            if (!("wakeLock" in navigator) || !navigator.wakeLock || disposed) return;
            try {
                sentinel = await navigator.wakeLock.request("screen");
            } catch {
                // Ignore if battery saver / unsupported
            }
        };

        const onVis = () => {
            if (document.visibilityState === "visible") {
                void requestLock();
            }
        };

        void requestLock();
        document.addEventListener("visibilitychange", onVis);
        return () => {
            disposed = true;
            document.removeEventListener("visibilitychange", onVis);
            if (sentinel) {
                void sentinel.release().catch(() => {});
            }
        };
    }, []);

    useEffect(() => {
        return () => {
            if (wakeTimerRef.current !== null) {
                window.clearTimeout(wakeTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            if (expandedCamId) {
                setExpandedCamId(null);
            } else if (!guestWifiOpen) {
                onExit();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [expandedCamId, guestWifiOpen, onExit]);

    const toggleLiveStreams = () => {
        setLiveStreams((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(WALL_LIVE_PREF_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            return next;
        });
    };

    const toggleHideHeader = () => {
        setHideHeader((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(WALL_HIDE_HEADER_PREF_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            return next;
        });
    };

    const toggleBrowserFullscreen = () => {
        if (typeof document === "undefined") return;
        const docEl = document.documentElement as HTMLElement & {
            webkitRequestFullscreen?: () => Promise<void> | void;
        };
        const doc = document as Document & {
            webkitFullscreenElement?: Element | null;
            webkitExitFullscreen?: () => Promise<void> | void;
        };
        if (doc.fullscreenElement || doc.webkitFullscreenElement) {
            const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
            if (typeof exit === "function") {
                void Promise.resolve(exit.call(doc)).catch(() => {});
            }
        } else {
            const req = docEl.requestFullscreen ?? docEl.webkitRequestFullscreen;
            if (typeof req === "function") {
                void Promise.resolve(req.call(docEl)).catch(() => {});
            } else {
                toast.info(
                    "On iPad, launch Sentinel from your Home Screen (or triple-click the top button with Guided Access) for true edge-to-edge kiosk mode.",
                );
            }
        }
    };

    const toggleAutoDim = () => {
        setAutoDimEnabled((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(WALL_AUTODIM_PREF_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            toast.info(next ? "Night auto-dim enabled (10 PM – 6:30 AM)" : "Night auto-dim turned off");
            return next;
        });
    };

    const toggleAutoSpotlight = () => {
        setAutoSpotlight((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(WALL_SPOTLIGHT_PREF_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            toast.info(
                next ? "Auto-spotlight ON (pops live view on ring / person)" : "Auto-spotlight turned off",
            );
            return next;
        });
    };

    const wakeScreen = useCallback(() => {
        setManualDim(false);
        const until = Date.now() + 30_000;
        setAwakeUntilMs(until);
        if (wakeTimerRef.current !== null) {
            window.clearTimeout(wakeTimerRef.current);
        }
        wakeTimerRef.current = window.setTimeout(() => {
            setNow(new Date());
            wakeTimerRef.current = null;
        }, 30_500);
    }, []);

    const rawCameras = useMemo(
        () => resources.filter((r) => (r.kind as string) === "camera" || (r.kind as string) === "doorbell"),
        [resources],
    );
    const { orderedCameras } = useCameraOrder(rawCameras);
    const cameras = orderedCameras.slice(0, 4);
    const doorbells = useMemo(() => orderedCameras.filter(resourceSupportsMessages), [orderedCameras]);
    const expandedCam = expandedCamId ? (orderedCameras.find((c) => c.id === expandedCamId) ?? null) : null;
    const expandedLens: CameraLens = expandedCam ? (lensByCamId[expandedCam.id] ?? "main") : "main";
    const expandedHasPkg = expandedCam ? Boolean(asState(expandedCam).has_package_camera) : false;

    const triggerSpotlight = useCallback(
        (cameraId: string, reason: string, unmute: boolean) => {
            if (getSnoozeRemainingMin(cameraId) > 0) return;
            wakeScreen();
            setExpandedCamId(cameraId);
            if (unmute) setExpandedMuted(false);
            const expiresAtMs = Date.now() + 45_000;
            setSpotlight({ reason, expiresAtMs });
            setSpotlightSecLeft(45);
        },
        [getSnoozeRemainingMin, wakeScreen],
    );

    // Listen to instant WebSocket doorbell rings in Wall Mode
    useEffect(() => {
        if (!autoSpotlight) return;
        const onRing = (event: Event) => {
            const detail = (event as CustomEvent<{ resource_id?: string }>).detail;
            const targetId = detail?.resource_id ?? doorbells[0]?.id;
            if (targetId) {
                triggerSpotlight(targetId, "Doorbell Ring", true);
            }
        };
        window.addEventListener("sentinel:doorbell-ring", onRing);
        return () => window.removeEventListener("sentinel:doorbell-ring", onRing);
    }, [autoSpotlight, doorbells, triggerSpotlight]);

    // Also auto-spotlight brand-new Person / Package / Ring events from recentEvents
    useEffect(() => {
        if (!autoSpotlight || recentEvents.length === 0) return;
        const latest = recentEvents.find((ev) => {
            if (seenSpotlightIdsRef.current.has(ev.id)) return false;
            const ts = Date.parse(ev.timestamp);
            if (!Number.isFinite(ts) || ts < mountedAtRef.current) return false;
            if (!ev.resource_id || !orderedCameras.some((c) => c.id === ev.resource_id)) return false;
            if (ev.event_type === "doorbell.ring") return true;
            if (ev.event_type === "smart.detected") {
                const st = String(
                    ((ev.payload ?? {}) as Record<string, unknown>).smart_type ?? "",
                ).toLowerCase();
                return st === "person" || st === "package" || st === "vehicle";
            }
            return false;
        });
        if (!latest || !latest.resource_id) return;
        seenSpotlightIdsRef.current.add(latest.id);
        const rid = latest.resource_id;
        const isRing = latest.event_type === "doorbell.ring";
        const st = String(((latest.payload ?? {}) as Record<string, unknown>).smart_type ?? "").toLowerCase();
        const reason = isRing
            ? "Doorbell Ring"
            : st === "package"
              ? "Package Detected"
              : st === "vehicle"
                ? "Vehicle Detected"
                : "Person Detected";
        const timer = window.setTimeout(() => {
            triggerSpotlight(rid, reason, isRing);
        }, 0);
        return () => window.clearTimeout(timer);
    }, [autoSpotlight, orderedCameras, recentEvents, triggerSpotlight]);

    // Auto-return from Spotlight back to the 2x2 Wall grid after 45s
    useEffect(() => {
        if (!spotlight) return;
        const id = window.setInterval(() => {
            const rem = Math.max(0, Math.ceil((spotlight.expiresAtMs - Date.now()) / 1000));
            setSpotlightSecLeft(rem);
            if (rem <= 0) {
                setSpotlight(null);
                setExpandedCamId(null);
            }
        }, 1_000);
        return () => window.clearInterval(id);
    }, [spotlight]);
    const toggleCameraLens = (camId: string) => {
        setLensByCamId((prev) => ({
            ...prev,
            [camId]: prev[camId] === "package" ? "main" : "package",
        }));
    };
    const { data: linkedDevices = [] } = useQuery({
        queryKey: ["linked-devices", "mine"],
        queryFn: () => api.listLinkedDevices("mine"),
        staleTime: 30_000,
    });
    const myDeviceId = useMemo(() => getLocalDeviceIdentity().device_id, []);
    const myDevice = useMemo(
        () => linkedDevices.find((d) => d.id === myDeviceId) ?? null,
        [linkedDevices, myDeviceId],
    );
    const [roomContextOverride, setRoomContextOverride] = useState<string | null>(null);
    const activeRoomContext = roomContextOverride ?? myDevice?.room_context ?? "";
    const priorityCameraId = myDevice?.wall_config?.priority_camera_id ?? null;

    const saveRoomContext = (nextRoom: string) => {
        setRoomContextOverride(nextRoom);
        void api
            .updateLinkedDevice(myDeviceId, { room_context: nextRoom })
            .then(() => {
                void qc.invalidateQueries({ queryKey: ["linked-devices"] });
                toast.ok(nextRoom ? `Wall context set to ${nextRoom}` : "Wall context set to All Home");
            })
            .catch(() => {});
    };

    const thermostats = resources.filter((r) => (r.kind as string) === "thermostat");
    const lightGroups = resources.filter((r) => (r.kind as string) === "light_group");
    const lights = resources.filter(
        (r) => (r.kind as string) === "light" || (r.kind as string) === "floodlight",
    );
    const prioritizedCameras = useMemo(() => {
        const list = [...cameras];
        if (!activeRoomContext && !priorityCameraId) return list;
        const rcLower = activeRoomContext.toLowerCase();
        list.sort((a, b) => {
            const aScore =
                (priorityCameraId && a.id === priorityCameraId ? 2 : 0) +
                (rcLower && a.name.toLowerCase().includes(rcLower) ? 1 : 0);
            const bScore =
                (priorityCameraId && b.id === priorityCameraId ? 2 : 0) +
                (rcLower && b.name.toLowerCase().includes(rcLower) ? 1 : 0);
            return bScore - aScore;
        });
        return list;
    }, [cameras, activeRoomContext, priorityCameraId]);

    const lightControls = useMemo(() => {
        const base = lightGroups.length > 0 ? [...lightGroups] : lights.slice(0, 5);
        if (!activeRoomContext) return base;
        const rcLower = activeRoomContext.toLowerCase();
        base.sort((a, b) => {
            const aMatch =
                a.name.toLowerCase() === rcLower ? 2 : a.name.toLowerCase().includes(rcLower) ? 1 : 0;
            const bMatch =
                b.name.toLowerCase() === rcLower ? 2 : b.name.toLowerCase().includes(rcLower) ? 1 : 0;
            return bMatch - aMatch;
        });
        return base;
    }, [lightGroups, lights, activeRoomContext]);

    const lightsOnCount = lightControls.filter((l) => {
        const isGroup = (l.kind as string) === "light_group";
        const reach = isGroup ? isLightGroupReachable(l, lights) : isLightReachable(l);
        return reach && Boolean(asState(l).on);
    }).length;
    const appliancesAndPlugs = useMemo(
        () =>
            resources
                .filter((r) => {
                    const k = r.kind as string;
                    return k === "outlet" || k === "appliance" || k === "switch";
                })
                .slice(0, 5),
        [resources],
    );
    const camNameById = useMemo(() => new Map(orderedCameras.map((c) => [c.id, c.name])), [orderedCameras]);
    const recentCameraActivity = useMemo(() => {
        const items: Array<{ id: string; title: string; camera: string; timestamp: string }> = [];
        for (const ev of recentEvents) {
            if (
                ev.event_type !== "doorbell.ring" &&
                ev.event_type !== "smart.detected" &&
                ev.event_type !== "motion.detected"
            ) {
                continue;
            }
            const payload = (ev.payload ?? {}) as Record<string, unknown>;
            if (ev.event_type === "motion.detected" && payload.motion === false) continue;
            const camera =
                (ev.resource_id && camNameById.get(ev.resource_id)) ||
                (typeof payload.camera_name === "string" ? payload.camera_name : null) ||
                "Camera";
            let title = "Motion";
            if (ev.event_type === "doorbell.ring") {
                title = "Doorbell rang";
            } else if (ev.event_type === "smart.detected") {
                const rawTypes = Array.isArray(payload.smart_detect_types)
                    ? payload.smart_detect_types.map((t) => String(t))
                    : typeof payload.object_type === "string"
                      ? [payload.object_type]
                      : [];
                title =
                    rawTypes.length > 0
                        ? `${rawTypes.map((t) => t.charAt(0).toUpperCase() + t.slice(1)).join(", ")} detected`
                        : "Smart detection";
            }
            items.push({ id: ev.id, title, camera, timestamp: ev.timestamp });
            if (items.length >= 3) break;
        }
        return items;
    }, [recentEvents, camNameById]);

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onSettled: () => void qc.invalidateQueries({ queryKey: ["resources"] }),
    });

    const runScene = async (mode: "morning" | "cozy" | "goodnight" | "away") => {
        if (sceneBusy) return;
        setSceneBusy(mode);
        const cmds: Array<Promise<unknown>> = [];
        const lightTargets = lightGroups.length > 0 ? lightGroups : lights;
        if (mode === "morning") {
            for (const th of thermostats) {
                cmds.push(
                    api.executeCommand({
                        command_name: "climate.set_target_temperature",
                        resource_id: th.id,
                        input: { target_temp_f: 70 },
                    }),
                );
            }
        } else if (mode === "cozy") {
            for (const lt of lights) {
                cmds.push(
                    api.executeCommand({
                        command_name: "light.set_brightness",
                        resource_id: lt.id,
                        input: { brightness: 45 },
                    }),
                );
            }
        } else {
            for (const lt of lightTargets) {
                cmds.push(
                    api.executeCommand({
                        command_name: "switch.set_state",
                        resource_id: lt.id,
                        input: { on: false },
                    }),
                );
            }
            const target = mode === "goodnight" ? 66 : 64;
            for (const th of thermostats) {
                cmds.push(
                    api.executeCommand({
                        command_name: "climate.set_target_temperature",
                        resource_id: th.id,
                        input: { target_temp_f: target },
                    }),
                );
            }
        }
        await Promise.allSettled(cmds);
        void qc.invalidateQueries({ queryKey: ["resources"] });
        toast.ok(`${mode.charAt(0).toUpperCase()}${mode.slice(1)} scene applied`);
        setSceneBusy(null);
    };

    const WeatherIcon = describeWmoCode(weatherData?.current.weatherCode ?? 0).Icon;
    const clockText = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const dateText = now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
    const isDimmed =
        !guestWifiOpen &&
        !weatherOpen &&
        !expandedCam &&
        !messageSheet.open &&
        (manualDim || (autoDimEnabled && isNightHours(now) && now.getTime() > awakeUntilMs));

    return (
        <div className="fixed inset-0 z-[70] flex h-[var(--app-height)] w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
            {/* Top Wall Header — collapsible for 100% edge-to-edge iPad landscape mode */}
            {hideHeader ? (
                <div className="pointer-events-none fixed top-[max(0.5rem,env(safe-area-inset-top))] right-3 z-[75] flex items-center gap-1.5">
                    <button
                        type="button"
                        onClick={toggleHideHeader}
                        title="Show Wall Mode bar"
                        aria-label="Show Wall Mode bar"
                        className="sentinel-glass-bar pointer-events-auto inline-flex min-h-[34px] cursor-pointer items-center gap-2 rounded-full px-3 text-[12.5px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 active:scale-95"
                    >
                        <span className="font-mono tabular-nums">{clockText}</span>
                        {weatherData && (
                            <span className="inline-flex items-center gap-1 font-mono text-[12px] text-[var(--text-secondary)]">
                                <WeatherIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {weatherData.current.temperature}°
                            </span>
                        )}
                        <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    </button>
                </div>
            ) : (
                <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/85 px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 backdrop-blur-xl sm:px-5 sm:pb-2.5">
                    <div className="flex items-center gap-3">
                        <span className="font-mono text-[26px] font-light leading-none tracking-tight tabular-nums text-[var(--text-primary)] sm:text-[32px]">
                            {clockText}
                        </span>
                        <span className="hidden text-[14px] font-medium text-[var(--text-muted)] md:inline">
                            {dateText}
                        </span>
                        {lightGroups.length > 0 && (
                            <select
                                aria-label="Wall room context"
                                value={activeRoomContext}
                                onChange={(e) => saveRoomContext(e.target.value)}
                                className="hidden h-8 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] outline-none transition hover:border-[var(--accent)]/60 focus:border-[var(--accent)] sm:inline-flex"
                            >
                                <option value="">All Home</option>
                                {lightGroups.map((grp) => (
                                    <option key={grp.id} value={grp.name}>
                                        Room: {grp.name}
                                    </option>
                                ))}
                            </select>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2">
                        {weatherData && (
                            <button
                                type="button"
                                onClick={() => setWeatherOpen((o) => !o)}
                                title={`Weather in ${weatherLoc.label} — tap for forecast`}
                                aria-label="Local weather and forecast"
                                className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[13px] font-semibold transition active:scale-95 ${
                                    weatherOpen
                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                }`}
                            >
                                <WeatherIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {weatherData.current.temperature}°{weatherLoc.unit}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={toggleStandbyMode}
                            title="Switch to ambient StandBy Clock & Headline Display (camera alerts still auto-popup)"
                            className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold transition active:scale-95 ${
                                standbyMode
                                    ? "sentinel-nav-pill-active"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Clock className="h-3.5 w-3.5" />
                            <span className="hidden lg:inline">StandBy</span>
                        </button>
                        <button
                            type="button"
                            onClick={toggleAutoSpotlight}
                            title={
                                autoSpotlight
                                    ? "Auto-spotlight ON: pops full-screen live camera on ring or person"
                                    : "Auto-spotlight OFF"
                            }
                            className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold transition active:scale-95 ${
                                autoSpotlight
                                    ? "sentinel-nav-pill-active"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Bell className="h-3.5 w-3.5" />
                            <span className="hidden lg:inline">Spotlight</span>
                        </button>
                        <button
                            type="button"
                            onClick={toggleLiveStreams}
                            title={
                                liveStreams
                                    ? "Streaming live HD video — click for low-power snapshots"
                                    : "Using 2.5s snapshots — click for live video"
                            }
                            className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold transition active:scale-95 ${
                                liveStreams
                                    ? "sentinel-nav-pill-active"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Radio className={`h-3.5 w-3.5 ${liveStreams ? "animate-pulse" : ""}`} />
                            <span className="hidden sm:inline">{liveStreams ? "Live" : "Eco"}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setGuestWifiOpen(true)}
                            title="Show Guest Wi-Fi QR Pass"
                            aria-label="Guest Wi-Fi QR Pass"
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-2.5 text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-95"
                        >
                            <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="hidden lg:inline">Guest Wi-Fi</span>
                        </button>
                        <button
                            type="button"
                            onClick={toggleBrowserFullscreen}
                            title="Toggle Fullscreen"
                            aria-label="Toggle Fullscreen"
                            className="inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <Maximize className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={toggleHideHeader}
                            title="Hide top bar for edge-to-edge tablet view"
                            aria-label="Hide top bar"
                            className="inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <ChevronUp className="h-4 w-4" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setManualDim(true)}
                            onContextMenu={(e) => {
                                e.preventDefault();
                                toggleAutoDim();
                            }}
                            title={`Dim display now (Night auto-dim is ${autoDimEnabled ? "ON" : "OFF"})`}
                            aria-label="Dim wall screen"
                            className="inline-flex h-[34px] w-[34px] cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <Moon className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={onExit}
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-95"
                        >
                            <Minimize2 className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Exit</span>
                        </button>
                    </div>
                </header>
            )}

            {/* Main Single-Screen Grid (edge-to-edge on iPad landscape, zero dead top/bottom bars) */}
            <div
                className={`grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto px-3 pb-3 lg:grid-cols-12 lg:overflow-hidden lg:gap-4 lg:px-4 lg:pb-4 ${
                    hideHeader ? "pt-[max(0.75rem,env(safe-area-inset-top))]" : "pt-3 lg:pt-4"
                }`}
            >
                {/* Left 8 Cols: 2x2 Themed Live Camera Wall with Package PiP & Unobstructed Footers */}
                <section className="grid min-h-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-8 lg:grid-rows-2">
                    {prioritizedCameras.map((cam) => {
                        const st = asState(cam);
                        const healthy = cam.health === "healthy";
                        const motion = Boolean(st.motion_detected);
                        const hasPkg = Boolean(st.has_package_camera);
                        const canMessage = resourceSupportsMessages(cam);
                        const activeLens: CameraLens = hasPkg ? (lensByCamId[cam.id] ?? "main") : "main";
                        const pipLens: CameraLens = activeLens === "package" ? "main" : "package";
                        const lcd = formatLcdSummary(readDoorbellLcd(cam));
                        const posterUrl = cameraSnapshotUrl(cam.id, activeLens);

                        return (
                            <div
                                key={cam.id}
                                className="sentinel-surface-card group flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-all hover:border-[var(--accent)]/60"
                            >
                                {/* Unobstructed Camera Viewport (labels live cleanly in footer below!) */}
                                <div className="relative aspect-video min-h-0 w-full flex-1 overflow-hidden bg-[var(--bg-terminal)] lg:aspect-auto">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setExpandedMuted(false);
                                            setExpandedCamId(cam.id);
                                        }}
                                        aria-label={`Open ${cam.name} full screen`}
                                        className="relative block h-full w-full cursor-pointer text-left focus:outline-none"
                                    >
                                        {liveStreams && !isDimmed ? (
                                            <>
                                                <img
                                                    src={posterUrl}
                                                    alt=""
                                                    aria-hidden="true"
                                                    loading="lazy"
                                                    decoding="async"
                                                    draggable={false}
                                                    className="absolute inset-0 h-full w-full object-cover"
                                                />
                                                <LiveCameraPlayer
                                                    key={`${cam.id}-${activeLens}`}
                                                    cameraId={cam.id}
                                                    lens={activeLens}
                                                    alt={`${cam.name} ${activeLens === "package" ? "package" : "live"} view`}
                                                    muted
                                                    fallbackQuality="mobile"
                                                    fit="cover"
                                                    autoPauseOffscreen
                                                />
                                            </>
                                        ) : (
                                            <SmoothCameraSnapshot
                                                cameraId={cam.id}
                                                lens={activeLens}
                                                alt={`${cam.name} ${activeLens === "package" ? "package" : "live"} view`}
                                                refreshIntervalMs={3000}
                                                aspectClassName="h-full w-full"
                                            />
                                        )}
                                    </button>

                                    {motion && (
                                        <span className="pointer-events-none absolute top-2.5 left-2.5 z-30 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-fg)] shadow">
                                            Motion
                                        </span>
                                    )}

                                    <div className="sentinel-canvas-hud pointer-events-none absolute top-2.5 right-2.5 z-30 flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-primary)] opacity-0 transition-opacity group-hover:opacity-100">
                                        <Maximize2 className="h-3.5 w-3.5" />
                                    </div>

                                    {/* Dual-Lens Package Camera PiP Thumbnail (1-tap Main ↔ Package Swap) */}
                                    {hasPkg && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                toggleCameraLens(cam.id);
                                            }}
                                            title={
                                                pipLens === "package"
                                                    ? "Tap to swap to Package Camera"
                                                    : "Tap to swap back to Main Camera"
                                            }
                                            aria-label={
                                                pipLens === "package"
                                                    ? `Swap ${cam.name} to Package Camera`
                                                    : `Swap ${cam.name} to Main Camera`
                                            }
                                            className="group/pip absolute right-2 bottom-2 z-30 w-[30%] min-w-[92px] max-w-[136px] cursor-pointer overflow-hidden rounded-xl border border-[var(--border-strong)]/85 bg-[var(--bg-surface-solid)] shadow-[var(--shadow-md)] transition-all duration-200 hover:scale-[1.04] hover:border-[var(--accent)] active:scale-[0.97]"
                                        >
                                            <SmoothCameraSnapshot
                                                cameraId={cam.id}
                                                lens={pipLens}
                                                alt={`${cam.name} ${pipLens === "package" ? "package" : "main"} lens preview`}
                                                refreshIntervalMs={3000}
                                                aspectClassName="aspect-[4/3]"
                                            />
                                            <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)]/95 px-2 py-0.5">
                                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-tight text-[var(--text-primary)]">
                                                    {pipLens === "package" ? (
                                                        <Package className="h-2.5 w-2.5 text-[var(--accent)]" />
                                                    ) : (
                                                        <Camera className="h-2.5 w-2.5 text-[var(--accent)]" />
                                                    )}
                                                    {pipLens === "package" ? "Pkg" : "Main"}
                                                </span>
                                                <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors group-hover/pip:bg-[var(--accent)] group-hover/pip:text-[var(--accent-fg)]">
                                                    <ArrowLeftRight className="h-2 w-2" />
                                                </span>
                                            </div>
                                        </button>
                                    )}
                                </div>

                                {/* Dedicated Themed Footer Bar (never blocked by video!) */}
                                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-3 py-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setExpandedMuted(false);
                                            setExpandedCamId(cam.id);
                                        }}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus:outline-none"
                                    >
                                        <span
                                            className={`h-2 w-2 shrink-0 rounded-full ${
                                                healthy
                                                    ? "bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]"
                                                    : "bg-[var(--status-err)]"
                                            }`}
                                        />
                                        <div className="min-w-0">
                                            <div className="truncate text-[13.5px] font-semibold leading-tight tracking-tight text-[var(--text-primary)]">
                                                {cam.name}
                                            </div>
                                            {hasPkg && activeLens === "package" ? (
                                                <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--accent)]">
                                                    <Package className="h-2.5 w-2.5" />
                                                    Package Camera
                                                </div>
                                            ) : (
                                                lcd && (
                                                    <div className="flex items-center gap-1 truncate text-[11px] font-medium text-[var(--text-muted)]">
                                                        <MessageSquare className="h-2.5 w-2.5 shrink-0 text-[var(--accent)]" />
                                                        <span className="truncate">{lcd}</span>
                                                    </div>
                                                )
                                            )}
                                        </div>
                                    </button>

                                    {canMessage && (
                                        <button
                                            type="button"
                                            onClick={() => setMessageSheet({ open: true, targetId: cam.id })}
                                            aria-label={`Message on ${cam.name}`}
                                            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                                        >
                                            <MessageSquare className="h-3 w-3 text-[var(--accent)]" />
                                            <span>Message</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </section>

                {/* Right 4 Cols: Quick Jump + Scenes + Climate + Lights + Devices + Recent Activity + Night Dim */}
                <aside className="flex min-h-0 flex-col gap-3 lg:col-span-4 lg:overflow-y-auto">
                    {/* 1-Tap Quick Jump Navigation Dock */}
                    <div className="sentinel-surface-card grid grid-cols-4 gap-1.5 rounded-[22px] p-2.5">
                        {(
                            [
                                { path: "/", label: "Home", Icon: Home },
                                { path: "/security", label: "Cameras", Icon: Camera },
                                { path: "/lights", label: "Lights", Icon: Lightbulb },
                                { path: "/climate", label: "Climate", Icon: Thermometer },
                                { path: "/appliances", label: "Devices", Icon: Plug },
                                { path: "/automations", label: "Rules", Icon: Sparkles },
                                { path: "/house", label: "House", Icon: Wrench },
                                { path: "/network", label: "Network", Icon: Network },
                            ] as const
                        ).map(({ path, label, Icon }) => (
                            <button
                                key={path}
                                type="button"
                                onClick={() => jumpTo(path)}
                                className="flex min-h-[50px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl bg-[var(--bg-subtle)]/75 px-1.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                            >
                                <Icon className="h-4 w-4 text-[var(--accent)]" />
                                <span className="truncate">{label}</span>
                            </button>
                        ))}
                    </div>

                    {/* Whole-Home Scenes */}
                    <div className="sentinel-surface-card grid grid-cols-2 gap-2 rounded-[22px] p-3">
                        {(
                            [
                                { id: "morning", label: "Morning", Icon: Sun },
                                { id: "cozy", label: "Cozy", Icon: Flame },
                                { id: "goodnight", label: "Goodnight", Icon: MoonStar },
                                { id: "away", label: "Away", Icon: Plane },
                            ] as const
                        ).map(({ id, label, Icon }) => (
                            <button
                                key={id}
                                type="button"
                                disabled={sceneBusy !== null}
                                onClick={() => void runScene(id)}
                                className={`flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-2xl text-[13.5px] font-semibold transition active:scale-[0.97] ${
                                    sceneBusy === id
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                }`}
                            >
                                <Icon className="h-4 w-4 text-[var(--accent)]" />
                                {label}
                            </button>
                        ))}
                    </div>

                    {/* Climate Controls (header & thermostat names jump straight to /climate) */}
                    {thermostats.length > 0 && (
                        <div className="sentinel-surface-card space-y-2.5 rounded-[22px] p-3.5">
                            <button
                                type="button"
                                onClick={() => jumpTo("/climate")}
                                className="group flex w-full cursor-pointer items-center justify-between text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Climate
                                </span>
                                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium normal-case tracking-normal text-[var(--text-muted)] group-hover:text-[var(--accent)]">
                                    Open
                                    <ChevronRight className="h-3.5 w-3.5" />
                                </span>
                            </button>
                            {thermostats.map((t) => {
                                const st = asState(t);
                                const curF = asNum(st.current_temp_f);
                                const humidity = asNum(st.humidity_pct);
                                const hvacAction =
                                    typeof st.hvac_action === "string" && st.hvac_action !== "idle"
                                        ? st.hvac_action
                                        : null;
                                const targetF = Math.round(asNum(st.target_temp_f) ?? curF ?? 70);
                                return (
                                    <div
                                        key={t.id}
                                        className="flex items-center justify-between gap-2 rounded-2xl bg-[var(--bg-subtle)]/65 px-3.5 py-2.5"
                                    >
                                        <button
                                            type="button"
                                            onClick={() => jumpTo("/climate")}
                                            className="min-w-0 flex-1 cursor-pointer text-left transition hover:opacity-85"
                                        >
                                            <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                {t.name}
                                            </div>
                                            <div className="flex items-center gap-2 font-mono text-[12px] text-[var(--text-muted)]">
                                                <span>
                                                    Now {curF !== null ? `${curF.toFixed(1)}°` : "--°"}
                                                </span>
                                                {humidity !== null && (
                                                    <span className="inline-flex items-center gap-0.5">
                                                        <Droplets className="h-3 w-3 text-[var(--status-info)]" />
                                                        {Math.round(humidity)}%
                                                    </span>
                                                )}
                                                {hvacAction && (
                                                    <span className="capitalize text-[var(--accent)]">
                                                        {hvacAction}
                                                    </span>
                                                )}
                                            </div>
                                        </button>
                                        <div className="inline-flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                aria-label={`Lower ${t.name}`}
                                                onClick={() =>
                                                    cmdMut.mutate({
                                                        command_name: "climate.set_target_temperature",
                                                        resource_id: t.id,
                                                        input: { target_temp_f: Math.max(55, targetF - 1) },
                                                    })
                                                }
                                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] shadow-sm active:scale-95"
                                            >
                                                <Minus className="h-4 w-4" />
                                            </button>
                                            <span className="min-w-[42px] text-center font-mono text-[16px] font-bold text-[var(--accent)]">
                                                {targetF}°
                                            </span>
                                            <button
                                                type="button"
                                                aria-label={`Raise ${t.name}`}
                                                onClick={() =>
                                                    cmdMut.mutate({
                                                        command_name: "climate.set_target_temperature",
                                                        resource_id: t.id,
                                                        input: { target_temp_f: Math.min(82, targetF + 1) },
                                                    })
                                                }
                                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] shadow-sm active:scale-95"
                                            >
                                                <Plus className="h-4 w-4" />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    {/* Quick Lights (clicking header or any light name opens /lights!) */}
                    {lightControls.length > 0 && (
                        <div className="sentinel-surface-card space-y-2 rounded-[22px] p-3.5">
                            <button
                                type="button"
                                onClick={() => jumpTo("/lights")}
                                className="group flex w-full cursor-pointer items-center justify-between text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Lightbulb className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Lights
                                    {lightsOnCount > 0 && (
                                        <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10.5px] font-semibold normal-case text-[var(--accent)]">
                                            {lightsOnCount} on
                                        </span>
                                    )}
                                </span>
                                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium normal-case tracking-normal text-[var(--text-muted)] group-hover:text-[var(--accent)]">
                                    All Lights
                                    <ChevronRight className="h-3.5 w-3.5" />
                                </span>
                            </button>
                            <div className="space-y-1.5">
                                {lightControls.map((lt) => {
                                    const st = asState(lt);
                                    const isGroup = (lt.kind as string) === "light_group";
                                    const reachable = isGroup
                                        ? isLightGroupReachable(lt, lights)
                                        : isLightReachable(lt);
                                    const isOn = reachable && Boolean(st.on);
                                    const bri = asNum(st.brightness);
                                    const isFocusedRoom =
                                        activeRoomContext &&
                                        lt.name.toLowerCase() === activeRoomContext.toLowerCase();
                                    return (
                                        <div
                                            key={lt.id}
                                            className={`flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 ${
                                                isFocusedRoom
                                                    ? "border border-[var(--accent)]/45 bg-[var(--accent-soft)]/25"
                                                    : !reachable
                                                      ? "bg-[var(--bg-subtle)]/40 opacity-75"
                                                      : "bg-[var(--bg-subtle)]/65"
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => jumpTo("/lights")}
                                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left transition hover:text-[var(--accent)]"
                                            >
                                                <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                    {lt.name}
                                                </span>
                                                {!reachable ? (
                                                    <span className="shrink-0 rounded-full bg-[var(--status-warn-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warn)]">
                                                        Offline
                                                    </span>
                                                ) : (
                                                    isOn &&
                                                    bri !== null && (
                                                        <span className="shrink-0 font-mono text-[11px] text-[var(--accent)]">
                                                            {Math.round(bri)}%
                                                        </span>
                                                    )
                                                )}
                                            </button>
                                            <IosSwitch
                                                size="sm"
                                                checked={isOn}
                                                disabled={!reachable}
                                                ariaLabel={`Toggle ${lt.name}`}
                                                onChange={(next) => {
                                                    if (!reachable) return;
                                                    cmdMut.mutate({
                                                        command_name: "switch.set_state",
                                                        resource_id: lt.id,
                                                        input: { on: next },
                                                    });
                                                }}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Appliances & Smart Plugs */}
                    {appliancesAndPlugs.length > 0 && (
                        <div className="sentinel-surface-card space-y-2 rounded-[22px] p-3.5">
                            <button
                                type="button"
                                onClick={() => jumpTo("/appliances")}
                                className="group flex w-full cursor-pointer items-center justify-between text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Plug className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Devices &amp; Plugs
                                </span>
                                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium normal-case tracking-normal text-[var(--text-muted)] group-hover:text-[var(--accent)]">
                                    Open
                                    <ChevronRight className="h-3.5 w-3.5" />
                                </span>
                            </button>
                            <div className="space-y-1.5">
                                {appliancesAndPlugs.map((dev) => {
                                    const st = asState(dev);
                                    const isOn = Boolean(st.on ?? st.power ?? st.running);
                                    const isSwitchable =
                                        (dev.kind as string) === "outlet" ||
                                        (dev.kind as string) === "switch" ||
                                        typeof st.on === "boolean";
                                    const watts = asNum(st.power_w);
                                    return (
                                        <div
                                            key={dev.id}
                                            className="flex items-center justify-between gap-2 rounded-2xl bg-[var(--bg-subtle)]/65 px-3.5 py-2.5"
                                        >
                                            <button
                                                type="button"
                                                onClick={() => jumpTo("/appliances")}
                                                className="min-w-0 flex-1 cursor-pointer text-left transition hover:text-[var(--accent)]"
                                            >
                                                <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                    {dev.name}
                                                </div>
                                                {watts !== null && watts > 0 && (
                                                    <div className="font-mono text-[11px] text-[var(--text-muted)]">
                                                        {watts.toFixed(0)} W
                                                    </div>
                                                )}
                                            </button>
                                            {isSwitchable ? (
                                                <IosSwitch
                                                    size="sm"
                                                    checked={isOn}
                                                    ariaLabel={`Toggle ${dev.name}`}
                                                    onChange={(next) =>
                                                        cmdMut.mutate({
                                                            command_name: "switch.set_state",
                                                            resource_id: dev.id,
                                                            input: { on: next },
                                                        })
                                                    }
                                                />
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => jumpTo("/appliances")}
                                                    className="cursor-pointer rounded-full bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]"
                                                >
                                                    {isOn ? "Running" : "Idle"}
                                                </button>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Recent Camera & Doorbell Activity */}
                    {recentCameraActivity.length > 0 && (
                        <div className="sentinel-surface-card space-y-2 rounded-[22px] p-3.5">
                            <button
                                type="button"
                                onClick={() => jumpTo("/security")}
                                className="group flex w-full cursor-pointer items-center justify-between text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Bell className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Recent Activity
                                </span>
                                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium normal-case tracking-normal text-[var(--text-muted)] group-hover:text-[var(--accent)]">
                                    Cameras
                                    <ChevronRight className="h-3.5 w-3.5" />
                                </span>
                            </button>
                            <div className="space-y-1.5">
                                {recentCameraActivity.map((item) => (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onClick={() => jumpTo("/security")}
                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-2xl bg-[var(--bg-subtle)]/55 px-3 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                                    >
                                        <div className="min-w-0">
                                            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                {item.title}
                                            </div>
                                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                                {item.camera}
                                            </div>
                                        </div>
                                        <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                                            {formatShortAge(item.timestamp, now.getTime())}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Night Auto-Dim Setting */}
                    <div className="sentinel-surface-card flex items-center justify-between gap-2 rounded-[20px] px-4 py-3">
                        <div className="min-w-0">
                            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                Night Auto-Dim
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                Soft bedside clock 10 PM – 6:30 AM
                            </div>
                        </div>
                        <IosSwitch
                            size="sm"
                            checked={autoDimEnabled}
                            onChange={() => toggleAutoDim()}
                            ariaLabel="Toggle automatic nighttime dimming"
                        />
                    </div>
                </aside>
            </div>

            {/* In-Wall Full-Screen Live Camera View */}
            {expandedCam && (
                <div className="fixed inset-0 z-[80] flex h-[var(--app-height)] w-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
                    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/92 px-4 pt-[max(0.65rem,env(safe-area-inset-top))] pb-2.5 backdrop-blur-xl">
                        <div className="flex min-w-0 items-center gap-2.5">
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--status-ok)] shadow-[0_0_8px_var(--status-ok)]" />
                            <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="truncate text-[17px] font-semibold leading-tight text-[var(--text-primary)]">
                                        {expandedCam.name}
                                    </span>
                                    {spotlight && (
                                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--accent-fg)] shadow-sm">
                                            <Bell className="h-3 w-3" />
                                            <span>
                                                {spotlight.reason} · {spotlightSecLeft}s
                                            </span>
                                        </span>
                                    )}
                                </div>
                                {expandedHasPkg && expandedLens === "package" && (
                                    <div className="text-[11.5px] font-medium text-[var(--accent)]">
                                        Package Camera
                                    </div>
                                )}
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            {spotlight && (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const porch = lights.filter((l) =>
                                                /porch|front|entry|outside|exterior|driveway|flood|garage/i.test(
                                                    l.name,
                                                ),
                                            );
                                            const targets = porch.length > 0 ? porch : lights.slice(0, 2);
                                            void Promise.allSettled(
                                                targets.map((l) =>
                                                    api.executeCommand({
                                                        resource_id: l.id,
                                                        command_name: "switch.set_state",
                                                        input: { on: true },
                                                    }),
                                                ),
                                            ).then(() => toast.ok("Porch lights turned on"));
                                        }}
                                        className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] px-3.5 text-[12.5px] font-semibold text-[var(--status-warn)] transition hover:brightness-110 active:scale-95"
                                    >
                                        <Lightbulb className="h-4 w-4" />
                                        <span className="hidden sm:inline">Porch Lights</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setSpotlight(null)}
                                        className="inline-flex h-10 cursor-pointer items-center rounded-full border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-3.5 text-[12.5px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] active:scale-95"
                                    >
                                        Keep Open
                                    </button>
                                </>
                            )}
                            {resourceSupportsMessages(expandedCam) && (
                                <button
                                    type="button"
                                    onClick={() => setMessageSheet({ open: true, targetId: expandedCam.id })}
                                    className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                                >
                                    <MessageSquare className="h-4 w-4 text-[var(--accent)]" />
                                    <span>Message</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setExpandedMuted((m) => !m)}
                                aria-label={expandedMuted ? "Unmute camera audio" : "Mute camera audio"}
                                className={`flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border transition active:scale-95 ${
                                    expandedMuted
                                        ? "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        : "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                }`}
                            >
                                {expandedMuted ? (
                                    <VolumeX className="h-5 w-5" />
                                ) : (
                                    <Volume2 className="h-5 w-5" />
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setSpotlight(null);
                                    setExpandedCamId(null);
                                }}
                                aria-label="Return to quad wall view"
                                className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <X className="h-5 w-5" />
                            </button>
                        </div>
                    </div>
                    <div className="relative min-h-0 flex-1 overflow-hidden bg-[var(--bg-terminal)]">
                        <img
                            src={cameraSnapshotUrl(expandedCam.id, expandedLens)}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className="h-full w-full object-contain"
                        />
                        <LiveCameraPlayer
                            key={`${expandedCam.id}-${expandedLens}`}
                            cameraId={expandedCam.id}
                            lens={expandedLens}
                            alt={`${expandedCam.name} ${expandedLens === "package" ? "package" : "live"} view`}
                            muted={expandedMuted}
                            fallbackQuality="hd"
                        />
                        {expandedHasPkg && (
                            <button
                                type="button"
                                onClick={() => toggleCameraLens(expandedCam.id)}
                                title={
                                    expandedLens === "main"
                                        ? "Swap to Package Camera"
                                        : "Swap back to Main Camera"
                                }
                                aria-label={
                                    expandedLens === "main"
                                        ? `Swap ${expandedCam.name} to Package Camera`
                                        : `Swap ${expandedCam.name} to Main Camera`
                                }
                                className="group/pip absolute right-4 bottom-4 z-30 w-[164px] cursor-pointer overflow-hidden rounded-2xl border border-[var(--border-strong)]/85 bg-[var(--bg-surface-solid)] shadow-[var(--shadow-md)] transition-all duration-200 hover:scale-[1.04] hover:border-[var(--accent)] active:scale-[0.97] sm:w-[196px]"
                            >
                                <SmoothCameraSnapshot
                                    cameraId={expandedCam.id}
                                    lens={expandedLens === "main" ? "package" : "main"}
                                    alt={`${expandedCam.name} alternate lens preview`}
                                    refreshIntervalMs={3000}
                                    aspectClassName="aspect-[4/3]"
                                />
                                <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)]/95 px-2.5 py-1.5">
                                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold tracking-tight text-[var(--text-primary)]">
                                        {expandedLens === "main" ? (
                                            <Package className="h-3 w-3 text-[var(--accent)]" />
                                        ) : (
                                            <Camera className="h-3 w-3 text-[var(--accent)]" />
                                        )}
                                        {expandedLens === "main" ? "Package" : "Main"}
                                    </span>
                                    <span className="flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors group-hover/pip:bg-[var(--accent)] group-hover/pip:text-[var(--accent-fg)]">
                                        <ArrowLeftRight className="h-2.5 w-2.5" />
                                    </span>
                                </div>
                            </button>
                        )}
                    </div>
                    {resourceSupportsMessages(expandedCam) && (
                        <div className="shrink-0 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/95 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
                            <QuickVoiceReplyStrip
                                cameraId={expandedCam.id}
                                cameraName={expandedCam.name}
                                compact
                            />
                        </div>
                    )}
                </div>
            )}

            {/* Ambient StandBy Clock, Weather, RSS Ticker & Quick Scenes Overlay (auto-yields to z-80 Spotlight!) */}
            {standbyMode && !expandedCam && !isDimmed && (
                <div
                    data-theme={isNightHours(now) ? "dark" : undefined}
                    className={`fixed inset-0 z-[76] flex flex-col justify-between px-6 py-8 sm:px-12 sm:py-10 ${
                        isNightHours(now)
                            ? "bg-black text-[var(--status-err)]"
                            : "bg-[radial-gradient(ellipse_at_top,rgba(255,255,255,0.06),transparent_60%),var(--bg-canvas)] text-[var(--text-primary)]"
                    }`}
                >
                    {/* Top Ambient Bar */}
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-[12.5px] font-medium opacity-75">
                            <span className="h-2 w-2 rounded-full bg-emerald-400" />
                            <span>Sentinel StandBy</span>
                            {autoSpotlight && (
                                <span className="hidden rounded-full border border-current/20 px-2 py-0.5 text-[10.5px] sm:inline">
                                    Auto-Spotlight Armed
                                </span>
                            )}
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={toggleStandbyMode}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-current/20 bg-white/5 px-3.5 text-[12px] font-semibold transition hover:bg-white/10"
                            >
                                <Camera className="h-3.5 w-3.5" />
                                <span>Wall Grid</span>
                            </button>
                            <button
                                type="button"
                                onClick={onExit}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-current/20 bg-white/5 px-3.5 text-[12px] font-semibold transition hover:bg-white/10"
                            >
                                <Minimize2 className="h-3.5 w-3.5" />
                                <span>Exit</span>
                            </button>
                        </div>
                    </div>

                    {/* Center Oversized StandBy Clock + Weather + Indoor Climate */}
                    <div className="mx-auto flex w-full max-w-4xl flex-col items-center justify-center gap-5 text-center">
                        <div className="font-mono text-[84px] font-extralight leading-none tracking-tight tabular-nums sm:text-[136px] lg:text-[168px]">
                            {clockText}
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-4 text-[18px] font-medium opacity-80 sm:text-[22px]">
                            <span>{dateText}</span>
                            {weatherData && (
                                <span className="inline-flex items-center gap-2">
                                    <WeatherIcon className="h-5 w-5 text-[var(--accent)]" />
                                    {weatherData.current.temperature}°{weatherLoc.unit}
                                </span>
                            )}
                            {thermostats[0] && asNum(asState(thermostats[0]).current_temp_f) !== null && (
                                <span className="inline-flex items-center gap-1.5">
                                    <Thermometer className="h-5 w-5 text-[var(--status-warn)]" />
                                    {Math.round(asNum(asState(thermostats[0]).current_temp_f) ?? 0)}°F inside
                                </span>
                            )}
                        </div>

                        {/* 1-Tap Unified Cross-Brand Scene Pills */}
                        {unifiedScenes.length > 0 && (
                            <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
                                {unifiedScenes.slice(0, 5).map((sc) => (
                                    <button
                                        key={sc.id}
                                        type="button"
                                        disabled={activateUnifiedMut.isPending}
                                        onClick={() => activateUnifiedMut.mutate(sc.id)}
                                        className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-current/20 bg-white/10 px-4 py-2 text-[13px] font-semibold transition hover:bg-white/15 active:scale-95"
                                    >
                                        <span
                                            className="h-2.5 w-2.5 rounded-full"
                                            style={{ backgroundColor: sc.color }}
                                        />
                                        <span>{sc.name}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Bottom Subtle Rotating RSS Headline Ticker */}
                    <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 rounded-2xl border border-current/15 bg-white/8 px-4 py-2.5">
                        {standbyHeadlines.length > 0 ? (
                            <button
                                type="button"
                                onClick={() => jumpTo("/reader")}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                            >
                                <Rss className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                <div className="min-w-0">
                                    <div className="truncate text-[13px] font-semibold">
                                        {standbyHeadlines[tickerIdx % standbyHeadlines.length]?.title}
                                    </div>
                                    <div className="truncate text-[11px] opacity-65">
                                        {standbyHeadlines[tickerIdx % standbyHeadlines.length]?.feed_title ??
                                            "RSS Reader"}{" "}
                                        · {(tickerIdx % standbyHeadlines.length) + 1} /{" "}
                                        {standbyHeadlines.length}
                                    </div>
                                </div>
                            </button>
                        ) : (
                            <div className="flex items-center gap-2 text-[12px] opacity-65">
                                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span>
                                    {orderedCameras.length} cameras watching · {lightsOnCount} lights on
                                </span>
                            </div>
                        )}
                        <button
                            type="button"
                            onClick={() => setManualDim(true)}
                            title="Night Dim"
                            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-current/15 bg-white/5 opacity-80 hover:opacity-100"
                        >
                            <Moon className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            )}

            {/* Low-Glare Night Clock Dim Overlay */}
            {isDimmed && (
                <button
                    type="button"
                    onClick={wakeScreen}
                    aria-label="Wake wall display"
                    className="fixed inset-0 z-[78] flex cursor-pointer flex-col items-center justify-center gap-3 bg-black/90 text-center transition-opacity duration-500"
                >
                    <div className="font-mono text-[68px] font-extralight leading-none tracking-tight tabular-nums text-[var(--text-primary)]/70 sm:text-[96px]">
                        {clockText}
                    </div>
                    <div className="text-[16px] font-medium text-[var(--text-muted)]/65">
                        {dateText}
                        {weatherData ? ` · ${weatherData.current.temperature}°${weatherLoc.unit}` : ""}
                    </div>
                    <div className="mt-4 text-[12px] tracking-wider uppercase text-[var(--text-muted)]/40">
                        Tap anywhere to wake
                    </div>
                </button>
            )}

            {/* Doorbell Message Sheet right over Wall Mode */}
            {doorbells.length > 0 && (
                <DoorbellMessageSheet
                    open={messageSheet.open}
                    onOpenChange={(open) => setMessageSheet((prev) => ({ ...prev, open }))}
                    doorbells={doorbells}
                    initialTargetId={messageSheet.targetId}
                    initialTab="screen"
                />
            )}

            {/* Weather Forecast Popover right over Wall Mode */}
            {weatherOpen && <WeatherPillPopover onClose={() => setWeatherOpen(false)} />}

            {/* Guest Wi-Fi QR Modal right over the Wall Tablet */}
            <GuestWifiPassModal open={guestWifiOpen} onOpenChange={setGuestWifiOpen} />
        </div>
    );
}
