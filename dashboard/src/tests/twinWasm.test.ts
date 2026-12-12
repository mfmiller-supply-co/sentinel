import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeFloorRfHeatmap } from "../components/house/twinPhysics";
import type {
    TwinHorizontalBarrierSpec,
    TwinRfEmitterSpec,
    TwinWallRecord,
} from "../components/house/twinTypes";
import {
    initTwinWasmFromBytes,
    isTwinWasmReady,
    transformVerticesWasm,
    unpackSpackV1,
} from "../components/house/twinWasm";

function buildTestSpack(entries: Array<{ path: string; body: string }>): ArrayBuffer {
    const enc = new TextEncoder();
    const encoded = entries.map((e) => ({
        path: enc.encode(e.path),
        body: enc.encode(e.body),
    }));
    const total = 12 + encoded.reduce((acc, e) => acc + 2 + e.path.byteLength + 4 + e.body.byteLength, 0);
    const buf = new ArrayBuffer(total);
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    u8.set([0x53, 0x54, 0x50, 0x4b], 0); // STPK
    dv.setUint32(4, 1, true);
    dv.setUint32(8, encoded.length, true);
    let off = 12;
    for (const e of encoded) {
        dv.setUint16(off, e.path.byteLength, true);
        off += 2;
        u8.set(e.path, off);
        off += e.path.byteLength;
        dv.setUint32(off, e.body.byteLength, true);
        off += 4;
        u8.set(e.body, off);
        off += e.body.byteLength;
    }
    return buf;
}

describe("Sentinel 3D Twin WASM accelerator", () => {
    it("loads the compiled Rust WASM binary and executes STPK unpack, RF heatmap, and vertex transforms", async () => {
        const wasmPath = resolve(process.cwd(), "public/wasm/sentinel_twin_wasm.wasm");
        const bytes = readFileSync(wasmPath);
        const ok = await initTwinWasmFromBytes(bytes);
        expect(ok).toBe(true);
        expect(isTwinWasmReady()).toBe(true);

        // 1. STPK v1 unpack via WASM indexer
        const pack = buildTestSpack([
            { path: "rooms/rm_exterior_shell.glb", body: "glTF_EXT" },
            { path: "models/tree_oak.glb", body: "glTF_OAK" },
        ]);
        const unpacked = unpackSpackV1(pack);
        expect(unpacked).toHaveLength(2);
        expect(unpacked[0]?.path).toBe("rooms/rm_exterior_shell.glb");
        expect(new TextDecoder().decode(unpacked[0]?.buffer)).toBe("glTF_EXT");
        expect(unpacked[1]?.path).toBe("models/tree_oak.glb");
        expect(new TextDecoder().decode(unpacked[1]?.buffer)).toBe("glTF_OAK");

        // 2. ITU-R P.2040 RF heatmap via WASM
        const emitters: TwinRfEmitterSpec[] = [
            {
                asset_id: "ap_main",
                name: "U7 Pro",
                position_bldg_z_up: [3, 3, 2.5],
                bands: { "5ghz": { tx_power_dbm: 22, antenna_gain_dbi: 4.5 } },
            },
        ];
        const walls: TwinWallRecord[] = [
            {
                wall_id: "w1",
                floor_id: "fl_main",
                room_ids: ["r1"],
                p0: [6, 0],
                p1: [6, 10],
                z_bottom: 0,
                height_m: 3,
                normal: [1, 0],
                rf_attenuation_db: { "5ghz": 8 },
            },
        ];
        const barriers: TwinHorizontalBarrierSpec[] = [];
        const heatmap = computeFloorRfHeatmap({
            minX: 0,
            maxX: 12,
            minY: 0,
            maxY: 10,
            zFloor: 0,
            emitters,
            walls,
            barriers,
            band: "5ghz",
            width: 64,
            height: 32,
        });
        expect(heatmap).not.toBeNull();
        expect(heatmap?.rgba.byteLength).toBe(64 * 32 * 4);
        expect(heatmap?.strongCoveragePct).toBeGreaterThan(20);

        // 3. Vertex + normal batch transform via WASM
        const pos = new Float32Array([1, 2, 3, -1, 0, 2]);
        const norms = new Float32Array([0, 3, 0, 0, 0, -4]);
        const mat4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1]);
        const nm3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
        const ranWasm = transformVerticesWasm(pos, norms, mat4, nm3);
        expect(ranWasm).toBe(true);
        expect(Array.from(pos)).toEqual([11, 22, 33, 9, 20, 32]);
        expect(norms[1]).toBeCloseTo(1, 5);
        expect(norms[5]).toBeCloseTo(-1, 5);
    });
});
