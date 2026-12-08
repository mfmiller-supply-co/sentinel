import { useEffect, useMemo, useRef, useState } from "react";
import {
    Bell,
    Car,
    Droplets,
    Flame,
    Footprints,
    Lightbulb,
    Package,
    PawPrint,
    Plane,
    Radar,
    Thermometer,
    Video,
    Wifi,
    Zap,
} from "lucide-react";
import * as THREE from "three";
import type { TwinAtmosphereState } from "./twinAtmosphere";
import type { TwinLiveCameraDetection, TwinMotionTrail } from "./twinCameraPresence";
import type { MotionRenderTier } from "./twinPoseEngine";
import type { TwinSeason } from "./twinDevices";
import {
    TwinEngine,
    getCachedTwinPoster,
    type CameraFlyCommand,
    type TwinAmbientLightRenderItem,
    type TwinDevicePinRenderItem,
    type TwinLabelMeta,
} from "./twinEngine";
import { projectFlightToGltf } from "./twinFlights";
import type { TwinAssetSwap, TwinLibraryCatalogItem, TwinPlacedLibraryAsset } from "./twinLibrary";
import type { TwinGizmoMode, TwinRoomLightGlow, TwinXrayMode, TwinXrayOverlayData } from "./twinXray";
import type { TwinCustomWireRun, TwinWallFixture, WallGridMode, WallPlaneSpec } from "./twinWallWiring";
import {
    buildingZUpToGltf,
    getRoomCenterGltf,
    type TwinCameraPreset,
    type TwinCatalogPrefab,
    type TwinFlight,
    type TwinMaterialsResponse,
    type TwinSceneResponse,
    type TwinSeasonalEvent,
    type TwinWallRecord,
    type TwinWireDomain,
    type TwinWireRecord,
} from "./twinTypes";

export type { CameraFlyCommand };

export interface TwinViewportDevicePin extends TwinDevicePinRenderItem {
    label: string;
    subtitle?: string;
}

export interface TwinRoomClimateBadge {
    roomId: string;
    floorId: string;
    tempLabel: string;
    humidityPct?: number;
    tintHex: string;
    worldPos: [number, number, number];
}

export interface TwinViewportCaptureBridge {
    getCanvas: () => HTMLCanvasElement | null;
    setPostRenderSink: (sink: ((canvas: HTMLCanvasElement) => void) | null) => void;
    seekSeasonalEvent: (tSec: number) => void;
    getSeasonalEventTimeSec: () => number;
}

