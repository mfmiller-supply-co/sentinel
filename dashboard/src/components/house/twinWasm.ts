import type { TwinHorizontalBarrierSpec, TwinRfEmitterSpec, TwinWallRecord } from "./twinTypes";

export interface SpackEntry {
    path: string;
    buffer: ArrayBuffer;
}

interface TwinWasmExports {
    memory: WebAssembly.Memory;
    wasm_alloc: (byteLen: number) => number;
    wasm_free: (ptr: number, byteLen: number) => void;
    index_spack_v1: (bufPtr: number, bufLen: number, outTablePtr: number, maxEntries: number) => number;
    compute_rf_heatmap: (
        minX: number,
        maxX: number,
        minY: number,
        maxY: number,
        evalZ: number,
        fspl1mDb: number,
        width: number,
        height: number,
        emittersPtr: number,
        emitterCount: number,
        wallsPtr: number,
        wallCount: number,
        openingsPtr: number,
        openingCount: number,
        barriersPtr: number,
        barrierCount: number,
        outRgbaPtr: number,
    ) => number;
    transform_vertices_batch: (
        positionsPtr: number,
        normalsPtr: number,
        vertexCount: number,
        mat4Ptr: number,
        normMat3Ptr: number,
    ) => void;
}

const WASM_URL = "/wasm/sentinel_twin_wasm.wasm";
const textDecoder = new TextDecoder();

let wasmExports: TwinWasmExports | null = null;
let wasmInitPromise: Promise<boolean> | null = null;

/**
 * Lazily instantiates the Rust-compiled Sentinel 3D Digital Twin WASM accelerator (`~22 KB`).
 * Safe to call repeatedly; gracefully returns `false` in environments without WASM fetch support (e.g. jsdom).
 */
export function initTwinWasm(): Promise<boolean> {
    if (wasmExports) return Promise.resolve(true);
    if (wasmInitPromise) return wasmInitPromise;
    if (typeof WebAssembly === "undefined" || typeof fetch !== "function") {
        return Promise.resolve(false);
    }

    wasmInitPromise = (async () => {
        try {
            let instance: WebAssembly.Instance;
            if (typeof WebAssembly.instantiateStreaming === "function") {
                try {
                    const res = await fetch(WASM_URL, { credentials: "same-origin" });
                    if (!res.ok) return false;
                    const ct = (res.headers.get("content-type") || "").toLowerCase();
                    if (ct.includes("application/wasm")) {
                        const result = await WebAssembly.instantiateStreaming(res);
                        instance = result.instance;
                    } else {
                        const bytes = await res.arrayBuffer();
                        const result = await WebAssembly.instantiate(bytes);
                        instance = result.instance;
                    }
                } catch {
                    const res = await fetch(WASM_URL, { credentials: "same-origin" });
                    if (!res.ok) return false;
                    const bytes = await res.arrayBuffer();
                    const result = await WebAssembly.instantiate(bytes);
                    instance = result.instance;
                }
            } else {
                const res = await fetch(WASM_URL, { credentials: "same-origin" });
                if (!res.ok) return false;
                const bytes = await res.arrayBuffer();
                const result = await WebAssembly.instantiate(bytes);
                instance = result.instance;
            }
            const exp = instance.exports as unknown as TwinWasmExports;
            if (
                !exp ||
                !(exp.memory instanceof WebAssembly.Memory) ||
                typeof exp.wasm_alloc !== "function" ||
                typeof exp.compute_rf_heatmap !== "function"
            ) {
                return false;
            }
            wasmExports = exp;
            return true;
        } catch {
            return false;
        }
    })();

    return wasmInitPromise;
}

export function isTwinWasmReady(): boolean {
    return wasmExports !== null;
}

