import { describe, expect, it } from "vitest";
import {
    getActiveSeasonForDate,
    isSeasonalRuleActive,
    representativeDateForSeason,
} from "../components/house/twinDevices";
import { mergeLibraryCatalog, stwinCatalogIdToLibraryId } from "../components/house/twinLibrary";
import {
    computeFloorRfHeatmap,
    computePhysicalFixtureIntensity,
    evaluateRssiDbm,
    kelvinToHex,
    roomLrvBounceMultiplier,
} from "../components/house/twinPhysics";
import type {
    TwinHorizontalBarrierSpec,
    TwinRfEmitterSpec,
    TwinWallRecord,
} from "../components/house/twinTypes";

const TEST_EMITTER: TwinRfEmitterSpec = {
    asset_id: "ast_ap_1",
    name: "Test AP",
    position_bldg_z_up: [2, 2, 4.5],
    bands: {
        "5ghz": { tx_power_dbm: 23, antenna_gain_dbi: 6 },
    },
};

const CONCRETE_WALL: TwinWallRecord = {
    wall_id: "wl_conc",
    floor_id: "fl_main",
    room_ids: ["rm_a"],
    p0: [5, 0],
    p1: [5, 6],
    z_bottom: 3.0,
    height_m: 2.8,
    normal: [-1, 0],
    rf_attenuation_db: { "5ghz": 20.0 },
    openings: [
        {
            kind: "door",
            s0_m: 4.0,
            s1_m: 5.0,
            sill_z: 0.0,
            head_z: 2.1,
            rf_attenuation_db: { "5ghz": 1.0 },
        },
    ],
};

const FLOOR_DECK: TwinHorizontalBarrierSpec = {
    barrier_id: "hb_deck",
    name: "Floor Deck",
    rf_attenuation_db: { "5ghz": 11.0 },
    bbox_min: [0, 0, 2.8],
    bbox_max: [10, 6, 3.0],
};

describe("Digital Twin Physical RF & Photometric Engine", () => {
    it("applies ITU-R P.2040 concrete wall attenuation vs doorway opening passthrough", () => {
        // Behind solid concrete wall: ray (2,2)->(7,2) hits x=5 at y=2.0 (solid concrete, outside door 4..5m)
        const behindConcrete = evaluateRssiDbm(TEST_EMITTER, 7, 2, 4.2, [CONCRETE_WALL], [], "5ghz");
        // Through doorway opening: ray (2,2)->(7,6.2) hits x=5 at y=4.52 (right inside door 4..5m!)
        const throughDoor = evaluateRssiDbm(TEST_EMITTER, 7, 6.2, 4.2, [CONCRETE_WALL], [], "5ghz");
        expect(throughDoor - behindConcrete).toBeGreaterThan(15);
    });

    it("applies horizontal floor slab barrier loss when crossing floors", () => {
        const sameFloor = evaluateRssiDbm(TEST_EMITTER, 4, 2, 4.2, [], [FLOOR_DECK], "5ghz");
        const belowSlab = evaluateRssiDbm(TEST_EMITTER, 4, 2, 1.5, [], [FLOOR_DECK], "5ghz");
        expect(sameFloor - belowSlab).toBeGreaterThan(10);
    });

    it("generates a non-empty RGBA floor RF heatmap with coverage metrics", () => {
        const res = computeFloorRfHeatmap({
            minX: 0,
            maxX: 26,
            minY: 0,
            maxY: 6,
            zFloor: 3.0,
            emitters: [TEST_EMITTER],
            walls: [CONCRETE_WALL],
            barriers: [FLOOR_DECK],
            band: "5ghz",
            width: 32,
            height: 16,
        });
        expect(res).not.toBeNull();
        expect(res!.rgba.length).toBe(32 * 16 * 4);
        expect(res!.strongCoveragePct).toBeGreaterThan(0);
        expect(res!.strongCoveragePct).toBeLessThan(100);
    });

    it("maps CCT Kelvin and room LRV / fixture lumens accurately", () => {
        const warmHex = kelvinToHex(2700);
        const coolHex = kelvinToHex(8000);
        expect(warmHex).toMatch(/^#ff[a-f0-9]{4}$/i);
        expect(coolHex).toMatch(/^#[a-f0-9]{4}ff$/i);
        expect(parseInt(coolHex.slice(5, 7), 16)).toBeGreaterThan(parseInt(warmHex.slice(5, 7), 16));
        expect(roomLrvBounceMultiplier(0.8)).toBeGreaterThan(roomLrvBounceMultiplier(0.25));
        const bright = computePhysicalFixtureIntensity(
            { asset_id: "l1", name: "High Bay", position_bldg_z_up: [0, 0, 3], lumens: 2400 },
            0.75,
            4.0,
        );
        const dim = computePhysicalFixtureIntensity(
            { asset_id: "l2", name: "Accent", position_bldg_z_up: [0, 0, 3], lumens: 450 },
            0.35,
            4.0,
        );
        expect(bright).toBeGreaterThan(dim * 1.8);
    });

    it("resolves 4-season botanical dates and aligns seasonal decor rules", () => {
        expect(getActiveSeasonForDate(new Date(2026, 3, 15))).toBe("spring");
        expect(getActiveSeasonForDate(new Date(2026, 6, 15))).toBe("summer");
        expect(getActiveSeasonForDate(new Date(2026, 9, 20))).toBe("autumn");
        expect(getActiveSeasonForDate(new Date(2026, 11, 8))).toBe("winter");

        expect(
            isSeasonalRuleActive({ preset: "winter_holiday" }, representativeDateForSeason("winter")),
        ).toBe(true);
        expect(
            isSeasonalRuleActive({ preset: "winter_holiday" }, representativeDateForSeason("autumn")),
        ).toBe(false);
        expect(
            isSeasonalRuleActive({ preset: "fall_halloween" }, representativeDateForSeason("autumn")),
        ).toBe(true);
    });

    it("merges .stwin landscape_tree catalog prefabs into Yard library with seasonalFoliage rigs while excluding electrical prefabs", () => {
        const merged = mergeLibraryCatalog(
            [],
            [
                {
                    catalog_id: "outlet_15a",
                    category: "receptacle",
                    label: "15A Duplex Outlet",
                    glb_url: "/api/v1/twin/assets/models/catalog/outlet_15a.glb",
                },
                {
                    catalog_id: "tree_redbud_sapling",
                    category: "landscape_tree",
                    species_id: "redbud",
                    species: "Eastern Redbud (Cercis canadensis)",
                    growth_stage: "sapling",
                    foliage_type: "deciduous",
                    rig_target: "seasonal_foliage",
                    trunk_mesh: "TreeTrunk",
                    foliage_mesh_prefix: "TreeFoliage",
                    seasonal_states: {
                        spring: { visible: true, color_hex: "#E682B0", opacity: 0.96, scale: 0.94 },
                        winter: { visible: false, color_hex: "#4A3F35", opacity: 0.0, scale: 0.0 },
                    },
                    label: "Redbud Sapling",
                    glb_url: "/api/v1/twin/assets/models/catalog/tree_redbud_sapling.glb",
                },
            ],
        );
        expect(merged.some((i) => i.id === stwinCatalogIdToLibraryId("outlet_15a"))).toBe(false);
        const redbud = merged.find((i) => i.id === stwinCatalogIdToLibraryId("tree_redbud_sapling"));
        expect(redbud).toBeDefined();
        expect(redbud?.category).toBe("yard");
        expect(redbud?.seasonalFoliage?.states.spring?.color_hex).toBe("#E682B0");
        expect(redbud?.seasonalFoliage?.states.winter?.visible).toBe(false);
    });
});
