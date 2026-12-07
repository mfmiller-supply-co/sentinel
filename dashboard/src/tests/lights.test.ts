import { describe, expect, it } from "vitest";
import type { LiveResourceState, Resource } from "../api/client";
import { mergeLiveStateIntoResource } from "../api/wsClient";
import {
    applyOptimisticLightCommand,
    hsvToRgb,
    resolveLightRgb,
    rgbToHsv,
} from "../components/LightControls";
import { extractSmartLightState } from "../components/house/twinDevices";

function makeResource(overrides: Partial<Resource>): Resource {
    return {
        id: "res-1",
        integration_instance_id: "int-1",
        external_id: "light:abc",
        name: "Test Light",
        kind: "light",
        manufacturer: "LIFX",
        model: "A19",
        firmware_version: "4.5",
        health: "healthy",
        trust_state: "authorized",
        apple_home_mode: "native_direct",
        capabilities: [],
        state: { on: false, brightness: 50, reachable: true },
        metadata: {},
        last_seen_at: "2026-12-05T00:00:00Z",
        created_at: "2026-12-05T00:00:00Z",
        updated_at: "2026-12-05T00:00:00Z",
        ...overrides,
    };
}

describe("LightControls color & optimistic state robustness", () => {
    it("resolves live HSV color on LIFX bulbs and falls back cleanly on Hue CT/XY", () => {
        const lifxGreen = makeResource({
            state: { on: true, brightness: 80, color_mode: "hs", hue: 162, saturation: 94 },
        });
        const [r, g, b] = resolveLightRgb(lifxGreen);
        expect(g).toBeGreaterThan(r);
        expect(g).toBeGreaterThan(b);

        const [h, s] = rgbToHsv(r, g, b);
        expect(Math.abs(h - 162)).toBeLessThanOrEqual(3);
        expect(Math.abs(s - 94)).toBeLessThanOrEqual(3);

        const warmCt = makeResource({
            state: {
                on: true,
                brightness: 60,
                color_mode: "ct",
                color_temp_k: 2200,
                hue: 200,
                saturation: 90,
            },
        });
        const [wr, , wb] = resolveLightRgb(warmCt);
        expect(wr).toBeGreaterThan(wb);

        // Philips Hue CIE xy color (e.g., Front Porch Sconce set to vivid green or vivid red)
        const hueGreen = makeResource({
            manufacturer: "Signify",
            state: {
                on: true,
                brightness: 100,
                color_mode: "xy",
                xy: { x: 0.17, y: 0.7 },
                color_temp_k: 2700,
            },
        });
        const greenTwin = extractSmartLightState(hueGreen);
        const greenR = Number.parseInt(greenTwin.colorHex.slice(1, 3), 16);
        const greenG = Number.parseInt(greenTwin.colorHex.slice(3, 5), 16);
        const greenB = Number.parseInt(greenTwin.colorHex.slice(5, 7), 16);
        expect(greenG).toBeGreaterThan(200);
        expect(greenG).toBeGreaterThan(greenR + 100);
        expect(greenG).toBeGreaterThan(greenB + 100);

        const hueRed = makeResource({
            manufacturer: "Signify",
            state: { on: true, brightness: 100, color_mode: "xy", xy: { x: 0.68, y: 0.31 } },
        });
        const redTwin = extractSmartLightState(hueRed);
        const redR = Number.parseInt(redTwin.colorHex.slice(1, 3), 16);
        const redG = Number.parseInt(redTwin.colorHex.slice(3, 5), 16);
        const redB = Number.parseInt(redTwin.colorHex.slice(5, 7), 16);
        expect(redR).toBeGreaterThan(200);
        expect(redR).toBeGreaterThan(redG + 100);
        expect(redR).toBeGreaterThan(redB + 100);
    });

    it("round-trips hsvToRgb and rgbToHsv for vivid primary hues", () => {
        for (const hue of [0, 34, 120, 205, 270, 330]) {
            const [r, g, b] = hsvToRgb(hue, 90);
            const [h2, s2] = rgbToHsv(r, g, b);
            const diff = Math.min(Math.abs(h2 - hue), 360 - Math.abs(h2 - hue));
            expect(diff).toBeLessThanOrEqual(2);
            expect(Math.abs(s2 - 90)).toBeLessThanOrEqual(2);
        }
    });

    it("applies optimistic room and bulb commands coherently across light_group and member lights", () => {
        const bulbA = makeResource({
            id: "bulb-a",
            external_id: "light:aaa",
            state: { on: false, brightness: 40, reachable: true },
        });
        const bulbB = makeResource({
            id: "bulb-b",
            external_id: "light:bbb",
            health: "unreachable",
            state: { on: false, brightness: 40, reachable: false },
        });
        const room = makeResource({
            id: "room-1",
            kind: "light_group",
            external_id: "group:master",
            name: "Master",
            state: { on: false, brightness: 40 },
            metadata: { member_light_external_ids: ["light:aaa", "light:bbb"] },
        });

        // Setting room brightness cascades to reachable bulbA only (not offline bulbB)
        const afterRoomBri = applyOptimisticLightCommand([room, bulbA, bulbB], {
            command_name: "light.set_brightness",
            resource_id: "room-1",
            input: { brightness: 75 },
        });
        expect(afterRoomBri?.[0]?.state).toMatchObject({ on: true, brightness: 75 });
        expect(afterRoomBri?.[1]?.state).toMatchObject({ on: true, brightness: 75 });
        expect(afterRoomBri?.[2]?.state).toMatchObject({ on: false, brightness: 40 });

        // Setting bulbA color updates hue/saturation and keeps owning room on
        const afterColor = applyOptimisticLightCommand(afterRoomBri, {
            command_name: "light.set_color",
            resource_id: "bulb-a",
            input: { hue: 205, saturation: 90 },
        });
        expect(afterColor?.[1]?.state).toMatchObject({
            on: true,
            color_mode: "hs",
            hue: 205,
            saturation: 90,
        });
        expect(afterColor?.[0]?.state).toMatchObject({ on: true });

        // Turning off bulbA turns owning room off cleanly
        const afterOff = applyOptimisticLightCommand(afterColor, {
            command_name: "switch.set_state",
            resource_id: "bulb-a",
            input: { on: false },
        });
        expect(afterOff?.[1]?.state).toMatchObject({ on: false });
        expect(afterOff?.[0]?.state).toMatchObject({ on: false });
    });

    it("merges WebSocket live state recovery (offline -> online) and syncs LIFX VLAN IP metadata", () => {
        const offlineLifx = makeResource({
            id: "lifx-1",
            external_id: "light:d073d58b1dbc",
            health: "unreachable",
            state: { on: true, reachable: false, ip: "192.168.1.227" },
            metadata: { lifx_serial: "d073d58b1dbc", lifx_ip: "192.168.1.227" },
        });
        const liveUpdate: LiveResourceState = {
            resource_id: "lifx-1",
            integration_instance_id: "int-1",
            observed_state: { on: true, reachable: true, brightness: 100, ip: "192.168.20.227" },
            desired_state: null,
            pending_commands: [],
            availability: "healthy",
            freshness: "fresh",
            state_version: 2,
            last_observed_at: "2026-12-05T23:30:00Z",
            last_confirmed_at: "2026-12-05T23:30:00Z",
        };
        const merged = mergeLiveStateIntoResource(offlineLifx, liveUpdate);
        expect(merged.health).toBe("healthy");
        expect(merged.state).toMatchObject({ on: true, reachable: true, ip: "192.168.20.227" });
        expect(merged.metadata).toMatchObject({
            lifx_serial: "d073d58b1dbc",
            lifx_ip: "192.168.20.227",
        });
        expect(merged.last_seen_at).toBe("2026-12-05T23:30:00Z");
    });
});
