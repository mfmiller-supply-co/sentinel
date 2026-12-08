import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { LiveResourceState, Resource } from "../api/client";
import { mergeLiveStateIntoResource } from "../api/wsClient";
import {
    LuminousBrightnessBar,
    applyOptimisticLightCommand,
    hsvToRgb,
    resolveLightRgb,
    rgbToHsv,
} from "../components/LightControls";
import { IosSwitch } from "../components/ui";
import { extractSmartLightState } from "../components/house/twinDevices";
import { useOptimisticValue } from "../hooks/useOptimisticValue";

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
});