/** Allows Node/Vitest tests to instantiate the WASM module directly from raw bytes on disk. */
export async function initTwinWasmFromBytes(bytes: BufferSource): Promise<boolean> {
    try {
        const result = await WebAssembly.instantiate(bytes);
        const exp = result.instance.exports as unknown as TwinWasmExports;
        if (exp && exp.memory instanceof WebAssembly.Memory && typeof exp.wasm_alloc === "function") {
            wasmExports = exp;
            return true;
        }
    } catch {
        // ignore invalid bytes
    }
    return false;
}

function allocCopyU8(exp: TwinWasmExports, src: Uint8Array): number {
    const ptr = exp.wasm_alloc(src.byteLength);
    if (ptr === 0) throw new Error("WASM OOM");
    new Uint8Array(exp.memory.buffer, ptr, src.byteLength).set(src);
    return ptr;
}

function allocCopyF32(exp: TwinWasmExports, src: Float32Array): number {
    const ptr = exp.wasm_alloc(src.byteLength);
    if (ptr === 0) throw new Error("WASM OOM");
    new Float32Array(exp.memory.buffer, ptr, src.length).set(src);
    return ptr;
}

/**
 * Unpacks a `STPK` v1 binary floor pack into `{ path, buffer }` entries.
 * Uses the Rust WASM validator/indexer when instantiated, with a fast DataView fallback.
 */
export function unpackSpackV1(raw: ArrayBuffer): SpackEntry[] {
    if (raw.byteLength < 12) return [];
    const bytes = new Uint8Array(raw);

    const exp = wasmExports;
    if (exp && raw.byteLength <= 32 * 1024 * 1024) {
        let bufPtr = 0;
        let tablePtr = 0;
        let tableBytes = 0;
        try {
            const view = new DataView(raw);
            const expectedCount = view.getUint32(8, true);
            const maxEntries = Math.max(1, Math.min(expectedCount, 4096));
            tableBytes = maxEntries * 4 * 4;
            bufPtr = allocCopyU8(exp, bytes);
            tablePtr = exp.wasm_alloc(tableBytes);
            if (tablePtr !== 0) {
                const count = exp.index_spack_v1(bufPtr, bytes.byteLength, tablePtr, maxEntries);
                if (count >= 0) {
                    const table = new Uint32Array(exp.memory.buffer, tablePtr, count * 4);
                    const entries: SpackEntry[] = new Array<SpackEntry>(count);
                    for (let i = 0; i < count; i += 1) {
                        const base = i * 4;
                        const pathOff = table[base]!;
                        const pathLen = table[base + 1]!;
                        const bodyOff = table[base + 2]!;
                        const bodyLen = table[base + 3]!;
                        const path = textDecoder.decode(bytes.subarray(pathOff, pathOff + pathLen));
                        const buffer = raw.slice(bodyOff, bodyOff + bodyLen);
                        entries[i] = { path, buffer };
                    }
                    return entries;
                }
                return [];
            }
        } catch {
            // fall through to JS DataView parser
        } finally {
            if (tablePtr !== 0) exp.wasm_free(tablePtr, tableBytes);
            if (bufPtr !== 0) exp.wasm_free(bufPtr, bytes.byteLength);
        }
    }

    // Pure-TS DataView fallback (identical binary layout)
    if (bytes[0] !== 0x53 || bytes[1] !== 0x54 || bytes[2] !== 0x50 || bytes[3] !== 0x4b) {
        return [];
    }
    const view = new DataView(raw);
    const version = view.getUint32(4, true);
    if (version !== 1) return [];
    const count = view.getUint32(8, true);
    const entries: SpackEntry[] = [];
    let offset = 12;
    for (let i = 0; i < count; i += 1) {
        if (offset + 2 > raw.byteLength) break;
        const pathLen = view.getUint16(offset, true);
        offset += 2;
        if (offset + pathLen + 4 > raw.byteLength) break;
        const path = textDecoder.decode(bytes.subarray(offset, offset + pathLen));
        offset += pathLen;
        const bodyLen = view.getUint32(offset, true);
        offset += 4;
        if (offset + bodyLen > raw.byteLength) break;
        const buffer = raw.slice(offset, offset + bodyLen);
        offset += bodyLen;
        entries.push({ path, buffer });
    }
    return entries;
}

