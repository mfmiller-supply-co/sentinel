import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    ArrowLeft,
    Box,
    Cable,
    Compass,
    Cpu,
    Expand,
    Eye,
    Layers,
    Loader2,
    Map as MapIcon,
    MapPin,
    Minimize2,
    Moon,
    Radar,
    RotateCcw,
    Scissors,
    SlidersHorizontal,
    Sun,
    Target,
    Video,
    Wifi,
    X,
} from "lucide-react";
import { api, sentinelQueries } from "../api/client";
import { TwinDeviceInspectorCard } from "../components/house/TwinDeviceInspectorCard";
import { TwinDevicesDrawer } from "../components/house/TwinDevicesDrawer";
import { TwinInspectorDrawer } from "../components/house/TwinInspectorDrawer";
import {
    TwinViewport3D,
    type CameraFlyCommand,
    type TwinViewportDevicePin,
} from "../components/house/TwinViewport3D";
import {
    AMBIENT_COLOR_PRESETS,
    EMPTY_AMBIENT_LIGHTING_STATE,
    evaluateAmbientLightOn,
    loadTwinAmbientLighting,
    resolveEffectiveAmbientConfig,
    saveTwinAmbientLighting,
    type TwinAmbientLightingState,
} from "../components/house/twinAmbient";
import { computeLiveAtmosphere } from "../components/house/twinAtmosphere";
import {
    extractLiveCameraDetections,
    solveGroundHomography,
    type TwinCameraCalibrationPair,
    type TwinDetectionKind,
} from "../components/house/twinCameraPresence";
import type { TwinAmbientLightRenderItem } from "../components/house/twinEngine";
import {
    classifyNetworkRole,
    computeDevicePinFocusPose,
    defaultFovForResource,
    describeResourceLiveState,
    deviceAccentHex,
    extractSmartLightState,
    isCameraLikeResource,
    isLightResource,
    isSeasonalRuleActive,
    isWifiApResource,
    loadTwinDevicePins,
    loadTwinHouseAssetLinks,
    loadTwinSeasonalRules,
    saveTwinDevicePins,
    saveTwinHouseAssetLinks,
    saveTwinSeasonalRules,
    type TwinDevicePin,
    type TwinSeasonalRule,
} from "../components/house/twinDevices";
import { useLocalWeather } from "../hooks/useLocalWeather";
import {
    CURATED_CAMERA_PRESETS,
    WIRE_DOMAIN_META,
    buildingZUpToGltf,
    computePresetCameraPose,
    getRoomCenterGltf,
    getRoomSpanMeters,
    twinApi,
    type TwinCameraPreset,
    type TwinWireDomain,
} from "../components/house/twinTypes";
import { Button, EmptyState } from "../components/ui";
import { toast } from "../store/toastStore";

const FLOOR_ORDER = ["fl_site", "fl_framing", "fl_lower", "fl_main", "fl_exterior"];

const DEFAULT_WIRE_DOMAINS: Record<TwinWireDomain, boolean> = {
    electrical: true,
    plumbing: true,
    networking: true,
    environmental: true,
};

const TWIN_VIEW_PREFS_STORAGE_KEY = "sentinel.twin.view_prefs.v1";
const TWIN_VIEW_PREFS_API_KEY = "twin_view_prefs";

interface TwinViewPrefs {
    wallsCutaway: boolean;
    wiresEnabled: boolean;
    visibleWireDomains: Record<TwinWireDomain, boolean>;
    showViewsBar: boolean;
    showCameraFovs: boolean;
    showWifiCoverage: boolean;
    liveSkyEnabled: boolean;
    showOffSeasonDecor: boolean;
}

const DEFAULT_TWIN_VIEW_PREFS: TwinViewPrefs = {
    wallsCutaway: false,
    wiresEnabled: false,
    visibleWireDomains: DEFAULT_WIRE_DOMAINS,
    showViewsBar: true,
    showCameraFovs: true,
    showWifiCoverage: true,
    liveSkyEnabled: true,
    showOffSeasonDecor: false,
};

function sanitizeViewPrefs(raw: unknown): TwinViewPrefs {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_TWIN_VIEW_PREFS;
    const container =
        (raw as Record<string, unknown>).value &&
        typeof (raw as Record<string, unknown>).value === "object" &&
        !Array.isArray((raw as Record<string, unknown>).value)
            ? ((raw as Record<string, unknown>).value as Record<string, unknown>)
            : (raw as Record<string, unknown>);
    const rawDomains = container.visibleWireDomains as Record<string, unknown> | undefined;
    return {
        wallsCutaway:
            typeof container.wallsCutaway === "boolean"
                ? container.wallsCutaway
                : DEFAULT_TWIN_VIEW_PREFS.wallsCutaway,
        wiresEnabled:
            typeof container.wiresEnabled === "boolean"
                ? container.wiresEnabled
                : DEFAULT_TWIN_VIEW_PREFS.wiresEnabled,
        visibleWireDomains: {
            electrical:
                typeof rawDomains?.electrical === "boolean"
                    ? rawDomains.electrical
                    : DEFAULT_WIRE_DOMAINS.electrical,
            plumbing:
                typeof rawDomains?.plumbing === "boolean"
                    ? rawDomains.plumbing
                    : DEFAULT_WIRE_DOMAINS.plumbing,
            networking:
                typeof rawDomains?.networking === "boolean"
                    ? rawDomains.networking
                    : DEFAULT_WIRE_DOMAINS.networking,
            environmental:
                typeof rawDomains?.environmental === "boolean"
                    ? rawDomains.environmental
                    : DEFAULT_WIRE_DOMAINS.environmental,
        },
        showViewsBar:
            typeof container.showViewsBar === "boolean"
                ? container.showViewsBar
                : DEFAULT_TWIN_VIEW_PREFS.showViewsBar,
        showCameraFovs:
            typeof container.showCameraFovs === "boolean"
                ? container.showCameraFovs
                : DEFAULT_TWIN_VIEW_PREFS.showCameraFovs,
        showWifiCoverage:
            typeof container.showWifiCoverage === "boolean"
                ? container.showWifiCoverage
                : DEFAULT_TWIN_VIEW_PREFS.showWifiCoverage,
        liveSkyEnabled:
            typeof container.liveSkyEnabled === "boolean"
                ? container.liveSkyEnabled
                : DEFAULT_TWIN_VIEW_PREFS.liveSkyEnabled,
        showOffSeasonDecor:
            typeof container.showOffSeasonDecor === "boolean"
                ? container.showOffSeasonDecor
                : DEFAULT_TWIN_VIEW_PREFS.showOffSeasonDecor,
    };
}

function readLocalTwinViewPrefs(): TwinViewPrefs {
    if (typeof window === "undefined") return DEFAULT_TWIN_VIEW_PREFS;
    try {
        const raw = window.localStorage.getItem(TWIN_VIEW_PREFS_STORAGE_KEY);
        if (!raw) return DEFAULT_TWIN_VIEW_PREFS;
        return sanitizeViewPrefs(JSON.parse(raw));
    } catch {
        return DEFAULT_TWIN_VIEW_PREFS;
    }
}

