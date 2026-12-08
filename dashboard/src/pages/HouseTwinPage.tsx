import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Armchair,
    ArrowLeft,
    Box,
    Cable,
    Compass,
    Cpu,
    Expand,
    Eye,
    History,
    Layers,
    Loader2,
    Map as MapIcon,
    MapPin,
    Minimize2,
    Moon,
    Plane,
    Plug,
    Radar,
    Refrigerator,
    RotateCcw,
    Scissors,
    ShieldAlert,
    SlidersHorizontal,
    Sparkles,
    Sun,
    Target,
    Thermometer,
    Trees,
    Video,
    Wifi,
    X,
    Zap,
} from "lucide-react";
import { api, sentinelQueries } from "../api/client";
import { TwinDeviceInspectorCard } from "../components/house/TwinDeviceInspectorCard";
import { TwinDevicesDrawer } from "../components/house/TwinDevicesDrawer";
import { TwinEventsBar } from "../components/house/TwinEventsBar";
import { TwinInspectorDrawer } from "../components/house/TwinInspectorDrawer";
import { TwinLoadingSplash } from "../components/house/TwinLoadingSplash";
import {
    computeEventCameraPose,
    computeSantaTrackerStatus,
    startEventClipRecording,
    type ClipRecorderHandle,
} from "../components/house/twinEventsRig";
import { TwinPlacedAssetCard } from "../components/house/TwinPlacedAssetCard";
import { TwinWallWiringPanel } from "../components/house/TwinWallWiringPanel";
import {
    TwinPlaybackBar,
    type TwinReplayRangeHours,
    type TwinReplaySpeed,
} from "../components/house/TwinPlaybackBar";
import {
    TwinViewport3D,
    type CameraFlyCommand,
    type TwinRoomClimateBadge,
    type TwinViewportCaptureBridge,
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
import { computeLiveAtmosphere, type TwinWeatherKind } from "../components/house/twinAtmosphere";
import {
    buildMotionTrails,
    extractLiveCameraDetections,
    extractReplayDetectionTimeline,
    getDetectionsAtReplayTime,
    solveGroundHomography,
    type TwinCameraCalibrationPair,
    type TwinDetectionKind,
} from "../components/house/twinCameraPresence";
import type { TwinAmbientLightRenderItem } from "../components/house/twinEngine";
import type { GhostPoseKeypoint } from "../components/house/twinMotionGhosts";
import {
    evaluateMotionRenderTier,
    extractPoseFromEventThumbnail,
    getCachedEventPose,
    isPoseCircuitTripped,
    readClientHardwareCapabilities,
    type MotionFidelityMode,
} from "../components/house/twinPoseEngine";
import {
    classifyNetworkRole,
    computeDevicePinFocusPose,
    defaultFovForResource,
    describeResourceLiveState,
    deviceAccentHex,
    extractSmartLightState,
    getActiveSeasonForDate,
    isCameraLikeResource,
    isLightResource,
    isSeasonalRuleActive,
    isWifiApResource,
    loadTwinDevicePins,
    loadTwinHiddenAssetIds,
    loadTwinHouseAssetLinks,
    loadTwinSeasonalRules,
    representativeDateForSeason,
    saveTwinDevicePins,
    saveTwinHiddenAssetIds,
    saveTwinHouseAssetLinks,
    saveTwinSeasonalRules,
    type TwinDevicePin,
    type TwinSeason,
    type TwinSeasonMode,
    type TwinSeasonalRule,
} from "../components/house/twinDevices";
import {
    EMPTY_ASSET_LIBRARY_STATE,
    loadTwinAssetLibraryState,
    mergeLibraryCatalog,
    saveTwinAssetLibraryState,
    type TwinAssetLibraryState,
    type TwinAssetSwap,
    type TwinLibraryCategory,
    type TwinPlacedLibraryAsset,
} from "../components/house/twinLibrary";
import {
    buildCircuitXrayOverlay,
    buildEmergencyShutoffMarkers,
    matchRoomLightGlows,
    type TwinGizmoMode,
    type TwinXrayMode,
} from "../components/house/twinXray";
import {
    EMPTY_WALL_WIRING_STATE,
    WALL_FIXTURE_META,
    buildAutoWallWireRun,
    extractAllInteriorWalls,
    isInsideWallOpening,
    loadTwinWallWiringState,
    saveTwinWallWiringState,
    wallUvToWorldZUp,
    type TwinWallFixture,
    type TwinWallWiringState,
    type WallChaseLevel,
    type WallFixtureKind,
    type WallGridMode,
    type WallPlaneSpec,
} from "../components/house/twinWallWiring";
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
    type TwinSeasonalEvent,
    type TwinWireDomain,
} from "../components/house/twinTypes";
import { Button, EmptyState } from "../components/ui";
import { toast } from "../store/toastStore";

const FLOOR_ORDER = ["fl_site", "fl_framing", "fl_lower", "fl_ground", "fl_main", "fl_upper", "fl_exterior"];

const DEFAULT_WIRE_DOMAINS: Record<TwinWireDomain, boolean> = {
    electrical: true,
    plumbing: true,
    networking: true,
    environmental: true,
};

const TWIN_VIEW_PREFS_STORAGE_KEY = "sentinel.twin.view_prefs.v1";
const TWIN_VIEW_PREFS_API_KEY = "twin_view_prefs";

const TREE_EQUIPMENT_CLASSES = new Set(["landscape_tree"]);
const DECOR_EQUIPMENT_CLASSES = new Set(["seasonal_decor", "seasonal_light"]);
const FURNITURE_EQUIPMENT_CLASSES = new Set([
    "furniture",
    "chair",
    "table",
    "bed",
    "sofa",
    "rug",
    "cabinet",
    "smart_tv",
    "speaker",
    "av_receiver",
    "subwoofer",
    "pc_workstation",
]);
const APPLIANCE_EQUIPMENT_CLASSES = new Set([
    "refrigerator",
    "dishwasher",
    "kitchen_range",
    "range_hood",
    "washer",
    "dryer",
    "microwave",
    "wine_fridge",
    "dehumidifier",
]);

interface TwinViewPrefs {
    wallsCutaway: boolean;
    wiresEnabled: boolean;
    visibleWireDomains: Record<TwinWireDomain, boolean>;
    showViewsBar: boolean;
    showCameraFovs: boolean;
    showWifiCoverage: boolean;
    showPresence: boolean;
    showFlights: boolean;
    showClimate: boolean;
    liveSkyEnabled: boolean;
    showOffSeasonDecor: boolean;
    showTrees: boolean;
    showDecor: boolean;
    showFurniture: boolean;
    showAppliances: boolean;
}