/**
 * Runs the ITU-R P.2040 3D RF heatmap raytracer inside the Rust WASM module.
 * Returns `null` if WASM is not yet initialized so callers can fall back seamlessly to JS.
 */
export function computeFloorRfHeatmapWasm(opts: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    evalZ: number;
    fspl1mDb: number;
    width: number;
    height: number;
    band: "2.4ghz" | "5ghz" | "6ghz";
    defaultWallAtten: number;
    emitters: ReadonlyArray<TwinRfEmitterSpec>;
    walls: ReadonlyArray<TwinWallRecord>;
    barriers: ReadonlyArray<TwinHorizontalBarrierSpec>;
}): { rgba: Uint8ClampedArray; strongCoveragePct: number } | null {
    const exp = wasmExports;
    if (!exp || opts.emitters.length === 0 || opts.width <= 0 || opts.height <= 0) return null;

    const { band, defaultWallAtten } = opts;
    const emArr = new Float32Array(opts.emitters.length * 4);
    for (let i = 0; i < opts.emitters.length; i += 1) {
        const em = opts.emitters[i]!;
        const bandSpec = em.bands?.[band];
        const txDbm = bandSpec?.tx_power_dbm ?? (band === "5ghz" ? 22 : 20);
        const gainDbi = bandSpec?.antenna_gain_dbi ?? 4.5;
        const b = i * 4;
        emArr[b] = em.position_bldg_z_up[0];
        emArr[b + 1] = em.position_bldg_z_up[1];
        emArr[b + 2] = em.position_bldg_z_up[2];
        emArr[b + 3] = txDbm + gainDbi;
    }

    const openingsFlat: number[] = [];
    const wallArr = new Float32Array(opts.walls.length * 10);
    for (let i = 0; i < opts.walls.length; i += 1) {
        const w = opts.walls[i]!;
        const wLen = w.length_m ?? Math.hypot(w.p1[0] - w.p0[0], w.p1[1] - w.p0[1]);
        const opStart = openingsFlat.length / 5;
        let opCount = 0;
        if (w.openings && w.openings.length > 0) {
            for (const op of w.openings) {
                const sMin = Math.min(op.s0_m, op.s1_m);
                const sMax = Math.max(op.s0_m, op.s1_m);
                const isAbsZ = op.sill_z >= w.z_bottom - 0.05 && op.head_z > w.height_m + 0.1;
                const sill = isAbsZ ? op.sill_z - w.z_bottom : op.sill_z;
                const head = isAbsZ ? op.head_z - w.z_bottom : op.head_z;
                const opLoss = op.rf_attenuation_db?.[band] ?? (op.kind === "window" ? 2.5 : 0.8);
                openingsFlat.push(sMin, sMax, sill, head, opLoss);
                opCount += 1;
            }
        }
        const b = i * 10;
        wallArr[b] = w.p0[0];
        wallArr[b + 1] = w.p0[1];
        wallArr[b + 2] = w.p1[0];
        wallArr[b + 3] = w.p1[1];
        wallArr[b + 4] = wLen;
        wallArr[b + 5] = w.z_bottom;
        wallArr[b + 6] = w.height_m;
        wallArr[b + 7] = w.rf_attenuation_db?.[band] ?? defaultWallAtten;
        wallArr[b + 8] = opStart;
        wallArr[b + 9] = opCount;
    }
    const opArr = new Float32Array(openingsFlat);

    const barArr = new Float32Array(opts.barriers.length * 7);
    for (let i = 0; i < opts.barriers.length; i += 1) {
        const br = opts.barriers[i]!;
        const b = i * 7;
        barArr[b] = br.bbox_min[0];
        barArr[b + 1] = br.bbox_min[1];
        barArr[b + 2] = br.bbox_min[2];
        barArr[b + 3] = br.bbox_max[0];
        barArr[b + 4] = br.bbox_max[1];
        barArr[b + 5] = br.bbox_max[2];
        barArr[b + 6] = br.rf_attenuation_db?.[band] ?? 6.5;
    }

    const outBytes = opts.width * opts.height * 4;
    let emPtr = 0;
    let wallPtr = 0;
    let opPtr = 0;
    let barPtr = 0;
    let outPtr = 0;

    try {
        emPtr = allocCopyF32(exp, emArr);
        if (wallArr.length > 0) wallPtr = allocCopyF32(exp, wallArr);
        if (opArr.length > 0) opPtr = allocCopyF32(exp, opArr);
        if (barArr.length > 0) barPtr = allocCopyF32(exp, barArr);
        outPtr = exp.wasm_alloc(outBytes);
        if (outPtr === 0) return null;

        const strongCoveragePct = exp.compute_rf_heatmap(
            opts.minX,
            opts.maxX,
            opts.minY,
            opts.maxY,
            opts.evalZ,
            opts.fspl1mDb,
            opts.width,
            opts.height,
            emPtr,
            opts.emitters.length,
            wallPtr,
            opts.walls.length,
            opPtr,
            opArr.length / 5,
            barPtr,
            opts.barriers.length,
            outPtr,
        );

        const rgba = new Uint8ClampedArray(outBytes);
        rgba.set(new Uint8Array(exp.memory.buffer, outPtr, outBytes));
        return { rgba, strongCoveragePct };
    } catch {
        return null;
    } finally {
        if (outPtr !== 0) exp.wasm_free(outPtr, outBytes);
        if (barPtr !== 0) exp.wasm_free(barPtr, barArr.byteLength);
        if (opPtr !== 0) exp.wasm_free(opPtr, opArr.byteLength);
        if (wallPtr !== 0) exp.wasm_free(wallPtr, wallArr.byteLength);
        if (emPtr !== 0) exp.wasm_free(emPtr, emArr.byteLength);
    }
}