export function HouseTwinPage() {
    const queryClient = useQueryClient();
    const [initialPrefs] = useState<TwinViewPrefs>(() => readLocalTwinViewPrefs());
    const [activeFloor, setActiveFloor] = useState<string>("all");
    const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
    const [wallsCutaway, setWallsCutaway] = useState(initialPrefs.wallsCutaway);
    const [wiresEnabled, setWiresEnabled] = useState(initialPrefs.wiresEnabled);
    const [visibleWireDomains, setVisibleWireDomains] = useState<Record<TwinWireDomain, boolean>>(
        initialPrefs.visibleWireDomains,
    );
    const [showViewsBar, setShowViewsBar] = useState(initialPrefs.showViewsBar);
    const [showDevicesDrawer, setShowDevicesDrawer] = useState(false);
    const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
    const [showCameraFovs, setShowCameraFovs] = useState(initialPrefs.showCameraFovs);
    const [showWifiCoverage, setShowWifiCoverage] = useState(initialPrefs.showWifiCoverage);
    const [liveSkyEnabled, setLiveSkyEnabled] = useState(initialPrefs.liveSkyEnabled);
    const [clockMinute, setClockMinute] = useState(() => Math.floor(Date.now() / 60_000));
    const [zenFullscreen, setZenFullscreen] = useState(false);
    const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
    const [selectedPinResourceId, setSelectedPinResourceId] = useState<string | null>(null);
    const [placingResourceId, setPlacingResourceId] = useState<string | null>(null);
    const [calibrationSession, setCalibrationSession] = useState<{
        resourceId: string;
        imagePoints: Array<[number, number]>;
        worldPoints: Array<[number, number, number]>;
    } | null>(null);
    const [simulatedDetections, setSimulatedDetections] = useState<
        Array<{
            id: string;
            resourceId: string;
            kind: TwinDetectionKind;
            imageUv?: [number, number];
            timestampMs: number;
        }>
    >([]);
    const [presenceNowMs, setPresenceNowMs] = useState(() => Date.now());
    const [pinsDraft, setPinsDraft] = useState<TwinDevicePin[] | null>(null);
    const [houseLinksDraft, setHouseLinksDraft] = useState<Record<string, string> | null>(null);
    const [seasonalRulesDraft, setSeasonalRulesDraft] = useState<Record<string, TwinSeasonalRule> | null>(
        null,
    );
    const [ambientDraft, setAmbientDraft] = useState<TwinAmbientLightingState | null>(null);
    const [showOffSeasonDecor, setShowOffSeasonDecor] = useState(initialPrefs.showOffSeasonDecor);
    const [loadProgress, setLoadProgress] = useState<{ loaded: number; total: number } | null>(null);
    const [viewLoadingLabel, setViewLoadingLabel] = useState<string | null>(null);
    const [cameraCommand, setCameraCommand] = useState<CameraFlyCommand | null>(null);
    const seqRef = useRef(0);
    const saveTimerRef = useRef<number | null>(null);
    const ambientSaveTimerRef = useRef<number | null>(null);
    const prefsSaveTimerRef = useRef<number | null>(null);
    const prefsHydratedRef = useRef(false);
    const viewLoadingTimerRef = useRef<number | null>(null);

    const beginViewTransition = useCallback((label: string, action: () => void) => {
        if (viewLoadingTimerRef.current !== null) {
            window.clearTimeout(viewLoadingTimerRef.current);
            viewLoadingTimerRef.current = null;
        }
        setViewLoadingLabel(label);
        window.requestAnimationFrame(() => {
            action();
            viewLoadingTimerRef.current = window.setTimeout(() => {
                setViewLoadingLabel(null);
                viewLoadingTimerRef.current = null;
            }, 650);
        });
    }, []);

    const handleViewSettled = useCallback(() => {
        if (viewLoadingTimerRef.current !== null) {
            window.clearTimeout(viewLoadingTimerRef.current);
            viewLoadingTimerRef.current = null;
        }
        viewLoadingTimerRef.current = window.setTimeout(() => {
            setViewLoadingLabel(null);
            viewLoadingTimerRef.current = null;
        }, 160);
    }, []);

    useEffect(() => {
        if (!zenFullscreen && !placingResourceId) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                if (placingResourceId) setPlacingResourceId(null);
                else setZenFullscreen(false);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [zenFullscreen, placingResourceId]);

    useEffect(() => {
        const id = window.setInterval(() => setClockMinute(Math.floor(Date.now() / 60_000)), 60_000);
        return () => window.clearInterval(id);
    }, []);

    useEffect(() => {
        return () => {
            if (saveTimerRef.current !== null) {
                window.clearTimeout(saveTimerRef.current);
            }
            if (ambientSaveTimerRef.current !== null) {
                window.clearTimeout(ambientSaveTimerRef.current);
            }
            if (prefsSaveTimerRef.current !== null) {
                window.clearTimeout(prefsSaveTimerRef.current);
            }
            if (viewLoadingTimerRef.current !== null) {
                window.clearTimeout(viewLoadingTimerRef.current);
            }
        };
    }, []);

    // Persist 3D overlay/layer toggles (FOV, Wi-Fi, Sky, Walls, Wires, Views) across refreshes & devices
    useEffect(() => {
        const next: TwinViewPrefs = {
            wallsCutaway,
            wiresEnabled,
            visibleWireDomains,
            showViewsBar,
            showCameraFovs,
            showWifiCoverage,
            liveSkyEnabled,
            showOffSeasonDecor,
        };
        try {
            window.localStorage.setItem(TWIN_VIEW_PREFS_STORAGE_KEY, JSON.stringify(next));
        } catch {
            // ignore storage quota errors
        }
        if (!prefsHydratedRef.current) {
            prefsHydratedRef.current = true;
            return;
        }
        if (prefsSaveTimerRef.current !== null) {
            window.clearTimeout(prefsSaveTimerRef.current);
        }
        prefsSaveTimerRef.current = window.setTimeout(() => {
            void api.putPreference(TWIN_VIEW_PREFS_API_KEY, next).catch(() => undefined);
        }, 450);
    }, [
        wallsCutaway,
        wiresEnabled,
        visibleWireDomains,
        showViewsBar,
        showCameraFovs,
        showWifiCoverage,
        liveSkyEnabled,
        showOffSeasonDecor,
    ]);

    const {
        data: manifest,
        isLoading: manifestLoading,
        error: manifestError,
    } = useQuery({
        queryKey: ["twin-manifest"],
        queryFn: twinApi.manifest,
        retry: false,
        staleTime: 60_000,
    });

    const { data: scene, isLoading: sceneLoading } = useQuery({
        queryKey: ["twin-scene", manifest?.release_id],
        queryFn: twinApi.scene,
        enabled: Boolean(manifest),
        staleTime: 60_000,
    });

    const { data: servicePagesRes } = useQuery({
        queryKey: ["twin-service-pages", manifest?.release_id],
        queryFn: twinApi.servicePages,
        enabled: Boolean(manifest),
        staleTime: 60_000,
    });

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: events = [] } = useQuery(sentinelQueries.events());
    const { data: houseAssets = [] } = useQuery({
        queryKey: ["house-assets"],
        queryFn: () => api.houseListAssets(),
        staleTime: 60_000,
        retry: false,
    });
    const { data: serverHouseLinks = {} } = useQuery({
        queryKey: ["twin-house-asset-links"],
        queryFn: loadTwinHouseAssetLinks,
        staleTime: 60_000,
    });
    const houseAssetLinks = houseLinksDraft ?? serverHouseLinks;
    const { data: serverSeasonalRules = {} } = useQuery({
        queryKey: ["twin-seasonal-rules"],
        queryFn: loadTwinSeasonalRules,
        staleTime: 60_000,
    });
    const seasonalRules = seasonalRulesDraft ?? serverSeasonalRules;
    const { data: serverAmbientState = EMPTY_AMBIENT_LIGHTING_STATE } = useQuery({
        queryKey: ["twin-ambient-lighting"],
        queryFn: loadTwinAmbientLighting,
        staleTime: 60_000,
    });
    const ambientState = ambientDraft ?? serverAmbientState;

    // One-time cross-device hydration if localStorage didn't already have saved view toggles
    useEffect(() => {
        try {
            if (window.localStorage.getItem(TWIN_VIEW_PREFS_STORAGE_KEY)) return;
        } catch {
            return;
        }
        let cancelled = false;
        void api
            .getPreference(TWIN_VIEW_PREFS_API_KEY)
            .then((raw) => {
                if (cancelled || !raw || typeof raw !== "object") return;
                const p = sanitizeViewPrefs(raw);
                setWallsCutaway(p.wallsCutaway);
                setWiresEnabled(p.wiresEnabled);
                setVisibleWireDomains(p.visibleWireDomains);
                setShowViewsBar(p.showViewsBar);
                setShowCameraFovs(p.showCameraFovs);
                setShowWifiCoverage(p.showWifiCoverage);
                setLiveSkyEnabled(p.liveSkyEnabled);
                setShowOffSeasonDecor(p.showOffSeasonDecor);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, []);

    const handleUpdateAmbientState = useCallback(
        (next: TwinAmbientLightingState) => {
            setAmbientDraft(next);
            queryClient.setQueryData(["twin-ambient-lighting"], next);
            if (ambientSaveTimerRef.current !== null) {
                window.clearTimeout(ambientSaveTimerRef.current);
            }
            ambientSaveTimerRef.current = window.setTimeout(() => {
                void saveTwinAmbientLighting(next).catch(() => {
                    toast.err("Could not save ambient lighting settings");
                });
            }, 350);
        },
        [queryClient],
    );

    const hiddenAssetIds = useMemo<ReadonlySet<string>>(() => {
        if (showOffSeasonDecor) return new Set<string>();
        const now = new Date(clockMinute * 60_000);
        const hidden = new Set<string>();
        for (const [assetId, rule] of Object.entries(seasonalRules)) {
            if (assetId === selectedAssetId) continue; // Keep visible while actively inspecting/editing
            if (!isSeasonalRuleActive(rule, now)) {
                hidden.add(assetId);
            }
        }
        return hidden;
    }, [seasonalRules, showOffSeasonDecor, clockMinute, selectedAssetId]);
    const { data: localWeather, location: weatherLoc, configured: weatherConfigured } = useLocalWeather();

    const weatherCode = localWeather?.current?.weatherCode;
    const isDayHint = localWeather?.current?.isDay;
    const atmosphere = useMemo(
        () =>
            computeLiveAtmosphere({
                now: new Date(clockMinute * 60_000),
                latitude: weatherLoc.latitude,
                longitude: weatherLoc.longitude,
                locationConfigured: weatherConfigured,
                weatherCode,
                isDayHint,
            }),
        [clockMinute, weatherLoc.latitude, weatherLoc.longitude, weatherConfigured, weatherCode, isDayHint],
    );

    const { data: serverPins = [] } = useQuery({
        queryKey: ["twin-device-pins"],
        queryFn: loadTwinDevicePins,
        staleTime: 60_000,
    });

    const pins = pinsDraft ?? serverPins;

    const persistPins = useCallback(
        (nextPins: TwinDevicePin[], immediate = false) => {
            setPinsDraft(nextPins);
            queryClient.setQueryData(["twin-device-pins"], nextPins);
            if (saveTimerRef.current !== null) {
                window.clearTimeout(saveTimerRef.current);
                saveTimerRef.current = null;
            }
            const flush = () => {
                void saveTwinDevicePins(nextPins).catch(() => {
                    toast.err("Could not save 3D device placement");
                });
            };
            if (immediate) {
                flush();
            } else {
                saveTimerRef.current = window.setTimeout(flush, 350);
            }
        },
        [queryClient],
    );

    const resourcesById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);
    const pinsByResourceId = useMemo(() => new Map(pins.map((p) => [p.resourceId, p])), [pins]);
    const pinByAssetId = useMemo(() => {
        const m = new Map<string, TwinDevicePin>();
        for (const p of pins) {
            if (p.linkedAssetId) m.set(p.linkedAssetId, p);
        }
        return m;
    }, [pins]);

    const orderedFloors = useMemo(() => {
        if (!scene) return [];
        const byId = new Map(scene.floors.map((f) => [f.id, f]));
        const out = FLOOR_ORDER.map((id) => byId.get(id)).filter((f): f is NonNullable<typeof f> =>
            Boolean(f),
        );
        for (const f of scene.floors) {
            if (!FLOOR_ORDER.includes(f.id)) out.push(f);
        }
        return out;
    }, [scene]);

    const roomFloorById = useMemo(() => {
        const m = new Map<string, string>();
        for (const r of scene?.rooms ?? []) {
            m.set(r.id, r.parent_id ?? r.floor_id ?? "fl_main");
        }
        return m;
    }, [scene]);

    const roomsById = useMemo(() => new Map((scene?.rooms ?? []).map((r) => [r.id, r])), [scene]);

    const equipmentById = useMemo(() => {
        const m = new Map((scene?.equipment ?? []).map((e) => [e.asset.id, e]));
        return m;
    }, [scene]);

    const viewportDevicePins = useMemo<TwinViewportDevicePin[]>(() => {
        const out: TwinViewportDevicePin[] = [];
        for (const pin of pins) {
            const res = resourcesById.get(pin.resourceId);
            if (!res) continue;
            const netRole = classifyNetworkRole(res);
            const light = isLightResource(res);
            const lightState = light ? extractSmartLightState(res, resources) : null;
            const linkedEq = pin.linkedAssetId ? equipmentById.get(pin.linkedAssetId) : undefined;
            const resolvedPin: TwinDevicePin = linkedEq
                ? {
                      ...pin,
                      positionZUp: [
                          linkedEq.model.center_x,
                          linkedEq.model.center_y,
                          linkedEq.model.center_z,
                      ],
                      floorId:
                          (linkedEq.asset.room_id && roomFloorById.get(linkedEq.asset.room_id)) ||
                          pin.floorId,
                  }
                : pin;
            out.push({
                pin: resolvedPin,
                label: res.name,
                subtitle: describeResourceLiveState(res),
                accentHex: light && lightState?.isOn ? lightState.colorHex : deviceAccentHex(res),
                isCamera: isCameraLikeResource(res),
                isWifiAp: isWifiApResource(res),
                isLight: light,
                lightOn: lightState?.isOn,
                lightColorHex: lightState?.colorHex,
                lightBrightnessPct: lightState?.brightnessPct,
                mountStyle: resolvedPin.mountStyle ?? (netRole === "wall_ap" ? "wall" : "ceiling"),
                hasRealModel: Boolean(linkedEq),
            });
        }
        return out;
    }, [pins, resources, resourcesById, equipmentById, roomFloorById]);

    const resolvedCameraPins = useMemo(() => {
        const m = new Map<string, TwinDevicePin>();
        for (const vp of viewportDevicePins) {
            if (vp.isCamera) m.set(vp.pin.resourceId, vp.pin);
        }
        return m;
    }, [viewportDevicePins]);

    const latestEventMs = useMemo(() => {
        const ts = events[0]?.timestamp ? Date.parse(events[0].timestamp) : Number.NaN;
        return Number.isFinite(ts) ? ts : 0;
    }, [events]);
    const effectivePresenceNowMs = Math.max(presenceNowMs, latestEventMs);

    const liveDetections = useMemo(
        () =>
            extractLiveCameraDetections({
                events,
                resourcesById,
                resolvedCameraPins,
                nowMs: effectivePresenceNowMs,
                simulated: simulatedDetections,
            }),
        [events, resourcesById, resolvedCameraPins, effectivePresenceNowMs, simulatedDetections],
    );

    // Tick every 2s ONLY while active detections exist (so detections expire smoothly & GPU stays 0% idle otherwise)
    useEffect(() => {
        if (liveDetections.length === 0 && simulatedDetections.length === 0) return;
        const id = window.setInterval(() => setPresenceNowMs(Date.now()), 2000);
        return () => window.clearInterval(id);
    }, [liveDetections.length, simulatedDetections.length]);

    const handleSimulateDetection = useCallback((resourceId: string, kind: TwinDetectionKind) => {
        const now = Date.now();
        setPresenceNowMs(now);
        const uv: [number, number] =
            kind === "vehicle" ? [0.56, 0.72] : kind === "package" ? [0.48, 0.84] : [0.46, 0.74];
        setSimulatedDetections((prev) => [
            ...prev.filter((d) => !(d.resourceId === resourceId && d.kind === kind)),
            { id: `sim-${resourceId}-${kind}-${now}`, resourceId, kind, imageUv: uv, timestampMs: now },
        ]);
        toast.info(`Simulated ${kind} detection on 3D map`);
    }, []);

    const handleCalibrationPickPoint = useCallback(
        (posZUp: [number, number, number]) => {
            if (!calibrationSession) return;
            const nextWorld = [...calibrationSession.worldPoints, posZUp];
            if (nextWorld.length < 4) {
                setCalibrationSession({ ...calibrationSession, worldPoints: nextWorld });
                return;
            }
            const pairs: TwinCameraCalibrationPair[] = calibrationSession.imagePoints.map((uv, idx) => ({
                imageUv: uv,
                worldZUp: nextWorld[idx]!,
            }));
            const homography = solveGroundHomography(pairs);
            if (!homography) {
                toast.err("Could not solve calibration — pick 4 non-collinear ground corners");
                setCalibrationSession(null);
                return;
            }
            const nextPins = pins.map((p) =>
                p.resourceId === calibrationSession.resourceId
                    ? { ...p, groundCalibration: { pairs, homography } }
                    : p,
            );
            persistPins(nextPins, true);
            setSelectedPinResourceId(calibrationSession.resourceId);
            setCalibrationSession(null);
            toast.ok("Camera ground plane calibrated (4 landmarks saved)");
        },
        [calibrationSession, pins, persistPins],
    );

    const viewportAmbientLights = useMemo<TwinAmbientLightRenderItem[]>(() => {
        if (!scene) return [];
        const now = new Date(clockMinute * 60_000);
        const out: TwinAmbientLightRenderItem[] = [];
        for (const eq of scene.equipment) {
            // Skip assets already controlled by a linked smart light resource
            const linkedPin = pinByAssetId.get(eq.asset.id);
            if (linkedPin) {
                const linkedRes = resourcesById.get(linkedPin.resourceId);
                if (linkedRes && isLightResource(linkedRes)) continue;
            }
            const eff = resolveEffectiveAmbientConfig(eq.asset.id, ambientState);
            if (!eff) continue;
            const isOn = evaluateAmbientLightOn(eff.config, atmosphere, now);
            const presetMeta = AMBIENT_COLOR_PRESETS[eff.config.colorPreset];
            const colorHex = eff.config.colorPreset === "custom" ? eff.config.colorHex : presetMeta.hex;
            const floorId = (eq.asset.room_id && roomFloorById.get(eq.asset.room_id)) || "fl_exterior";
            out.push({
                assetId: eq.asset.id,
                positionZUp: [eq.model.center_x, eq.model.center_y, eq.model.center_z],
                sizeX: eq.model.size_x || 0.4,
                sizeY: eq.model.size_y || 0.4,
                sizeZ: eq.model.size_z || 0.4,
                floorId,
                isOn,
                colorHex,
                brightnessPct: eff.config.brightnessPct,
                festiveMulti: Boolean(presetMeta.festiveMulti),
            });
        }
        return out;
    }, [scene, clockMinute, pinByAssetId, resourcesById, ambientState, atmosphere, roomFloorById]);

    const activePresets = useMemo(() => {
        if (activeFloor === "all" || activeFloor === "fl_exterior" || activeFloor === "fl_site") {
            return CURATED_CAMERA_PRESETS.filter((p) => p.floorId === "all");
        }
        if (activeFloor === "fl_lower" || activeFloor === "fl_main") {
            return CURATED_CAMERA_PRESETS.filter((p) => p.floorId === activeFloor);
        }
        return CURATED_CAMERA_PRESETS.filter((p) => p.floorId === "all");
    }, [activeFloor]);

    const flyToPose = useCallback(
        (target: [number, number, number], position: [number, number, number], preserveAzimuth = false) => {
            seqRef.current += 1;
            setCameraCommand({ seq: seqRef.current, target, position, preserveAzimuth });
        },
        [],
    );

    const handleSelectRoom = useCallback(
        (roomId: string) => {
            const room = roomsById.get(roomId);
            if (!room) return;
            const center = getRoomCenterGltf(room);
            if (!center) return;
            const roomFloor = room.parent_id ?? room.floor_id ?? roomFloorById.get(room.id) ?? "fl_main";
            // If currently in exterior/All view (roof obscuring interiors), isolate the room's floor so you see inside!
            if (
                (roomFloor === "fl_lower" || roomFloor === "fl_main") &&
                (activeFloor === "all" || activeFloor === "fl_exterior" || activeFloor === "fl_site")
            ) {
                setActiveFloor(roomFloor);
            }
            const span = getRoomSpanMeters(room);
            const dist = Math.max(4.6, Math.min(11.5, span * 1.45));
            const yawRad = (-24 * Math.PI) / 180;
            const pitchRad = (42 * Math.PI) / 180;
            const [cx, cy, cz] = center;
            const pos: [number, number, number] = [
                cx + dist * Math.cos(pitchRad) * Math.sin(yawRad),
                cy + dist * Math.sin(pitchRad),
                cz + dist * Math.cos(pitchRad) * Math.cos(yawRad),
            ];
            setSelectedAssetId(null);
            setSelectedPinResourceId(null);
            setMobileControlsOpen(false);
            if (typeof window !== "undefined" && window.innerWidth < 768) {
                setShowDevicesDrawer(false);
            }
            flyToPose([cx, cy, cz], pos, true);
        },
        [roomsById, roomFloorById, activeFloor, flyToPose],
    );

    const handleLinkHouseAsset = useCallback(
        (twinAssetId: string, houseAssetId: string | null) => {
            const next: Record<string, string> = { ...houseAssetLinks };
            if (houseAssetId) {
                next[twinAssetId] = houseAssetId;
            } else {
                next[twinAssetId] = "__none__";
            }
            setHouseLinksDraft(next);
            queryClient.setQueryData(["twin-house-asset-links"], next);
            void saveTwinHouseAssetLinks(next)
                .then(() => {
                    const ha = houseAssetId ? houseAssets.find((h) => h.id === houseAssetId) : null;
                    if (ha) toast.ok(`Linked to service item "${ha.name}"`);
                    else toast.info("Unlinked House Registry service item");
                })
                .catch(() => {
                    toast.err("Could not save House Registry link");
                });
        },
        [houseAssetLinks, houseAssets, queryClient],
    );

    const handleSetSeasonalRule = useCallback(
        (twinAssetId: string, rule: TwinSeasonalRule | null) => {
            const next: Record<string, TwinSeasonalRule> = { ...seasonalRules };
            if (rule) {
                next[twinAssetId] = rule;
            } else {
                delete next[twinAssetId];
            }
            setSeasonalRulesDraft(next);
            queryClient.setQueryData(["twin-seasonal-rules"], next);
            void saveTwinSeasonalRules(next)
                .then(() => {
                    if (rule) {
                        const active = isSeasonalRuleActive(rule);
                        toast.ok(
                            active
                                ? "Seasonal tag saved (visible now)"
                                : "Seasonal tag saved (will auto-hide off-season)",
                        );
                    } else {
                        toast.info("Cleared seasonal tag (always visible)");
                    }
                })
                .catch(() => {
                    toast.err("Could not save seasonal tag");
                });
        },
        [seasonalRules, queryClient],
    );

    const handleSelectPreset = useCallback(
        (preset: TwinCameraPreset) => {
            const pose = computePresetCameraPose(preset);
            beginViewTransition(`Loading ${preset.label}…`, () => {
                setViewMode("3d");
                if (preset.floorId === "fl_lower" || preset.floorId === "fl_main") {
                    setActiveFloor(preset.floorId);
                } else if (activeFloor !== "all" && activeFloor !== "fl_exterior") {
                    setActiveFloor("all");
                }
                flyToPose(pose.target, pose.position);
            });
        },
        [activeFloor, flyToPose, beginViewTransition],
    );

    const handleFocusEquipment = useCallback(
        (assetId: string) => {
            const item = equipmentById.get(assetId);
            if (!item) return;
            const eqFloor = (item.asset.room_id && roomFloorById.get(item.asset.room_id)) || null;
            if (eqFloor && activeFloor !== "all" && activeFloor !== eqFloor) {
                setActiveFloor(eqFloor);
            }
            const [tx, ty, tz] = buildingZUpToGltf(
                item.model.center_x,
                item.model.center_y,
                item.model.center_z,
            );
            const span = Math.max(item.model.size_x, item.model.size_y, item.model.size_z, 0.8);
            const dist = Math.max(2.4, Math.min(8.5, span * 2.8));
            const yawRad = (((item.model.yaw_deg ?? 0) + 35) * Math.PI) / 180;
            const pitchRad = (28 * Math.PI) / 180;
            const pos: [number, number, number] = [
                tx + dist * Math.cos(pitchRad) * Math.sin(yawRad),
                ty + dist * Math.sin(pitchRad) + 0.35,
                tz + dist * Math.cos(pitchRad) * Math.cos(yawRad),
            ];
            setViewMode("3d");
            flyToPose([tx, ty, tz], pos);
        },
        [equipmentById, roomFloorById, activeFloor, flyToPose],
    );

    const handleSelectFloor = (floorId: string) => {
        const floorLabel =
            floorId === "all" ? "Full House" : (orderedFloors.find((f) => f.id === floorId)?.name ?? "View");
        beginViewTransition(`Loading ${floorLabel}…`, () => {
            setActiveFloor(floorId);
            if (floorId === "all" || floorId === "fl_exterior" || floorId === "fl_site") {
                const front = CURATED_CAMERA_PRESETS[0];
                if (front) {
                    const pose = computePresetCameraPose(front);
                    flyToPose(pose.target, pose.position);
                }
            } else if (floorId === "fl_lower") {
                flyToPose([13.1, 1.3, -4.5], [13.1, 15.5, 11.5]);
            } else if (floorId === "fl_main") {
                flyToPose([13.1, 4.2, -4.5], [13.1, 18.5, 11.5]);
            } else if (floorId === "fl_framing") {
                flyToPose([13.1, 3.2, -4.5], [2.5, 13.0, 21.0]);
            }
        });
    };

    const handleSwitchViewMode = (nextMode: "3d" | "2d") => {
        if (nextMode === viewMode) return;
        beginViewTransition(nextMode === "2d" ? "Loading 2D Floor Plan…" : "Loading 3D View…", () => {
            setViewMode(nextMode);
        });
    };

    const handleSelectPin = useCallback(
        (resourceId: string | null) => {
            setSelectedPinResourceId(resourceId);
            if (resourceId) {
                setSelectedAssetId(null);
                setMobileControlsOpen(false);
                if (typeof window !== "undefined" && window.innerWidth < 768) {
                    setShowDevicesDrawer(false);
                }
                const pin = pinsByResourceId.get(resourceId);
                if (pin) {
                    const linkedEq = pin.linkedAssetId ? equipmentById.get(pin.linkedAssetId) : undefined;
                    const resolvedPin: TwinDevicePin = linkedEq
                        ? {
                              ...pin,
                              positionZUp: [
                                  linkedEq.model.center_x,
                                  linkedEq.model.center_y,
                                  linkedEq.model.center_z,
                              ],
                          }
                        : pin;
                    const pose = computeDevicePinFocusPose(resolvedPin);
                    setViewMode("3d");
                    flyToPose(pose.target, pose.position);
                }
            }
        },
        [pinsByResourceId, equipmentById, flyToPose],
    );

    const handleSelectAsset = useCallback(
        (assetId: string | null, forceSpecs = false) => {
            if (!assetId) {
                setSelectedAssetId(null);
                return;
            }
            // If this real 3D model is already linked to a live smart-home resource, open its Live View directly!
            const linkedPin = !forceSpecs ? pinByAssetId.get(assetId) : undefined;
            if (linkedPin && resourcesById.has(linkedPin.resourceId)) {
                handleSelectPin(linkedPin.resourceId);
                return;
            }
            setSelectedAssetId(assetId);
            setSelectedPinResourceId(null);
            setMobileControlsOpen(false);
            if (typeof window !== "undefined" && window.innerWidth < 768) {
                setShowDevicesDrawer(false);
            }
        },
        [pinByAssetId, resourcesById, handleSelectPin],
    );

    const handlePlaceAtPoint = useCallback(
        (positionZUp: [number, number, number], autoYawDeg: number, floorId: string, hitAssetId?: string) => {
            if (!placingResourceId) return;
            const res = resourcesById.get(placingResourceId);
            if (!res) {
                setPlacingResourceId(null);
                return;
            }
            const linkedEq = hitAssetId ? equipmentById.get(hitAssetId) : undefined;
            const finalPos: [number, number, number] = linkedEq
                ? [linkedEq.model.center_x, linkedEq.model.center_y, linkedEq.model.center_z]
                : positionZUp;
            const finalFloor =
                (linkedEq?.asset.room_id && roomFloorById.get(linkedEq.asset.room_id)) || floorId;
            const finalYaw =
                linkedEq && typeof linkedEq.model.yaw_deg === "number" && linkedEq.model.yaw_deg !== 0
                    ? Math.round(((linkedEq.model.yaw_deg % 360) + 360) % 360)
                    : autoYawDeg;

            const existing = pinsByResourceId.get(placingResourceId);
            const defaults = defaultFovForResource(res);
            const nextPin: TwinDevicePin = existing
                ? {
                      ...existing,
                      positionZUp: finalPos,
                      floorId: finalFloor,
                      yawDeg: finalYaw,
                      linkedAssetId: linkedEq ? linkedEq.asset.id : undefined,
                  }
                : {
                      resourceId: res.id,
                      positionZUp: finalPos,
                      floorId: finalFloor,
                      yawDeg: finalYaw,
                      pitchDeg: defaults.pitchDeg,
                      hfovDeg: defaults.hfovDeg,
                      vfovDeg: defaults.vfovDeg,
                      rangeM: defaults.rangeM,
                      showFov: true,
                      mountStyle: defaults.mountStyle,
                      wifiBand: defaults.wifiBand,
                      linkedAssetId: linkedEq ? linkedEq.asset.id : undefined,
                  };
            // Ensure a 3D model is linked to at most one live resource at a time
            const cleanedPins = pins.filter(
                (p) => p.resourceId !== res.id && (!linkedEq || p.linkedAssetId !== linkedEq.asset.id),
            );
            const nextPins = [...cleanedPins, nextPin];
            persistPins(nextPins, true);
            setPlacingResourceId(null);
            setSelectedAssetId(null);
            setSelectedPinResourceId(res.id);
            if (linkedEq) {
                toast.ok(`Linked ${res.name} to 3D model "${linkedEq.asset.name}"`);
            } else {
                toast.ok(`Placed ${res.name} on 3D House`);
            }
        },
        [placingResourceId, resourcesById, equipmentById, roomFloorById, pinsByResourceId, pins, persistPins],
    );

    const handleLinkAssetToResource = useCallback(
        (assetId: string, resourceId: string | null) => {
            const eq = equipmentById.get(assetId);
            if (!eq) return;
            if (!resourceId) {
                const nextPins = pins.filter((p) => p.linkedAssetId !== assetId);
                persistPins(nextPins, true);
                toast.info(`Unlinked live device from ${eq.asset.name}`);
                return;
            }
            const res = resourcesById.get(resourceId);
            if (!res) return;
            const existing = pinsByResourceId.get(resourceId);
            const defaults = defaultFovForResource(res);
            const posZUp: [number, number, number] = [
                eq.model.center_x,
                eq.model.center_y,
                eq.model.center_z,
            ];
            const eqFloor = (eq.asset.room_id && roomFloorById.get(eq.asset.room_id)) || "fl_main";
            const yaw =
                typeof eq.model.yaw_deg === "number"
                    ? Math.round(((eq.model.yaw_deg % 360) + 360) % 360)
                    : 180;
            const nextPin: TwinDevicePin = existing
                ? {
                      ...existing,
                      positionZUp: posZUp,
                      floorId: eqFloor,
                      linkedAssetId: assetId,
                  }
                : {
                      resourceId: res.id,
                      positionZUp: posZUp,
                      floorId: eqFloor,
                      yawDeg: yaw,
                      pitchDeg: defaults.pitchDeg,
                      hfovDeg: defaults.hfovDeg,
                      vfovDeg: defaults.vfovDeg,
                      rangeM: defaults.rangeM,
                      showFov: true,
                      mountStyle: defaults.mountStyle,
                      wifiBand: defaults.wifiBand,
                      linkedAssetId: assetId,
                  };
            const nextPins = [
                ...pins.filter((p) => p.resourceId !== res.id && p.linkedAssetId !== assetId),
                nextPin,
            ];
            persistPins(nextPins, true);
            toast.ok(`Linked ${res.name} to ${eq.asset.name}`);
        },
        [equipmentById, resourcesById, pinsByResourceId, roomFloorById, pins, persistPins],
    );

    const handleUpdateSelectedPin = useCallback(
        (patch: Partial<TwinDevicePin>) => {
            if (!selectedPinResourceId) return;
            const nextPins = pins.map((p) =>
                p.resourceId === selectedPinResourceId ? { ...p, ...patch } : p,
            );
            persistPins(nextPins, false);
        },
        [selectedPinResourceId, pins, persistPins],
    );

    const handleRemoveSelectedPin = useCallback(() => {
        if (!selectedPinResourceId) return;
        const res = resourcesById.get(selectedPinResourceId);
        const nextPins = pins.filter((p) => p.resourceId !== selectedPinResourceId);
        persistPins(nextPins, true);
        setSelectedPinResourceId(null);
        if (res) toast.info(`Removed ${res.name} pin`);
    }, [selectedPinResourceId, resourcesById, pins, persistPins]);

    const handleResetView = () => {
        setSelectedAssetId(null);
        setSelectedPinResourceId(null);
        setPlacingResourceId(null);
        setViewMode("3d");
        setActiveFloor("all");
        setWallsCutaway(false);
        const front = CURATED_CAMERA_PRESETS[0];
        if (front) {
            const pose = computePresetCameraPose(front);
            flyToPose(pose.target, pose.position);
        }
    };

    const toggleWireDomain = (domain: TwinWireDomain) => {
        setVisibleWireDomains((prev) => ({ ...prev, [domain]: !prev[domain] }));
    };

    const selectedItem = selectedAssetId ? (equipmentById.get(selectedAssetId) ?? null) : null;
    const selectedServicePage = selectedAssetId
        ? servicePagesRes?.service_pages?.[selectedAssetId]
        : undefined;
    const selectedPinResource = selectedPinResourceId
        ? (resourcesById.get(selectedPinResourceId) ?? null)
        : null;
    const selectedPin = selectedPinResourceId ? (pinsByResourceId.get(selectedPinResourceId) ?? null) : null;
    const selectedPinLinkedEq = selectedPin?.linkedAssetId
        ? (equipmentById.get(selectedPin.linkedAssetId) ?? null)
        : null;
    const placingResource = placingResourceId ? (resourcesById.get(placingResourceId) ?? null) : null;

    const isLoading = manifestLoading || (Boolean(manifest) && sceneLoading);
    const streamingDone = !loadProgress || loadProgress.loaded >= loadProgress.total;

    if (isLoading) {
        return (
            <div className="flex h-full min-h-[60vh] w-full items-center justify-center p-6">
                <div className="sentinel-glass-bar flex items-center gap-2.5 rounded-full px-4 py-2 text-xs font-medium text-[var(--text-primary)]">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
                    <span>Loading 3D Digital Twin…</span>
                </div>
            </div>
        );
    }

    if (manifestError || !manifest || !scene) {
        return (
            <div className="mx-auto max-w-xl px-4 py-12">
                <EmptyState
                    title="No 3D House Release Published Yet"
                    description="Push a .stwin runtime bundle from Sentinel Studio (Settings → Test & Push) to light up your interactive 3D Digital Twin."
                    action={
                        <Link to="/house">
                            <Button size="sm" variant="secondary">
                                <ArrowLeft className="h-3.5 w-3.5" />
                                Back to House Registry
                            </Button>
                        </Link>
                    }
                />
            </div>
        );
    }

    return (
        <div
            className={
                zenFullscreen
                    ? "fixed inset-0 z-[125] isolate flex h-[100dvh] w-screen flex-col overflow-hidden bg-[var(--bg-canvas)]"
                    : "relative isolate flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
            }
        >
            {/* Full-Bleed Three.js PBR Viewport */}
            <TwinViewport3D
                sceneData={scene}
                activeFloor={activeFloor}
                viewMode={viewMode}
                wallsCutaway={wallsCutaway}
                wiresEnabled={wiresEnabled}
                visibleWireDomains={visibleWireDomains}
                showViewsPins={showViewsBar}
                showCameraFovs={showCameraFovs}
                showWifiCoverage={showWifiCoverage}
                liveSkyEnabled={liveSkyEnabled}
                atmosphere={atmosphere}
                placementMode={Boolean(placingResourceId)}
                calibrationPickMode={Boolean(calibrationSession)}
                activePresets={activePresets}
                devicePins={viewportDevicePins}
                ambientLights={viewportAmbientLights}
                liveDetections={liveDetections}
                selectedAssetId={selectedAssetId}
                selectedPinResourceId={selectedPinResourceId}
                hiddenAssetIds={hiddenAssetIds}
                cameraCommand={cameraCommand}
                onSelectAsset={handleSelectAsset}
                onSelectPin={handleSelectPin}
                onSelectRoom={handleSelectRoom}
                onPlaceAtPoint={handlePlaceAtPoint}
                onCalibrationPickPoint={handleCalibrationPickPoint}
                onSelectPreset={handleSelectPreset}
                onLoadProgress={(loaded, total) => setLoadProgress({ loaded, total })}
                onViewSettled={handleViewSettled}
            />

            {/* COMPACT TOUCH & TABLET TOP HUD (< xl):
                - Phone (< md): ALL 6 floors visible at once + Layers button, plus Apple-Maps-style right quick rail (2D/3D, Reset, Fullscreen)
                - iPad (md..xl): Single clean row with House, Floors, 3D/2D, Devices, Reset, Layers */}
            <div
                className={`pointer-events-none absolute inset-x-2.5 z-20 flex items-center gap-1.5 sm:inset-x-3.5 xl:hidden ${
                    zenFullscreen ? "top-[max(0.6rem,env(safe-area-inset-top))]" : "top-2.5 md:top-3 md:pr-14"
                }`}
            >
                <Link
                    to="/house"
                    title="Back to House Registry"
                    aria-label="Back to House Registry"
                    className="sentinel-glass-bar pointer-events-auto hidden h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-[var(--text-secondary)] shadow-md transition active:scale-95 md:flex"
                >
                    <ArrowLeft className="h-4 w-4" />
                    <span className="text-xs font-semibold">House</span>
                </Link>

                <div
                    role="group"
                    aria-label="Floor isolation"
                    className="sentinel-glass-bar no-scrollbar pointer-events-auto flex h-10 min-w-0 flex-1 items-center justify-between gap-0.5 overflow-x-auto rounded-xl p-1 shadow-md md:h-11 md:flex-initial md:justify-start"
                >
                    <button
                        type="button"
                        onClick={() => handleSelectFloor("all")}
                        className={`inline-flex h-8 flex-1 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 text-[11.5px] font-semibold whitespace-nowrap transition md:h-9 md:flex-initial md:px-3 md:text-xs ${
                            activeFloor === "all"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Layers className="hidden h-3.5 w-3.5 md:inline" />
                        <span>All</span>
                    </button>
                    {orderedFloors.map((f) => {
                        const active = activeFloor === f.id;
                        const shortName =
                            f.id === "fl_main" ? "1st" : f.id === "fl_exterior" ? "Ext" : f.name;
                        const tabletName = f.id === "fl_exterior" ? "Ext" : f.name;
                        return (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => handleSelectFloor(f.id)}
                                className={`inline-flex h-8 flex-1 shrink-0 cursor-pointer items-center justify-center rounded-lg px-1.5 text-[11.5px] font-semibold whitespace-nowrap transition md:h-9 md:flex-initial md:px-2.5 md:text-xs ${
                                    active
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <span className="md:hidden">{shortName}</span>
                                <span className="hidden md:inline">{tabletName}</span>
                            </button>
                        );
                    })}
                </div>

                {/* Push tablet right-hand controls cleanly to the right edge */}
                <div className="hidden flex-1 md:block" />

                <button
                    type="button"
                    onClick={() => handleSwitchViewMode(viewMode === "3d" ? "2d" : "3d")}
                    aria-label={viewMode === "3d" ? "Switch to 2D Plan" : "Switch to 3D View"}
                    className={`sentinel-glass-bar pointer-events-auto hidden h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold shadow-md transition active:scale-95 md:flex ${
                        viewMode === "2d"
                            ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-primary)]"
                    }`}
                >
                    {viewMode === "2d" ? <MapIcon className="h-4 w-4" /> : <Box className="h-4 w-4" />}
                    <span>{viewMode === "2d" ? "2D" : "3D"}</span>
                </button>

                {/* Tablet Quick Devices Button (md..xl) */}
                <button
                    type="button"
                    aria-pressed={showDevicesDrawer}
                    onClick={() => {
                        setShowDevicesDrawer((v) => {
                            const next = !v;
                            if (next) setMobileControlsOpen(false);
                            return next;
                        });
                    }}
                    className={`sentinel-glass-bar pointer-events-auto hidden h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold shadow-md transition active:scale-95 md:inline-flex ${
                        showDevicesDrawer
                            ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-primary)]"
                    }`}
                >
                    <Cpu className="h-4 w-4" />
                    <span>Devices</span>
                    {pins.length > 0 && (
                        <span className="rounded-full bg-emerald-500/20 px-1.5 font-mono text-[10.5px] font-bold text-emerald-400">
                            {pins.length}
                        </span>
                    )}
                </button>

                {/* Tablet Reset View Button (md..xl) */}
                <button
                    type="button"
                    onClick={handleResetView}
                    aria-label="Reset camera view"
                    title="Reset camera view"
                    className="sentinel-glass-bar pointer-events-auto hidden h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] shadow-md transition hover:text-[var(--text-primary)] active:scale-95 md:flex"
                >
                    <RotateCcw className="h-4 w-4" />
                </button>

                <button
                    type="button"
                    aria-pressed={mobileControlsOpen}
                    onClick={() => {
                        setMobileControlsOpen((v) => {
                            const next = !v;
                            if (next) {
                                setShowDevicesDrawer(false);
                                setSelectedAssetId(null);
                                setSelectedPinResourceId(null);
                            }
                            return next;
                        });
                    }}
                    aria-label="Map layers and controls"
                    className={`sentinel-glass-bar pointer-events-auto relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl shadow-md transition active:scale-95 md:h-11 md:w-auto md:px-3.5 ${
                        mobileControlsOpen || wallsCutaway || wiresEnabled
                            ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-primary)]"
                    }`}
                >
                    <SlidersHorizontal className="h-4 w-4" />
                    <span className="hidden text-xs font-semibold md:inline">Layers</span>
                </button>
            </div>

            {/* PHONE APPLE-MAPS-STYLE RIGHT QUICK RAIL (< md): 3D/2D, Reset, Fullscreen */}
            {!mobileControlsOpen && !showDevicesDrawer && !selectedItem && !selectedPin && (
                <div
                    className={`pointer-events-none absolute right-2.5 z-20 flex flex-col gap-1.5 md:hidden ${
                        zenFullscreen ? "top-[calc(max(0.6rem,env(safe-area-inset-top))+3.25rem)]" : "top-14"
                    }`}
                >
                    <div className="sentinel-glass-bar pointer-events-auto flex flex-col overflow-hidden rounded-2xl shadow-lg">
                        <button
                            type="button"
                            onClick={() => handleSwitchViewMode(viewMode === "3d" ? "2d" : "3d")}
                            aria-label={viewMode === "3d" ? "Switch to 2D Plan" : "Switch to 3D View"}
                            className={`flex h-10 w-10 cursor-pointer flex-col items-center justify-center text-[10px] font-bold transition active:scale-95 ${
                                viewMode === "2d"
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-primary)]"
                            }`}
                        >
                            {viewMode === "2d" ? (
                                <MapIcon className="h-3.5 w-3.5" />
                            ) : (
                                <Box className="h-3.5 w-3.5" />
                            )}
                            <span className="mt-0.5 leading-none">{viewMode === "2d" ? "2D" : "3D"}</span>
                        </button>
                        <div className="mx-2 h-px bg-[var(--border-subtle)]/70" />
                        <button
                            type="button"
                            onClick={handleResetView}
                            aria-label="Reset camera view"
                            className="flex h-10 w-10 cursor-pointer items-center justify-center text-[var(--text-secondary)] transition active:scale-95 active:text-[var(--text-primary)]"
                        >
                            <RotateCcw className="h-4 w-4" />
                        </button>
                        <div className="mx-2 h-px bg-[var(--border-subtle)]/70" />
                        <button
                            type="button"
                            aria-pressed={zenFullscreen}
                            onClick={() => setZenFullscreen((v) => !v)}
                            aria-label={zenFullscreen ? "Exit fullscreen" : "Expand fullscreen"}
                            className={`flex h-10 w-10 cursor-pointer items-center justify-center transition active:scale-95 ${
                                zenFullscreen
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)]"
                            }`}
                        >
                            {zenFullscreen ? (
                                <Minimize2 className="h-4 w-4" />
                            ) : (
                                <Expand className="h-4 w-4" />
                            )}
                        </button>
                    </div>
                </div>
            )}

            {/* DESKTOP TOP HUD (>= xl): Back + Floor Isolation (Left) & Render/Wire Controls (Right) */}
            <div
                className={`pointer-events-none absolute inset-x-3 z-20 hidden flex-row items-start justify-between gap-1.5 xl:flex ${
                    zenFullscreen ? "top-[max(0.75rem,env(safe-area-inset-top))]" : "top-3 pr-16"
                }`}
            >
                {/* Left Cluster: Back to House + Floor Isolation Bar */}
                <div className="flex min-w-0 items-center gap-1.5">
                    <Link
                        to="/house"
                        title="Back to House Registry"
                        className="sentinel-glass-bar pointer-events-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold text-[var(--text-secondary)] shadow-md transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        <span className="hidden 2xl:inline">House</span>
                    </Link>

                    <div
                        role="group"
                        aria-label="Floor isolation"
                        className="sentinel-glass-bar no-scrollbar pointer-events-auto flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-xl p-1 shadow-md"
                    >
                        <button
                            type="button"
                            onClick={() => handleSelectFloor("all")}
                            className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] font-semibold whitespace-nowrap transition ${
                                activeFloor === "all"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Layers className="h-3 w-3" />
                            <span>All</span>
                        </button>
                        {orderedFloors.map((f) => {
                            const active = activeFloor === f.id;
                            const label = f.id === "fl_exterior" ? "Ext" : f.name;
                            return (
                                <button
                                    key={f.id}
                                    type="button"
                                    onClick={() => handleSelectFloor(f.id)}
                                    className={`inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg px-2 text-[11.5px] font-semibold whitespace-nowrap transition ${
                                        active
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Right Cluster: 3D/2D + Walls Cutaway + Wires + Views + Reset */}
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <div className="no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto">
                        {/* 3D / 2D Plan Switcher */}
                        <div
                            role="group"
                            aria-label="Camera projection"
                            className="sentinel-glass-bar pointer-events-auto inline-flex shrink-0 items-center rounded-xl p-1 shadow-md"
                        >
                            <button
                                type="button"
                                onClick={() => handleSwitchViewMode("3d")}
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] font-semibold transition ${
                                    viewMode === "3d"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Box className="h-3 w-3" />
                                <span>3D</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => handleSwitchViewMode("2d")}
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] font-semibold transition ${
                                    viewMode === "2d"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <MapIcon className="h-3 w-3" />
                                <span>
                                    2D<span className="hidden 2xl:inline"> Plan</span>
                                </span>
                            </button>
                        </div>

                        {/* Walls Cutaway Toggle */}
                        <button
                            type="button"
                            aria-pressed={wallsCutaway}
                            onClick={() => setWallsCutaway((v) => !v)}
                            className={`sentinel-glass-bar pointer-events-auto inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-[11.5px] font-semibold whitespace-nowrap shadow-md transition ${
                                wallsCutaway
                                    ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Scissors className="h-3.5 w-3.5" />
                            <span>Walls</span>
                        </button>

                        {/* Wires Toggle (OFF by default) */}
                        <button
                            type="button"
                            aria-pressed={wiresEnabled}
                            onClick={() => setWiresEnabled((v) => !v)}
                            className={`sentinel-glass-bar pointer-events-auto inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-[11.5px] font-semibold whitespace-nowrap shadow-md transition ${
                                wiresEnabled
                                    ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Cable className="h-3.5 w-3.5" />
                            <span>Wires</span>
                        </button>

                        {/* Devices List Toggle */}
                        <button
                            type="button"
                            aria-pressed={showDevicesDrawer}
                            onClick={() => setShowDevicesDrawer((v) => !v)}
                            className={`sentinel-glass-bar pointer-events-auto inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-[11.5px] font-semibold whitespace-nowrap shadow-md transition ${
                                showDevicesDrawer
                                    ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Cpu className="h-3.5 w-3.5" />
                            <span>Devices</span>
                            {pins.length > 0 && (
                                <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-emerald-400">
                                    {pins.length}
                                </span>
                            )}
                        </button>

                        {/* Compact Overlays Segmented Pill: Camera FOV + Wi-Fi RF + Live Sky */}
                        <div
                            role="group"
                            aria-label="3D overlays and lighting"
                            className="sentinel-glass-bar pointer-events-auto inline-flex shrink-0 items-center gap-0.5 rounded-xl p-1 shadow-md"
                        >
                            <button
                                type="button"
                                aria-pressed={showCameraFovs}
                                onClick={() => setShowCameraFovs((v) => !v)}
                                title="Toggle 3D camera field-of-view cones"
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11px] font-semibold whitespace-nowrap transition ${
                                    showCameraFovs
                                        ? "bg-emerald-500/20 text-emerald-300"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Video className="h-3 w-3" />
                                <span>FOV</span>
                            </button>

                            <button
                                type="button"
                                aria-pressed={showWifiCoverage}
                                onClick={() => setShowWifiCoverage((v) => !v)}
                                title="Toggle 3D Wi-Fi access point signal coverage domes"
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11px] font-semibold whitespace-nowrap transition ${
                                    showWifiCoverage
                                        ? "bg-sky-500/20 text-sky-300"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Wifi className="h-3 w-3" />
                                <span>Wi-Fi</span>
                            </button>

                            <button
                                type="button"
                                aria-pressed={liveSkyEnabled}
                                onClick={() => setLiveSkyEnabled((v) => !v)}
                                title={
                                    liveSkyEnabled
                                        ? `Live sky (${atmosphere.label}) — click for neutral studio lighting`
                                        : "Enable live time-of-day & weather lighting"
                                }
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11px] font-semibold whitespace-nowrap transition ${
                                    liveSkyEnabled
                                        ? "bg-amber-500/20 text-amber-200"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {atmosphere.isNight ? (
                                    <Moon className="h-3 w-3" />
                                ) : (
                                    <Sun className="h-3 w-3" />
                                )}
                                <span>{liveSkyEnabled ? "Sky" : "Studio"}</span>
                            </button>
                        </div>

                        {/* Views Toggle Chip */}
                        <button
                            type="button"
                            aria-pressed={showViewsBar}
                            onClick={() => setShowViewsBar((v) => !v)}
                            className={`sentinel-glass-bar pointer-events-auto inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-[11.5px] font-semibold whitespace-nowrap shadow-md transition ${
                                showViewsBar
                                    ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Views</span>
                        </button>

                        {/* Reset Camera */}
                        <button
                            type="button"
                            onClick={handleResetView}
                            title="Reset camera view"
                            aria-label="Reset camera view"
                            className="sentinel-glass-bar pointer-events-auto flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] shadow-md transition hover:text-[var(--text-primary)]"
                        >
                            <RotateCcw className="h-3.5 w-3.5" />
                        </button>

                        {/* Fullscreen Expand / Exit Toggle */}
                        <button
                            type="button"
                            aria-pressed={zenFullscreen}
                            onClick={() => setZenFullscreen((v) => !v)}
                            title={zenFullscreen ? "Exit fullscreen (Esc)" : "Expand fullscreen"}
                            aria-label={zenFullscreen ? "Exit fullscreen" : "Expand fullscreen"}
                            className={`sentinel-glass-bar pointer-events-auto flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl shadow-md transition ${
                                zenFullscreen
                                    ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {zenFullscreen ? (
                                <Minimize2 className="h-3.5 w-3.5" />
                            ) : (
                                <Expand className="h-3.5 w-3.5" />
                            )}
                        </button>
                    </div>

                    {/* Per-Domain Wire Toggles (revealed only when Wires is ON) */}
                    {wiresEnabled && (
                        <div className="sentinel-glass-bar pointer-events-auto inline-flex flex-wrap items-center gap-1 rounded-xl p-1 shadow-md">
                            {(
                                ["electrical", "plumbing", "networking", "environmental"] as TwinWireDomain[]
                            ).map((domain) => {
                                const meta = WIRE_DOMAIN_META[domain];
                                const on = visibleWireDomains[domain];
                                return (
                                    <button
                                        key={domain}
                                        type="button"
                                        aria-pressed={on}
                                        onClick={() => toggleWireDomain(domain)}
                                        className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[11px] font-semibold transition ${
                                            on
                                                ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                                                : "text-[var(--text-muted)] opacity-55 hover:opacity-85"
                                        }`}
                                    >
                                        <span
                                            className="h-2 w-2 rounded-full"
                                            style={{ backgroundColor: meta.cssColor }}
                                        />
                                        <span>{meta.shortLabel}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            {/* Smooth View-Transition & 3D Mesh Streaming Loading Pill */}
            {(Boolean(viewLoadingLabel) || (!streamingDone && loadProgress)) && (
                <div
                    role="status"
                    aria-live="polite"
                    className="pointer-events-none absolute top-14 left-1/2 z-30 -translate-x-1/2 md:top-16"
                >
                    <div className="sentinel-glass-bar flex items-center gap-2.5 rounded-full border border-[var(--accent)]/35 px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-lg">
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                        <span className="whitespace-nowrap">
                            {viewLoadingLabel ??
                                `Loading 3D (${loadProgress?.loaded ?? 0}/${loadProgress?.total ?? 0})`}
                        </span>
                        {!streamingDone && loadProgress && loadProgress.total > 0 && (
                            <span className="flex items-center gap-1.5">
                                <span className="h-1.5 w-14 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                    <span
                                        className="block h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                                        style={{
                                            width: `${Math.min(100, Math.round((loadProgress.loaded / loadProgress.total) * 100))}%`,
                                        }}
                                    />
                                </span>
                                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                    {Math.round((loadProgress.loaded / loadProgress.total) * 100)}%
                                </span>
                            </span>
                        )}
                    </div>
                </div>
            )}

            {/* 4-Point Visual Ground Calibration Active Banner (No AprilTags) */}
            {calibrationSession && (
                <div className="pointer-events-none absolute inset-x-3 top-14 z-30 flex justify-center md:inset-x-auto md:top-16 md:left-1/2 md:-translate-x-1/2">
                    <div className="sentinel-glass-bar pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-orange-400/70 px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-lg">
                        <Target className="h-3.5 w-3.5 shrink-0 animate-pulse text-orange-400" />
                        <span className="truncate">
                            Tap landmark <strong>#{calibrationSession.worldPoints.length + 1} of 4</strong> on
                            the 3D ground matching your snapshot
                        </span>
                        <button
                            type="button"
                            onClick={() => setCalibrationSession(null)}
                            className="shrink-0 cursor-pointer rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            {/* Live Camera Detection Presence Alert Pill */}
            {liveDetections.length > 0 && !placingResource && !calibrationSession && (
                <div className="pointer-events-none absolute top-14 left-1/2 z-20 -translate-x-1/2 md:top-16">
                    <button
                        type="button"
                        onClick={() => {
                            const first = liveDetections[0];
                            if (first) handleSelectPin(first.resourceId);
                        }}
                        style={{ borderColor: `${liveDetections[0]!.accentHex}88` }}
                        className="sentinel-glass-bar pointer-events-auto flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold text-[var(--text-primary)] shadow-lg transition hover:brightness-110 active:scale-95"
                    >
                        <Radar
                            className="h-3.5 w-3.5 shrink-0 animate-pulse"
                            style={{ color: liveDetections[0]!.accentHex }}
                        />
                        <span className="whitespace-nowrap">
                            {liveDetections[0]!.label} · {liveDetections[0]!.cameraName}
                            {liveDetections.length > 1 ? ` (+${liveDetections.length - 1})` : ""}
                        </span>
                    </button>
                </div>
            )}

            {/* Click-to-Place Active Banner */}
            {placingResource && (
                <div className="pointer-events-none absolute inset-x-3 top-14 z-30 flex justify-center md:inset-x-auto md:top-16 md:left-1/2 md:-translate-x-1/2">
                    <div className="sentinel-glass-bar pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-emerald-400/60 px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-lg">
                        <MapPin className="h-3.5 w-3.5 shrink-0 animate-bounce text-emerald-400" />
                        <span className="truncate">
                            Tap any 3D model to link <strong>{placingResource.name}</strong>, or tap a surface
                            to place
                        </span>
                        <button
                            type="button"
                            onClick={() => setPlacingResourceId(null)}
                            className="shrink-0 cursor-pointer rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            {/* MOBILE & TABLET LAYERS / CONTROLS SHEET (< xl: bottom sheet on phone, floating popover on iPad) */}
            {mobileControlsOpen && (
                <aside
                    aria-label="Map Controls"
                    className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[54dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[64px] md:bottom-auto md:max-h-[calc(100%-5.5rem)] md:w-[348px] xl:hidden ${
                        zenFullscreen
                            ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                            : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
                    }`}
                >
                    <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
                        <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
                    </div>
                    <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)]/80 px-4 py-2.5">
                        <div>
                            <div className="text-sm font-semibold text-[var(--text-primary)]">
                                Map Controls
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                                {liveSkyEnabled ? atmosphere.label : "Studio Lighting"}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setMobileControlsOpen(false)}
                            aria-label="Close controls"
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>

                    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
                        {/* 2x3 Touch Tiles */}
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => setWallsCutaway((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    wallsCutaway
                                        ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Scissors className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Walls</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {wallsCutaway ? "Cutaway On" : "Full Height"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => setLiveSkyEnabled((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    liveSkyEnabled
                                        ? "border-amber-400/60 bg-amber-500/15 text-amber-200"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                {atmosphere.isNight ? (
                                    <Moon className="h-4 w-4 shrink-0" />
                                ) : (
                                    <Sun className="h-4 w-4 shrink-0" />
                                )}
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Lighting</div>
                                    <div className="truncate text-[10.5px] opacity-80">
                                        {liveSkyEnabled ? "Live Sky" : "Studio"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => setShowCameraFovs((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    showCameraFovs
                                        ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Video className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Camera FOV</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {showCameraFovs ? "Cones Visible" : "Hidden"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => setShowWifiCoverage((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    showWifiCoverage
                                        ? "border-sky-400/60 bg-sky-500/15 text-sky-300"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Wifi className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Wi-Fi RF</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {showWifiCoverage ? "Domes Visible" : "Hidden"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => setShowViewsBar((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    showViewsBar
                                        ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Eye className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">3D Pins</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {showViewsBar ? "Showing" : "Hidden"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => setWiresEnabled((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    wiresEnabled
                                        ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Cable className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Utility Wires</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {wiresEnabled ? "Visible" : "Hidden"}
                                    </div>
                                </div>
                            </button>
                        </div>

                        {/* Utility Wire Domains when Wires enabled */}
                        {wiresEnabled && (
                            <div className="grid grid-cols-4 gap-1.5 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/35 p-1.5">
                                {(
                                    [
                                        "electrical",
                                        "plumbing",
                                        "networking",
                                        "environmental",
                                    ] as TwinWireDomain[]
                                ).map((domain) => {
                                    const meta = WIRE_DOMAIN_META[domain];
                                    const on = visibleWireDomains[domain];
                                    return (
                                        <button
                                            key={domain}
                                            type="button"
                                            aria-pressed={on}
                                            onClick={() => toggleWireDomain(domain)}
                                            className={`flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-[11px] font-semibold transition ${
                                                on
                                                    ? "bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs"
                                                    : "text-[var(--text-muted)] opacity-55"
                                            }`}
                                        >
                                            <span
                                                className="h-2 w-2 rounded-full"
                                                style={{ backgroundColor: meta.cssColor }}
                                            />
                                            <span>{meta.shortLabel}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* Quick Actions */}
                        <div className="grid grid-cols-2 gap-2 pt-0.5">
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    handleResetView();
                                    setMobileControlsOpen(false);
                                }}
                                className="h-10 w-full"
                            >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Reset View
                            </Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    setZenFullscreen((v) => !v);
                                    setMobileControlsOpen(false);
                                }}
                                className="h-10 w-full"
                            >
                                {zenFullscreen ? (
                                    <Minimize2 className="h-3.5 w-3.5" />
                                ) : (
                                    <Expand className="h-3.5 w-3.5" />
                                )}
                                {zenFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                            </Button>
                        </div>
                    </div>
                </aside>
            )}

            {/* Collapsible Searchable Devices Panel (Left on Desktop, Bottom Sheet on Mobile) */}
            {showDevicesDrawer && (
                <TwinDevicesDrawer
                    resources={resources}
                    pinsByResourceId={pinsByResourceId}
                    equipment={scene.equipment}
                    seasonalRules={seasonalRules}
                    ambientState={ambientState}
                    atmosphere={atmosphere}
                    showOffSeasonDecor={showOffSeasonDecor}
                    selectedPinResourceId={selectedPinResourceId}
                    selectedAssetId={selectedAssetId}
                    placingResourceId={placingResourceId}
                    fullscreen={zenFullscreen}
                    onToggleShowOffSeason={() => setShowOffSeasonDecor((v) => !v)}
                    onUpdateAmbientState={handleUpdateAmbientState}
                    onSelectPin={(resourceId) => {
                        handleSelectPin(resourceId);
                    }}
                    onStartPlacement={(resourceId) => {
                        setPlacingResourceId(resourceId);
                        setSelectedAssetId(null);
                        setSelectedPinResourceId(null);
                        if (typeof window !== "undefined" && window.innerWidth < 768) {
                            setShowDevicesDrawer(false);
                        }
                    }}
                    onSelectEquipment={(assetId) => {
                        handleSelectAsset(assetId);
                        handleFocusEquipment(assetId);
                    }}
                    onClose={() => setShowDevicesDrawer(false)}
                />
            )}

            {/* MOBILE BOTTOM THUMB BAR (< md): Spacious Devices + Curated Views (Reset moved to right quick rail) */}
            {!selectedItem && !selectedPin && !showDevicesDrawer && !mobileControlsOpen && (
                <div
                    className={`pointer-events-none absolute inset-x-2.5 z-20 flex items-center gap-2 md:hidden ${
                        zenFullscreen
                            ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
                            : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)]"
                    }`}
                >
                    <button
                        type="button"
                        onClick={() => {
                            setShowDevicesDrawer(true);
                            setMobileControlsOpen(false);
                            setSelectedAssetId(null);
                            setSelectedPinResourceId(null);
                        }}
                        className="sentinel-glass-bar pointer-events-auto inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-2xl px-3.5 text-xs font-semibold text-[var(--text-primary)] shadow-lg active:scale-95"
                    >
                        <Cpu className="h-4 w-4 text-[var(--accent)]" />
                        <span>Devices</span>
                        {pins.length > 0 && (
                            <span className="rounded-full bg-emerald-500/20 px-1.5 font-mono text-[10px] font-bold text-emerald-400">
                                {pins.length}
                            </span>
                        )}
                    </button>

                    {showViewsBar && activePresets.length > 0 && (
                        <div
                            role="group"
                            aria-label="Curated camera views"
                            className="sentinel-glass-bar no-scrollbar pointer-events-auto flex h-11 min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-2xl p-1 shadow-lg"
                        >
                            {activePresets.map((preset) => (
                                <button
                                    key={preset.id}
                                    type="button"
                                    onClick={() => handleSelectPreset(preset)}
                                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-xl px-3 text-xs font-semibold whitespace-nowrap text-[var(--text-primary)] transition active:scale-95 active:bg-[var(--accent-soft)]"
                                >
                                    <span aria-hidden="true" className="text-[11px] text-[var(--accent)]">
                                        ◎
                                    </span>
                                    <span>{preset.label}</span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* DESKTOP Floating Bottom Curated Inspection Views Bar (>= md) */}
            {showViewsBar && activePresets.length > 0 && !selectedItem && !selectedPin && (
                <div className="pointer-events-none absolute inset-x-6 bottom-5 z-20 hidden justify-center md:flex">
                    <div
                        role="group"
                        aria-label="Curated camera views"
                        className="sentinel-glass-bar no-scrollbar pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl p-1.5 shadow-lg"
                    >
                        <span className="hidden items-center gap-1 px-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] sm:inline-flex">
                            <Compass className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Views
                        </span>
                        {activePresets.map((preset) => (
                            <button
                                key={preset.id}
                                type="button"
                                onClick={() => handleSelectPreset(preset)}
                                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-xl px-2.5 text-xs font-medium whitespace-nowrap text-[var(--text-primary)] transition hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                            >
                                <span aria-hidden="true" className="text-[11px] text-[var(--accent)]">
                                    ◎
                                </span>
                                <span>{preset.label}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Click-to-Inspect Live Camera Feed & FOV / Smart Device Card */}
            {selectedPinResource && selectedPin && (
                <TwinDeviceInspectorCard
                    resource={selectedPinResource}
                    pin={selectedPin}
                    linkedModelName={selectedPinLinkedEq?.asset.name ?? null}
                    activeDetections={liveDetections.filter((d) => d.resourceId === selectedPinResource.id)}
                    fullscreen={zenFullscreen}
                    onUpdatePin={handleUpdateSelectedPin}
                    onSimulateDetection={(kind) => handleSimulateDetection(selectedPinResource.id, kind)}
                    onClearSimulatedDetections={() =>
                        setSimulatedDetections((prev) =>
                            prev.filter((d) => d.resourceId !== selectedPinResource.id),
                        )
                    }
                    onStartGroundCalibration={(imagePoints) => {
                        setCalibrationSession({
                            resourceId: selectedPinResource.id,
                            imagePoints,
                            worldPoints: [],
                        });
                        setSelectedPinResourceId(null);
                        toast.info("Now tap the matching 4 ground spots on the 3D house");
                    }}
                    onClearGroundCalibration={() => {
                        handleUpdateSelectedPin({ groundCalibration: undefined });
                        toast.info("Cleared ground calibration (using auto FOV ray)");
                    }}
                    onOpenModelSpecs={
                        selectedPinLinkedEq
                            ? () => handleSelectAsset(selectedPinLinkedEq.asset.id, true)
                            : undefined
                    }
                    onFocus={() => {
                        const resolvedPin: TwinDevicePin = selectedPinLinkedEq
                            ? {
                                  ...selectedPin,
                                  positionZUp: [
                                      selectedPinLinkedEq.model.center_x,
                                      selectedPinLinkedEq.model.center_y,
                                      selectedPinLinkedEq.model.center_z,
                                  ],
                              }
                            : selectedPin;
                        const pose = computeDevicePinFocusPose(resolvedPin);
                        setViewMode("3d");
                        flyToPose(pose.target, pose.position);
                    }}
                    onMovePin={() => {
                        setPlacingResourceId(selectedPinResource.id);
                        setSelectedPinResourceId(null);
                    }}
                    onRemovePin={handleRemoveSelectedPin}
                    onClose={() => setSelectedPinResourceId(null)}
                />
            )}

            {/* Click-to-Inspect Equipment Drawer + Live Resource & House Registry Links */}
            {selectedItem && (
                <TwinInspectorDrawer
                    item={selectedItem}
                    servicePage={selectedServicePage}
                    resources={resources}
                    linkedResourceId={pinByAssetId.get(selectedItem.asset.id)?.resourceId ?? null}
                    houseAssets={houseAssets}
                    linkedHouseAssetId={houseAssetLinks[selectedItem.asset.id] ?? null}
                    seasonalRule={seasonalRules[selectedItem.asset.id] ?? null}
                    ambientState={ambientState}
                    atmosphere={atmosphere}
                    fullscreen={zenFullscreen}
                    onLinkResource={(resId) => handleLinkAssetToResource(selectedItem.asset.id, resId)}
                    onOpenLinkedResource={(resId) => handleSelectPin(resId)}
                    onLinkHouseAsset={(haId) => handleLinkHouseAsset(selectedItem.asset.id, haId)}
                    onSetSeasonalRule={(rule) => handleSetSeasonalRule(selectedItem.asset.id, rule)}
                    onUpdateAmbientState={handleUpdateAmbientState}
                    onFocus={() => handleFocusEquipment(selectedItem.asset.id)}
                    onSelectAssetId={(id) => {
                        handleSelectAsset(id, true);
                        handleFocusEquipment(id);
                    }}
                    onClose={() => setSelectedAssetId(null)}
                />
            )}
        </div>
    );
}
