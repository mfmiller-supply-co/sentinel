import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { TwinAtmosphereState } from "./twinAtmosphere";
import type { TwinLiveCameraDetection, TwinMotionTrail } from "./twinCameraPresence";
import { gltfToBuildingZUp, type TwinDevicePin, type TwinSeason } from "./twinDevices";
import { TwinEventsRig } from "./twinEventsRig";
import { TwinFlightsRig } from "./twinFlights";
import { buildGhostSilhouette, computeGhostHeadingYaw } from "./twinMotionGhosts";
import type { MotionRenderTier } from "./twinPoseEngine";
import {
    buildBuiltinLibraryMesh,
    type TwinAssetSwap,
    type TwinLibraryCatalogItem,
    type TwinPlacedLibraryAsset,
} from "./twinLibrary";
import { TwinSkyRig } from "./twinSky";
import { attachExteriorWeatherShader, TwinWeatherRig } from "./twinWeather";
import type { TwinGizmoMode, TwinRoomLightGlow, TwinXrayMode, TwinXrayOverlayData } from "./twinXray";
import {
    FINE_GRID_M,
    NEC_HEIGHT_PRESETS,
    STUD_SPACING_M,
    WALL_FIXTURE_META,
    findWallPlaneForOverlay,
    necRomexColorForAmps,
    pickWallFromClick,
    snapToWallGrid,
    wallUvToWorldZUp,
    worldZUpToWallUv,
    type TwinCustomWireRun,
    type TwinWallFixture,
    type WallGridMode,
    type WallPlaneSpec,
} from "./twinWallWiring";
import {
    computeFloorRfHeatmap,
    computePhysicalFixtureIntensity,
    indexMaterialsMetadata,
    kelvinToHex,
    roomLrvBounceMultiplier,
} from "./twinPhysics";
import {
    WIRE_DOMAIN_META,
    buildingZUpToGltf,
    normalizeWireDomain,
    resolveTwinAssetUrl,
    type TwinCatalogPrefab,
    type TwinFlight,
    type TwinMaterialsResponse,
    type TwinSceneResponse,
    type TwinSeasonalEvent,
    type TwinWallRecord,
    type TwinWireDomain,
    type TwinWireRecord,
} from "./twinTypes";

export interface CameraFlyCommand {
    seq: number;
    target: [number, number, number];
    position: [number, number, number];
    /** When true, keeps the current camera horizontal viewing azimuth and uses distance/elevation from `position` */
    preserveAzimuth?: boolean;
}

export interface TwinLabelMeta {
    id: string;
    kind: "pin" | "room" | "equipment" | "device" | "presence" | "flight" | "climate" | "xray";
    floorId: string;
    worldPos: THREE.Vector3;
    priority: number;
}

export interface TwinDevicePinRenderItem {
    pin: TwinDevicePin;
    /** True when bound to an actual 3D .glb model in scene.equipment — suppresses synthetic bubble geometry! */
    hasRealModel?: boolean;
    accentHex: string;
    isCamera: boolean;
    isWifiAp: boolean;
    isLight: boolean;
    lightOn?: boolean;
    lightColorHex?: string;
    lightBrightnessPct?: number;
    mountStyle?: "ceiling" | "wall";
}

export interface TwinAmbientLightRenderItem {
    assetId: string;
    positionZUp: [number, number, number];
    sizeX: number;
    sizeY: number;
    sizeZ: number;
    floorId: string;
    isOn: boolean;
    colorHex: string;
    brightnessPct: number;
    festiveMulti?: boolean;
}

export interface TwinEngineViewState {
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
    selectedAssetId: string | null;
    selectedPinResourceId: string | null;
    selectedFlightHex?: string | null;
    selectedPlacedAssetId?: string | null;
    hiddenAssetIds?: ReadonlySet<string>;
    placedLibraryAssets?: ReadonlyArray<TwinPlacedLibraryAsset>;
    assetSwaps?: Readonly<Record<string, TwinAssetSwap>>;
    libraryCatalogById?: ReadonlyMap<string, TwinLibraryCatalogItem>;
    devicePins: ReadonlyArray<TwinDevicePinRenderItem>;
    ambientLights?: ReadonlyArray<TwinAmbientLightRenderItem>;
    liveDetections?: ReadonlyArray<TwinLiveCameraDetection>;
    motionTrails?: ReadonlyArray<TwinMotionTrail>;
    motionRenderTier?: MotionRenderTier;
    liveFlights?: ReadonlyArray<TwinFlight>;
    flightsFetchedAtMs?: number;
    climateRoomTints?: ReadonlyMap<string, string>;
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
    labelMeta: TwinLabelMeta[];
}

export interface TwinEngineCallbacks {
    onSelectAsset: (assetId: string | null) => void;
    onSelectPin?: (resourceId: string | null) => void;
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
    onPlaceAtPoint?: (
        positionZUp: [number, number, number],
        autoYawDeg: number,
        floorId: string,
        hitAssetId?: string,
    ) => void;
    onCalibrationPickPoint?: (positionZUp: [number, number, number]) => void;
    onLoadProgress?: (loaded: number, total: number) => void;
    onFirstFrame?: () => void;
    onViewSettled?: () => void;
    onMeasuredFps?: (fps: number) => void;
    onSeasonalEventFinished?: () => void;
    onContextLost?: () => void;
}

// ── Module-Level GLB Binary Cache & Instant-Return Frame Snapshot Cache ──────

let cachedGlbReleaseId: string | null = null;
const glbBufferCache = new Map<string, Promise<ArrayBuffer>>();

function fetchGlbArrayBuffer(url: string, releaseId: string | undefined): Promise<ArrayBuffer> {
    if (releaseId && cachedGlbReleaseId !== releaseId) {
        glbBufferCache.clear();
        cachedGlbReleaseId = releaseId;
    }
    const existing = glbBufferCache.get(url);
    if (existing) return existing;

    const req = fetch(url, {
        credentials: "same-origin",
    }).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
    });
    req.catch(() => {
        if (glbBufferCache.get(url) === req) {
            glbBufferCache.delete(url);
        }
    });
    glbBufferCache.set(url, req);
    return req;
}

interface CachedTwinFrameSnapshot {
    releaseId: string;
    posterDataUrl: string | null;
    camPos: [number, number, number];
    target: [number, number, number];
}

let cachedFrameSnapshot: CachedTwinFrameSnapshot | null = null;

export function getCachedTwinPoster(releaseId: string | undefined): string | null {
    if (!releaseId || !cachedFrameSnapshot || cachedFrameSnapshot.releaseId !== releaseId) {
        return null;
    }
    return cachedFrameSnapshot.posterDataUrl;
}

interface SeasonalFoliageStateSpec {
    visible?: boolean;
    color_hex?: string;
    opacity?: number;
    scale?: number;
}

interface SeasonalFoliageRig {
    states: Partial<Record<TwinSeason, SeasonalFoliageStateSpec>>;
    foliageMeshes: Array<{
        mesh: THREE.Mesh;
        baseScale: THREE.Vector3;
        variant: "outer" | "inner" | "accent" | "default";
        mats: THREE.MeshStandardMaterial[];
    }>;
}

interface FloorBucket {
    roomsGroup: THREE.Group;
    equipmentGroup: THREE.Group;
}

function readCanvasThemeColor(): THREE.Color {
    if (typeof window === "undefined") return new THREE.Color("#18181b");
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--bg-canvas").trim();
    try {
        if (raw) return new THREE.Color(raw);
    } catch {
        // fallback below
    }
    return new THREE.Color("#18181b");
}

function isFloorVisible(floorId: string, activeFloor: string, wallsCutaway: boolean): boolean {
    if (activeFloor === "all") {
        if (wallsCutaway && (floorId === "fl_exterior" || floorId === "fl_framing")) return false;
        return true;
    }
    if (activeFloor === "fl_exterior") {
        return floorId === "fl_exterior" || floorId === "fl_site" || floorId === "fl_framing";
    }
    if (activeFloor === "fl_framing") {
        // Onion-peel view: show the structural frame sitting directly on top of the foundation & terrain
        return floorId === "fl_framing" || floorId === "fl_site";
    }
    return floorId === activeFloor;
}

function isInteriorFloorId(floorId: string): boolean {
    return floorId !== "fl_site" && floorId !== "fl_exterior" && floorId !== "fl_framing";
}

function cutawayHeightForFloor(activeFloor: string, hasUpperFloor = false): number {
    if (activeFloor === "fl_lower") return 1.35;
    if (activeFloor === "fl_ground") return 1.95;
    if (activeFloor === "fl_upper") return 5.15;
    if (activeFloor === "fl_main") return 4.45;
    if (activeFloor === "all") return hasUpperFloor ? 5.15 : 4.45;
    return 100;
}

function disposeObject3D(root: THREE.Object3D): void {
    root.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
            obj.geometry?.dispose();
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) {
                if (m) m.dispose();
            }
        } else if (obj instanceof THREE.Sprite) {
            obj.material?.dispose();
        }
    });
}

const NON_LUMINOUS_PART_RE =
    /wire|cord|canopy|backplate|frame|trim|bezel|housing|bar|rod|cap|post|socket|stem|bark|metal|brass|swivel|mount|bracket|clip|pine|needle|foliage|branch|trunk|skirt|stand|ribbon|bow|gift|present|box|wood|wreathgreen|garlandgreen/i;
const LUMINOUS_PART_RE =
    /bulb|glow|diffuser|lens|sconceglass|amber|flame|ember|filament|neon|star|topper|fairy|twinkle|treelight|xmasbulb/i;

function isLuminousFixturePart(mesh: THREE.Mesh, mat: THREE.MeshStandardMaterial): boolean {
    const meshName = mesh.name || "";
    const matName = mat.name || "";
    if (NON_LUMINOUS_PART_RE.test(meshName) || NON_LUMINOUS_PART_RE.test(matName)) {
        return false;
    }
    if (LUMINOUS_PART_RE.test(meshName) || LUMINOUS_PART_RE.test(matName)) {
        return true;
    }
    const emSum = mat.emissive.r + mat.emissive.g + mat.emissive.b;
    return emSum > 0.08 && mat.emissiveIntensity > 0.05;
}

function isSaturatedLedColor(color: THREE.Color): boolean {
    const hsl = { h: 0, s: 0, l: 0 };
    color.getHSL(hsl);
    return hsl.s >= 0.42 && hsl.l >= 0.12 && hsl.l <= 0.88;
}

/**
 * Enhances saturated LED colors to punchy real-life diode chroma (preventing ACESFilmic
 * from desaturating bright red/green/blue LEDs to pastel), while keeping non-colored
 * bulbs in warm classic incandescent tungsten tones.
 */
function tuneFixtureColor(raw: THREE.Color): { color: THREE.Color; isColoredLed: boolean } {
    const hsl = { h: 0, s: 0, l: 0 };
    raw.getHSL(hsl);
    if (hsl.s >= 0.42 && hsl.l >= 0.12 && hsl.l <= 0.88) {
        const vivid = new THREE.Color().setHSL(
            hsl.h,
            Math.min(1, Math.max(hsl.s * 1.28, 0.9)),
            Math.max(0.45, Math.min(0.55, hsl.l)),
        );
        return { color: vivid, isColoredLed: true };
    }
    // Non-colored / warm-white bulb -> classic cozy incandescent tungsten glow
    const warm = raw.clone();
    if (hsl.s < 0.35 && hsl.l > 0.55) {
        warm.lerp(new THREE.Color("#ffbe63"), 0.45);
    }
    return { color: warm, isColoredLed: false };
}

function sampleWorldBulbPoints(
    meshes: ReadonlyArray<{ mesh: THREE.Mesh; color: THREE.Color }>,
    minSpacingM: number,
    maxPoints: number,
): Array<{ pos: THREE.Vector3; color: THREE.Color }> {
    const samples: Array<{ pos: THREE.Vector3; color: THREE.Color }> = [];
    const minDistSq = minSpacingM * minSpacingM;
    const v = new THREE.Vector3();

    for (const entry of meshes) {
        entry.mesh.updateWorldMatrix(true, false);
        const posAttr = entry.mesh.geometry?.getAttribute("position");
        if (!posAttr || posAttr.count === 0) continue;
        // Stride lightly across vertices to find evenly distributed bulb centers quickly
        const stride = Math.max(1, Math.floor(posAttr.count / Math.max(24, maxPoints * 4)));
        for (let i = 0; i < posAttr.count; i += stride) {
            v.fromBufferAttribute(posAttr, i).applyMatrix4(entry.mesh.matrixWorld);
            let tooClose = false;
            for (const existing of samples) {
                if (existing.pos.distanceToSquared(v) < minDistSq) {
                    tooClose = true;
                    break;
                }
            }
            if (!tooClose) {
                samples.push({ pos: v.clone(), color: entry.color.clone() });
                if (samples.length >= maxPoints) return samples;
            }
        }
    }
    return samples;
}

function buildCameraFovFrustum(
    hfovDeg: number,
    vfovDeg: number,
    rangeM: number,
    accentHex: string,
    selected: boolean,
): THREE.Group {
    const group = new THREE.Group();
    const clampedH = Math.max(20, Math.min(172, hfovDeg));
    const clampedV = Math.max(15, Math.min(140, vfovDeg));
    const reach = Math.max(1.5, Math.min(35, rangeM));

    const halfW = reach * Math.tan((clampedH * Math.PI) / 360);
    const halfH = reach * Math.tan((clampedV * Math.PI) / 360);

    // Local camera space: apex at (0,0,0), aiming along -Z
    const tl = [-halfW, halfH, -reach];
    const tr = [halfW, halfH, -reach];
    const br = [halfW, -halfH, -reach];
    const bl = [-halfW, -halfH, -reach];

    // 4 translucent pyramid side faces
    const faceVerts = new Float32Array([
        0,
        0,
        0,
        ...tl,
        ...tr,
        0,
        0,
        0,
        ...tr,
        ...br,
        0,
        0,
        0,
        ...br,
        ...bl,
        0,
        0,
        0,
        ...bl,
        ...tl,
    ]);
    const faceGeom = new THREE.BufferGeometry();
    faceGeom.setAttribute("position", new THREE.BufferAttribute(faceVerts, 3));
    faceGeom.computeVertexNormals();
    const faceMat = new THREE.MeshBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: selected ? 0.22 : 0.11,
        side: THREE.DoubleSide,
        depthWrite: false,
    });
    const faceMesh = new THREE.Mesh(faceGeom, faceMat);
    faceMesh.renderOrder = 4;
    group.add(faceMesh);

    // Crisp wireframe frustum edges (4 rays from apex + far rectangle)
    const edgeVerts = new Float32Array([
        0,
        0,
        0,
        ...tl,
        0,
        0,
        0,
        ...tr,
        0,
        0,
        0,
        ...br,
        0,
        0,
        0,
        ...bl,
        ...tl,
        ...tr,
        ...tr,
        ...br,
        ...br,
        ...bl,
        ...bl,
        ...tl,
    ]);
    const edgeGeom = new THREE.BufferGeometry();
    edgeGeom.setAttribute("position", new THREE.BufferAttribute(edgeVerts, 3));
    const edgeMat = new THREE.LineBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: selected ? 0.92 : 0.5,
        depthWrite: false,
    });
    const edges = new THREE.LineSegments(edgeGeom, edgeMat);
    edges.renderOrder = 5;
    group.add(edges);

    return group;
}

function buildWifiCoverageDome(
    radiusM: number,
    mountStyle: "ceiling" | "wall",
    accentHex: string,
    selected: boolean,
): THREE.Group {
    const group = new THREE.Group();
    const reach = Math.max(2.5, Math.min(24, radiusM));
    const innerReach = reach * 0.52;

    // Wall AP radiates forward along -Z as a directional hemisphere; Ceiling AP radiates 360°
    const phiStart = mountStyle === "wall" ? Math.PI : 0;
    const phiLength = mountStyle === "wall" ? Math.PI : Math.PI * 2;

    const outerGeom = new THREE.SphereGeometry(reach, 28, 16, phiStart, phiLength, 0, Math.PI);
    const outerMat = new THREE.MeshBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: selected ? 0.14 : 0.075,
        side: THREE.DoubleSide,
        depthWrite: false,
    });
    const outerMesh = new THREE.Mesh(outerGeom, outerMat);
    outerMesh.renderOrder = 3;
    group.add(outerMesh);

    // Stronger high-throughput inner zone (5/6 GHz sweet spot)
    const innerGeom = new THREE.SphereGeometry(innerReach, 22, 14, phiStart, phiLength, 0, Math.PI);
    const innerMat = new THREE.MeshBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: selected ? 0.22 : 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
    });
    const innerMesh = new THREE.Mesh(innerGeom, innerMat);
    innerMesh.renderOrder = 4;
    group.add(innerMesh);

    // Crisp horizontal coverage rings (great in both 3D and 2D Plan!)
    const ringPts: number[] = [];
    const segs = 48;
    const startAngle = mountStyle === "wall" ? Math.PI : 0;
    const sweepAngle = mountStyle === "wall" ? Math.PI : Math.PI * 2;
    for (const r of [innerReach, reach]) {
        for (let i = 0; i < segs; i += 1) {
            const a0 = startAngle + (i / segs) * sweepAngle;
            const a1 = startAngle + ((i + 1) / segs) * sweepAngle;
            ringPts.push(Math.cos(a0) * r, 0, Math.sin(a0) * r, Math.cos(a1) * r, 0, Math.sin(a1) * r);
        }
    }
    const ringGeom = new THREE.BufferGeometry();
    ringGeom.setAttribute("position", new THREE.BufferAttribute(new Float32Array(ringPts), 3));
    const ringMat = new THREE.LineBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: selected ? 0.85 : 0.42,
        depthWrite: false,
    });
    const rings = new THREE.LineSegments(ringGeom, ringMat);
    rings.renderOrder = 5;
    group.add(rings);

    return group;
}

