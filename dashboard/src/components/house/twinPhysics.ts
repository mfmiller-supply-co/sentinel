import type {
    TwinHorizontalBarrierSpec,
    TwinLightingFixtureSpec,
    TwinMaterialsResponse,
    TwinRfEmitterSpec,
    TwinWallRecord,
} from "./twinTypes";
import { computeFloorRfHeatmapWasm, isTwinWasmReady } from "./twinWasm";

export type RfBandKey = "2.4ghz" | "5ghz" | "6ghz";

export interface RfHeatmapResult {
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    zFloor: number;
    band: RfBandKey;
    emitterCount: number;
    /** Percentage of floor area with strong signal (>= -65 dBm) */
    strongCoveragePct: number;
}

const BAND_FSPL_1M_DB: Record<RfBandKey, number> = {
    "2.4ghz": 40.05,
    "5ghz": 46.42,
    "6ghz": 48.0,
};

function defaultWallAttenDb(band: RfBandKey): number {
    return band === "2.4ghz" ? 3.2 : band === "5ghz" ? 4.5 : 5.5;
}

/**
 * 2D segment-segment intersection parameter check:
 * Returns `{ tRay, sWallM }` if segment `A -> B` crosses wall `p0 -> p1` strictly inside both segments.
 */
function intersectRayWall2D(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    p0x: number,
    p0y: number,
    p1x: number,
    p1y: number,
    wallLen: number,
): { tRay: number; sWallM: number } | null {
    const rdx = bx - ax;
    const rdy = by - ay;
    const wdx = p1x - p0x;
    const wdy = p1y - p0y;
    const denom = rdx * wdy - rdy * wdx;
    if (Math.abs(denom) < 1e-7) return null;

    const qpx = p0x - ax;
    const qpy = p0y - ay;
    const t = (qpx * wdy - qpy * wdx) / denom;
    if (t <= 0.002 || t >= 0.998) return null;

    const u = (qpx * rdy - qpy * rdx) / denom;
    if (u < 0 || u > 1) return null;

    return { tRay: t, sWallM: u * wallLen };
}

/** Slab-method 3D segment vs AABB intersection test for horizontal barriers (floor decks, steel beam, HVAC stacks) */
function segmentIntersectsAabb(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    min: [number, number, number],
    max: [number, number, number],
): boolean {
    let tMin = 0.001;
    let tMax = 0.999;

    const axes: Array<[number, number, number, number]> = [
        [ax, bx - ax, min[0], max[0]],
        [ay, by - ay, min[1], max[1]],
        [az, bz - az, min[2], max[2]],
    ];
    for (const [orig, dir, lo, hi] of axes) {
        if (Math.abs(dir) < 1e-7) {
            if (orig < lo || orig > hi) return false;
        } else {
            let t1 = (lo - orig) / dir;
            let t2 = (hi - orig) / dir;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
            }
            tMin = Math.max(tMin, t1);
            tMax = Math.min(tMax, t2);
            if (tMin > tMax) return false;
        }
    }
    return tMax >= tMin;
}

/**
 * Evaluates received signal strength (dBm) at a 3D Building Z-up point from a single RF emitter
 * using ITU-R P.2040 wall, opening, and horizontal barrier attenuation.
 */