/**
 * Transforms vertex positions (and optional normals) in-place using the Rust WASM linear-memory kernel.
 * Returns `true` when executed in WASM, or `false` if WASM isn't loaded yet.
 */
export function transformVerticesWasm(
    positions: Float32Array,
    normals: Float32Array | null,
    mat4: Float32Array,
    normMat3: Float32Array | null,
): boolean {
    const exp = wasmExports;
    if (!exp || positions.length < 3) return false;

    const vertexCount = Math.floor(positions.length / 3);
    let posPtr = 0;
    let normPtr = 0;
    let matPtr = 0;
    let nmPtr = 0;

    try {
        posPtr = allocCopyF32(exp, positions);
        matPtr = allocCopyF32(exp, mat4);
        if (normals && normMat3 && normals.length >= vertexCount * 3) {
            normPtr = allocCopyF32(exp, normals);
            nmPtr = allocCopyF32(exp, normMat3);
        }
        exp.transform_vertices_batch(posPtr, normPtr, vertexCount, matPtr, nmPtr);
        positions.set(new Float32Array(exp.memory.buffer, posPtr, positions.length));
        if (normals && normPtr !== 0) {
            normals.set(new Float32Array(exp.memory.buffer, normPtr, normals.length));
        }
        return true;
    } catch {
        return false;
    } finally {
        if (nmPtr !== 0 && normMat3) exp.wasm_free(nmPtr, normMat3.byteLength);
        if (normPtr !== 0 && normals) exp.wasm_free(normPtr, normals.byteLength);
        if (matPtr !== 0) exp.wasm_free(matPtr, mat4.byteLength);
        if (posPtr !== 0) exp.wasm_free(posPtr, positions.byteLength);
    }
}
