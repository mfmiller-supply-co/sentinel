import { api, type HouseCircuit } from "../../api/client";
import type {
    TwinRoom,
    TwinSceneResponse,
    TwinWallOpening,
    TwinWallRecord,
    TwinWireRecord,
    TwinConnection,
} from "./twinTypes";

export type WallFixtureKind =
    | "outlet_15a"
    | "outlet_20a"
    | "gfci"
    | "switch_1g"
    | "switch_2g"
    | "switch_3g"
    | "dimmer"
    | "usb_outlet"
    | "cat6a_jack"
    | "outlet_240v";

export type WallSide = "front" | "back";

export type WallGridMode = "stud_16in" | "fine_4in";

export type WallChaseLevel = "ceiling" | "midwall" | "floor";

export interface WallFixtureKindMeta {
    kind: WallFixtureKind;
    label: string;
    shortLabel: string;
    defaultHeightM: number;
    defaultAmps: number;
    accentHex: string;
    isSwitch: boolean;
}

export const STUD_SPACING_M = 0.4064; // 16 inches on center
export const FINE_GRID_M = 0.1016; // 4 inches uniform grid
export const INCH_TO_M = 0.0254;

export const NEC_HEIGHT_PRESETS: ReadonlyArray<{
    id: string;
    label: string;
    heightM: number;
    inches: number;
}> = [
    { id: "std_outlet", label: '15" Outlet', heightM: 15 * INCH_TO_M, inches: 15 },
    { id: "counter", label: '44" Counter', heightM: 44 * INCH_TO_M, inches: 44 },
    { id: "switch", label: '48" Switch', heightM: 48 * INCH_TO_M, inches: 48 },
    { id: "tv", label: '60" Wall TV', heightM: 60 * INCH_TO_M, inches: 60 },
];

export const WALL_FIXTURE_META: Record<WallFixtureKind, WallFixtureKindMeta> = {
    outlet_15a: {
        kind: "outlet_15a",
        label: "15A Duplex Outlet",
        shortLabel: "15A Outlet",
        defaultHeightM: 15 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#e4e4e7",
        isSwitch: false,
    },
    outlet_20a: {
        kind: "outlet_20a",
        label: "20A Duplex Outlet",
        shortLabel: "20A Outlet",
        defaultHeightM: 15 * INCH_TO_M,
        defaultAmps: 20,
        accentHex: "#facc15",
        isSwitch: false,
    },
    gfci: {
        kind: "gfci",
        label: "GFCI Outlet (20A)",
        shortLabel: "GFCI",
        defaultHeightM: 44 * INCH_TO_M,
        defaultAmps: 20,
        accentHex: "#38bdf8",
        isSwitch: false,
    },
    usb_outlet: {
        kind: "usb_outlet",
        label: "USB-C Duplex Outlet",
        shortLabel: "USB Outlet",
        defaultHeightM: 15 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#a78bfa",
        isSwitch: false,
    },
    switch_1g: {
        kind: "switch_1g",
        label: "1-Gang Light Switch",
        shortLabel: "1G Switch",
        defaultHeightM: 48 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#f59e0b",
        isSwitch: true,
    },
    switch_2g: {
        kind: "switch_2g",
        label: "2-Gang Light Switch",
        shortLabel: "2G Switch",
        defaultHeightM: 48 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#fb923c",
        isSwitch: true,
    },
    switch_3g: {
        kind: "switch_3g",
        label: "3-Gang Light Switch",
        shortLabel: "3G Switch",
        defaultHeightM: 48 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#f97316",
        isSwitch: true,
    },
    dimmer: {
        kind: "dimmer",
        label: "Smart Dimmer Switch",
        shortLabel: "Dimmer",
        defaultHeightM: 48 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#34d399",
        isSwitch: true,
    },
    cat6a_jack: {
        kind: "cat6a_jack",
        label: "Cat6A Ethernet Wall Jack",
        shortLabel: "Cat6A Jack",
        defaultHeightM: 15 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#06b6d4",
        isSwitch: false,
    },
    outlet_240v: {
        kind: "outlet_240v",
        label: "240V NEMA Appliance Outlet",
        shortLabel: "240V NEMA",
        defaultHeightM: 18 * INCH_TO_M,
        defaultAmps: 50,
        accentHex: "#f87171",
        isSwitch: false,
    },
};

