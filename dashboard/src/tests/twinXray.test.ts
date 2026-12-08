import { describe, expect, it } from "vitest";
import type { HouseAsset, HouseCircuit, HouseRelationship, Resource } from "../api/client";
import type { TwinSceneResponse } from "../components/house/twinTypes";
import {
    buildCircuitXrayOverlay,
    buildEmergencyShutoffMarkers,
    matchRoomLightGlows,
} from "../components/house/twinXray";

const MOCK_SCENE: TwinSceneResponse = {
    floors: [
        { id: "fl_lower", name: "Lower" },
        { id: "fl_main", name: "1st Floor" },
        { id: "fl_exterior", name: "Exterior" },
    ],
    rooms: [
        {
            id: "rm_great_room",
            floor_id: "fl_main",
            name: "Kitchen & Living",
            bbox_min_x: 8,
            bbox_max_x: 18,
            bbox_min_y: 0,
            bbox_max_y: 8,
            bbox_min_z: 3,
            bbox_max_z: 6,
        },
        {
            id: "rm_garage",
            floor_id: "fl_lower",
            name: "Garage",
            bbox_min_x: 0,
            bbox_max_x: 8,
            bbox_min_y: 0,
            bbox_max_y: 8,
            bbox_min_z: 0,
            bbox_max_z: 3,
        },
        {
            id: "rm_exterior_shell",
            floor_id: "fl_exterior",
            name: "Exterior",
        },
    ],
    room_shells: [],
    equipment: [
        {
            asset: { id: "ast_gar_main_panel", room_id: "rm_garage", name: "200A Main Panel" },
            model: { center_x: 2, center_y: 1, center_z: 1.5, size_x: 0.5, size_y: 0.2, size_z: 1.0 },
            room_name: "Garage",
        },
        {
            asset: { id: "ast_srv_well_tank", room_id: "rm_garage", name: "Well Pressure Tank" },
            model: { center_x: 15, center_y: 1, center_z: 1.0, size_x: 0.6, size_y: 0.6, size_z: 1.2 },
            room_name: "Service Room",
        },
        {
            asset: { id: "ast_srv_hvac", room_id: "rm_garage", name: "HVAC Air Handler" },
            model: { center_x: 12, center_y: 3, center_z: 1.4, size_x: 0.8, size_y: 0.8, size_z: 1.6 },
            room_name: "Service Room",
        },
    ],
    connections: [
        {
            edge_id: "e1",
            domain: "plumbing",
            points_bldg_z_up: [
                [15, 1, 1],
                [12, 1, 1],
            ],
        },
    ],
};

describe("3D Twin Interior Window Glow & House X-Ray", () => {
    it("matches active interior smart lights to rooms while skipping exterior porch lights", () => {
        const resources = [
            {
                id: "lt-kitchen",
                name: "Kitchen Lights",
                kind: "light_group",
                state: { on: true, brightness: 80, color_temp_k: 2700 },
            },
            {
                id: "lt-porch",
                name: "Front Porch Sconce",
                kind: "light",
                state: { on: true, brightness: 100, rgb: [255, 0, 0] },
            },
            {
                id: "lt-garage-off",
                name: "Garage Overhead",
                kind: "light",
                state: { on: false, brightness: 0 },
            },
        ] as unknown as Resource[];

        const glows = matchRoomLightGlows(resources, [], MOCK_SCENE);
        expect(glows).toHaveLength(1);
        expect(glows[0]?.roomId).toBe("rm_great_room");
        expect(glows[0]?.brightnessPct).toBe(80);
    });

    it("detects emergency electrical, water, and HVAC shutoffs with backbone routes", () => {
        const overlay = buildEmergencyShutoffMarkers(MOCK_SCENE, [], {});
        const kinds = overlay.markers.map((m) => m.kind);
        expect(kinds).toContain("shutoff_electric");
        expect(kinds).toContain("shutoff_water");
        expect(kinds).toContain("shutoff_hvac");
        expect(overlay.routes.length).toBe(1);
    });

    it("traces electrical breaker circuits from main panel to matched rooms", () => {
        const circuit = {
            id: "cir-1",
            panel_asset_id: "elec-main",
            positions: [3],
            pole_count: 1,
            label_verbatim: "Kitchen & Living Outlets",
            amperes: 20,
            verification_status: "verified",
            note: null,
            load_notes: null,
        } as unknown as HouseCircuit;

        const overlay = buildCircuitXrayOverlay(
            circuit,
            [] as HouseRelationship[],
            [] as HouseAsset[],
            MOCK_SCENE,
            {},
        );
        expect(overlay.highlightedRoomIds).toContain("rm_great_room");
        expect(overlay.markers.some((m) => m.kind === "circuit_panel")).toBe(true);
        expect(overlay.markers.some((m) => m.kind === "circuit_load" && m.roomId === "rm_great_room")).toBe(
            true,
        );
        expect(overlay.routes.length).toBeGreaterThanOrEqual(1);
    });
});
