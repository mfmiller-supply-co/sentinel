import * as THREE from "three";
import { api } from "../../api/client";
import type { TwinCatalogPrefab, TwinLibraryAsset, TwinSeasonalFoliageState } from "./twinTypes";

export const TWIN_ASSET_LIBRARY_PREF_KEY = "twin_asset_library_state";
const LOCAL_CACHE_KEY = "sentinel.twin.asset_library.v1";

export type TwinLibraryCategory =
    | "seasonal"
    | "furniture"
    | "lighting"
    | "yard"
    | "appliance"
    | "decor"
    | "custom";

export const LIBRARY_CATEGORY_META: Record<
    TwinLibraryCategory,
    { label: string; shortLabel: string; accentHex: string }
> = {
    seasonal: { label: "Seasonal", shortLabel: "Seasonal", accentHex: "#f59e0b" },
    yard: { label: "Yard & Patio", shortLabel: "Yard", accentHex: "#22c55e" },
    furniture: { label: "Furniture", shortLabel: "Furniture", accentHex: "#a78bfa" },
    lighting: { label: "Lighting", shortLabel: "Lighting", accentHex: "#fde047" },
    appliance: { label: "Appliances", shortLabel: "Appliance", accentHex: "#38bdf8" },
    decor: { label: "Decor", shortLabel: "Decor", accentHex: "#f472b6" },
    custom: { label: "Scans & Uploads", shortLabel: "Scans", accentHex: "#34d399" },
};

export interface TwinLibraryCatalogItem {
    id: string;
    name: string;
    category: TwinLibraryCategory;
    tags: string[];
    source: "builtin" | "upload" | "ios_scan" | "nas_sync" | "stwin";
    glbUrl?: string;
    thumbnailUrl?: string | null;
    sizeBytes?: number;
    defaultScale: number;
    accentHex: string;
    summary: string;
    createdAt?: string;
    /** Optional `.stwin` 4-season botanical tree rig metadata */
    seasonalFoliage?: {
        trunkMesh: string;
        foliageMeshPrefix: string;
        states: Record<string, TwinSeasonalFoliageState>;
    };
}

export interface TwinPlacedLibraryAsset {
    id: string;
    libraryAssetId: string;
    name: string;
    /** Canonical Building Z-up meters [x=East, y=North, z=Up] */
    positionZUp: [number, number, number];
    floorId: string;
    yawDeg: number;
    scale: number;
    zOffsetM: number;
}

export interface TwinAssetSwap {
    libraryAssetId: string;
    yawOffsetDeg: number;
    scale: number;
    zOffsetM: number;
}

export interface TwinAssetLibraryState {
    version: 1;
    placed: TwinPlacedLibraryAsset[];
    /** Maps existing 3D House equipment assetId -> swapped library model config */
    swaps: Record<string, TwinAssetSwap>;
}

export const EMPTY_ASSET_LIBRARY_STATE: TwinAssetLibraryState = {
    version: 1,
    placed: [],
    swaps: {},
};

