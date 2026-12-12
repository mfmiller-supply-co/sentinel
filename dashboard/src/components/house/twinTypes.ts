import { apiFetch } from "../../api/http";
import type { DomainEvent } from "../../api/client";

export interface TwinReleaseArtifact {
    relative_path: string;
    sha256: string;
    size_bytes: number;
}

export interface TwinReleaseManifest {
    format: string;
    schema_version: string;
    release_id: string;
    exported_at_utc: string;
    coordinate_frame?: string;
    room_count: number;
    equipment_count: number;
    connection_count: number;
    artifacts: TwinReleaseArtifact[];
}

export interface TwinFloor {
    id: string;
    name: string;
    description?: string | null;
    layer?: string | null;
    origin_z?: number;
    bbox_min_z?: number;
    bbox_max_z?: number;
}

export interface TwinRoom {
    id: string;
    parent_id?: string | null;
    floor_id?: string | null;
    name: string;
    layer?: string | null;
    bbox_min_x?: number;
    bbox_max_x?: number;
    bbox_min_y?: number;
    bbox_max_y?: number;
    bbox_min_z?: number;
    bbox_max_z?: number;
    bounds_min?: [number, number, number];
    bounds_max?: [number, number, number];
}

export interface TwinRoomShell {
    room_id: string;
    floor_id?: string | null;
    name: string;
    glb_url: string;
}

export interface TwinEquipmentAsset {
    id: string;
    room_id?: string | null;
    asset_category?: string | null;
    name: string;
    manufacturer?: string | null;
    model_number?: string | null;
    serial_number?: string | null;
    install_date?: string | null;
    warranty_expires?: string | null;
    status?: string | null;
    specs_json?: string | null;
}

export interface TwinEquipmentModel {
    id?: string;
    physical_asset_id?: string;
    equipment_class?: string | null;
    mount_type?: string | null;
    glb_relative_path?: string | null;
    glb_url?: string | null;
    glb_sha256?: string | null;
    center_x: number;
    center_y: number;
    center_z: number;
    size_x: number;
    size_y: number;
    size_z: number;
    yaw_deg?: number;
    pitch_deg?: number;
    roll_deg?: number;
    is_clickable?: number | boolean;
}

export interface TwinEquipmentItem {
    asset: TwinEquipmentAsset;
    model: TwinEquipmentModel;
    verification_tier?: string | null;
    room_name?: string | null;
    sentinel_device_id?: string | null;
}

export type TwinWireDomain = "electrical" | "plumbing" | "networking" | "environmental";

export interface TwinConnection {
    edge_id?: string;
    from_asset_id?: string | null;
    to_asset_id?: string | null;
    source_asset_id?: string | null;
    target_asset_id?: string | null;
    source_label?: string | null;
    target_label?: string | null;
    domain: string;
    edge_type?: string | null;
    label?: string | null;
    verification_tier?: "measured" | "verified" | "inferred" | "estimated" | string | null;
    amperes?: number | null;
    gauge_awg?: number | null;
    circuit_id?: string | null;
    color_hex?: string | null;
    cable_type?: string | null;
    points_bldg_z_up: Array<[number, number, number]>;
}

export interface TwinRfAttenuationDb {
    "2.4ghz"?: number;
    "5ghz"?: number;
    "6ghz"?: number;
}

export interface TwinWallOpening {
    kind: "door" | "window" | "pass_through" | string;
    s0_m: number;
    s1_m: number;
    sill_z: number;
    head_z: number;
    label?: string | null;
    material_id?: string | null;
    rf_attenuation_db?: TwinRfAttenuationDb | null;
    visible_light_transmittance?: number | null;
}