export interface WallPlaneSpec {
    /** Unique face key in the UI (equals `wallId` for front face or `${wallId}:back` for back face) */
    id: string;
    /** Stable canonical wall ID (`wall_id` from `graph/walls.json`, or derived `${roomId}:${side}`) */
    wallId: string;
    wallSide: WallSide;
    roomId: string;
    /** All rooms touching this wall face (e.g. multi-room exterior walls) */
    roomIds?: string[];
    roomName: string;
    floorId: string;
    isExterior?: boolean;
    side: "north" | "south" | "east" | "west";
    label: string;
    /** Bottom-left corner (`s = 0, z = z_bottom`) of this wall face in Building Z-up meters */
    originZUp: [number, number, number];
    /** Unit vector along the wall from `p0 -> p1` in Building Z-up */
    uAxisZUp: [number, number, number];
    /** Unit outward normal pointing from this wall face into the room in Building Z-up */
    normalZUp: [number, number, number];
    widthM: number;
    heightM: number;
    thicknessM?: number;
    studSpacingM: number;
    /** Exact stud centerline offsets along `s` (meters) from `graph/walls.json`, when available */
    studOffsetsM?: number[];
    /** Window/door/pass-through cutouts from `graph/walls.json` (in meters from `p0` and `z_bottom`) */
    openings?: TwinWallOpening[];
    source: "stwin" | "derived";
}

export interface TwinWallFixture {
    id: string;
    /** Stable `wall_id` (or wall plane `id` for legacy derived rooms) */
    wallId: string;
    /** Which face of the wall the fixture sits on (`"front"` = `+normal`, `"back"` = `-normal`) */
    wallSide?: WallSide;
    roomId: string;
    floorId: string;
    kind: WallFixtureKind;
    /** Optional `.stwin` `graph/catalog.json` prefab ID */
    catalogId?: string | null;
    label: string;
    /** Horizontal distance from wall `p0` along `uAxis` (meters; canonical `wall_s_m`) */
    uM: number;
    /** Vertical height above wall `z_bottom` / finished floor (meters; canonical `wall_z_m`) */
    vM: number;
    /** Linked House Registry breaker circuit ID (if assigned) */
    circuitId?: string | null;
    /** Optional override amperage when no circuit linked */
    amperes?: number | null;
    /** Optional linked live Sentinel Resource ID (e.g. smart switch/plug) */
    linkedResourceId?: string | null;
    createdAt: string;
}

export interface TwinCustomWireRun {
    id: string;
    wallId: string;
    wallSide?: WallSide;
    roomId: string;
    floorId: string;
    label: string;
    circuitId?: string | null;
    /** Optional `wire_id` or `edge_id` from `.stwin` `graph/wiring.json` that this overlay run supersedes */
    overridesWireId?: string | null;
    amperes: number;
    verificationTier: "verified" | "estimated";
    /** Waypoints expressed as wall-local (uM, vM) so they always stay cleanly locked to the wall plane! */
    waypointsUv: Array<[number, number]>;
}

export interface TwinWallWiringState {
    version: 1;
    fixtures: TwinWallFixture[];
    wireRuns: TwinCustomWireRun[];
}

export const EMPTY_WALL_WIRING_STATE: TwinWallWiringState = {
    version: 1,
    fixtures: [],
    wireRuns: [],
};

const STORAGE_KEY = "sentinel.twin.wall_wiring.v1";
const PREF_API_KEY = "twin_wall_wiring";

const NON_INTERIOR_ROOMS = new Set(["rm_site_terrain", "rm_exterior_shell", "rm_foundation"]);

export function necRomexColorForAmps(amps?: number | null): string {
    if (!amps) return "#facc15";
    if (amps >= 100) return "#94a3b8";
    if (amps >= 40) return "#71717a";
    if (amps >= 30) return "#fb923c";
    if (amps >= 20) return "#facc15";
    return "#e4e4e7";
}