export const BUILTIN_LIBRARY_ASSETS: ReadonlyArray<TwinLibraryCatalogItem> = [
    {
        id: "builtin:pumpkin_cluster",
        name: "Pumpkin Trio",
        category: "seasonal",
        tags: ["fall", "halloween", "porch", "decor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#f97316",
        summary: "Three carved autumn pumpkins for porch steps or yard beds",
    },
    {
        id: "builtin:holiday_wreath",
        name: "Evergreen Wreath",
        category: "seasonal",
        tags: ["winter", "christmas", "door", "holiday"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#16a34a",
        summary: "Pine wreath with crimson bow for entry doors or gables",
    },
    {
        id: "builtin:christmas_tree",
        name: "Holiday Evergreen Tree",
        category: "seasonal",
        tags: ["winter", "christmas", "tree", "lights"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#10b981",
        summary: "Tiered spruce with warm star topper and ornament accents",
    },
    {
        id: "builtin:snowman",
        name: "Front-Yard Snowman",
        category: "seasonal",
        tags: ["winter", "snow", "yard"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#38bdf8",
        summary: "Classic three-tier snowman with scarf and top hat",
    },
    {
        id: "builtin:string_light_strand",
        name: "Patio String Lights",
        category: "lighting",
        tags: ["patio", "ambient", "edison", "outdoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#fbbf24",
        summary: "Warm café bulb strand across cedar posts — pairs with Ambient timers",
    },
    {
        id: "builtin:path_bollard",
        name: "Pathway Light Bollard",
        category: "lighting",
        tags: ["walkway", "landscape", "outdoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#fde047",
        summary: "Architectural bronze landscape bollard with warm lens",
    },
    {
        id: "builtin:floor_lamp",
        name: "Modern Floor Lamp",
        category: "lighting",
        tags: ["living", "lamp", "indoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#fcd34d",
        summary: "Matte black tripod lamp with warm linen drum shade",
    },
    {
        id: "builtin:adirondack_chair",
        name: "Adirondack Chair",
        category: "yard",
        tags: ["patio", "deck", "seating", "outdoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#38bdf8",
        summary: "Slatted cedar deck chair with wide armrests",
    },
    {
        id: "builtin:fire_pit",
        name: "Stone Fire Pit",
        category: "yard",
        tags: ["patio", "fire", "outdoor", "backyard"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#fb923c",
        summary: "Circular stacked-stone fire pit with glowing ember bed",
    },
    {
        id: "builtin:planter_box",
        name: "Cedar Planter Box",
        category: "yard",
        tags: ["garden", "porch", "plants", "outdoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#4ade80",
        summary: "Raised cedar trough planted with boxwood greenery",
    },
    {
        id: "builtin:bbq_grill",
        name: "Stainless Grill",
        category: "yard",
        tags: ["bbq", "deck", "kitchen", "outdoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#94a3b8",
        summary: "Four-burner brushed steel gas grill with side shelves",
    },
    {
        id: "builtin:lounge_sofa",
        name: "Modern Sofa",
        category: "furniture",
        tags: ["couch", "living", "seating", "indoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#a78bfa",
        summary: "Three-seat upholstered sofa with walnut legs",
    },
    {
        id: "builtin:dining_table",
        name: "Oak Dining Table",
        category: "furniture",
        tags: ["table", "kitchen", "dining", "indoor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#d97706",
        summary: "Solid white-oak table sized for six",
    },
    {
        id: "builtin:potted_plant",
        name: "Fiddle-Leaf Plant",
        category: "decor",
        tags: ["plant", "pot", "indoor", "decor"],
        source: "builtin",
        defaultScale: 1.0,
        accentHex: "#22c55e",
        summary: "Ceramic planter with lush indoor tree canopy",
    },
];

export function normalizeLibraryCategory(raw?: string | null): TwinLibraryCategory {
    const k = (raw ?? "").trim().toLowerCase();
    if (
        k === "seasonal" ||
        k === "furniture" ||
        k === "lighting" ||
        k === "yard" ||
        k === "appliance" ||
        k === "decor" ||
        k === "custom"
    ) {
        return k;
    }
    return "custom";
}

export function stwinCatalogIdToLibraryId(catalogId: string): string {
    return `stwin:${catalogId}`;
}

export function mergeLibraryCatalog(
    serverAssets: ReadonlyArray<TwinLibraryAsset>,
    stwinTreePrefabs: ReadonlyArray<TwinCatalogPrefab> = [],
): TwinLibraryCatalogItem[] {
    const stwinTreeItems: TwinLibraryCatalogItem[] = stwinTreePrefabs
        .filter((p) => p.category === "landscape_tree" && Boolean(p.glb_url || p.glb_relative_path))
        .map((p) => {
            const foliageType = p.foliage_type === "evergreen" ? "Evergreen" : "Deciduous";
            const stage = p.growth_stage === "sapling" ? "Sapling" : "Mature";
            const tags = ["tree", "landscape", foliageType.toLowerCase(), stage.toLowerCase()];
            if (p.species_id) tags.push(p.species_id);
            return {
                id: stwinCatalogIdToLibraryId(p.catalog_id),
                name: p.label || p.name || p.catalog_id,
                category: "yard" as const,
                tags,
                source: "stwin" as const,
                glbUrl: p.glb_url ?? p.glb_relative_path ?? undefined,
                defaultScale: 1.0,
                accentHex: p.foliage_type === "evergreen" ? "#10b981" : "#22c55e",
                summary: `${p.species || p.label || p.catalog_id} · ${stage} ${foliageType}`,
                seasonalFoliage:
                    p.rig_target === "seasonal_foliage" && p.seasonal_states
                        ? {
                              trunkMesh: p.trunk_mesh || "TreeTrunk",
                              foliageMeshPrefix: p.foliage_mesh_prefix || "TreeFoliage",
                              states: p.seasonal_states,
                          }
                        : undefined,
            };
        });

    const customItems: TwinLibraryCatalogItem[] = serverAssets.map((a) => {
        const category = normalizeLibraryCategory(a.category);
        const src: TwinLibraryCatalogItem["source"] =
            a.source === "ios_scan" || a.source === "nas_sync" || a.source === "upload" ? a.source : "upload";
        const sourceLabel =
            src === "ios_scan" ? "iOS Object Scan" : src === "nas_sync" ? "NAS 3D Library" : "Uploaded GLB";
        const kb = Math.max(1, Math.round(a.size_bytes / 1024));
        const sizeStr = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
        return {
            id: a.id,
            name: a.name,
            category,
            tags: Array.isArray(a.tags) ? a.tags : [],
            source: src,
            glbUrl: a.glb_url,
            thumbnailUrl: a.thumbnail_url ?? null,
            sizeBytes: a.size_bytes,
            defaultScale:
                typeof a.default_scale === "number" && Number.isFinite(a.default_scale)
                    ? Math.max(0.05, Math.min(10, a.default_scale))
                    : 1.0,
            accentHex: LIBRARY_CATEGORY_META[category].accentHex,
            summary: `${sourceLabel} · ${sizeStr}`,
            createdAt: a.created_at,
        };
    });
    return [...stwinTreeItems, ...customItems, ...BUILTIN_LIBRARY_ASSETS];
}

export function sanitizeAssetLibraryState(raw: unknown): TwinAssetLibraryState {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_ASSET_LIBRARY_STATE;
    const obj = raw as Record<string, unknown>;
    const placed: TwinPlacedLibraryAsset[] = [];
    if (Array.isArray(obj.placed)) {
        for (const item of obj.placed) {
            if (!item || typeof item !== "object" || Array.isArray(item)) continue;
            const r = item as Record<string, unknown>;
            if (
                typeof r.id !== "string" ||
                !r.id ||
                typeof r.libraryAssetId !== "string" ||
                !r.libraryAssetId
            ) {
                continue;
            }
            const pos = r.positionZUp;
            if (
                !Array.isArray(pos) ||
                pos.length !== 3 ||
                typeof pos[0] !== "number" ||
                typeof pos[1] !== "number" ||
                typeof pos[2] !== "number" ||
                !Number.isFinite(pos[0]) ||
                !Number.isFinite(pos[1]) ||
                !Number.isFinite(pos[2])
            ) {
                continue;
            }
            placed.push({
                id: r.id,
                libraryAssetId: r.libraryAssetId,
                name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : "Placed Asset",
                positionZUp: [pos[0], pos[1], pos[2]],
                floorId: typeof r.floorId === "string" && r.floorId ? r.floorId : "fl_site",
                yawDeg: typeof r.yawDeg === "number" && Number.isFinite(r.yawDeg) ? r.yawDeg : 0,
                scale:
                    typeof r.scale === "number" && Number.isFinite(r.scale)
                        ? Math.max(0.1, Math.min(6.0, r.scale))
                        : 1.0,
                zOffsetM:
                    typeof r.zOffsetM === "number" && Number.isFinite(r.zOffsetM)
                        ? Math.max(-4.0, Math.min(8.0, r.zOffsetM))
                        : 0,
            });
        }
    }

    const swaps: Record<string, TwinAssetSwap> = {};
    if (obj.swaps && typeof obj.swaps === "object" && !Array.isArray(obj.swaps)) {
        for (const [assetId, val] of Object.entries(obj.swaps as Record<string, unknown>)) {
            if (!assetId || !val || typeof val !== "object" || Array.isArray(val)) continue;
            const r = val as Record<string, unknown>;
            if (typeof r.libraryAssetId !== "string" || !r.libraryAssetId) continue;
            swaps[assetId] = {
                libraryAssetId: r.libraryAssetId,
                yawOffsetDeg:
                    typeof r.yawOffsetDeg === "number" && Number.isFinite(r.yawOffsetDeg)
                        ? r.yawOffsetDeg
                        : 0,
                scale:
                    typeof r.scale === "number" && Number.isFinite(r.scale)
                        ? Math.max(0.1, Math.min(6.0, r.scale))
                        : 1.0,
                zOffsetM:
                    typeof r.zOffsetM === "number" && Number.isFinite(r.zOffsetM)
                        ? Math.max(-4.0, Math.min(8.0, r.zOffsetM))
                        : 0,
            };
        }
    }

    return { version: 1, placed, swaps };
}

export async function loadTwinAssetLibraryState(): Promise<TwinAssetLibraryState> {
    try {
        const res = await api.getPreference(TWIN_ASSET_LIBRARY_PREF_KEY);
        if (res && typeof res === "object" && !Array.isArray(res)) {
            const container =
                res.value && typeof res.value === "object" && !Array.isArray(res.value) ? res.value : res;
            const clean = sanitizeAssetLibraryState(container);
            try {
                window.localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(clean));
            } catch {
                // ignore storage quota
            }
            return clean;
        }
    } catch {
        // fall through to local cache
    }
    try {
        const cached = window.localStorage.getItem(LOCAL_CACHE_KEY);
        if (cached) {
            return sanitizeAssetLibraryState(JSON.parse(cached));
        }
    } catch {
        // ignore parse errors
    }
    return EMPTY_ASSET_LIBRARY_STATE;
}

export async function saveTwinAssetLibraryState(state: TwinAssetLibraryState): Promise<void> {
    try {
        window.localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(state));
    } catch {
        // ignore storage quota
    }
    await api.putPreference(TWIN_ASSET_LIBRARY_PREF_KEY, state);
}

// ── Built-in Procedural 3D Starter Pack (Three.js Y-up meters, base at y=0) ──

function makePbr(
    color: number,
    roughness = 0.65,
    metalness = 0.08,
    emissive = 0x000000,
    emissiveIntensity = 0,
) {
    return new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness,
        emissive,
        emissiveIntensity,
    });
}

function addPart(
    parent: THREE.Group,
    geom: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    rx = 0,
    ry = 0,
    rz = 0,
): THREE.Mesh {
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(x, y, z);
    if (rx || ry || rz) mesh.rotation.set(rx, ry, rz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
}

/**
 * Builds a self-contained PBR Three.js Group for any `builtin:*` library asset.
 * Every mesh sits with its bottom flush at `y = 0` in Three.js Y-up meters.
 */
export function buildBuiltinLibraryMesh(libraryAssetId: string): THREE.Group {
    const group = new THREE.Group();
    group.name = `builtin:${libraryAssetId}`;

    switch (libraryAssetId) {
        case "builtin:pumpkin_cluster": {
            const orange1 = makePbr(0xea580c, 0.58, 0.04);
            const orange2 = makePbr(0xf97316, 0.52, 0.04);
            const cream = makePbr(0xfef3c7, 0.62, 0.03);
            const stem = makePbr(0x3f6212, 0.85, 0.02);
            const specs = [
                { x: 0, z: 0, r: 0.22, sx: 1.08, sy: 0.82, mat: orange1 },
                { x: 0.3, z: 0.12, r: 0.15, sx: 1.05, sy: 0.88, mat: orange2 },
                { x: -0.24, z: 0.16, r: 0.13, sx: 1.1, sy: 0.78, mat: cream },
            ];
            for (const s of specs) {
                const body = addPart(
                    group,
                    new THREE.SphereGeometry(s.r, 14, 12),
                    s.mat,
                    s.x,
                    s.r * s.sy,
                    s.z,
                );
                body.scale.set(s.sx, s.sy, s.sx);
                addPart(
                    group,
                    new THREE.CylinderGeometry(s.r * 0.08, s.r * 0.14, s.r * 0.38, 7),
                    stem,
                    s.x,
                    s.r * s.sy * 1.92,
                    s.z,
                    0.12,
                    0,
                    0.1,
                );
            }
            return group;
        }

        case "builtin:holiday_wreath": {
            const pine = makePbr(0x14532d, 0.82, 0.02);
            const bow = makePbr(0xdc2626, 0.45, 0.05);
            const berry = makePbr(0xef4444, 0.35, 0.08);
            const gold = makePbr(0xfbbf24, 0.32, 0.55, 0xf59e0b, 0.25);
            // Vertical torus centered at y = 0.35 so bottom sits at y = 0
            addPart(group, new THREE.TorusGeometry(0.28, 0.075, 10, 22), pine, 0, 0.35, 0);
            addPart(group, new THREE.BoxGeometry(0.16, 0.08, 0.08), bow, 0, 0.62, 0.05);
            addPart(group, new THREE.BoxGeometry(0.05, 0.16, 0.03), bow, -0.04, 0.51, 0.07, 0, 0, 0.2);
            addPart(group, new THREE.BoxGeometry(0.05, 0.16, 0.03), bow, 0.04, 0.51, 0.07, 0, 0, -0.2);
            for (let i = 0; i < 8; i++) {
                const a = (i / 8) * Math.PI * 2;
                addPart(
                    group,
                    new THREE.SphereGeometry(0.024, 8, 8),
                    i % 2 === 0 ? berry : gold,
                    Math.cos(a) * 0.28,
                    0.35 + Math.sin(a) * 0.28,
                    0.075,
                );
            }
            return group;
        }

        case "builtin:christmas_tree": {
            const trunk = makePbr(0x5c3a21, 0.9, 0.02);
            const pine = makePbr(0x166534, 0.84, 0.02);
            const star = makePbr(0xfef08a, 0.25, 0.45, 0xfbbf24, 0.85);
            const ornamentRed = makePbr(0xef4444, 0.25, 0.45);
            const ornamentGold = makePbr(0xfbbf24, 0.25, 0.65);
            addPart(group, new THREE.CylinderGeometry(0.09, 0.13, 0.32, 10), trunk, 0, 0.16, 0);
            addPart(group, new THREE.ConeGeometry(0.68, 0.82, 12), pine, 0, 0.68, 0);
            addPart(group, new THREE.ConeGeometry(0.54, 0.72, 12), pine, 0, 1.18, 0);
            addPart(group, new THREE.ConeGeometry(0.36, 0.62, 12), pine, 0, 1.62, 0);
            addPart(group, new THREE.OctahedronGeometry(0.095, 0), star, 0, 1.98, 0);
            for (let i = 0; i < 10; i++) {
                const tier = i < 5 ? 0 : 1;
                const angle = (i / 5) * Math.PI * 2 + tier * 0.6;
                const rad = tier === 0 ? 0.46 : 0.32;
                const y = tier === 0 ? 0.72 : 1.24;
                addPart(
                    group,
                    new THREE.SphereGeometry(0.036, 8, 8),
                    i % 2 === 0 ? ornamentRed : ornamentGold,
                    Math.cos(angle) * rad,
                    y,
                    Math.sin(angle) * rad,
                );
            }
            return group;
        }

        case "builtin:snowman": {
            const snow = makePbr(0xf1f5f9, 0.78, 0.02);
            const scarf = makePbr(0xdc2626, 0.75, 0.02);
            const hat = makePbr(0x1e293b, 0.72, 0.05);
            const carrot = makePbr(0xf97316, 0.6, 0.02);
            addPart(group, new THREE.SphereGeometry(0.36, 14, 12), snow, 0, 0.34, 0);
            addPart(group, new THREE.SphereGeometry(0.26, 14, 12), snow, 0, 0.84, 0);
            addPart(group, new THREE.SphereGeometry(0.18, 12, 10), snow, 0, 1.22, 0);
            addPart(group, new THREE.TorusGeometry(0.17, 0.035, 8, 16), scarf, 0, 1.05, 0, Math.PI / 2);
            addPart(group, new THREE.CylinderGeometry(0.22, 0.22, 0.03, 14), hat, 0, 1.38, 0);
            addPart(group, new THREE.CylinderGeometry(0.14, 0.15, 0.24, 14), hat, 0, 1.5, 0);
            addPart(group, new THREE.ConeGeometry(0.028, 0.16, 8), carrot, 0, 1.22, 0.22, Math.PI / 2);
            return group;
        }

        case "builtin:string_light_strand": {
            const post = makePbr(0x6b4423, 0.85, 0.04);
            const wire = makePbr(0x18181b, 0.7, 0.2);
            const bulbMat = makePbr(0xffdf99, 0.2, 0.05, 0xffbe6b, 0.9);
            const span = 2.6;
            const postH = 2.15;
            addPart(group, new THREE.CylinderGeometry(0.038, 0.045, postH, 8), post, -span / 2, postH / 2, 0);
            addPart(group, new THREE.CylinderGeometry(0.038, 0.045, postH, 8), post, span / 2, postH / 2, 0);
            const steps = 9;
            for (let i = 0; i <= steps; i++) {
                const t = i / steps;
                const x = -span / 2 + t * span;
                const sag = Math.sin(t * Math.PI) * 0.28;
                const y = postH - 0.06 - sag;
                if (i > 0 && i < steps) {
                    addPart(group, new THREE.SphereGeometry(0.035, 8, 8), bulbMat, x, y - 0.05, 0);
                }
                if (i < steps) {
                    const nt = (i + 1) / steps;
                    const nx = -span / 2 + nt * span;
                    const ny = postH - 0.06 - Math.sin(nt * Math.PI) * 0.28;
                    const segLen = Math.hypot(nx - x, ny - y);
                    const angle = Math.atan2(ny - y, nx - x);
                    addPart(
                        group,
                        new THREE.BoxGeometry(segLen, 0.012, 0.012),
                        wire,
                        (x + nx) / 2,
                        (y + ny) / 2,
                        0,
                        0,
                        0,
                        angle,
                    );
                }
            }
            return group;
        }

        case "builtin:path_bollard": {
            const bronze = makePbr(0x3f332c, 0.45, 0.65);
            const lens = makePbr(0xfffbeb, 0.22, 0.05, 0xfbbf24, 0.75);
            addPart(group, new THREE.CylinderGeometry(0.05, 0.065, 0.56, 12), bronze, 0, 0.28, 0);
            addPart(group, new THREE.CylinderGeometry(0.052, 0.052, 0.14, 12), lens, 0, 0.62, 0);
            addPart(group, new THREE.ConeGeometry(0.11, 0.07, 12), bronze, 0, 0.72, 0);
            return group;
        }

        case "builtin:floor_lamp": {
            const metal = makePbr(0x1f2937, 0.42, 0.75);
            const shade = makePbr(0xf5efe6, 0.85, 0.02, 0xffe4b5, 0.35);
            addPart(group, new THREE.CylinderGeometry(0.18, 0.2, 0.03, 16), metal, 0, 0.015, 0);
            addPart(group, new THREE.CylinderGeometry(0.016, 0.02, 1.38, 10), metal, 0, 0.7, 0);
            addPart(group, new THREE.CylinderGeometry(0.17, 0.23, 0.34, 18), shade, 0, 1.46, 0);
            return group;
        }

        case "builtin:adirondack_chair": {
            const cedar = makePbr(0x9a5b32, 0.78, 0.04);
            // Seat
            addPart(group, new THREE.BoxGeometry(0.56, 0.05, 0.56), cedar, 0, 0.36, 0.02, -0.14);
            // Slanted backrest
            addPart(group, new THREE.BoxGeometry(0.54, 0.66, 0.05), cedar, 0, 0.66, -0.26, -0.34);
            // Front & rear legs
            addPart(group, new THREE.BoxGeometry(0.06, 0.56, 0.07), cedar, -0.28, 0.28, 0.24);
            addPart(group, new THREE.BoxGeometry(0.06, 0.56, 0.07), cedar, 0.28, 0.28, 0.24);
            addPart(group, new THREE.BoxGeometry(0.06, 0.32, 0.07), cedar, -0.28, 0.16, -0.22);
            addPart(group, new THREE.BoxGeometry(0.06, 0.32, 0.07), cedar, 0.28, 0.16, -0.22);
            // Wide armrests
            addPart(group, new THREE.BoxGeometry(0.13, 0.04, 0.68), cedar, -0.32, 0.56, 0.02);
            addPart(group, new THREE.BoxGeometry(0.13, 0.04, 0.68), cedar, 0.32, 0.56, 0.02);
            return group;
        }

        case "builtin:fire_pit": {
            const stone = makePbr(0x78716c, 0.92, 0.04);
            const ash = makePbr(0x292524, 0.95, 0.02);
            const ember = makePbr(0xf97316, 0.4, 0.05, 0xea580c, 1.0);
            const ringCount = 12;
            for (let i = 0; i < ringCount; i++) {
                const a = (i / ringCount) * Math.PI * 2;
                addPart(
                    group,
                    new THREE.BoxGeometry(0.28, 0.4, 0.18),
                    stone,
                    Math.cos(a) * 0.56,
                    0.2,
                    Math.sin(a) * 0.56,
                    0,
                    -a + Math.PI / 2,
                    0,
                );
            }
            addPart(group, new THREE.CylinderGeometry(0.46, 0.48, 0.16, 16), ash, 0, 0.08, 0);
            addPart(group, new THREE.DodecahedronGeometry(0.18, 0), ember, 0, 0.2, 0);
            addPart(group, new THREE.DodecahedronGeometry(0.12, 0), ember, 0.14, 0.18, 0.08);
            addPart(group, new THREE.DodecahedronGeometry(0.11, 0), ember, -0.12, 0.17, -0.09);
            return group;
        }

        case "builtin:planter_box": {
            const cedar = makePbr(0x8c5530, 0.84, 0.03);
            const soil = makePbr(0x3b2a1e, 0.96, 0.01);
            const bush = makePbr(0x2e7d32, 0.82, 0.02);
            addPart(group, new THREE.BoxGeometry(1.1, 0.46, 0.44), cedar, 0, 0.23, 0);
            addPart(group, new THREE.BoxGeometry(1.0, 0.06, 0.36), soil, 0, 0.45, 0);
            addPart(group, new THREE.SphereGeometry(0.22, 10, 10), bush, -0.32, 0.62, 0);
            addPart(group, new THREE.SphereGeometry(0.25, 10, 10), bush, 0, 0.66, 0);
            addPart(group, new THREE.SphereGeometry(0.21, 10, 10), bush, 0.32, 0.61, 0);
            return group;
        }

        case "builtin:bbq_grill": {
            const steel = makePbr(0xcbd5e1, 0.32, 0.82);
            const dark = makePbr(0x1f2937, 0.55, 0.45);
            addPart(group, new THREE.BoxGeometry(0.86, 0.78, 0.54), dark, 0, 0.39, 0);
            addPart(group, new THREE.BoxGeometry(0.84, 0.26, 0.52), steel, 0, 0.91, 0);
            addPart(
                group,
                new THREE.CylinderGeometry(0.25, 0.26, 0.84, 12, 1, false, 0, Math.PI),
                steel,
                0,
                1.04,
                0,
                0,
                0,
                Math.PI / 2,
            );
            addPart(group, new THREE.BoxGeometry(0.32, 0.04, 0.46), steel, -0.58, 0.82, 0);
            addPart(group, new THREE.BoxGeometry(0.32, 0.04, 0.46), steel, 0.58, 0.82, 0);
            return group;
        }

        case "builtin:lounge_sofa": {
            const fabric = makePbr(0x64748b, 0.88, 0.02);
            const cushion = makePbr(0x78889e, 0.86, 0.02);
            const wood = makePbr(0x5c3a21, 0.75, 0.05);
            // Legs
            for (const lx of [-0.95, 0.95]) {
                for (const lz of [-0.36, 0.36]) {
                    addPart(group, new THREE.CylinderGeometry(0.025, 0.02, 0.14, 8), wood, lx, 0.07, lz);
                }
            }
            // Base + backrest + armrests
            addPart(group, new THREE.BoxGeometry(2.1, 0.26, 0.88), fabric, 0, 0.27, 0);
            addPart(group, new THREE.BoxGeometry(2.1, 0.48, 0.2), fabric, 0, 0.62, -0.34);
            addPart(group, new THREE.BoxGeometry(0.18, 0.36, 0.88), fabric, -0.96, 0.46, 0);
            addPart(group, new THREE.BoxGeometry(0.18, 0.36, 0.88), fabric, 0.96, 0.46, 0);
            // 3 seat cushions
            for (const cx of [-0.58, 0, 0.58]) {
                addPart(group, new THREE.BoxGeometry(0.55, 0.12, 0.68), cushion, cx, 0.45, 0.06);
            }
            return group;
        }

        case "builtin:dining_table": {
            const oak = makePbr(0xb48454, 0.62, 0.05);
            addPart(group, new THREE.BoxGeometry(1.85, 0.06, 0.95), oak, 0, 0.74, 0);
            for (const lx of [-0.78, 0.78]) {
                for (const lz of [-0.36, 0.36]) {
                    addPart(group, new THREE.BoxGeometry(0.07, 0.72, 0.07), oak, lx, 0.36, lz);
                }
            }
            return group;
        }

        case "builtin:potted_plant":
        default: {
            const pot = makePbr(0xe2e8f0, 0.52, 0.06);
            const trunk = makePbr(0x5c3a21, 0.88, 0.02);
            const foliage = makePbr(0x15803d, 0.72, 0.04);
            addPart(group, new THREE.CylinderGeometry(0.19, 0.14, 0.34, 14), pot, 0, 0.17, 0);
            addPart(group, new THREE.CylinderGeometry(0.025, 0.035, 0.66, 8), trunk, 0, 0.6, 0);
            addPart(group, new THREE.SphereGeometry(0.24, 12, 10), foliage, 0, 1.02, 0);
            addPart(group, new THREE.SphereGeometry(0.18, 10, 10), foliage, 0.16, 0.92, 0.1);
            addPart(group, new THREE.SphereGeometry(0.17, 10, 10), foliage, -0.15, 0.95, -0.08);
            return group;
        }
    }
}