export interface TwinWallRecord {
    wall_id: string;
    floor_id: string;
    room_ids: string[];
    name?: string | null;
    label?: string | null;
    /** Start point [x, y] in Canonical Building Z-up meters */
    p0: [number, number];
    /** End point [x, y] in Canonical Building Z-up meters */
    p1: [number, number];
    length_m?: number;
    z_bottom: number;
    height_m: number;
    thickness_m?: number;
    is_exterior?: boolean;
    material_id?: string | null;
    rf_attenuation_db?: TwinRfAttenuationDb | null;
    /** Unit normal [nx, ny] (or [nx, ny, nz]) pointing out of the "front" face in Building Z-up */
    normal: [number, number] | [number, number, number];
    stud_spacing_m?: number;
    stud_offsets_m?: number[];
    openings?: TwinWallOpening[];
}

export interface TwinWallsResponse {
    present?: boolean;
    release_id?: string;
    walls: TwinWallRecord[];
}

export interface TwinWireRecord {
    wire_id: string;
    edge_id?: string | null;
    panel_asset_id?: string | null;
    breaker_slot?: string | number | null;
    circuit_id?: string | null;
    label?: string | null;
    domain?: string | null;
    cable_type?: string | null;
    gauge_awg?: number | null;
    amperage?: number | null;
    amperes?: number | null;
    verification_status?: "verified" | "measured" | "estimated" | "inferred" | string | null;
    wall_id?: string | null;
    points_bldg_z_up: Array<[number, number, number]>;
}

export interface TwinWiringResponse {
    present?: boolean;
    release_id?: string;
    wires: TwinWireRecord[];
}

export interface TwinSeasonalFoliageState {
    visible?: boolean;
    color_hex?: string;
    opacity?: number;
    scale?: number;
    note?: string;
}

export interface TwinCatalogPrefab {
    catalog_id: string;
    kind?: string | null;
    label?: string | null;
    name?: string | null;
    category?: string | null;
    equipment_class?: string | null;
    domain?: string | null;
    species_id?: string | null;
    species?: string | null;
    growth_stage?: "mature" | "sapling" | string | null;
    foliage_type?: "deciduous" | "evergreen" | string | null;
    rig_target?: string | null;
    trunk_mesh?: string | null;
    foliage_mesh_prefix?: string | null;
    seasonal_states?: Record<string, TwinSeasonalFoliageState> | null;
    glb_relative_path?: string | null;
    glb_url?: string | null;
    default_height_m?: number | null;
    default_amps?: number | null;
    forward_axis?: string | null;
    removable?: boolean;
}

export interface TwinCatalogResponse {
    present?: boolean;
    release_id?: string;
    items?: TwinCatalogPrefab[];
    prefabs?: TwinCatalogPrefab[];
}

export interface TwinRoomSurfaceSpec {
    room_id: string;
    floor_id: string;
    wall_material_id?: string | null;
    floor_material_id?: string | null;
    floor_rf_material_id?: string | null;
    ceiling_material_id?: string | null;
    average_lrv?: number | null;
}

export interface TwinHorizontalBarrierSpec {
    barrier_id: string;
    name: string;
    material_id?: string | null;
    rf_attenuation_db?: TwinRfAttenuationDb | null;
    bbox_min: [number, number, number];
    bbox_max: [number, number, number];
}

export interface TwinRfBandSpec {
    tx_power_dbm?: number;
    antenna_gain_dbi?: number;
    channel_width_mhz?: number;
}

export interface TwinRfEmitterSpec {
    asset_id: string;
    name: string;
    room_id?: string | null;
    position_bldg_z_up: [number, number, number];
    mount_type?: string | null;
    radiation_pattern?: string | null;
    bands?: {
        "2.4ghz"?: TwinRfBandSpec;
        "5ghz"?: TwinRfBandSpec;
        "6ghz"?: TwinRfBandSpec;
    };
}