export class TwinEngine {
    private readonly container: HTMLElement;
    private readonly releaseId: string;
    private readonly renderer: THREE.WebGLRenderer;
    private readonly scene: THREE.Scene;
    private readonly envTarget: THREE.WebGLRenderTarget;
    private readonly hemiLight: THREE.HemisphereLight;
    private readonly sunLight: THREE.DirectionalLight;
    private readonly rimLight: THREE.DirectionalLight;
    private readonly perspCam: THREE.PerspectiveCamera;
    private readonly orthoCam: THREE.OrthographicCamera;
    private readonly controls: OrbitControls;
    private readonly floorBuckets = new Map<string, FloorBucket>();
    private readonly roomShellMaterials: Array<{
        mat: THREE.Material;
        floorId: string;
        roomId?: string;
        origEmissive?: THREE.Color;
        origEmissiveIntensity?: number;
    }> = [];
    private readonly equipmentRoots = new Map<string, { group: THREE.Object3D; floorId: string }>();
    private readonly seasonalFoliageRigs = new Map<string, SeasonalFoliageRig>();
    private readonly roomShellRoots = new Map<string, THREE.Object3D>();
    private readonly catalogPrefabCache = new Map<string, THREE.Object3D | "loading" | "error">();
    private readonly placedLibraryGroup = new THREE.Group();
    private readonly placedLibraryRoots = new Map<
        string,
        { group: THREE.Group; floorId: string; modelKey: string; token: number }
    >();
    private readonly swappedLibraryGroup = new THREE.Group();
    private readonly swappedRoots = new Map<
        string,
        { group: THREE.Group; floorId: string; modelKey: string; token: number }
    >();
    private readonly libraryLoader = new GLTFLoader();
    private libraryLoadToken = 0;
    private readonly wireGroups = new Map<TwinWireDomain, THREE.Group>();
    private readonly devicePinsGroup = new THREE.Group();
    private readonly presenceGroup = new THREE.Group();
    private readonly windowSpillGroup = new THREE.Group();
    private readonly xrayGroup = new THREE.Group();
    private readonly wallGridGroup = new THREE.Group();
    private readonly wallFixturesGroup = new THREE.Group();
    private readonly customWiresGroup = new THREE.Group();
    private readonly wifiHeatmapGroup = new THREE.Group();
    private wallDragState:
        | {
              kind: "fixture";
              fixtureId: string;
              object: THREE.Object3D;
              wall: WallPlaneSpec;
              lastU: number;
              lastV: number;
              moved: boolean;
          }
        | {
              kind: "waypoint";
              wireRunId: string;
              waypointIndex: number;
              object: THREE.Object3D;
              wall: WallPlaneSpec;
              lastU: number;
              lastV: number;
              moved: boolean;
          }
        | null = null;
    private readonly transformControls: TransformControls;
    private gizmoDragging = false;
    private gizmoJustReleasedAt = 0;
    private readonly skyRig: TwinSkyRig;
    private readonly weatherRig: TwinWeatherRig;
    private readonly flightsRig: TwinFlightsRig;
    private readonly eventsRig: TwinEventsRig;
    private eventPlayTimeSec = 0;
    private eventLastFrameNowMs = 0;
    private eventFinishedEmitted = false;
    private postRenderCaptureSink: ((canvas: HTMLCanvasElement) => void) | null = null;
    private baseRimIntensity = 0.45;
    private contextLost = false;
    private skyDriftTimer: number | null = null;
    private presenceRipples: Array<{
        ring: THREE.Mesh;
        mat: THREE.MeshBasicMaterial;
        phaseOffset: number;
    }> = [];
    private presenceGhostUniforms: Array<{ uTime: { value: number } }> = [];
    private presenceGhostAnimators: Array<{
        detId: string;
        update: (timeSec: number, ageSec: number) => void;
        spawnedAtMs: number;
    }> = [];
    private readonly presenceSpawnedAtMs = new Map<string, number>();
    private lastPresenceSignature = "";
    private xrayPulseRings: Array<{
        ring: THREE.Mesh;
        mat: THREE.MeshBasicMaterial;
        phaseOffset: number;
    }> = [];
    private windowGlassEntries: Array<{
        mat: THREE.MeshStandardMaterial;
        baseColor: THREE.Color;
        baseEmissive: THREE.Color;
        baseEmissiveIntensity: number;
        baseToneMapped: boolean;
        roomId: string;
        worldCenter: THREE.Vector3;
        floorId: string;
    }> = [];
    private xrayShellBackup: Array<{
        mat: THREE.Material;
        opacity: number;
        transparent: boolean;
        depthWrite: boolean;
    }> = [];
    private readonly cutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 100);
    private readonly labelsContainer: HTMLElement | null;
    private readonly labelEls = new Map<string, HTMLElement>();
    private readonly resizeObs: ResizeObserver;
    private readonly themeObserver: MutationObserver;
    private readonly raycaster = new THREE.Raycaster();
    private readonly projVec = new THREE.Vector3();
    private readonly orthoSpan = 16;

    private callbacks: TwinEngineCallbacks;
    private viewState: TwinEngineViewState;
    private flyAnim: {
        startPos: THREE.Vector3;
        endPos: THREE.Vector3;
        startTarget: THREE.Vector3;
        endTarget: THREE.Vector3;
        startedAt: number;
        durationMs: number;
    } | null = null;
    private highlightBackup: Array<{
        mat: THREE.MeshStandardMaterial;
        emissive: THREE.Color;
        intensity: number;
    }> = [];
    private lightTintBackup: Array<{
        mat: THREE.MeshStandardMaterial;
        color: THREE.Color;
        emissive: THREE.Color;
        intensity: number;
        toneMapped: boolean;
    }> = [];
    private readonly panBounds: {
        minX: number;
        maxX: number;
        minY: number;
        maxY: number;
        minZ: number;
        maxZ: number;
    };
    private readonly dioramaMinCamY: number;
    private readonly sceneData: TwinSceneResponse;
    private readonly floorLoadTasks = new Map<string, Array<() => Promise<void>>>();
    private readonly floorLoadState = new Map<string, "idle" | "loading" | "done">();
    private readonly groundYCache = new Map<string, number>();
    private readonly presenceAnchorPos = new Map<string, THREE.Vector3>();
    private readonly labelVisibleCache = new Map<string, boolean>();
    private readonly labelTransformCache = new Map<string, string>();
    private readonly labelScreenPosCache = new Map<string, { x: number; y: number }>();
    private presenceGlowTex: THREE.CanvasTexture | null = null;
    private lightHaloTex: THREE.CanvasTexture | null = null;
    private wiresBuilt = false;
    private idlePrewarmTimer: number | null = null;
    private visibleLoadTotal = 0;
    private visibleLoadDone = 0;
    private viewportWidth = 800;
    private viewportHeight = 600;
    private isInteracting = false;
    private pointerDown = { x: 0, y: 0, active: false };
    private readonly prevCamPos = new THREE.Vector3();
    private readonly prevTarget = new THREE.Vector3();
    private rafRunning = false;
    private needsRender = true;
    private shadowDirty = true;
    private meshesReady = false;
    private settleFrames = 0;
    private firstFrameEmitted = false;
    private viewTransitionPending = false;
    private disposed = false;
    private rafId = 0;
    private fpsSampleCount = 0;
    private fpsElapsedMs = 0;
    private fpsLastFrameMs = 0;

    constructor(
        container: HTMLElement,
        sceneData: TwinSceneResponse,
        roomFloorById: Map<string, string>,
        labelsContainer: HTMLElement | null,
        initialState: TwinEngineViewState,
        callbacks: TwinEngineCallbacks,
    ) {
        this.container = container;
        this.sceneData = sceneData;
        this.releaseId = sceneData.release_id ?? "active";
        this.labelsContainer = labelsContainer;
        this.viewState = initialState;
        this.callbacks = callbacks;
        this.viewportWidth = Math.max(1, container.clientWidth || 800);
        this.viewportHeight = Math.max(1, container.clientHeight || 600);
        this.refreshLabelElements();

        const renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: "high-performance",
            alpha: false,
        });
        this.renderer = renderer;

        const isMobile = window.innerWidth < 768;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 1.75));
        renderer.setSize(this.viewportWidth, this.viewportHeight);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.06;
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFShadowMap;
        // Cache shadow map across orbit/zoom frames; re-bake only when geometry or visibility changes
        renderer.shadowMap.autoUpdate = false;
        renderer.shadowMap.needsUpdate = true;
        renderer.localClippingEnabled = true;

        container.innerHTML = "";
        container.appendChild(renderer.domElement);
        renderer.domElement.style.display = "block";
        renderer.domElement.style.width = "100%";
        renderer.domElement.style.height = "100%";
        renderer.domElement.style.touchAction = "none";

        const scene = new THREE.Scene();
        this.scene = scene;
        const bgColor = readCanvasThemeColor();
        scene.background = bgColor;
        scene.fog = new THREE.FogExp2(bgColor.getHex(), 0.0045);

        // Soft studio IBL reflections for metals, glass, appliances, and wood
        const pmrem = new THREE.PMREMGenerator(renderer);
        this.envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
        scene.environment = this.envTarget.texture;
        scene.environmentIntensity = 0.55;
        pmrem.dispose();

        // Studio PBR Lighting Rig: warm sunlit key + cool sky hemisphere + subtle rim
        // Dynamically overridden by live time-of-day & weather atmosphere in All/Exterior/Site views
        const hemi = new THREE.HemisphereLight(0xe0ecff, 0x3b352e, 0.95);
        hemi.position.set(0, 40, 0);
        scene.add(hemi);
        this.hemiLight = hemi;

        const sun = new THREE.DirectionalLight(0xfff5e4, 1.7);
        sun.position.set(28, 36, 26);
        sun.target.position.set(13.1, 2.5, -4.5);
        sun.castShadow = true;
        const shadowSize = isMobile ? 1024 : 2048;
        sun.shadow.mapSize.set(shadowSize, shadowSize);
        sun.shadow.camera.near = 2;
        sun.shadow.camera.far = 140;
        sun.shadow.camera.left = -38;
        sun.shadow.camera.right = 46;
        sun.shadow.camera.top = 36;
        sun.shadow.camera.bottom = -36;
        sun.shadow.bias = -0.0004;
        sun.shadow.normalBias = 0.025;
        scene.add(sun);
        scene.add(sun.target);
        this.sunLight = sun;

        const rim = new THREE.DirectionalLight(0xcbd5ff, 0.45);
        rim.position.set(-24, 18, -28);
        scene.add(rim);
        this.rimLight = rim;

        const aspect = (container.clientWidth || 800) / Math.max(1, container.clientHeight || 600);
        const perspCam = new THREE.PerspectiveCamera(45, aspect, 0.1, 900);
        const restored =
            cachedFrameSnapshot && cachedFrameSnapshot.releaseId === this.releaseId
                ? cachedFrameSnapshot
                : null;
        if (restored) {
            perspCam.position.set(...restored.camPos);
        } else {
            perspCam.position.set(2.5, 12.1, 21.8);
        }
        this.perspCam = perspCam;

        const orthoCam = new THREE.OrthographicCamera(
            -this.orthoSpan * aspect,
            this.orthoSpan * aspect,
            this.orthoSpan,
            -this.orthoSpan,
            0.1,
            200,
        );
        orthoCam.up.set(0, 0, -1);
        orthoCam.position.set(13.1, 55, -4.5);
        orthoCam.lookAt(13.1, 0, -4.5);
        this.orthoCam = orthoCam;

        // Compute bounded panning box & ground-floor minimum camera height directly from the house diorama
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let minZ = Number.POSITIVE_INFINITY;
        let maxZ = Number.NEGATIVE_INFINITY;
        for (const r of sceneData.rooms) {
            const fl = r.parent_id ?? r.floor_id ?? "fl_main";
            if (fl === "fl_site") continue;
            if (
                typeof r.bbox_min_x === "number" &&
                typeof r.bbox_max_x === "number" &&
                typeof r.bbox_min_y === "number" &&
                typeof r.bbox_max_y === "number" &&
                typeof r.bbox_min_z === "number" &&
                typeof r.bbox_max_z === "number"
            ) {
                const [gx1, gy1, gz1] = buildingZUpToGltf(r.bbox_min_x, r.bbox_min_y, r.bbox_min_z);
                const [gx2, gy2, gz2] = buildingZUpToGltf(r.bbox_max_x, r.bbox_max_y, r.bbox_max_z);
                minX = Math.min(minX, gx1, gx2);
                maxX = Math.max(maxX, gx1, gx2);
                minY = Math.min(minY, gy1, gy2);
                maxY = Math.max(maxY, gy1, gy2);
                minZ = Math.min(minZ, gz1, gz2);
                maxZ = Math.max(maxZ, gz1, gz2);
            }
        }
        if (!Number.isFinite(minX)) {
            minX = -2;
            maxX = 28;
            minY = 0;
            maxY = 7.5;
            minZ = -14;
            maxZ = 4;
        }
        this.panBounds = {
            minX: minX - 10,
            maxX: maxX + 10,
            minY: Math.max(0.25, minY + 0.25),
            maxY: Math.max(6.5, maxY + 1.5),
            minZ: minZ - 10,
            maxZ: maxZ + 10,
        };
        this.dioramaMinCamY = Math.max(0.65, minY + 0.45);

        const controls = new OrbitControls(perspCam, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.rotateSpeed = isMobile ? 0.72 : 0.9;
        controls.zoomSpeed = isMobile ? 0.9 : 1.0;
        controls.enablePan = true;
        controls.panSpeed = isMobile ? 0.85 : 0.95;
        controls.screenSpacePanning = false;
        controls.minPolarAngle = 0.08;
        controls.maxPolarAngle = Math.PI * 0.57;
        controls.minDistance = 1.1;
        controls.maxDistance = 68;
        controls.minZoom = 0.55;
        controls.maxZoom = 6.0;
        controls.touches = {
            ONE: THREE.TOUCH.ROTATE,
            TWO: THREE.TOUCH.DOLLY_PAN,
        };
        if (!restored) {
            const cx = (minX + maxX) * 0.5;
            const cy = Math.max(2.6, (minY + maxY) * 0.44);
            const cz = (minZ + maxZ) * 0.5;
            const span = Math.max(16, Math.hypot(maxX - minX, maxZ - minZ));
            perspCam.position.set(cx - span * 0.42, cy + span * 0.38, cz + span * 0.88);
            orthoCam.position.set(cx, 55, cz);
            orthoCam.lookAt(cx, 0, cz);
        }
        if (restored) {
            controls.target.set(...restored.target);
        } else {
            const cx = (minX + maxX) * 0.5;
            const cy = Math.max(2.6, (minY + maxY) * 0.44);
            const cz = (minZ + maxZ) * 0.5;
            controls.target.set(cx, cy, cz);
        }
        this.controls = controls;
        controls.update();
        this.clampCameraBounds();
        controls.addEventListener("start", this.handleControlStart);
        controls.addEventListener("change", this.handleControlChange);
        controls.addEventListener("end", this.handleControlEnd);
        this.prevCamPos.copy(perspCam.position);
        this.prevTarget.copy(controls.target);

        for (const f of sceneData.floors) {
            this.ensureFloorBucket(f.id);
        }

        this.devicePinsGroup.name = "twin:device_pins";
        this.scene.add(this.devicePinsGroup);
        this.presenceGroup.name = "twin:camera_presence";
        this.scene.add(this.presenceGroup);
        this.windowSpillGroup.name = "twin:window_spill";
        this.scene.add(this.windowSpillGroup);
        this.xrayGroup.name = "twin:xray_overlay";
        this.scene.add(this.xrayGroup);
        this.wallGridGroup.name = "twin:wall_grid";
        this.scene.add(this.wallGridGroup);
        this.wallFixturesGroup.name = "twin:wall_fixtures";
        this.scene.add(this.wallFixturesGroup);
        this.customWiresGroup.name = "twin:custom_wires";
        this.scene.add(this.customWiresGroup);
        this.wifiHeatmapGroup.name = "twin:wifi_rf_heatmap";
        this.scene.add(this.wifiHeatmapGroup);
        this.placedLibraryGroup.name = "twin:placed_library";
        this.scene.add(this.placedLibraryGroup);
        this.swappedLibraryGroup.name = "twin:swapped_library";
        this.scene.add(this.swappedLibraryGroup);
        this.libraryLoader.setWithCredentials(true);

        const transformControls = new TransformControls(perspCam, renderer.domElement);
        transformControls.setSize(0.75);
        transformControls.setSpace("world");
        transformControls.addEventListener("dragging-changed", (ev) => {
            const dragging = Boolean((ev as { value?: unknown }).value);
            this.gizmoDragging = dragging;
            this.controls.enabled = !dragging;
            if (!dragging) {
                this.gizmoJustReleasedAt = performance.now();
                this.commitTransformGizmo();
            }
            this.scheduleRender(true);
        });
        transformControls.addEventListener("change", () => {
            if (this.gizmoDragging) {
                this.scheduleRender(true);
            }
        });
        this.scene.add(transformControls.getHelper());
        this.transformControls = transformControls;
        this.skyRig = new TwinSkyRig();
        this.scene.add(this.skyRig.group);
        this.weatherRig = new TwinWeatherRig();
        this.scene.add(this.weatherRig.group);
        this.flightsRig = new TwinFlightsRig();
        this.scene.add(this.flightsRig.group);
        this.eventsRig = new TwinEventsRig(this.releaseId);
        this.scene.add(this.eventsRig.group);

        // Lazy wire groups: TubeGeometries are built only on first time Wires is enabled
        (["electrical", "plumbing", "networking", "environmental"] as TwinWireDomain[]).forEach((domain) => {
            const g = new THREE.Group();
            g.name = `wires:${domain}`;
            g.visible = false;
            this.scene.add(g);
            this.wireGroups.set(domain, g);
        });
        this.prepareFloorLoadTasks(sceneData, roomFloorById);
        this.ensureFloorsLoadedForView();
        this.applyAtmosphere();
        this.syncPlacedAndSwappedAssets();
        this.rebuildDevicePins();
        this.syncFlights();
        this.applyVisibility();

        this.themeObserver = new MutationObserver(() => {
            this.applyAtmosphere();
            this.scheduleRender();
        });
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme", "class", "style"],
        });

        renderer.domElement.addEventListener("pointerdown", this.handlePointerDown);
        renderer.domElement.addEventListener("pointermove", this.handlePointerMove);
        renderer.domElement.addEventListener("pointerup", this.handlePointerUp);
        renderer.domElement.addEventListener("wheel", this.handleWakeInteraction, { passive: true });
        renderer.domElement.addEventListener("touchstart", this.handleWakeInteraction, { passive: true });
        renderer.domElement.addEventListener("webglcontextlost", this.handleContextLost, false);
        renderer.domElement.addEventListener("webglcontextrestored", this.handleContextRestored, false);

        this.resizeObs = new ResizeObserver(this.handleResize);
        this.resizeObs.observe(container);

        this.scheduleRender(true);
    }

    public setCallbacks(callbacks: TwinEngineCallbacks): void {
        this.callbacks = callbacks;
    }

    public syncState(next: TwinEngineViewState): void {
        const modeChanged = next.viewMode !== this.viewState.viewMode;
        const selChanged =
            next.selectedAssetId !== this.viewState.selectedAssetId ||
            next.selectedPlacedAssetId !== this.viewState.selectedPlacedAssetId;
        const libraryChanged =
            next.placedLibraryAssets !== this.viewState.placedLibraryAssets ||
            next.assetSwaps !== this.viewState.assetSwaps ||
            next.libraryCatalogById !== this.viewState.libraryCatalogById;
        const atmosphereChanged =
            next.liveSkyEnabled !== this.viewState.liveSkyEnabled ||
            next.atmosphere !== this.viewState.atmosphere ||
            next.activeFloor !== this.viewState.activeFloor ||
            modeChanged;
        const lightingModeFlipped =
            next.liveSkyEnabled !== this.viewState.liveSkyEnabled ||
            Boolean(next.atmosphere?.isNight) !== Boolean(this.viewState.atmosphere?.isNight);
        const geometryVisibilityChanged =
            next.activeFloor !== this.viewState.activeFloor ||
            next.wallsCutaway !== this.viewState.wallsCutaway ||
            next.hiddenAssetIds !== this.viewState.hiddenAssetIds ||
            libraryChanged;
        const shadowVisibilityChanged = geometryVisibilityChanged || atmosphereChanged;
        const pinsChanged =
            next.devicePins !== this.viewState.devicePins ||
            next.ambientLights !== this.viewState.ambientLights ||
            next.selectedPinResourceId !== this.viewState.selectedPinResourceId ||
            next.showCameraFovs !== this.viewState.showCameraFovs ||
            next.showWifiCoverage !== this.viewState.showWifiCoverage ||
            next.stwinMaterials !== this.viewState.stwinMaterials ||
            lightingModeFlipped ||
            geometryVisibilityChanged;
        const nextPresenceSig = this.computePresenceSignature(
            next.liveDetections ?? [],
            next.motionTrails ?? [],
            next.motionRenderTier ?? "wireframe_ghost",
        );
        const presenceChanged = nextPresenceSig !== this.lastPresenceSignature || geometryVisibilityChanged;
        const floorsChanged =
            next.activeFloor !== this.viewState.activeFloor ||
            next.wallsCutaway !== this.viewState.wallsCutaway ||
            next.selectedAssetId !== this.viewState.selectedAssetId ||
            next.xrayMode !== this.viewState.xrayMode;
        const flightsChanged =
            next.liveFlights !== this.viewState.liveFlights ||
            next.flightsFetchedAtMs !== this.viewState.flightsFetchedAtMs ||
            next.selectedFlightHex !== this.viewState.selectedFlightHex ||
            next.showFlights !== this.viewState.showFlights ||
            lightingModeFlipped ||
            geometryVisibilityChanged;
        const climateChanged =
            next.showClimate !== this.viewState.showClimate ||
            next.climateRoomTints !== this.viewState.climateRoomTints ||
            next.xrayMode !== this.viewState.xrayMode ||
            next.xrayOverlay !== this.viewState.xrayOverlay;
        const windowGlowChanged =
            next.roomLightGlows !== this.viewState.roomLightGlows ||
            next.stwinMaterials !== this.viewState.stwinMaterials ||
            lightingModeFlipped ||
            geometryVisibilityChanged;
        const wifiHeatmapChanged =
            next.showWifiCoverage !== this.viewState.showWifiCoverage ||
            next.stwinMaterials !== this.viewState.stwinMaterials ||
            next.stwinWalls !== this.viewState.stwinWalls ||
            next.activeFloor !== this.viewState.activeFloor ||
            next.wallsCutaway !== this.viewState.wallsCutaway;
        const seasonChanged = next.activeSeason !== this.viewState.activeSeason;
        const seasonalEventChanged =
            next.activeSeasonalEvent?.event_id !== this.viewState.activeSeasonalEvent?.event_id;
        const seasonalEventPlayChanged =
            next.seasonalEventPlaying !== this.viewState.seasonalEventPlaying ||
            next.seasonalEventLoop !== this.viewState.seasonalEventLoop;
        const labelsChanged = next.labelMeta !== this.viewState.labelMeta;
        const visibilityInputsChanged =
            geometryVisibilityChanged ||
            modeChanged ||
            next.wiresEnabled !== this.viewState.wiresEnabled ||
            next.visibleWireDomains !== this.viewState.visibleWireDomains ||
            next.selectedAssetId !== this.viewState.selectedAssetId ||
            next.xrayMode !== this.viewState.xrayMode;
        const gizmoChanged =
            selChanged || libraryChanged || modeChanged || next.gizmoMode !== this.viewState.gizmoMode;
        const xrayChanged =
            next.xrayMode !== this.viewState.xrayMode ||
            next.xrayOverlay !== this.viewState.xrayOverlay ||
            geometryVisibilityChanged;
        const wallWiringChanged =
            next.wallWiringMode !== this.viewState.wallWiringMode ||
            next.selectedWall !== this.viewState.selectedWall ||
            next.wallGridMode !== this.viewState.wallGridMode ||
            next.wallFixtures !== this.viewState.wallFixtures ||
            next.customWireRuns !== this.viewState.customWireRuns ||
            next.selectedWallFixtureId !== this.viewState.selectedWallFixtureId ||
            next.allInteriorWalls !== this.viewState.allInteriorWalls ||
            next.catalogPrefabs !== this.viewState.catalogPrefabs ||
            next.stwinWires !== this.viewState.stwinWires ||
            next.wiresEnabled !== this.viewState.wiresEnabled ||
            geometryVisibilityChanged;
        this.viewState = next;
        this.renderer.domElement.style.cursor =
            next.placementMode || next.calibrationPickMode || next.wallWiringMode ? "crosshair" : "grab";
        if (labelsChanged) {
            this.refreshLabelElements();
        }
        if (next.wiresEnabled && !this.wiresBuilt) {
            this.buildWires(this.sceneData);
        }
        if (floorsChanged) {
            this.ensureFloorsLoadedForView();
        }
        if (libraryChanged) {
            this.syncPlacedAndSwappedAssets();
        }
        if (visibilityInputsChanged) {
            this.applyVisibility();
        }
        if (atmosphereChanged) {
            this.applyAtmosphere();
        }
        if (pinsChanged) {
            this.rebuildDevicePins();
        }
        if (windowGlowChanged) {
            this.syncInteriorWindowGlow();
        }
        if (presenceChanged) {
            this.rebuildPresenceMarkers();
        }
        if (flightsChanged) {
            this.syncFlights();
        }
        if (xrayChanged) {
            this.syncXrayOverlay();
        }
        if (wallWiringChanged) {
            this.syncWallWiring();
        }
        if (wifiHeatmapChanged) {
            this.syncWifiRfHeatmap();
        }
        if (seasonChanged) {
            this.syncSeasonalFoliage();
        }
        if (seasonalEventChanged) {
            this.eventsRig.setEvent(next.activeSeasonalEvent ?? null);
            this.eventPlayTimeSec = 0;
            this.eventLastFrameNowMs = 0;
            this.eventFinishedEmitted = false;
            if (next.activeSeasonalEvent) {
                this.eventsRig.updateAtTime(0, performance.now() * 0.001);
            }
        } else if (seasonalEventPlayChanged && next.activeSeasonalEvent) {
            this.eventLastFrameNowMs = 0;
            if (next.seasonalEventPlaying) {
                const dur = Math.max(1, next.activeSeasonalEvent.duration_s);
                if (this.eventPlayTimeSec >= dur - 0.05) {
                    this.eventPlayTimeSec = 0;
                }
                this.eventFinishedEmitted = false;
            }
        }
        if (climateChanged) {
            this.applyClimateRoomTints();
        }
        if (modeChanged) {
            this.applyViewMode(next.viewMode);
        }
        if (selChanged || libraryChanged) {
            this.applySelectionHighlight(next.selectedAssetId, next.selectedPlacedAssetId ?? null);
        }
        if (gizmoChanged) {
            this.syncTransformGizmo();
        }
        if (shadowVisibilityChanged || modeChanged) {
            this.viewTransitionPending = true;
        }
        this.scheduleRender(shadowVisibilityChanged);
    }

    private isLiveAtmosphereActive(): boolean {
        const { liveSkyEnabled, atmosphere, activeFloor, viewMode } = this.viewState;
        if (!liveSkyEnabled || !atmosphere || viewMode !== "3d") return false;
        return (
            activeFloor === "all" ||
            activeFloor === "fl_exterior" ||
            activeFloor === "fl_framing" ||
            activeFloor === "fl_site"
        );
    }

    private setSkyDriftActive(active: boolean): void {
        if (!active) {
            if (this.skyDriftTimer !== null) {
                window.clearInterval(this.skyDriftTimer);
                this.skyDriftTimer = null;
            }
            return;
        }
        if (this.skyDriftTimer !== null) return;
        // Gentle low-frequency ambient drift (~6fps when visible) for clouds & star twinkle without spinning idle GPU
        this.skyDriftTimer = window.setInterval(() => {
            if (this.disposed || document.visibilityState !== "visible") return;
            if (!this.rafRunning) {
                this.scheduleRender(false);
            }
        }, 160);
    }

    private applyAtmosphere(): void {
        if (this.isLiveAtmosphereActive() && this.viewState.atmosphere) {
            const atm = this.viewState.atmosphere;
            const skyColor = new THREE.Color(atm.skyHex);
            this.scene.background = skyColor;
            this.scene.fog = new THREE.FogExp2(skyColor.getHex(), atm.fogDensity);
            this.scene.environmentIntensity = atm.envIntensity;
            this.renderer.toneMappingExposure = atm.exposure;

            this.sunLight.color.set(atm.sunHex);
            this.sunLight.intensity = atm.sunIntensity;
            this.sunLight.position.set(...atm.sunPosition);
            this.sunLight.updateMatrixWorld();

            this.hemiLight.color.set(atm.hemiSkyHex);
            this.hemiLight.groundColor.set(atm.hemiGroundHex);
            this.hemiLight.intensity = atm.hemiIntensity;

            this.rimLight.color.set(atm.rimHex);
            this.rimLight.intensity = atm.rimIntensity;
            this.baseRimIntensity = atm.rimIntensity;

            this.skyRig.setVisible(true);
            this.skyRig.applyAtmosphere(atm);
            this.weatherRig.applyAtmosphere(atm, true);
            this.setSkyDriftActive(true);
            return;
        }

        this.skyRig.setVisible(false);
        this.weatherRig.applyAtmosphere(null, false);
        this.setSkyDriftActive(false);

        // Neutral Studio Lighting for interior floor inspection & 2D Plan
        const bgColor = readCanvasThemeColor();
        this.scene.background = bgColor;
        this.scene.fog = new THREE.FogExp2(bgColor.getHex(), 0.0045);
        this.scene.environmentIntensity = 0.55;
        this.renderer.toneMappingExposure = 1.06;

        this.sunLight.color.setHex(0xfff5e4);
        this.sunLight.intensity = 1.7;
        this.sunLight.position.set(28, 36, 26);
        this.sunLight.updateMatrixWorld();

        this.hemiLight.color.setHex(0xe0ecff);
        this.hemiLight.groundColor.setHex(0x3b352e);
        this.hemiLight.intensity = 0.95;

        this.rimLight.color.setHex(0xcbd5ff);
        this.rimLight.intensity = 0.45;
        this.baseRimIntensity = 0.45;
    }

    private syncFlights(): void {
        const visible =
            Boolean(this.viewState.showFlights) &&
            this.viewState.viewMode === "3d" &&
            (this.viewState.activeFloor === "all" ||
                this.viewState.activeFloor === "fl_exterior" ||
                this.viewState.activeFloor === "fl_site" ||
                this.viewState.activeFloor === "fl_framing");
        this.flightsRig.syncFlights(
            this.viewState.liveFlights ?? [],
            this.viewState.flightsFetchedAtMs ?? Date.now(),
            this.viewState.selectedFlightHex ?? null,
            visible,
        );
    }

    private applyClimateRoomTints(): void {
        const enabled = Boolean(this.viewState.showClimate);
        const tints = this.viewState.climateRoomTints;
        const xrayActive = this.viewState.xrayMode === "circuits";
        const xrayRooms =
            xrayActive && this.viewState.xrayOverlay
                ? new Set(this.viewState.xrayOverlay.highlightedRoomIds)
                : null;

        for (const entry of this.roomShellMaterials) {
            if (!(entry.mat instanceof THREE.MeshStandardMaterial)) continue;
            if (!entry.origEmissive) {
                entry.origEmissive = entry.mat.emissive.clone();
                entry.origEmissiveIntensity = entry.mat.emissiveIntensity;
            }
            if (xrayRooms && entry.roomId && xrayRooms.has(entry.roomId)) {
                entry.mat.emissive.set("#f59e0b");
                entry.mat.emissiveIntensity = 0.28;
            } else {
                const hex = enabled && entry.roomId ? tints?.get(entry.roomId) : undefined;
                if (hex) {
                    entry.mat.emissive.set(hex);
                    entry.mat.emissiveIntensity = 0.22;
                } else {
                    entry.mat.emissive.copy(entry.origEmissive);
                    entry.mat.emissiveIntensity = entry.origEmissiveIntensity ?? 0;
                }
            }
        }
    }

    private findNearestInteriorRoomId(worldPos: THREE.Vector3): string | null {
        const [bx, by, bz] = gltfToBuildingZUp(worldPos.x, worldPos.y, worldPos.z);
        let bestId: string | null = null;
        let bestDistSq = Number.POSITIVE_INFINITY;
        for (const r of this.sceneData.rooms) {
            const fl = r.parent_id ?? r.floor_id ?? "fl_main";
            if (
                fl === "fl_site" ||
                fl === "fl_exterior" ||
                fl === "fl_framing" ||
                r.id === "rm_exterior_shell" ||
                r.id === "rm_site_terrain" ||
                r.id === "rm_foundation"
            ) {
                continue;
            }
            const minX = r.bbox_min_x ?? r.bounds_min?.[0];
            const maxX = r.bbox_max_x ?? r.bounds_max?.[0];
            const minY = r.bbox_min_y ?? r.bounds_min?.[1];
            const maxY = r.bbox_max_y ?? r.bounds_max?.[1];
            const minZ = r.bbox_min_z ?? r.bounds_min?.[2];
            const maxZ = r.bbox_max_z ?? r.bounds_max?.[2];
            if (
                typeof minX !== "number" ||
                typeof maxX !== "number" ||
                typeof minY !== "number" ||
                typeof maxY !== "number" ||
                typeof minZ !== "number" ||
                typeof maxZ !== "number"
            ) {
                continue;
            }
            const cx = Math.max(minX, Math.min(maxX, bx));
            const cy = Math.max(minY, Math.min(maxY, by));
            const cz = Math.max(minZ, Math.min(maxZ, bz));
            const dx = bx - cx;
            const dy = by - cy;
            const dz = (bz - cz) * 2.2;
            const distSq = dx * dx + dy * dy + dz * dz;
            if (distSq < bestDistSq) {
                bestDistSq = distSq;
                bestId = r.id;
            }
        }
        return bestDistSq <= 16 ? bestId : null;
    }

    private syncInteriorWindowGlow(): void {
        while (this.windowSpillGroup.children.length > 0) {
            const child = this.windowSpillGroup.children[0];
            if (!child) break;
            this.windowSpillGroup.remove(child);
            disposeObject3D(child);
        }

        const glows = this.viewState.roomLightGlows ?? [];
        const glowByRoom = new Map<string, TwinRoomLightGlow>();
        for (const g of glows) {
            glowByRoom.set(g.roomId, g);
        }

        const atm = this.viewState.atmosphere;
        const liveAtm = this.isLiveAtmosphereActive();
        const isNight = liveAtm && Boolean(atm?.isNight);
        const isTwilight = liveAtm && (atm?.phase === "dawn" || atm?.phase === "dusk");

        const spillBuckets = new Map<
            string,
            { sum: THREE.Vector3; count: number; color: THREE.Color; bri: number; isColored: boolean }
        >();

        for (const entry of this.windowGlassEntries) {
            const glow = glowByRoom.get(entry.roomId);
            // Keep exterior window glass genuinely see-through so interior props (like a Christmas tree)
            // remain clearly visible from outside, while adding a subtle warm reflection glaze when lit!
            if (!glow) {
                entry.mat.color.copy(entry.baseColor);
                entry.mat.emissive.copy(entry.baseEmissive);
                entry.mat.emissiveIntensity = entry.baseEmissiveIntensity;
                entry.mat.toneMapped = entry.baseToneMapped;
                entry.mat.transparent = true;
                entry.mat.opacity = isNight ? 0.2 : 0.28;
                entry.mat.depthWrite = false;
                continue;
            }
            const bri = Math.max(8, Math.min(100, glow.brightnessPct)) / 100;
            const { color: tuned, isColoredLed } = tuneFixtureColor(new THREE.Color(glow.colorHex));
            const phaseMult = isNight ? 1.0 : isTwilight ? 0.55 : 0.14;
            entry.mat.color.copy(entry.baseColor).lerp(tuned, isNight ? 0.45 : 0.2);
            entry.mat.emissive.copy(tuned);
            entry.mat.emissiveIntensity = (0.18 + bri * 0.24) * phaseMult;
            entry.mat.toneMapped = !isColoredLed;
            entry.mat.transparent = true;
            entry.mat.opacity = isNight ? 0.28 : 0.24;
            entry.mat.depthWrite = false;

            if (isNight || isTwilight) {
                const bucket = spillBuckets.get(entry.roomId);
                if (bucket) {
                    bucket.sum.add(entry.worldCenter);
                    bucket.count += 1;
                } else {
                    spillBuckets.set(entry.roomId, {
                        sum: entry.worldCenter.clone(),
                        count: 1,
                        color: tuned,
                        bri,
                        isColored: isColoredLed,
                    });
                }
            }
        }

        if ((isNight || isTwilight) && spillBuckets.size > 0) {
            const roomById = new Map(this.sceneData.rooms.map((r) => [r.id, r]));
            const { roomLrvById } = indexMaterialsMetadata(this.viewState.stwinMaterials);
            let added = 0;
            for (const [roomId, bucket] of spillBuckets.entries()) {
                if (added >= 4) break;
                const room = roomById.get(roomId);
                const center = bucket.sum.divideScalar(bucket.count);
                const lrvMult = roomLrvBounceMultiplier(roomLrvById.get(roomId));
                // Real interior light inside the room so furniture, walls & seasonal props (like a Christmas tree)
                // glow authentically from within and shine right out through the clear glass windows!
                if (
                    room &&
                    typeof room.bbox_min_x === "number" &&
                    typeof room.bbox_max_x === "number" &&
                    typeof room.bbox_min_y === "number" &&
                    typeof room.bbox_max_y === "number" &&
                    typeof room.bbox_min_z === "number" &&
                    typeof room.bbox_max_z === "number"
                ) {
                    const [rx, ry, rz] = buildingZUpToGltf(
                        (room.bbox_min_x + room.bbox_max_x) * 0.5,
                        (room.bbox_min_y + room.bbox_max_y) * 0.5,
                        room.bbox_min_z + (room.bbox_max_z - room.bbox_min_z) * 0.72,
                    );
                    const interiorPower =
                        (isNight ? (bucket.isColored ? 5.2 : 4.6) : 1.8) *
                        (0.35 + 0.65 * bucket.bri) *
                        lrvMult;
                    const interiorLight = new THREE.PointLight(bucket.color, interiorPower, 7.5, 1.85);
                    interiorLight.position.set(rx, ry, rz);
                    this.windowSpillGroup.add(interiorLight);
                } else {
                    const spillPower = (bucket.isColored ? 3.0 : 2.4) * (0.35 + 0.65 * bucket.bri) * lrvMult;
                    const pt = new THREE.PointLight(bucket.color, spillPower, 4.4, 2.0);
                    pt.position.set(center.x, center.y, center.z);
                    this.windowSpillGroup.add(pt);
                }
                added += 1;
            }
        }
    }

    private syncTransformGizmo(): void {
        const { selectedPlacedAssetId, gizmoMode, viewMode } = this.viewState;
        if (!selectedPlacedAssetId || !gizmoMode || viewMode !== "3d") {
            if (this.transformControls.object) {
                this.transformControls.detach();
            }
            return;
        }
        const entry = this.placedLibraryRoots.get(selectedPlacedAssetId);
        if (!entry || !entry.group.visible) {
            if (this.transformControls.object) {
                this.transformControls.detach();
            }
            return;
        }
        this.transformControls.setMode(gizmoMode);
        if (gizmoMode === "rotate") {
            this.transformControls.showX = false;
            this.transformControls.showY = true;
            this.transformControls.showZ = false;
        } else {
            this.transformControls.showX = true;
            this.transformControls.showY = true;
            this.transformControls.showZ = true;
        }
        if (this.transformControls.object !== entry.group) {
            this.transformControls.attach(entry.group);
        }
    }

    private commitTransformGizmo(): void {
        const placedId = this.viewState.selectedPlacedAssetId;
        if (!placedId || !this.callbacks.onTransformPlacedAsset) return;
        const entry = this.placedLibraryRoots.get(placedId);
        const placed = this.viewState.placedLibraryAssets?.find((p) => p.id === placedId);
        if (!entry || !placed) return;
        const catalogItem = this.viewState.libraryCatalogById?.get(placed.libraryAssetId);
        const defaultScale = catalogItem?.defaultScale ?? 1.0;

        const [bx, by, bz] = gltfToBuildingZUp(
            entry.group.position.x,
            entry.group.position.y,
            entry.group.position.z,
        );
        const yawDeg = Math.round(((((-entry.group.rotation.y * 180) / Math.PI) % 360) + 360) % 360);
        const rawScale = (entry.group.scale.x + entry.group.scale.y + entry.group.scale.z) / 3;
        const nextScale = Math.max(
            0.2,
            Math.min(4.0, Math.round((rawScale / Math.max(0.05, defaultScale)) * 100) / 100),
        );

        this.callbacks.onTransformPlacedAsset(placedId, {
            positionZUp: [
                Math.round(bx * 100) / 100,
                Math.round(by * 100) / 100,
                Math.round((bz - placed.zOffsetM) * 100) / 100,
            ],
            yawDeg,
            scale: nextScale,
            zOffsetM: placed.zOffsetM,
        });
    }

    private syncXrayOverlay(): void {
        // 1. Restore any previous translucent X-Ray shell material overrides
        for (const prev of this.xrayShellBackup) {
            prev.mat.opacity = prev.opacity;
            prev.mat.transparent = prev.transparent;
            prev.mat.depthWrite = prev.depthWrite;
            prev.mat.needsUpdate = true;
        }
        this.xrayShellBackup = [];

        while (this.xrayGroup.children.length > 0) {
            const child = this.xrayGroup.children[0];
            if (!child) break;
            this.xrayGroup.remove(child);
            disposeObject3D(child);
        }
        this.xrayPulseRings = [];

        const mode = this.viewState.xrayMode ?? "off";
        const overlay = this.viewState.xrayOverlay;
        if (mode === "off" || !overlay) return;

        // 2. Apply translucent architectural X-Ray to exterior walls & roof so interior panels/shutoffs shine through
        const seenMats = new Set<THREE.Material>();
        for (const entry of this.roomShellMaterials) {
            if (entry.floorId !== "fl_exterior") continue;
            if (seenMats.has(entry.mat)) continue;
            seenMats.add(entry.mat);
            this.xrayShellBackup.push({
                mat: entry.mat,
                opacity: entry.mat.opacity,
                transparent: entry.mat.transparent,
                depthWrite: entry.mat.depthWrite,
            });
            entry.mat.transparent = true;
            entry.mat.opacity = 0.16;
            entry.mat.depthWrite = false;
            entry.mat.needsUpdate = true;
        }

        // 3. Render glowing 3D X-Ray power / plumbing conduit routes
        for (const route of overlay.routes) {
            if (route.pointsZUp.length < 2) continue;
            const pts: THREE.Vector3[] = [];
            for (const [x, y, z] of route.pointsZUp) {
                const [gx, gy, gz] = buildingZUpToGltf(x, y, z);
                const v = new THREE.Vector3(gx, gy, gz);
                const prev = pts[pts.length - 1];
                if (!prev || prev.distanceToSquared(v) > 1e-5) {
                    pts.push(v);
                }
            }
            if (pts.length < 2) continue;
            const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.08);
            const segs = Math.min(64, Math.max(12, pts.length * 10));
            const tubeGeom = new THREE.TubeGeometry(
                curve,
                segs,
                mode === "circuits" ? 0.042 : 0.028,
                8,
                false,
            );
            const tubeMat = new THREE.MeshBasicMaterial({
                color: route.colorHex,
                transparent: true,
                opacity: mode === "circuits" ? 0.92 : 0.62,
                depthTest: false,
                toneMapped: false,
            });
            const tube = new THREE.Mesh(tubeGeom, tubeMat);
            tube.renderOrder = 12;
            this.xrayGroup.add(tube);
        }

        // 4. Render high-visibility glowing X-Ray beacons & pulsing rings for shutoffs / circuit loads
        const haloTex = this.getLightHaloTexture();
        overlay.markers.forEach((marker, idx) => {
            const [gx, gy, gz] = buildingZUpToGltf(
                marker.positionZUp[0],
                marker.positionZUp[1],
                marker.positionZUp[2],
            );
            const holder = new THREE.Group();
            holder.position.set(gx, gy, gz);
            holder.userData.twinXrayMarkerId = marker.id;

            const orbGeom = new THREE.SphereGeometry(marker.kind === "circuit_panel" ? 0.18 : 0.14, 16, 12);
            const orbMat = new THREE.MeshBasicMaterial({
                color: marker.colorHex,
                depthTest: false,
                toneMapped: false,
            });
            const orb = new THREE.Mesh(orbGeom, orbMat);
            orb.renderOrder = 14;
            orb.userData.twinXrayMarkerId = marker.id;
            holder.add(orb);

            const halo = new THREE.Sprite(
                new THREE.SpriteMaterial({
                    map: haloTex,
                    color: marker.colorHex,
                    transparent: true,
                    opacity: 0.78,
                    blending: THREE.AdditiveBlending,
                    depthTest: false,
                    depthWrite: false,
                    toneMapped: false,
                }),
            );
            halo.scale.setScalar(marker.kind === "circuit_panel" ? 1.15 : 0.88);
            halo.renderOrder = 13;
            holder.add(halo);

            const ringGeom = new THREE.RingGeometry(0.24, 0.3, 28);
            ringGeom.rotateX(-Math.PI / 2);
            const ringMat = new THREE.MeshBasicMaterial({
                color: marker.colorHex,
                transparent: true,
                opacity: 0.85,
                side: THREE.DoubleSide,
                depthTest: false,
                depthWrite: false,
                toneMapped: false,
            });
            const ring = new THREE.Mesh(ringGeom, ringMat);
            ring.renderOrder = 13;
            holder.add(ring);
            this.xrayPulseRings.push({
                ring,
                mat: ringMat,
                phaseOffset: (idx * 0.27) % 1,
            });

            this.xrayGroup.add(holder);
        });
    }

    private resolveCatalogPrefabForFixture(fx: TwinWallFixture): { key: string; url: string } | null {
        const prefabs = this.viewState.catalogPrefabs;
        if (!prefabs || prefabs.length === 0) return null;
        const match =
            (fx.catalogId ? prefabs.find((p) => p.catalog_id === fx.catalogId) : undefined) ??
            prefabs.find(
                (p) => p.kind === fx.kind || p.catalog_id === fx.kind || p.catalog_id === `cat_${fx.kind}`,
            );
        if (!match) return null;
        const rawUrl = match.glb_url ?? match.glb_relative_path;
        if (!rawUrl) return null;
        return {
            key: match.catalog_id,
            url: resolveTwinAssetUrl(rawUrl, this.releaseId),
        };
    }

    private ensureCatalogPrefabLoaded(key: string, url: string): THREE.Object3D | null {
        const cached = this.catalogPrefabCache.get(key);
        if (cached && cached !== "loading" && cached !== "error") return cached;
        if (cached === "loading" || cached === "error") return null;

        this.catalogPrefabCache.set(key, "loading");
        fetchGlbArrayBuffer(url, this.releaseId)
            .then(
                (buf) =>
                    new Promise<THREE.Object3D>((resolve, reject) => {
                        this.libraryLoader.parse(
                            buf.slice(0),
                            "",
                            (gltf) => resolve(gltf.scene),
                            (err) => reject(err instanceof Error ? err : new Error(String(err))),
                        );
                    }),
            )
            .then((sceneObj) => {
                if (this.disposed) {
                    disposeObject3D(sceneObj);
                    return;
                }
                this.catalogPrefabCache.set(key, sceneObj);
                this.syncWallWiring();
                this.needsRender = true;
            })
            .catch(() => {
                this.catalogPrefabCache.set(key, "error");
            });
        return null;
    }

    private registerSeasonalFoliageRig(
        rigKey: string,
        root: THREE.Object3D,
        spec: {
            trunkMesh: string;
            foliageMeshPrefix: string;
            states: Partial<Record<TwinSeason, SeasonalFoliageStateSpec>>;
        },
        isExterior: boolean,
    ): void {
        const foliageMeshes: SeasonalFoliageRig["foliageMeshes"] = [];
        root.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh)) return;
            if (obj.name === spec.trunkMesh || !obj.name.startsWith(spec.foliageMeshPrefix)) return;
            const rawMats = Array.isArray(obj.material) ? obj.material : [obj.material];
            const clonedMats: THREE.MeshStandardMaterial[] = [];
            const nextMats = rawMats.map((m) => {
                if (m instanceof THREE.MeshStandardMaterial) {
                    const c = m.clone();
                    if (isExterior) {
                        attachExteriorWeatherShader(c, this.weatherRig.surfaceUniforms);
                    }
                    clonedMats.push(c);
                    return c;
                }
                return m;
            });
            obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0]!;
            const lower = obj.name.toLowerCase();
            const variant: "outer" | "inner" | "accent" | "default" = lower.includes("inner")
                ? "inner"
                : lower.includes("accent")
                  ? "accent"
                  : lower.includes("outer")
                    ? "outer"
                    : "default";
            foliageMeshes.push({
                mesh: obj,
                baseScale: obj.scale.clone(),
                variant,
                mats: clonedMats,
            });
        });
        if (foliageMeshes.length > 0) {
            const rig: SeasonalFoliageRig = {
                states: spec.states,
                foliageMeshes,
            };
            this.seasonalFoliageRigs.set(rigKey, rig);
            this.applySeasonalFoliageToRig(rig, this.viewState.activeSeason ?? "summer");
        }
    }

    private applySeasonalFoliageToRig(rig: SeasonalFoliageRig, season: TwinSeason): void {
        const st = rig.states[season] ?? rig.states.summer;
        if (!st) return;
        const opacity = typeof st.opacity === "number" ? Math.max(0, Math.min(1, st.opacity)) : 1;
        const scale = typeof st.scale === "number" ? Math.max(0, st.scale) : 1;
        const isVisible = st.visible !== false && opacity > 0.01 && scale > 0.01;
        const baseColor =
            typeof st.color_hex === "string" && /^#[0-9a-f]{6}$/i.test(st.color_hex)
                ? new THREE.Color(st.color_hex)
                : null;

        for (const entry of rig.foliageMeshes) {
            entry.mesh.visible = isVisible;
            if (!isVisible) continue;

            entry.mesh.scale.copy(entry.baseScale).multiplyScalar(scale);
            entry.mesh.updateMatrix();

            for (const mat of entry.mats) {
                if (baseColor) {
                    const tinted = baseColor.clone();
                    if (entry.variant === "inner") {
                        tinted.multiplyScalar(0.78);
                    } else if (entry.variant === "accent") {
                        tinted.offsetHSL(0.012, 0.04, 0.045);
                    }
                    mat.color.copy(tinted);
                }
                const wantTransparent = opacity < 0.99;
                if (mat.transparent !== wantTransparent || Math.abs(mat.opacity - opacity) > 0.005) {
                    mat.transparent = wantTransparent;
                    mat.opacity = opacity;
                    mat.depthWrite = !wantTransparent;
                    mat.needsUpdate = true;
                }
            }
        }
    }

    private syncSeasonalFoliage(): void {
        const season = this.viewState.activeSeason ?? "summer";
        for (const rig of this.seasonalFoliageRigs.values()) {
            this.applySeasonalFoliageToRig(rig, season);
        }
    }

    private syncWifiRfHeatmap(): void {
        while (this.wifiHeatmapGroup.children.length > 0) {
            const c = this.wifiHeatmapGroup.children[0];
            if (!c) break;
            this.wifiHeatmapGroup.remove(c);
            disposeObject3D(c);
        }

        const st = this.viewState;
        if (!st.showWifiCoverage) return;

        const materials = st.stwinMaterials;
        const walls = st.stwinWalls ?? [];
        const emitters = materials?.rf_emitters ?? [];
        if (emitters.length === 0 || walls.length === 0) return;

        const barriers = materials?.horizontal_barriers ?? [];
        const interiorFloorIds = this.sceneData.floors.map((f) => f.id).filter((id) => isInteriorFloorId(id));
        const targetFloors: string[] = isInteriorFloorId(st.activeFloor)
            ? [st.activeFloor]
            : interiorFloorIds.length > 0
              ? [interiorFloorIds[0]!]
              : ["fl_main"];

        for (const fl of targetFloors) {
            const floorWalls = walls.filter((w) => w.floor_id === fl);
            if (floorWalls.length === 0) continue;

            let minX = Number.POSITIVE_INFINITY;
            let maxX = Number.NEGATIVE_INFINITY;
            let minY = Number.POSITIVE_INFINITY;
            let maxY = Number.NEGATIVE_INFINITY;
            let zFloor = Number.POSITIVE_INFINITY;
            for (const w of floorWalls) {
                minX = Math.min(minX, w.p0[0], w.p1[0]);
                maxX = Math.max(maxX, w.p0[0], w.p1[0]);
                minY = Math.min(minY, w.p0[1], w.p1[1]);
                maxY = Math.max(maxY, w.p0[1], w.p1[1]);
                zFloor = Math.min(zFloor, w.z_bottom);
            }
            if (!Number.isFinite(minX) || !Number.isFinite(zFloor)) continue;

            const pad = 0.8;
            const res = computeFloorRfHeatmap({
                minX: minX - pad,
                maxX: maxX + pad,
                minY: minY - pad,
                maxY: maxY + pad,
                zFloor,
                emitters,
                walls,
                barriers,
                band: "5ghz",
            });
            if (!res) continue;

            const canvas = document.createElement("canvas");
            canvas.width = res.width;
            canvas.height = res.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) continue;
            const imgData = new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height);
            ctx.putImageData(imgData, 0, 0);

            const tex = new THREE.CanvasTexture(canvas);
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.needsUpdate = true;

            const spanX = res.maxX - res.minX;
            const spanY = res.maxY - res.minY;
            const centerX = (res.minX + res.maxX) * 0.5;
            const centerY = (res.minY + res.maxY) * 0.5;
            const [gx, gy, gz] = buildingZUpToGltf(centerX, centerY, res.zFloor + 0.045);

            const geom = new THREE.PlaneGeometry(spanX, spanY);
            const mat = new THREE.MeshBasicMaterial({
                map: tex,
                transparent: true,
                opacity: 0.78,
                side: THREE.DoubleSide,
                depthWrite: false,
            });
            const plane = new THREE.Mesh(geom, mat);
            plane.rotation.x = -Math.PI / 2;
            plane.position.set(gx, gy, gz);
            plane.renderOrder = 4;
            this.wifiHeatmapGroup.add(plane);
        }
    }

    private syncWallWiring(): void {
        const clearGroup = (g: THREE.Group) => {
            while (g.children.length > 0) {
                const c = g.children[0];
                if (!c) break;
                g.remove(c);
                disposeObject3D(c);
            }
        };
        clearGroup(this.wallGridGroup);
        clearGroup(this.wallFixturesGroup);
        clearGroup(this.customWiresGroup);

        const st = this.viewState;
        const wallsById = new Map<string, WallPlaneSpec>();
        for (const w of st.allInteriorWalls ?? []) {
            wallsById.set(w.id, w);
        }
        if (st.selectedWall) {
            wallsById.set(st.selectedWall.id, st.selectedWall);
        }

        // 1. Render crisp architectural 16" stud + 4" uniform grid & NEC height guide lines on selected wall
        if (st.wallWiringMode && st.selectedWall) {
            const wall = st.selectedWall;
            const gridMode = st.wallGridMode ?? "stud_16in";

            // Subtle blueprint tint plane on the wall face
            const cPos = wallUvToWorldZUp(wall, wall.widthM * 0.5, wall.heightM * 0.5, 0.012);
            const [cx, cy, cz] = buildingZUpToGltf(cPos[0], cPos[1], cPos[2]);
            const [nx, , nz] = buildingZUpToGltf(wall.normalZUp[0], wall.normalZUp[1], wall.normalZUp[2]);
            const wallYaw = Math.atan2(nx, nz);

            const bgGeom = new THREE.PlaneGeometry(wall.widthM, wall.heightM);
            const bgMat = new THREE.MeshBasicMaterial({
                color: 0x0ea5e9,
                transparent: true,
                opacity: 0.08,
                side: THREE.DoubleSide,
                depthWrite: false,
            });
            const bgMesh = new THREE.Mesh(bgGeom, bgMat);
            bgMesh.position.set(cx, cy, cz);
            bgMesh.rotation.y = wallYaw;
            bgMesh.renderOrder = 6;
            this.wallGridGroup.add(bgMesh);

            const addLine = (
                u1: number,
                v1: number,
                u2: number,
                v2: number,
                colorHex: string,
                opacity: number,
            ) => {
                const p1 = wallUvToWorldZUp(wall, u1, v1, 0.018);
                const p2 = wallUvToWorldZUp(wall, u2, v2, 0.018);
                const g1 = buildingZUpToGltf(p1[0], p1[1], p1[2]);
                const g2 = buildingZUpToGltf(p2[0], p2[1], p2[2]);
                const geom = new THREE.BufferGeometry().setFromPoints([
                    new THREE.Vector3(...g1),
                    new THREE.Vector3(...g2),
                ]);
                const mat = new THREE.LineBasicMaterial({
                    color: colorHex,
                    transparent: true,
                    opacity,
                    depthWrite: false,
                });
                const line = new THREE.Line(geom, mat);
                line.renderOrder = 7;
                this.wallGridGroup.add(line);
            };

            // Outer frame border
            addLine(0, 0, wall.widthM, 0, "#38bdf8", 0.72);
            addLine(0, wall.heightM, wall.widthM, wall.heightM, "#38bdf8", 0.72);
            addLine(0, 0, 0, wall.heightM, "#38bdf8", 0.72);
            addLine(wall.widthM, 0, wall.widthM, wall.heightM, "#38bdf8", 0.72);

            // Vertical 16" stud lines (using exact `studOffsetsM` from `.stwin` `graph/walls.json` when present)
            const studStep = wall.studSpacingM > 0.05 ? wall.studSpacingM : STUD_SPACING_M;
            if (wall.studOffsetsM && wall.studOffsetsM.length > 0) {
                for (const s of wall.studOffsetsM) {
                    if (s > 0.01 && s < wall.widthM - 0.01) {
                        addLine(s, 0, s, wall.heightM, "#f59e0b", 0.62);
                    }
                }
                if (gridMode === "fine_4in") {
                    for (let u = FINE_GRID_M; u < wall.widthM - 0.02; u += FINE_GRID_M) {
                        addLine(u, 0, u, wall.heightM, "#38bdf8", 0.2);
                    }
                }
            } else {
                const vStep = gridMode === "fine_4in" ? FINE_GRID_M : studStep;
                for (let u = vStep; u < wall.widthM - 0.02; u += vStep) {
                    const isStud = Math.abs(u / studStep - Math.round(u / studStep)) < 0.06;
                    addLine(u, 0, u, wall.heightM, isStud ? "#f59e0b" : "#38bdf8", isStud ? 0.55 : 0.22);
                }
            }

            // Horizontal 4" fine lines (only in fine mode)
            if (gridMode === "fine_4in") {
                for (let v = FINE_GRID_M; v < wall.heightM - 0.02; v += FINE_GRID_M) {
                    addLine(0, v, wall.widthM, v, "#38bdf8", 0.16);
                }
            }

            // Door & Window Opening Cutout Guides from `graph/walls.json`
            if (wall.openings && wall.openings.length > 0) {
                for (const op of wall.openings) {
                    const s0 = Math.max(0, Math.min(op.s0_m, op.s1_m));
                    const s1 = Math.min(wall.widthM, Math.max(op.s0_m, op.s1_m));
                    const isAbsZ = op.sill_z >= wall.originZUp[2] - 0.05 && op.head_z > wall.heightM + 0.1;
                    const z0 = Math.max(0, isAbsZ ? op.sill_z - wall.originZUp[2] : op.sill_z);
                    const z1 = Math.min(wall.heightM, isAbsZ ? op.head_z - wall.originZUp[2] : op.head_z);
                    if (s1 - s0 < 0.1 || z1 - z0 < 0.1) continue;
                    const opColor = op.kind === "window" ? "#38bdf8" : "#f97316";
                    addLine(s0, z0, s1, z0, opColor, 0.85);
                    addLine(s0, z1, s1, z1, opColor, 0.85);
                    addLine(s0, z0, s0, z1, opColor, 0.85);
                    addLine(s1, z0, s1, z1, opColor, 0.85);
                    addLine(s0, z0, s1, z1, opColor, 0.35);
                    addLine(s1, z0, s0, z1, opColor, 0.35);
                }
            }

            // NEC Standard Height Reference Guides (15" Outlet, 44" Counter, 48" Switch, 60" TV)
            for (const preset of NEC_HEIGHT_PRESETS) {
                if (preset.heightM >= wall.heightM - 0.1) continue;
                const guideColor =
                    preset.id === "std_outlet"
                        ? "#34d399"
                        : preset.id === "counter"
                          ? "#38bdf8"
                          : preset.id === "switch"
                            ? "#fbbf24"
                            : "#a78bfa";
                addLine(0, preset.heightM, wall.widthM, preset.heightM, guideColor, 0.75);
            }
        }

        // 2. Render 3D Outlets & Switches flush on their walls (reusable `.stwin` catalog GLB if present, else procedural Decora fallback)
        for (const fx of st.wallFixtures ?? []) {
            const wall = findWallPlaneForOverlay(fx.wallId, fx.wallSide, wallsById);
            if (!wall) continue;
            const visible = st.wallWiringMode || isFloorVisible(fx.floorId, st.activeFloor, st.wallsCutaway);
            if (!visible) continue;

            const meta = WALL_FIXTURE_META[fx.kind];
            const isSelected = st.selectedWallFixtureId === fx.id;
            const posZUp = wallUvToWorldZUp(wall, fx.uM, fx.vM, 0.02);
            const [gx, gy, gz] = buildingZUpToGltf(posZUp[0], posZUp[1], posZUp[2]);
            const [nx, , nz] = buildingZUpToGltf(wall.normalZUp[0], wall.normalZUp[1], wall.normalZUp[2]);
            const yaw = Math.atan2(nx, nz);

            const holder = new THREE.Group();
            holder.position.set(gx, gy, gz);
            holder.rotation.y = yaw;
            holder.userData.twinWallFixtureId = fx.id;
            holder.userData.twinWallId = wall.id;

            const catalogRef = this.resolveCatalogPrefabForFixture(fx);
            const catalogProto = catalogRef
                ? this.ensureCatalogPrefabLoaded(catalogRef.key, catalogRef.url)
                : null;

            const isDouble = fx.kind === "switch_2g" || fx.kind === "switch_3g" || fx.kind === "outlet_240v";
            const plateW = fx.kind === "switch_3g" ? 0.168 : isDouble ? 0.125 : 0.082;
            const plateH = 0.124;

            if (catalogProto) {
                // `.stwin` catalog prefabs are `-Y`-forward in Building Z-up => `+Z`-forward in glTF Y-up,
                // which matches `holder.rotation.y = Math.atan2(nx, nz)` directly!
                const inst = catalogProto.clone(true);
                inst.traverse((obj) => {
                    obj.userData.twinWallFixtureId = fx.id;
                    obj.userData.twinWallId = wall.id;
                });
                holder.add(inst);
            } else {
                // Procedural Decora wallplate fallback when `models/catalog/*.glb` isn't bundled yet
                const plateMat = new THREE.MeshStandardMaterial({
                    color: isSelected ? "#fffbeb" : "#f4f4f5",
                    roughness: 0.35,
                    metalness: 0.08,
                    emissive: new THREE.Color(isSelected ? "#f59e0b" : meta.accentHex),
                    emissiveIntensity: isSelected ? 0.45 : st.wallWiringMode ? 0.14 : 0.04,
                });
                const plate = new THREE.Mesh(new THREE.BoxGeometry(plateW, plateH, 0.012), plateMat);
                plate.userData.twinWallFixtureId = fx.id;
                holder.add(plate);

                // Recessed face detail (receptacle sockets vs rocker switch)
                const faceMat = new THREE.MeshStandardMaterial({
                    color: meta.isSwitch ? "#e4e4e7" : fx.kind === "cat6a_jack" ? "#0284c7" : "#27272a",
                    roughness: 0.45,
                    metalness: 0.12,
                });
                if (meta.isSwitch) {
                    const rocker = new THREE.Mesh(
                        new THREE.BoxGeometry(
                            fx.kind === "switch_3g" ? 0.118 : isDouble ? 0.078 : 0.036,
                            0.068,
                            0.016,
                        ),
                        faceMat,
                    );
                    rocker.position.z = 0.005;
                    rocker.userData.twinWallFixtureId = fx.id;
                    holder.add(rocker);
                } else {
                    const topSlot = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.024, 0.008), faceMat);
                    topSlot.position.set(0, 0.022, 0.005);
                    topSlot.userData.twinWallFixtureId = fx.id;
                    holder.add(topSlot);
                    const botSlot = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.024, 0.008), faceMat);
                    botSlot.position.set(0, -0.022, 0.005);
                    botSlot.userData.twinWallFixtureId = fx.id;
                    holder.add(botSlot);
                }
            }

            // Tiny NEC amperage / kind LED indicator dot at bottom of wallplate
            const dotMat = new THREE.MeshBasicMaterial({
                color: necRomexColorForAmps(fx.amperes ?? meta.defaultAmps),
                toneMapped: false,
            });
            const dot = new THREE.Mesh(new THREE.CircleGeometry(0.01, 12), dotMat);
            dot.position.set(0, -plateH * 0.4, 0.014);
            dot.userData.twinWallFixtureId = fx.id;
            holder.add(dot);

            // Selection ring when selected in Wall Wiring Studio
            if (isSelected) {
                const ring = new THREE.Mesh(
                    new THREE.RingGeometry(0.085, 0.1, 24),
                    new THREE.MeshBasicMaterial({
                        color: "#f59e0b",
                        side: THREE.DoubleSide,
                        depthTest: false,
                        toneMapped: false,
                    }),
                );
                ring.position.z = 0.018;
                ring.renderOrder = 14;
                holder.add(ring);
            }

            this.wallFixturesGroup.add(holder);
        }

        // 3. Render custom wall wire runs + draggable waypoint handles when in Wall Wiring mode
        const showWires =
            Boolean(st.wallWiringMode) || Boolean(st.wiresEnabled) || st.xrayMode === "circuits";
        if (showWires) {
            for (const run of st.customWireRuns ?? []) {
                const wall = findWallPlaneForOverlay(run.wallId, run.wallSide, wallsById);
                if (!wall || run.waypointsUv.length < 2) continue;
                const isActiveWall = Boolean(st.wallWiringMode && st.selectedWall?.id === wall.id);
                const visible = isActiveWall || isFloorVisible(run.floorId, st.activeFloor, st.wallsCutaway);
                if (!visible) continue;

                const colorHex = necRomexColorForAmps(run.amperes);
                const pts: THREE.Vector3[] = [];
                for (const [u, v] of run.waypointsUv) {
                    const p = wallUvToWorldZUp(wall, u, v, 0.022);
                    const [gx, gy, gz] = buildingZUpToGltf(p[0], p[1], p[2]);
                    const vec = new THREE.Vector3(gx, gy, gz);
                    const prev = pts[pts.length - 1];
                    if (!prev || prev.distanceToSquared(vec) > 1e-5) {
                        pts.push(vec);
                    }
                }
                if (pts.length >= 2) {
                    const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.03);
                    const segs = Math.min(64, Math.max(12, pts.length * 8));
                    const tubeGeom = new THREE.TubeGeometry(curve, segs, 0.014, 8, false);
                    const isEstimated = run.verificationTier !== "verified";
                    const tubeMat = new THREE.MeshBasicMaterial({
                        color: colorHex,
                        transparent: isEstimated,
                        opacity: isEstimated ? 0.72 : 1.0,
                        depthTest: !isActiveWall,
                        toneMapped: false,
                    });
                    const tube = new THREE.Mesh(tubeGeom, tubeMat);
                    tube.renderOrder = 11;
                    this.customWiresGroup.add(tube);
                }

                // Draggable glowing junction handles along the wire run on the active wall!
                if (isActiveWall) {
                    run.waypointsUv.forEach(([u, v], idx) => {
                        const p = wallUvToWorldZUp(wall, u, v, 0.03);
                        const [gx, gy, gz] = buildingZUpToGltf(p[0], p[1], p[2]);
                        const knob = new THREE.Mesh(
                            new THREE.SphereGeometry(0.036, 14, 12),
                            new THREE.MeshBasicMaterial({
                                color: colorHex,
                                depthTest: false,
                                toneMapped: false,
                            }),
                        );
                        knob.position.set(gx, gy, gz);
                        knob.renderOrder = 15;
                        knob.userData.twinWireRunId = run.id;
                        knob.userData.twinWireWaypointIdx = idx;
                        this.customWiresGroup.add(knob);
                    });
                }
            }
            // 3b. Render structured `.stwin` `graph/wiring.json` wires dynamically (skipping any `wire_id` overridden by user overlay)
            const overriddenWireIds = new Set<string>();
            for (const run of st.customWireRuns ?? []) {
                if (run.overridesWireId) overriddenWireIds.add(run.overridesWireId);
            }
            for (const w of st.stwinWires ?? []) {
                const wid = w.wire_id || w.edge_id || "";
                if (wid && overriddenWireIds.has(wid)) continue;
                if (!Array.isArray(w.points_bldg_z_up) || w.points_bldg_z_up.length < 2) continue;
                const domain = normalizeWireDomain(w.domain || "electrical");
                if (!st.wallWiringMode && st.xrayMode !== "circuits" && !st.visibleWireDomains[domain]) {
                    continue;
                }
                const pts: THREE.Vector3[] = [];
                for (const p of w.points_bldg_z_up) {
                    const [gx, gy, gz] = buildingZUpToGltf(p[0], p[1], p[2]);
                    const vec = new THREE.Vector3(gx, gy, gz);
                    const prev = pts[pts.length - 1];
                    if (!prev || prev.distanceToSquared(vec) > 1e-5) {
                        pts.push(vec);
                    }
                }
                if (pts.length < 2) continue;
                const amps = w.amperage ?? w.amperes ?? null;
                const colorHex =
                    domain === "electrical" ? necRomexColorForAmps(amps) : WIRE_DOMAIN_META[domain].cssColor;
                const isEstimated =
                    w.verification_status !== "verified" && w.verification_status !== "measured";
                const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.03);
                const segs = Math.min(72, Math.max(12, pts.length * 8));
                const tubeGeom = new THREE.TubeGeometry(curve, segs, 0.013, 7, false);
                const tubeMat = new THREE.MeshBasicMaterial({
                    color: colorHex,
                    transparent: isEstimated,
                    opacity: isEstimated ? 0.68 : 0.96,
                    toneMapped: false,
                });
                const tube = new THREE.Mesh(tubeGeom, tubeMat);
                tube.renderOrder = 10;
                tube.userData.twinStwinWireId = wid;
                this.customWiresGroup.add(tube);
            }
        }
    }

    private raycastWallPlane(clientX: number, clientY: number, wall: WallPlaneSpec): [number, number] | null {
        const rect = this.renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
            -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
        );
        const activeCam = this.viewState.viewMode === "2d" ? this.orthoCam : this.perspCam;
        this.raycaster.setFromCamera(ndc, activeCam);

        const p0 = buildingZUpToGltf(wall.originZUp[0], wall.originZUp[1], wall.originZUp[2]);
        const n0 = buildingZUpToGltf(wall.normalZUp[0], wall.normalZUp[1], wall.normalZUp[2]);
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
            new THREE.Vector3(...n0).normalize(),
            new THREE.Vector3(...p0),
        );
        const hit = new THREE.Vector3();
        if (!this.raycaster.ray.intersectPlane(plane, hit)) return null;
        const zUp = gltfToBuildingZUp(hit.x, hit.y, hit.z);
        return worldZUpToWallUv(wall, zUp);
    }

    private rebuildDevicePins(): void {
        for (const prev of this.lightTintBackup) {
            prev.mat.color.copy(prev.color);
            prev.mat.emissive.copy(prev.emissive);
            prev.mat.emissiveIntensity = prev.intensity;
            prev.mat.toneMapped = prev.toneMapped;
        }
        this.lightTintBackup = [];

        while (this.devicePinsGroup.children.length > 0) {
            const child = this.devicePinsGroup.children[0];
            if (!child) break;
            this.devicePinsGroup.remove(child);
            disposeObject3D(child);
        }

        const {
            devicePins,
            selectedPinResourceId,
            showCameraFovs,
            showWifiCoverage,
            activeFloor,
            wallsCutaway,
        } = this.viewState;

        const isNightScene = this.isLiveAtmosphereActive() && Boolean(this.viewState.atmosphere?.isNight);
        const handledLightAssetIds = new Set<string>();
        const haloTex = this.getLightHaloTexture();
        const materialsMeta = indexMaterialsMetadata(this.viewState.stwinMaterials);
        let smartPointLightsUsed = 0;
        const maxSmartPointLights = 6;
        let ambientPointLightsUsed = 0;
        const maxAmbientPointLights = 4;
        // Batch all ambient & holiday bulb halos into ONE single THREE.Points draw call (instead of 500+ Sprites!)
        const batchedBulbPositions: number[] = [];
        const batchedBulbColors: number[] = [];

        for (const item of devicePins) {
            const { pin, accentHex, isCamera, isWifiAp, isLight, hasRealModel } = item;
            const visible =
                activeFloor === "all" ||
                isFloorVisible(pin.floorId, activeFloor, wallsCutaway) ||
                pin.resourceId === selectedPinResourceId;
            if (!visible) continue;

            const selected = pin.resourceId === selectedPinResourceId;
            const holder = new THREE.Group();
            const [gx, gy, gz] = buildingZUpToGltf(
                pin.positionZUp[0],
                pin.positionZUp[1],
                pin.positionZUp[2],
            );
            holder.position.set(gx, gy, gz);
            holder.rotation.order = "YXZ";
            holder.rotation.y = (-pin.yawDeg * Math.PI) / 180;
            holder.rotation.x = isCamera ? (pin.pitchDeg * Math.PI) / 180 : 0;
            holder.userData.twinPinResourceId = pin.resourceId;

            // When bound to a real 3D .glb model, animate ONLY the fixture's luminous bulb/glass parts:
            // - Colored LEDs (red porch light, green, blue, etc.): punchy high-chroma LED core + vivid colored wash
            // - Non-colored whites: cozy warm incandescent tungsten filament glow
            if (isLight && !isCamera) {
                const lightOn = Boolean(item.lightOn);
                const rawColor = new THREE.Color(item.lightColorHex ?? "#ffbe63");
                const { color: tunedColor, isColoredLed } = tuneFixtureColor(rawColor);
                const bri = Math.max(5, Math.min(100, item.lightBrightnessPct ?? 100)) / 100;

                if (!hasRealModel) {
                    const bulbGeom = new THREE.SphereGeometry(selected ? 0.1 : 0.075, 14, 12);
                    const bulbMat = new THREE.MeshStandardMaterial({
                        color: lightOn ? tunedColor : "#52525b",
                        emissive: lightOn ? tunedColor : "#18181b",
                        emissiveIntensity: lightOn
                            ? isColoredLed
                                ? 1.55 + bri * 1.1
                                : 1.2 + bri * 1.0
                            : 0.05,
                        toneMapped: !lightOn || !isColoredLed,
                        roughness: 0.2,
                        metalness: 0.1,
                    });
                    const bulb = new THREE.Mesh(bulbGeom, bulbMat);
                    bulb.userData.twinPinResourceId = pin.resourceId;
                    holder.add(bulb);
                } else if (pin.linkedAssetId) {
                    handledLightAssetIds.add(pin.linkedAssetId);
                    const eqRoot =
                        this.swappedRoots.get(pin.linkedAssetId) ??
                        this.equipmentRoots.get(pin.linkedAssetId);
                    if (eqRoot) {
                        const luminousEntries: Array<{ mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial }> =
                            [];
                        const fallbackEntries: Array<{ mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial }> =
                            [];
                        eqRoot.group.traverse((obj) => {
                            if (obj instanceof THREE.Mesh) {
                                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                                for (const m of mats) {
                                    if (m instanceof THREE.MeshStandardMaterial) {
                                        if (isLuminousFixturePart(obj, m)) {
                                            luminousEntries.push({ mesh: obj, mat: m });
                                        } else if (
                                            !NON_LUMINOUS_PART_RE.test(obj.name || "") &&
                                            !NON_LUMINOUS_PART_RE.test(m.name || "")
                                        ) {
                                            fallbackEntries.push({ mesh: obj, mat: m });
                                        }
                                    }
                                }
                            }
                        });
                        const targets = luminousEntries.length > 0 ? luminousEntries : fallbackEntries;
                        const seenMats = new Set<THREE.MeshStandardMaterial>();
                        for (const { mat } of targets) {
                            if (seenMats.has(mat)) continue;
                            seenMats.add(mat);
                            this.lightTintBackup.push({
                                mat,
                                color: mat.color.clone(),
                                emissive: mat.emissive.clone(),
                                intensity: mat.emissiveIntensity,
                                toneMapped: mat.toneMapped,
                            });
                            if (lightOn) {
                                if (isColoredLed) {
                                    // Match base albedo to LED chroma & disable ACES washout so red stays bright red!
                                    mat.color.copy(tunedColor);
                                    mat.emissive.copy(tunedColor);
                                    mat.emissiveIntensity = 1.35 + bri * 1.15;
                                    mat.toneMapped = false;
                                } else {
                                    mat.emissive.copy(tunedColor);
                                    mat.emissiveIntensity = 1.2 + bri * 1.15;
                                    mat.toneMapped = true;
                                }
                            } else {
                                mat.emissive.setHex(0x0b0b0e);
                                mat.emissiveIntensity = 0.02;
                                mat.toneMapped = true;
                            }
                        }

                        if (lightOn && targets.length > 0) {
                            const pts = sampleWorldBulbPoints(
                                targets.map((t) => ({ mesh: t.mesh, color: tunedColor })),
                                0.55,
                                28,
                            );
                            const isStrand = pts.length > 3;
                            const coreScale = isStrand
                                ? isColoredLed
                                    ? 0.38
                                    : 0.32
                                : isColoredLed
                                  ? 0.62
                                  : 0.68;
                            const coreOpacity =
                                (isNightScene ? (isColoredLed ? 0.82 : 0.56) : isColoredLed ? 0.42 : 0.24) *
                                (0.4 + 0.6 * bri);
                            for (const pt of pts) {
                                const core = new THREE.Sprite(
                                    new THREE.SpriteMaterial({
                                        map: haloTex,
                                        color: pt.color,
                                        transparent: true,
                                        opacity: coreOpacity,
                                        blending: THREE.AdditiveBlending,
                                        depthWrite: false,
                                        toneMapped: false,
                                    }),
                                );
                                core.position.copy(pt.pos);
                                core.scale.setScalar(coreScale);
                                core.renderOrder = 6;
                                this.devicePinsGroup.add(core);

                                // Extra soft colored bloom layer on single colored LED fixtures (e.g. bright red porch sconce)
                                if (!isStrand && isColoredLed && isNightScene) {
                                    const bloom = new THREE.Sprite(
                                        new THREE.SpriteMaterial({
                                            map: haloTex,
                                            color: pt.color,
                                            transparent: true,
                                            opacity: 0.34 * (0.4 + 0.6 * bri),
                                            blending: THREE.AdditiveBlending,
                                            depthWrite: false,
                                            toneMapped: false,
                                        }),
                                    );
                                    bloom.position.copy(pt.pos);
                                    bloom.scale.setScalar(1.38);
                                    bloom.renderOrder = 5;
                                    this.devicePinsGroup.add(bloom);
                                }
                            }
                        }
                    }
                }

                if (lightOn && smartPointLightsUsed < maxSmartPointLights) {
                    const { roomLrvById, fixtureByAssetId } = materialsMeta;
                    const physFixture = pin.linkedAssetId
                        ? fixtureByAssetId.get(pin.linkedAssetId)
                        : undefined;
                    const roomLrv = physFixture?.room_id ? roomLrvById.get(physFixture.room_id) : undefined;
                    const basePower =
                        (isNightScene ? (isColoredLed ? 6.8 : 4.4) : isColoredLed ? 2.6 : 1.6) *
                        (0.25 + 0.75 * bri);
                    const power = computePhysicalFixtureIntensity(physFixture, roomLrv, basePower);
                    const effectiveLightColor =
                        !isColoredLed && physFixture?.cct_kelvin
                            ? new THREE.Color(kelvinToHex(physFixture.cct_kelvin))
                            : tunedColor;
                    const dist = isColoredLed ? 6.0 : 5.2;
                    const decay = isColoredLed ? 1.85 : 1.95;
                    const ptLight = new THREE.PointLight(effectiveLightColor, power, dist, decay);
                    ptLight.position.set(0, -0.05, 0);
                    holder.add(ptLight);
                    smartPointLightsUsed += 1;
                }
            } else if (isWifiAp) {
                const mount = pin.mountStyle ?? item.mountStyle ?? "ceiling";
                if (!hasRealModel) {
                    if (mount === "wall") {
                        const plateGeom = new THREE.BoxGeometry(0.11, 0.16, 0.045);
                        const plateMat = new THREE.MeshStandardMaterial({
                            color: 0xf4f4f5,
                            emissive: accentHex,
                            emissiveIntensity: selected ? 0.55 : 0.2,
                            roughness: 0.35,
                            metalness: 0.15,
                        });
                        const plate = new THREE.Mesh(plateGeom, plateMat);
                        plate.userData.twinPinResourceId = pin.resourceId;
                        holder.add(plate);
                    } else {
                        const discGeom = new THREE.CylinderGeometry(0.14, 0.15, 0.04, 24);
                        const discMat = new THREE.MeshStandardMaterial({
                            color: 0xf4f4f5,
                            emissive: accentHex,
                            emissiveIntensity: selected ? 0.55 : 0.2,
                            roughness: 0.3,
                            metalness: 0.15,
                        });
                        const disc = new THREE.Mesh(discGeom, discMat);
                        disc.userData.twinPinResourceId = pin.resourceId;
                        holder.add(disc);
                    }
                }

                if (pin.showFov && (showWifiCoverage || selected)) {
                    const dome = buildWifiCoverageDome(pin.rangeM, mount, accentHex, selected);
                    holder.add(dome);
                }
            } else {
                if (!hasRealModel) {
                    // Compact architectural hardware marker only when no 3D .glb exists yet
                    const orbGeom = new THREE.SphereGeometry(selected ? 0.1 : 0.075, 16, 12);
                    const orbMat = new THREE.MeshStandardMaterial({
                        color: accentHex,
                        emissive: accentHex,
                        emissiveIntensity: selected ? 0.85 : 0.35,
                        roughness: 0.25,
                        metalness: 0.35,
                    });
                    const orb = new THREE.Mesh(orbGeom, orbMat);
                    orb.userData.twinPinResourceId = pin.resourceId;
                    holder.add(orb);

                    if (isCamera) {
                        const barrelGeom = new THREE.CylinderGeometry(0.045, 0.06, 0.16, 14);
                        barrelGeom.rotateX(Math.PI / 2);
                        const barrelMat = new THREE.MeshStandardMaterial({
                            color: 0x18181b,
                            roughness: 0.3,
                            metalness: 0.7,
                        });
                        const barrel = new THREE.Mesh(barrelGeom, barrelMat);
                        barrel.position.set(0, 0, -0.1);
                        barrel.userData.twinPinResourceId = pin.resourceId;
                        holder.add(barrel);
                    }
                }

                if (isCamera) {
                    const activeDet = (this.viewState.liveDetections ?? []).find(
                        (d) => d.resourceId === pin.resourceId,
                    );
                    if ((pin.showFov && (showCameraFovs || selected)) || activeDet) {
                        const frustum = buildCameraFovFrustum(
                            pin.hfovDeg,
                            pin.vfovDeg,
                            pin.rangeM,
                            activeDet ? activeDet.accentHex : accentHex,
                            selected || Boolean(activeDet),
                        );
                        holder.add(frustum);
                    }
                }
            }

            this.devicePinsGroup.add(holder);
        }

        // Scheduled Ambient Lights & Non-Smart Light Groups (Patio String Lights, Christmas Lights, Landscape Lights)
        const ambientLights = this.viewState.ambientLights ?? [];
        const festiveLedPalette = ["#ff1a1f", "#00e64d", "#ffb800", "#1c7dff", "#c42bff"];

        const renderAmbientStrand = (
            amb: TwinAmbientLightRenderItem,
            preserveNativeHolidayColor: boolean,
        ) => {
            if (this.viewState.hiddenAssetIds?.has(amb.assetId)) return;
            const visible =
                activeFloor === "all" ||
                isFloorVisible(amb.floorId, activeFloor, wallsCutaway) ||
                amb.assetId === this.viewState.selectedAssetId;
            if (!visible) return;

            const bri = Math.max(10, Math.min(100, amb.brightnessPct)) / 100;
            const eqRoot =
                this.swappedRoots.get(amb.assetId) ??
                this.equipmentRoots.get(amb.assetId) ??
                this.placedLibraryRoots.get(amb.assetId);

            const bulbMeshesWithColor: Array<{ mesh: THREE.Mesh; color: THREE.Color; isLed: boolean }> = [];
            const bulbWorldBox = new THREE.Box3();
            let coloredLedCount = 0;

            const eqItem = this.sceneData.equipment.find((e) => e.asset.id === amb.assetId);
            let bulbMeshPrefix: string | null = null;
            let bulbMaterialName: string | null = null;
            if (eqItem?.asset.specs_json) {
                try {
                    const specs = JSON.parse(eqItem.asset.specs_json) as Record<string, unknown>;
                    if (typeof specs.bulb_mesh_prefix === "string" && specs.bulb_mesh_prefix) {
                        bulbMeshPrefix = specs.bulb_mesh_prefix;
                    }
                    if (typeof specs.bulb_material === "string" && specs.bulb_material) {
                        bulbMaterialName = specs.bulb_material;
                    }
                } catch {
                    // ignore non-JSON specs
                }
            }

            if (eqRoot) {
                const explicitRigEntries: Array<{ mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial }> = [];
                const luminousEntries: Array<{ mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial }> = [];
                const fallbackEntries: Array<{ mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial }> = [];
                eqRoot.group.traverse((obj) => {
                    if (obj instanceof THREE.Mesh) {
                        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                        for (const m of mats) {
                            if (m instanceof THREE.MeshStandardMaterial) {
                                const matchesExplicitRig =
                                    (bulbMeshPrefix && obj.name.startsWith(bulbMeshPrefix)) ||
                                    (bulbMaterialName && m.name === bulbMaterialName) ||
                                    obj.name.startsWith("LightBulbs_");
                                if (matchesExplicitRig) {
                                    explicitRigEntries.push({ mesh: obj, mat: m });
                                } else if (isLuminousFixturePart(obj, m)) {
                                    luminousEntries.push({ mesh: obj, mat: m });
                                } else if (
                                    !NON_LUMINOUS_PART_RE.test(obj.name || "") &&
                                    !NON_LUMINOUS_PART_RE.test(m.name || "")
                                ) {
                                    fallbackEntries.push({ mesh: obj, mat: m });
                                }
                            }
                        }
                    }
                });
                const targets =
                    explicitRigEntries.length > 0
                        ? explicitRigEntries
                        : luminousEntries.length > 0
                          ? luminousEntries
                          : fallbackEntries;
                const seenMats = new Set<THREE.MeshStandardMaterial>();
                let matIdx = 0;

                for (const { mesh, mat } of targets) {
                    const alreadyBackedUp = seenMats.has(mat);
                    const origEmissive = mat.emissive.clone();
                    if (!alreadyBackedUp) {
                        seenMats.add(mat);
                        this.lightTintBackup.push({
                            mat,
                            color: mat.color.clone(),
                            emissive: origEmissive,
                            intensity: mat.emissiveIntensity,
                            toneMapped: mat.toneMapped,
                        });
                    }
                    if (!amb.isOn) {
                        if (!alreadyBackedUp) {
                            mat.emissive.setHex(0x0b0b0e);
                            mat.emissiveIntensity = 0.02;
                            mat.toneMapped = true;
                        }
                        continue;
                    }

                    // Colored Christmas LEDs stay vivid high-chroma LEDs; non-colored bulbs stay warm incandescent!
                    let activeBulbColor: THREE.Color;
                    let isLed = false;
                    if (
                        isSaturatedLedColor(origEmissive) &&
                        (preserveNativeHolidayColor || amb.festiveMulti)
                    ) {
                        const tuned = tuneFixtureColor(origEmissive);
                        activeBulbColor = tuned.color;
                        isLed = true;
                    } else if (amb.festiveMulti) {
                        const tintHex = festiveLedPalette[matIdx % festiveLedPalette.length] ?? amb.colorHex;
                        activeBulbColor = tuneFixtureColor(new THREE.Color(tintHex)).color;
                        isLed = true;
                    } else if (preserveNativeHolidayColor) {
                        // Non-colored holiday strand (e.g. Front Gutter Warm White) -> classic incandescent tungsten!
                        activeBulbColor = new THREE.Color("#ffbe63");
                        isLed = false;
                    } else {
                        const tuned = tuneFixtureColor(new THREE.Color(amb.colorHex));
                        activeBulbColor = tuned.color;
                        isLed = tuned.isColoredLed;
                    }

                    if (!alreadyBackedUp) {
                        if (isLed) {
                            mat.color.copy(activeBulbColor);
                            mat.emissive.copy(activeBulbColor);
                            mat.emissiveIntensity = 1.45 + bri * 1.15;
                            mat.toneMapped = false;
                        } else {
                            mat.emissive.copy(activeBulbColor);
                            mat.emissiveIntensity = 1.25 + bri * 1.1;
                            mat.toneMapped = true;
                        }
                        matIdx += 1;
                    }

                    if (isLed) coloredLedCount += 1;
                    bulbMeshesWithColor.push({ mesh, color: activeBulbColor, isLed });
                    bulbWorldBox.expandByObject(mesh);
                }
            }

            if (!amb.isOn) return;

            const isColoredStrand = coloredLedCount > 0 || amb.festiveMulti;
            const isWideStrand = amb.sizeX > 2.0 || amb.sizeY > 2.0 || amb.sizeZ > 1.6;

            // Collect vibrant LED / warm filament bulb halos into one single batched Points cloud (1 GPU draw call!)
            if (bulbMeshesWithColor.length > 0) {
                const maxDim = Math.max(amb.sizeX, amb.sizeY, amb.sizeZ, 1);
                const spacing = maxDim > 16 ? 1.05 : maxDim > 6 ? 0.72 : 0.48;
                const maxPts = isWideStrand ? 28 : 10;
                const bulbPts = sampleWorldBulbPoints(bulbMeshesWithColor, spacing, maxPts);
                const intensityGain =
                    (isNightScene ? (isColoredStrand ? 1.0 : 0.78) : isColoredStrand ? 0.55 : 0.35) *
                    (0.45 + 0.55 * bri);
                for (let i = 0; i < bulbPts.length; i += 1) {
                    const pt = bulbPts[i]!;
                    const spriteColor =
                        amb.festiveMulti && bulbMeshesWithColor.length === 1
                            ? new THREE.Color(festiveLedPalette[i % festiveLedPalette.length] ?? amb.colorHex)
                            : pt.color;
                    batchedBulbPositions.push(pt.pos.x, pt.pos.y, pt.pos.z);
                    batchedBulbColors.push(
                        spriteColor.r * intensityGain,
                        spriteColor.g * intensityGain,
                        spriteColor.b * intensityGain,
                    );
                }
            }

            // Strictly budgeted local wash PointLights (max 4 total across all ambient & holiday strands so
            // NUM_POINT_LIGHTS never explodes WebGL shader compile time or fragment shading FPS!)
            const allowWashLight =
                ambientPointLightsUsed < maxAmbientPointLights &&
                (!preserveNativeHolidayColor || isWideStrand);
            if (!allowWashLight) return;

            const distinctColors = bulbMeshesWithColor.map((b) => b.color);
            const primaryWashColor =
                distinctColors[0]?.clone() ??
                (isColoredStrand
                    ? tuneFixtureColor(new THREE.Color(amb.colorHex)).color
                    : new THREE.Color("#ffae4a"));
            const holder = new THREE.Group();
            const isMultiColor = distinctColors.length >= 3 || amb.festiveMulti;
            const basePower =
                (isNightScene
                    ? isMultiColor
                        ? 2.8
                        : isColoredStrand
                          ? 3.2
                          : 2.6
                    : isColoredStrand
                      ? 1.0
                      : 0.6) *
                (0.25 + 0.75 * bri);
            const washDist = isWideStrand ? 6.5 : 4.6;
            const washDecay = 1.85;

            if (!bulbWorldBox.isEmpty()) {
                const center = new THREE.Vector3();
                bulbWorldBox.getCenter(center);
                const pt = new THREE.PointLight(primaryWashColor, basePower, washDist, washDecay);
                pt.position.set(center.x, center.y - 0.08, center.z);
                holder.add(pt);
            } else {
                const [gx, gy, gz] = buildingZUpToGltf(
                    amb.positionZUp[0],
                    amb.positionZUp[1],
                    amb.positionZUp[2],
                );
                const pt = new THREE.PointLight(primaryWashColor, basePower, washDist, washDecay);
                pt.position.set(gx, gy - 0.08, gz);
                holder.add(pt);
            }
            ambientPointLightsUsed += 1;
            this.devicePinsGroup.add(holder);
        };

        for (const amb of ambientLights) {
            handledLightAssetIds.add(amb.assetId);
            renderAmbientStrand(amb, false);
        }

        // Auto-enhance visible nighttime holiday string lights & `.stwin` `rig_target: "emissive_bulbs"` seasonal items
        // even when not yet assigned to a custom Ambient group!
        if (isNightScene) {
            for (const eq of this.sceneData.equipment) {
                const id = eq.asset.id;
                if (handledLightAssetIds.has(id)) continue;
                if (this.viewState.hiddenAssetIds?.has(id)) continue;
                // Never mistake botanical exterior landscape trees for lit holiday Christmas trees!
                if (eq.model.equipment_class === "landscape_tree") continue;
                let hasEmissiveBulbRig = false;
                let isFoliageRig = false;
                let defaultRigColorHex = "#ffbe63";
                if (eq.asset.specs_json) {
                    try {
                        const specs = JSON.parse(eq.asset.specs_json) as Record<string, unknown>;
                        if (specs.rig_target === "seasonal_foliage") {
                            isFoliageRig = true;
                        }
                        if (
                            specs.rig_target === "emissive_bulbs" ||
                            typeof specs.bulb_mesh_prefix === "string" ||
                            typeof specs.bulb_material === "string"
                        ) {
                            hasEmissiveBulbRig = true;
                        }
                        if (
                            typeof specs.default_color_hex === "string" &&
                            /^#[0-9a-f]{6}$/i.test(specs.default_color_hex)
                        ) {
                            defaultRigColorHex = specs.default_color_hex;
                        }
                    } catch {
                        // ignore non-JSON specs
                    }
                }
                if (isFoliageRig) continue;
                const isHolidayLight =
                    hasEmissiveBulbRig ||
                    /holiday|xmas|christmas|gutter_light|door_light|bay_light|rail_light|string|wreath|garland|menorah|seas_/i.test(
                        `${id} ${eq.asset.name}`,
                    );
                if (!isHolidayLight) continue;
                const root = this.equipmentRoots.get(id);
                if (!root) continue;
                renderAmbientStrand(
                    {
                        assetId: id,
                        positionZUp: [eq.model.center_x, eq.model.center_y, eq.model.center_z],
                        sizeX: eq.model.size_x || 1,
                        sizeY: eq.model.size_y || 1,
                        sizeZ: eq.model.size_z || 0.5,
                        floorId: root.floorId,
                        isOn: true,
                        colorHex: defaultRigColorHex,
                        brightnessPct: 95,
                        festiveMulti: false,
                    },
                    true,
                );
            }
        }

        if (batchedBulbPositions.length > 0) {
            const bulbGeom = new THREE.BufferGeometry();
            bulbGeom.setAttribute("position", new THREE.Float32BufferAttribute(batchedBulbPositions, 3));
            bulbGeom.setAttribute("color", new THREE.Float32BufferAttribute(batchedBulbColors, 3));
            const bulbMat = new THREE.PointsMaterial({
                map: haloTex,
                size: isNightScene ? 0.52 : 0.38,
                vertexColors: true,
                transparent: true,
                opacity: isNightScene ? 0.92 : 0.55,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                toneMapped: false,
                sizeAttenuation: true,
            });
            const bulbCloud = new THREE.Points(bulbGeom, bulbMat);
            bulbCloud.frustumCulled = false;
            bulbCloud.renderOrder = 6;
            this.devicePinsGroup.add(bulbCloud);
        }
    }

    private snapGroundY(gx: number, gz: number, fallbackY: number, floorId?: string): number {
        const isExterior = !floorId || floorId === "fl_site" || floorId === "fl_exterior";
        const key = `${Math.round(gx * 4)}:${Math.round(gz * 4)}:${isExterior ? "ext" : floorId}:${this.viewState.activeFloor}`;
        const cached = this.groundYCache.get(key);
        if (cached !== undefined) return cached;

        const groundSurfaces: THREE.Object3D[] = [];
        const siteBucket = this.floorBuckets.get("fl_site");
        if (isExterior) {
            if (siteBucket) groundSurfaces.push(siteBucket.roomsGroup);
        } else {
            const targetBucket = this.floorBuckets.get(floorId);
            if (targetBucket) groundSurfaces.push(targetBucket.roomsGroup);
            if (siteBucket) groundSurfaces.push(siteBucket.roomsGroup);
        }

        const safeFallback = isExterior ? Math.max(-1.2, Math.min(1.5, fallbackY)) : fallbackY;
        if (groundSurfaces.length === 0) return safeFallback;

        this.raycaster.set(new THREE.Vector3(gx, 32, gz), new THREE.Vector3(0, -1, 0));
        const hits = this.raycaster.intersectObjects(groundSurfaces, true);

        let bestY: number | null = null;
        let bestDiff = Number.POSITIVE_INFINITY;
        for (const h of hits) {
            // Skip stray non-ground geometry way above/below realistic ground elevation
            if (isExterior && (h.point.y < -6.0 || h.point.y > 6.5)) continue;
            const diff = Math.abs(h.point.y - safeFallback);
            if ((isExterior || diff < 4.5) && diff < bestDiff) {
                bestDiff = diff;
                bestY = h.point.y;
            }
        }
        const resolvedY = bestY ?? safeFallback;
        if (this.groundYCache.size > 256) this.groundYCache.clear();
        this.groundYCache.set(key, resolvedY);
        return resolvedY;
    }

    private getPresenceGlowTexture(): THREE.CanvasTexture {
        if (this.presenceGlowTex) return this.presenceGlowTex;
        const canvas = document.createElement("canvas");
        canvas.width = 128;
        canvas.height = 128;
        const ctx = canvas.getContext("2d");
        if (ctx) {
            const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
            g.addColorStop(0, "rgba(255,255,255,0.82)");
            g.addColorStop(0.32, "rgba(255,255,255,0.34)");
            g.addColorStop(0.7, "rgba(255,255,255,0.08)");
            g.addColorStop(1, "rgba(255,255,255,0)");
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 128, 128);
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.needsUpdate = true;
        this.presenceGlowTex = tex;
        return tex;
    }

    private getLightHaloTexture(): THREE.CanvasTexture {
        if (this.lightHaloTex) return this.lightHaloTex;
        const canvas = document.createElement("canvas");
        canvas.width = 96;
        canvas.height = 96;
        const ctx = canvas.getContext("2d");
        if (ctx) {
            const g = ctx.createRadialGradient(48, 48, 1, 48, 48, 46);
            g.addColorStop(0, "rgba(255,255,255,1)");
            g.addColorStop(0.18, "rgba(255,255,255,0.68)");
            g.addColorStop(0.45, "rgba(255,255,255,0.18)");
            g.addColorStop(1, "rgba(255,255,255,0)");
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 96, 96);
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.needsUpdate = true;
        this.lightHaloTex = tex;
        return tex;
    }

    private computePresenceSignature(
        detections: ReadonlyArray<TwinLiveCameraDetection>,
        trails: ReadonlyArray<TwinMotionTrail>,
        renderTier: MotionRenderTier,
    ): string {
        if (detections.length === 0 && trails.length === 0) return "";
        const detPart = detections
            .map(
                (d) =>
                    `${d.id}:${d.kind}:${Math.round(d.worldZUp[0] * 100)},${Math.round(d.worldZUp[1] * 100)}:${d.poseKeypoints ? d.poseKeypoints.length : 0}`,
            )
            .join("|");
        const trailPart = trails
            .map((t) => {
                const last = t.pointsZUp[t.pointsZUp.length - 1];
                return `${t.id}:${t.pointsZUp.length}:${last ? `${Math.round(last[0] * 100)},${Math.round(last[1] * 100)}` : ""}`;
            })
            .join("|");
        return `${renderTier}#${detPart}#${trailPart}`;
    }

    private rebuildPresenceMarkers(): void {
        while (this.presenceGroup.children.length > 0) {
            const child = this.presenceGroup.children[0];
            if (!child) break;
            this.presenceGroup.remove(child);
            disposeObject3D(child);
        }
        this.presenceRipples = [];
        this.presenceGhostUniforms = [];
        this.presenceGhostAnimators = [];
        this.presenceAnchorPos.clear();

        const detections = this.viewState.liveDetections ?? [];
        const trails = this.viewState.motionTrails ?? [];
        const renderTier: MotionRenderTier = this.viewState.motionRenderTier ?? "wireframe_ghost";
        this.lastPresenceSignature = this.computePresenceSignature(detections, trails, renderTier);
        if (detections.length === 0 && trails.length === 0) {
            this.presenceSpawnedAtMs.clear();
            return;
        }

        const activeIds = new Set(detections.map((d) => d.id));
        for (const existingId of this.presenceSpawnedAtMs.keys()) {
            if (!activeIds.has(existingId)) {
                this.presenceSpawnedAtMs.delete(existingId);
            }
        }
        const isMinimal = renderTier === "minimal_indicator";

        // Track previous trail points so active ghosts face their true direction of travel
        const trailHeadingByKind = new Map<string, [number, number, number]>();

        // Render smooth terrain-snapped breadcrumb paths + Assassin's Creed fading ghost echoes!
        for (const trail of trails) {
            if (trail.pointsZUp.length < 2) continue;
            const curvePts: THREE.Vector3[] = [];
            for (const pt of trail.pointsZUp) {
                const [gx, gyRaw, gz] = buildingZUpToGltf(pt[0], pt[1], pt[2]);
                const gy = this.snapGroundY(gx, gz, gyRaw, "fl_site") + 0.06;
                curvePts.push(new THREE.Vector3(gx, gy, gz));
            }
            const prevForHeading = curvePts[curvePts.length - 2];
            if (prevForHeading) {
                trailHeadingByKind.set(trail.kind, [prevForHeading.x, prevForHeading.y, prevForHeading.z]);
            }

            const curve = new THREE.CatmullRomCurve3(curvePts, false, "catmullrom", 0.35);
            const sampled = curve.getPoints(Math.min(48, curvePts.length * 8));
            const lineGeom = new THREE.BufferGeometry().setFromPoints(sampled);
            const lineMat = new THREE.LineDashedMaterial({
                color: trail.accentHex,
                transparent: true,
                opacity: 0.72,
                dashSize: 0.22,
                gapSize: 0.14,
                depthWrite: false,
            });
            const line = new THREE.Line(lineGeom, lineMat);
            line.computeLineDistances();
            this.presenceGroup.add(line);

            // Drop up to 3 receding translucent wireframe ghost breadcrumb echoes along earlier waypoints
            // (Skipped in Tier 0 minimal_indicator mode to keep GPU draw calls near zero)
            if (!isMinimal) {
                const maxEchoes = 3;
                const echoCount = Math.min(maxEchoes, Math.max(0, curvePts.length - 1));
                const startIdx = Math.max(0, curvePts.length - 1 - echoCount);
                for (let i = startIdx; i < curvePts.length - 1; i += 1) {
                    const pt = curvePts[i]!;
                    const nextPt = curvePts[i + 1]!;
                    const frac = (i - startIdx + 1) / (echoCount + 1);
                    const echoGhost = buildGhostSilhouette({
                        kind: trail.kind,
                        accentHex: trail.accentHex,
                        opacity: 0.22 + frac * 0.26,
                        isEcho: true,
                    });
                    echoGhost.group.position.set(pt.x, pt.y - 0.04, pt.z);
                    echoGhost.group.rotation.y = computeGhostHeadingYaw(
                        [nextPt.x, nextPt.y, nextPt.z],
                        [pt.x, pt.y, pt.z],
                    );
                    this.presenceGhostUniforms.push(...echoGhost.scanlineUniforms);
                    this.presenceGroup.add(echoGhost.group);
                }
            }
        }

        const glowTex = this.getPresenceGlowTexture();
        const camPinById = new Map(this.viewState.devicePins.map((dp) => [dp.pin.resourceId, dp.pin]));

        detections.forEach((det, idx) => {
            try {
                const holder = new THREE.Group();
                const [gx, gyRaw, gz] = buildingZUpToGltf(det.worldZUp[0], det.worldZUp[1], det.worldZUp[2]);
                if (!Number.isFinite(gx) || !Number.isFinite(gyRaw) || !Number.isFinite(gz)) return;
                const groundY = this.snapGroundY(gx, gz, gyRaw, det.floorId);
                if (!Number.isFinite(groundY)) return;
                holder.position.set(gx, groundY + 0.03, gz);
                holder.userData.twinPinResourceId = det.resourceId;

                const isVehicle = det.kind === "vehicle";
                const isPerson = det.kind === "person" || det.kind === "doorbell";
                const isPackage = det.kind === "package";
                const halfW = isVehicle ? 0.96 : isPackage ? 0.28 : 0.38;
                const halfL = isVehicle ? 1.95 : isPackage ? 0.28 : 0.38;
                const ghostHeight = isMinimal
                    ? 0.45
                    : isPerson
                      ? 1.76
                      : isVehicle
                        ? 1.44
                        : det.kind === "animal"
                          ? 0.78
                          : 0.95;
                const pulseRadius = isVehicle ? 1.25 : isPackage ? 0.36 : 0.48;

                // Lock the projected floating tag strictly above the wireframe ghost!
                this.presenceAnchorPos.set(
                    `pres:${det.id}`,
                    new THREE.Vector3(gx, groundY + ghostHeight + 0.18, gz),
                );

                // Compute heading from trail movement or camera orientation
                const camPin = camPinById.get(det.resourceId);
                const headingYaw = computeGhostHeadingYaw(
                    [gx, groundY, gz],
                    trailHeadingByKind.get(det.kind) ?? null,
                    camPin?.yawDeg,
                );
                holder.rotation.y = headingYaw;

                // 1. Soft feathered radial ground spotlight (no harsh neon circle)
                const glowSize = Math.max(halfW, halfL) * 3.1;
                const glowGeom = new THREE.PlaneGeometry(glowSize, glowSize);
                glowGeom.rotateX(-Math.PI / 2);
                const glowMat = new THREE.MeshBasicMaterial({
                    map: glowTex,
                    color: det.accentHex,
                    transparent: true,
                    opacity: 0.45,
                    depthWrite: false,
                    polygonOffset: true,
                    polygonOffsetFactor: -2,
                    polygonOffsetUnits: -2,
                });
                const glowMesh = new THREE.Mesh(glowGeom, glowMat);
                glowMesh.renderOrder = 3;
                glowMesh.userData.twinPinResourceId = det.resourceId;
                holder.add(glowMesh);

                // 2. Crisp architectural 4-corner ground reticle brackets (spatial footprint scale)
                const cornerLen = Math.min(halfW, halfL) * 0.48;
                const yRet = 0.025;
                const bVerts = new Float32Array([
                    // Front-Left
                    -halfW,
                    yRet,
                    -halfL,
                    -halfW + cornerLen,
                    yRet,
                    -halfL,
                    -halfW,
                    yRet,
                    -halfL,
                    -halfW,
                    yRet,
                    -halfL + cornerLen,
                    // Front-Right
                    halfW,
                    yRet,
                    -halfL,
                    halfW - cornerLen,
                    yRet,
                    -halfL,
                    halfW,
                    yRet,
                    -halfL,
                    halfW,
                    yRet,
                    -halfL + cornerLen,
                    // Back-Right
                    halfW,
                    yRet,
                    halfL,
                    halfW - cornerLen,
                    yRet,
                    halfL,
                    halfW,
                    yRet,
                    halfL,
                    halfW,
                    yRet,
                    halfL - cornerLen,
                    // Back-Left
                    -halfW,
                    yRet,
                    halfL,
                    -halfW + cornerLen,
                    yRet,
                    halfL,
                    -halfW,
                    yRet,
                    halfL,
                    -halfW,
                    yRet,
                    halfL - cornerLen,
                ]);
                const bracketGeom = new THREE.BufferGeometry();
                bracketGeom.setAttribute("position", new THREE.BufferAttribute(bVerts, 3));
                const bracketMat = new THREE.LineBasicMaterial({
                    color: det.accentHex,
                    transparent: true,
                    opacity: 0.92,
                    depthWrite: false,
                });
                const brackets = new THREE.LineSegments(bracketGeom, bracketMat);
                brackets.renderOrder = 4;
                holder.add(brackets);

                // 3. Expanding concentric radar pulse ring (skipped in Tier 0 minimal_indicator mode to allow 0% idle GPU)
                if (!isMinimal) {
                    for (let rIdx = 0; rIdx < 2; rIdx += 1) {
                        const ringGeom = new THREE.RingGeometry(pulseRadius * 0.9, pulseRadius, 32);
                        ringGeom.rotateX(-Math.PI / 2);
                        const ringMat = new THREE.MeshBasicMaterial({
                            color: det.accentHex,
                            transparent: true,
                            opacity: 0.58,
                            side: THREE.DoubleSide,
                            depthWrite: false,
                            polygonOffset: true,
                            polygonOffsetFactor: -3,
                            polygonOffsetUnits: -3,
                        });
                        const ring = new THREE.Mesh(ringGeom, ringMat);
                        ring.position.y = 0.02;
                        ring.renderOrder = 4;
                        ring.userData.twinPinResourceId = det.resourceId;
                        holder.add(ring);
                        this.presenceRipples.push({
                            ring,
                            mat: ringMat,
                            phaseOffset: (idx * 0.27 + rIdx * 0.5) % 1,
                        });
                    }
                }

                // 4. Sleek machined low-profile ground puck + crisp core dot
                const puckGeom = new THREE.CylinderGeometry(0.15, 0.18, 0.032, 20);
                const puckMat = new THREE.MeshStandardMaterial({
                    color: 0x18181b,
                    roughness: 0.35,
                    metalness: 0.7,
                });
                const puck = new THREE.Mesh(puckGeom, puckMat);
                puck.position.y = 0.018;
                puck.userData.twinPinResourceId = det.resourceId;
                holder.add(puck);

                const coreGeom = new THREE.CircleGeometry(0.075, 16);
                coreGeom.rotateX(-Math.PI / 2);
                const coreMat = new THREE.MeshBasicMaterial({ color: det.accentHex });
                const core = new THREE.Mesh(coreGeom, coreMat);
                core.position.y = 0.038;
                core.userData.twinPinResourceId = det.resourceId;
                holder.add(core);

                // 5. Assassin's Creed–style holographic wireframe silhouette ghost (Tier 1 sculpted / Tier 2 skeletal pose)
                if (!isMinimal) {
                    const existingSpawn = this.presenceSpawnedAtMs.get(det.id);
                    const ghost = buildGhostSilhouette({
                        kind: det.kind,
                        accentHex: det.accentHex,
                        opacity: 0.95,
                        resourceId: det.resourceId,
                        poseKeypoints: renderTier === "skeleton_pose" ? det.poseKeypoints : undefined,
                    });
                    this.presenceGhostUniforms.push(...ghost.scanlineUniforms);
                    this.presenceGhostAnimators.push({
                        detId: det.id,
                        update: ghost.update,
                        spawnedAtMs: existingSpawn ?? 0,
                    });
                    holder.add(ghost.group);
                }

                this.presenceGroup.add(holder);
            } catch {
                // Never let a single malformed detection event crash the 3D viewport
            }
        });
    }

    private refreshLabelElements(): void {
        this.labelEls.clear();
        this.labelVisibleCache.clear();
        this.labelTransformCache.clear();
        this.labelScreenPosCache.clear();
        if (!this.labelsContainer) return;
        const nodes = this.labelsContainer.querySelectorAll<HTMLElement>("[data-twin-label]");
        for (const el of nodes) {
            const id = el.dataset.twinLabel;
            if (id) this.labelEls.set(id, el);
        }
    }

    public flyTo(cmd: CameraFlyCommand): void {
        if (this.viewState.viewMode === "2d") {
            const b = this.panBounds;
            const tx = Math.max(b.minX, Math.min(b.maxX, cmd.target[0]));
            const tz = Math.max(b.minZ, Math.min(b.maxZ, cmd.target[2]));
            this.orthoCam.position.set(tx, 55, tz);
            this.controls.target.set(tx, 0, tz);
            this.controls.update();
            this.clampCameraBounds();
            this.scheduleRender();
            return;
        }
        const b = this.panBounds;
        const endTarget = new THREE.Vector3(
            Math.max(b.minX, Math.min(b.maxX, cmd.target[0])),
            Math.max(b.minY, Math.min(b.maxY, cmd.target[1])),
            Math.max(b.minZ, Math.min(b.maxZ, cmd.target[2])),
        );
        let endPos = new THREE.Vector3(...cmd.position);
        if (cmd.preserveAzimuth) {
            const reqOffset = endPos.clone().sub(endTarget);
            const horizDist = Math.hypot(reqOffset.x, reqOffset.z);
            const curOffsetX = this.perspCam.position.x - this.controls.target.x;
            const curOffsetZ = this.perspCam.position.z - this.controls.target.z;
            const curHoriz = Math.hypot(curOffsetX, curOffsetZ);
            if (curHoriz > 0.35 && horizDist > 0.1) {
                const az = Math.atan2(curOffsetX, curOffsetZ);
                endPos = new THREE.Vector3(
                    endTarget.x + Math.sin(az) * horizDist,
                    endTarget.y + Math.max(1.2, reqOffset.y),
                    endTarget.z + Math.cos(az) * horizDist,
                );
            }
        }
        endPos.y = Math.max(this.dioramaMinCamY, endPos.y);
        this.flyAnim = {
            startPos: this.perspCam.position.clone(),
            endPos,
            startTarget: this.controls.target.clone(),
            endTarget,
            startedAt: performance.now(),
            durationMs: 520,
        };
        this.scheduleRender();
    }

    private clampCameraBounds(): void {
        const b = this.panBounds;
        const prevTx = this.controls.target.x;
        const prevTy = this.controls.target.y;
        const prevTz = this.controls.target.z;

        const clampedX = Math.max(b.minX, Math.min(b.maxX, prevTx));
        const clampedY = this.viewState.viewMode === "2d" ? 0 : Math.max(b.minY, Math.min(b.maxY, prevTy));
        const clampedZ = Math.max(b.minZ, Math.min(b.maxZ, prevTz));

        const dx = clampedX - prevTx;
        const dy = clampedY - prevTy;
        const dz = clampedZ - prevTz;
        if (dx !== 0 || dy !== 0 || dz !== 0) {
            this.controls.target.set(clampedX, clampedY, clampedZ);
            const cam = this.viewState.viewMode === "2d" ? this.orthoCam : this.perspCam;
            cam.position.x += dx;
            cam.position.z += dz;
            if (this.viewState.viewMode === "3d") {
                cam.position.y += dy;
            }
        }
        if (this.viewState.viewMode === "3d" && this.perspCam.position.y < this.dioramaMinCamY) {
            this.perspCam.position.y = this.dioramaMinCamY;
        }
    }

    public getCanvasElement(): HTMLCanvasElement {
        return this.renderer.domElement;
    }

    public setPostRenderCaptureSink(sink: ((canvas: HTMLCanvasElement) => void) | null): void {
        this.postRenderCaptureSink = sink;
        if (sink) {
            this.scheduleRender(false);
        }
    }

    public seekSeasonalEvent(tSec: number): void {
        const ev = this.viewState.activeSeasonalEvent;
        if (!ev) return;
        const dur = Math.max(1, ev.duration_s);
        this.eventPlayTimeSec = Math.max(0, Math.min(dur, tSec));
        this.eventLastFrameNowMs = 0;
        this.eventFinishedEmitted = false;
        this.eventsRig.updateAtTime(this.eventPlayTimeSec, performance.now() * 0.001);
        this.scheduleRender(false);
    }

    public getSeasonalEventTimeSec(): number {
        return this.eventPlayTimeSec;
    }

    public dispose(): void {
        // Snapshot the current rendered frame & camera pose before tearing down WebGL so revisiting /house/twin is 0ms instant
        try {
            const activeCam = this.viewState.viewMode === "2d" ? this.orthoCam : this.perspCam;
            this.renderer.render(this.scene, activeCam);
            const posterDataUrl = this.renderer.domElement.toDataURL("image/webp", 0.82);
            cachedFrameSnapshot = {
                releaseId: this.releaseId,
                posterDataUrl: posterDataUrl.startsWith("data:image/") ? posterDataUrl : null,
                camPos: [this.perspCam.position.x, this.perspCam.position.y, this.perspCam.position.z],
                target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
            };
        } catch {
            // ignore WebGL canvas readback errors
        }

        this.disposed = true;
        this.rafRunning = false;
        this.setSkyDriftActive(false);
        if (this.idlePrewarmTimer !== null) {
            window.clearTimeout(this.idlePrewarmTimer);
            this.idlePrewarmTimer = null;
        }
        window.cancelAnimationFrame(this.rafId);
        this.resizeObs.disconnect();
        this.themeObserver.disconnect();
        this.controls.removeEventListener("start", this.handleControlStart);
        this.controls.removeEventListener("change", this.handleControlChange);
        this.controls.removeEventListener("end", this.handleControlEnd);
        this.renderer.domElement.removeEventListener("pointerdown", this.handlePointerDown);
        this.renderer.domElement.removeEventListener("pointermove", this.handlePointerMove);
        this.renderer.domElement.removeEventListener("pointerup", this.handlePointerUp);
        this.renderer.domElement.removeEventListener("wheel", this.handleWakeInteraction);
        this.renderer.domElement.removeEventListener("touchstart", this.handleWakeInteraction);
        this.renderer.domElement.removeEventListener("webglcontextlost", this.handleContextLost);
        this.renderer.domElement.removeEventListener("webglcontextrestored", this.handleContextRestored);
        this.controls.dispose();
        this.transformControls.detach();
        this.transformControls.dispose();
        this.presenceGlowTex?.dispose();
        this.lightHaloTex?.dispose();
        this.skyRig.dispose();
        this.weatherRig.dispose();
        this.flightsRig.dispose();
        this.eventsRig.dispose();
        disposeObject3D(this.scene);
        this.envTarget.dispose();
        this.renderer.dispose();
    }

    private scheduleRender(rebakeShadows = false): void {
        if (this.disposed) return;
        this.needsRender = true;
        this.settleFrames = 0;
        if (rebakeShadows) {
            this.shadowDirty = true;
        }
        if (!this.rafRunning) {
            this.rafRunning = true;
            this.rafId = window.requestAnimationFrame(this.animate);
        }
    }

    private ensureFloorBucket(floorId: string): FloorBucket {
        const existing = this.floorBuckets.get(floorId);
        if (existing) return existing;
        const roomsGroup = new THREE.Group();
        roomsGroup.name = `rooms:${floorId}`;
        const equipmentGroup = new THREE.Group();
        equipmentGroup.name = `equip:${floorId}`;
        this.scene.add(roomsGroup);
        this.scene.add(equipmentGroup);
        const bucket = { roomsGroup, equipmentGroup };
        this.floorBuckets.set(floorId, bucket);
        return bucket;
    }

    private buildWires(sceneData: TwinSceneResponse): void {
        if (this.wiresBuilt) return;
        this.wiresBuilt = true;

        for (const conn of sceneData.connections) {
            if (!conn.points_bldg_z_up || conn.points_bldg_z_up.length < 2) continue;
            const domain = normalizeWireDomain(conn.domain);
            const cleanPts: THREE.Vector3[] = [];
            for (const [x, y, z] of conn.points_bldg_z_up) {
                const [gx, gy, gz] = buildingZUpToGltf(x, y, z);
                const pt = new THREE.Vector3(gx, gy, gz);
                const prev = cleanPts[cleanPts.length - 1];
                if (!prev || prev.distanceToSquared(pt) > 1e-6) {
                    cleanPts.push(pt);
                }
            }
            if (cleanPts.length < 2) continue;
            // Tight tension keeps 90° framing/joist-bay bends crisp instead of bowing into rooms
            const curve = new THREE.CatmullRomCurve3(
                cleanPts,
                false,
                "catmullrom",
                domain === "electrical" ? 0.04 : 0.12,
            );

            // NEC Romex NM-B color coding & realistic cable gauge radii for electrical runs
            let colorHex = conn.color_hex || WIRE_DOMAIN_META[domain].colorHex;
            let radius = domain === "environmental" ? 0.045 : 0.015;
            if (domain === "electrical" && !conn.color_hex) {
                const metaText = `${conn.edge_type ?? ""} ${conn.label ?? ""} ${conn.cable_type ?? ""}`;
                const amps =
                    conn.amperes ??
                    (/\b(200|150|125|100)\s*a\b/i.test(metaText)
                        ? 100
                        : /\b(60|50|40)\s*a\b/i.test(metaText)
                          ? 50
                          : /\b30\s*a\b/i.test(metaText)
                            ? 30
                            : /\b20\s*a\b/i.test(metaText)
                              ? 20
                              : /\b15\s*a\b/i.test(metaText)
                                ? 15
                                : null);
                if (amps !== null) {
                    if (amps >= 100) {
                        colorHex = "#94a3b8"; // Heavy SER Feeder
                        radius = 0.028;
                    } else if (amps >= 40) {
                        colorHex = "#52525b"; // 6/8 AWG Heavy Black Jacket
                        radius = 0.02;
                    } else if (amps >= 30) {
                        colorHex = "#fb923c"; // 10 AWG Orange Romex
                        radius = 0.016;
                    } else if (amps >= 20) {
                        colorHex = "#facc15"; // 12 AWG Yellow Romex
                        radius = 0.013;
                    } else {
                        colorHex = "#e4e4e7"; // 14 AWG White Romex
                        radius = 0.011;
                    }
                }
            }

            const tier = (conn.verification_tier ?? "measured").toLowerCase();
            const isEstimated = tier === "estimated" || tier === "inferred" || tier === "schematic";
            const segments = Math.min(64, Math.max(10, cleanPts.length * 6));
            const geom = new THREE.TubeGeometry(curve, segments, radius, 6, false);
            const mat = new THREE.MeshStandardMaterial({
                color: colorHex,
                roughness: 0.38,
                metalness: 0.2,
                emissive: new THREE.Color(colorHex),
                emissiveIntensity: isEstimated ? 0.14 : 0.26,
                transparent: isEstimated,
                opacity: isEstimated ? 0.56 : 1.0,
            });
            const mesh = new THREE.Mesh(geom, mat);
            mesh.updateMatrix();
            mesh.matrixAutoUpdate = false;
            this.wireGroups.get(domain)?.add(mesh);
        }
    }

    private prepareFloorLoadTasks(sceneData: TwinSceneResponse, roomFloorById: Map<string, string>): void {
        const loader = new GLTFLoader();
        loader.setWithCredentials(true);

        const parseCachedGlb = (url: string): Promise<{ scene: THREE.Group }> =>
            fetchGlbArrayBuffer(url, sceneData.release_id).then(
                (buf) =>
                    new Promise<{ scene: THREE.Group }>((resolve, reject) => {
                        if (this.disposed) {
                            reject(new Error("disposed"));
                            return;
                        }
                        loader.parse(buf.slice(0), "", resolve, reject);
                    }),
            );

        const enqueueFloorTask = (floorId: string, task: () => Promise<void>) => {
            const list = this.floorLoadTasks.get(floorId) ?? [];
            list.push(task);
            this.floorLoadTasks.set(floorId, list);
            if (!this.floorLoadState.has(floorId)) {
                this.floorLoadState.set(floorId, "idle");
            }
        };

        for (const shell of sceneData.room_shells) {
            const floorId = shell.floor_id ?? roomFloorById.get(shell.room_id) ?? "fl_main";
            const bucket = this.ensureFloorBucket(floorId);
            const url = resolveTwinAssetUrl(shell.glb_url, sceneData.release_id);
            enqueueFloorTask(floorId, async () => {
                try {
                    const gltf = await parseCachedGlb(url);
                    if (this.disposed) {
                        disposeObject3D(gltf.scene);
                        return;
                    }
                    const root = gltf.scene;
                    root.position.set(0, 0, 0);
                    const isInteriorRoom =
                        floorId !== "fl_site" && floorId !== "fl_exterior" && floorId !== "fl_framing";
                    if (isInteriorRoom && shell.room_id) {
                        root.userData.twinRoomId = shell.room_id;
                    }
                    const shouldClip = this.viewState.wallsCutaway && isInteriorFloorId(floorId);
                    const windowCandidates: Array<{
                        mesh: THREE.Mesh;
                        matIndex: number;
                        mat: THREE.MeshStandardMaterial;
                    }> = [];
                    root.traverse((obj) => {
                        if (isInteriorRoom && shell.room_id) {
                            obj.userData.twinRoomId = shell.room_id;
                        }
                        if (obj instanceof THREE.Mesh) {
                            const isGround = obj.name === "SiteTerrain";
                            obj.castShadow = !isGround;
                            obj.receiveShadow = true;
                            const isExteriorSurface = floorId === "fl_site" || floorId === "fl_exterior";
                            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                            for (let mi = 0; mi < mats.length; mi += 1) {
                                const m = mats[mi];
                                if (m) {
                                    m.side = THREE.DoubleSide;
                                    if (shouldClip) m.clippingPlanes = [this.cutPlane];
                                    const matAndMeshName = `${m.name || ""} ${obj.name || ""}`;
                                    const isOpaqueWindowBacking =
                                        isExteriorSurface &&
                                        /window.*interior|window.*dark|window.*back/i.test(matAndMeshName);
                                    if (isOpaqueWindowBacking) {
                                        // Hide opaque dark window backing so interior rooms & seasonal props
                                        // (like an interior Christmas tree) are genuinely visible through clear glass!
                                        obj.visible = false;
                                        continue;
                                    }
                                    const isWindowMat =
                                        isExteriorSurface &&
                                        m instanceof THREE.MeshStandardMaterial &&
                                        /window.*glass|glass.*lite|sidelight.*glass/i.test(matAndMeshName);
                                    if (isWindowMat) {
                                        windowCandidates.push({ mesh: obj, matIndex: mi, mat: m });
                                    } else {
                                        if (isExteriorSurface && m instanceof THREE.MeshStandardMaterial) {
                                            attachExteriorWeatherShader(m, this.weatherRig.surfaceUniforms);
                                        }
                                        this.roomShellMaterials.push({
                                            mat: m,
                                            floorId,
                                            roomId: shell.room_id,
                                        });
                                    }
                                }
                            }
                        }
                        // Static room shells never move — freezing local matrices eliminates thousands of per-frame matrix multiplies
                        obj.updateMatrix();
                        obj.matrixAutoUpdate = false;
                    });
                    bucket.roomsGroup.add(root);
                    if (shell.room_id) {
                        this.roomShellRoots.set(shell.room_id, root);
                        if (shell.room_id === "rm_framing_wiring" && this.viewState.wallWiringMode) {
                            root.visible = false;
                        }
                    }
                    if (windowCandidates.length > 0) {
                        root.updateMatrixWorld(true);
                        for (const wc of windowCandidates) {
                            const cloned = wc.mat.clone();
                            cloned.side = THREE.DoubleSide;
                            if (Array.isArray(wc.mesh.material)) {
                                wc.mesh.material[wc.matIndex] = cloned;
                            } else {
                                wc.mesh.material = cloned;
                            }
                            const box = new THREE.Box3().setFromObject(wc.mesh);
                            const worldCenter = box.getCenter(new THREE.Vector3());
                            const matchedRoomId = this.findNearestInteriorRoomId(worldCenter);
                            if (matchedRoomId) {
                                this.windowGlassEntries.push({
                                    mat: cloned,
                                    baseColor: cloned.color.clone(),
                                    baseEmissive: cloned.emissive.clone(),
                                    baseEmissiveIntensity: cloned.emissiveIntensity,
                                    baseToneMapped: cloned.toneMapped,
                                    roomId: matchedRoomId,
                                    worldCenter,
                                    floorId,
                                });
                            }
                            this.roomShellMaterials.push({
                                mat: cloned,
                                floorId,
                                roomId: shell.room_id,
                            });
                        }
                        this.syncInteriorWindowGlow();
                    }
                } catch {
                    // skip missing/failed shell cleanly
                }
            });
        }

        for (const eq of sceneData.equipment) {
            const floorId = (eq.asset.room_id && roomFloorById.get(eq.asset.room_id)) || "fl_main";
            const bucket = this.ensureFloorBucket(floorId);
            const holder = new THREE.Group();
            holder.name = `asset:${eq.asset.id}`;
            const [px, py, pz] = buildingZUpToGltf(eq.model.center_x, eq.model.center_y, eq.model.center_z);
            holder.position.set(px, py, pz);
            holder.rotation.set(
                ((eq.model.pitch_deg ?? 0) * Math.PI) / 180,
                ((eq.model.yaw_deg ?? 0) * Math.PI) / 180,
                ((eq.model.roll_deg ?? 0) * Math.PI) / 180,
            );
            holder.userData.twinAssetId = eq.asset.id;
            holder.visible = !this.viewState.hiddenAssetIds?.has(eq.asset.id);
            holder.updateMatrix();
            holder.matrixAutoUpdate = false;
            bucket.equipmentGroup.add(holder);
            this.equipmentRoots.set(eq.asset.id, { group: holder, floorId });

            const maxDim = Math.max(eq.model.size_x || 0, eq.model.size_y || 0, eq.model.size_z || 0);
            const shouldCastShadow = maxDim >= 0.35 || floorId === "fl_exterior" || floorId === "fl_site";

            const addFallbackBox = () => {
                const geom = new THREE.BoxGeometry(
                    Math.max(0.15, eq.model.size_x || 0.4),
                    Math.max(0.15, eq.model.size_z || 0.4),
                    Math.max(0.15, eq.model.size_y || 0.4),
                );
                const mat = new THREE.MeshStandardMaterial({
                    color: 0x64748b,
                    roughness: 0.55,
                    metalness: 0.25,
                });
                const box = new THREE.Mesh(geom, mat);
                box.castShadow = shouldCastShadow;
                box.receiveShadow = true;
                box.userData.twinAssetId = eq.asset.id;
                box.updateMatrix();
                box.matrixAutoUpdate = false;
                holder.add(box);
            };

            const rawGlb = eq.model.glb_url ?? eq.model.glb_relative_path;
            if (!rawGlb) {
                addFallbackBox();
                continue;
            }

            const url = resolveTwinAssetUrl(rawGlb, sceneData.release_id);
            enqueueFloorTask(floorId, async () => {
                try {
                    const gltf = await parseCachedGlb(url);
                    if (this.disposed) {
                        disposeObject3D(gltf.scene);
                        return;
                    }
                    const isExteriorEq = floorId === "fl_site" || floorId === "fl_exterior";
                    gltf.scene.traverse((obj) => {
                        obj.userData.twinAssetId = eq.asset.id;
                        if (obj instanceof THREE.Mesh) {
                            obj.castShadow = shouldCastShadow;
                            obj.receiveShadow = true;
                            if (isExteriorEq) {
                                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                                for (const m of mats) {
                                    if (m instanceof THREE.MeshStandardMaterial) {
                                        attachExteriorWeatherShader(m, this.weatherRig.surfaceUniforms);
                                    }
                                }
                            }
                        }
                        obj.updateMatrix();
                        obj.matrixAutoUpdate = false;
                    });
                    holder.add(gltf.scene);

                    // Register `.stwin` 4-season botanical tree rig (`rig_target: "seasonal_foliage"`)
                    if (eq.asset.specs_json) {
                        try {
                            const specs = JSON.parse(eq.asset.specs_json) as Record<string, unknown>;
                            if (
                                specs.rig_target === "seasonal_foliage" &&
                                specs.seasonal_states &&
                                typeof specs.seasonal_states === "object"
                            ) {
                                this.registerSeasonalFoliageRig(
                                    eq.asset.id,
                                    gltf.scene,
                                    {
                                        trunkMesh:
                                            typeof specs.trunk_mesh === "string" && specs.trunk_mesh
                                                ? specs.trunk_mesh
                                                : "TreeTrunk",
                                        foliageMeshPrefix:
                                            typeof specs.foliage_mesh_prefix === "string" &&
                                            specs.foliage_mesh_prefix
                                                ? specs.foliage_mesh_prefix
                                                : "TreeFoliage",
                                        states: specs.seasonal_states as Partial<
                                            Record<TwinSeason, SeasonalFoliageStateSpec>
                                        >,
                                    },
                                    isExteriorEq,
                                );
                            }
                        } catch {
                            // ignore non-JSON specs
                        }
                    }

                    if (this.viewState.selectedAssetId === eq.asset.id) {
                        this.applySelectionHighlight(
                            eq.asset.id,
                            this.viewState.selectedPlacedAssetId ?? null,
                        );
                    }
                } catch {
                    if (!this.disposed) addFallbackBox();
                }
            });
        }

        if (this.floorLoadTasks.size === 0) {
            this.meshesReady = true;
            this.callbacks.onLoadProgress?.(1, 1);
            this.scheduleRender(true);
        }
    }

    private desiredImmediateFloors(): string[] {
        const { activeFloor, wallsCutaway, selectedAssetId, xrayMode } = this.viewState;
        const floors = new Set<string>();
        const interiorFloors = this.sceneData.floors.map((f) => f.id).filter((id) => isInteriorFloorId(id));
        if (xrayMode && xrayMode !== "off") {
            floors.add("fl_site");
            floors.add("fl_exterior");
            for (const fl of interiorFloors) floors.add(fl);
        } else if (activeFloor === "all") {
            if (wallsCutaway) {
                floors.add("fl_site");
                for (const fl of interiorFloors) floors.add(fl);
            } else {
                // Stream exterior, site, AND interior floors together so see-through windows immediately reveal
                // interior rooms & seasonal props in All view!
                floors.add("fl_site");
                floors.add("fl_exterior");
                for (const fl of interiorFloors) floors.add(fl);
            }
        } else if (activeFloor === "fl_exterior") {
            floors.add("fl_site");
            floors.add("fl_exterior");
            floors.add("fl_framing");
        } else if (activeFloor === "fl_framing") {
            floors.add("fl_site");
            floors.add("fl_framing");
        } else {
            floors.add(activeFloor);
        }
        if (selectedAssetId) {
            const eq = this.equipmentRoots.get(selectedAssetId);
            if (eq) floors.add(eq.floorId);
        }
        return Array.from(floors);
    }

    private ensureFloorsLoadedForView(): void {
        const wanted = this.desiredImmediateFloors();
        let startedAny = false;
        for (const floorId of wanted) {
            if (this.floorLoadState.get(floorId) === "idle") {
                startedAny = true;
                void this.loadFloorBucket(floorId, 6, true);
            }
        }
        if (!startedAny) {
            const allImmediateDone = wanted.every(
                (f) => !this.floorLoadTasks.has(f) || this.floorLoadState.get(f) === "done",
            );
            if (allImmediateDone && !this.meshesReady) {
                this.meshesReady = true;
                this.callbacks.onLoadProgress?.(
                    Math.max(1, this.visibleLoadDone),
                    Math.max(1, this.visibleLoadTotal),
                );
                this.scheduleRender(true);
            }
            if (this.visibleLoadTotal > 0 && this.visibleLoadDone >= this.visibleLoadTotal) {
                this.scheduleIdleFloorPrewarm();
            }
        }
    }

    private async loadFloorBucket(
        floorId: string,
        concurrency: number,
        trackProgress: boolean,
    ): Promise<void> {
        const state = this.floorLoadState.get(floorId);
        if (state && state !== "idle") return;
        const tasks = this.floorLoadTasks.get(floorId);
        if (!tasks || tasks.length === 0) {
            this.floorLoadState.set(floorId, "done");
            return;
        }

        this.floorLoadState.set(floorId, "loading");
        if (trackProgress) {
            this.visibleLoadTotal += tasks.length;
            this.callbacks.onLoadProgress?.(this.visibleLoadDone, this.visibleLoadTotal);
        }

        let cursor = 0;
        let completedInBucket = 0;
        const runWorker = async () => {
            while (!this.disposed && cursor < tasks.length) {
                // During background pre-warm, yield politely while the user is actively dragging/panning
                if (!trackProgress && this.isInteracting) {
                    await new Promise((r) => window.setTimeout(r, 120));
                    continue;
                }
                const idx = cursor;
                cursor += 1;
                const task = tasks[idx];
                if (task) await task();
                completedInBucket += 1;
                if (trackProgress) {
                    this.visibleLoadDone += 1;
                    if (!this.disposed) {
                        this.callbacks.onLoadProgress?.(this.visibleLoadDone, this.visibleLoadTotal);
                    }
                }
                // Only render intermediate streaming frames AFTER the initial splash has cleared;
                // during initial load, hold rendering so GLBs parse faster and the first frame is complete.
                if (
                    !this.disposed &&
                    this.meshesReady &&
                    (completedInBucket === 1 || completedInBucket % 8 === 0)
                ) {
                    this.scheduleRender(false);
                }
            }
        };

        const workerCount = Math.min(concurrency, tasks.length);
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
        if (this.disposed) return;

        this.floorLoadState.set(floorId, "done");
        this.groundYCache.clear();
        if (floorId === "fl_site") {
            this.weatherRig.snapPuddlesToTerrain((gx, gz, fy) => this.snapGroundY(gx, gz, fy));
        }

        const allImmediateDone = this.desiredImmediateFloors().every(
            (f) => !this.floorLoadTasks.has(f) || this.floorLoadState.get(f) === "done",
        );
        if (allImmediateDone) {
            this.meshesReady = true;
            this.rebuildDevicePins();
            this.syncInteriorWindowGlow();
            this.rebuildPresenceMarkers();
            this.syncXrayOverlay();
            this.applyClimateRoomTints();
            this.scheduleIdleFloorPrewarm();
        }
        this.scheduleRender(true);
    }

    private scheduleIdleFloorPrewarm(): void {
        if (this.disposed || this.idlePrewarmTimer !== null) return;
        const order = [
            "fl_main",
            "fl_ground",
            "fl_upper",
            "fl_lower",
            "fl_framing",
            "fl_exterior",
            "fl_site",
            ...this.sceneData.floors.map((f) => f.id),
        ];
        const nextFloor = order.find((f) => this.floorLoadState.get(f) === "idle");
        if (!nextFloor) return;
        this.idlePrewarmTimer = window.setTimeout(() => {
            this.idlePrewarmTimer = null;
            if (this.disposed) return;
            void this.loadFloorBucket(nextFloor, 2, false).then(() => {
                this.scheduleIdleFloorPrewarm();
            });
        }, 900);
    }

    private populateLibraryModel(
        holder: THREE.Group,
        catalogItem: TwinLibraryCatalogItem | undefined,
        libraryAssetId: string,
        isExterior: boolean,
        userDataKey: "twinPlacedAssetId" | "twinAssetId",
        userDataVal: string,
        token: number,
        isStillCurrent: () => boolean,
    ): void {
        const attachModel = (root: THREE.Object3D, normalizeBase: boolean) => {
            if (normalizeBase) {
                const box = new THREE.Box3().setFromObject(root);
                if (!box.isEmpty()) {
                    const center = new THREE.Vector3();
                    box.getCenter(center);
                    root.position.set(-center.x, -box.min.y, -center.z);
                }
            }
            root.traverse((obj) => {
                obj.userData[userDataKey] = userDataVal;
                if (obj instanceof THREE.Mesh) {
                    obj.castShadow = true;
                    obj.receiveShadow = true;
                    if (isExterior) {
                        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                        for (const m of mats) {
                            if (m instanceof THREE.MeshStandardMaterial) {
                                attachExteriorWeatherShader(m, this.weatherRig.surfaceUniforms);
                            }
                        }
                    }
                }
            });
            holder.add(root);
        };

        if (!catalogItem || catalogItem.source === "builtin" || !catalogItem.glbUrl) {
            const mesh = buildBuiltinLibraryMesh(libraryAssetId);
            attachModel(mesh, false);
            return;
        }

        const url = catalogItem.glbUrl;
        void fetchGlbArrayBuffer(url, undefined)
            .then(
                (buf) =>
                    new Promise<{ scene: THREE.Group }>((resolve, reject) => {
                        if (this.disposed || !isStillCurrent()) {
                            reject(new Error("stale"));
                            return;
                        }
                        this.libraryLoader.parse(buf.slice(0), "", resolve, reject);
                    }),
            )
            .then((gltf) => {
                if (this.disposed || !isStillCurrent()) {
                    disposeObject3D(gltf.scene);
                    return;
                }
                while (holder.children.length > 0) {
                    const ch = holder.children[0];
                    if (!ch) break;
                    holder.remove(ch);
                    disposeObject3D(ch);
                }
                attachModel(gltf.scene, true);
                if (catalogItem.seasonalFoliage) {
                    this.registerSeasonalFoliageRig(
                        `${userDataKey}:${userDataVal}`,
                        gltf.scene,
                        catalogItem.seasonalFoliage,
                        isExterior,
                    );
                }
                this.applySelectionHighlight(
                    this.viewState.selectedAssetId,
                    this.viewState.selectedPlacedAssetId ?? null,
                );
                this.scheduleRender(true);
            })
            .catch(() => {
                if (this.disposed || !isStillCurrent() || token < 0) return;
                // Fallback placeholder cube if GLB failed to fetch
                const fallback = new THREE.Mesh(
                    new THREE.BoxGeometry(0.55, 0.55, 0.55),
                    new THREE.MeshStandardMaterial({ color: 0x34d399, roughness: 0.5, metalness: 0.15 }),
                );
                fallback.position.y = 0.275;
                attachModel(fallback, false);
                this.scheduleRender(true);
            });
    }

    private syncPlacedAndSwappedAssets(): void {
        const placedList = this.viewState.placedLibraryAssets ?? [];
        const swapsMap = this.viewState.assetSwaps ?? {};
        const catalogById = this.viewState.libraryCatalogById;

        // 1. Reconcile placed library props
        const wantedPlacedIds = new Set(placedList.map((p) => p.id));
        for (const [id, entry] of this.placedLibraryRoots) {
            if (!wantedPlacedIds.has(id)) {
                this.placedLibraryGroup.remove(entry.group);
                disposeObject3D(entry.group);
                this.placedLibraryRoots.delete(id);
                this.seasonalFoliageRigs.delete(`twinPlacedAssetId:${id}`);
            }
        }

        for (const p of placedList) {
            const catalogItem = catalogById?.get(p.libraryAssetId);
            const isExterior = p.floorId === "fl_site" || p.floorId === "fl_exterior";
            const modelKey = `${p.libraryAssetId}|${catalogItem?.glbUrl ?? "builtin"}|${isExterior ? "ext" : "int"}`;
            const [gx, gy, gz] = buildingZUpToGltf(
                p.positionZUp[0],
                p.positionZUp[1],
                p.positionZUp[2] + p.zOffsetM,
            );
            const effectiveScale = Math.max(0.05, p.scale * (catalogItem?.defaultScale ?? 1.0));
            const existing = this.placedLibraryRoots.get(p.id);
            if (existing && existing.modelKey === modelKey) {
                existing.floorId = p.floorId;
                existing.group.position.set(gx, gy, gz);
                existing.group.rotation.y = (-p.yawDeg * Math.PI) / 180;
                existing.group.scale.setScalar(effectiveScale);
                continue;
            }
            if (existing) {
                this.placedLibraryGroup.remove(existing.group);
                disposeObject3D(existing.group);
                this.placedLibraryRoots.delete(p.id);
            }

            const holder = new THREE.Group();
            holder.name = `placed:${p.id}`;
            holder.position.set(gx, gy, gz);
            holder.rotation.y = (-p.yawDeg * Math.PI) / 180;
            holder.scale.setScalar(effectiveScale);
            holder.userData.twinPlacedAssetId = p.id;
            this.placedLibraryGroup.add(holder);

            const token = ++this.libraryLoadToken;
            const entry = { group: holder, floorId: p.floorId, modelKey, token };
            this.placedLibraryRoots.set(p.id, entry);
            this.populateLibraryModel(
                holder,
                catalogItem,
                p.libraryAssetId,
                isExterior,
                "twinPlacedAssetId",
                p.id,
                token,
                () => this.placedLibraryRoots.get(p.id)?.token === token,
            );
        }

        // 2. Reconcile in-place equipment swaps
        const wantedSwapIds = new Set(Object.keys(swapsMap));
        for (const [assetId, entry] of this.swappedRoots) {
            if (!wantedSwapIds.has(assetId)) {
                this.swappedLibraryGroup.remove(entry.group);
                disposeObject3D(entry.group);
                this.swappedRoots.delete(assetId);
                this.seasonalFoliageRigs.delete(`twinAssetId:${assetId}`);
            }
        }

        for (const [assetId, swap] of Object.entries(swapsMap)) {
            const eq = this.sceneData.equipment.find((e) => e.asset.id === assetId);
            const eqRoot = this.equipmentRoots.get(assetId);
            if (!eq || !eqRoot) continue;

            const catalogItem = catalogById?.get(swap.libraryAssetId);
            const floorId = eqRoot.floorId;
            const isExterior = floorId === "fl_site" || floorId === "fl_exterior";
            const modelKey = `${swap.libraryAssetId}|${catalogItem?.glbUrl ?? "builtin"}|${isExterior ? "ext" : "int"}`;
            const baseZ = eq.model.center_z - (eq.model.size_z || 0) * 0.5 + swap.zOffsetM;
            const [gx, gy, gz] = buildingZUpToGltf(eq.model.center_x, eq.model.center_y, baseZ);
            const yawRad = (((eq.model.yaw_deg ?? 0) + swap.yawOffsetDeg) * Math.PI) / 180;
            const effectiveScale = Math.max(0.05, swap.scale * (catalogItem?.defaultScale ?? 1.0));

            const existing = this.swappedRoots.get(assetId);
            if (existing && existing.modelKey === modelKey) {
                existing.group.position.set(gx, gy, gz);
                existing.group.rotation.y = yawRad;
                existing.group.scale.setScalar(effectiveScale);
                continue;
            }
            if (existing) {
                this.swappedLibraryGroup.remove(existing.group);
                disposeObject3D(existing.group);
                this.swappedRoots.delete(assetId);
            }

            const holder = new THREE.Group();
            holder.name = `swap:${assetId}`;
            holder.position.set(gx, gy, gz);
            holder.rotation.y = yawRad;
            holder.scale.setScalar(effectiveScale);
            holder.userData.twinAssetId = assetId;
            this.swappedLibraryGroup.add(holder);

            const token = ++this.libraryLoadToken;
            this.swappedRoots.set(assetId, { group: holder, floorId, modelKey, token });
            this.populateLibraryModel(
                holder,
                catalogItem,
                swap.libraryAssetId,
                isExterior,
                "twinAssetId",
                assetId,
                token,
                () => this.swappedRoots.get(assetId)?.token === token,
            );
        }
    }

    private applyVisibility(): void {
        const { activeFloor, wallsCutaway, wiresEnabled, visibleWireDomains, hiddenAssetIds, xrayMode } =
            this.viewState;
        const isXray = Boolean(xrayMode && xrayMode !== "off");
        for (const [floorId, bucket] of this.floorBuckets) {
            const visible = isXray
                ? floorId !== "fl_framing"
                : isFloorVisible(floorId, activeFloor, wallsCutaway);
            bucket.roomsGroup.visible = visible;
            bucket.equipmentGroup.visible = visible;
        }
        for (const [assetId, entry] of this.equipmentRoots) {
            const isSwapped = this.swappedRoots.has(assetId);
            entry.group.visible = !isSwapped && !hiddenAssetIds?.has(assetId);
        }
        for (const [assetId, entry] of this.swappedRoots) {
            entry.group.visible =
                !hiddenAssetIds?.has(assetId) && isFloorVisible(entry.floorId, activeFloor, wallsCutaway);
        }
        for (const [placedId, entry] of this.placedLibraryRoots) {
            entry.group.visible =
                !hiddenAssetIds?.has(placedId) && isFloorVisible(entry.floorId, activeFloor, wallsCutaway);
        }

        // Hide baked static rough-in wiring (`rm_framing_wiring`) while Wire Edit Mode is active
        // so redrawn editable wires never visually clash with baked reference Romex (keeping `rm_framing_mep` visible!)
        const framingWiringShell = this.roomShellRoots.get("rm_framing_wiring");
        if (framingWiringShell) {
            framingWiringShell.visible = !this.viewState.wallWiringMode;
        }

        const hasUpperFloor = this.sceneData.floors.some((f) => f.id === "fl_upper");
        this.cutPlane.constant = cutawayHeightForFloor(activeFloor, hasUpperFloor);
        for (const { mat, floorId } of this.roomShellMaterials) {
            const shouldClip = wallsCutaway && isInteriorFloorId(floorId);
            const wasClipped = Boolean(mat.clippingPlanes && mat.clippingPlanes.length > 0);
            if (shouldClip !== wasClipped) {
                mat.clippingPlanes = shouldClip ? [this.cutPlane] : [];
                mat.needsUpdate = true;
            }
        }

        const siteVisible = isFloorVisible("fl_site", activeFloor, wallsCutaway);
        for (const [domain, group] of this.wireGroups) {
            if (!wiresEnabled) {
                group.visible = false;
            } else if (domain === "environmental" && !siteVisible) {
                group.visible = false;
            } else {
                group.visible = Boolean(visibleWireDomains[domain]);
            }
        }
    }

    private applyViewMode(mode: "3d" | "2d"): void {
        this.flyAnim = null;
        if (mode === "2d") {
            this.controls.object = this.orthoCam;
            this.controls.enableRotate = false;
            this.controls.screenSpacePanning = true;
            this.controls.touches = {
                ONE: THREE.TOUCH.PAN,
                TWO: THREE.TOUCH.DOLLY_PAN,
            };
            this.orthoCam.position.set(13.1, 55, -4.5);
            this.controls.target.set(13.1, 0, -4.5);
            this.orthoCam.zoom = 1.05;
            this.orthoCam.updateProjectionMatrix();
            this.controls.update();
        } else {
            this.controls.object = this.perspCam;
            this.controls.enableRotate = true;
            this.controls.screenSpacePanning = false;
            this.controls.touches = {
                ONE: THREE.TOUCH.ROTATE,
                TWO: THREE.TOUCH.DOLLY_PAN,
            };
            this.controls.update();
        }
    }

    private applySelectionHighlight(
        selectedAssetId: string | null,
        selectedPlacedAssetId: string | null = null,
    ): void {
        for (const item of this.highlightBackup) {
            item.mat.emissive.copy(item.emissive);
            item.mat.emissiveIntensity = item.intensity;
        }
        this.highlightBackup = [];

        const found = selectedAssetId
            ? (this.swappedRoots.get(selectedAssetId) ?? this.equipmentRoots.get(selectedAssetId))
            : selectedPlacedAssetId
              ? this.placedLibraryRoots.get(selectedPlacedAssetId)
              : undefined;
        if (!found) return;

        const accentCss = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
        let accentColor = new THREE.Color("#f59e0b");
        try {
            if (accentCss) accentColor = new THREE.Color(accentCss);
        } catch {
            // fallback
        }

        found.group.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                for (const m of mats) {
                    if (m instanceof THREE.MeshStandardMaterial) {
                        this.highlightBackup.push({
                            mat: m,
                            emissive: m.emissive.clone(),
                            intensity: m.emissiveIntensity,
                        });
                        m.emissive.copy(accentColor);
                        m.emissiveIntensity = 0.42;
                    }
                }
            }
        });
    }

    private readonly handleControlStart = () => {
        this.flyAnim = null;
        this.isInteracting = true;
        this.scheduleRender();
    };

    private readonly handleControlChange = () => {
        this.clampCameraBounds();
        this.scheduleRender();
    };

    private readonly handleControlEnd = () => {
        this.isInteracting = false;
        this.scheduleRender();
    };

    private readonly handleWakeInteraction = () => {
        this.scheduleRender();
    };

    private readonly handleContextLost = (e: Event) => {
        e.preventDefault();
        this.contextLost = true;
        this.rafRunning = false;
        window.cancelAnimationFrame(this.rafId);
        this.setSkyDriftActive(false);
        this.callbacks.onContextLost?.();
    };

    private readonly handleContextRestored = () => {
        this.contextLost = false;
        this.applyAtmosphere();
        this.scheduleRender(true);
    };

    private readonly handleResize = () => {
        const w = Math.max(1, this.container.clientWidth);
        const h = Math.max(1, this.container.clientHeight);
        this.viewportWidth = w;
        this.viewportHeight = h;
        const aspect = w / h;
        this.renderer.setSize(w, h, false);
        this.perspCam.aspect = aspect;
        this.perspCam.updateProjectionMatrix();
        this.orthoCam.left = -this.orthoSpan * aspect;
        this.orthoCam.right = this.orthoSpan * aspect;
        this.orthoCam.top = this.orthoSpan;
        this.orthoCam.bottom = -this.orthoSpan;
        this.orthoCam.updateProjectionMatrix();
        this.scheduleRender();
    };

    private readonly handlePointerDown = (e: PointerEvent) => {
        this.pointerDown = { x: e.clientX, y: e.clientY, active: true };

        // Wall Wiring Studio: grab an existing outlet/switch or wire waypoint to drag smoothly along the wall grid!
        if (this.viewState.wallWiringMode && this.viewState.selectedWall) {
            const wall = this.viewState.selectedWall;
            const rect = this.renderer.domElement.getBoundingClientRect();
            const ndc = new THREE.Vector2(
                ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
                -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
            );
            const activeCam = this.viewState.viewMode === "2d" ? this.orthoCam : this.perspCam;
            this.raycaster.setFromCamera(ndc, activeCam);

            // 1. Check draggable wire waypoint handles first
            const wpHits = this.raycaster.intersectObjects([this.customWiresGroup], true);
            for (const hit of wpHits) {
                const runId = hit.object.userData.twinWireRunId;
                const wpIdx = hit.object.userData.twinWireWaypointIdx;
                if (typeof runId === "string" && typeof wpIdx === "number") {
                    const uv = this.raycastWallPlane(e.clientX, e.clientY, wall);
                    if (uv) {
                        this.wallDragState = {
                            kind: "waypoint",
                            wireRunId: runId,
                            waypointIndex: wpIdx,
                            object: hit.object,
                            wall,
                            lastU: uv[0],
                            lastV: uv[1],
                            moved: false,
                        };
                        this.controls.enabled = false;
                        this.scheduleRender();
                        return;
                    }
                }
            }

            // 2. Check outlets & switches on the active wall
            const fxHits = this.raycaster.intersectObjects([this.wallFixturesGroup], true);
            for (const hit of fxHits) {
                let cur: THREE.Object3D | null = hit.object;
                while (cur) {
                    if (
                        typeof cur.userData.twinWallFixtureId === "string" &&
                        cur.userData.twinWallId === wall.id
                    ) {
                        const uv = this.raycastWallPlane(e.clientX, e.clientY, wall);
                        if (uv) {
                            this.wallDragState = {
                                kind: "fixture",
                                fixtureId: cur.userData.twinWallFixtureId,
                                object: cur,
                                wall,
                                lastU: uv[0],
                                lastV: uv[1],
                                moved: false,
                            };
                            this.controls.enabled = false;
                            this.scheduleRender();
                            return;
                        }
                    }
                    cur = cur.parent;
                }
            }
        }

        this.scheduleRender();
    };

    private readonly handlePointerMove = (e: PointerEvent) => {
        if (!this.wallDragState) return;
        const drag = this.wallDragState;
        const uv = this.raycastWallPlane(e.clientX, e.clientY, drag.wall);
        if (!uv) return;
        const gridMode = this.viewState.wallGridMode ?? "stud_16in";
        const snapped = snapToWallGrid(uv[0], uv[1], drag.wall, gridMode, drag.kind === "fixture");
        if (Math.abs(snapped.uM - drag.lastU) > 0.005 || Math.abs(snapped.vM - drag.lastV) > 0.005) {
            drag.moved = true;
            drag.lastU = snapped.uM;
            drag.lastV = snapped.vM;
            const worldZUp = wallUvToWorldZUp(
                drag.wall,
                snapped.uM,
                snapped.vM,
                drag.kind === "waypoint" ? 0.03 : 0.02,
            );
            const [gx, gy, gz] = buildingZUpToGltf(worldZUp[0], worldZUp[1], worldZUp[2]);
            drag.object.position.set(gx, gy, gz);
            this.scheduleRender();
        }
    };

    private readonly handlePointerUp = (e: PointerEvent) => {
        if (this.wallDragState) {
            const drag = this.wallDragState;
            this.wallDragState = null;
            this.pointerDown.active = false;
            this.controls.enabled = true;
            if (drag.kind === "fixture") {
                this.callbacks.onSelectWallFixture?.(drag.fixtureId);
                if (drag.moved) {
                    this.callbacks.onMoveWallFixture?.(drag.fixtureId, drag.lastU, drag.lastV);
                }
            } else if (drag.kind === "waypoint" && drag.moved) {
                this.callbacks.onMoveWireWaypoint?.(
                    drag.wireRunId,
                    drag.waypointIndex,
                    drag.lastU,
                    drag.lastV,
                );
            }
            this.scheduleRender();
            return;
        }

        if (!this.pointerDown.active) return;
        this.pointerDown.active = false;
        if (this.gizmoDragging || performance.now() - this.gizmoJustReleasedAt < 180) return;
        const dist = Math.hypot(e.clientX - this.pointerDown.x, e.clientY - this.pointerDown.y);
        const maxTapDist = e.pointerType === "touch" ? 14 : 6;
        if (dist > maxTapDist) return;

        const rect = this.renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
            -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
        );
        const activeCam = this.viewState.viewMode === "2d" ? this.orthoCam : this.perspCam;
        this.raycaster.setFromCamera(ndc, activeCam);

        // Wall Wiring Studio click handling: drop a new outlet/switch on the active wall grid, or pick a wall!
        if (this.viewState.wallWiringMode) {
            if (this.viewState.selectedWall && this.callbacks.onDropWallFixture) {
                const wall = this.viewState.selectedWall;
                const uv = this.raycastWallPlane(e.clientX, e.clientY, wall);
                if (
                    uv &&
                    uv[0] >= -0.05 &&
                    uv[0] <= wall.widthM + 0.05 &&
                    uv[1] >= -0.05 &&
                    uv[1] <= wall.heightM + 0.05
                ) {
                    const snapped = snapToWallGrid(
                        uv[0],
                        uv[1],
                        wall,
                        this.viewState.wallGridMode ?? "stud_16in",
                        true,
                    );
                    this.callbacks.onDropWallFixture(wall, snapped.uM, snapped.vM);
                    return;
                }
            }
            if (this.callbacks.onSelectWall && this.viewState.allInteriorWalls?.length) {
                const surfaces: THREE.Object3D[] = [];
                for (const [floorId, bucket] of this.floorBuckets) {
                    if (
                        floorId !== "fl_site" &&
                        floorId !== "fl_exterior" &&
                        floorId !== "fl_framing" &&
                        isFloorVisible(floorId, this.viewState.activeFloor, this.viewState.wallsCutaway)
                    ) {
                        surfaces.push(bucket.roomsGroup);
                    }
                }
                const hits = this.raycaster.intersectObjects(surfaces, true);
                const firstHit = hits[0];
                if (firstHit) {
                    const ptZUp = gltfToBuildingZUp(firstHit.point.x, firstHit.point.y, firstHit.point.z);
                    let normalZUp: [number, number, number] | null = null;
                    if (firstHit.face) {
                        const nm = new THREE.Matrix3().getNormalMatrix(firstHit.object.matrixWorld);
                        const wn = firstHit.face.normal.clone().applyMatrix3(nm).normalize();
                        normalZUp = gltfToBuildingZUp(wn.x, wn.y, wn.z);
                    }
                    const picked = pickWallFromClick(
                        ptZUp,
                        normalZUp,
                        this.viewState.allInteriorWalls,
                        this.viewState.activeFloor,
                    );
                    if (picked) {
                        this.callbacks.onSelectWall(picked);
                        return;
                    }
                }
            }
            return;
        }

        // Ground calibration landmark pick mode (4-point visual calibration, no AprilTags!)
        if (this.viewState.calibrationPickMode && this.callbacks.onCalibrationPickPoint) {
            const surfaces: THREE.Object3D[] = [];
            for (const [floorId, bucket] of this.floorBuckets) {
                if (isFloorVisible(floorId, this.viewState.activeFloor, this.viewState.wallsCutaway)) {
                    surfaces.push(bucket.roomsGroup, bucket.equipmentGroup);
                }
            }
            const hits = this.raycaster.intersectObjects(surfaces, true);
            const firstHit = hits[0];
            if (firstHit) {
                const posZUp = gltfToBuildingZUp(firstHit.point.x, firstHit.point.y, firstHit.point.z);
                this.callbacks.onCalibrationPickPoint(posZUp);
            }
            return;
        }

        // Placement mode: raycast against visible rooms/exterior/site surfaces to drop a live device pin
        if (this.viewState.placementMode && this.callbacks.onPlaceAtPoint) {
            const surfaces: THREE.Object3D[] = [];
            for (const [floorId, bucket] of this.floorBuckets) {
                if (isFloorVisible(floorId, this.viewState.activeFloor, this.viewState.wallsCutaway)) {
                    surfaces.push(bucket.roomsGroup, bucket.equipmentGroup);
                }
            }
            const hits = this.raycaster.intersectObjects(surfaces, true);
            const firstHit = hits[0];
            if (firstHit) {
                const worldPt = firstHit.point.clone();
                let autoYawDeg = 180;
                if (firstHit.face) {
                    const normalMatrix = new THREE.Matrix3().getNormalMatrix(firstHit.object.matrixWorld);
                    const worldNormal = firstHit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
                    worldPt.addScaledVector(worldNormal, 0.08);
                    const horizLen = Math.hypot(worldNormal.x, worldNormal.z);
                    if (horizLen > 0.25) {
                        const rawDeg = (Math.atan2(worldNormal.x, -worldNormal.z) * 180) / Math.PI;
                        autoYawDeg = Math.round(((rawDeg % 360) + 360) % 360);
                    }
                }
                // Infer floor bucket AND detect if user tapped directly on an existing 3D equipment model
                let inferredFloor =
                    this.viewState.activeFloor !== "all" ? this.viewState.activeFloor : "fl_exterior";
                let hitAssetId: string | undefined;
                let cur: THREE.Object3D | null = firstHit.object;
                while (cur) {
                    if (!hitAssetId && typeof cur.userData.twinAssetId === "string") {
                        hitAssetId = cur.userData.twinAssetId;
                    }
                    if (cur.name.startsWith("rooms:")) {
                        inferredFloor = cur.name.slice(6);
                        break;
                    }
                    if (cur.name.startsWith("equip:")) {
                        inferredFloor = cur.name.slice(6);
                        break;
                    }
                    cur = cur.parent;
                }
                const posZUp = gltfToBuildingZUp(worldPt.x, worldPt.y, worldPt.z);
                this.callbacks.onPlaceAtPoint(posZUp, autoYawDeg, inferredFloor, hitAssetId);
            }
            return;
        }

        // 1. Check 3D X-Ray beacons, live flights, presence beacons & pinned live devices / cameras first
        const pinHits = this.raycaster.intersectObjects(
            [this.xrayGroup, this.flightsRig.group, this.presenceGroup, this.devicePinsGroup],
            true,
        );
        for (const hit of pinHits) {
            let cur: THREE.Object3D | null = hit.object;
            while (cur) {
                if (typeof cur.userData.twinXrayMarkerId === "string") {
                    this.callbacks.onSelectXrayMarker?.(cur.userData.twinXrayMarkerId);
                    return;
                }
                if (typeof cur.userData.twinFlightHex === "string") {
                    this.callbacks.onSelectFlight?.(cur.userData.twinFlightHex);
                    return;
                }
                if (typeof cur.userData.twinPinResourceId === "string") {
                    this.callbacks.onSelectPin?.(cur.userData.twinPinResourceId);
                    return;
                }
                cur = cur.parent;
            }
        }

        // 2. Check placed library props, swapped models & 3D Twin equipment meshes
        const placedHits = this.raycaster.intersectObjects([this.placedLibraryGroup], true);
        for (const hit of placedHits) {
            let cur: THREE.Object3D | null = hit.object;
            while (cur) {
                if (typeof cur.userData.twinPlacedAssetId === "string") {
                    this.callbacks.onSelectPlacedAsset?.(cur.userData.twinPlacedAssetId);
                    return;
                }
                cur = cur.parent;
            }
        }

        const pickables: THREE.Object3D[] = [this.swappedLibraryGroup];
        for (const [floorId, bucket] of this.floorBuckets) {
            if (isFloorVisible(floorId, this.viewState.activeFloor, this.viewState.wallsCutaway)) {
                pickables.push(bucket.equipmentGroup);
            }
        }
        const hits = this.raycaster.intersectObjects(pickables, true);
        for (const hit of hits) {
            let cur: THREE.Object3D | null = hit.object;
            while (cur) {
                if (typeof cur.userData.twinAssetId === "string") {
                    this.callbacks.onSelectAsset(cur.userData.twinAssetId);
                    return;
                }
                cur = cur.parent;
            }
        }
        // 3. Check clickable interior room shells so tapping a room centers the camera there
        if (this.callbacks.onSelectRoom) {
            const roomPickables: THREE.Object3D[] = [];
            for (const [floorId, bucket] of this.floorBuckets) {
                if (
                    floorId !== "fl_site" &&
                    floorId !== "fl_exterior" &&
                    floorId !== "fl_framing" &&
                    isFloorVisible(floorId, this.viewState.activeFloor, this.viewState.wallsCutaway)
                ) {
                    roomPickables.push(bucket.roomsGroup);
                }
            }
            const roomHits = this.raycaster.intersectObjects(roomPickables, true);
            for (const hit of roomHits) {
                let cur: THREE.Object3D | null = hit.object;
                while (cur) {
                    if (typeof cur.userData.twinRoomId === "string") {
                        this.callbacks.onSelectRoom(cur.userData.twinRoomId);
                        return;
                    }
                    cur = cur.parent;
                }
            }
        }

        this.callbacks.onSelectAsset(null);
        this.callbacks.onSelectPin?.(null);
        this.callbacks.onSelectPlacedAsset?.(null);
    };

    private readonly animate = (now: number) => {
        if (this.disposed || this.contextLost) {
            this.rafRunning = false;
            return;
        }

        const st = this.viewState;
        const activeCam = st.viewMode === "2d" ? this.orthoCam : this.perspCam;

        let animating = false;
        if (this.flyAnim && st.viewMode === "3d") {
            animating = true;
            const t = Math.min(1, (now - this.flyAnim.startedAt) / this.flyAnim.durationMs);
            const ease = 1 - Math.pow(1 - t, 3);
            this.perspCam.position.lerpVectors(this.flyAnim.startPos, this.flyAnim.endPos, ease);
            this.controls.target.lerpVectors(this.flyAnim.startTarget, this.flyAnim.endTarget, ease);
            if (t >= 1) this.flyAnim = null;
        }

        // Animate pulsing radar ripple rings & holographic ghost animations ONLY while active detections or X-Ray beacons exist
        if (
            this.presenceRipples.length > 0 ||
            this.presenceGhostUniforms.length > 0 ||
            this.presenceGhostAnimators.length > 0 ||
            this.xrayPulseRings.length > 0
        ) {
            animating = true;
            const cycleMs = 1900;
            const timeSec = now * 0.001;
            for (const g of this.presenceGhostUniforms) {
                g.uTime.value = timeSec;
            }
            for (const anim of this.presenceGhostAnimators) {
                if (anim.spawnedAtMs === 0) {
                    anim.spawnedAtMs = now;
                    this.presenceSpawnedAtMs.set(anim.detId, now);
                }
                anim.update(timeSec, Math.max(0, (now - anim.spawnedAtMs) * 0.001));
            }
            for (const r of this.presenceRipples) {
                const phase = (now / cycleMs + r.phaseOffset) % 1;
                const scale = 0.85 + phase * 2.1;
                r.ring.scale.set(scale, scale, 1);
                r.mat.opacity = Math.max(0, (1 - phase) * 0.72);
            }
            for (const xr of this.xrayPulseRings) {
                const phase = (now / 1700 + xr.phaseOffset) % 1;
                const scale = 0.8 + phase * 1.9;
                xr.ring.scale.set(scale, scale, 1);
                xr.mat.opacity = Math.max(0, (1 - phase) * 0.82);
            }
        }

        // Smooth 3D precipitation (rain streaks, snowflakes, puddle splashes) & subtle storm lightning
        if (this.weatherRig.hasActiveAnimation) {
            animating = true;
            const lightning = this.weatherRig.updateFrame(now);
            this.rimLight.intensity = this.baseRimIntensity + lightning * 2.8;
        } else {
            this.rimLight.intensity = this.baseRimIntensity;
        }

        // Smooth 60fps 3D Seasonal Events & Santa Tracker choreography (zero React re-renders during playback!)
        if (this.eventsRig.hasActiveEvent && st.activeSeasonalEvent) {
            animating = true;
            if (st.seasonalEventPlaying) {
                if (this.eventLastFrameNowMs > 0) {
                    const dtSec = Math.min(0.1, Math.max(0, (now - this.eventLastFrameNowMs) * 0.001));
                    const dur = Math.max(1, st.activeSeasonalEvent.duration_s);
                    this.eventPlayTimeSec += dtSec;
                    const shouldLoop =
                        st.seasonalEventLoop !== false && st.activeSeasonalEvent.loopable !== false;
                    if (this.eventPlayTimeSec >= dur) {
                        if (shouldLoop) {
                            this.eventPlayTimeSec = this.eventPlayTimeSec % dur;
                        } else {
                            this.eventPlayTimeSec = dur;
                            if (!this.eventFinishedEmitted) {
                                this.eventFinishedEmitted = true;
                                this.callbacks.onSeasonalEventFinished?.();
                            }
                        }
                    }
                }
                this.eventLastFrameNowMs = now;
            } else {
                this.eventLastFrameNowMs = 0;
            }
            this.eventsRig.updateAtTime(this.eventPlayTimeSec, now * 0.001);
        } else {
            this.eventLastFrameNowMs = 0;
        }

        // Smooth dead-reckoning & aviation strobes for live nearby flights
        if (this.flightsRig.hasFlights) {
            this.flightsRig.updateFrame(now);
        }

        this.controls.update();
        this.clampCameraBounds();

        const camMoved =
            this.prevCamPos.distanceToSquared(activeCam.position) > 1e-8 ||
            this.prevTarget.distanceToSquared(this.controls.target) > 1e-8;
        this.prevCamPos.copy(activeCam.position);
        this.prevTarget.copy(this.controls.target);

        if (this.needsRender || animating || camMoved || this.shadowDirty) {
            if (this.shadowDirty) {
                this.renderer.shadowMap.needsUpdate = true;
                this.shadowDirty = false;
            }
            this.skyRig.updateFrame(activeCam, now);
            this.renderer.render(this.scene, activeCam);
            this.postRenderCaptureSink?.(this.renderer.domElement);
            this.projectLabels(activeCam);
            this.needsRender = false;
            this.settleFrames = 0;

            if (
                this.meshesReady &&
                animating &&
                this.callbacks.onMeasuredFps &&
                document.visibilityState === "visible"
            ) {
                if (this.fpsLastFrameMs > 0) {
                    const dt = now - this.fpsLastFrameMs;
                    if (dt > 0 && dt < 250) {
                        this.fpsSampleCount += 1;
                        this.fpsElapsedMs += dt;
                        if (this.fpsSampleCount >= 30 && this.fpsElapsedMs >= 1500) {
                            const measured = Math.round((this.fpsSampleCount * 1000) / this.fpsElapsedMs);
                            this.fpsSampleCount = 0;
                            this.fpsElapsedMs = 0;
                            this.callbacks.onMeasuredFps(measured);
                        }
                    } else {
                        // Ignore idle/tab-switch gaps so paused RAF never produces fake low-FPS spikes
                        this.fpsSampleCount = 0;
                        this.fpsElapsedMs = 0;
                    }
                }
                this.fpsLastFrameMs = now;
            } else {
                this.fpsSampleCount = 0;
                this.fpsElapsedMs = 0;
                this.fpsLastFrameMs = 0;
            }

            if (!this.firstFrameEmitted && this.meshesReady) {
                this.firstFrameEmitted = true;
                this.callbacks.onFirstFrame?.();
            }
            if (this.viewTransitionPending) {
                this.viewTransitionPending = false;
                this.callbacks.onViewSettled?.();
            }
        } else {
            this.settleFrames += 1;
        }

        // Keep damping smoothly until camera settles, then pause RAF completely (0% idle GPU!)
        if (animating || camMoved || this.needsRender || this.settleFrames < 2) {
            this.rafId = window.requestAnimationFrame(this.animate);
        } else {
            this.rafRunning = false;
            this.fpsSampleCount = 0;
            this.fpsElapsedMs = 0;
            this.fpsLastFrameMs = 0;
        }
    };

    private projectLabels(activeCam: THREE.Camera): void {
        const width = this.viewportWidth;
        const height = this.viewportHeight;
        if (width <= 0 || height <= 0) return;

        const st = this.viewState;
        const isMobileViewport = width < 640;
        const camDist =
            st.viewMode === "2d"
                ? 24 / Math.max(0.2, this.orthoCam.zoom)
                : this.perspCam.position.distanceTo(this.controls.target);

        const hideEl = (id: string, el: HTMLElement) => {
            if (this.labelVisibleCache.get(id) !== false) {
                el.style.display = "none";
                this.labelVisibleCache.set(id, false);
            }
        };

        const candidates: Array<{
            id: string;
            el: HTMLElement;
            x: number;
            y: number;
            w: number;
            h: number;
            priority: number;
        }> = [];

        for (const entry of st.labelMeta) {
            const el = this.labelEls.get(entry.id);
            if (!el) continue;

            let show = true;
            let priority = entry.priority;

            if (entry.kind === "pin") {
                // On compact phones, curated views live cleanly in the bottom thumb bar so they don't cover the 3D house
                show = st.showViewsPins && st.viewMode === "3d" && !isMobileViewport;
            } else if (entry.kind === "xray") {
                show = Boolean(st.xrayMode && st.xrayMode !== "off");
                priority = 165;
            } else if (entry.kind === "presence") {
                show = true;
                priority = 160;
            } else if (entry.kind === "flight") {
                show =
                    Boolean(st.showFlights) &&
                    st.viewMode === "3d" &&
                    (st.activeFloor === "all" ||
                        st.activeFloor === "fl_exterior" ||
                        st.activeFloor === "fl_site" ||
                        st.activeFloor === "fl_framing");
                priority = 128;
            } else if (entry.kind === "climate") {
                show =
                    Boolean(st.showClimate) && isFloorVisible(entry.floorId, st.activeFloor, st.wallsCutaway);
                priority = 132;
            } else if (entry.kind === "device") {
                const resId = entry.id.slice(4);
                const isSelected = st.selectedPinResourceId === resId;
                show =
                    st.activeFloor === "all" ||
                    isFloorVisible(entry.floorId, st.activeFloor, st.wallsCutaway) ||
                    isSelected;
                priority = isSelected ? 140 : 108;
            } else if (entry.kind === "room") {
                const floorOk = isFloorVisible(entry.floorId, st.activeFloor, st.wallsCutaway);
                // On mobile, keep zoomed-out All/Exterior views clean by hiding interior room tags until zoomed in or isolated
                if (
                    isMobileViewport &&
                    (st.activeFloor === "all" || st.activeFloor === "fl_exterior") &&
                    camDist > 16
                ) {
                    show = false;
                } else {
                    show = floorOk;
                }
            } else if (entry.kind === "equipment") {
                const assetId = entry.id.slice(3);
                if (this.isInteracting || st.hiddenAssetIds?.has(assetId)) {
                    show = false;
                } else {
                    const isSelected = st.selectedAssetId === assetId;
                    const floorOk = isFloorVisible(entry.floorId, st.activeFloor, st.wallsCutaway);
                    if (isSelected && floorOk) {
                        show = true;
                        priority = 120;
                    } else if (floorOk && camDist < (isMobileViewport ? 8.5 : 12)) {
                        show = activeCam.position.distanceTo(entry.worldPos) < (isMobileViewport ? 10 : 14);
                    } else {
                        show = false;
                    }
                }
            }

            if (!show) {
                hideEl(entry.id, el);
                continue;
            }

            const anchorWorldPos =
                entry.kind === "presence"
                    ? (this.presenceAnchorPos.get(entry.id) ?? entry.worldPos)
                    : entry.worldPos;
            this.projVec.copy(anchorWorldPos).project(activeCam);
            if (this.projVec.z < -1 || this.projVec.z > 1) {
                hideEl(entry.id, el);
                continue;
            }

            const sx = (this.projVec.x * 0.5 + 0.5) * width;
            const sy = (-this.projVec.y * 0.5 + 0.5) * height;
            const topPad = isMobileViewport ? 62 : 56;
            const botPad = isMobileViewport ? 136 : 64;
            if (sx < 16 || sx > width - 16 || sy < topPad || sy > height - botPad) {
                hideEl(entry.id, el);
                continue;
            }

            const approxW = entry.kind === "pin" ? 96 : entry.kind === "room" ? 112 : 124;
            const approxH = entry.kind === "pin" ? 28 : 24;
            candidates.push({ id: entry.id, el, x: sx, y: sy, w: approxW, h: approxH, priority });
        }

        candidates.sort((a, b) => b.priority - a.priority);
        const occupied: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

        for (const c of candidates) {
            const isHovered = c.el.matches(":hover");
            const prevPos = this.labelScreenPosCache.get(c.id);
            // Keep hovered tags locked under the pointer so they never dodge a click!
            const targetX = isHovered && prevPos ? prevPos.x : Math.round(c.x);
            const targetY = isHovered && prevPos ? prevPos.y : Math.round(c.y);

            const x1 = targetX - c.w / 2;
            const y1 = targetY - c.h / 2;
            const x2 = targetX + c.w / 2;
            const y2 = targetY + c.h / 2;
            const overlaps =
                !isHovered && occupied.some((b) => x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1);
            if (overlaps) {
                hideEl(c.id, c.el);
            } else {
                occupied.push({ x1, y1, x2, y2 });
                if (this.labelVisibleCache.get(c.id) !== true) {
                    c.el.style.display = "inline-flex";
                    this.labelVisibleCache.set(c.id, true);
                }
                const deadzone = c.id.startsWith("pres:") ? 2 : 0;
                const movedEnough =
                    !prevPos ||
                    Math.abs(targetX - prevPos.x) >= deadzone ||
                    Math.abs(targetY - prevPos.y) >= deadzone;
                if (movedEnough) {
                    const anchorOffset = c.id.startsWith("pres:")
                        ? "translate(-50%, -100%)"
                        : "translate(-50%, -50%)";
                    const nextTransform = `translate3d(${targetX}px, ${targetY}px, 0) ${anchorOffset}`;
                    if (this.labelTransformCache.get(c.id) !== nextTransform) {
                        c.el.style.transform = nextTransform;
                        this.labelTransformCache.set(c.id, nextTransform);
                    }
                    this.labelScreenPosCache.set(c.id, { x: targetX, y: targetY });
                }
            }
        }
    }
}