export interface TwinViewport3DProps {
    sceneData: TwinSceneResponse;
    activeFloor: string;
    viewMode: "3d" | "2d";
    wallsCutaway: boolean;
    wiresEnabled: boolean;
    visibleWireDomains: Record<TwinWireDomain, boolean>;
    showViewsPins: boolean;
    showCameraFovs: boolean;
    showWifiCoverage: boolean;
    showFlights?: boolean;
    showClimate?: boolean;
    liveSkyEnabled: boolean;
    atmosphere: TwinAtmosphereState | null;
    placementMode: boolean;
    calibrationPickMode?: boolean;
    activePresets: ReadonlyArray<TwinCameraPreset>;
    devicePins: ReadonlyArray<TwinViewportDevicePin>;
    ambientLights?: ReadonlyArray<TwinAmbientLightRenderItem>;
    liveDetections?: ReadonlyArray<TwinLiveCameraDetection>;
    motionTrails?: ReadonlyArray<TwinMotionTrail>;
    motionRenderTier?: MotionRenderTier;
    liveFlights?: ReadonlyArray<TwinFlight>;
    flightsFetchedAtMs?: number;
    roomClimates?: ReadonlyArray<TwinRoomClimateBadge>;
    roomLightGlows?: ReadonlyArray<TwinRoomLightGlow>;
    gizmoMode?: TwinGizmoMode;
    xrayMode?: TwinXrayMode;
    xrayOverlay?: TwinXrayOverlayData | null;
    wallWiringMode?: boolean;
    selectedWall?: WallPlaneSpec | null;
    wallGridMode?: WallGridMode;
    wallFixtures?: ReadonlyArray<TwinWallFixture>;
    customWireRuns?: ReadonlyArray<TwinCustomWireRun>;
    selectedWallFixtureId?: string | null;
    allInteriorWalls?: ReadonlyArray<WallPlaneSpec>;
    catalogPrefabs?: ReadonlyArray<TwinCatalogPrefab>;
    stwinWires?: ReadonlyArray<TwinWireRecord>;
    stwinWalls?: ReadonlyArray<TwinWallRecord>;
    stwinMaterials?: TwinMaterialsResponse | null;
    activeSeason?: TwinSeason;
    activeSeasonalEvent?: TwinSeasonalEvent | null;
    seasonalEventPlaying?: boolean;
    seasonalEventLoop?: boolean;
    onSeasonalEventFinished?: () => void;
    onRegisterCaptureBridge?: (bridge: TwinViewportCaptureBridge | null) => void;
    selectedAssetId: string | null;
    selectedPinResourceId: string | null;
    selectedFlightHex?: string | null;
    selectedPlacedAssetId?: string | null;
    hiddenAssetIds?: ReadonlySet<string>;
    placedLibraryAssets?: ReadonlyArray<TwinPlacedLibraryAsset>;
    assetSwaps?: Readonly<Record<string, TwinAssetSwap>>;
    libraryCatalogById?: ReadonlyMap<string, TwinLibraryCatalogItem>;
    cameraCommand: CameraFlyCommand | null;
    onSelectAsset: (assetId: string | null) => void;
    onSelectPin: (resourceId: string | null) => void;
    onSelectFlight?: (flightHex: string | null) => void;
    onSelectPlacedAsset?: (placedId: string | null) => void;
    onTransformPlacedAsset?: (
        placedId: string,
        patch: {
            positionZUp: [number, number, number];
            yawDeg: number;
            scale: number;
            zOffsetM: number;
        },
    ) => void;
    onSelectXrayMarker?: (markerId: string) => void;
    onSelectWall?: (wall: WallPlaneSpec) => void;
    onDropWallFixture?: (wall: WallPlaneSpec, uM: number, vM: number) => void;
    onSelectWallFixture?: (fixtureId: string | null) => void;
    onMoveWallFixture?: (fixtureId: string, uM: number, vM: number) => void;
    onMoveWireWaypoint?: (wireRunId: string, waypointIndex: number, uM: number, vM: number) => void;
    onSelectRoom?: (roomId: string) => void;
    onPlaceAtPoint: (
        positionZUp: [number, number, number],
        autoYawDeg: number,
        floorId: string,
        hitAssetId?: string,
    ) => void;
    onCalibrationPickPoint?: (positionZUp: [number, number, number]) => void;
    onSelectPreset: (preset: TwinCameraPreset) => void;
    onLoadProgress?: (loaded: number, total: number) => void;
    onFirstFrame?: () => void;
    onViewSettled?: () => void;
    onMeasuredFps?: (fps: number) => void;
}

