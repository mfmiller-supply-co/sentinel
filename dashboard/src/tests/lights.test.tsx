import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, type LiveResourceState, type Resource } from "../api/client";
import { mergeLiveStateIntoResource } from "../api/wsClient";
import {
    LuminousBrightnessBar,
    applyOptimisticLightCommand,
    getLightBadgeContrastInk,
    hsvToRgb,
    resolveLightRgb,
    resolveLightRoomName,
    rgbToHsv,
} from "../components/LightControls";
import { MobileThumbControlPlane } from "../components/MobileThumbControlPlane";
import { pickPrimaryThermostat, updateMobilePrefs } from "../pwa/mobilePreferences";
import { buildLanClientWifiMap, resolveBulbWifiInfo } from "../lib/lightNetwork";
import { IosSwitch } from "../components/ui";
import { extractSmartLightState } from "../components/house/twinDevices";
import { useOptimisticValue } from "../hooks/useOptimisticValue";

vi.mock("@tanstack/react-router", () => ({
    Link: ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) => (
        <a {...props}>{children}</a>
    ),
    useNavigate: () => vi.fn(),
}));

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

function dispatchPointer(
    el: Element,
    type: "pointerdown" | "pointermove" | "pointerup",
    init: { pointerId: number; pointerType: string; clientX: number; clientY: number },
) {
    const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: init.clientX,
        clientY: init.clientY,
    });
    Object.defineProperty(ev, "pointerId", { value: init.pointerId });
    Object.defineProperty(ev, "pointerType", { value: init.pointerType });
    fireEvent(el, ev);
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

    it("merges WebSocket live state recovery (offline -> online) into canonical state.ip without mutating metadata", () => {
        const offlineLight = makeResource({
            id: "light-1",
            external_id: "light:d073d58b1dbc",
            health: "unreachable",
            state: { on: true, reachable: false, ip: "192.168.1.227" },
            metadata: { serial: "d073d58b1dbc" },
        });
        const liveUpdate: LiveResourceState = {
            resource_id: "light-1",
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
        const merged = mergeLiveStateIntoResource(offlineLight, liveUpdate);
        expect(merged.health).toBe("healthy");
        expect(merged.state).toMatchObject({ on: true, reachable: true, ip: "192.168.20.227" });
        expect(merged.metadata).toEqual({ serial: "d073d58b1dbc" });
        expect((merged.metadata as Record<string, unknown>).lifx_ip).toBeUndefined();
        expect(merged.last_seen_at).toBe("2026-12-05T23:30:00Z");

        const wifiMap = buildLanClientWifiMap([
            {
                mac: "d0:73:d5:8b:1d:bc",
                hostname: "lamp-d073d58b1dbc",
                ip: "192.168.20.227",
                ssid: "IoT-VLAN",
                rssi_dbm: -52,
                wired: false,
                vlan_id: 20,
                vlan_name: "IoT",
                ap_or_switch_id: null,
                source_provider: "network_gw",
                last_seen: "2026-12-05T23:30:00Z",
                vendor: null,
            },
        ]);
        expect(wifiMap.byMac.get("d073d58b1dbc")?.ip).toBe("192.168.20.227");
        expect(wifiMap.byIp.get("192.168.20.227")?.ssid).toBe("IoT-VLAN");

        // Legacy/pre-migration bulbs with `lifx_serial` / `lifx_ip` still resolve live IoT info
        const legacyResolved = resolveBulbWifiInfo(
            { metadata: { lifx_serial: "d073d58b1dbc", lifx_ip: "192.168.1.99" }, state: {} },
            wifiMap,
        );
        expect(legacyResolved?.isIot).toBe(true);
        expect(legacyResolved?.ip).toBe("192.168.20.227");
        expect(legacyResolved?.vlan).toBe(20);
    });

    it("immediately resets LuminousBrightnessBar to 0% when toggled off and ignores vertical mobile scrolls", () => {
        const onCommit = vi.fn();
        const { rerender } = render(
            <LuminousBrightnessBar
                value={80}
                isOn={true}
                label="Kitchen"
                rgb={[255, 200, 120]}
                onCommit={onCommit}
            />,
        );
        const slider = screen.getByRole("slider", { name: "Kitchen brightness" });
        vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            right: 200,
            bottom: 48,
            width: 200,
            height: 48,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });

        // 1. Diagonal vertical touch scroll must NOT trigger onCommit
        dispatchPointer(slider, "pointerdown", {
            pointerId: 1,
            pointerType: "touch",
            clientX: 100,
            clientY: 20,
        });
        dispatchPointer(slider, "pointermove", {
            pointerId: 1,
            pointerType: "touch",
            clientX: 112,
            clientY: 42,
        });
        dispatchPointer(slider, "pointerup", {
            pointerId: 1,
            pointerType: "touch",
            clientX: 112,
            clientY: 42,
        });
        expect(onCommit).not.toHaveBeenCalled();

        // 2. Deliberate horizontal mouse drag commits 65%, then toggling light OFF immediately resets slider to 0%
        dispatchPointer(slider, "pointerdown", {
            pointerId: 2,
            pointerType: "mouse",
            clientX: 130,
            clientY: 24,
        });
        dispatchPointer(slider, "pointerup", {
            pointerId: 2,
            pointerType: "mouse",
            clientX: 130,
            clientY: 24,
        });
        expect(onCommit).toHaveBeenCalledWith(65);
        expect(slider.getAttribute("aria-valuenow")).toBe("65");

        rerender(
            <LuminousBrightnessBar
                value={65}
                isOn={false}
                label="Kitchen"
                rgb={[255, 200, 120]}
                onCommit={onCommit}
            />,
        );
        expect(slider.getAttribute("aria-valuenow")).toBe("0");
    });

    it("prevents vertical mobile scroll swipes on IosSwitch from flipping light state", () => {
        const onChange = vi.fn();
        render(<IosSwitch checked={true} ariaLabel="Toggle Living Room" onChange={onChange} />);
        const sw = screen.getByRole("switch", { name: "Toggle Living Room" });

        dispatchPointer(sw, "pointerdown", {
            pointerId: 1,
            pointerType: "touch",
            clientX: 100,
            clientY: 100,
        });
        dispatchPointer(sw, "pointermove", {
            pointerId: 1,
            pointerType: "touch",
            clientX: 109,
            clientY: 120,
        });
        dispatchPointer(sw, "pointerup", { pointerId: 1, pointerType: "touch", clientX: 109, clientY: 120 });
        fireEvent.click(sw);
        expect(onChange).not.toHaveBeenCalled();
    });

    it("keeps useOptimisticValue anti-bounce lock intact across immediate onMutate echo and stale WS bounce", () => {
        vi.useFakeTimers();
        try {
            let setOptFn: ((v: boolean) => void) | null = null;
            function Harness({ serverOn }: { serverOn: boolean }) {
                const [val, setOpt] = useOptimisticValue<boolean>(serverOn, 2200, 900);
                setOptFn = setOpt;
                return <div data-testid="val">{String(val)}</div>;
            }
            const { rerender } = render(<Harness serverOn={true} />);
            expect(screen.getByTestId("val").textContent).toBe("true");

            // User toggles OFF; onMutate immediately writes false to cache
            act(() => {
                setOptFn?.(false);
            });
            rerender(<Harness serverOn={false} />);
            expect(screen.getByTestId("val").textContent).toBe("false");

            // 200ms later a stale WebSocket echo reports true — must stay locked OFF!
            act(() => {
                vi.advanceTimersByTime(200);
            });
            rerender(<Harness serverOn={true} />);
            expect(screen.getByTestId("val").textContent).toBe("false");

            // After TTL expires without confirmation, reconciles back to hardware truth
            act(() => {
                vi.advanceTimersByTime(2100);
            });
            expect(screen.getByTestId("val").textContent).toBe("true");
        } finally {
            vi.useRealTimers();
        }
    });

    it("resolves actively colored member bulbs inside light_groups and picks WCAG-safe badge ink", () => {
        const whiteBulb = makeResource({
            id: "bulb-white",
            external_id: "light:w1",
            state: { on: true, brightness: 80, color_mode: "ct", color_temp_k: 2700, reachable: true },
        });
        const oceanBulb = makeResource({
            id: "bulb-ocean",
            external_id: "light:c1",
            capabilities: [
                {
                    kind: "color_control",
                    supported_commands: ["light.set_color"],
                    supported_events: [],
                },
            ],
            state: {
                on: true,
                brightness: 90,
                color_mode: "hs",
                hue: 205,
                saturation: 90,
                // Stale xy should be ignored when color_mode is "hs"
                xy: { x: 0.68, y: 0.31 },
                reachable: true,
            },
        });
        const room = makeResource({
            id: "room-living",
            kind: "light_group",
            external_id: "group:living",
            name: "Living Room",
            state: { on: true, brightness: 85 },
            metadata: { member_light_external_ids: ["light:w1", "light:c1"] },
        });

        const [r, g, b] = resolveLightRgb(room, [whiteBulb, oceanBulb]);
        expect(b).toBeGreaterThan(200);
        expect(b).toBeGreaterThan(r + 120);
        expect(g).toBeGreaterThan(r + 80);

        // Bright daylight white gets dark ink; deep saturated blue gets white ink
        expect(getLightBadgeContrastInk([226, 239, 255])).toBe("rgb(14, 15, 18)");
        expect(getLightBadgeContrastInk([28, 52, 235])).toBe("rgb(255, 255, 255)");
    });

    it("renders live RGB colors on Home light tiles and supports orb-tap toggle, card-tap drawer, and long-press drawer", async () => {
        vi.useFakeTimers();
        vi.advanceTimersByTime(500);
        const execSpy = vi.spyOn(api, "executeCommand").mockResolvedValue({
            id: "cmd-1",
            actor_id: "test",
            actor_label: "Test",
            command_name: "switch.set_state",
            correlation_id: "corr-1",
            created_at: "2026-12-13T00:00:00Z",
            status: "succeeded",
            transport: "dashboard",
            input_redacted: {},
            output: {},
            resource_id: "light-ocean",
        });
        const scenesSpy = vi.spyOn(api, "listUnifiedScenes").mockResolvedValue([]);

        try {
            const oceanLight = makeResource({
                id: "light-ocean",
                external_id: "light:ocean",
                name: "Ocean Lamp",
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
                state: {
                    on: true,
                    brightness: 72,
                    color_mode: "hs",
                    hue: 205,
                    saturation: 92,
                    reachable: true,
                },
            });

            const qc = new QueryClient({
                defaultOptions: { queries: { retry: false, staleTime: Infinity } },
            });
            qc.setQueryData(["resources"], [oceanLight]);
            qc.setQueryData(["unified-scenes"], []);

            const { container } = render(
                <QueryClientProvider client={qc}>
                    <MobileThumbControlPlane workspaceName="Home" onRunWholeHomeScene={vi.fn()} />
                </QueryClientProvider>,
            );

            // Tile must reflect the bulb's real blue/cyan RGB color, not hardcoded amber
            const tile = container.querySelector('[data-light-tile="light-ocean"]');
            expect(tile).not.toBeNull();
            const parts = (tile?.getAttribute("data-light-rgb") ?? "0,0,0").split(",").map(Number);
            const r = parts[0] ?? 0;
            const g = parts[1] ?? 0;
            const b = parts[2] ?? 0;
            expect(b).toBeGreaterThan(200);
            expect(b).toBeGreaterThan(r + 140);
            expect(g).toBeGreaterThan(r + 80);

            // 1. Quick tap on the left bulb orb toggles ON/OFF without opening the drawer
            const orbBtn = screen.getByRole("button", { name: "Turn off Ocean Lamp" });
            await act(async () => {
                fireEvent.click(orbBtn);
                await Promise.resolve();
            });
            expect(execSpy).toHaveBeenCalledWith({
                resource_id: "light-ocean",
                command_name: "switch.set_state",
                input: { on: false },
            });
            expect(screen.queryByRole("dialog", { name: "Adjust Ocean Lamp" })).toBeNull();

            // 2. Tap on the card body opens the LightControlDrawer with brightness + color controls
            const cardBodyBtn = screen.getByRole("button", { name: "Adjust Ocean Lamp" });
            fireEvent.click(cardBodyBtn);
            expect(screen.getByRole("dialog", { name: "Adjust Ocean Lamp" })).toBeTruthy();
            expect(screen.getByRole("slider", { name: "Ocean Lamp brightness" })).toBeTruthy();

            // Close drawer via close button (swipe.dismissAnimated runs after its 220ms exit transition)
            fireEvent.click(screen.getByRole("button", { name: "Close light controls" }));
            act(() => {
                vi.advanceTimersByTime(320);
            });
            expect(screen.queryByRole("dialog", { name: "Adjust Ocean Lamp" })).toBeNull();

            // 3. Long-pressing the orb opens the drawer without issuing another toggle command
            execSpy.mockClear();
            const toggleBtnAfter = screen.getByRole("button", { name: /Turn (on|off) Ocean Lamp/i });
            dispatchPointer(toggleBtnAfter, "pointerdown", {
                pointerId: 5,
                pointerType: "touch",
                clientX: 40,
                clientY: 40,
            });
            act(() => {
                vi.advanceTimersByTime(450);
            });
            dispatchPointer(toggleBtnAfter, "pointerup", {
                pointerId: 5,
                pointerType: "touch",
                clientX: 40,
                clientY: 40,
            });
            await act(async () => {
                fireEvent.click(toggleBtnAfter);
                await Promise.resolve();
            });
            expect(execSpy).not.toHaveBeenCalled();
            expect(screen.getByRole("dialog", { name: "Adjust Ocean Lamp" })).toBeTruthy();
        } finally {
            execSpy.mockRestore();
            scenesSpy.mockRestore();
            vi.useRealTimers();
        }
    });

    it("prefers Main Floor thermostat over Downstairs by default and lets users switch & persist the Home thermostat", () => {
        const putPrefSpy = vi.spyOn(api, "putPreference").mockResolvedValue({
            key: "mobile_experience",
            value: {},
        });
        const scenesSpy = vi.spyOn(api, "listUnifiedScenes").mockResolvedValue([]);
        updateMobilePrefs({ primaryThermostatId: null });

        try {
            const downstairs = makeResource({
                id: "th-downstairs",
                kind: "thermostat",
                external_id: "thermostat:downstairs",
                name: "Downstairs",
                state: { current_temp_f: 65, target_temp_f: 66, hvac_mode: "heat" },
            });
            const mainFloor = makeResource({
                id: "th-main",
                kind: "thermostat",
                external_id: "thermostat:main",
                name: "Main Floor",
                state: { current_temp_f: 70, target_temp_f: 71, hvac_mode: "auto" },
            });

            // Smart default selects Main Floor even when Downstairs sorts first alphabetically
            expect(pickPrimaryThermostat([downstairs, mainFloor], null)?.id).toBe("th-main");
            expect(pickPrimaryThermostat([downstairs, mainFloor], "th-downstairs")?.id).toBe("th-downstairs");

            const qc = new QueryClient({
                defaultOptions: { queries: { retry: false, staleTime: Infinity } },
            });
            qc.setQueryData(["resources"], [downstairs, mainFloor]);
            qc.setQueryData(["unified-scenes"], []);

            render(
                <QueryClientProvider client={qc}>
                    <MobileThumbControlPlane workspaceName="Home" onRunWholeHomeScene={vi.fn()} />
                </QueryClientProvider>,
            );

            // Inline zone switcher renders both thermostats, with Main Floor active initially
            const mainTab = screen.getByRole("tab", { name: "Main Floor" });
            const downTab = screen.getByRole("tab", { name: "Downstairs" });
            expect(mainTab.getAttribute("aria-selected")).toBe("true");
            expect(downTab.getAttribute("aria-selected")).toBe("false");
            expect(screen.getByText(/Main Floor · auto/i)).toBeTruthy();

            // Tapping Downstairs switches immediately and persists preference
            fireEvent.click(downTab);
            expect(downTab.getAttribute("aria-selected")).toBe("true");
            expect(screen.getByText(/Downstairs · heat/i)).toBeTruthy();
            expect(putPrefSpy).toHaveBeenCalledWith(
                "mobile_experience",
                expect.objectContaining({ primaryThermostatId: "th-downstairs" }),
            );
        } finally {
            updateMobilePrefs({ primaryThermostatId: null });
            putPrefSpy.mockRestore();
            scenesSpy.mockRestore();
        }
    });

    it("renders sound machine quick controls driven by sound_machine capability without vendor name matching", () => {
        const scenesSpy = vi.spyOn(api, "listUnifiedScenes").mockResolvedValue([]);
        try {
            const soundMachine = makeResource({
                id: "sound-1",
                kind: "appliance",
                external_id: "sound:nursery",
                name: "Nursery Sound Soother",
                manufacturer: "Generic Sleep Audio",
                model: "Audio-01",
                capabilities: [
                    {
                        kind: "sound_machine",
                        supported_commands: ["appliance.set_power", "appliance.set_volume"],
                        supported_events: [],
                    },
                ],
                state: {
                    power: true,
                    volume: 42,
                    active_sound: "White Noise",
                },
            });

            const qc = new QueryClient({
                defaultOptions: { queries: { retry: false, staleTime: Infinity } },
            });
            qc.setQueryData(["resources"], [soundMachine]);
            qc.setQueryData(["unified-scenes"], []);

            render(
                <QueryClientProvider client={qc}>
                    <MobileThumbControlPlane workspaceName="Home" onRunWholeHomeScene={vi.fn()} />
                </QueryClientProvider>,
            );

            expect(screen.getByText("Nursery Sound Soother")).toBeTruthy();
        } finally {
            scenesSpy.mockRestore();
        }
    });

    it("prefers sentinel_room_name over stale firmware room labels and respects sentinel_room_cleared", () => {
        const gymBulb = makeResource({
            id: "light-gym",
            external_id: "light:d073d5112233",
            name: "Gym",
            state: { on: true, reachable: true, room_name: "My Room" },
            metadata: {
                sentinel_room_name: "Gym",
                room_name: "My Room",
                lifx_room: "My Room",
            },
        });
        expect(resolveLightRoomName(gymBulb)).toBe("Gym");

        const clearedBulb = makeResource({
            id: "light-cleared",
            external_id: "light:d073d5445566",
            name: "Hallway",
            state: { on: true, reachable: true, room_name: "My Room" },
            metadata: {
                sentinel_room_cleared: true,
                sentinel_room_name: "Gym",
                room_name: "My Room",
            },
        });
        expect(resolveLightRoomName(clearedBulb)).toBe("");
    });
});