export interface TwinLightingFixtureSpec {
    asset_id: string;
    name: string;
    room_id?: string | null;
    equipment_class?: string | null;
    fixture_type?: string | null;
    position_bldg_z_up: [number, number, number];
    direction_bldg_z_up?: [number, number, number];
    lumens?: number | null;
    cct_kelvin?: number | null;
    cri?: number | null;
    beam_angle_deg?: number | null;
    dimmable?: boolean;
    rgb_capable?: boolean;
    default_color_hex?: string | null;
    rig_target?: string | null;
    bulb_mesh?: string | null;
    bulb_material?: string | null;
    is_seasonal?: boolean;
    season?: string | null;
}

export interface TwinMaterialsResponse {
    present?: boolean;
    release_id?: string;
    rf_standard?: string;
    materials?: Record<string, unknown>;
    room_surfaces?: TwinRoomSurfaceSpec[];
    horizontal_barriers?: TwinHorizontalBarrierSpec[];
    rf_emitters?: TwinRfEmitterSpec[];
    lighting_fixtures?: TwinLightingFixtureSpec[];
}

export interface TwinSceneResponse {
    release_id?: string;
    floors: TwinFloor[];
    rooms: TwinRoom[];
    room_shells: TwinRoomShell[];
    equipment: TwinEquipmentItem[];
    connections: TwinConnection[];
}

export interface TwinServicePageLink {
    asset_id?: string;
    id?: string;
    name?: string;
    label?: string;
    edge_type?: string;
    domain?: string;
}

export interface TwinServicePage {
    asset?: TwinEquipmentAsset;
    specs?: Record<string, unknown>;
    model_3d?: TwinEquipmentModel;
    parts?: Array<Record<string, unknown>>;
    maintenance?: Array<Record<string, unknown>>;
    upstream?: TwinServicePageLink[];
    downstream?: TwinServicePageLink[];
    provenance?: Record<string, unknown>;
    room?: TwinRoom;
}

export interface TwinServicePagesResponse {
    service_pages: Record<string, TwinServicePage>;
}

export interface TwinCameraPreset {
    id: string;
    label: string;
    floorId: string;
    /** Target in Building Z-up meters (x=East, y=North, z=Up) */
    targetZUp: [number, number, number];
    yawDeg: number;
    pitchDeg: number;
    dist: number;
}

/** Curated inspection viewpoints in Building Z-up meters */
export const CURATED_CAMERA_PRESETS: ReadonlyArray<TwinCameraPreset> = [
    // Exterior / All
    {
        id: "front",
        label: "Front",
        floorId: "all",
        targetZUp: [13.1, 2.0, 3.2],
        yawDeg: -24,
        pitchDeg: 20,
        dist: 26,
    },
    {
        id: "rear",
        label: "Rear",
        floorId: "all",
        targetZUp: [13.1, 7.2, 3.0],
        yawDeg: 152,
        pitchDeg: 22,
        dist: 26,
    },
    // Lower Level
    {
        id: "breaker_wall",
        label: "Breaker Wall",
        floorId: "fl_lower",
        targetZUp: [0.35, 6.3, 1.35],
        yawDeg: 64,
        pitchDeg: 26,
        dist: 4.3,
    },
    {
        id: "service_room",
        label: "Service Room",
        floorId: "fl_lower",
        targetZUp: [16.3, 0.8, 1.15],
        yawDeg: -112,
        pitchDeg: 50,
        dist: 5.4,
    },
    {
        id: "rack_12u",
        label: "12U Rack",
        floorId: "fl_lower",
        targetZUp: [7.8, 0.72, 1.52],
        yawDeg: 90,
        pitchDeg: 8,
        dist: 2.2,
    },
    {
        id: "lower_tv",
        label: "Lower TV",
        floorId: "fl_lower",
        targetZUp: [16.0, 6.95, 0.95],
        yawDeg: -18,
        pitchDeg: 16,
        dist: 3.4,
    },
    {
        id: "in_law",
        label: "In-Law",
        floorId: "fl_lower",
        targetZUp: [20.5, 4.4, 1.2],
        yawDeg: -56,
        pitchDeg: 42,
        dist: 6.4,
    },
    // 1st Floor
    {
        id: "kitchen",
        label: "Kitchen",
        floorId: "fl_main",
        targetZUp: [16.7, 3.8, 4.15],
        yawDeg: -54,
        pitchDeg: 38,
        dist: 6.8,
    },
    {
        id: "living_tv",
        label: "Living TV",
        floorId: "fl_main",
        targetZUp: [9.4, 3.65, 4.3],
        yawDeg: 64,
        pitchDeg: 30,
        dist: 5.8,
    },
    {
        id: "main_bath",
        label: "Main Bath",
        floorId: "fl_main",
        targetZUp: [24.4, 5.8, 4.1],
        yawDeg: -42,
        pitchDeg: 46,
        dist: 4.8,
    },
    {
        id: "laundry",
        label: "Laundry",
        floorId: "fl_main",
        targetZUp: [18.8, 4.85, 4.15],
        yawDeg: 62,
        pitchDeg: 46,
        dist: 3.8,
    },
    {
        id: "office",
        label: "Office",
        floorId: "fl_main",
        targetZUp: [19.9, 2.2, 4.2],
        yawDeg: -32,
        pitchDeg: 44,
        dist: 5.2,
    },
    {
        id: "master",
        label: "Master",
        floorId: "fl_main",
        targetZUp: [23.9, 2.6, 4.2],
        yawDeg: -35,
        pitchDeg: 42,
        dist: 6.0,
    },
    {
        id: "west_wing",
        label: "West Wing",
        floorId: "fl_main",
        targetZUp: [5.0, 3.8, 4.2],
        yawDeg: 30,
        pitchDeg: 46,
        dist: 8.2,
    },
];