export function evaluateRssiDbm(
    emitter: TwinRfEmitterSpec,
    targetX: number,
    targetY: number,
    targetZ: number,
    walls: ReadonlyArray<TwinWallRecord>,
    barriers: ReadonlyArray<TwinHorizontalBarrierSpec>,
    band: RfBandKey = "5ghz",
): number {
    const [ex, ey, ez] = emitter.position_bldg_z_up;
    const dx = targetX - ex;
    const dy = targetY - ey;
    const dz = targetZ - ez;
    const dist = Math.max(0.45, Math.hypot(dx, dy, dz));

    const bandSpec = emitter.bands?.[band];
    const txDbm = bandSpec?.tx_power_dbm ?? (band === "5ghz" ? 22 : 20);
    const gainDbi = bandSpec?.antenna_gain_dbi ?? 4.5;
    const eirpDbm = txDbm + gainDbi;

    // Free-space path loss + gentle indoor multipath slope (n = 2.15)
    let lossDb = BAND_FSPL_1M_DB[band] + 21.5 * Math.log10(dist);

    // Wall + opening attenuation along the 3D line of sight
    for (const wall of walls) {
        const wLen = wall.length_m ?? Math.hypot(wall.p1[0] - wall.p0[0], wall.p1[1] - wall.p0[1]);
        if (wLen < 0.1) continue;

        const hit = intersectRayWall2D(
            ex,
            ey,
            targetX,
            targetY,
            wall.p0[0],
            wall.p0[1],
            wall.p1[0],
            wall.p1[1],
            wLen,
        );
        if (!hit) continue;

        const zAtHit = ez + dz * hit.tRay;
        if (zAtHit < wall.z_bottom - 0.05 || zAtHit > wall.z_bottom + wall.height_m + 0.05) {
            continue;
        }

        // Check if ray passes through a door or window opening (lower attenuation than solid wall)
        let appliedOpening = false;
        if (wall.openings && wall.openings.length > 0) {
            const zLocal = zAtHit - wall.z_bottom;
            for (const op of wall.openings) {
                const sMin = Math.min(op.s0_m, op.s1_m);
                const sMax = Math.max(op.s0_m, op.s1_m);
                const isAbsZ = op.sill_z >= wall.z_bottom - 0.05 && op.head_z > wall.height_m + 0.1;
                const sill = isAbsZ ? op.sill_z - wall.z_bottom : op.sill_z;
                const head = isAbsZ ? op.head_z - wall.z_bottom : op.head_z;
                if (hit.sWallM >= sMin && hit.sWallM <= sMax && zLocal >= sill && zLocal <= head) {
                    const opLoss = op.rf_attenuation_db?.[band] ?? (op.kind === "window" ? 2.5 : 0.8);
                    lossDb += opLoss;
                    appliedOpening = true;
                    break;
                }
            }
        }
        if (!appliedOpening) {
            lossDb += wall.rf_attenuation_db?.[band] ?? defaultWallAttenDb(band);
        }
    }

    // Horizontal barriers (floor slabs, W12x22 center steel I-beam, HVAC stacks)
    for (const barrier of barriers) {
        if (
            segmentIntersectsAabb(ex, ey, ez, targetX, targetY, targetZ, barrier.bbox_min, barrier.bbox_max)
        ) {
            lossDb += barrier.rf_attenuation_db?.[band] ?? 6.5;
        }
    }

    return eirpDbm - lossDb;
}

/** Maps received RSSI (dBm) into a crisp architectural RGBA color for the floor RF heatmap */
function rssiToRgba(dbm: number): [number, number, number, number] {
    if (dbm < -86) return [0, 0, 0, 0];
    // Clamp [-86 .. -44] -> [0 .. 1]
    const t = Math.max(0, Math.min(1, (dbm + 86) / 42));
    let r: number;
    let g: number;
    let b: number;
    if (t >= 0.72) {
        // Strong: vivid emerald (#10b981) -> bright mint (#34d399)
        const k = (t - 0.72) / 0.28;
        r = 16 + k * 36;
        g = 185 + k * 42;
        b = 129 + k * 24;
    } else if (t >= 0.48) {
        // Good: cyan (#22d3ee) -> emerald (#10b981)
        const k = (t - 0.48) / 0.24;
        r = 34 - k * 18;
        g = 211 - k * 26;
        b = 238 - k * 109;
    } else if (t >= 0.24) {
        // Fair: amber (#f59e0b) -> cyan (#22d3ee)
        const k = (t - 0.24) / 0.24;
        r = 245 - k * 211;
        g = 158 + k * 53;
        b = 11 + k * 227;
    } else {
        // Weak / shadowed: red (#ef4444) -> amber (#f59e0b)
        const k = t / 0.24;
        r = 239 + k * 6;
        g = 68 + k * 90;
        b = 68 - k * 57;
    }
    const alpha = Math.round((0.18 + t * 0.46) * 255);
    return [Math.round(r), Math.round(g), Math.round(b), alpha];
}

/**
 * Generates an ITU-R P.2040 RF signal heatmap texture for a floor plane (e.g. `fl_main` or `fl_lower`)
 * using real walls, door/window openings, floor slabs, steel beam, HVAC stacks, and AP emitters.
 */
