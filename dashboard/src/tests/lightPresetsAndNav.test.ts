import { describe, expect, it } from "vitest";
import type { Resource } from "../api/client";
import {
    inferDefaultFloorForRoom,
    parseRoomFixturesMap,
    parseRoomFloorMap,
    suggestFixtureGroups,
} from "../lib/lightOrganization";
import {
    buildRoomPresetCommands,
    capturePresetFromLights,
    parseCustomLightPresets,
    type CustomLightPreset,
} from "../lib/lightPresets";
import { resolveLightBackLink } from "../pages/ResourceDetailPage";

function makeResource(overrides: Partial<Resource>): Resource {
    return {
        id: "res-1",
        integration_instance_id: "inst-hue",
        external_id: "light:1",
        name: "Lamp 1",
        kind: "light",
        health: "healthy",
        trust_state: "authorized",
        apple_home_mode: "native_direct",
        capabilities: [
            { kind: "switchable", supported_commands: ["switch.set_state"], supported_events: [] },
            { kind: "dimmable", supported_commands: ["light.set_brightness"], supported_events: [] },
            { kind: "color_control", supported_commands: ["light.set_color"], supported_events: [] },
            {
                kind: "color_temp_control",
                supported_commands: ["light.set_color_temp"],
                supported_events: [],
            },
        ],
        state: { on: true, reachable: true, brightness: 80 },
        metadata: {},
        created_at: "2026-12-22T00:00:00Z",
        updated_at: "2026-12-22T00:00:00Z",
        ...overrides,
    };
}

describe("custom room light presets", () => {
    it("captures multi-color Christmas Lights from live lit bulbs", () => {
        const lights = [
            makeResource({
                id: "l1",
                name: "Left Lamp",
                state: {
                    on: true,
                    reachable: true,
                    brightness: 90,
                    color_mode: "hs",
                    hue: 0,
                    saturation: 95,
                },
            }),
            makeResource({
                id: "l2",
                name: "Right Lamp",
                state: {
                    on: true,
                    reachable: true,
                    brightness: 70,
                    color_mode: "hs",
                    hue: 140,
                    saturation: 90,
                },
            }),
        ];

        const captured = capturePresetFromLights(lights);
        expect(captured.brightness).toBe(80);
        expect(captured.stops).toHaveLength(2);
        expect(captured.stops[0]?.mode).toBe("color");
        expect(captured.stops[0]?.hue).toBe(0);
        expect(captured.stops[1]?.mode).toBe("color");
        expect(captured.stops[1]?.hue).toBe(140);
    });

    it("distributes multi-stop presets across any room's color & white-only bulbs", () => {
        const christmas: CustomLightPreset = {
            id: "xmas",
            name: "Christmas Lights",
            brightness: 90,
            stops: [
                { mode: "color", hex: "#dc2626", hue: 0, saturation: 83 },
                { mode: "color", hex: "#16a34a", hue: 142, saturation: 87 },
            ],
            created_at: "2026-12-22T00:00:00Z",
        };
        const roomLights = [
            makeResource({ id: "b1", name: "A Bulb" }),
            makeResource({ id: "b2", name: "B Bulb" }),
            makeResource({ id: "b3", name: "C Bulb" }),
            makeResource({
                id: "b4",
                name: "D White Only",
                capabilities: [
                    { kind: "switchable", supported_commands: ["switch.set_state"], supported_events: [] },
                    { kind: "dimmable", supported_commands: ["light.set_brightness"], supported_events: [] },
                    {
                        kind: "color_temp_control",
                        supported_commands: ["light.set_color_temp"],
                        supported_events: [],
                    },
                ],
            }),
        ];

        const plans = buildRoomPresetCommands(christmas, roomLights);
        expect(plans).toHaveLength(4);
        expect(plans[0]).toEqual({
            resource_id: "b1",
            command_name: "light.set_color",
            input: { hue: 0, saturation: 83, brightness: 90 },
        });
        expect(plans[1]).toEqual({
            resource_id: "b2",
            command_name: "light.set_color",
            input: { hue: 142, saturation: 87, brightness: 90 },
        });
        expect(plans[2]).toEqual({
            resource_id: "b3",
            command_name: "light.set_color",
            input: { hue: 0, saturation: 83, brightness: 90 },
        });
        expect(plans[3]).toEqual({
            resource_id: "b4",
            command_name: "light.set_color_temp",
            input: { color_temp_k: 2700, brightness: 90 },
        });
    });

    it("parses persisted preference payloads cleanly", () => {
        const parsed = parseCustomLightPresets({
            key: "custom_light_presets",
            value: {
                presets: [
                    {
                        id: "p1",
                        name: "Christmas Lights",
                        brightness: 85,
                        stops: [
                            { mode: "color", hex: "#dc2626" },
                            { mode: "ct", kelvin: 2700 },
                        ],
                    },
                ],
            },
        });
        expect(parsed).toHaveLength(1);
        expect(parsed[0]?.name).toBe("Christmas Lights");
        expect(parsed[0]?.stops).toHaveLength(2);
    });
});