export interface TwinHouseRegistryLink {
    primaryAssetId: string;
    relatedAssetIds?: Array<{ id: string; label: string }>;
}

/** Verified 1:1 mapping from 3D Twin equipment IDs to Sentinel House Registry asset IDs */
export const TWIN_TO_HOUSE_REGISTRY_MAP: Record<string, TwinHouseRegistryLink> = {
    ast_gar_main_panel: { primaryAssetId: "elec-main" },
    ast_gar_sub_panel: { primaryAssetId: "elec-well-septic" },
    ast_gar_tank_alarm: { primaryAssetId: "wastewater-alarm" },
    ast_gar_septic_ctrl: { primaryAssetId: "wastewater-treatment" },
    ast_site_norweco_960: { primaryAssetId: "wastewater-treatment" },
    ast_gar_fiber_ont: { primaryAssetId: "network-fiber-terminal" },
    ast_ust_rack: {
        primaryAssetId: "network-gateway",
        relatedAssetIds: [
            { id: "network-switch", label: "Core Switch" },
            { id: "network-nas", label: "NAS" },
            { id: "network-rack-ups", label: "Rack UPS" },
            { id: "network-rack-pdu", label: "Rack PDU" },
            { id: "network-patch-panel", label: "Patch Panel" },
        ],
    },
    ast_srv_hvac: {
        primaryAssetId: "hvac-air-handler",
        relatedAssetIds: [
            { id: "hvac-zone-controller", label: "Zone Controller" },
            { id: "hvac-zone-dampers", label: "Zone Dampers" },
            { id: "hvac-bypass", label: "Bypass Damper" },
            { id: "hvac-ventilator", label: "Ventilator" },
        ],
    },
    ast_srv_wh_1: { primaryAssetId: "water-heater-left" },
    ast_srv_wh_2: { primaryAssetId: "water-heater-right" },
    ast_srv_well_tank: { primaryAssetId: "water-pressure-tank" },
    ast_site_well: { primaryAssetId: "water-well-pump" },
    ast_srv_sediment_filter: { primaryAssetId: "water-cartridge-filter" },
    ast_srv_softener: { primaryAssetId: "water-softener" },
};

/** Converts canonical Building Z-up meters (East, North, Up) to glTF / Three.js Y-up meters */
export function buildingZUpToGltf(x: number, y: number, z: number): [number, number, number] {
    return [x, z, -y];
}

