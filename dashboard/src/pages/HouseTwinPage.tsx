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
    Map as MapIcon,
    MapPin,
    Minimize2,
    Moon,
    RotateCcw,
    Scissors,
    Sun,
    Video,
    Wifi,
} from "lucide-react";
import { sentinelQueries } from "../api/client";
import { TwinDeviceInspectorCard } from "../components/house/TwinDeviceInspectorCard";
import { TwinDevicesDrawer } from "../components/house/TwinDevicesDrawer";
import { TwinInspectorDrawer } from "../components/house/TwinInspectorDrawer";
import {
    TwinViewport3D,
    type CameraFlyCommand,
    type TwinViewportDevicePin,
} from "../components/house/TwinViewport3D";
import { computeLiveAtmosphere } from "../components/house/twinAtmosphere";
import {
    classifyNetworkRole,
    computeDevicePinFocusPose,
    defaultFovForResource,
    describeResourceLiveState,
    deviceAccentHex,
    extractSmartLightState,
    isCameraLikeResource,
    isLightResource,
    isWifiApResource,
    loadTwinDevicePins,
    saveTwinDevicePins,
    type TwinDevicePin,
} from "../components/house/twinDevices";
import { useLocalWeather } from "../hooks/useLocalWeather";
import {
    CURATED_CAMERA_PRESETS,
    WIRE_DOMAIN_META,
    buildingZUpToGltf,
    computePresetCameraPose,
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

export function HouseTwinPage() {
    const queryClient = useQueryClient();
    const [activeFloor, setActiveFloor] = useState<string>("all");
    const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
    const [wallsCutaway, setWallsCutaway] = useState(false);
    const [wiresEnabled, setWiresEnabled] = useState(false);
    const [visibleWireDomains, setVisibleWireDomains] =
        useState<Record<TwinWireDomain, boolean>>(DEFAULT_WIRE_DOMAINS);
    const [showViewsBar, setShowViewsBar] = useState(true);
    const [showDevicesDrawer, setShowDevicesDrawer] = useState(false);
    const [showCameraFovs, setShowCameraFovs] = useState(true);
    const [showWifiCoverage, setShowWifiCoverage] = useState(true);
    const [liveSkyEnabled, setLiveSkyEnabled] = useState(true);
    const [clockMinute, setClockMinute] = useState(() => Math.floor(Date.now() / 60_000));
    const [zenFullscreen, setZenFullscreen] = useState(false);
    const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
    const [selectedPinResourceId, setSelectedPinResourceId] = useState<string | null>(null);
    const [placingResourceId, setPlacingResourceId] = useState<string | null>(null);
    const [pinsDraft, setPinsDraft] = useState<TwinDevicePin[] | null>(null);
    const [loadProgress, setLoadProgress] = useState<{ loaded: number; total: number } | null>(null);
    const [cameraCommand, setCameraCommand] = useState<CameraFlyCommand | null>(null);
    const seqRef = useRef(0);
    const saveTimerRef = useRef<number | null>(null);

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
        };
    }, []);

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
    const { data: localWeather, location: weatherLoc, configured: weatherConfigured } = useLocalWeather();

    const atmosphere = useMemo(
        () =>
            computeLiveAtmosphere({
                now: new Date(clockMinute * 60_000),
                latitude: weatherLoc.latitude,
                longitude: weatherLoc.longitude,
                locationConfigured: weatherConfigured,
                weatherCode: localWeather?.current?.weatherCode,
                isDayHint: localWeather?.current?.isDay,
            }),
        [
            clockMinute,
            weatherLoc.latitude,
            weatherLoc.longitude,
            weatherConfigured,
            localWeather?.current?.weatherCode,
            localWeather?.current?.isDay,
        ],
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

    const viewportDevicePins = useMemo<TwinViewportDevicePin[]>(() => {
        const out: TwinViewportDevicePin[] = [];
        for (const pin of pins) {
            const res = resourcesById.get(pin.resourceId);
            if (!res) continue;
            const netRole = classifyNetworkRole(res);
            const light = isLightResource(res);
            const lightState = light ? extractSmartLightState(res) : null;
            out.push({
                pin,
                label: res.name,
                subtitle: describeResourceLiveState(res),
                accentHex: light && lightState?.isOn ? lightState.colorHex : deviceAccentHex(res),
                isCamera: isCameraLikeResource(res),
                isWifiAp: isWifiApResource(res),
                isLight: light,
                lightOn: lightState?.isOn,
                lightColorHex: lightState?.colorHex,
                lightBrightnessPct: lightState?.brightnessPct,
                mountStyle: pin.mountStyle ?? (netRole === "wall_ap" ? "wall" : "ceiling"),
            });
        }
        return out;
    }, [pins, resourcesById]);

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

    const equipmentById = useMemo(() => {
        const m = new Map((scene?.equipment ?? []).map((e) => [e.asset.id, e]));
        return m;
    }, [scene]);

    const activePresets = useMemo(() => {
        if (activeFloor === "all" || activeFloor === "fl_exterior" || activeFloor === "fl_site") {
            return CURATED_CAMERA_PRESETS.filter((p) => p.floorId === "all");
        }
        if (activeFloor === "fl_lower" || activeFloor === "fl_main") {
            return CURATED_CAMERA_PRESETS.filter((p) => p.floorId === activeFloor);
        }
        return CURATED_CAMERA_PRESETS.filter((p) => p.floorId === "all");
    }, [activeFloor]);

    const flyToPose = useCallback((target: [number, number, number], position: [number, number, number]) => {
        seqRef.current += 1;
        setCameraCommand({ seq: seqRef.current, target, position });
    }, []);

    const handleSelectPreset = useCallback(
        (preset: TwinCameraPreset) => {
            setViewMode("3d");
            if (preset.floorId === "fl_lower" || preset.floorId === "fl_main") {
                setActiveFloor(preset.floorId);
            } else if (activeFloor !== "all" && activeFloor !== "fl_exterior") {
                setActiveFloor("all");
            }
            const pose = computePresetCameraPose(preset);
            flyToPose(pose.target, pose.position);
        },
        [activeFloor, flyToPose],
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
    };

    const handleSelectAsset = useCallback((assetId: string | null) => {
        setSelectedAssetId(assetId);
        if (assetId) setSelectedPinResourceId(null);
    }, []);

    const handleSelectPin = useCallback(
        (resourceId: string | null) => {
            setSelectedPinResourceId(resourceId);
            if (resourceId) {
                setSelectedAssetId(null);
                const pin = pinsByResourceId.get(resourceId);
                if (pin) {
                    const pose = computeDevicePinFocusPose(pin);
                    setViewMode("3d");
                    flyToPose(pose.target, pose.position);
                }
            }
        },
        [pinsByResourceId, flyToPose],
    );

    const handlePlaceAtPoint = useCallback(
        (positionZUp: [number, number, number], autoYawDeg: number, floorId: string) => {
            if (!placingResourceId) return;
            const res = resourcesById.get(placingResourceId);
            if (!res) {
                setPlacingResourceId(null);
                return;
            }
            const existing = pinsByResourceId.get(placingResourceId);
            const defaults = defaultFovForResource(res);
            const nextPin: TwinDevicePin = existing
                ? {
                      ...existing,
                      positionZUp,
                      floorId,
                      yawDeg: autoYawDeg,
                  }
                : {
                      resourceId: res.id,
                      positionZUp,
                      floorId,
                      yawDeg: autoYawDeg,
                      pitchDeg: defaults.pitchDeg,
                      hfovDeg: defaults.hfovDeg,
                      vfovDeg: defaults.vfovDeg,
                      rangeM: defaults.rangeM,
                      showFov: true,
                      mountStyle: defaults.mountStyle,
                      wifiBand: defaults.wifiBand,
                  };
            const nextPins = [...pins.filter((p) => p.resourceId !== res.id), nextPin];
            persistPins(nextPins, true);
            setPlacingResourceId(null);
            setSelectedAssetId(null);
            setSelectedPinResourceId(res.id);
            toast.ok(`Placed ${res.name} on 3D House`);
        },
        [placingResourceId, resourcesById, pinsByResourceId, pins, persistPins],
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
                activePresets={activePresets}
                devicePins={viewportDevicePins}
                selectedAssetId={selectedAssetId}
                selectedPinResourceId={selectedPinResourceId}
                cameraCommand={cameraCommand}
                onSelectAsset={handleSelectAsset}
                onSelectPin={handleSelectPin}
                onPlaceAtPoint={handlePlaceAtPoint}
                onSelectPreset={handleSelectPreset}
                onLoadProgress={(loaded, total) => setLoadProgress({ loaded, total })}
            />

            {/* Top Floating HUD: Back + Floor Isolation (Left) & Render/Wire Controls (Right) */}
            <div
                className={`pointer-events-none absolute inset-x-3 z-20 flex flex-col gap-2 sm:inset-x-4 lg:flex-row lg:items-start lg:justify-between ${
                    zenFullscreen ? "top-[max(0.75rem,env(safe-area-inset-top))]" : "top-3 md:pr-14"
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
                        <span className="hidden sm:inline">House</span>
                    </Link>

                    <div
                        role="group"
                        aria-label="Floor isolation"
                        className="sentinel-glass-bar no-scrollbar pointer-events-auto flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-xl p-1 shadow-md"
                    >
                        <button
                            type="button"
                            onClick={() => handleSelectFloor("all")}
                            className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-semibold whitespace-nowrap transition ${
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
                            return (
                                <button
                                    key={f.id}
                                    type="button"
                                    onClick={() => handleSelectFloor(f.id)}
                                    className={`inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg px-2.5 text-[11.5px] font-semibold whitespace-nowrap transition ${
                                        active
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {f.name}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Right Cluster: 3D/2D + Walls Cutaway + Wires + Views + Reset */}
                <div className="flex flex-col items-start gap-1.5 lg:items-end">
                    <div className="no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto">
                        {/* 3D / 2D Plan Switcher */}
                        <div
                            role="group"
                            aria-label="Camera projection"
                            className="sentinel-glass-bar pointer-events-auto inline-flex shrink-0 items-center rounded-xl p-1 shadow-md"
                        >
                            <button
                                type="button"
                                onClick={() => setViewMode("3d")}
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
                                onClick={() => setViewMode("2d")}
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] font-semibold transition ${
                                    viewMode === "2d"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <MapIcon className="h-3 w-3" />
                                <span>2D Plan</span>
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

            {/* Subtle Mesh Streaming Progress Pill */}
            {!streamingDone && loadProgress && (
                <div className="pointer-events-none absolute top-28 left-1/2 z-20 -translate-x-1/2 sm:top-16">
                    <div className="sentinel-glass-bar inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-medium text-[var(--text-secondary)] shadow-sm">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                        <span>
                            Loading 3D meshes ({loadProgress.loaded}/{loadProgress.total})
                        </span>
                    </div>
                </div>
            )}

            {/* Click-to-Place Active Banner */}
            {placingResource && (
                <div className="pointer-events-none absolute top-28 left-1/2 z-30 -translate-x-1/2 sm:top-16">
                    <div className="sentinel-glass-bar pointer-events-auto flex items-center gap-2.5 rounded-full border border-emerald-400/60 px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-lg">
                        <MapPin className="h-3.5 w-3.5 shrink-0 animate-bounce text-emerald-400" />
                        <span>
                            Click anywhere on the 3D house to place <strong>{placingResource.name}</strong>
                        </span>
                        <button
                            type="button"
                            onClick={() => setPlacingResourceId(null)}
                            className="cursor-pointer rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            {/* Collapsible Searchable Devices Panel (Left) */}
            {showDevicesDrawer && (
                <TwinDevicesDrawer
                    resources={resources}
                    pinsByResourceId={pinsByResourceId}
                    equipment={scene.equipment}
                    selectedPinResourceId={selectedPinResourceId}
                    selectedAssetId={selectedAssetId}
                    placingResourceId={placingResourceId}
                    onSelectPin={(resourceId) => {
                        handleSelectPin(resourceId);
                    }}
                    onStartPlacement={(resourceId) => {
                        setPlacingResourceId(resourceId);
                        setSelectedAssetId(null);
                        setSelectedPinResourceId(null);
                    }}
                    onSelectEquipment={(assetId) => {
                        handleSelectAsset(assetId);
                        handleFocusEquipment(assetId);
                    }}
                    onClose={() => setShowDevicesDrawer(false)}
                />
            )}

            {/* Floating Bottom Curated Inspection Views Bar (filtered to active floor) */}
            {showViewsBar && activePresets.length > 0 && !selectedItem && !selectedPin && (
                <div className="pointer-events-none absolute inset-x-3 bottom-24 z-20 flex justify-center sm:inset-x-6 md:bottom-5">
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
                    fullscreen={zenFullscreen}
                    onUpdatePin={handleUpdateSelectedPin}
                    onFocus={() => {
                        const pose = computeDevicePinFocusPose(selectedPin);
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

            {/* Click-to-Inspect Equipment Drawer + 1:1 House Registry Links */}
            {selectedItem && (
                <TwinInspectorDrawer
                    item={selectedItem}
                    servicePage={selectedServicePage}
                    fullscreen={zenFullscreen}
                    onFocus={() => handleFocusEquipment(selectedItem.asset.id)}
                    onSelectAssetId={(id) => {
                        setSelectedAssetId(id);
                        handleFocusEquipment(id);
                    }}
                    onClose={() => setSelectedAssetId(null)}
                />
            )}
        </div>
    );
}
