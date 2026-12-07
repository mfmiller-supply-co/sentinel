import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { gltfToBuildingZUp, type TwinDevicePin } from "./twinDevices";
import {
    WIRE_DOMAIN_META,
    buildingZUpToGltf,
    normalizeWireDomain,
    resolveTwinAssetUrl,
    type TwinSceneResponse,
    type TwinWireDomain,
} from "./twinTypes";

export interface CameraFlyCommand {
    seq: number;
    target: [number, number, number];
    position: [number, number, number];
}

export interface TwinLabelMeta {
    id: string;
    kind: "pin" | "room" | "equipment" | "device";
    floorId: string;
    worldPos: THREE.Vector3;
    priority: number;
}

export interface TwinDevicePinRenderItem {
    pin: TwinDevicePin;
    accentHex: string;
    isCamera: boolean;
}

export interface TwinEngineViewState {
    activeFloor: string;
    viewMode: "3d" | "2d";
    wallsCutaway: boolean;
    wiresEnabled: boolean;
    visibleWireDomains: Record<TwinWireDomain, boolean>;
    showViewsPins: boolean;
    showCameraFovs: boolean;
    placementMode: boolean;
    selectedAssetId: string | null;
    selectedPinResourceId: string | null;
    devicePins: ReadonlyArray<TwinDevicePinRenderItem>;
    labelMeta: TwinLabelMeta[];
}

export interface TwinEngineCallbacks {
    onSelectAsset: (assetId: string | null) => void;
    onSelectPin?: (resourceId: string | null) => void;
    onPlaceAtPoint?: (positionZUp: [number, number, number], autoYawDeg: number, floorId: string) => void;
    onLoadProgress?: (loaded: number, total: number) => void;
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
    return floorId === activeFloor;
}

function cutawayHeightForFloor(activeFloor: string): number {
    if (activeFloor === "fl_lower") return 1.35;
    if (activeFloor === "fl_main" || activeFloor === "all") return 4.45;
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
        }
    });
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

export class TwinEngine {
    private readonly container: HTMLElement;
    private readonly renderer: THREE.WebGLRenderer;
    private readonly scene: THREE.Scene;
    private readonly envTarget: THREE.WebGLRenderTarget;
    private readonly perspCam: THREE.PerspectiveCamera;
    private readonly orthoCam: THREE.OrthographicCamera;
    private readonly controls: OrbitControls;
    private readonly floorBuckets = new Map<string, FloorBucket>();
    private readonly roomShellMaterials: Array<{ mat: THREE.Material; floorId: string }> = [];
    private readonly equipmentRoots = new Map<string, { group: THREE.Object3D; floorId: string }>();
    private readonly wireGroups = new Map<TwinWireDomain, THREE.Group>();
    private readonly devicePinsGroup = new THREE.Group();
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
    private pointerDown = { x: 0, y: 0, active: false };
    private disposed = false;
    private rafId = 0;

