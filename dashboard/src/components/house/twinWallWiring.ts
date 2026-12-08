import { api, type HouseCircuit } from "../../api/client";
import type { TwinRoom, TwinSceneResponse } from "./twinTypes";

export type WallFixtureKind =
    | "outlet_15a"
    | "outlet_20a"
    | "gfci"
    | "switch_1g"
    | "switch_2g"
    | "dimmer"
    | "usb_outlet"
    | "outlet_240v";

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
    dimmer: {
        kind: "dimmer",
        label: "Smart Dimmer Switch",
        shortLabel: "Dimmer",
        defaultHeightM: 48 * INCH_TO_M,
        defaultAmps: 15,
        accentHex: "#34d399",
        isSwitch: true,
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
    id: string;
    roomId: string;
    roomName: string;
    floorId: string;
    side: "north" | "south" | "east" | "west";
    label: string;
    /** Bottom-left corner of the interior wall face in Building Z-up meters */
    originZUp: [number, number, number];
    /** Unit vector along the wall from left -> right in Building Z-up */
    uAxisZUp: [number, number, number];
    /** Unit inward normal pointing from the wall into the room in Building Z-up */
    normalZUp: [number, number, number];
    widthM: number;
    heightM: number;
}

export interface TwinWallFixture {
    id: string;
    wallId: string;
    roomId: string;
    floorId: string;
    kind: WallFixtureKind;
    label: string;
    /** Horizontal distance from wall left edge (meters) */
    uM: number;
    /** Vertical height above finished floor (meters) */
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
    roomId: string;
    floorId: string;
    label: string;
    circuitId?: string | null;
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
        },
        {
            id: `${room.id}:south`,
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
        },
        {
            id: `${room.id}:east`,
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
        },
        {
            id: `${room.id}:west`,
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
        },
    ];
}

export function extractAllInteriorWalls(scene: TwinSceneResponse): WallPlaneSpec[] {
    const walls: WallPlaneSpec[] = [];
    for (const r of scene.rooms) {
        walls.push(...extractRoomWalls(r));
    }
    return walls;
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
    const stepU = gridMode === "stud_16in" ? STUD_SPACING_M : FINE_GRID_M;
    const stepV = FINE_GRID_M;

    const clampedU = Math.max(marginU, Math.min(wall.widthM - marginU, uM));
    const snappedU = Math.max(marginU, Math.min(wall.widthM - marginU, Math.round(clampedU / stepU) * stepU));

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
    const onWall = fixtures.filter((f) => f.wallId === wall.id).sort((a, b) => a.uM - b.uM);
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
        wallId: wall.id,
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
        .filter((f): f is TwinWallFixture =>
            Boolean(f && typeof f === "object" && typeof (f as TwinWallFixture).id === "string"),
        )
        .map((f) => ({
            id: String(f.id),
            wallId: String(f.wallId),
            roomId: String(f.roomId),
            floorId: String(f.floorId || "fl_main"),
            kind: f.kind in WALL_FIXTURE_META ? f.kind : "outlet_15a",
            label: String(f.label || WALL_FIXTURE_META.outlet_15a.shortLabel),
            uM: Number.isFinite(Number(f.uM)) ? Number(f.uM) : 0.6,
            vM: Number.isFinite(Number(f.vM)) ? Number(f.vM) : 15 * INCH_TO_M,
            circuitId: f.circuitId ?? null,
            amperes: typeof f.amperes === "number" ? f.amperes : null,
            linkedResourceId: f.linkedResourceId ?? null,
            createdAt: typeof f.createdAt === "string" ? f.createdAt : new Date().toISOString(),
        }));

    const wireRuns: TwinCustomWireRun[] = wireRunsRaw
        .filter((w): w is TwinCustomWireRun =>
            Boolean(w && typeof w === "object" && Array.isArray((w as TwinCustomWireRun).waypointsUv)),
        )
        .map((w) => ({
            id: String(w.id),
            wallId: String(w.wallId),
            roomId: String(w.roomId),
            floorId: String(w.floorId || "fl_main"),
            label: String(w.label || "Wall Circuit Run"),
            circuitId: w.circuitId ?? null,
            amperes: Number.isFinite(Number(w.amperes)) ? Number(w.amperes) : 20,
            verificationTier: w.verificationTier === "verified" ? "verified" : "estimated",
            waypointsUv: w.waypointsUv
                .filter((pt) => Array.isArray(pt) && pt.length === 2)
                .map((pt) => [Number(pt[0]), Number(pt[1])] as [number, number]),
        }));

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