describe("resolveLightBackLink", () => {
    const livingRoom = makeResource({
        id: "room-living",
        integration_instance_id: "inst-hue",
        external_id: "group:living",
        name: "Living Room",
        kind: "light_group",
        metadata: { member_light_external_ids: ["hue:light:1"] },
    });
    const downstairsZone = makeResource({
        id: "zone-downstairs",
        integration_instance_id: "inst-hue",
        external_id: "group:downstairs",
        name: "Downstairs",
        kind: "light_group",
        metadata: { hue_group_kind: "zone", member_light_external_ids: ["hue:light:1"] },
    });

    it("links a Hue light back to its owning Room rather than a Zone or /lights", () => {
        const hueLamp = makeResource({
            id: "l-hue",
            integration_instance_id: "inst-hue",
            external_id: "hue:light:1",
            name: "Floor Lamp",
        });
        const back = resolveLightBackLink(hueLamp, [downstairsZone, livingRoom, hueLamp]);
        expect(back).toEqual({
            to: "/resources/$resourceId",
            params: { resourceId: "room-living" },
            label: "Living Room",
        });
    });

    it("links a Govee or LIFX light assigned to a Hue room back to that Room detail page", () => {
        const goveeStrip = makeResource({
            id: "l-govee",
            integration_instance_id: "inst-govee",
            external_id: "govee:AA:BB:CC",
            name: "TV Backlight",
            metadata: { sentinel_room_name: "Living Room" },
        });
        const back = resolveLightBackLink(goveeStrip, [livingRoom, goveeStrip]);
        expect(back).toEqual({
            to: "/resources/$resourceId",
            params: { resourceId: "room-living" },
            label: "Living Room",
        });
    });

    it("links a light in a virtual room (no LightGroup) back to /lights filtered to that room", () => {
        const gymBulb = makeResource({
            id: "l-gym",
            integration_instance_id: "inst-lifx",
            external_id: "lifx:bulb:1",
            name: "Gym Overhead",
            metadata: { sentinel_room_name: "Gym" },
        });
        const back = resolveLightBackLink(gymBulb, [livingRoom, gymBulb]);
        expect(back).toEqual({
            to: "/lights",
            search: { room: "gym" },
            label: "Gym",
        });
    });

    it("falls back to /lights for an unassigned light", () => {
        const unassigned = makeResource({
            id: "l-none",
            integration_instance_id: "inst-govee",
            external_id: "govee:ZZ",
            name: "Spare Lamp",
        });
        const back = resolveLightBackLink(unassigned, [livingRoom, unassigned]);
        expect(back).toEqual({ to: "/lights", label: "Lights" });
    });
});

describe("lightOrganization floors and fixture sub-groups", () => {
    it("infers sensible default floors and parses persisted floor preferences", () => {
        expect(inferDefaultFloorForRoom("Front Porch")).toBe("Outside");
        expect(inferDefaultFloorForRoom("Home Gym")).toBe("Basement");
        expect(inferDefaultFloorForRoom("Master Bedroom")).toBe("Upstairs");
        expect(inferDefaultFloorForRoom("Living Room")).toBe("Main Floor");

        const parsed = parseRoomFloorMap({
            key: "light_room_floors",
            value: {
                floors: {
                    "Living Room": "Main Floor",
                    "office ": "Upstairs",
                },
            },
        });
        expect(parsed).toEqual({
            "living room": "Main Floor",
            office: "Upstairs",
        });
    });

    it("suggests fixture bundles for multi-bulb prefixes and ignores already-grouped lights", () => {
        const lights = [
            makeResource({ id: "c1", name: "Ceiling Can 1" }),
            makeResource({ id: "c2", name: "Ceiling Can 2" }),
            makeResource({ id: "c3", name: "Ceiling Can 3" }),
            makeResource({ id: "p1", name: "Island Pendant L" }),
            makeResource({ id: "p2", name: "Island Pendant R" }),
            makeResource({ id: "solo", name: "Govee Floor Lamp" }),
        ];

        const firstPass = suggestFixtureGroups(lights);
        expect(firstPass).toHaveLength(2);
        expect(firstPass[0]).toEqual({
            name: "Ceiling Can",
            light_ids: ["c1", "c2", "c3"],
        });
        expect(firstPass[1]).toEqual({
            name: "Island Pendant",
            light_ids: ["p1", "p2"],
        });

        const afterGrouping = suggestFixtureGroups(lights, [
            { id: "fix-1", name: "Ceiling Cans", light_ids: ["c1", "c2", "c3"] },
        ]);
        expect(afterGrouping).toHaveLength(1);
        expect(afterGrouping[0]?.name).toBe("Island Pendant");
    });

    it("parses persisted fixture groups and filters invalid single-bulb entries", () => {
        const parsed = parseRoomFixturesMap({
            value: {
                fixtures: {
                    "Living Room": [
                        { id: "f1", name: "Ceiling Cans", light_ids: ["c1", "c2", "c2"] },
                        { id: "bad", name: "Single", light_ids: ["only-one"] },
                    ],
                },
            },
        });
        expect(parsed["living room"]).toEqual([{ id: "f1", name: "Ceiling Cans", light_ids: ["c1", "c2"] }]);
    });
});