/** Converts glTF / Three.js Y-up meters back to canonical Building Z-up meters (East, North, Up) */
export function gltfToBuildingZUp(gx: number, gy: number, gz: number): [number, number, number] {
    return [gx, -gz, gy];
}

/** Computes Three.js camera position & target from a curated Z-up camera preset */
export function computePresetCameraPose(preset: TwinCameraPreset): {
    target: [number, number, number];
    position: [number, number, number];
} {
    const [tx, ty, tz] = buildingZUpToGltf(preset.targetZUp[0], preset.targetZUp[1], preset.targetZUp[2]);
    const y = (preset.yawDeg * Math.PI) / 180;
    const p = (preset.pitchDeg * Math.PI) / 180;
    const px = tx + preset.dist * Math.cos(p) * Math.sin(y);
    const py = ty + preset.dist * Math.sin(p);
    const pz = tz + preset.dist * Math.cos(p) * Math.cos(y);
    return {
        target: [tx, ty, tz],
        position: [px, py, pz],
    };
}

/** Extracts room center in glTF Y-up coordinates (supports both bbox_* and bounds_* schemas) */
export function getRoomCenterGltf(room: TwinRoom): [number, number, number] | null {
    if (
        typeof room.bbox_min_x === "number" &&
        typeof room.bbox_max_x === "number" &&
        typeof room.bbox_min_y === "number" &&
        typeof room.bbox_max_y === "number" &&
        typeof room.bbox_min_z === "number" &&
        typeof room.bbox_max_z === "number"
    ) {
        const cx = (room.bbox_min_x + room.bbox_max_x) / 2;
        const cy = (room.bbox_min_y + room.bbox_max_y) / 2;
        const cz = (room.bbox_min_z + room.bbox_max_z) / 2;
        return buildingZUpToGltf(cx, cy, cz);
    }
    if (room.bounds_min && room.bounds_max) {
        const cx = (room.bounds_min[0] + room.bounds_max[0]) / 2;
        const cy = (room.bounds_min[1] + room.bounds_max[1]) / 2;
        const cz = (room.bounds_min[2] + room.bounds_max[2]) / 2;
        return buildingZUpToGltf(cx, cy, cz);
    }
    return null;
}

/** Extracts room horizontal span (meters) for camera framing when clicking a room */
export function getRoomSpanMeters(room: TwinRoom): number {
    if (
        typeof room.bbox_min_x === "number" &&
        typeof room.bbox_max_x === "number" &&
        typeof room.bbox_min_y === "number" &&
        typeof room.bbox_max_y === "number"
    ) {
        return Math.max(
            Math.abs(room.bbox_max_x - room.bbox_min_x),
            Math.abs(room.bbox_max_y - room.bbox_min_y),
            3.0,
        );
    }
    if (room.bounds_min && room.bounds_max) {
        return Math.max(
            Math.abs(room.bounds_max[0] - room.bounds_min[0]),
            Math.abs(room.bounds_max[1] - room.bounds_min[1]),
            3.0,
        );
    }
    return 4.5;
}