const DEFAULT_TWIN_VIEW_PREFS: TwinViewPrefs = {
    wallsCutaway: false,
    wiresEnabled: false,
    visibleWireDomains: DEFAULT_WIRE_DOMAINS,
    showViewsBar: true,
    showCameraFovs: true,
    showWifiCoverage: true,
    showPresence: true,
    showFlights: true,
    showClimate: false,
    liveSkyEnabled: true,
    showOffSeasonDecor: false,
    showTrees: true,
    showDecor: true,
    showFurniture: true,
    showAppliances: true,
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
        showPresence:
            typeof container.showPresence === "boolean"
                ? container.showPresence
                : DEFAULT_TWIN_VIEW_PREFS.showPresence,
        showFlights:
            typeof container.showFlights === "boolean"
                ? container.showFlights
                : DEFAULT_TWIN_VIEW_PREFS.showFlights,
        showClimate:
            typeof container.showClimate === "boolean"
                ? container.showClimate
                : DEFAULT_TWIN_VIEW_PREFS.showClimate,
        liveSkyEnabled:
            typeof container.liveSkyEnabled === "boolean"
                ? container.liveSkyEnabled
                : DEFAULT_TWIN_VIEW_PREFS.liveSkyEnabled,
        showOffSeasonDecor:
            typeof container.showOffSeasonDecor === "boolean"
                ? container.showOffSeasonDecor
                : DEFAULT_TWIN_VIEW_PREFS.showOffSeasonDecor,
        showTrees:
            typeof container.showTrees === "boolean"
                ? container.showTrees
                : DEFAULT_TWIN_VIEW_PREFS.showTrees,
        showDecor:
            typeof container.showDecor === "boolean"
                ? container.showDecor
                : DEFAULT_TWIN_VIEW_PREFS.showDecor,
        showFurniture:
            typeof container.showFurniture === "boolean"
                ? container.showFurniture
                : DEFAULT_TWIN_VIEW_PREFS.showFurniture,
        showAppliances:
            typeof container.showAppliances === "boolean"
                ? container.showAppliances
                : DEFAULT_TWIN_VIEW_PREFS.showAppliances,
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
    const [showPresence, setShowPresence] = useState(initialPrefs.showPresence);
    const [showFlights, setShowFlights] = useState(initialPrefs.showFlights);
    const [showClimate, setShowClimate] = useState(initialPrefs.showClimate);
    const [selectedFlightHex, setSelectedFlightHex] = useState<string | null>(null);
    const [weatherPreview, setWeatherPreview] = useState<TwinWeatherKind | null>(null);
    const [dismissedDetectionIds, setDismissedDetectionIds] = useState<string[]>([]);
    const [liveSkyEnabled, setLiveSkyEnabled] = useState(initialPrefs.liveSkyEnabled);
    const [clockMinute, setClockMinute] = useState(() => Math.floor(Date.now() / 60_000));
    const [zenFullscreen, setZenFullscreen] = useState(false);
    // 3D Motion & Detection Replay State
    const [replayMode, setReplayMode] = useState(false);
    const [replayRangeHours, setReplayRangeHours] = useState<TwinReplayRangeHours>(6);
    const [replayAnchorMs, setReplayAnchorMs] = useState(() => Date.now());
    const [replayCursorMs, setReplayCursorMs] = useState(() => Date.now() - 60_000);
    const [replayPlaying, setReplayPlaying] = useState(false);
    const [replaySpeed, setReplaySpeed] = useState<TwinReplaySpeed>(5);
    const [replaySyncSky, setReplaySyncSky] = useState(true);
    const [selectedReplayEventId, setSelectedReplayEventId] = useState<string | null>(null);
    // Choreographed 3D Seasonal Events & Santa Tracker State
    const [activeSeasonalEventId, setActiveSeasonalEventId] = useState<string | null>(null);
    const [seasonalEventPlaying, setSeasonalEventPlaying] = useState(false);
    const [isRecordingClip, setIsRecordingClip] = useState(false);
    const [santaRadarEnabled, setSantaRadarEnabled] = useState(false);
    const captureBridgeRef = useRef<TwinViewportCaptureBridge | null>(null);
    const clipRecorderRef = useRef<ClipRecorderHandle | null>(null);
    const handleRegisterCaptureBridge = useCallback((bridge: TwinViewportCaptureBridge | null) => {
        captureBridgeRef.current = bridge;
    }, []);
    const getSeasonalEventTimeSec = useCallback(
        () => captureBridgeRef.current?.getSeasonalEventTimeSec() ?? 0,
        [],
    );
    const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
    const [selectedPinResourceId, setSelectedPinResourceId] = useState<string | null>(null);
    const [selectedPlacedAssetId, setSelectedPlacedAssetId] = useState<string | null>(null);
    const [gizmoMode, setGizmoMode] = useState<TwinGizmoMode>("translate");
    const [xrayMode, setXrayMode] = useState<TwinXrayMode>(() => {
        if (typeof window === "undefined") return "off";
        const p = new URLSearchParams(window.location.search).get("xray");
        return p === "circuits" || p === "shutoffs" ? p : "off";
    });
    const [selectedXrayCircuitId, setSelectedXrayCircuitId] = useState<string | null>(() => {
        if (typeof window === "undefined") return null;
        return new URLSearchParams(window.location.search).get("circuit");
    });
    const [wallWiringMode, setWallWiringMode] = useState(false);
    const [selectedWallId, setSelectedWallId] = useState<string | null>(null);
    const [wallGridMode, setWallGridMode] = useState<WallGridMode>("stud_16in");
    const [wallFixtureKind, setWallFixtureKind] = useState<WallFixtureKind>("outlet_15a");
    const [wallChaseLevel, setWallChaseLevel] = useState<WallChaseLevel>("ceiling");
    const [selectedWallFixtureId, setSelectedWallFixtureId] = useState<string | null>(null);
    const [wallWiringDraft, setWallWiringDraft] = useState<TwinWallWiringState | null>(null);
    const wallWiringSaveTimerRef = useRef<number | null>(null);
    const [placingResourceId, setPlacingResourceId] = useState<string | null>(null);
    const [placingLibraryAssetId, setPlacingLibraryAssetId] = useState<string | null>(null);
    const [movingPlacedAssetId, setMovingPlacedAssetId] = useState<string | null>(null);
    const [uploadingGlb, setUploadingGlb] = useState(false);
    const [syncingNas, setSyncingNas] = useState(false);
    const [libraryStateDraft, setLibraryStateDraft] = useState<TwinAssetLibraryState | null>(null);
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
    const [hiddenAssetsDraft, setHiddenAssetsDraft] = useState<string[] | null>(null);
    const [seasonMode, setSeasonMode] = useState<TwinSeasonMode>("auto");
    const [motionFidelityMode, setMotionFidelityMode] = useState<MotionFidelityMode>("auto");
    const [measuredFps, setMeasuredFps] = useState<number | null>(null);
    const lowFpsStrikesRef = useRef(0);
    const handleMeasuredFps = useCallback((fps: number) => {
        if (fps < 18) {
            lowFpsStrikesRef.current += 1;
            // Require 2 consecutive sustained low-FPS windows (~3s) before demoting to Minimal
            if (lowFpsStrikesRef.current < 2) return;
        } else {
            lowFpsStrikesRef.current = 0;
        }
        setMeasuredFps(fps);
    }, []);
    const [poseByEventKey, setPoseByEventKey] = useState<Record<string, GhostPoseKeypoint[]>>({});
    const [poseCircuitTripped, setPoseCircuitTripped] = useState(false);
    const [clientCaps] = useState(() => readClientHardwareCapabilities());
    const [ambientDraft, setAmbientDraft] = useState<TwinAmbientLightingState | null>(null);
    const [showOffSeasonDecor, setShowOffSeasonDecor] = useState(initialPrefs.showOffSeasonDecor);
    const [showTrees, setShowTrees] = useState(initialPrefs.showTrees);
    const [showDecor, setShowDecor] = useState(initialPrefs.showDecor);
    const [showFurniture, setShowFurniture] = useState(initialPrefs.showFurniture);
    const [showAppliances, setShowAppliances] = useState(initialPrefs.showAppliances);
    const [loadProgress, setLoadProgress] = useState<{ loaded: number; total: number } | null>(null);
    const [initialSceneReady, setInitialSceneReady] = useState(false);
    const [viewLoadingLabel, setViewLoadingLabel] = useState<string | null>(null);
    const [cameraCommand, setCameraCommand] = useState<CameraFlyCommand | null>(null);
    const seqRef = useRef(0);
    const saveTimerRef = useRef<number | null>(null);
    const ambientSaveTimerRef = useRef<number | null>(null);
    const librarySaveTimerRef = useRef<number | null>(null);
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
        document.documentElement.dataset.twinFullscreen = zenFullscreen ? "true" : "false";
        return () => {
            document.documentElement.dataset.twinFullscreen = "false";
        };
    }, [zenFullscreen]);

    useEffect(() => {
        if (!zenFullscreen && !placingResourceId && !placingLibraryAssetId && !movingPlacedAssetId) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                if (placingResourceId) setPlacingResourceId(null);
                else if (placingLibraryAssetId) setPlacingLibraryAssetId(null);
                else if (movingPlacedAssetId) setMovingPlacedAssetId(null);
                else setZenFullscreen(false);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [zenFullscreen, placingResourceId, placingLibraryAssetId, movingPlacedAssetId]);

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
            if (librarySaveTimerRef.current !== null) {
                window.clearTimeout(librarySaveTimerRef.current);
            }
            if (prefsSaveTimerRef.current !== null) {
                window.clearTimeout(prefsSaveTimerRef.current);
            }
            if (viewLoadingTimerRef.current !== null) {
                window.clearTimeout(viewLoadingTimerRef.current);
            }
        };
    }, []);

    // Persist 3D overlay/layer toggles (FOV, Wi-Fi, Presence, Flights, Climate, Sky, Walls, Wires, Views) across refreshes & devices
    useEffect(() => {
        const next: TwinViewPrefs = {
            wallsCutaway,
            wiresEnabled,
            visibleWireDomains,
            showViewsBar,
            showCameraFovs,
            showWifiCoverage,
            showPresence,
            showFlights,
            showClimate,
            liveSkyEnabled,
            showOffSeasonDecor,
            showTrees,
            showDecor,
            showFurniture,
            showAppliances,
        };
        if (!prefsHydratedRef.current) {
            prefsHydratedRef.current = true;
            return;
        }
        try {
            window.localStorage.setItem(TWIN_VIEW_PREFS_STORAGE_KEY, JSON.stringify(next));
        } catch {
            // ignore storage quota errors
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
        showPresence,
        showFlights,
        showClimate,
        liveSkyEnabled,
        showOffSeasonDecor,
        showTrees,
        showDecor,
        showFurniture,
        showAppliances,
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

    const { data: stwinWallsRes } = useQuery({
        queryKey: ["twin-walls", manifest?.release_id],
        queryFn: twinApi.walls,
        enabled: Boolean(manifest),
        staleTime: 60_000,
        retry: false,
    });

    const { data: stwinWiringRes } = useQuery({
        queryKey: ["twin-wiring", manifest?.release_id],
        queryFn: twinApi.wiring,
        enabled: Boolean(manifest),
        staleTime: 60_000,
        retry: false,
    });

    const { data: stwinCatalogRes } = useQuery({
        queryKey: ["twin-catalog", manifest?.release_id],
        queryFn: twinApi.catalog,
        enabled: Boolean(manifest),
        staleTime: 60_000,
        retry: false,
    });

    const { data: stwinMaterialsRes } = useQuery({
        queryKey: ["twin-materials", manifest?.release_id],
        queryFn: twinApi.materials,
        enabled: Boolean(manifest),
        staleTime: 60_000,
        retry: false,
    });

    const { data: stwinEventsRes } = useQuery({
        queryKey: ["twin-events", manifest?.release_id],
        queryFn: twinApi.events,
        enabled: Boolean(manifest),
        staleTime: 60_000,
        retry: false,
    });

    const stwinEvents = useMemo<ReadonlyArray<TwinSeasonalEvent>>(
        () => stwinEventsRes?.events ?? [],
        [stwinEventsRes],
    );
    const activeSeasonalEvent = useMemo(
        () =>
            activeSeasonalEventId
                ? (stwinEvents.find((e) => e.event_id === activeSeasonalEventId) ?? null)
                : null,
        [activeSeasonalEventId, stwinEvents],
    );

    const { data: hostResources } = useQuery({
        queryKey: ["system-host-resources"],
        queryFn: api.getHostResources,
        staleTime: 10_000,
        retry: false,
    });

    const stwinCatalogPrefabs = useMemo(
        () => stwinCatalogRes?.items ?? stwinCatalogRes?.prefabs ?? [],
        [stwinCatalogRes],
    );
    const stwinElectricalPrefabs = useMemo(
        () => stwinCatalogPrefabs.filter((p) => p.category !== "landscape_tree"),
        [stwinCatalogPrefabs],
    );
    const stwinTreePrefabs = useMemo(
        () => stwinCatalogPrefabs.filter((p) => p.category === "landscape_tree"),
        [stwinCatalogPrefabs],
    );
    const stwinWires = useMemo(() => stwinWiringRes?.wires ?? [], [stwinWiringRes]);
    const stwinWalls = useMemo(() => stwinWallsRes?.walls ?? [], [stwinWallsRes]);
    const stwinMaterials = stwinMaterialsRes?.present ? stwinMaterialsRes : null;

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: events = [] } = useQuery(sentinelQueries.events());
    const { data: replayEvents = [] } = useQuery({
        queryKey: ["twin-replay-events", replayRangeHours],
        queryFn: async () => {
            try {
                return await twinApi.motionEvents(replayRangeHours, 800);
            } catch {
                return api.listEvents({ limit: 400 });
            }
        },
        enabled: replayMode,
        staleTime: 15_000,
    });
    const { data: houseAssets = [] } = useQuery({
        queryKey: ["house-assets"],
        queryFn: () => api.houseListAssets(),
        staleTime: 60_000,
        retry: false,
    });
    const { data: houseCircuits = [] } = useQuery({
        queryKey: ["house-circuits"],
        queryFn: () => api.houseListCircuits(),
        enabled: xrayMode === "circuits" || wallWiringMode,
        staleTime: 60_000,
        retry: false,
    });
    const { data: serverWallWiring = EMPTY_WALL_WIRING_STATE } = useQuery({
        queryKey: ["twin-wall-wiring"],
        queryFn: loadTwinWallWiringState,
        staleTime: 60_000,
    });
    const wallWiringState = wallWiringDraft ?? serverWallWiring;
    const { data: houseRelationships = [] } = useQuery({
        queryKey: ["house-relationships"],
        queryFn: () => api.houseListRelationships(),
        enabled: xrayMode === "circuits",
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
    const { data: serverHiddenAssets = [] } = useQuery({
        queryKey: ["twin-hidden-assets"],
        queryFn: loadTwinHiddenAssetIds,
        staleTime: 60_000,
    });
    const userHiddenAssets = hiddenAssetsDraft ?? serverHiddenAssets;
    const { data: serverAmbientState = EMPTY_AMBIENT_LIGHTING_STATE } = useQuery({
        queryKey: ["twin-ambient-lighting"],
        queryFn: loadTwinAmbientLighting,
        staleTime: 60_000,
    });
    const ambientState = ambientDraft ?? serverAmbientState;

    const { data: serverLibraryRes } = useQuery({
        queryKey: ["twin-library-assets"],
        queryFn: twinApi.libraryList,
        staleTime: 30_000,
        retry: false,
    });
    const { data: serverLibraryState = EMPTY_ASSET_LIBRARY_STATE } = useQuery({
        queryKey: ["twin-asset-library-state"],
        queryFn: loadTwinAssetLibraryState,
        staleTime: 60_000,
    });
    const libraryState = libraryStateDraft ?? serverLibraryState;
    const libraryCatalog = useMemo(
        () => mergeLibraryCatalog(serverLibraryRes?.assets ?? [], stwinTreePrefabs),
        [serverLibraryRes, stwinTreePrefabs],
    );
    const libraryCatalogById = useMemo(
        () => new Map(libraryCatalog.map((item) => [item.id, item])),
        [libraryCatalog],
    );

    const persistLibraryState = useCallback(
        (next: TwinAssetLibraryState, immediate = false) => {
            setLibraryStateDraft(next);
            queryClient.setQueryData(["twin-asset-library-state"], next);
            if (librarySaveTimerRef.current !== null) {
                window.clearTimeout(librarySaveTimerRef.current);
                librarySaveTimerRef.current = null;
            }
            const flush = () => {
                void saveTwinAssetLibraryState(next).catch(() => {
                    toast.err("Could not save 3D library placements");
                });
            };
            if (immediate) flush();
            else librarySaveTimerRef.current = window.setTimeout(flush, 350);
        },
        [queryClient],
    );

    const handleUploadLibraryGlb = useCallback(
        (file: File, name: string, category: TwinLibraryCategory) => {
            setUploadingGlb(true);
            void twinApi
                .libraryUpload(file, { name, category, source: "upload" })
                .then((created) => {
                    void queryClient.invalidateQueries({ queryKey: ["twin-library-assets"] });
                    toast.ok(
                        serverLibraryRes?.nas_configured
                            ? `Added "${created.name}" to 3D Library & mirrored to NAS`
                            : `Added "${created.name}" to 3D Asset Library`,
                    );
                })
                .catch((err: unknown) => {
                    const msg = err instanceof Error ? err.message : "Failed to upload .glb";
                    toast.err(msg);
                })
                .finally(() => setUploadingGlb(false));
        },
        [queryClient, serverLibraryRes?.nas_configured],
    );

    const handleDeleteLibraryAsset = useCallback(
        (libraryAssetId: string) => {
            void twinApi
                .libraryDelete(libraryAssetId)
                .then(() => {
                    void queryClient.invalidateQueries({ queryKey: ["twin-library-assets"] });
                    toast.info("Removed model from 3D Asset Library");
                })
                .catch(() => {
                    toast.err("Could not delete library model");
                });
        },
        [queryClient],
    );

    const handleSaveNasFolder = useCallback(
        (folderPath: string) => {
            void twinApi
                .librarySetNasFolder(folderPath.trim() || null)
                .then(() => {
                    void queryClient.invalidateQueries({ queryKey: ["twin-library-assets"] });
                    toast.ok("Updated NAS 3D Library folder");
                })
                .catch((err: unknown) => {
                    const msg = err instanceof Error ? err.message : "Could not save NAS folder";
                    toast.err(msg);
                });
        },
        [queryClient],
    );

    const handleSyncNasLibrary = useCallback(
        (folderPath?: string) => {
            setSyncingNas(true);
            void twinApi
                .librarySyncNas(folderPath?.trim() || null)
                .then((res) => {
                    void queryClient.invalidateQueries({ queryKey: ["twin-library-assets"] });
                    toast.ok(res.summary || "Synced 3D Asset Library with NAS");
                })
                .catch((err: unknown) => {
                    const msg = err instanceof Error ? err.message : "NAS sync failed";
                    toast.err(msg);
                })
                .finally(() => setSyncingNas(false));
        },
        [queryClient],
    );

    const handleSetAssetSwap = useCallback(
        (assetId: string, swap: TwinAssetSwap | null) => {
            const nextSwaps = { ...libraryState.swaps };
            if (swap) {
                nextSwaps[assetId] = swap;
            } else {
                delete nextSwaps[assetId];
            }
            persistLibraryState({ ...libraryState, swaps: nextSwaps });
        },
        [libraryState, persistLibraryState],
    );

    const handleUpdatePlacedAsset = useCallback(
        (placedId: string, patch: Partial<TwinPlacedLibraryAsset>) => {
            persistLibraryState({
                ...libraryState,
                placed: libraryState.placed.map((p) => (p.id === placedId ? { ...p, ...patch } : p)),
            });
        },
        [libraryState, persistLibraryState],
    );

    const handleRemovePlacedAsset = useCallback(
        (placedId: string) => {
            persistLibraryState(
                {
                    ...libraryState,
                    placed: libraryState.placed.filter((p) => p.id !== placedId),
                },
                true,
            );
            setSelectedPlacedAssetId((prev) => (prev === placedId ? null : prev));
            toast.info("Removed prop from 3D House");
        },
        [libraryState, persistLibraryState],
    );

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
                setShowPresence(p.showPresence);
                setShowFlights(p.showFlights);
                setShowClimate(p.showClimate);
                setLiveSkyEnabled(p.liveSkyEnabled);
                setShowOffSeasonDecor(p.showOffSeasonDecor);
                setShowTrees(p.showTrees);
                setShowDecor(p.showDecor);
                setShowFurniture(p.showFurniture);
                setShowAppliances(p.showAppliances);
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

    const effectiveSeasonalRules = useMemo<Record<string, TwinSeasonalRule>>(() => {
        const merged: Record<string, TwinSeasonalRule> = {};
        if (scene) {
            for (const eq of scene.equipment) {
                if (eq.asset.asset_category !== "seasonal" && !eq.asset.specs_json) continue;
                let seasonTag: string | null = null;
                let isSeasonalFlag = eq.asset.asset_category === "seasonal";
                if (eq.asset.specs_json) {
                    try {
                        const specs = JSON.parse(eq.asset.specs_json) as Record<string, unknown>;
                        if (specs.seasonal === true) isSeasonalFlag = true;
                        if (typeof specs.season === "string") {
                            seasonTag = specs.season;
                            if (specs.rig_target !== "seasonal_foliage") {
                                isSeasonalFlag = true;
                            }
                        }
                    } catch {
                        // ignore non-JSON specs
                    }
                }
                if (!isSeasonalFlag) continue;
                const preset: TwinSeasonalRule["preset"] =
                    seasonTag === "autumn" || seasonTag === "fall" || seasonTag === "fall_halloween"
                        ? "fall_halloween"
                        : seasonTag === "spring"
                          ? "spring"
                          : seasonTag === "summer"
                            ? "summer"
                            : "winter_holiday";
                merged[eq.asset.id] = { preset };
            }
        }
        return { ...merged, ...seasonalRules };
    }, [scene, seasonalRules]);

    const eventSeasonOverride: TwinSeason | null = useMemo(() => {
        if (!activeSeasonalEvent) return null;
        const s = activeSeasonalEvent.season.toLowerCase();
        if (s.includes("winter") || s.includes("holiday")) return "winter";
        if (s.includes("autumn") || s.includes("fall")) return "autumn";
        if (s.includes("spring")) return "spring";
        if (s.includes("summer")) return "summer";
        return null;
    }, [activeSeasonalEvent]);

    const activeSeason: TwinSeason = useMemo(
        () =>
            eventSeasonOverride ??
            (seasonMode === "auto" ? getActiveSeasonForDate(new Date(clockMinute * 60_000)) : seasonMode),
        [eventSeasonOverride, seasonMode, clockMinute],
    );

    const sceneLayerCounts = useMemo(() => {
        let trees = 0;
        let decor = 0;
        let furniture = 0;
        let appliances = 0;
        for (const eq of scene?.equipment ?? []) {
            const cls = eq.model.equipment_class ?? "";
            if (TREE_EQUIPMENT_CLASSES.has(cls)) trees += 1;
            else if (DECOR_EQUIPMENT_CLASSES.has(cls)) decor += 1;
            else if (FURNITURE_EQUIPMENT_CLASSES.has(cls)) furniture += 1;
            else if (APPLIANCE_EQUIPMENT_CLASSES.has(cls)) appliances += 1;
        }
        for (const placed of libraryState.placed) {
            const cat = libraryCatalogById.get(placed.libraryAssetId)?.category;
            const isTree =
                placed.libraryAssetId.includes("tree") ||
                (cat === "yard" && /tree|pine|oak|maple|spruce|redbud|locust|dogwood/i.test(placed.name));
            if (isTree) trees += 1;
            else if (cat === "seasonal" || cat === "decor") decor += 1;
            else if (cat === "furniture" || cat === "yard") furniture += 1;
            else if (cat === "appliance") appliances += 1;
        }
        return { trees, decor, furniture, appliances };
    }, [scene, libraryState.placed, libraryCatalogById]);

    const hiddenAssetIds = useMemo<ReadonlySet<string>>(() => {
        const hidden = new Set<string>(userHiddenAssets);
        if (!showTrees || !showDecor || !showFurniture || !showAppliances) {
            for (const eq of scene?.equipment ?? []) {
                const cls = eq.model.equipment_class ?? "";
                if (
                    (!showTrees && TREE_EQUIPMENT_CLASSES.has(cls)) ||
                    (!showDecor && DECOR_EQUIPMENT_CLASSES.has(cls)) ||
                    (!showFurniture && FURNITURE_EQUIPMENT_CLASSES.has(cls)) ||
                    (!showAppliances && APPLIANCE_EQUIPMENT_CLASSES.has(cls))
                ) {
                    hidden.add(eq.asset.id);
                }
            }
            for (const placed of libraryState.placed) {
                const cat = libraryCatalogById.get(placed.libraryAssetId)?.category;
                const isTree =
                    placed.libraryAssetId.includes("tree") ||
                    (cat === "yard" && /tree|pine|oak|maple|spruce|redbud|locust|dogwood/i.test(placed.name));
                if (
                    (!showTrees && isTree) ||
                    (!showDecor && (cat === "seasonal" || cat === "decor")) ||
                    (!showFurniture && !isTree && (cat === "furniture" || cat === "yard")) ||
                    (!showAppliances && cat === "appliance")
                ) {
                    hidden.add(placed.id);
                }
            }
        }
        if (!showOffSeasonDecor) {
            const evalDate = eventSeasonOverride
                ? representativeDateForSeason(eventSeasonOverride)
                : seasonMode === "auto"
                  ? new Date(clockMinute * 60_000)
                  : representativeDateForSeason(seasonMode);
            for (const [assetId, rule] of Object.entries(effectiveSeasonalRules)) {
                if (assetId === selectedAssetId || assetId === selectedPlacedAssetId) continue; // Keep visible while actively inspecting/editing
                if (!isSeasonalRuleActive(rule, evalDate)) {
                    hidden.add(assetId);
                }
            }
        }
        return hidden;
    }, [
        userHiddenAssets,
        showTrees,
        showDecor,
        showFurniture,
        showAppliances,
        scene,
        libraryState.placed,
        libraryCatalogById,
        effectiveSeasonalRules,
        showOffSeasonDecor,
        eventSeasonOverride,
        seasonMode,
        clockMinute,
        selectedAssetId,
        selectedPlacedAssetId,
    ]);

    const handleToggleHideAsset = useCallback(
        (assetId: string) => {
            const exists = userHiddenAssets.includes(assetId);
            const next = exists
                ? userHiddenAssets.filter((id) => id !== assetId)
                : [...userHiddenAssets, assetId];
            setHiddenAssetsDraft(next);
            queryClient.setQueryData(["twin-hidden-assets"], next);
            void saveTwinHiddenAssetIds(next).catch(() => {
                toast.err("Could not save hidden asset preference");
            });
            if (!exists) {
                setSelectedAssetId(null);
                toast.ok("Asset hidden from 3D view (restore anytime in Layers)");
            } else {
                toast.ok("Asset restored to 3D view");
            }
        },
        [userHiddenAssets, queryClient],
    );
    const { data: localWeather, location: weatherLoc, configured: weatherConfigured } = useLocalWeather();

    const { data: flightsRes } = useQuery({
        queryKey: ["twin-flights", weatherLoc.latitude, weatherLoc.longitude],
        queryFn: () => twinApi.flights(weatherLoc.latitude, weatherLoc.longitude, 18),
        enabled: showFlights && viewMode === "3d",
        refetchInterval: 15_000,
        staleTime: 12_000,
        retry: false,
    });
    const liveFlights = useMemo(() => flightsRes?.flights ?? [], [flightsRes]);
    const flightsFetchedAtMs = flightsRes?.fetched_at_ms;
    const selectedFlight = useMemo(
        () => (selectedFlightHex ? (liveFlights.find((f) => f.hex === selectedFlightHex) ?? null) : null),
        [selectedFlightHex, liveFlights],
    );

    const weatherCode = localWeather?.current?.weatherCode;
    const isDayHint = localWeather?.current?.isDay;
    const snowDepthM = localWeather?.current?.snowDepthM;
    const snowfallCm = localWeather?.current?.snowfallCm;
    const rainMm = localWeather?.current?.rainMm;
    const windSpeedMph = localWeather?.current?.windSpeed;
    // Quantize Replay sky clock to 1-minute steps so scrubbing/playback stays 60fps with zero sun-rebuild stutter
    const skyClockMs =
        replayMode && replaySyncSky ? Math.floor(replayCursorMs / 60_000) * 60_000 : clockMinute * 60_000;
    const atmosphere = useMemo(() => {
        const eventNightDate = activeSeasonalEvent?.night_recommended
            ? new Date(2025, 11, 24, 22, 30, 0)
            : new Date(skyClockMs);
        const effectiveWeatherOverride: TwinWeatherKind | null = activeSeasonalEvent?.snowfall
            ? "snow"
            : weatherPreview;
        return computeLiveAtmosphere({
            now: eventNightDate,
            latitude: weatherLoc.latitude,
            longitude: weatherLoc.longitude,
            locationConfigured: weatherConfigured,
            weatherCode,
            weatherOverride: effectiveWeatherOverride,
            isDayHint: activeSeasonalEvent?.night_recommended
                ? false
                : replayMode && replaySyncSky
                  ? null
                  : isDayHint,
            snowDepthM: activeSeasonalEvent?.snowfall ? Math.max(snowDepthM ?? 0, 0.14) : snowDepthM,
            snowfallCm: activeSeasonalEvent?.snowfall ? Math.max(snowfallCm ?? 0, 2.5) : snowfallCm,
            rainMm,
            windSpeedMph,
        });
    }, [
        activeSeasonalEvent,
        skyClockMs,
        weatherLoc.latitude,
        weatherLoc.longitude,
        weatherConfigured,
        weatherCode,
        weatherPreview,
        isDayHint,
        snowDepthM,
        snowfallCm,
        rainMm,
        windSpeedMph,
        replayMode,
        replaySyncSky,
    ]);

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

    const dismissedSet = useMemo(() => new Set(dismissedDetectionIds), [dismissedDetectionIds]);
    const visibleLiveDetections = useMemo(
        () => (showPresence ? liveDetections.filter((d) => !dismissedSet.has(d.id)) : []),
        [showPresence, liveDetections, dismissedSet],
    );

    const replayWindowEndMs = replayAnchorMs;
    const replayWindowStartMs = replayAnchorMs - replayRangeHours * 3_600_000;

    const combinedReplayEvents = useMemo(() => {
        if (!replayMode) return events;
        const byId = new Map(events.map((ev) => [ev.id, ev]));
        for (const ev of replayEvents) {
            if (!byId.has(ev.id)) byId.set(ev.id, ev);
        }
        return Array.from(byId.values());
    }, [replayMode, events, replayEvents]);

    const replayTimeline = useMemo(
        () =>
            replayMode
                ? extractReplayDetectionTimeline({
                      events: combinedReplayEvents,
                      resourcesById,
                      resolvedCameraPins,
                      windowStartMs: replayWindowStartMs,
                      windowEndMs: replayWindowEndMs,
                      simulated: simulatedDetections,
                  })
                : [],
        [
            replayMode,
            combinedReplayEvents,
            resourcesById,
            resolvedCameraPins,
            replayWindowStartMs,
            replayWindowEndMs,
            simulatedDetections,
        ],
    );

    const replayActiveDetections = useMemo(
        () => (replayMode && showPresence ? getDetectionsAtReplayTime(replayTimeline, replayCursorMs) : []),
        [replayMode, showPresence, replayTimeline, replayCursorMs],
    );

    const rawViewportDetections = replayMode ? replayActiveDetections : visibleLiveDetections;

    const motionTierDecision = useMemo(
        () =>
            evaluateMotionRenderTier({
                mode: motionFidelityMode,
                hardwareCores: clientCaps.hardwareCores,
                deviceMemoryGb: clientCaps.deviceMemoryGb,
                isMobileDevice: clientCaps.isMobileDevice,
                prefersReducedMotion: clientCaps.prefersReducedMotion,
                saveData: clientCaps.saveData,
                measuredFps,
                hostCpuPct: hostResources?.cpu_used_pct ?? null,
                hostRamPct: hostResources?.ram_used_pct ?? null,
                poseCircuitTripped,
            }),
        [motionFidelityMode, clientCaps, measuredFps, hostResources, poseCircuitTripped],
    );

    // Lazily extract real 17-joint pose in-browser (debounced 550ms so scrubbing Replay never triggers inference!)
    useEffect(() => {
        if (motionTierDecision.tier !== "skeleton_pose") return;
        const candidate = rawViewportDetections.find((det) => {
            if (det.kind !== "person" && det.kind !== "doorbell") return false;
            if (!det.protectEventId && det.id.startsWith("sim-")) return false;
            const key = det.protectEventId
                ? `${det.resourceId}:${det.protectEventId}`
                : `${det.resourceId}:ts:${Math.round(det.timestampMs / 1000)}`;
            return getCachedEventPose(key) === undefined;
        });
        if (!candidate) return;

        let cancelled = false;
        const cacheKey = candidate.protectEventId
            ? `${candidate.resourceId}:${candidate.protectEventId}`
            : `${candidate.resourceId}:ts:${Math.round(candidate.timestampMs / 1000)}`;
        const thumbUrl = candidate.protectEventId
            ? `/api/v1/resources/${encodeURIComponent(candidate.resourceId)}/events/${encodeURIComponent(candidate.protectEventId)}/thumbnail`
            : `/api/v1/resources/${encodeURIComponent(candidate.resourceId)}/snapshot-at?ts=${Math.round(candidate.timestampMs)}`;
        const timer = window.setTimeout(() => {
            if (cancelled) return;
            void extractPoseFromEventThumbnail(cacheKey, thumbUrl).then((pose) => {
                if (cancelled) return;
                if (pose) {
                    setPoseByEventKey((prev) => (prev[cacheKey] ? prev : { ...prev, [cacheKey]: pose }));
                }
                if (isPoseCircuitTripped()) {
                    setPoseCircuitTripped(true);
                }
            });
        }, 550);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [motionTierDecision.tier, rawViewportDetections]);

    const activeViewportDetections = useMemo(() => {
        if (motionTierDecision.tier !== "skeleton_pose" || Object.keys(poseByEventKey).length === 0) {
            return rawViewportDetections;
        }
        return rawViewportDetections.map((det) => {
            const key = det.protectEventId
                ? `${det.resourceId}:${det.protectEventId}`
                : `${det.resourceId}:ts:${Math.round(det.timestampMs / 1000)}`;
            const pose = poseByEventKey[key];
            return pose ? { ...det, poseKeypoints: pose } : det;
        });
    }, [motionTierDecision.tier, poseByEventKey, rawViewportDetections]);

    const activeMotionTrails = useMemo(() => {
        if (!showPresence) return [];
        if (replayMode) {
            return buildMotionTrails(replayTimeline, replayCursorMs, 90_000);
        }
        const liveHist = extractReplayDetectionTimeline({
            events,
            resourcesById,
            resolvedCameraPins,
            windowStartMs: effectivePresenceNowMs - 90_000,
            windowEndMs: effectivePresenceNowMs + 5_000,
            simulated: simulatedDetections,
        });
        return buildMotionTrails(liveHist, effectivePresenceNowMs, 90_000);
    }, [
        showPresence,
        replayMode,
        replayTimeline,
        replayCursorMs,
        events,
        resourcesById,
        resolvedCameraPins,
        effectivePresenceNowMs,
        simulatedDetections,
    ]);

    const roomClimates = useMemo<TwinRoomClimateBadge[]>(() => {
        if (!showClimate || !scene) return [];
        const tempResources = resources.filter((r) => {
            const st = (r.state ?? {}) as Record<string, unknown>;
            return (
                typeof st.current_temperature_f === "number" ||
                typeof st.temperature_f === "number" ||
                typeof st.temperature === "number"
            );
        });
        if (tempResources.length === 0) return [];

        const badges: TwinRoomClimateBadge[] = [];
        for (const room of scene.rooms) {
            const floorId = room.parent_id ?? room.floor_id ?? "fl_main";
            if (floorId === "fl_site" || floorId === "fl_exterior" || floorId === "fl_framing") continue;
            const center = getRoomCenterGltf(room);
            if (!center) continue;
            const normRoom = room.name.toLowerCase();
            // Match a room-specific sensor/thermostat by name, or fall back to main thermostat for Living/Kitchen
            let matched = tempResources.find((r) => {
                const rn = r.name.toLowerCase();
                return normRoom.split(/\s+/).some((tok) => tok.length >= 4 && rn.includes(tok));
            });
            if (!matched && (normRoom.includes("living") || normRoom.includes("kitchen"))) {
                matched = tempResources.find((r) => String(r.kind) === "thermostat") ?? tempResources[0];
            }
            if (!matched) continue;
            const st = (matched.state ?? {}) as Record<string, unknown>;
            const rawTemp =
                typeof st.current_temperature_f === "number"
                    ? st.current_temperature_f
                    : typeof st.temperature_f === "number"
                      ? st.temperature_f
                      : typeof st.temperature === "number"
                        ? st.temperature < 42
                            ? (st.temperature * 9) / 5 + 32
                            : st.temperature
                        : null;
            if (rawTemp === null || !Number.isFinite(rawTemp)) continue;
            const humidityPct =
                typeof st.humidity === "number"
                    ? st.humidity
                    : typeof st.relative_humidity === "number"
                      ? st.relative_humidity
                      : undefined;
            const tintHex = rawTemp < 67 ? "#38bdf8" : rawTemp > 73 ? "#f97316" : "#34d399";
            badges.push({
                roomId: room.id,
                floorId,
                tempLabel: `${Math.round(rawTemp)}°F`,
                humidityPct,
                tintHex,
                worldPos: center,
            });
        }
        return badges;
    }, [showClimate, scene, resources]);

    // 10Hz React playback clock while replaying motion timeline (keeps React feather-light while Three.js animates at 60fps!)
    useEffect(() => {
        if (!replayMode || !replayPlaying) return;
        let lastTick = performance.now();
        const intervalId = window.setInterval(() => {
            const now = performance.now();
            const dt = Math.min(350, Math.max(0, now - lastTick));
            lastTick = now;
            setReplayCursorMs((prev) => {
                const next = prev + dt * replaySpeed;
                if (next >= replayWindowEndMs) {
                    setReplayPlaying(false);
                    return replayWindowEndMs;
                }
                return next;
            });
        }, 100);
        return () => window.clearInterval(intervalId);
    }, [replayMode, replayPlaying, replaySpeed, replayWindowEndMs]);

    const handleEnterReplay = useCallback(() => {
        const now = Math.max(Date.now(), latestEventMs);
        setReplayAnchorMs(now);
        const startMs = now - replayRangeHours * 3_600_000;
        const initialTimeline = extractReplayDetectionTimeline({
            events,
            resourcesById,
            resolvedCameraPins,
            windowStartMs: startMs,
            windowEndMs: now,
            simulated: simulatedDetections,
        });
        const latestDet = initialTimeline[initialTimeline.length - 1];
        setReplayCursorMs(latestDet ? latestDet.timestampMs : now - 120_000);
        setReplayPlaying(false);
        setShowPresence(true);
        setReplayMode(true);
        setMobileControlsOpen(false);
        setShowDevicesDrawer(false);
    }, [latestEventMs, replayRangeHours, events, resourcesById, resolvedCameraPins, simulatedDetections]);

    const handleExitReplay = useCallback(() => {
        setReplayPlaying(false);
        setSelectedReplayEventId(null);
        setReplayMode(false);
    }, []);

    const handleReplayRangeChange = useCallback(
        (hours: TwinReplayRangeHours) => {
            const now = Math.max(Date.now(), latestEventMs);
            setReplayRangeHours(hours);
            setReplayAnchorMs(now);
            const nextStart = now - hours * 3_600_000;
            setReplayCursorMs((prev) => Math.max(nextStart, Math.min(now, prev)));
        },
        [latestEventMs],
    );

    const handlePlayReplayEvent = useCallback(
        (ev: { id: string; timestampMs: number }) => {
            const leadInMs = Math.max(replayWindowStartMs, ev.timestampMs - 2_000);
            setReplayCursorMs(leadInMs);
            setSelectedReplayEventId(ev.id);
            setShowPresence(true);
            setReplayPlaying(true);
        },
        [replayWindowStartMs],
    );

    const handleJumpPrevEvent = useCallback(() => {
        if (replayTimeline.length === 0) return;
        const prev = [...replayTimeline].reverse().find((ev) => ev.timestampMs < replayCursorMs - 1500);
        const target = prev ?? replayTimeline[0]!;
        handlePlayReplayEvent(target);
    }, [replayTimeline, replayCursorMs, handlePlayReplayEvent]);

    const handleJumpNextEvent = useCallback(() => {
        if (replayTimeline.length === 0) return;
        const next = replayTimeline.find((ev) => ev.timestampMs > replayCursorMs + 1500);
        const target = next ?? replayTimeline[replayTimeline.length - 1]!;
        handlePlayReplayEvent(target);
    }, [replayTimeline, replayCursorMs, handlePlayReplayEvent]);

    const handleDismissDetection = useCallback((detectionId: string) => {
        setDismissedDetectionIds((prev) => (prev.includes(detectionId) ? prev : [...prev, detectionId]));
    }, []);

    // Tick every 2s ONLY while active detections exist (so detections expire smoothly & GPU stays 0% idle otherwise)
    useEffect(() => {
        if (replayMode || (liveDetections.length === 0 && simulatedDetections.length === 0)) return;
        const id = window.setInterval(() => setPresenceNowMs(Date.now()), 2000);
        return () => window.clearInterval(id);
    }, [replayMode, liveDetections.length, simulatedDetections.length]);

    const handleSimulateDetection = useCallback((resourceId: string, kind: TwinDetectionKind) => {
        const now = Date.now();
        setPresenceNowMs(now);
        setShowPresence(true);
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
        for (const p of libraryState.placed) {
            const eff = resolveEffectiveAmbientConfig(p.id, ambientState);
            if (!eff) continue;
            const isOn = evaluateAmbientLightOn(eff.config, atmosphere, now);
            const presetMeta = AMBIENT_COLOR_PRESETS[eff.config.colorPreset];
            const colorHex = eff.config.colorPreset === "custom" ? eff.config.colorHex : presetMeta.hex;
            out.push({
                assetId: p.id,
                positionZUp: [p.positionZUp[0], p.positionZUp[1], p.positionZUp[2] + p.zOffsetM + 0.65],
                sizeX: p.libraryAssetId === "builtin:string_light_strand" ? 2.6 * p.scale : 0.6 * p.scale,
                sizeY: 0.6 * p.scale,
                sizeZ: 1.0 * p.scale,
                floorId: p.floorId,
                isOn,
                colorHex,
                brightnessPct: eff.config.brightnessPct,
                festiveMulti: Boolean(presetMeta.festiveMulti),
            });
        }
        return out;
    }, [
        scene,
        clockMinute,
        pinByAssetId,
        resourcesById,
        ambientState,
        atmosphere,
        roomFloorById,
        libraryState.placed,
    ]);

    const activePresets = useMemo<TwinCameraPreset[]>(() => {
        const hasLegacyFloors = Boolean(
            scene?.floors.some((f) => f.id === "fl_lower") && scene?.floors.some((f) => f.id === "fl_main"),
        );
        if (hasLegacyFloors || !scene) {
            if (activeFloor === "all" || activeFloor === "fl_exterior" || activeFloor === "fl_site") {
                return [...CURATED_CAMERA_PRESETS.filter((p) => p.floorId === "all")];
            }
            if (activeFloor === "fl_lower" || activeFloor === "fl_main") {
                return [...CURATED_CAMERA_PRESETS.filter((p) => p.floorId === activeFloor)];
            }
            return [...CURATED_CAMERA_PRESETS.filter((p) => p.floorId === "all")];
        }

        // Dynamic room-derived camera presets for any `.stwin` residence (e.g. Alder Ridge House)
        const interiorRooms = scene.rooms.filter((r) => {
            const fl = r.parent_id ?? r.floor_id ?? "";
            return fl !== "fl_site" && fl !== "fl_exterior" && fl !== "fl_framing";
        });
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let maxZ = 5.0;
        for (const r of interiorRooms) {
            if (
                typeof r.bbox_min_x === "number" &&
                typeof r.bbox_max_x === "number" &&
                typeof r.bbox_min_y === "number" &&
                typeof r.bbox_max_y === "number"
            ) {
                minX = Math.min(minX, r.bbox_min_x);
                maxX = Math.max(maxX, r.bbox_max_x);
                minY = Math.min(minY, r.bbox_min_y);
                maxY = Math.max(maxY, r.bbox_max_y);
                if (typeof r.bbox_max_z === "number") maxZ = Math.max(maxZ, r.bbox_max_z);
            }
        }
        const cx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 10.5;
        const cy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 5.5;
        const cz = Math.max(2.6, maxZ * 0.45);
        const span = Number.isFinite(minX) ? Math.max(18, Math.hypot(maxX - minX, maxY - minY)) : 24;

        if (activeFloor === "all" || activeFloor === "fl_exterior" || activeFloor === "fl_site") {
            return [
                {
                    id: "front",
                    label: "Front",
                    floorId: "all",
                    targetZUp: [cx, cy, cz],
                    yawDeg: -26,
                    pitchDeg: 22,
                    dist: span * 1.12,
                },
                {
                    id: "rear",
                    label: "Rear Deck",
                    floorId: "all",
                    targetZUp: [cx, cy + 1.5, cz],
                    yawDeg: 152,
                    pitchDeg: 24,
                    dist: span * 1.1,
                },
                {
                    id: "aerial",
                    label: "Aerial",
                    floorId: "all",
                    targetZUp: [cx, cy, cz * 0.75],
                    yawDeg: -38,
                    pitchDeg: 46,
                    dist: span * 1.25,
                },
            ];
        }

        return interiorRooms
            .filter((r) => (r.parent_id ?? r.floor_id) === activeFloor)
            .slice(0, 6)
            .map((r) => {
                const rx =
                    typeof r.bbox_min_x === "number" && typeof r.bbox_max_x === "number"
                        ? (r.bbox_min_x + r.bbox_max_x) * 0.5
                        : cx;
                const ry =
                    typeof r.bbox_min_y === "number" && typeof r.bbox_max_y === "number"
                        ? (r.bbox_min_y + r.bbox_max_y) * 0.5
                        : cy;
                const rz =
                    typeof r.bbox_min_z === "number" && typeof r.bbox_max_z === "number"
                        ? r.bbox_min_z + (r.bbox_max_z - r.bbox_min_z) * 0.4
                        : 1.4;
                return {
                    id: `room_${r.id}`,
                    label: r.name.replace(/Double-Height |2-Car EV |Gallery /g, ""),
                    floorId: activeFloor,
                    targetZUp: [rx, ry, rz] as [number, number, number],
                    yawDeg: -28,
                    pitchDeg: 34,
                    dist: 8.5,
                };
            });
    }, [activeFloor, scene]);

    const flyToPose = useCallback(
        (target: [number, number, number], position: [number, number, number], preserveAzimuth = false) => {
            seqRef.current += 1;
            setCameraCommand({ seq: seqRef.current, target, position, preserveAzimuth });
        },
        [],
    );

    const stopActiveClipRecording = useCallback(async (download: boolean) => {
        const rec = clipRecorderRef.current;
        clipRecorderRef.current = null;
        setIsRecordingClip(false);
        if (!rec) return;
        if (download) {
            const ok = await rec.stopAndDownload();
            if (ok) {
                toast.ok("Saved 3D event video clip!");
            }
        } else {
            rec.cancel();
        }
    }, []);

    const handleSelectSeasonalEvent = useCallback(
        (ev: TwinSeasonalEvent) => {
            void stopActiveClipRecording(false);
            setReplayMode(false);
            setReplayPlaying(false);
            setSelectedAssetId(null);
            setSelectedPinResourceId(null);
            setSelectedPlacedAssetId(null);
            setShowDevicesDrawer(false);
            setMobileControlsOpen(false);
            setActiveFloor("all");
            setWallsCutaway(false);
            setViewMode("3d");
            setLiveSkyEnabled(true);
            setActiveSeasonalEventId(ev.event_id);
            captureBridgeRef.current?.seekSeasonalEvent(0);
            setSeasonalEventPlaying(true);
            if (ev.camera_preset) {
                const pose = computeEventCameraPose(ev.camera_preset);
                flyToPose(pose.target, pose.position);
            }
        },
        [flyToPose, stopActiveClipRecording],
    );

    const handleEnterSeasonalEvents = useCallback(() => {
        if (stwinEvents.length === 0) return;
        const preferred = stwinEvents.find((e) => e.event_id === "evt_santa_roof_landing") ?? stwinEvents[0]!;
        handleSelectSeasonalEvent(preferred);
    }, [stwinEvents, handleSelectSeasonalEvent]);

    const handleExitSeasonalEvents = useCallback(() => {
        void stopActiveClipRecording(false);
        setSeasonalEventPlaying(false);
        setActiveSeasonalEventId(null);
    }, [stopActiveClipRecording]);

    const handleReframeEventCamera = useCallback(() => {
        if (!activeSeasonalEvent?.camera_preset) return;
        const pose = computeEventCameraPose(activeSeasonalEvent.camera_preset);
        setViewMode("3d");
        flyToPose(pose.target, pose.position);
    }, [activeSeasonalEvent, flyToPose]);

    const handleToggleRecordClip = useCallback(() => {
        if (isRecordingClip) {
            void stopActiveClipRecording(true);
            return;
        }
        if (!activeSeasonalEvent) return;
        const bridge = captureBridgeRef.current;
        const canvas = bridge?.getCanvas();
        if (!bridge || !canvas) {
            toast.err("3D canvas is not ready to record yet");
            return;
        }
        if (activeSeasonalEvent.camera_preset) {
            const pose = computeEventCameraPose(activeSeasonalEvent.camera_preset);
            flyToPose(pose.target, pose.position);
        }
        const handle = startEventClipRecording({
            sourceCanvas: canvas,
            event: activeSeasonalEvent,
            fps: activeSeasonalEvent.clip_export?.recommended_fps ?? 30,
            registerPostRender: bridge.setPostRenderSink,
        });
        if (!handle) {
            toast.err("Video clip recording is not supported in this browser");
            return;
        }
        clipRecorderRef.current = handle;
        bridge.seekSeasonalEvent(0);
        setSeasonalEventPlaying(true);
        setIsRecordingClip(true);
        toast.info(
            `Recording "${activeSeasonalEvent.title}" (${Math.round(activeSeasonalEvent.duration_s)}s)…`,
        );
    }, [activeSeasonalEvent, flyToPose, isRecordingClip, stopActiveClipRecording]);

    const handleSeasonalEventFinished = useCallback(() => {
        if (clipRecorderRef.current) {
            void stopActiveClipRecording(true);
        }
        setSeasonalEventPlaying(false);
    }, [stopActiveClipRecording]);

    // Live Dec 24 Santa Tracker Mode: automatically launch Santa's Roof Landing at midnight!
    useEffect(() => {
        if (!santaRadarEnabled || stwinEvents.length === 0) return;
        const id = window.setInterval(() => {
            const status = computeSantaTrackerStatus(new Date());
            if (
                status.isChristmasEve &&
                status.arrived &&
                activeSeasonalEventId !== "evt_santa_roof_landing"
            ) {
                const santaRoof = stwinEvents.find((e) => e.event_id === "evt_santa_roof_landing");
                if (santaRoof) {
                    handleSelectSeasonalEvent(santaRoof);
                    toast.ok("Santa just landed on the roof!");
                }
            }
        }, 1500);
        return () => window.clearInterval(id);
    }, [santaRadarEnabled, stwinEvents, activeSeasonalEventId, handleSelectSeasonalEvent]);

    useEffect(() => {
        return () => {
            clipRecorderRef.current?.cancel();
            clipRecorderRef.current = null;
        };
    }, []);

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

    const handleSelectPlacedAsset = useCallback((placedId: string | null) => {
        setSelectedPlacedAssetId(placedId);
        if (placedId) {
            setSelectedAssetId(null);
            setSelectedPinResourceId(null);
            setSelectedFlightHex(null);
            setMobileControlsOpen(false);
            if (typeof window !== "undefined" && window.innerWidth < 768) {
                setShowDevicesDrawer(false);
            }
        }
    }, []);

    const handleFocusPlacedAsset = useCallback(
        (placed: TwinPlacedLibraryAsset) => {
            if (activeFloor !== "all" && activeFloor !== placed.floorId) {
                setActiveFloor(placed.floorId);
            }
            const [tx, ty, tz] = buildingZUpToGltf(
                placed.positionZUp[0],
                placed.positionZUp[1],
                placed.positionZUp[2] + placed.zOffsetM + 0.45,
            );
            const dist = Math.max(2.6, Math.min(7.0, 3.2 * placed.scale));
            const yawRad = (((placed.yawDeg || 0) + 32) * Math.PI) / 180;
            const pitchRad = (28 * Math.PI) / 180;
            setViewMode("3d");
            flyToPose(
                [tx, ty, tz],
                [
                    tx + dist * Math.cos(pitchRad) * Math.sin(yawRad),
                    ty + dist * Math.sin(pitchRad) + 0.35,
                    tz + dist * Math.cos(pitchRad) * Math.cos(yawRad),
                ],
            );
        },
        [activeFloor, flyToPose],
    );

    const handleSelectPin = useCallback(
        (resourceId: string | null) => {
            setSelectedPinResourceId(resourceId);
            if (resourceId) {
                setSelectedAssetId(null);
                setSelectedPlacedAssetId(null);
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
            setSelectedPlacedAssetId(null);
            setMobileControlsOpen(false);
            if (typeof window !== "undefined" && window.innerWidth < 768) {
                setShowDevicesDrawer(false);
            }
        },
        [pinByAssetId, resourcesById, handleSelectPin],
    );

    const handlePlaceAtPoint = useCallback(
        (positionZUp: [number, number, number], autoYawDeg: number, floorId: string, hitAssetId?: string) => {
            // 1. Placing a brand-new 3D Asset Library prop
            if (placingLibraryAssetId) {
                const catalogItem = libraryCatalogById.get(placingLibraryAssetId);
                if (!catalogItem) {
                    setPlacingLibraryAssetId(null);
                    return;
                }
                const placedId = `placed_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
                const newPlaced: TwinPlacedLibraryAsset = {
                    id: placedId,
                    libraryAssetId: catalogItem.id,
                    name: catalogItem.name,
                    positionZUp,
                    floorId,
                    yawDeg: autoYawDeg,
                    scale: 1.0,
                    zOffsetM: 0,
                };
                persistLibraryState(
                    {
                        ...libraryState,
                        placed: [...libraryState.placed, newPlaced],
                    },
                    true,
                );
                setPlacingLibraryAssetId(null);
                setSelectedAssetId(null);
                setSelectedPinResourceId(null);
                setSelectedPlacedAssetId(placedId);
                toast.ok(`Placed "${catalogItem.name}" on 3D House`);
                return;
            }

            // 2. Moving an existing placed library prop
            if (movingPlacedAssetId) {
                const existing = libraryState.placed.find((p) => p.id === movingPlacedAssetId);
                if (existing) {
                    persistLibraryState(
                        {
                            ...libraryState,
                            placed: libraryState.placed.map((p) =>
                                p.id === movingPlacedAssetId
                                    ? { ...p, positionZUp, floorId, yawDeg: autoYawDeg }
                                    : p,
                            ),
                        },
                        true,
                    );
                    setSelectedPlacedAssetId(movingPlacedAssetId);
                    toast.ok(`Moved "${existing.name}"`);
                }
                setMovingPlacedAssetId(null);
                return;
            }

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
        [
            placingLibraryAssetId,
            movingPlacedAssetId,
            libraryCatalogById,
            libraryState,
            persistLibraryState,
            placingResourceId,
            resourcesById,
            equipmentById,
            roomFloorById,
            pinsByResourceId,
            pins,
            persistPins,
        ],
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
    const placingLibraryItem = placingLibraryAssetId
        ? (libraryCatalogById.get(placingLibraryAssetId) ?? null)
        : null;
    const selectedPlacedAsset = selectedPlacedAssetId
        ? (libraryState.placed.find((p) => p.id === selectedPlacedAssetId) ?? null)
        : null;

    // Interior room window glow at night from active Hue/LIFX/smart lights
    const roomLightGlows = useMemo(
        () => (scene ? matchRoomLightGlows(resources, pins, scene) : []),
        [resources, pins, scene],
    );

    // Active breaker circuit for Circuits X-Ray mode
    const activeXrayCircuit = useMemo(() => {
        if (xrayMode !== "circuits" || houseCircuits.length === 0) return null;
        if (selectedXrayCircuitId) {
            const found = houseCircuits.find((c) => c.id === selectedXrayCircuitId);
            if (found) return found;
        }
        return houseCircuits[0] ?? null;
    }, [xrayMode, houseCircuits, selectedXrayCircuitId]);

    // 3D House X-Ray overlay data (Emergency Shutoffs or Selected Electrical Circuit)
    const xrayOverlay = useMemo(() => {
        if (!scene || xrayMode === "off") return null;
        if (xrayMode === "shutoffs") {
            return buildEmergencyShutoffMarkers(scene, houseAssets, houseAssetLinks);
        }
        return buildCircuitXrayOverlay(
            activeXrayCircuit,
            houseRelationships,
            houseAssets,
            scene,
            houseAssetLinks,
        );
    }, [scene, xrayMode, houseAssets, houseAssetLinks, activeXrayCircuit, houseRelationships]);

    // Keyboard shortcuts T/R/S for 3D Transform Gizmo while a placed library prop is selected
    useEffect(() => {
        if (!selectedPlacedAssetId) return;
        const onKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (
                target &&
                (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
            ) {
                return;
            }
            if (e.key === "t" || e.key === "T") setGizmoMode("translate");
            else if (e.key === "r" || e.key === "R") setGizmoMode("rotate");
            else if (e.key === "s" || e.key === "S") setGizmoMode("scale");
            else if (e.key === "Escape") setGizmoMode(null);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [selectedPlacedAssetId]);

    const handleSelectXrayMarker = useCallback(
        (markerId: string) => {
            const marker = xrayOverlay?.markers.find((m) => m.id === markerId);
            if (!marker) return;
            const [tx, ty, tz] = buildingZUpToGltf(
                marker.positionZUp[0],
                marker.positionZUp[1],
                marker.positionZUp[2],
            );
            setCameraCommand({
                seq: ++seqRef.current,
                target: [tx, ty, tz],
                position: [tx + 3.4, ty + 2.6, tz + 3.8],
                preserveAzimuth: true,
            });
            if (marker.assetId) {
                setSelectedAssetId(marker.assetId);
                setSelectedPinResourceId(null);
                setSelectedPlacedAssetId(null);
            }
        },
        [xrayOverlay],
    );

    // ── Wall Wiring Studio (Grid-Locked Outlets, Switches & Draggable Wire Waypoints) ──
    const allInteriorWalls = useMemo(
        () => (scene ? extractAllInteriorWalls(scene, stwinWallsRes?.walls) : []),
        [scene, stwinWallsRes],
    );
    const selectedWall = useMemo(
        () => (selectedWallId ? (allInteriorWalls.find((w) => w.id === selectedWallId) ?? null) : null),
        [allInteriorWalls, selectedWallId],
    );

    const persistWallWiring = useCallback(
        (updater: (prev: TwinWallWiringState) => TwinWallWiringState) => {
            setWallWiringDraft((prev) => {
                const next = updater(prev ?? serverWallWiring);
                if (wallWiringSaveTimerRef.current !== null) {
                    window.clearTimeout(wallWiringSaveTimerRef.current);
                }
                wallWiringSaveTimerRef.current = window.setTimeout(() => {
                    void saveTwinWallWiringState(next).then(() => {
                        queryClient.setQueryData(["twin-wall-wiring"], next);
                    });
                }, 350);
                return next;
            });
        },
        [queryClient, serverWallWiring],
    );

    const handleSelectWallForWiring = useCallback((wall: WallPlaneSpec) => {
        setWallWiringMode(true);
        setSelectedWallId(wall.id);
        setSelectedWallFixtureId(null);
        setXrayMode("off");
        setSelectedAssetId(null);
        setSelectedPinResourceId(null);
        setSelectedPlacedAssetId(null);
        setActiveFloor(wall.floorId);
        setWallsCutaway(true);
        setMobileControlsOpen(false);

        // Fly camera smoothly dead-on facing the selected wall elevation!
        const centerZUp = wallUvToWorldZUp(wall, wall.widthM * 0.5, wall.heightM * 0.52, 0);
        const standDist = Math.max(3.2, Math.min(6.4, wall.widthM * 0.85));
        const camZUp: [number, number, number] = [
            centerZUp[0] + wall.normalZUp[0] * standDist,
            centerZUp[1] + wall.normalZUp[1] * standDist,
            centerZUp[2] + 0.55,
        ];
        const targetGltf = buildingZUpToGltf(centerZUp[0], centerZUp[1], centerZUp[2]);
        const camGltf = buildingZUpToGltf(camZUp[0], camZUp[1], camZUp[2]);
        setCameraCommand({
            seq: ++seqRef.current,
            target: targetGltf,
            position: camGltf,
            preserveAzimuth: false,
        });
    }, []);

    const handleDropWallFixture = useCallback(
        (wall: WallPlaneSpec, uM: number, vM: number) => {
            const hitOpening = isInsideWallOpening(uM, vM, wall, 0.04);
            if (hitOpening) {
                toast.err(
                    `Cannot place fixture inside ${hitOpening.label || hitOpening.kind} opening — pick a stud bay outside the frame`,
                );
                return;
            }
            const meta = WALL_FIXTURE_META[wallFixtureKind];
            const catalogMatch = stwinElectricalPrefabs.find(
                (p) =>
                    p.kind === wallFixtureKind ||
                    p.catalog_id === wallFixtureKind ||
                    p.catalog_id === `cat_${wallFixtureKind}`,
            );
            const id = `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
            const newFixture: TwinWallFixture = {
                id,
                wallId: wall.wallId,
                wallSide: wall.wallSide,
                roomId: wall.roomId,
                floorId: wall.floorId,
                kind: wallFixtureKind,
                catalogId: catalogMatch?.catalog_id ?? null,
                label: `${wall.roomName} ${meta.shortLabel}`,
                uM,
                vM,
                circuitId: null,
                amperes: meta.defaultAmps,
                createdAt: new Date().toISOString(),
            };
            persistWallWiring((prev) => ({
                ...prev,
                fixtures: [...prev.fixtures, newFixture],
            }));
            setSelectedWallFixtureId(id);
            toast.ok(`Placed ${meta.shortLabel} on ${wall.label}`);
        },
        [persistWallWiring, stwinElectricalPrefabs, wallFixtureKind],
    );

    const handleMoveWallFixture = useCallback(
        (fixtureId: string, uM: number, vM: number) => {
            persistWallWiring((prev) => ({
                ...prev,
                fixtures: prev.fixtures.map((f) => (f.id === fixtureId ? { ...f, uM, vM } : f)),
            }));
        },
        [persistWallWiring],
    );

    const handleUpdateWallFixture = useCallback(
        (fixtureId: string, patch: Partial<TwinWallFixture>) => {
            persistWallWiring((prev) => ({
                ...prev,
                fixtures: prev.fixtures.map((f) => (f.id === fixtureId ? { ...f, ...patch } : f)),
            }));
        },
        [persistWallWiring],
    );

    const handleDeleteWallFixture = useCallback(
        (fixtureId: string) => {
            persistWallWiring((prev) => ({
                ...prev,
                fixtures: prev.fixtures.filter((f) => f.id !== fixtureId),
            }));
            setSelectedWallFixtureId((cur) => (cur === fixtureId ? null : cur));
        },
        [persistWallWiring],
    );

    const handleMoveWireWaypoint = useCallback(
        (wireRunId: string, waypointIndex: number, uM: number, vM: number) => {
            persistWallWiring((prev) => ({
                ...prev,
                wireRuns: prev.wireRuns.map((run) => {
                    if (run.id !== wireRunId) return run;
                    const nextPts = run.waypointsUv.map((pt, idx) =>
                        idx === waypointIndex ? ([uM, vM] as [number, number]) : pt,
                    );
                    return { ...run, waypointsUv: nextPts };
                }),
            }));
        },
        [persistWallWiring],
    );

    const handleAutoRouteWall = useCallback(
        (chase: WallChaseLevel) => {
            if (!selectedWall) return;
            const onWall = wallWiringState.fixtures.filter(
                (f) =>
                    (f.wallId === selectedWall.wallId || f.wallId === selectedWall.id) &&
                    (f.wallSide ?? "front") === selectedWall.wallSide,
            );
            const firstCid = onWall.find((f) => f.circuitId)?.circuitId ?? null;
            const circuit = firstCid ? (houseCircuits.find((c) => c.id === firstCid) ?? null) : null;
            const run = buildAutoWallWireRun(selectedWall, onWall, chase, circuit);
            if (!run) return;
            persistWallWiring((prev) => ({
                ...prev,
                wireRuns: [
                    ...prev.wireRuns.filter(
                        (r) =>
                            !(
                                (r.wallId === selectedWall.wallId || r.wallId === selectedWall.id) &&
                                (r.wallSide ?? "front") === selectedWall.wallSide
                            ),
                    ),
                    run,
                ],
            }));
            toast.ok(`Auto-routed ${run.amperes}A wire across ${selectedWall.label}`);
        },
        [houseCircuits, persistWallWiring, selectedWall, wallWiringState.fixtures],
    );
    const movingPlacedAsset = movingPlacedAssetId
        ? (libraryState.placed.find((p) => p.id === movingPlacedAssetId) ?? null)
        : null;

    const isLoading = manifestLoading || (Boolean(manifest) && sceneLoading);
    const streamingDone = !loadProgress || loadProgress.loaded >= loadProgress.total;

    const handleFirstFrame = useCallback(() => {
        setInitialSceneReady(true);
    }, []);

    // Safety fallback so the 3D splash can never stall if streaming finished before onFirstFrame fired
    useEffect(() => {
        if (initialSceneReady || !scene || !loadProgress || loadProgress.total <= 0) return;
        if (loadProgress.loaded < loadProgress.total) return;
        const timer = window.setTimeout(() => setInitialSceneReady(true), 1200);
        return () => window.clearTimeout(timer);
    }, [initialSceneReady, scene, loadProgress]);

    if (isLoading) {
        return (
            <div className="relative isolate flex h-full min-h-[60vh] w-full flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
                <TwinLoadingSplash ready={false} progress={null} />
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
                    ? "fixed inset-0 z-[200] isolate flex h-[100dvh] w-screen flex-col overflow-hidden bg-[var(--bg-canvas)]"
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
                showFlights={showFlights}
                showClimate={showClimate}
                liveSkyEnabled={liveSkyEnabled}
                atmosphere={atmosphere}
                placementMode={Boolean(placingResourceId || placingLibraryAssetId || movingPlacedAssetId)}
                calibrationPickMode={Boolean(calibrationSession)}
                activePresets={activePresets}
                devicePins={viewportDevicePins}
                ambientLights={viewportAmbientLights}
                liveDetections={activeViewportDetections}
                motionTrails={activeMotionTrails}
                motionRenderTier={motionTierDecision.tier}
                liveFlights={liveFlights}
                flightsFetchedAtMs={flightsFetchedAtMs}
                roomClimates={roomClimates}
                roomLightGlows={roomLightGlows}
                gizmoMode={selectedPlacedAssetId ? gizmoMode : null}
                xrayMode={xrayMode}
                xrayOverlay={xrayOverlay}
                wallWiringMode={wallWiringMode}
                selectedWall={selectedWall}
                wallGridMode={wallGridMode}
                wallFixtures={wallWiringState.fixtures}
                customWireRuns={wallWiringState.wireRuns}
                selectedWallFixtureId={selectedWallFixtureId}
                allInteriorWalls={allInteriorWalls}
                catalogPrefabs={stwinElectricalPrefabs}
                stwinWires={stwinWires}
                stwinWalls={stwinWalls}
                stwinMaterials={stwinMaterials}
                activeSeason={activeSeason}
                activeSeasonalEvent={activeSeasonalEvent}
                seasonalEventPlaying={seasonalEventPlaying}
                seasonalEventLoop={!isRecordingClip}
                onSeasonalEventFinished={handleSeasonalEventFinished}
                onRegisterCaptureBridge={handleRegisterCaptureBridge}
                selectedAssetId={selectedAssetId}
                selectedPinResourceId={selectedPinResourceId}
                selectedFlightHex={selectedFlightHex}
                selectedPlacedAssetId={selectedPlacedAssetId}
                hiddenAssetIds={hiddenAssetIds}
                placedLibraryAssets={libraryState.placed}
                assetSwaps={libraryState.swaps}
                libraryCatalogById={libraryCatalogById}
                cameraCommand={cameraCommand}
                onSelectAsset={handleSelectAsset}
                onSelectPin={handleSelectPin}
                onSelectPlacedAsset={handleSelectPlacedAsset}
                onTransformPlacedAsset={(placedId, patch) => handleUpdatePlacedAsset(placedId, patch)}
                onSelectXrayMarker={handleSelectXrayMarker}
                onSelectWall={handleSelectWallForWiring}
                onDropWallFixture={handleDropWallFixture}
                onSelectWallFixture={setSelectedWallFixtureId}
                onMoveWallFixture={handleMoveWallFixture}
                onMoveWireWaypoint={handleMoveWireWaypoint}
                onSelectFlight={(hex) => {
                    setSelectedFlightHex(hex);
                    if (hex) {
                        setSelectedAssetId(null);
                        setSelectedPinResourceId(null);
                        setMobileControlsOpen(false);
                    }
                }}
                onSelectRoom={handleSelectRoom}
                onPlaceAtPoint={handlePlaceAtPoint}
                onCalibrationPickPoint={handleCalibrationPickPoint}
                onSelectPreset={handleSelectPreset}
                onLoadProgress={(loaded, total) => setLoadProgress({ loaded, total })}
                onFirstFrame={handleFirstFrame}
                onViewSettled={handleViewSettled}
                onMeasuredFps={handleMeasuredFps}
            />

            {/* Themed 3D Splash: stays up until initial meshes finish loading & first full frame paints */}
            <TwinLoadingSplash ready={initialSceneReady} progress={loadProgress} />

            {/* UNIFIED MINIMAL SPATIAL TOP HUD (Phone, Tablet & Desktop):
                - Left: Single floating glass Floor Pill (All · Site · Frame · Lower · 1st · Ext)
                - Right (md+): Just 4 clean controls — [Live | Replay], [Devices], [Layers], [Fullscreen]
                - Phone (< md): Floor Pill + Layers at top; Apple-Maps right quick rail; bottom Devices + Views */}
            <div
                className={`pointer-events-none absolute inset-x-2.5 z-20 flex items-center justify-between gap-2 md:inset-x-4 ${
                    zenFullscreen ? "twin-hud-top-safe" : "twin-hud-top-regular md:pr-14"
                }`}
            >
                <div
                    role="group"
                    aria-label="Floor isolation"
                    className="sentinel-glass-bar no-scrollbar pointer-events-auto flex h-10 min-w-0 flex-1 items-center justify-between gap-0.5 overflow-x-auto rounded-xl p-1 shadow-md md:h-10 md:flex-initial md:justify-start"
                >
                    <button
                        type="button"
                        onClick={() => handleSelectFloor("all")}
                        className={`inline-flex h-8 flex-1 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 text-[11.5px] font-semibold whitespace-nowrap transition md:flex-initial md:px-2.5 md:text-xs ${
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
                            f.id === "fl_main" || f.id === "fl_ground"
                                ? "1st"
                                : f.id === "fl_upper"
                                  ? "2nd"
                                  : f.id === "fl_exterior"
                                    ? "Ext"
                                    : f.name;
                        const fullName = f.id === "fl_exterior" ? "Ext" : f.name;
                        return (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => handleSelectFloor(f.id)}
                                className={`inline-flex h-8 flex-1 shrink-0 cursor-pointer items-center justify-center rounded-lg px-1.5 text-[11.5px] font-semibold whitespace-nowrap transition md:flex-initial md:px-2.5 md:text-xs ${
                                    active
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <span className="md:hidden">{shortName}</span>
                                <span className="hidden md:inline">{fullName}</span>
                            </button>
                        );
                    })}
                </div>

                {/* Right Controls Cluster */}
                <div className="flex shrink-0 items-center gap-1.5">
                    {/* Live / Replay / Events Mode Pill (md+) */}
                    <div
                        role="group"
                        aria-label="Live, motion replay, or seasonal events mode"
                        className="sentinel-glass-bar pointer-events-auto hidden h-10 shrink-0 items-center gap-0.5 rounded-xl p-1 shadow-md md:inline-flex"
                    >
                        <button
                            type="button"
                            onClick={() => {
                                handleExitReplay();
                                handleExitSeasonalEvents();
                            }}
                            aria-pressed={!replayMode && !activeSeasonalEvent}
                            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition ${
                                !replayMode && !activeSeasonalEvent
                                    ? "bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <span
                                aria-hidden="true"
                                className={`h-1.5 w-1.5 rounded-full ${
                                    visibleLiveDetections.length > 0
                                        ? "animate-pulse bg-orange-400"
                                        : "bg-emerald-400"
                                }`}
                            />
                            <span>Live</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                handleExitSeasonalEvents();
                                handleEnterReplay();
                            }}
                            aria-pressed={replayMode}
                            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition ${
                                replayMode
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <History className="h-3.5 w-3.5" />
                            <span>Replay</span>
                        </button>
                        {stwinEvents.length > 0 && (
                            <button
                                type="button"
                                onClick={() =>
                                    activeSeasonalEvent
                                        ? handleExitSeasonalEvents()
                                        : handleEnterSeasonalEvents()
                                }
                                aria-pressed={Boolean(activeSeasonalEvent)}
                                title="Santa Tracker & 3D Seasonal Events"
                                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition ${
                                    activeSeasonalEvent
                                        ? "bg-rose-500/90 text-white shadow-xs"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Sparkles className="h-3.5 w-3.5" />
                                <span>Events</span>
                            </button>
                        )}
                    </div>

                    {/* Devices Button (md+) */}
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
                        className={`sentinel-glass-bar pointer-events-auto hidden h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-xs font-semibold shadow-md transition active:scale-95 md:inline-flex ${
                            showDevicesDrawer
                                ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "text-[var(--text-primary)]"
                        }`}
                    >
                        <Cpu className="h-3.5 w-3.5" />
                        <span>Devices</span>
                        {pins.length > 0 && (
                            <span className="rounded-full bg-emerald-500/20 px-1.5 font-mono text-[10px] font-bold text-emerald-400">
                                {pins.length}
                            </span>
                        )}
                    </button>

                    {/* Unified Layers / Map Controls Popover Trigger (ALL viewports) */}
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
                        className={`sentinel-glass-bar pointer-events-auto relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl shadow-md transition active:scale-95 md:w-auto md:px-3 ${
                            mobileControlsOpen ||
                            wallsCutaway ||
                            wiresEnabled ||
                            viewMode === "2d" ||
                            !showTrees ||
                            !showDecor ||
                            !showFurniture ||
                            !showAppliances
                                ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "text-[var(--text-primary)]"
                        }`}
                    >
                        <SlidersHorizontal className="h-4 w-4 md:h-3.5 md:w-3.5" />
                        <span className="hidden text-xs font-semibold md:inline">Layers</span>
                    </button>

                    {/* Fullscreen Toggle (md+) */}
                    <button
                        type="button"
                        aria-pressed={zenFullscreen}
                        onClick={() => setZenFullscreen((v) => !v)}
                        title={zenFullscreen ? "Exit fullscreen (Esc)" : "Expand fullscreen"}
                        aria-label={zenFullscreen ? "Exit fullscreen" : "Expand fullscreen"}
                        className={`sentinel-glass-bar pointer-events-auto hidden h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl shadow-md transition active:scale-95 md:flex ${
                            zenFullscreen
                                ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {zenFullscreen ? <Minimize2 className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
                    </button>
                </div>
            </div>

            {/* PHONE APPLE-MAPS-STYLE RIGHT QUICK RAIL (< md): Replay, 3D/2D, Reset, Fullscreen */}
            {!mobileControlsOpen && !showDevicesDrawer && !selectedItem && !selectedPin && (
                <div
                    className={`pointer-events-none absolute right-2.5 z-20 flex flex-col gap-1.5 md:hidden ${
                        zenFullscreen ? "top-[calc(env(safe-area-inset-top,0px)+3.75rem)]" : "top-14"
                    }`}
                >
                    <div className="sentinel-glass-bar pointer-events-auto flex flex-col overflow-hidden rounded-2xl shadow-lg">
                        <button
                            type="button"
                            aria-pressed={replayMode}
                            onClick={() => {
                                handleExitSeasonalEvents();
                                if (replayMode) handleExitReplay();
                                else handleEnterReplay();
                            }}
                            aria-label={replayMode ? "Return to live view" : "Motion replay"}
                            className={`flex h-10 w-10 cursor-pointer items-center justify-center transition active:scale-95 ${
                                replayMode
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-secondary)]"
                            }`}
                        >
                            <History className="h-4 w-4" />
                        </button>
                        {stwinEvents.length > 0 && (
                            <>
                                <div className="mx-2 h-px bg-[var(--border-subtle)]/70" />
                                <button
                                    type="button"
                                    aria-pressed={Boolean(activeSeasonalEvent)}
                                    onClick={() =>
                                        activeSeasonalEvent
                                            ? handleExitSeasonalEvents()
                                            : handleEnterSeasonalEvents()
                                    }
                                    aria-label="Santa Tracker and seasonal events"
                                    className={`flex h-10 w-10 cursor-pointer items-center justify-center transition active:scale-95 ${
                                        activeSeasonalEvent
                                            ? "bg-rose-500/20 text-rose-400"
                                            : "text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <Sparkles className="h-4 w-4" />
                                </button>
                            </>
                        )}
                        <div className="mx-2 h-px bg-[var(--border-subtle)]/70" />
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

            {/* Smooth View-Transition & Floor-Switch Streaming Pill (hidden while initial 3D splash is up) */}
            {initialSceneReady && (Boolean(viewLoadingLabel) || (!streamingDone && loadProgress)) && (
                <div
                    role="status"
                    aria-live="polite"
                    className="pointer-events-none absolute top-[calc(env(safe-area-inset-top,0px)+4.25rem)] left-1/2 z-30 -translate-x-1/2"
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
                <div className="pointer-events-none absolute inset-x-3 top-[calc(env(safe-area-inset-top,0px)+4.25rem)] z-30 flex justify-center md:inset-x-auto md:left-1/2 md:-translate-x-1/2">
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

            {/* Active Detection Presence Alert Pill (with quick 1-tap dismiss) */}
            {activeViewportDetections.length > 0 &&
                !viewLoadingLabel &&
                !placingResource &&
                !calibrationSession && (
                    <div className="pointer-events-none absolute top-[calc(env(safe-area-inset-top,0px)+4.25rem)] left-1/2 z-20 -translate-x-1/2">
                        <div
                            style={{ borderColor: `${activeViewportDetections[0]!.accentHex}88` }}
                            className="sentinel-glass-bar pointer-events-auto flex items-center gap-1 rounded-full border py-1 pr-1.5 pl-3 text-xs font-semibold text-[var(--text-primary)] shadow-lg"
                        >
                            <button
                                type="button"
                                onClick={() => {
                                    const first = activeViewportDetections[0];
                                    if (first) handleSelectPin(first.resourceId);
                                }}
                                className="flex cursor-pointer items-center gap-2 transition hover:brightness-110 active:scale-95"
                            >
                                <Radar
                                    className="h-3.5 w-3.5 shrink-0 animate-pulse"
                                    style={{ color: activeViewportDetections[0]!.accentHex }}
                                />
                                <span className="whitespace-nowrap">
                                    {replayMode ? "Replay · " : ""}
                                    {activeViewportDetections[0]!.label} ·{" "}
                                    {activeViewportDetections[0]!.cameraName}
                                    {activeViewportDetections.length > 1
                                        ? ` (+${activeViewportDetections.length - 1})`
                                        : ""}
                                </span>
                            </button>
                            {!replayMode && (
                                <button
                                    type="button"
                                    onClick={() => handleDismissDetection(activeViewportDetections[0]!.id)}
                                    aria-label="Dismiss detection marker"
                                    title="Hide this detection"
                                    className="ml-0.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            )}
                        </div>
                    </div>
                )}

            {/* Click-to-Place Active Banner (Device or 3D Library Prop) */}
            {(placingResource || placingLibraryItem || movingPlacedAsset) && (
                <div className="pointer-events-none absolute inset-x-3 top-[calc(env(safe-area-inset-top,0px)+4.25rem)] z-30 flex justify-center md:inset-x-auto md:left-1/2 md:-translate-x-1/2">
                    <div className="sentinel-glass-bar pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-emerald-400/60 px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-lg">
                        <MapPin className="h-3.5 w-3.5 shrink-0 animate-bounce text-emerald-400" />
                        <span className="truncate">
                            {placingResource ? (
                                <>
                                    Tap any 3D model to link <strong>{placingResource.name}</strong>, or tap a
                                    surface to place
                                </>
                            ) : placingLibraryItem ? (
                                <>
                                    Tap any floor, porch, or yard surface to place{" "}
                                    <strong>{placingLibraryItem.name}</strong>
                                </>
                            ) : (
                                <>
                                    Tap the new location for <strong>{movingPlacedAsset?.name}</strong>
                                </>
                            )}
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                setPlacingResourceId(null);
                                setPlacingLibraryAssetId(null);
                                setMovingPlacedAssetId(null);
                            }}
                            className="shrink-0 cursor-pointer rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            {/* UNIFIED LAYERS / MAP CONTROLS POPOVER (bottom sheet on phone, crisp top-right popover on iPad & Desktop) */}
            {mobileControlsOpen && (
                <aside
                    aria-label="Map Controls"
                    className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[58dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[calc(max(1.85rem,env(safe-area-inset-top,0px)+0.75rem)+3.15rem)] md:bottom-auto md:max-h-[calc(100%-6.5rem)] md:w-[348px] ${
                        zenFullscreen
                            ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                            : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
                    }`}
                >
                    <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
                        <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
                    </div>
                    <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)]/80 px-4 py-2.5">
                        <div className="min-w-0">
                            <div className="text-sm font-semibold text-[var(--text-primary)]">
                                Map Controls
                            </div>
                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                {liveSkyEnabled ? atmosphere.label : "Studio Lighting"}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setMobileControlsOpen(false)}
                            aria-label="Close controls"
                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>

                    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
                        {/* 2x4 Layer & Projection Tiles */}
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                aria-pressed={viewMode === "2d"}
                                onClick={() => handleSwitchViewMode(viewMode === "3d" ? "2d" : "3d")}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    viewMode === "2d"
                                        ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                {viewMode === "2d" ? (
                                    <MapIcon className="h-4 w-4 shrink-0" />
                                ) : (
                                    <Box className="h-4 w-4 shrink-0" />
                                )}
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Projection</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {viewMode === "2d" ? "2D Floor Plan" : "3D Orbit"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                aria-pressed={wallsCutaway}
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
                                aria-pressed={liveSkyEnabled}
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
                                aria-pressed={showPresence}
                                onClick={() => setShowPresence((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    showPresence
                                        ? "border-orange-400/60 bg-orange-500/15 text-orange-300"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Radar className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Motion</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {showPresence ? "Presence On" : "Hidden"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                aria-pressed={showCameraFovs}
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
                                aria-pressed={showWifiCoverage}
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
                                aria-pressed={showViewsBar}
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
                                aria-pressed={showFlights}
                                onClick={() => setShowFlights((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    showFlights
                                        ? "border-sky-400/60 bg-sky-500/15 text-sky-300"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Plane className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Live Flights</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {showFlights
                                            ? liveFlights.length > 0
                                                ? `${liveFlights.length} Nearby`
                                                : "Sky Radar On"
                                            : "Hidden"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                aria-pressed={showClimate}
                                onClick={() => setShowClimate((v) => !v)}
                                className={`flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left transition active:scale-98 ${
                                    showClimate
                                        ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)]"
                                }`}
                            >
                                <Thermometer className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold">Climate</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {showClimate ? "Room Temps On" : "Hidden"}
                                    </div>
                                </div>
                            </button>

                            <button
                                type="button"
                                aria-pressed={wiresEnabled}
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

                        {/* Scene Object Visibility Toggles (Trees, Seasonal Decor, Furniture, Appliances) */}
                        <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 p-2">
                            <div className="flex items-center justify-between px-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                                <span>Scene Objects</span>
                                {(!showTrees || !showDecor || !showFurniture || !showAppliances) && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowTrees(true);
                                            setShowDecor(true);
                                            setShowFurniture(true);
                                            setShowAppliances(true);
                                        }}
                                        className="cursor-pointer text-[10.5px] font-medium text-[var(--accent)] hover:underline"
                                    >
                                        Show all
                                    </button>
                                )}
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                <button
                                    type="button"
                                    aria-pressed={showTrees}
                                    onClick={() => setShowTrees((v) => !v)}
                                    className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-left transition active:scale-98 ${
                                        showTrees
                                            ? "border-emerald-400/50 bg-emerald-500/12 text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 text-[var(--text-muted)] opacity-70"
                                    }`}
                                >
                                    <Trees
                                        className={`h-3.5 w-3.5 shrink-0 ${showTrees ? "text-emerald-400" : ""}`}
                                    />
                                    <div className="min-w-0">
                                        <div className="truncate text-[11px] font-semibold">Trees</div>
                                        <div className="text-[9.5px] opacity-75">
                                            {showTrees
                                                ? sceneLayerCounts.trees > 0
                                                    ? `${sceneLayerCounts.trees} shown`
                                                    : "Visible"
                                                : "Hidden"}
                                        </div>
                                    </div>
                                </button>

                                <button
                                    type="button"
                                    aria-pressed={showDecor}
                                    onClick={() => setShowDecor((v) => !v)}
                                    className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-left transition active:scale-98 ${
                                        showDecor
                                            ? "border-amber-400/50 bg-amber-500/12 text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 text-[var(--text-muted)] opacity-70"
                                    }`}
                                >
                                    <Sparkles
                                        className={`h-3.5 w-3.5 shrink-0 ${showDecor ? "text-amber-400" : ""}`}
                                    />
                                    <div className="min-w-0">
                                        <div className="truncate text-[11px] font-semibold">Decor</div>
                                        <div className="text-[9.5px] opacity-75">
                                            {showDecor
                                                ? sceneLayerCounts.decor > 0
                                                    ? `${sceneLayerCounts.decor} shown`
                                                    : "Visible"
                                                : "Hidden"}
                                        </div>
                                    </div>
                                </button>

                                <button
                                    type="button"
                                    aria-pressed={showFurniture}
                                    onClick={() => setShowFurniture((v) => !v)}
                                    className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-left transition active:scale-98 ${
                                        showFurniture
                                            ? "border-sky-400/50 bg-sky-500/12 text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 text-[var(--text-muted)] opacity-70"
                                    }`}
                                >
                                    <Armchair
                                        className={`h-3.5 w-3.5 shrink-0 ${showFurniture ? "text-sky-400" : ""}`}
                                    />
                                    <div className="min-w-0">
                                        <div className="truncate text-[11px] font-semibold">Furniture</div>
                                        <div className="text-[9.5px] opacity-75">
                                            {showFurniture
                                                ? sceneLayerCounts.furniture > 0
                                                    ? `${sceneLayerCounts.furniture} shown`
                                                    : "Visible"
                                                : "Hidden"}
                                        </div>
                                    </div>
                                </button>

                                <button
                                    type="button"
                                    aria-pressed={showAppliances}
                                    onClick={() => setShowAppliances((v) => !v)}
                                    className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-left transition active:scale-98 ${
                                        showAppliances
                                            ? "border-violet-400/50 bg-violet-500/12 text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 text-[var(--text-muted)] opacity-70"
                                    }`}
                                >
                                    <Refrigerator
                                        className={`h-3.5 w-3.5 shrink-0 ${showAppliances ? "text-violet-400" : ""}`}
                                    />
                                    <div className="min-w-0">
                                        <div className="truncate text-[11px] font-semibold">Appliances</div>
                                        <div className="text-[9.5px] opacity-75">
                                            {showAppliances
                                                ? sceneLayerCounts.appliances > 0
                                                    ? `${sceneLayerCounts.appliances} shown`
                                                    : "Visible"
                                                : "Hidden"}
                                        </div>
                                    </div>
                                </button>
                            </div>
                        </div>

                        {/* 4-Season Botanical Foliage & Seasonal Decor Preview */}
                        <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 p-2">
                            <div className="flex items-center justify-between px-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                                <span>Season & Foliage</span>
                                <span className="capitalize text-emerald-300">
                                    {seasonMode === "auto" ? `Auto (${activeSeason})` : activeSeason}
                                </span>
                            </div>
                            <div
                                role="group"
                                aria-label="3D Season & Foliage mode"
                                className="grid grid-cols-5 gap-1"
                            >
                                {(
                                    [
                                        { id: "auto", label: "Auto" },
                                        { id: "spring", label: "Spr" },
                                        { id: "summer", label: "Sum" },
                                        { id: "autumn", label: "Aut" },
                                        { id: "winter", label: "Win" },
                                    ] as const
                                ).map((opt) => {
                                    const active = seasonMode === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            aria-pressed={active}
                                            onClick={() => setSeasonMode(opt.id)}
                                            className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold transition ${
                                                active
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                    : "bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    );
                                })}
                            </div>
                            {userHiddenAssets.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setHiddenAssetsDraft([]);
                                        queryClient.setQueryData(["twin-hidden-assets"], []);
                                        void saveTwinHiddenAssetIds([]);
                                        toast.ok("Restored all hidden trees & assets");
                                    }}
                                    className="w-full cursor-pointer rounded-lg border border-emerald-500/30 bg-emerald-500/10 py-1 text-[10.5px] font-medium text-emerald-300 transition hover:bg-emerald-500/20"
                                >
                                    Restore {userHiddenAssets.length} hidden{" "}
                                    {userHiddenAssets.length === 1 ? "asset" : "assets"}
                                </button>
                            )}
                        </div>

                        {/* Adaptive 3-Tier Motion Ghost Fidelity (Real Pose -> Wireframe Ghost -> Minimal Puck) */}
                        <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 p-2">
                            <div className="flex items-center justify-between gap-2 px-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1">
                                    <Radar className="h-3 w-3 text-cyan-400" />
                                    Motion Ghosts
                                </span>
                                <span
                                    className={
                                        motionTierDecision.tier === "skeleton_pose"
                                            ? "text-cyan-300"
                                            : motionTierDecision.tier === "wireframe_ghost"
                                              ? "text-emerald-300"
                                              : "text-amber-300"
                                    }
                                >
                                    {motionTierDecision.tier === "skeleton_pose"
                                        ? "3D Pose"
                                        : motionTierDecision.tier === "wireframe_ghost"
                                          ? "Wireframe"
                                          : "Minimal"}
                                </span>
                            </div>
                            <div
                                role="group"
                                aria-label="Motion ghost fidelity tier"
                                className="grid grid-cols-4 gap-1"
                            >
                                {(
                                    [
                                        { id: "auto", label: "Auto" },
                                        { id: "skeleton_pose", label: "Pose" },
                                        { id: "wireframe_ghost", label: "Ghost" },
                                        { id: "minimal_indicator", label: "Minimal" },
                                    ] as const
                                ).map((opt) => {
                                    const active = motionFidelityMode === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            aria-pressed={active}
                                            onClick={() => setMotionFidelityMode(opt.id)}
                                            className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold transition ${
                                                active
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                    : "bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    );
                                })}
                            </div>
                            <div className="truncate px-0.5 text-[10px] text-[var(--text-muted)]">
                                {motionTierDecision.reason}
                                {measuredFps !== null ? ` · ${measuredFps} FPS` : ""}
                            </div>
                        </div>

                        {/* 3D House X-Ray: Emergency Shutoffs & Live Breaker Circuit Tracing */}
                        <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 p-2">
                            <div className="flex items-center justify-between px-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1">
                                    <ShieldAlert className="h-3 w-3 text-amber-400" />
                                    House X-Ray
                                </span>
                                {xrayMode !== "off" && (
                                    <span className="text-amber-300">
                                        {xrayMode === "shutoffs"
                                            ? "Emergency Shutoffs"
                                            : "Electrical Circuits"}
                                    </span>
                                )}
                            </div>
                            <div
                                role="group"
                                aria-label="3D House X-Ray mode"
                                className="grid grid-cols-3 gap-1"
                            >
                                {(
                                    [
                                        { id: "off", label: "Off" },
                                        { id: "shutoffs", label: "Shutoffs" },
                                        { id: "circuits", label: "Circuits" },
                                    ] as const
                                ).map((opt) => {
                                    const active = xrayMode === opt.id;
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            aria-pressed={active}
                                            onClick={() => {
                                                setXrayMode(opt.id);
                                                if (opt.id !== "off") {
                                                    setActiveFloor("all");
                                                    setMobileControlsOpen(false);
                                                }
                                            }}
                                            className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold transition ${
                                                active
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                    : "bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Interactive Wall Wiring Studio (Select Wall -> Grid-Locked Outlets, Switches & Wire Waypoints) */}
                        <button
                            type="button"
                            aria-pressed={wallWiringMode}
                            onClick={() => {
                                if (wallWiringMode) {
                                    setWallWiringMode(false);
                                } else {
                                    setWallWiringMode(true);
                                    setXrayMode("off");
                                    setMobileControlsOpen(false);
                                    if (!selectedWallId && allInteriorWalls[0]) {
                                        handleSelectWallForWiring(allInteriorWalls[0]);
                                    }
                                }
                            }}
                            className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                                wallWiringMode
                                    ? "border-sky-400/70 bg-sky-500/15 text-sky-200"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[var(--text-secondary)] hover:border-sky-400/50 hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <div className="flex items-center gap-2.5">
                                <Plug className="h-4 w-4 shrink-0 text-sky-400" />
                                <div>
                                    <div className="text-xs font-semibold">Wall Outlets &amp; Wiring</div>
                                    <div className="text-[10.5px] opacity-80">
                                        {wallWiringMode
                                            ? "Grid Studio Active"
                                            : `Snap outlets/switches to 16" wall grid (${wallWiringState.fixtures.length})`}
                                    </div>
                                </div>
                            </div>
                            <span className="rounded-md bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                                {wallWiringMode ? "On" : "Open"}
                            </span>
                        </button>

                        {/* Live / Preview 3D Weather (Rain & Puddles, Accurate Snow Buildup, Storm) */}
                        {liveSkyEnabled && (
                            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 p-2">
                                <div className="flex items-center justify-between px-0.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                                    <span>3D Weather</span>
                                    {weatherPreview && <span className="text-amber-300">Preview Mode</span>}
                                </div>
                                <div
                                    role="group"
                                    aria-label="3D weather condition"
                                    className="grid grid-cols-5 gap-1"
                                >
                                    {(
                                        [
                                            { id: null, label: "Live" },
                                            { id: "clear", label: "Clear" },
                                            { id: "rain", label: "Rain" },
                                            { id: "snow", label: "Snow" },
                                            { id: "storm", label: "Storm" },
                                        ] as ReadonlyArray<{ id: TwinWeatherKind | null; label: string }>
                                    ).map((opt) => {
                                        const active = weatherPreview === opt.id;
                                        return (
                                            <button
                                                key={opt.label}
                                                type="button"
                                                aria-pressed={active}
                                                onClick={() => setWeatherPreview(opt.id)}
                                                className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold transition ${
                                                    active
                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                        : "bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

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
                                className="h-9 w-full"
                            >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Reset View
                            </Button>
                            <Link to="/house" className="block w-full">
                                <Button size="sm" variant="secondary" className="h-9 w-full">
                                    <ArrowLeft className="h-3.5 w-3.5" />
                                    House Registry
                                </Button>
                            </Link>
                        </div>
                    </div>
                </aside>
            )}

            {/* Collapsible Searchable Devices & 3D Asset Library Panel (Left on Desktop, Bottom Sheet on Mobile) */}
            {showDevicesDrawer && (
                <TwinDevicesDrawer
                    resources={resources}
                    pinsByResourceId={pinsByResourceId}
                    equipment={scene.equipment}
                    seasonalRules={effectiveSeasonalRules}
                    ambientState={ambientState}
                    atmosphere={atmosphere}
                    showOffSeasonDecor={showOffSeasonDecor}
                    selectedPinResourceId={selectedPinResourceId}
                    selectedAssetId={selectedAssetId}
                    selectedPlacedAssetId={selectedPlacedAssetId}
                    placingResourceId={placingResourceId}
                    placingLibraryAssetId={placingLibraryAssetId}
                    libraryCatalog={libraryCatalog}
                    placedLibraryAssets={libraryState.placed}
                    assetSwaps={libraryState.swaps}
                    nasConfigured={Boolean(serverLibraryRes?.nas_configured)}
                    nasFolderPath={serverLibraryRes?.nas_folder_path ?? null}
                    lastNasSyncSummary={serverLibraryRes?.last_nas_sync_summary ?? null}
                    uploadingGlb={uploadingGlb}
                    syncingNas={syncingNas}
                    fullscreen={zenFullscreen}
                    onToggleShowOffSeason={() => setShowOffSeasonDecor((v) => !v)}
                    onUpdateAmbientState={handleUpdateAmbientState}
                    onSelectPin={(resourceId) => {
                        handleSelectPin(resourceId);
                    }}
                    onStartPlacement={(resourceId) => {
                        setPlacingResourceId(resourceId);
                        setPlacingLibraryAssetId(null);
                        setMovingPlacedAssetId(null);
                        setSelectedAssetId(null);
                        setSelectedPinResourceId(null);
                        setSelectedPlacedAssetId(null);
                        if (typeof window !== "undefined" && window.innerWidth < 768) {
                            setShowDevicesDrawer(false);
                        }
                    }}
                    onStartLibraryPlacement={(libId) => {
                        setPlacingLibraryAssetId(libId);
                        setPlacingResourceId(null);
                        setMovingPlacedAssetId(null);
                        setSelectedAssetId(null);
                        setSelectedPinResourceId(null);
                        setSelectedPlacedAssetId(null);
                        if (typeof window !== "undefined" && window.innerWidth < 768) {
                            setShowDevicesDrawer(false);
                        }
                    }}
                    onSelectPlacedAsset={(placedId) => {
                        handleSelectPlacedAsset(placedId);
                        const found = libraryState.placed.find((p) => p.id === placedId);
                        if (found) handleFocusPlacedAsset(found);
                    }}
                    onUploadLibraryGlb={handleUploadLibraryGlb}
                    onDeleteLibraryAsset={handleDeleteLibraryAsset}
                    onSaveNasFolder={handleSaveNasFolder}
                    onSyncNasLibrary={handleSyncNasLibrary}
                    onSelectEquipment={(assetId) => {
                        handleSelectAsset(assetId);
                        handleFocusEquipment(assetId);
                    }}
                    onClose={() => setShowDevicesDrawer(false)}
                />
            )}

            {/* 3D Motion Replay Bottom Scrubber Bar (replaces Views bar cleanly during Replay) */}
            {replayMode && !selectedItem && !selectedPin && !showDevicesDrawer && !mobileControlsOpen && (
                <TwinPlaybackBar
                    windowStartMs={replayWindowStartMs}
                    windowEndMs={replayWindowEndMs}
                    cursorMs={replayCursorMs}
                    rangeHours={replayRangeHours}
                    isPlaying={replayPlaying}
                    speed={replaySpeed}
                    syncSky={replaySyncSky}
                    timeline={replayTimeline}
                    activeDetections={replayActiveDetections}
                    selectedClipEvent={
                        selectedReplayEventId
                            ? (replayTimeline.find((ev) => ev.id === selectedReplayEventId) ?? null)
                            : null
                    }
                    activeCount={replayActiveDetections.length}
                    fullscreen={zenFullscreen}
                    onCursorChange={(ms) => {
                        setReplayPlaying(false);
                        setReplayCursorMs(ms);
                    }}
                    onPlayEvent={handlePlayReplayEvent}
                    onDismissClipEvent={() => setSelectedReplayEventId(null)}
                    onTogglePlay={() => {
                        setReplayPlaying((playing) => {
                            if (!playing && replayCursorMs >= replayWindowEndMs - 1000) {
                                setReplayCursorMs(replayWindowStartMs);
                            }
                            return !playing;
                        });
                    }}
                    onSpeedChange={setReplaySpeed}
                    onRangeChange={handleReplayRangeChange}
                    onToggleSyncSky={() => setReplaySyncSky((v) => !v)}
                    onJumpPrev={handleJumpPrevEvent}
                    onJumpNext={handleJumpNextEvent}
                    onSelectCamera={handleSelectPin}
                    onExitReplay={handleExitReplay}
                />
            )}

            {/* Choreographed 3D Seasonal Events & Santa Tracker Player Bar */}
            {activeSeasonalEvent &&
                !replayMode &&
                !selectedItem &&
                !selectedPin &&
                !showDevicesDrawer &&
                !mobileControlsOpen && (
                    <TwinEventsBar
                        key={activeSeasonalEvent.event_id}
                        events={stwinEvents}
                        activeEvent={activeSeasonalEvent}
                        getTimeSec={getSeasonalEventTimeSec}
                        isPlaying={seasonalEventPlaying}
                        isRecording={isRecordingClip}
                        santaRadarEnabled={santaRadarEnabled}
                        fullscreen={zenFullscreen}
                        onSelectEvent={handleSelectSeasonalEvent}
                        onTimeChange={(tSec) => {
                            setSeasonalEventPlaying(false);
                            captureBridgeRef.current?.seekSeasonalEvent(tSec);
                        }}
                        onTogglePlay={() => {
                            const cur = captureBridgeRef.current?.getSeasonalEventTimeSec() ?? 0;
                            if (!seasonalEventPlaying && cur >= activeSeasonalEvent.duration_s - 0.1) {
                                captureBridgeRef.current?.seekSeasonalEvent(0);
                            }
                            setSeasonalEventPlaying((p) => !p);
                        }}
                        onRestart={() => {
                            captureBridgeRef.current?.seekSeasonalEvent(0);
                            setSeasonalEventPlaying(true);
                        }}
                        onReframeCamera={handleReframeEventCamera}
                        onToggleRecordClip={handleToggleRecordClip}
                        onToggleSantaRadar={() => setSantaRadarEnabled((v) => !v)}
                        onClose={handleExitSeasonalEvents}
                    />
                )}

            {/* Selected Overhead ADS-B Flight Telemetry Card */}
            {selectedFlight && !selectedItem && !selectedPin && (
                <aside
                    aria-label={`Flight ${selectedFlight.callsign}`}
                    className={`sentinel-glass-sheet pointer-events-auto absolute right-3 z-30 w-[268px] rounded-2xl border border-sky-400/50 p-3.5 shadow-2xl ${
                        zenFullscreen
                            ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4 md:bottom-5"
                            : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.5rem)] md:right-16 md:bottom-5"
                    }`}
                >
                    <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300">
                                <Plane className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                                <div className="font-mono text-sm font-bold text-[var(--text-primary)]">
                                    {selectedFlight.callsign}
                                </div>
                                <div className="truncate text-[11px] text-[var(--text-muted)]">
                                    {[selectedFlight.aircraft_type, selectedFlight.registration]
                                        .filter(Boolean)
                                        .join(" · ") || selectedFlight.hex.toUpperCase()}
                                </div>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setSelectedFlightHex(null)}
                            aria-label="Close flight card"
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                    <div className="mt-2.5 grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--bg-subtle)]/50 p-2 text-center font-mono text-[11px]">
                        <div>
                            <div className="text-[9.5px] uppercase text-[var(--text-muted)]">Alt</div>
                            <div className="font-semibold text-[var(--text-primary)]">
                                {selectedFlight.alt_ft.toLocaleString()} ft
                            </div>
                        </div>
                        <div>
                            <div className="text-[9.5px] uppercase text-[var(--text-muted)]">Speed</div>
                            <div className="font-semibold text-[var(--text-primary)]">
                                {Math.round(selectedFlight.ground_speed_kt)} kt
                            </div>
                        </div>
                        <div>
                            <div className="text-[9.5px] uppercase text-[var(--text-muted)]">Dist</div>
                            <div className="font-semibold text-[var(--text-primary)]">
                                {selectedFlight.distance_nm.toFixed(1)} nm
                            </div>
                        </div>
                    </div>
                </aside>
            )}

            {/* MOBILE BOTTOM THUMB BAR (< md): Spacious Devices + Curated Views (Reset moved to right quick rail) */}
            {!replayMode &&
                !activeSeasonalEvent &&
                !selectedItem &&
                !selectedPin &&
                !showDevicesDrawer &&
                !mobileControlsOpen && (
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
            {!replayMode &&
                !activeSeasonalEvent &&
                showViewsBar &&
                activePresets.length > 0 &&
                !selectedItem &&
                !selectedPin && (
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
                    activeDetections={activeViewportDetections.filter(
                        (d) => d.resourceId === selectedPinResource.id,
                    )}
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

            {/* Click-to-Inspect Equipment Drawer + Live Resource, Swap 3D Model & House Registry Links */}
            {selectedItem && (
                <TwinInspectorDrawer
                    item={selectedItem}
                    servicePage={selectedServicePage}
                    releaseId={scene?.release_id ?? manifest?.release_id}
                    activeSeason={activeSeason}
                    resources={resources}
                    linkedResourceId={pinByAssetId.get(selectedItem.asset.id)?.resourceId ?? null}
                    houseAssets={houseAssets}
                    linkedHouseAssetId={houseAssetLinks[selectedItem.asset.id] ?? null}
                    seasonalRule={effectiveSeasonalRules[selectedItem.asset.id] ?? null}
                    ambientState={ambientState}
                    atmosphere={atmosphere}
                    libraryCatalog={libraryCatalog}
                    treeCatalogPrefabs={stwinTreePrefabs}
                    assetSwap={libraryState.swaps[selectedItem.asset.id] ?? null}
                    isAssetHidden={userHiddenAssets.includes(selectedItem.asset.id)}
                    fullscreen={zenFullscreen}
                    onLinkResource={(resId) => handleLinkAssetToResource(selectedItem.asset.id, resId)}
                    onOpenLinkedResource={(resId) => handleSelectPin(resId)}
                    onLinkHouseAsset={(haId) => handleLinkHouseAsset(selectedItem.asset.id, haId)}
                    onSetSeasonalRule={(rule) => handleSetSeasonalRule(selectedItem.asset.id, rule)}
                    onUpdateAmbientState={handleUpdateAmbientState}
                    onSetAssetSwap={(swap) => handleSetAssetSwap(selectedItem.asset.id, swap)}
                    onToggleHideAsset={() => handleToggleHideAsset(selectedItem.asset.id)}
                    onFocus={() => handleFocusEquipment(selectedItem.asset.id)}
                    onSelectAssetId={(id) => {
                        handleSelectAsset(id, true);
                        handleFocusEquipment(id);
                    }}
                    onClose={() => setSelectedAssetId(null)}
                />
            )}

            {/* Floating 3D House X-Ray HUD Bar (Emergency Shutoffs Quick-Jump or Breaker Circuit Picker) */}
            {xrayMode !== "off" && (
                <div
                    role="region"
                    aria-label="3D House X-Ray Bar"
                    className="sentinel-glass-bar pointer-events-auto absolute top-[62px] left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl border border-amber-400/50 px-3 py-2 shadow-xl md:top-[64px]"
                >
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                        {xrayMode === "shutoffs" ? (
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                            <Zap className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>{xrayMode === "shutoffs" ? "Emergency Shutoffs" : "Circuit X-Ray"}</span>
                    </div>

                    {xrayMode === "circuits" ? (
                        houseCircuits.length > 0 ? (
                            <select
                                aria-label="Select electrical breaker circuit"
                                value={activeXrayCircuit?.id ?? ""}
                                onChange={(e) => setSelectedXrayCircuitId(e.target.value)}
                                className="h-7 max-w-[230px] cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            >
                                {houseCircuits.map((c) => (
                                    <option key={c.id} value={c.id}>
                                        #{c.positions.join("–")} · {c.label_verbatim}
                                        {c.amperes ? ` (${c.amperes}A)` : ""}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <span className="text-[11px] text-[var(--text-muted)]">
                                No circuits in House Registry yet
                            </span>
                        )
                    ) : (
                        <div className="no-scrollbar flex max-w-[420px] items-center gap-1 overflow-x-auto">
                            {(xrayOverlay?.markers ?? []).slice(0, 6).map((m) => (
                                <button
                                    key={m.id}
                                    type="button"
                                    onClick={() => handleSelectXrayMarker(m.id)}
                                    className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[var(--text-primary)] transition hover:border-amber-400"
                                >
                                    {m.label}
                                </button>
                            ))}
                        </div>
                    )}

                    <button
                        type="button"
                        onClick={() => setXrayMode("off")}
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                    >
                        <X className="h-3 w-3" />
                        Exit
                    </button>
                </div>
            )}

            {/* Interactive Wall Wiring & Grid-Locked Outlet Studio Panel */}
            {wallWiringMode && (
                <TwinWallWiringPanel
                    walls={allInteriorWalls}
                    selectedWall={selectedWall}
                    activeKind={wallFixtureKind}
                    gridMode={wallGridMode}
                    chaseLevel={wallChaseLevel}
                    fixtures={wallWiringState.fixtures}
                    wireRuns={wallWiringState.wireRuns}
                    selectedFixtureId={selectedWallFixtureId}
                    circuits={houseCircuits}
                    fullscreen={zenFullscreen}
                    onSelectWall={handleSelectWallForWiring}
                    onSetActiveKind={setWallFixtureKind}
                    onSetGridMode={setWallGridMode}
                    onSetChaseLevel={setWallChaseLevel}
                    onSelectFixture={setSelectedWallFixtureId}
                    onUpdateFixture={handleUpdateWallFixture}
                    onDeleteFixture={handleDeleteWallFixture}
                    onAutoRouteWall={handleAutoRouteWall}
                    onToggleWireVerified={(runId) => {
                        persistWallWiring((prev) => ({
                            ...prev,
                            wireRuns: prev.wireRuns.map((r) =>
                                r.id === runId
                                    ? {
                                          ...r,
                                          verificationTier:
                                              r.verificationTier === "verified" ? "estimated" : "verified",
                                      }
                                    : r,
                            ),
                        }));
                    }}
                    onDeleteWireRun={(runId) => {
                        persistWallWiring((prev) => ({
                            ...prev,
                            wireRuns: prev.wireRuns.filter((r) => r.id !== runId),
                        }));
                    }}
                    onExit={() => {
                        setWallWiringMode(false);
                        setSelectedWallFixtureId(null);
                    }}
                />
            )}

            {/* Click-to-Edit Placed 3D Library Prop Card */}
            {selectedPlacedAsset && !selectedItem && !selectedPin && (
                <TwinPlacedAssetCard
                    placed={selectedPlacedAsset}
                    catalog={libraryCatalog}
                    activeSeason={activeSeason}
                    seasonalRule={effectiveSeasonalRules[selectedPlacedAsset.id] ?? null}
                    ambientState={ambientState}
                    atmosphere={atmosphere}
                    gizmoMode={gizmoMode}
                    fullscreen={zenFullscreen}
                    onUpdate={(patch) => handleUpdatePlacedAsset(selectedPlacedAsset.id, patch)}
                    onSetGizmoMode={setGizmoMode}
                    onMoveIn3D={() => {
                        setMovingPlacedAssetId(selectedPlacedAsset.id);
                        setPlacingResourceId(null);
                        setPlacingLibraryAssetId(null);
                        setSelectedPlacedAssetId(null);
                    }}
                    onFocus={() => handleFocusPlacedAsset(selectedPlacedAsset)}
                    onRemove={() => handleRemovePlacedAsset(selectedPlacedAsset.id)}
                    onSetSeasonalRule={(rule) => handleSetSeasonalRule(selectedPlacedAsset.id, rule)}
                    onUpdateAmbientState={handleUpdateAmbientState}
                    onClose={() => setSelectedPlacedAssetId(null)}
                />
            )}
        </div>
    );
}