export function computeFloorRfHeatmap(opts: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    zFloor: number;
    evalHeightAboveFloorM?: number;
    emitters: ReadonlyArray<TwinRfEmitterSpec>;
    walls: ReadonlyArray<TwinWallRecord>;
    barriers: ReadonlyArray<TwinHorizontalBarrierSpec>;
    band?: RfBandKey;
    width?: number;
    height?: number;
}): RfHeatmapResult | null {
    const {
        minX,
        maxX,
        minY,
        maxY,
        zFloor,
        evalHeightAboveFloorM = 1.15,
        emitters,
        walls,
        barriers,
        band = "5ghz",
        width = isTwinWasmReady() ? 144 : 112,
        height = isTwinWasmReady() ? 56 : 40,
    } = opts;
    if (emitters.length === 0 || maxX - minX < 1 || maxY - minY < 1) return null;

    const evalZ = zFloor + evalHeightAboveFloorM;
    const wasmResult = computeFloorRfHeatmapWasm({
        minX,
        maxX,
        minY,
        maxY,
        evalZ,
        fspl1mDb: BAND_FSPL_1M_DB[band],
        width,
        height,
        band,
        defaultWallAtten: defaultWallAttenDb(band),
        emitters,
        walls,
        barriers,
    });
    if (wasmResult) {
        return {
            width,
            height,
            rgba: wasmResult.rgba,
            minX,
            maxX,
            minY,
            maxY,
            zFloor,
            band,
            emitterCount: emitters.length,
            strongCoveragePct: wasmResult.strongCoveragePct,
        };
    }

    const rgba = new Uint8ClampedArray(width * height * 4);
    let strongCells = 0;
    const totalCells = width * height;

    for (let row = 0; row < height; row += 1) {
        // Flip V so CanvasTexture top (row 0) maps cleanly to North (+Y in Building Z-up => -Z in glTF)
        const vFrac = 1 - (row + 0.5) / height;
        const py = minY + vFrac * (maxY - minY);
        for (let col = 0; col < width; col += 1) {
            const uFrac = (col + 0.5) / width;
            const px = minX + uFrac * (maxX - minX);

            let bestDbm = -120;
            for (const em of emitters) {
                const dbm = evaluateRssiDbm(em, px, py, evalZ, walls, barriers, band);
                if (dbm > bestDbm) bestDbm = dbm;
            }
            if (bestDbm >= -65) strongCells += 1;

            const [r, g, b, a] = rssiToRgba(bestDbm);
            const idx = (row * width + col) * 4;
            rgba[idx] = r;
            rgba[idx + 1] = g;
            rgba[idx + 2] = b;
            rgba[idx + 3] = a;
        }
    }

    return {
        width,
        height,
        rgba,
        minX,
        maxX,
        minY,
        maxY,
        zFloor,
        band,
        emitterCount: emitters.length,
        strongCoveragePct: Math.round((strongCells / Math.max(1, totalCells)) * 100),
    };
}

/** Converts physical correlated color temperature (Kelvin, 1800K..10000K) to a CSS hex color */
export function kelvinToHex(kelvin: number): string {
    const k = Math.max(1800, Math.min(10000, kelvin)) / 100;
    let r: number;
    let g: number;
    let b: number;

    if (k <= 66) {
        r = 255;
        g = 99.4708025861 * Math.log(k) - 161.1195681661;
        b = k <= 19 ? 0 : 138.5177312231 * Math.log(k - 10) - 305.0447927307;
    } else {
        r = 329.698727446 * Math.pow(k - 60, -0.1332047592);
        g = 288.1221695283 * Math.pow(k - 60, -0.0755148492);
        b = 255;
    }

    const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
    const hex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
    return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** Scales Three.js light intensity from physical lumens & room surface LRV reflectance */
export function computePhysicalFixtureIntensity(
    fixture: TwinLightingFixtureSpec | undefined,
    roomLrv: number | undefined,
    baseIntensity: number,
): number {
    const lumensFactor =
        fixture && typeof fixture.lumens === "number" && fixture.lumens > 0
            ? Math.max(0.55, Math.min(2.1, Math.sqrt(fixture.lumens / 900)))
            : 1.0;
    const lrvFactor = roomLrvBounceMultiplier(roomLrv);
    return baseIntensity * lumensFactor * lrvFactor;
}

/** Returns a subtle interior bounce multiplier from room surface average LRV (`0.1..0.9`) */
export function roomLrvBounceMultiplier(averageLrv: number | null | undefined): number {
    if (typeof averageLrv !== "number" || !Number.isFinite(averageLrv)) return 1.0;
    const clamped = Math.max(0.15, Math.min(0.9, averageLrv));
    // Neutral around 0.55 LRV -> 1.0x; bright rooms bounce ~1.22x, dark rooms absorb ~0.78x
    return 0.72 + clamped * 0.55;
}

/** Builds quick lookup maps from `TwinMaterialsResponse` for the 3D engine */
export function indexMaterialsMetadata(materials: TwinMaterialsResponse | null | undefined): {
    roomLrvById: Map<string, number>;
    fixtureByAssetId: Map<string, TwinLightingFixtureSpec>;
} {
    const roomLrvById = new Map<string, number>();
    const fixtureByAssetId = new Map<string, TwinLightingFixtureSpec>();
    if (!materials) return { roomLrvById, fixtureByAssetId };

    for (const rs of materials.room_surfaces ?? []) {
        if (typeof rs.average_lrv === "number" && Number.isFinite(rs.average_lrv)) {
            roomLrvById.set(rs.room_id, rs.average_lrv);
        }
    }
    for (const fx of materials.lighting_fixtures ?? []) {
        if (fx.asset_id) {
            fixtureByAssetId.set(fx.asset_id, fx);
        }
    }
    return { roomLrvById, fixtureByAssetId };
}