export function resolveTwinAssetUrl(rawUrl: string, releaseId?: string): string {
    if (rawUrl.startsWith("/api/v1/twin/assets/")) {
        return rawUrl;
    }
    const clean = rawUrl.replace(/^\/+/, "").replace(/^assets\//, "");
    const suffix = releaseId ? `?r=${encodeURIComponent(releaseId)}` : "";
    return `/api/v1/twin/assets/${clean}${suffix}`;
}

export function normalizeWireDomain(raw: string): TwinWireDomain {
    const lower = raw.toLowerCase();
    if (lower.includes("elec") || lower.includes("power")) return "electrical";
    if (lower.includes("plumb") || lower.includes("water") || lower.includes("hvac")) return "plumbing";
    if (lower.includes("net") || lower.includes("fiber") || lower.includes("data")) return "networking";
    return "environmental";
}

export const WIRE_DOMAIN_META: Record<
    TwinWireDomain,
    { label: string; shortLabel: string; colorHex: number; cssColor: string }
> = {
    electrical: { label: "Electrical", shortLabel: "Elec", colorHex: 0xf59e0b, cssColor: "#f59e0b" },
    plumbing: { label: "Plumbing", shortLabel: "Plmb", colorHex: 0x38bdf8, cssColor: "#38bdf8" },
    networking: { label: "Networking", shortLabel: "Net", colorHex: 0xa78bfa, cssColor: "#a78bfa" },
    environmental: { label: "Site / Septic", shortLabel: "Site", colorHex: 0x34d399, cssColor: "#34d399" },
};

export interface TwinFlight {
    hex: string;
    callsign: string;
    registration?: string | null;
    aircraft_type?: string | null;
    lat: number;
    lon: number;
    alt_ft: number;
    ground_speed_kt: number;
    track_deg: number;
    vertical_rate_fpm: number;
    distance_nm: number;
    bearing_deg: number;
}

export interface TwinFlightsResponse {
    source: string;
    fetched_at_ms: number;
    flights: TwinFlight[];
}

export interface TwinLibraryAsset {
    id: string;
    name: string;
    category: string;
    tags: string[];
    source: string;
    glb_url: string;
    thumbnail_url?: string | null;
    size_bytes: number;
    sha256: string;
    default_scale: number;
    created_at: string;
}

export interface TwinLibraryListResponse {
    assets: TwinLibraryAsset[];
    nas_configured: boolean;
    nas_folder_path: string | null;
    last_nas_sync_at: string | null;
    last_nas_sync_summary: string | null;
}

export interface TwinLibraryNasStatus {
    nas_configured: boolean;
    folder_path: string | null;
    last_sync_at: string | null;
    last_sync_summary: string | null;
}

export interface TwinLibraryNasSyncResult {
    folder_path: string;
    imported_from_nas: number;
    mirrored_to_nas: number;
    skipped_existing: number;
    invalid_files: number;
    summary: string;
}

export interface TwinEventKeyframe {
    t_s: number;
    pos_bldg_z_up: [number, number, number];
    yaw_deg: number;
    pitch_deg: number;
    roll_deg: number;
    action?: string;
}

export interface TwinEventActor {
    actor_id: string;
    label: string;
    catalog_id?: string | null;
    glb_relative_path?: string | null;
    glb_url?: string | null;
    scale?: number;
    trail_color_hex?: string | null;
    rudolph_nose_hex?: string | null;
    emissive_pulse?: boolean;
    keyframes: TwinEventKeyframe[];
}

export interface TwinEventEffect {
    kind: string;
    actor_id?: string | null;
    pos_bldg_z_up?: [number, number, number] | null;
    t_start_s: number;
    t_end_s: number;
    color_hex?: string | null;
}

export interface TwinEventCameraPreset {
    target_bldg_z_up: [number, number, number];
    yaw_deg: number;
    pitch_deg: number;
    dist_m: number;
}

export interface TwinEventClipExport {
    recommended_fps?: number;
    recommended_resolution?: [number, number];
    aspect?: string;
    title_card?: string;
    subtitle_card?: string;
}

export interface TwinSeasonalEvent {
    event_id: string;
    title: string;
    subtitle?: string;
    season: "winter_holiday" | "autumn" | "spring" | "summer" | string;
    category?: string;
    duration_s: number;
    loopable?: boolean;
    night_recommended?: boolean;
    snowfall?: boolean;
    camera_preset?: TwinEventCameraPreset | null;
    clip_export?: TwinEventClipExport | null;
    actors: TwinEventActor[];
    effects: TwinEventEffect[];
}

export interface TwinEventsResponse {
    present?: boolean;
    release_id?: string;
    schema_version?: string;
    coordinate_frame?: string;
    events: TwinSeasonalEvent[];
}

export interface TwinBootstrapResponse {
    release_id: string;
    manifest: TwinReleaseManifest;
    scene: TwinSceneResponse;
    service_pages: TwinServicePagesResponse;
    walls: TwinWallsResponse;
    wiring: TwinWiringResponse;
    catalog: TwinCatalogResponse;
    materials: TwinMaterialsResponse;
    events: TwinEventsResponse;
}

export const twinApi = {
    health: () => apiFetch<{ ok: boolean; active_release_id: string | null }>("/api/v1/twin/health"),
    bootstrap: () => apiFetch<TwinBootstrapResponse>("/api/v1/twin/bootstrap"),
    manifest: () => apiFetch<TwinReleaseManifest>("/api/v1/twin/manifest"),
    scene: () => apiFetch<TwinSceneResponse>("/api/v1/twin/scene"),
    servicePages: () => apiFetch<TwinServicePagesResponse>("/api/v1/twin/service-pages"),
    walls: () => apiFetch<TwinWallsResponse>("/api/v1/twin/walls"),
    wiring: () => apiFetch<TwinWiringResponse>("/api/v1/twin/wiring"),
    catalog: () => apiFetch<TwinCatalogResponse>("/api/v1/twin/catalog"),
    materials: () => apiFetch<TwinMaterialsResponse>("/api/v1/twin/materials"),
    events: () => apiFetch<TwinEventsResponse>("/api/v1/twin/events"),
    motionEvents: (hours = 24, limit = 800) =>
        apiFetch<DomainEvent[]>(
            `/api/v1/twin/motion-events?hours=${encodeURIComponent(String(hours))}&limit=${encodeURIComponent(String(limit))}`,
        ),
    flights: (lat?: number, lon?: number, radiusNm = 18) => {
        const qs = new URLSearchParams({ radius_nm: String(radiusNm) });
        if (
            typeof lat === "number" &&
            typeof lon === "number" &&
            (Math.abs(lat) > 0.001 || Math.abs(lon) > 0.001)
        ) {
            qs.set("lat", lat.toFixed(4));
            qs.set("lon", lon.toFixed(4));
        }
        return apiFetch<TwinFlightsResponse>(`/api/v1/twin/flights?${qs.toString()}`);
    },
    libraryList: () => apiFetch<TwinLibraryListResponse>("/api/v1/twin/library"),
    libraryUpload: async (
        file: File,
        opts: { name?: string; category?: string; tags?: string[]; source?: string; defaultScale?: number },
    ): Promise<TwinLibraryAsset> => {
        const qs = new URLSearchParams();
        if (opts.name?.trim()) qs.set("name", opts.name.trim());
        if (opts.category?.trim()) qs.set("category", opts.category.trim());
        if (opts.tags?.length) qs.set("tags", opts.tags.join(","));
        qs.set("source", opts.source ?? "upload");
        if (typeof opts.defaultScale === "number" && Number.isFinite(opts.defaultScale)) {
            qs.set("default_scale", String(opts.defaultScale));
        }
        const buf = await file.arrayBuffer();
        return apiFetch<TwinLibraryAsset>(`/api/v1/twin/library/upload?${qs.toString()}`, {
            method: "POST",
            headers: { "Content-Type": "model/gltf-binary" },
            body: buf,
        });
    },
    libraryDelete: (id: string) =>
        apiFetch<{ deleted: boolean; id: string }>(`/api/v1/twin/library/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    librarySetNasFolder: (folderPath: string | null) =>
        apiFetch<TwinLibraryNasStatus>("/api/v1/twin/library/nas-folder", {
            method: "PUT",
            body: JSON.stringify({ folder_path: folderPath }),
        }),
    librarySyncNas: (folderPath?: string | null) =>
        apiFetch<TwinLibraryNasSyncResult>("/api/v1/twin/library/sync-nas", {
            method: "POST",
            body: JSON.stringify({ folder_path: folderPath ?? null }),
        }),
};