    constructor(
        container: HTMLElement,
        sceneData: TwinSceneResponse,
        roomFloorById: Map<string, string>,
        labelsContainer: HTMLElement | null,
        initialState: TwinEngineViewState,
        callbacks: TwinEngineCallbacks,
    ) {
        this.container = container;
        this.labelsContainer = labelsContainer;
        this.viewState = initialState;
        this.callbacks = callbacks;
        this.refreshLabelElements();

        const renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: "high-performance",
            alpha: false,
        });
        this.renderer = renderer;

        const isMobile = window.innerWidth < 768;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2));
        renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.06;
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
        const hemi = new THREE.HemisphereLight(0xe0ecff, 0x3b352e, 0.95);
        hemi.position.set(0, 40, 0);
        scene.add(hemi);

        const sun = new THREE.DirectionalLight(0xfff5e4, 1.7);
        sun.position.set(28, 36, 26);
        sun.castShadow = true;
        const shadowSize = isMobile ? 2048 : 4096;
        sun.shadow.mapSize.set(shadowSize, shadowSize);
        sun.shadow.camera.near = 2;
        sun.shadow.camera.far = 120;
        sun.shadow.camera.left = -36;
        sun.shadow.camera.right = 44;
        sun.shadow.camera.top = 34;
        sun.shadow.camera.bottom = -34;
        sun.shadow.bias = -0.0004;
        sun.shadow.normalBias = 0.025;
        scene.add(sun);

        const rim = new THREE.DirectionalLight(0xcbd5ff, 0.45);
        rim.position.set(-24, 18, -28);
        scene.add(rim);

        const aspect = (container.clientWidth || 800) / Math.max(1, container.clientHeight || 600);
        const perspCam = new THREE.PerspectiveCamera(45, aspect, 0.1, 400);
        perspCam.position.set(2.5, 12.1, 21.8);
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

        const controls = new OrbitControls(perspCam, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.maxPolarAngle = Math.PI * 0.495;
        controls.minDistance = 1.1;
        controls.maxDistance = 95;
        controls.target.set(13.1, 3.2, -2.0);
        controls.update();
        controls.addEventListener("start", this.handleControlStart);
        this.controls = controls;

        for (const f of sceneData.floors) {
            this.ensureFloorBucket(f.id);
        }

        this.devicePinsGroup.name = "twin:device_pins";
        this.scene.add(this.devicePinsGroup);

        this.buildWires(sceneData);
        this.loadSceneGlbs(sceneData, roomFloorById);
        this.rebuildDevicePins();
        this.applyVisibility();

        this.themeObserver = new MutationObserver(() => {
            const nextColor = readCanvasThemeColor();
            this.scene.background = nextColor;
            if (this.scene.fog instanceof THREE.FogExp2) {
                this.scene.fog.color.copy(nextColor);
            }
        });
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme", "class", "style"],
        });

        renderer.domElement.addEventListener("pointerdown", this.handlePointerDown);
        renderer.domElement.addEventListener("pointerup", this.handlePointerUp);

        this.resizeObs = new ResizeObserver(this.handleResize);
        this.resizeObs.observe(container);

        this.rafId = window.requestAnimationFrame(this.animate);
    }

    public setCallbacks(callbacks: TwinEngineCallbacks): void {
        this.callbacks = callbacks;
    }

    public syncState(next: TwinEngineViewState): void {
        const modeChanged = next.viewMode !== this.viewState.viewMode;
        const selChanged = next.selectedAssetId !== this.viewState.selectedAssetId;
        const pinsChanged =
            next.devicePins !== this.viewState.devicePins ||
            next.selectedPinResourceId !== this.viewState.selectedPinResourceId ||
            next.showCameraFovs !== this.viewState.showCameraFovs ||
            next.activeFloor !== this.viewState.activeFloor ||
            next.wallsCutaway !== this.viewState.wallsCutaway;
        this.viewState = next;
        this.renderer.domElement.style.cursor = next.placementMode ? "crosshair" : "grab";
        this.refreshLabelElements();
        this.applyVisibility();
        if (pinsChanged) {
            this.rebuildDevicePins();
        }
        if (modeChanged) {
            this.applyViewMode(next.viewMode);
        }
        if (selChanged) {
            this.applySelectionHighlight(next.selectedAssetId);
        }
    }

    private rebuildDevicePins(): void {
        while (this.devicePinsGroup.children.length > 0) {
            const child = this.devicePinsGroup.children[0];
            if (!child) break;
            this.devicePinsGroup.remove(child);
            disposeObject3D(child);
        }

        const { devicePins, selectedPinResourceId, showCameraFovs, activeFloor, wallsCutaway } =
            this.viewState;

        for (const item of devicePins) {
            const { pin, accentHex, isCamera } = item;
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
            holder.rotation.x = (pin.pitchDeg * Math.PI) / 180;
            holder.userData.twinPinResourceId = pin.resourceId;

            // Sleek 3D pin housing (orb + camera lens barrel for cameras)
            const orbGeom = new THREE.SphereGeometry(selected ? 0.16 : 0.13, 18, 14);
            const orbMat = new THREE.MeshStandardMaterial({
                color: accentHex,
                emissive: accentHex,
                emissiveIntensity: selected ? 0.9 : 0.45,
                roughness: 0.25,
                metalness: 0.35,
            });
            const orb = new THREE.Mesh(orbGeom, orbMat);
            orb.userData.twinPinResourceId = pin.resourceId;
            holder.add(orb);

            if (isCamera) {
                const barrelGeom = new THREE.CylinderGeometry(0.065, 0.085, 0.22, 14);
                barrelGeom.rotateX(Math.PI / 2);
                const barrelMat = new THREE.MeshStandardMaterial({
                    color: 0x18181b,
                    roughness: 0.3,
                    metalness: 0.7,
                });
                const barrel = new THREE.Mesh(barrelGeom, barrelMat);
                barrel.position.set(0, 0, -0.14);
                barrel.userData.twinPinResourceId = pin.resourceId;
                holder.add(barrel);

                if (pin.showFov && (showCameraFovs || selected)) {
                    const frustum = buildCameraFovFrustum(
                        pin.hfovDeg,
                        pin.vfovDeg,
                        pin.rangeM,
                        accentHex,
                        selected,
                    );
                    holder.add(frustum);
                }
            }

            this.devicePinsGroup.add(holder);
        }
    }

    private refreshLabelElements(): void {
        this.labelEls.clear();
        if (!this.labelsContainer) return;
        const nodes = this.labelsContainer.querySelectorAll<HTMLElement>("[data-twin-label]");
        for (const el of nodes) {
            const id = el.dataset.twinLabel;
            if (id) this.labelEls.set(id, el);
        }
    }

    public flyTo(cmd: CameraFlyCommand): void {
        if (this.viewState.viewMode === "2d") {
            this.orthoCam.position.set(cmd.target[0], 55, cmd.target[2]);
            this.controls.target.set(cmd.target[0], 0, cmd.target[2]);
            this.controls.update();
            return;
        }
        this.flyAnim = {
            startPos: this.perspCam.position.clone(),
            endPos: new THREE.Vector3(...cmd.position),
            startTarget: this.controls.target.clone(),
            endTarget: new THREE.Vector3(...cmd.target),
            startedAt: performance.now(),
            durationMs: 560,
        };
    }

    public dispose(): void {
        this.disposed = true;
        window.cancelAnimationFrame(this.rafId);
        this.resizeObs.disconnect();
        this.themeObserver.disconnect();
        this.controls.removeEventListener("start", this.handleControlStart);
        this.renderer.domElement.removeEventListener("pointerdown", this.handlePointerDown);
        this.renderer.domElement.removeEventListener("pointerup", this.handlePointerUp);
        this.controls.dispose();
        disposeObject3D(this.scene);
        this.envTarget.dispose();
        this.renderer.dispose();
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
        (["electrical", "plumbing", "networking", "environmental"] as TwinWireDomain[]).forEach((domain) => {
            const g = new THREE.Group();
            g.name = `wires:${domain}`;
            g.visible = false;
            this.scene.add(g);
            this.wireGroups.set(domain, g);
        });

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
            const curve = new THREE.CatmullRomCurve3(cleanPts, false, "catmullrom", 0.15);
            const radius = domain === "environmental" ? 0.045 : 0.015;
            const segments = Math.min(96, Math.max(12, cleanPts.length * 10));
            const geom = new THREE.TubeGeometry(curve, segments, radius, 8, false);
            const mat = new THREE.MeshStandardMaterial({
                color: WIRE_DOMAIN_META[domain].colorHex,
                roughness: 0.35,
                metalness: 0.25,
                emissive: new THREE.Color(WIRE_DOMAIN_META[domain].colorHex),
                emissiveIntensity: 0.22,
            });
            const mesh = new THREE.Mesh(geom, mat);
            this.wireGroups.get(domain)?.add(mesh);
        }
    }

    private loadSceneGlbs(sceneData: TwinSceneResponse, roomFloorById: Map<string, string>): void {
        const loader = new GLTFLoader();
        loader.setWithCredentials(true);
        const total = sceneData.room_shells.length + sceneData.equipment.length;
        let loaded = 0;
        const bump = () => {
            loaded += 1;
            if (!this.disposed) this.callbacks.onLoadProgress?.(loaded, total);
        };
        if (total === 0) {
            this.callbacks.onLoadProgress?.(1, 1);
            return;
        }

        for (const shell of sceneData.room_shells) {
            const floorId = shell.floor_id ?? roomFloorById.get(shell.room_id) ?? "fl_main";
            const bucket = this.ensureFloorBucket(floorId);
            const url = resolveTwinAssetUrl(shell.glb_url, sceneData.release_id);
            loader.load(
                url,
                (gltf) => {
                    if (this.disposed) {
                        disposeObject3D(gltf.scene);
                        return;
                    }
                    const root = gltf.scene;
                    root.position.set(0, 0, 0);
                    const shouldClip =
                        this.viewState.wallsCutaway && (floorId === "fl_lower" || floorId === "fl_main");
                    root.traverse((obj) => {
                        if (obj instanceof THREE.Mesh) {
                            const isGround = obj.name === "SiteTerrain";
                            obj.castShadow = !isGround;
                            obj.receiveShadow = true;
                            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                            for (const m of mats) {
                                if (m) {
                                    m.side = THREE.DoubleSide;
                                    if (shouldClip) m.clippingPlanes = [this.cutPlane];
                                    this.roomShellMaterials.push({ mat: m, floorId });
                                }
                            }
                        }
                    });
                    bucket.roomsGroup.add(root);
                    bump();
                },
                undefined,
                () => bump(),
            );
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
            bucket.equipmentGroup.add(holder);
            this.equipmentRoots.set(eq.asset.id, { group: holder, floorId });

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
                box.castShadow = true;
                box.receiveShadow = true;
                box.userData.twinAssetId = eq.asset.id;
                holder.add(box);
            };

            const rawGlb = eq.model.glb_url ?? eq.model.glb_relative_path;
            if (!rawGlb) {
                addFallbackBox();
                bump();
                continue;
            }

            const url = resolveTwinAssetUrl(rawGlb, sceneData.release_id);
            loader.load(
                url,
                (gltf) => {
                    if (this.disposed) {
                        disposeObject3D(gltf.scene);
                        return;
                    }
                    gltf.scene.traverse((obj) => {
                        obj.userData.twinAssetId = eq.asset.id;
                        if (obj instanceof THREE.Mesh) {
                            obj.castShadow = true;
                            obj.receiveShadow = true;
                        }
                    });
                    holder.add(gltf.scene);
                    if (this.viewState.selectedAssetId === eq.asset.id) {
                        this.applySelectionHighlight(eq.asset.id);
                    }
                    bump();
                },
                undefined,
                () => {
                    if (!this.disposed) addFallbackBox();
                    bump();
                },
            );
        }
    }

    private applyVisibility(): void {
        const { activeFloor, wallsCutaway, wiresEnabled, visibleWireDomains } = this.viewState;
        for (const [floorId, bucket] of this.floorBuckets) {
            const visible = isFloorVisible(floorId, activeFloor, wallsCutaway);
            bucket.roomsGroup.visible = visible;
            bucket.equipmentGroup.visible = visible;
        }

        this.cutPlane.constant = cutawayHeightForFloor(activeFloor);
        for (const { mat, floorId } of this.roomShellMaterials) {
            const shouldClip = wallsCutaway && (floorId === "fl_lower" || floorId === "fl_main");
            mat.clippingPlanes = shouldClip ? [this.cutPlane] : [];
            mat.needsUpdate = true;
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
            this.orthoCam.position.set(13.1, 55, -4.5);
            this.controls.target.set(13.1, 0, -4.5);
            this.orthoCam.zoom = 1.05;
            this.orthoCam.updateProjectionMatrix();
            this.controls.update();
        } else {
            this.controls.object = this.perspCam;
            this.controls.enableRotate = true;
            this.controls.screenSpacePanning = false;
            this.controls.update();
        }
    }

    private applySelectionHighlight(selectedAssetId: string | null): void {
        for (const item of this.highlightBackup) {
            item.mat.emissive.copy(item.emissive);
            item.mat.emissiveIntensity = item.intensity;
        }
        this.highlightBackup = [];

        if (!selectedAssetId) return;
        const found = this.equipmentRoots.get(selectedAssetId);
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
    };

    private readonly handleResize = () => {
        const w = Math.max(1, this.container.clientWidth);
        const h = Math.max(1, this.container.clientHeight);
        const aspect = w / h;
        this.renderer.setSize(w, h, false);
        this.perspCam.aspect = aspect;
        this.perspCam.updateProjectionMatrix();
        this.orthoCam.left = -this.orthoSpan * aspect;
        this.orthoCam.right = this.orthoSpan * aspect;
        this.orthoCam.top = this.orthoSpan;
        this.orthoCam.bottom = -this.orthoSpan;
        this.orthoCam.updateProjectionMatrix();
    };

    private readonly handlePointerDown = (e: PointerEvent) => {
        this.pointerDown = { x: e.clientX, y: e.clientY, active: true };
    };

    private readonly handlePointerUp = (e: PointerEvent) => {
        if (!this.pointerDown.active) return;
        this.pointerDown.active = false;
        const dist = Math.hypot(e.clientX - this.pointerDown.x, e.clientY - this.pointerDown.y);
        if (dist > 6) return;

        const rect = this.renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
            -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
        );
        const activeCam = this.viewState.viewMode === "2d" ? this.orthoCam : this.perspCam;
        this.raycaster.setFromCamera(ndc, activeCam);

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
                // Infer floor bucket from hit ancestor name ("rooms:<floorId>" / "equip:<floorId>")
                let inferredFloor =
                    this.viewState.activeFloor !== "all" ? this.viewState.activeFloor : "fl_exterior";
                let cur: THREE.Object3D | null = firstHit.object;
                while (cur) {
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
                this.callbacks.onPlaceAtPoint(posZUp, autoYawDeg, inferredFloor);
            }
            return;
        }

        // 1. Check 3D pinned live devices / cameras first
        const pinHits = this.raycaster.intersectObjects([this.devicePinsGroup], true);
        for (const hit of pinHits) {
            let cur: THREE.Object3D | null = hit.object;
            while (cur) {
                if (typeof cur.userData.twinPinResourceId === "string") {
                    this.callbacks.onSelectPin?.(cur.userData.twinPinResourceId);
                    return;
                }
                cur = cur.parent;
            }
        }

        // 2. Check 3D Twin equipment meshes
        const pickables: THREE.Object3D[] = [];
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
        this.callbacks.onSelectAsset(null);
        this.callbacks.onSelectPin?.(null);
    };

    private readonly animate = (now: number) => {
        this.rafId = window.requestAnimationFrame(this.animate);
        const st = this.viewState;
        const activeCam = st.viewMode === "2d" ? this.orthoCam : this.perspCam;

        if (this.flyAnim && st.viewMode === "3d") {
            const t = Math.min(1, (now - this.flyAnim.startedAt) / this.flyAnim.durationMs);
            const ease = 1 - Math.pow(1 - t, 3);
            this.perspCam.position.lerpVectors(this.flyAnim.startPos, this.flyAnim.endPos, ease);
            this.controls.target.lerpVectors(this.flyAnim.startTarget, this.flyAnim.endTarget, ease);
            if (t >= 1) this.flyAnim = null;
        }

        this.controls.update();
        this.renderer.render(this.scene, activeCam);
        this.projectLabels(activeCam);
    };

    private projectLabels(activeCam: THREE.Camera): void {
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        if (width <= 0 || height <= 0) return;

        const st = this.viewState;
        const camDist =
            st.viewMode === "2d"
                ? 24 / Math.max(0.2, this.orthoCam.zoom)
                : this.perspCam.position.distanceTo(this.controls.target);

        const candidates: Array<{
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
                show = st.showViewsPins && st.viewMode === "3d";
            } else if (entry.kind === "device") {
                const resId = entry.id.slice(4);
                const isSelected = st.selectedPinResourceId === resId;
                show =
                    st.activeFloor === "all" ||
                    isFloorVisible(entry.floorId, st.activeFloor, st.wallsCutaway) ||
                    isSelected;
                priority = isSelected ? 140 : 108;
            } else if (entry.kind === "room") {
                show = isFloorVisible(entry.floorId, st.activeFloor, st.wallsCutaway);
            } else if (entry.kind === "equipment") {
                const assetId = entry.id.slice(3);
                const isSelected = st.selectedAssetId === assetId;
                const floorOk = isFloorVisible(entry.floorId, st.activeFloor, st.wallsCutaway);
                if (isSelected && floorOk) {
                    show = true;
                    priority = 120;
                } else if (floorOk && camDist < 12) {
                    show = activeCam.position.distanceTo(entry.worldPos) < 14;
                } else {
                    show = false;
                }
            }

            if (!show) {
                el.style.display = "none";
                continue;
            }

            this.projVec.copy(entry.worldPos).project(activeCam);
            if (this.projVec.z < -1 || this.projVec.z > 1) {
                el.style.display = "none";
                continue;
            }

            const sx = (this.projVec.x * 0.5 + 0.5) * width;
            const sy = (-this.projVec.y * 0.5 + 0.5) * height;
            if (sx < 16 || sx > width - 16 || sy < 56 || sy > height - 64) {
                el.style.display = "none";
                continue;
            }

            const approxW = entry.kind === "pin" ? 96 : entry.kind === "room" ? 112 : 124;
            const approxH = entry.kind === "pin" ? 28 : 24;
            candidates.push({ el, x: sx, y: sy, w: approxW, h: approxH, priority });
        }

        candidates.sort((a, b) => b.priority - a.priority);
        const occupied: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

        for (const c of candidates) {
            const x1 = c.x - c.w / 2;
            const y1 = c.y - c.h / 2;
            const x2 = c.x + c.w / 2;
            const y2 = c.y + c.h / 2;
            const overlaps = occupied.some((b) => x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1);
            if (overlaps) {
                c.el.style.display = "none";
            } else {
                occupied.push({ x1, y1, x2, y2 });
                c.el.style.display = "inline-flex";
                c.el.style.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
            }
        }
    }
}