export function TwinViewport3D({
    sceneData,
    activeFloor,
    viewMode,
    wallsCutaway,
    wiresEnabled,
    visibleWireDomains,
    showViewsPins,
    showCameraFovs,
    showWifiCoverage,
    showFlights = false,
    showClimate = false,
    liveSkyEnabled,
    atmosphere,
    placementMode,
    calibrationPickMode = false,
    activePresets,
    devicePins,
    ambientLights,
    liveDetections = [],
    motionTrails = [],
    motionRenderTier = "wireframe_ghost",
    liveFlights = [],
    flightsFetchedAtMs,
    roomClimates = [],
    roomLightGlows = [],
    gizmoMode = null,
    xrayMode = "off",
    xrayOverlay = null,
    wallWiringMode = false,
    selectedWall = null,
    wallGridMode = "stud_16in",
    wallFixtures = [],
    customWireRuns = [],
    selectedWallFixtureId = null,
    allInteriorWalls = [],
    catalogPrefabs = [],
    stwinWires = [],
    stwinWalls = [],
    stwinMaterials = null,
    activeSeason = "summer",
    activeSeasonalEvent = null,
    seasonalEventPlaying = false,
    seasonalEventLoop = true,
    onSeasonalEventFinished,
    onRegisterCaptureBridge,
    selectedAssetId,
    selectedPinResourceId,
    selectedFlightHex = null,
    selectedPlacedAssetId = null,
    hiddenAssetIds,
    placedLibraryAssets,
    assetSwaps,
    libraryCatalogById,
    cameraCommand,
    onSelectAsset,
    onSelectPin,
    onSelectFlight,
    onSelectPlacedAsset,
    onTransformPlacedAsset,
    onSelectXrayMarker,
    onSelectWall,
    onDropWallFixture,
    onSelectWallFixture,
    onMoveWallFixture,
    onMoveWireWaypoint,
    onSelectRoom,
    onPlaceAtPoint,
    onCalibrationPickPoint,
    onSelectPreset,
    onLoadProgress,
    onFirstFrame,
    onViewSettled,
    onMeasuredFps,
}: TwinViewport3DProps) {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const labelsLayerRef = useRef<HTMLDivElement | null>(null);
    const engineRef = useRef<TwinEngine | null>(null);
    const [engineEpoch, setEngineEpoch] = useState(0);
    const [webglError, setWebglError] = useState<string | null>(null);
    const [cachedPoster, setCachedPoster] = useState<string | null>(() =>
        getCachedTwinPoster(sceneData.release_id),
    );

    const climateRoomTints = useMemo(() => {
        const map = new Map<string, string>();
        for (const rc of roomClimates) {
            map.set(rc.roomId, rc.tintHex);
        }
        return map;
    }, [roomClimates]);

    const roomFloorById = useMemo(() => {
        const m = new Map<string, string>();
        for (const r of sceneData.rooms) {
            m.set(r.id, r.parent_id ?? r.floor_id ?? "fl_main");
        }
        for (const sh of sceneData.room_shells) {
            if (sh.floor_id && !m.has(sh.room_id)) {
                m.set(sh.room_id, sh.floor_id);
            }
        }
        return m;
    }, [sceneData.rooms, sceneData.room_shells]);

    const labelMeta = useMemo<TwinLabelMeta[]>(() => {
        const entries: TwinLabelMeta[] = [];

        for (const p of activePresets) {
            const [x, y, z] = buildingZUpToGltf(p.targetZUp[0], p.targetZUp[1], p.targetZUp[2]);
            entries.push({
                id: `pin:${p.id}`,
                kind: "pin",
                floorId: p.floorId,
                worldPos: new THREE.Vector3(x, y + 0.35, z),
                priority: 90,
            });
        }

        for (const r of sceneData.rooms) {
            const floorId = r.parent_id ?? r.floor_id ?? "fl_main";
            if (floorId === "fl_framing" || floorId === "fl_exterior" || floorId === "fl_site") continue;
            const center = getRoomCenterGltf(r);
            if (!center) continue;
            entries.push({
                id: `room:${r.id}`,
                kind: "room",
                floorId,
                worldPos: new THREE.Vector3(center[0], center[1] + 0.2, center[2]),
                priority: 60,
            });
        }

        for (const eq of sceneData.equipment) {
            const floorId = (eq.asset.room_id && roomFloorById.get(eq.asset.room_id)) || "fl_main";
            const [x, y, z] = buildingZUpToGltf(eq.model.center_x, eq.model.center_y, eq.model.center_z);
            entries.push({
                id: `eq:${eq.asset.id}`,
                kind: "equipment",
                floorId,
                worldPos: new THREE.Vector3(x, y + Math.max(0.35, eq.model.size_z * 0.55), z),
                priority: 30,
            });
        }

        for (const dp of devicePins) {
            // Skip floating pill bubble when bound to a real 3D model (the real 3D model itself is clickable & labeled!)
            if (dp.hasRealModel) continue;
            const [x, y, z] = buildingZUpToGltf(
                dp.pin.positionZUp[0],
                dp.pin.positionZUp[1],
                dp.pin.positionZUp[2],
            );
            entries.push({
                id: `dev:${dp.pin.resourceId}`,
                kind: "device",
                floorId: dp.pin.floorId,
                worldPos: new THREE.Vector3(x, y + 0.34, z),
                priority: 108,
            });
        }

        for (const det of liveDetections) {
            const [x, y, z] = buildingZUpToGltf(det.worldZUp[0], det.worldZUp[1], det.worldZUp[2]);
            const heightOffset =
                det.kind === "person" || det.kind === "doorbell"
                    ? 1.56
                    : det.kind === "vehicle"
                      ? 1.28
                      : 0.98;
            entries.push({
                id: `pres:${det.id}`,
                kind: "presence",
                floorId: det.floorId,
                worldPos: new THREE.Vector3(x, y + heightOffset, z),
                priority: 160,
            });
        }

        for (const fl of liveFlights.slice(0, 12)) {
            const { pos } = projectFlightToGltf(fl, 0);
            entries.push({
                id: `flight:${fl.hex}`,
                kind: "flight",
                floorId: "all",
                worldPos: new THREE.Vector3(pos[0], pos[1] + 2.4, pos[2]),
                priority: 128,
            });
        }

        for (const rc of roomClimates) {
            entries.push({
                id: `climate:${rc.roomId}`,
                kind: "climate",
                floorId: rc.floorId,
                worldPos: new THREE.Vector3(rc.worldPos[0], rc.worldPos[1] + 0.75, rc.worldPos[2]),
                priority: 132,
            });
        }

        if (xrayMode !== "off" && xrayOverlay) {
            for (const m of xrayOverlay.markers) {
                const [x, y, z] = buildingZUpToGltf(m.positionZUp[0], m.positionZUp[1], m.positionZUp[2]);
                entries.push({
                    id: `xray:${m.id}`,
                    kind: "xray",
                    floorId: m.floorId,
                    worldPos: new THREE.Vector3(x, y + 0.45, z),
                    priority: 165,
                });
            }
        }

        return entries;
    }, [
        activePresets,
        devicePins,
        liveDetections,
        liveFlights,
        roomClimates,
        xrayMode,
        xrayOverlay,
        sceneData.rooms,
        sceneData.equipment,
        roomFloorById,
    ]);

    // Mount Three.js engine when sceneData changes or recovers from iPadOS WebGL context loss
    useEffect(() => {
        const container = mountRef.current;
        if (!container) return;
        container.dataset.twinEpoch = String(engineEpoch);

        let engine: TwinEngine;
        try {
            engine = new TwinEngine(
                container,
                sceneData,
                roomFloorById,
                labelsLayerRef.current,
                {
                    activeFloor: "all",
                    viewMode: "3d",
                    wallsCutaway: false,
                    wiresEnabled: false,
                    visibleWireDomains: {
                        electrical: true,
                        plumbing: true,
                        networking: true,
                        environmental: true,
                    },
                    showViewsPins: true,
                    showCameraFovs: true,
                    showWifiCoverage: true,
                    showFlights: false,
                    showClimate: false,
                    liveSkyEnabled: true,
                    atmosphere: null,
                    placementMode: false,
                    selectedAssetId: null,
                    selectedPinResourceId: null,
                    selectedFlightHex: null,
                    devicePins: [],
                    labelMeta: [],
                },
                { onSelectAsset: () => {} },
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : "WebGL is unavailable in this browser.";
            queueMicrotask(() => setWebglError(msg));
            return;
        }

        engineRef.current = engine;
        onRegisterCaptureBridge?.({
            getCanvas: () => engineRef.current?.getCanvasElement() ?? null,
            setPostRenderSink: (sink) => engineRef.current?.setPostRenderCaptureSink(sink),
            seekSeasonalEvent: (tSec) => engineRef.current?.seekSeasonalEvent(tSec),
            getSeasonalEventTimeSec: () => engineRef.current?.getSeasonalEventTimeSec() ?? 0,
        });
        return () => {
            onRegisterCaptureBridge?.(null);
            engine.dispose();
            engineRef.current = null;
        };
    }, [sceneData, roomFloorById, engineEpoch, onRegisterCaptureBridge]);

    // Sync view state & callbacks into imperative Three.js engine
    useEffect(() => {
        engineRef.current?.setCallbacks({
            onSelectAsset,
            onSelectPin,
            onSelectFlight,
            onSelectPlacedAsset,
            onTransformPlacedAsset,
            onSelectXrayMarker,
            onSelectWall,
            onDropWallFixture,
            onSelectWallFixture,
            onMoveWallFixture,
            onMoveWireWaypoint,
            onSelectRoom,
            onPlaceAtPoint,
            onCalibrationPickPoint,
            onLoadProgress,
            onFirstFrame: () => {
                setCachedPoster(null);
                onFirstFrame?.();
            },
            onViewSettled,
            onMeasuredFps,
            onSeasonalEventFinished,
            onContextLost: () => {
                window.setTimeout(() => setEngineEpoch((e) => e + 1), 350);
            },
        });
    }, [
        onSelectAsset,
        onSelectPin,
        onSelectFlight,
        onSelectPlacedAsset,
        onTransformPlacedAsset,
        onSelectXrayMarker,
        onSelectWall,
        onDropWallFixture,
        onSelectWallFixture,
        onMoveWallFixture,
        onMoveWireWaypoint,
        onSelectRoom,
        onPlaceAtPoint,
        onCalibrationPickPoint,
        onLoadProgress,
        onFirstFrame,
        onViewSettled,
        onMeasuredFps,
        onSeasonalEventFinished,
    ]);

    useEffect(() => {
        engineRef.current?.syncState({
            activeFloor,
            viewMode,
            wallsCutaway,
            wiresEnabled,
            visibleWireDomains,
            showViewsPins,
            showCameraFovs,
            showWifiCoverage,
            showFlights,
            showClimate,
            liveSkyEnabled,
            atmosphere,
            placementMode,
            calibrationPickMode,
            selectedAssetId,
            selectedPinResourceId,
            selectedFlightHex,
            selectedPlacedAssetId,
            hiddenAssetIds,
            placedLibraryAssets,
            assetSwaps,
            libraryCatalogById,
            devicePins,
            ambientLights,
            liveDetections,
            motionTrails,
            motionRenderTier,
            liveFlights,
            flightsFetchedAtMs,
            climateRoomTints,
            roomLightGlows,
            gizmoMode,
            xrayMode,
            xrayOverlay,
            wallWiringMode,
            selectedWall,
            wallGridMode,
            wallFixtures,
            customWireRuns,
            selectedWallFixtureId,
            allInteriorWalls,
            catalogPrefabs,
            stwinWires,
            stwinWalls,
            stwinMaterials,
            activeSeason,
            activeSeasonalEvent,
            seasonalEventPlaying,
            seasonalEventLoop,
            labelMeta,
        });
    }, [
        activeFloor,
        viewMode,
        wallsCutaway,
        wiresEnabled,
        visibleWireDomains,
        showViewsPins,
        showCameraFovs,
        showWifiCoverage,
        showFlights,
        showClimate,
        liveSkyEnabled,
        atmosphere,
        placementMode,
        calibrationPickMode,
        selectedAssetId,
        selectedPinResourceId,
        selectedFlightHex,
        selectedPlacedAssetId,
        hiddenAssetIds,
        placedLibraryAssets,
        assetSwaps,
        libraryCatalogById,
        devicePins,
        ambientLights,
        liveDetections,
        motionTrails,
        motionRenderTier,
        liveFlights,
        flightsFetchedAtMs,
        climateRoomTints,
        roomLightGlows,
        gizmoMode,
        xrayMode,
        xrayOverlay,
        wallWiringMode,
        selectedWall,
        wallGridMode,
        wallFixtures,
        customWireRuns,
        selectedWallFixtureId,
        allInteriorWalls,
        catalogPrefabs,
        stwinWires,
        stwinWalls,
        stwinMaterials,
        activeSeason,
        activeSeasonalEvent,
        seasonalEventPlaying,
        seasonalEventLoop,
        labelMeta,
    ]);

    useEffect(() => {
        if (cameraCommand) {
            engineRef.current?.flyTo(cameraCommand);
        }
    }, [cameraCommand]);

    if (webglError) {
        return (
            <div className="flex h-full w-full items-center justify-center p-6 text-center">
                <div className="sentinel-surface-card max-w-md space-y-2 rounded-2xl p-5">
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                        3D Viewport Unavailable
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">{webglError}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="relative h-full w-full overflow-hidden select-none">
            <div ref={mountRef} className="h-full w-full" />
            {cachedPoster && (
                <img
                    src={cachedPoster}
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-[5] h-full w-full object-cover"
                />
            )}

            {/* Screen-Space Projected Pins & Decluttered Labels */}
            <div ref={labelsLayerRef} className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
                {activePresets.map((preset) => (
                    <button
                        key={`pin:${preset.id}`}
                        data-twin-label={`pin:${preset.id}`}
                        type="button"
                        onClick={() => onSelectPreset(preset)}
                        style={{ display: "none" }}
                        className="pointer-events-auto absolute top-0 left-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--accent)]/55 bg-[var(--bg-surface-solid)]/88 px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap text-[var(--text-primary)] shadow-md backdrop-blur-md transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                    >
                        <span aria-hidden="true" className="text-[12px] leading-none text-[var(--accent)]">
                            ◎
                        </span>
                        <span>{preset.label}</span>
                    </button>
                ))}

                {sceneData.rooms.map((room) => {
                    const floorId = room.parent_id ?? room.floor_id ?? "fl_main";
                    if (floorId === "fl_framing" || floorId === "fl_exterior" || floorId === "fl_site") {
                        return null;
                    }
                    return (
                        <button
                            key={`room:${room.id}`}
                            data-twin-label={`room:${room.id}`}
                            type="button"
                            onClick={() => onSelectRoom?.(room.id)}
                            title={`Center camera on ${room.name}`}
                            style={{ display: "none" }}
                            className="pointer-events-auto absolute top-0 left-0 cursor-pointer items-center rounded-md border border-transparent bg-[var(--bg-canvas)]/76 px-2 py-0.5 text-[10.5px] font-semibold tracking-wide whitespace-nowrap text-[var(--text-secondary)] backdrop-blur-xs transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface-solid)]/92 hover:text-[var(--text-primary)]"
                        >
                            {room.name}
                        </button>
                    );
                })}

                {devicePins
                    .filter((dp) => !dp.hasRealModel)
                    .map((dp) => {
                        const selected = selectedPinResourceId === dp.pin.resourceId;
                        return (
                            <button
                                key={`dev:${dp.pin.resourceId}`}
                                data-twin-label={`dev:${dp.pin.resourceId}`}
                                type="button"
                                onClick={() => onSelectPin(dp.pin.resourceId)}
                                style={{ display: "none" }}
                                className={`pointer-events-auto absolute top-0 left-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shadow-md backdrop-blur-md transition-colors ${
                                    selected
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : dp.isWifiAp
                                          ? "border-sky-400/55 bg-[var(--bg-surface-solid)]/90 text-[var(--text-primary)] hover:border-[var(--accent)]"
                                          : "border-emerald-400/55 bg-[var(--bg-surface-solid)]/90 text-[var(--text-primary)] hover:border-[var(--accent)]"
                                }`}
                            >
                                {dp.isCamera ? (
                                    <Video
                                        className={`h-3 w-3 shrink-0 ${
                                            selected ? "text-[var(--accent-fg)]" : "text-emerald-400"
                                        }`}
                                    />
                                ) : dp.isWifiAp ? (
                                    <Wifi
                                        className={`h-3 w-3 shrink-0 ${
                                            selected ? "text-[var(--accent-fg)]" : "text-sky-400"
                                        }`}
                                    />
                                ) : dp.isLight ? (
                                    <Lightbulb
                                        className="h-3 w-3 shrink-0"
                                        style={{
                                            color: selected
                                                ? "currentColor"
                                                : dp.lightOn
                                                  ? (dp.lightColorHex ?? "#f59e0b")
                                                  : "var(--text-muted)",
                                        }}
                                    />
                                ) : (
                                    <span
                                        aria-hidden="true"
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: selected ? "currentColor" : dp.accentHex }}
                                    />
                                )}
                                <span>{dp.label}</span>
                            </button>
                        );
                    })}

                {liveDetections.map((det) => (
                    <button
                        key={`pres:${det.id}`}
                        data-twin-label={`pres:${det.id}`}
                        type="button"
                        onClick={() => onSelectPin(det.resourceId)}
                        style={{ display: "none", borderColor: `${det.accentHex}cc` }}
                        className="pointer-events-auto absolute top-0 left-0 cursor-pointer items-center gap-1.5 rounded-full border bg-zinc-950/92 px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap text-white shadow-lg backdrop-blur-md transition-colors hover:bg-zinc-900"
                    >
                        <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: det.accentHex }}
                        />
                        {det.kind === "person" ? (
                            <Footprints className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                        ) : det.kind === "vehicle" ? (
                            <Car className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                        ) : det.kind === "animal" ? (
                            <PawPrint className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                        ) : det.kind === "package" ? (
                            <Package className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                        ) : det.kind === "doorbell" ? (
                            <Bell className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                        ) : (
                            <Radar className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                        )}
                        <span>{det.label}</span>
                        <span
                            aria-hidden="true"
                            className="pointer-events-none absolute -bottom-1.5 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-r border-b bg-zinc-950/92"
                            style={{ borderColor: `${det.accentHex}cc` }}
                        />
                    </button>
                ))}

                {liveFlights.slice(0, 12).map((fl) => {
                    const selected = selectedFlightHex === fl.hex;
                    const altK =
                        fl.alt_ft >= 1000 ? `${(fl.alt_ft / 1000).toFixed(1)}k ft` : `${fl.alt_ft} ft`;
                    return (
                        <button
                            key={`flight:${fl.hex}`}
                            data-twin-label={`flight:${fl.hex}`}
                            type="button"
                            onClick={() => onSelectFlight?.(fl.hex)}
                            style={{ display: "none" }}
                            className={`pointer-events-auto absolute top-0 left-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap shadow-md backdrop-blur-md transition hover:scale-105 ${
                                selected
                                    ? "border-amber-300 bg-amber-500/90 text-zinc-950"
                                    : "border-sky-300/50 bg-slate-950/80 text-sky-100 hover:border-sky-300"
                            }`}
                        >
                            <Plane className="h-3 w-3 shrink-0" />
                            <span className="font-mono">{fl.callsign}</span>
                            <span className="opacity-75">{altK}</span>
                        </button>
                    );
                })}

                {xrayMode !== "off" &&
                    xrayOverlay?.markers.map((m) => (
                        <button
                            key={`xray:${m.id}`}
                            data-twin-label={`xray:${m.id}`}
                            type="button"
                            onClick={() => onSelectXrayMarker?.(m.id)}
                            style={{ display: "none", borderColor: `${m.colorHex}cc` }}
                            className="pointer-events-auto absolute top-0 left-0 cursor-pointer items-center gap-1.5 rounded-full border bg-zinc-950/92 px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap text-white shadow-xl backdrop-blur-md transition hover:scale-105"
                        >
                            {m.kind === "shutoff_water" ? (
                                <Droplets className="h-3 w-3 shrink-0" style={{ color: m.colorHex }} />
                            ) : m.kind === "shutoff_hvac" || m.kind === "shutoff_gas" ? (
                                <Flame className="h-3 w-3 shrink-0" style={{ color: m.colorHex }} />
                            ) : (
                                <Zap className="h-3 w-3 shrink-0" style={{ color: m.colorHex }} />
                            )}
                            <span>{m.label}</span>
                            <span className="max-w-[130px] truncate text-[10px] font-normal text-zinc-300">
                                · {m.subtitle}
                            </span>
                        </button>
                    ))}

                {roomClimates.map((rc) => (
                    <button
                        key={`climate:${rc.roomId}`}
                        data-twin-label={`climate:${rc.roomId}`}
                        type="button"
                        onClick={() => onSelectRoom?.(rc.roomId)}
                        style={{ display: "none", borderColor: `${rc.tintHex}aa` }}
                        className="pointer-events-auto absolute top-0 left-0 cursor-pointer items-center gap-1 rounded-full border bg-zinc-950/88 px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap text-white shadow-md backdrop-blur-md"
                    >
                        <Thermometer className="h-3 w-3 shrink-0" style={{ color: rc.tintHex }} />
                        <span className="font-mono">{rc.tempLabel}</span>
                        {typeof rc.humidityPct === "number" && (
                            <span className="font-mono text-[9.5px] opacity-75">
                                {Math.round(rc.humidityPct)}%
                            </span>
                        )}
                    </button>
                ))}

                {sceneData.equipment.map((eq) => {
                    const selected = selectedAssetId === eq.asset.id;
                    return (
                        <button
                            key={`eq:${eq.asset.id}`}
                            data-twin-label={`eq:${eq.asset.id}`}
                            type="button"
                            onClick={() => onSelectAsset(eq.asset.id)}
                            style={{ display: "none" }}
                            className={`pointer-events-auto absolute top-0 left-0 cursor-pointer items-center rounded-md border px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap shadow-xs backdrop-blur-xs transition-colors ${
                                selected
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)]/82 text-[var(--text-primary)] hover:border-[var(--accent)]"
                            }`}
                        >
                            {eq.asset.name}
                        </button>
                    );
                })}
            </div>
            {/* Stationary Clickable Live Motion Strip (rock-steady click target even while orbiting) */}
            {liveDetections.length > 0 && !wallWiringMode && (
                <div
                    role="region"
                    aria-label="Live Motion Events"
                    className="pointer-events-none absolute top-[62px] left-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1.5 md:top-[64px] md:left-4 md:max-w-[420px]"
                >
                    {liveDetections.slice(0, 4).map((det) => (
                        <button
                            key={`dock-pres:${det.id}`}
                            type="button"
                            onClick={() => onSelectPin(det.resourceId)}
                            style={{ borderColor: `${det.accentHex}99` }}
                            className="pointer-events-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border bg-zinc-950/88 px-2.5 text-[11px] font-semibold whitespace-nowrap text-white shadow-lg backdrop-blur-md transition-colors hover:bg-zinc-900"
                        >
                            <span
                                className="h-2 w-2 shrink-0 animate-pulse rounded-full"
                                style={{ backgroundColor: det.accentHex }}
                            />
                            {det.kind === "person" ? (
                                <Footprints className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                            ) : det.kind === "vehicle" ? (
                                <Car className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                            ) : det.kind === "animal" ? (
                                <PawPrint className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                            ) : det.kind === "package" ? (
                                <Package className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                            ) : det.kind === "doorbell" ? (
                                <Bell className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                            ) : (
                                <Radar className="h-3 w-3 shrink-0" style={{ color: det.accentHex }} />
                            )}
                            <span>{det.label}</span>
                            <span className="max-w-[120px] truncate text-[10px] font-normal text-zinc-300">
                                · {det.cameraName}
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