export function formatMetersAsInches(meters: number): string {
    const totalIn = Math.round(meters / INCH_TO_M);
    if (totalIn >= 24) {
        const ft = Math.floor(totalIn / 12);
        const rem = totalIn % 12;
        return rem === 0 ? `${ft}' 0"` : `${ft}' ${rem}"`;
    }
    return `${totalIn}"`;
}

/**
 * Extracts the 4 clean interior wall planes (North, South, East, West) for a 3D room from its bounding box.
 * Each wall's (uAxis, normal) forms a right-handed frame looking straight at the wall from inside the room.
 */
export function extractRoomWalls(room: TwinRoom): WallPlaneSpec[] {
    const floorId = room.parent_id ?? room.floor_id ?? "fl_main";
    if (
        NON_INTERIOR_ROOMS.has(room.id) ||
        floorId === "fl_site" ||
        floorId === "fl_exterior" ||
        floorId === "fl_framing"
    ) {
        return [];
    }
    const minX = room.bbox_min_x ?? room.bounds_min?.[0];
    const maxX = room.bbox_max_x ?? room.bounds_max?.[0];
    const minY = room.bbox_min_y ?? room.bounds_min?.[1];
    const maxY = room.bbox_max_y ?? room.bounds_max?.[1];
    const minZ = room.bbox_min_z ?? room.bounds_min?.[2];
    const maxZ = room.bbox_max_z ?? room.bounds_max?.[2];
    if (
        typeof minX !== "number" ||
        typeof maxX !== "number" ||
        typeof minY !== "number" ||
        typeof maxY !== "number" ||
        typeof minZ !== "number" ||
        typeof maxZ !== "number"
    ) {
        return [];
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const spanZ = Math.max(2.1, Math.min(3.4, maxZ - minZ));
    if (spanX < 0.8 || spanY < 0.8) return [];

    // Slight inset (0.04m) so the wall grid & faceplates sit cleanly on the interior drywall surface
    const inset = 0.04;
    const x0 = minX + inset;
    const x1 = maxX - inset;
    const y0 = minY + inset;
    const y1 = maxY - inset;
    const wX = Math.max(0.5, x1 - x0);
    const wY = Math.max(0.5, y1 - y0);

    return [
        {
            id: `${room.id}:north`,
            wallId: `${room.id}:north`,
            wallSide: "front",
            roomId: room.id,
            roomName: room.name,
            floorId,
            side: "north",
            label: `${room.name} · North Wall`,
            originZUp: [x0, y1, minZ],
            uAxisZUp: [1, 0, 0],
            normalZUp: [0, -1, 0],
            widthM: wX,
            heightM: spanZ,
            studSpacingM: STUD_SPACING_M,
            source: "derived",
        },
        {
            id: `${room.id}:south`,
            wallId: `${room.id}:south`,
            wallSide: "front",
            roomId: room.id,
            roomName: room.name,
            floorId,
            side: "south",
            label: `${room.name} · South Wall`,
            originZUp: [x1, y0, minZ],
            uAxisZUp: [-1, 0, 0],
            normalZUp: [0, 1, 0],
            widthM: wX,
            heightM: spanZ,
            studSpacingM: STUD_SPACING_M,
            source: "derived",
        },
        {
            id: `${room.id}:east`,
            wallId: `${room.id}:east`,
            wallSide: "front",
            roomId: room.id,
            roomName: room.name,
            floorId,
            side: "east",
            label: `${room.name} · East Wall`,
            originZUp: [x1, y1, minZ],
            uAxisZUp: [0, -1, 0],
            normalZUp: [-1, 0, 0],
            widthM: wY,
            heightM: spanZ,
            studSpacingM: STUD_SPACING_M,
            source: "derived",
        },
        {
            id: `${room.id}:west`,
            wallId: `${room.id}:west`,
            wallSide: "front",
            roomId: room.id,
            roomName: room.name,
            floorId,
            side: "west",
            label: `${room.name} · West Wall`,
            originZUp: [x0, y0, minZ],
            uAxisZUp: [0, 1, 0],
            normalZUp: [1, 0, 0],
            widthM: wY,
            heightM: spanZ,
            studSpacingM: STUD_SPACING_M,
            source: "derived",
        },
    ];
}

function cardinalFromInwardNormal(nx: number, ny: number): "north" | "south" | "east" | "west" {
    // Inward normal pointing South (-Y) sits on the North wall, etc.
    if (Math.abs(ny) >= Math.abs(nx)) {
        return ny < 0 ? "north" : "south";
    }
    return nx < 0 ? "east" : "west";
}

/**
 * Converts structured `.stwin` `graph/walls.json` records into selectable `WallPlaneSpec` faces.
 * Keeps `uM` (`wall_s_m`) consistently measured from `p0 -> p1` and `vM` (`wall_z_m`) above `z_bottom`
 * on both `"front"` (`+normal`) and `"back"` (`-normal`) faces so overlay records remain invariant.
 */
export function convertStwinWallsToPlanes(
    records: ReadonlyArray<TwinWallRecord>,
    rooms: ReadonlyArray<TwinRoom>,
): WallPlaneSpec[] {
    const roomById = new Map<string, TwinRoom>();
    for (const r of rooms) {
        roomById.set(r.id, r);
    }

    const planes: WallPlaneSpec[] = [];
    for (const rec of records) {
        const dx = rec.p1[0] - rec.p0[0];
        const dy = rec.p1[1] - rec.p0[1];
        const widthM = Math.hypot(dx, dy);
        if (widthM < 0.2 || rec.height_m < 0.5) continue;

        const uAxis: [number, number, number] = [dx / widthM, dy / widthM, 0];
        const nLen = Math.hypot(rec.normal[0], rec.normal[1]) || 1;
        const nx = rec.normal[0] / nLen;
        const ny = rec.normal[1] / nLen;
        const halfThick =
            typeof rec.thickness_m === "number" && rec.thickness_m > 0 ? rec.thickness_m * 0.5 : 0;
        const studSpacingM =
            typeof rec.stud_spacing_m === "number" && rec.stud_spacing_m > 0.05
                ? rec.stud_spacing_m
                : STUD_SPACING_M;
        const studOffsetsM =
            Array.isArray(rec.stud_offsets_m) && rec.stud_offsets_m.length > 0
                ? rec.stud_offsets_m.filter((s) => Number.isFinite(s) && s >= 0 && s <= widthM)
                : undefined;
        const openings = Array.isArray(rec.openings) && rec.openings.length > 0 ? rec.openings : undefined;

        const frontRoomId = rec.room_ids[0] ?? rec.floor_id;
        const frontRoomName = roomById.get(frontRoomId)?.name ?? frontRoomId;
        const frontSide = cardinalFromInwardNormal(nx, ny);
        const baseLabel =
            rec.label?.trim() ||
            rec.name?.trim() ||
            `${frontRoomName} · ${frontSide[0]!.toUpperCase()}${frontSide.slice(1)} Wall`;
        const isInteriorPartition = !rec.is_exterior && rec.room_ids.length >= 2;

        planes.push({
            id: rec.wall_id,
            wallId: rec.wall_id,
            wallSide: "front",
            roomId: frontRoomId,
            roomIds: rec.room_ids.length > 0 ? [...rec.room_ids] : [frontRoomId],
            roomName: frontRoomName,
            floorId: rec.floor_id,
            isExterior: Boolean(rec.is_exterior),
            side: frontSide,
            label: isInteriorPartition ? `${baseLabel} (Side A)` : baseLabel,
            originZUp: [rec.p0[0] + nx * halfThick, rec.p0[1] + ny * halfThick, rec.z_bottom],
            uAxisZUp: uAxis,
            normalZUp: [nx, ny, 0],
            widthM,
            heightM: rec.height_m,
            thicknessM: rec.thickness_m,
            studSpacingM,
            studOffsetsM,
            openings,
            source: "stwin",
        });

        // Shared interior partition wall (NOT exterior walls): expose the back face (`-normal`) too!
        if (isInteriorPartition) {
            const backRoomId = rec.room_ids[1]!;
            const backRoomName = roomById.get(backRoomId)?.name ?? backRoomId;
            const backSide = cardinalFromInwardNormal(-nx, -ny);
            planes.push({
                id: `${rec.wall_id}:back`,
                wallId: rec.wall_id,
                wallSide: "back",
                roomId: backRoomId,
                roomIds: [...rec.room_ids],
                roomName: backRoomName,
                floorId: rec.floor_id,
                isExterior: false,
                side: backSide,
                label: `${baseLabel} (Side B)`,
                originZUp: [rec.p0[0] - nx * halfThick, rec.p0[1] - ny * halfThick, rec.z_bottom],
                uAxisZUp: uAxis,
                normalZUp: [-nx, -ny, 0],
                widthM,
                heightM: rec.height_m,
                thicknessM: rec.thickness_m,
                studSpacingM,
                studOffsetsM,
                openings,
                source: "stwin",
            });
        }
    }
    return planes;
}

export function extractAllInteriorWalls(
    scene: TwinSceneResponse,
    stwinWalls?: ReadonlyArray<TwinWallRecord> | null,
): WallPlaneSpec[] {
    if (stwinWalls && stwinWalls.length > 0) {
        const fromStwin = convertStwinWallsToPlanes(stwinWalls, scene.rooms);
        if (fromStwin.length > 0) return fromStwin;
    }
    const walls: WallPlaneSpec[] = [];
    for (const r of scene.rooms) {
        walls.push(...extractRoomWalls(r));
    }
    return walls;
}

/** Resolves a wall plane by `(wallId, wallSide)` across both `.stwin` and legacy derived wall lists */
export function findWallPlaneForOverlay(
    wallId: string,
    wallSide: WallSide | undefined,
    wallsById: ReadonlyMap<string, WallPlaneSpec>,
): WallPlaneSpec | null {
    if (wallSide === "back") {
        const back = wallsById.get(`${wallId}:back`);
        if (back) return back;
    }
    const direct = wallsById.get(wallId);
    if (direct) return direct;
    for (const w of wallsById.values()) {
        if (w.wallId === wallId && (!wallSide || w.wallSide === wallSide)) return w;
    }
    return null;
}

/** Converts `.stwin` `graph/wiring.json` records into `TwinConnection` entries for dynamic 3D wire rendering */
export function convertStwinWireRecordsToConnections(wires: ReadonlyArray<TwinWireRecord>): TwinConnection[] {
    const out: TwinConnection[] = [];
    for (const w of wires) {
        if (!Array.isArray(w.points_bldg_z_up) || w.points_bldg_z_up.length < 2) continue;
        const amps = w.amperage ?? w.amperes ?? null;
        out.push({
            edge_id: w.wire_id || w.edge_id || undefined,
            source_asset_id: w.panel_asset_id ?? null,
            domain: w.domain || "electrical",
            label: w.label || (w.breaker_slot != null ? `Breaker #${w.breaker_slot}` : w.wire_id),
            verification_tier: w.verification_status ?? "estimated",
            amperes: amps,
            gauge_awg: w.gauge_awg ?? null,
            circuit_id: w.circuit_id ?? null,
            cable_type: w.cable_type ?? null,
            points_bldg_z_up: w.points_bldg_z_up,
        });
    }
    return out;
}

/** Returns true if wall-local `(uM, vM)` falls inside a door/window opening (with optional clearance padding) */
export function isInsideWallOpening(
    uM: number,
    vM: number,
    wall: WallPlaneSpec,
    padM = 0.06,
): TwinWallOpening | null {
    if (!wall.openings?.length) return null;
    for (const op of wall.openings) {
        const sMin = Math.min(op.s0_m, op.s1_m) - padM;
        const sMax = Math.max(op.s0_m, op.s1_m) + padM;
        // Support both absolute building Z (`sill_z >= originZUp[2]`) and wall-local Z above `z_bottom`
        const sillLocal =
            op.sill_z >= wall.originZUp[2] - 0.05 && op.head_z > wall.heightM + 0.1
                ? op.sill_z - wall.originZUp[2]
                : op.sill_z;
        const headLocal =
            op.sill_z >= wall.originZUp[2] - 0.05 && op.head_z > wall.heightM + 0.1
                ? op.head_z - wall.originZUp[2]
                : op.head_z;
        if (uM >= sMin && uM <= sMax && vM >= sillLocal - padM && vM <= headLocal + padM) {
            return op;
        }
    }
    return null;
}

/** Projects wall-local (uM, vM) + optional outset along normal into canonical Building Z-up meters */
export function wallUvToWorldZUp(
    wall: WallPlaneSpec,
    uM: number,
    vM: number,
    outsetM = 0.015,
): [number, number, number] {
    return [
        wall.originZUp[0] + wall.uAxisZUp[0] * uM + wall.normalZUp[0] * outsetM,
        wall.originZUp[1] + wall.uAxisZUp[1] * uM + wall.normalZUp[1] * outsetM,
        wall.originZUp[2] + vM,
    ];
}

/** Projects a 3D Building Z-up point onto wall-local (uM, vM) */
export function worldZUpToWallUv(wall: WallPlaneSpec, ptZUp: [number, number, number]): [number, number] {
    const dx = ptZUp[0] - wall.originZUp[0];
    const dy = ptZUp[1] - wall.originZUp[1];
    const dz = ptZUp[2] - wall.originZUp[2];
    const uM = dx * wall.uAxisZUp[0] + dy * wall.uAxisZUp[1] + dz * wall.uAxisZUp[2];
    const vM = dz;
    return [uM, vM];
}

/**
 * Snaps wall-local (uM, vM) cleanly to the uniform grid:
 * - `"stud_16in"`: 16" horizontal stud bays (0.4064m) + 4" vertical increments (with magnetic pull to NEC heights 15"/44"/48"/60"!)
 * - `"fine_4in"`: 4" uniform horizontal & vertical grid (0.1016m)
 */
export function snapToWallGrid(
    uM: number,
    vM: number,
    wall: WallPlaneSpec,
    gridMode: WallGridMode,
    magnetizeHeights = true,
): { uM: number; vM: number } {
    const marginU = Math.min(0.18, wall.widthM * 0.2);
    const studStep = wall.studSpacingM > 0.05 ? wall.studSpacingM : STUD_SPACING_M;
    const stepU = gridMode === "stud_16in" ? studStep : FINE_GRID_M;
    const stepV = FINE_GRID_M;

    const clampedU = Math.max(marginU, Math.min(wall.widthM - marginU, uM));
    let snappedU: number;
    if (gridMode === "stud_16in" && wall.studOffsetsM && wall.studOffsetsM.length > 0) {
        // Snap directly to the nearest as-built stud centerline from `graph/walls.json`!
        let bestS = wall.studOffsetsM[0]!;
        let bestDist = Math.abs(clampedU - bestS);
        for (const s of wall.studOffsetsM) {
            const d = Math.abs(clampedU - s);
            if (d < bestDist) {
                bestDist = d;
                bestS = s;
            }
        }
        snappedU = Math.max(marginU, Math.min(wall.widthM - marginU, bestS));
    } else {
        snappedU = Math.max(marginU, Math.min(wall.widthM - marginU, Math.round(clampedU / stepU) * stepU));
    }

    const minV = 0.2;
    const maxV = Math.max(minV + 0.2, wall.heightM - 0.18);
    let clampedV = Math.max(minV, Math.min(maxV, vM));

    if (magnetizeHeights) {
        for (const preset of NEC_HEIGHT_PRESETS) {
            if (Math.abs(clampedV - preset.heightM) <= 0.08 && preset.heightM <= maxV) {
                clampedV = preset.heightM;
                return {
                    uM: Math.round(snappedU * 1000) / 1000,
                    vM: Math.round(clampedV * 1000) / 1000,
                };
            }
        }
    }

    const snappedV = Math.max(minV, Math.min(maxV, Math.round(clampedV / stepV) * stepV));
    return {
        uM: Math.round(snappedU * 1000) / 1000,
        vM: Math.round(snappedV * 1000) / 1000,
    };
}

/** Finds the closest matching interior room wall when the user clicks a 3D wall surface */
export function pickWallFromClick(
    pointZUp: [number, number, number],
    normalZUp: [number, number, number] | null,
    walls: ReadonlyArray<WallPlaneSpec>,
    preferredFloorId?: string,
): WallPlaneSpec | null {
    let best: { wall: WallPlaneSpec; score: number } | null = null;

    for (const w of walls) {
        if (preferredFloorId && preferredFloorId !== "all" && w.floorId !== preferredFloorId) {
            continue;
        }
        const [u, v] = worldZUpToWallUv(w, pointZUp);
        if (u < -0.35 || u > w.widthM + 0.35 || v < -0.35 || v > w.heightM + 0.35) continue;

        const dx = pointZUp[0] - w.originZUp[0];
        const dy = pointZUp[1] - w.originZUp[1];
        const planeDist = Math.abs(dx * w.normalZUp[0] + dy * w.normalZUp[1]);
        if (planeDist > 0.65) continue;

        let normalBonus = 0;
        if (normalZUp) {
            const dot =
                normalZUp[0] * w.normalZUp[0] + normalZUp[1] * w.normalZUp[1] + normalZUp[2] * w.normalZUp[2];
            if (dot > 0.5) normalBonus = -0.4;
            else if (dot < -0.5) normalBonus = 0.5;
        }

        const score = planeDist + normalBonus;
        if (!best || score < best.score) {
            best = { wall: w, score };
        }
    }

    return best?.wall ?? null;
}

/**
 * Generates clean framing-aligned wire waypoints on a wall connecting all fixtures on that wall
 * (either via the ceiling top-plate, mid-wall horizontal chase, or floor/joist bay!).
 */
export function buildAutoWallWireRun(
    wall: WallPlaneSpec,
    fixtures: ReadonlyArray<TwinWallFixture>,
    chaseLevel: WallChaseLevel,
    circuit: HouseCircuit | null,
): TwinCustomWireRun | null {
    const onWall = fixtures
        .filter(
            (f) =>
                (f.wallId === wall.wallId || f.wallId === wall.id) &&
                (f.wallSide ?? "front") === wall.wallSide,
        )
        .sort((a, b) => a.uM - b.uM);
    if (onWall.length === 0) return null;

    const chaseV =
        chaseLevel === "ceiling"
            ? Math.max(0.5, wall.heightM - 0.14)
            : chaseLevel === "floor"
              ? 0.14
              : 15 * INCH_TO_M;

    const waypointsUv: Array<[number, number]> = [];

    // Entry home-run drop on left-most stud bay from ceiling or floor joist cavity
    const first = onWall[0]!;
    const entryV = chaseLevel === "floor" ? 0.06 : Math.max(0.6, wall.heightM - 0.06);
    waypointsUv.push([first.uM, entryV]);
    waypointsUv.push([first.uM, chaseV]);

    for (let i = 0; i < onWall.length; i += 1) {
        const fx = onWall[i]!;
        if (i > 0) {
            waypointsUv.push([fx.uM, chaseV]);
        }
        if (Math.abs(fx.vM - chaseV) > 0.03) {
            waypointsUv.push([fx.uM, fx.vM]);
            // Return back to horizontal chase if more fixtures follow along the wall
            if (i < onWall.length - 1 && chaseLevel !== "midwall") {
                waypointsUv.push([fx.uM, chaseV]);
            }
        }
    }

    const amps =
        circuit?.amperes ??
        onWall.reduce((m, f) => Math.max(m, f.amperes ?? WALL_FIXTURE_META[f.kind].defaultAmps), 15);

    return {
        id: `wire_${wall.id}_${Date.now().toString(36)}`,
        wallId: wall.wallId,
        wallSide: wall.wallSide,
        roomId: wall.roomId,
        floorId: wall.floorId,
        label: circuit
            ? `Breaker #${circuit.positions.join("–")} · ${circuit.label_verbatim}`
            : `${wall.roomName} ${amps}A Wall Run`,
        circuitId: circuit?.id ?? onWall[0]?.circuitId ?? null,
        amperes: amps,
        verificationTier: "estimated",
        waypointsUv,
    };
}

function sanitizeWallWiringState(raw: unknown): TwinWallWiringState {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_WALL_WIRING_STATE;
    const container =
        (raw as Record<string, unknown>).value &&
        typeof (raw as Record<string, unknown>).value === "object" &&
        !Array.isArray((raw as Record<string, unknown>).value)
            ? ((raw as Record<string, unknown>).value as Record<string, unknown>)
            : (raw as Record<string, unknown>);

    const fixturesRaw = Array.isArray(container.fixtures) ? container.fixtures : [];
    const wireRunsRaw = Array.isArray(container.wireRuns) ? container.wireRuns : [];

    const fixtures: TwinWallFixture[] = fixturesRaw
        .filter((f): f is Record<string, unknown> =>
            Boolean(f && typeof f === "object" && typeof (f as Record<string, unknown>).id === "string"),
        )
        .map((f) => {
            const rawU = f.uM ?? f.wall_s_m;
            const rawV = f.vM ?? f.wall_z_m;
            const rawWallId = f.wallId ?? f.wall_id;
            const rawSide = f.wallSide ?? f.wall_side;
            const rawKind = String(f.kind ?? "outlet_15a");
            return {
                id: String(f.id),
                wallId: String(rawWallId ?? ""),
                wallSide: rawSide === "back" ? "back" : "front",
                roomId: String(f.roomId ?? ""),
                floorId: String(f.floorId ?? "fl_main"),
                kind: (rawKind in WALL_FIXTURE_META ? rawKind : "outlet_15a") as WallFixtureKind,
                catalogId: typeof f.catalogId === "string" ? f.catalogId : null,
                label: String(f.label || WALL_FIXTURE_META.outlet_15a.shortLabel),
                uM: Number.isFinite(Number(rawU)) ? Number(rawU) : 0.6,
                vM: Number.isFinite(Number(rawV)) ? Number(rawV) : 15 * INCH_TO_M,
                circuitId: typeof f.circuitId === "string" ? f.circuitId : null,
                amperes: typeof f.amperes === "number" ? f.amperes : null,
                linkedResourceId: typeof f.linkedResourceId === "string" ? f.linkedResourceId : null,
                createdAt: typeof f.createdAt === "string" ? f.createdAt : new Date().toISOString(),
            };
        });

    const wireRuns: TwinCustomWireRun[] = wireRunsRaw
        .filter((w): w is Record<string, unknown> =>
            Boolean(w && typeof w === "object" && Array.isArray((w as Record<string, unknown>).waypointsUv)),
        )
        .map((w) => {
            const rawSide = w.wallSide ?? w.wall_side;
            return {
                id: String(w.id),
                wallId: String(w.wallId ?? w.wall_id ?? ""),
                wallSide: rawSide === "back" ? "back" : "front",
                roomId: String(w.roomId ?? ""),
                floorId: String(w.floorId ?? "fl_main"),
                label: String(w.label || "Wall Circuit Run"),
                circuitId: typeof w.circuitId === "string" ? w.circuitId : null,
                overridesWireId: typeof w.overridesWireId === "string" ? w.overridesWireId : null,
                amperes: Number.isFinite(Number(w.amperes)) ? Number(w.amperes) : 20,
                verificationTier: w.verificationTier === "verified" ? "verified" : "estimated",
                waypointsUv: (w.waypointsUv as unknown[])
                    .filter((pt): pt is [unknown, unknown] => Array.isArray(pt) && pt.length === 2)
                    .map((pt) => [Number(pt[0]), Number(pt[1])] as [number, number]),
            };
        });

    return { version: 1, fixtures, wireRuns };
}

export async function loadTwinWallWiringState(): Promise<TwinWallWiringState> {
    try {
        const res = await api.getPreference(PREF_API_KEY);
        const parsed = sanitizeWallWiringState(res);
        if (parsed.fixtures.length > 0 || parsed.wireRuns.length > 0) {
            try {
                window.localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
            } catch {
                // ignore storage quota
            }
            return parsed;
        }
    } catch {
        // fallback to localStorage
    }
    try {
        const local = window.localStorage.getItem(STORAGE_KEY);
        if (local) return sanitizeWallWiringState(JSON.parse(local));
    } catch {
        // ignore parse errors
    }
    return EMPTY_WALL_WIRING_STATE;
}

export async function saveTwinWallWiringState(state: TwinWallWiringState): Promise<void> {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
        // ignore
    }
    try {
        await api.putPreference(PREF_API_KEY, state as unknown as Record<string, unknown>);
    } catch {
        // non-fatal offline fallback
    }
}
