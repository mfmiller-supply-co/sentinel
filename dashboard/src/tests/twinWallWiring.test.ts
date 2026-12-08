import { describe, expect, it } from "vitest";
import type { HouseCircuit } from "../api/client";
import type { TwinRoom, TwinWallRecord, TwinWireRecord } from "../components/house/twinTypes";
import {
    INCH_TO_M,
    STUD_SPACING_M,
    buildAutoWallWireRun,
    convertStwinWallsToPlanes,
    convertStwinWireRecordsToConnections,
    extractRoomWalls,
    isInsideWallOpening,
    necRomexColorForAmps,
    pickWallFromClick,
    snapToWallGrid,
    wallUvToWorldZUp,
    worldZUpToWallUv,
    type TwinWallFixture,
} from "../components/house/twinWallWiring";

const SAMPLE_ROOM: TwinRoom = {
    id: "rm_great_room",
    floor_id: "fl_main",
    name: "Kitchen & Living",
    bbox_min_x: 10,
    bbox_max_x: 16,
    bbox_min_y: 0,
    bbox_max_y: 5,
    bbox_min_z: 3,
    bbox_max_z: 5.6,
};

describe("3D Wall Wiring Studio — Grid Snapping & Wire Routing", () => {
    it("extracts 4 interior wall planes and round-trips UV <-> world Z-up coordinates", () => {
        const walls = extractRoomWalls(SAMPLE_ROOM);
        expect(walls).toHaveLength(4);
        const north = walls.find((w) => w.side === "north")!;
        expect(north.widthM).toBeCloseTo(5.92, 2);
        expect(north.heightM).toBeCloseTo(2.6, 2);

        const worldPt = wallUvToWorldZUp(north, 1.6, 1.22, 0);
        const [u, v] = worldZUpToWallUv(north, worldPt);
        expect(u).toBeCloseTo(1.6, 3);
        expect(v).toBeCloseTo(1.22, 3);
    });

    it("snaps cleanly to 16-inch stud spacing and magnetizes to NEC standard heights", () => {
        const [north] = extractRoomWalls(SAMPLE_ROOM);
        const snappedOutlet = snapToWallGrid(0.85, 0.36, north!, "stud_16in", true);
        expect(snappedOutlet.uM).toBeCloseTo(STUD_SPACING_M * 2, 2);
        expect(snappedOutlet.vM).toBeCloseTo(15 * INCH_TO_M, 2);

        const snappedSwitch = snapToWallGrid(1.25, 1.2, north!, "stud_16in", true);
        expect(snappedSwitch.uM).toBeCloseTo(STUD_SPACING_M * 3, 2);
        expect(snappedSwitch.vM).toBeCloseTo(48 * INCH_TO_M, 2);
    });

    it("picks the exact clicked wall from a 3D hit point and inward normal", () => {
        const walls = extractRoomWalls(SAMPLE_ROOM);
        const north = walls.find((w) => w.side === "north")!;
        const clickPt = wallUvToWorldZUp(north, 2.0, 1.0, 0.02);
        const picked = pickWallFromClick(clickPt, [0, -1, 0], walls, "fl_main");
        expect(picked?.id).toBe(north.id);
    });

    it("auto-routes clean orthogonal Romex wire waypoints across multiple outlets on a wall", () => {
        const [north] = extractRoomWalls(SAMPLE_ROOM);
        const fixtures: TwinWallFixture[] = [
            {
                id: "f1",
                wallId: north!.id,
                roomId: SAMPLE_ROOM.id,
                floorId: "fl_main",
                kind: "outlet_20a",
                label: "Left Outlet",
                uM: 0.81,
                vM: 15 * INCH_TO_M,
                circuitId: "cir-20",
                amperes: 20,
                createdAt: new Date().toISOString(),
            },
            {
                id: "f2",
                wallId: north!.id,
                roomId: SAMPLE_ROOM.id,
                floorId: "fl_main",
                kind: "gfci",
                label: "Counter GFCI",
                uM: 2.44,
                vM: 44 * INCH_TO_M,
                circuitId: "cir-20",
                amperes: 20,
                createdAt: new Date().toISOString(),
            },
        ];
        const circuit = {
            id: "cir-20",
            positions: [3],
            label_verbatim: "Kitchen Outlets",
            amperes: 20,
        } as unknown as HouseCircuit;

        const run = buildAutoWallWireRun(north!, fixtures, "ceiling", circuit);
        expect(run).not.toBeNull();
        expect(run?.amperes).toBe(20);
        expect(necRomexColorForAmps(run?.amperes)).toBe("#facc15");
        expect(run?.waypointsUv.length).toBeGreaterThanOrEqual(5);
    });

    it("consumes structured .stwin walls.json (front/back faces, exact stud_offsets_m, openings) and wiring.json", () => {
        const stwinWalls: TwinWallRecord[] = [
            {
                wall_id: "wall_main_living_kitchen",
                floor_id: "fl_main",
                room_ids: ["rm_great_room", "rm_hallway"],
                p0: [10, 5],
                p1: [16, 5],
                z_bottom: 3.0,
                height_m: 2.5,
                thickness_m: 0.12,
                normal: [0, -1],
                stud_spacing_m: 0.4064,
                stud_offsets_m: [0.35, 0.76, 1.17, 1.58, 1.99],
                openings: [{ kind: "window", s0_m: 2.2, s1_m: 3.8, sill_z: 0.9, head_z: 2.1 }],
            },
        ];
        const planes = convertStwinWallsToPlanes(stwinWalls, [
            SAMPLE_ROOM,
            { id: "rm_hallway", floor_id: "fl_main", name: "Hallway" },
        ]);
        expect(planes).toHaveLength(2);
        const front = planes.find((p) => p.wallSide === "front")!;
        const back = planes.find((p) => p.wallSide === "back")!;
        expect(front.wallId).toBe("wall_main_living_kitchen");
        expect(back.id).toBe("wall_main_living_kitchen:back");
        expect(front.originZUp[1]).toBeCloseTo(4.94, 2);
        expect(back.originZUp[1]).toBeCloseTo(5.06, 2);

        // Snapping locks directly onto exact exported stud_offsets_m
        const snapped = snapToWallGrid(1.12, 0.4, front, "stud_16in", true);
        expect(snapped.uM).toBeCloseTo(1.17, 2);

        // Opening clearance check catches window interior and passes outside
        expect(isInsideWallOpening(3.0, 1.4, front)?.kind).toBe("window");
        expect(isInsideWallOpening(1.17, 0.38, front)).toBeNull();

        const wires: TwinWireRecord[] = [
            {
                wire_id: "wire_cir_3",
                panel_asset_id: "eq_main_panel",
                breaker_slot: 3,
                cable_type: "12/2 NM-B",
                amperage: 20,
                verification_status: "verified",
                points_bldg_z_up: [
                    [10.5, 4.94, 3.38],
                    [10.5, 4.94, 5.4],
                    [12.0, 4.94, 5.4],
                ],
            },
        ];
        const conns = convertStwinWireRecordsToConnections(wires);
        expect(conns).toHaveLength(1);
        expect(conns[0]!.amperes).toBe(20);
        expect(conns[0]!.verification_tier).toBe("verified");
    });
});
