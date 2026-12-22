import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Palette, SunDim } from "lucide-react";
import type { IntegrationDescriptor, Resource } from "../api/client";
import { useOptimisticValue } from "../hooks/useOptimisticValue";
import { getScrollOffsetSum, wasRecentlyScrolling } from "../lib/touchScrollGuard";
import { hapticTap } from "../pwa/nativeCapabilities";

export interface HueScene {
    id: string;
    name: string;
    colors?: string[];
}

export function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

export function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

export function hasCap(r: Resource, cap: string): boolean {
    return r.capabilities.some((c) => (c.kind as string) === cap);
}

export function supportsCommand(
    r: Resource,
    cmd: string,
    instanceDescriptor?: IntegrationDescriptor | null,
): boolean {
    if (
        r.capabilities.some((c) => Array.isArray(c.supported_commands) && c.supported_commands.includes(cmd))
    ) {
        return true;
    }
    return Boolean(instanceDescriptor?.available_commands?.includes(cmd));
}

export function resolveLightRoomName(r: Resource, allResources?: Resource[]): string {
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    if (meta.sentinel_room_cleared === true) return "";
    if (typeof meta.sentinel_room_name === "string" && meta.sentinel_room_name.trim()) {
        return meta.sentinel_room_name.trim();
    }
    const st = asState(r);
    if (typeof st.room_name === "string" && st.room_name.trim()) return st.room_name.trim();
    if (typeof meta.room_name === "string" && meta.room_name.trim()) return meta.room_name.trim();
    if (typeof meta.lifx_room === "string" && meta.lifx_room.trim()) return meta.lifx_room.trim();
    if (typeof meta.hue_room === "string" && meta.hue_room.trim()) return meta.hue_room.trim();
    if (typeof meta.group_label === "string" && meta.group_label.trim()) return meta.group_label.trim();
    if (allResources) {
        const grp = allResources.find((g) => {
            if ((g.kind as string) !== "light_group") return false;
            if (g.integration_instance_id !== r.integration_instance_id) return false;
            const gm = (g.metadata ?? {}) as Record<string, unknown>;
            const extIds = Array.isArray(gm.member_light_external_ids)
                ? (gm.member_light_external_ids as string[])
                : [];
            return extIds.includes(r.external_id);
        });
        if (grp?.name) return grp.name;
    }
    return "";
}

export function isLightReachable(r: Resource): boolean {
    const st = asState(r);
    if (asBool(st.reachable) === false) return false;
    if (typeof st.zigbee_status === "string" && st.zigbee_status === "disconnected") return false;
    return r.health !== "unreachable";
}

export function isLightGroupReachable(room: Resource, lights: Resource[]): boolean {
    const meta = (room.metadata ?? {}) as Record<string, unknown>;
    const extIds = Array.isArray(meta.member_light_external_ids)
        ? (meta.member_light_external_ids as string[])
        : [];
    const members = extIds.length > 0 ? lights.filter((l) => extIds.includes(l.external_id)) : lights;
    if (members.length === 0) return isLightReachable(room);
    return members.some((m) => isLightReachable(m));
}

/**
 * Applies an optimistic light/room command coherently across BOTH the target resource
 * and its owning room / member lights in the React Query cache so Rooms and individual
 * Lamps never contradict each other while a command is in flight.
 */
export function applyOptimisticLightCommand(
    resources: Resource[] | undefined,
    req: { command_name: string; resource_id?: string | null; input?: Record<string, unknown> },
): Resource[] | undefined {
    if (!resources || !req.resource_id) return resources;
    const target = resources.find((r) => r.id === req.resource_id);
    if (!target) return resources;
    const input = req.input ?? {};

    const patchFields: Record<string, unknown> = {};
    if (req.command_name === "switch.set_state" && typeof input.on === "boolean") {
        patchFields.on = input.on;
    } else if (req.command_name === "light.set_brightness" && typeof input.brightness === "number") {
        patchFields.brightness = input.brightness;
        patchFields.on = input.brightness > 0;
    } else if (req.command_name === "scene.activate" && typeof input.scene_id === "string") {
        patchFields.active_scene = input.scene_id;
        patchFields.on = true;
    } else if (req.command_name === "light.set_color_temp" || req.command_name === "light.set_color") {
        patchFields.on = true;
        if (typeof input.color_temp_k === "number") {
            patchFields.color_temp_k = input.color_temp_k;
            patchFields.color_mode = "ct";
            patchFields.xy = null;
        }
        if (typeof input.hue === "number") {
            patchFields.hue = input.hue;
            patchFields.color_mode = "hs";
            patchFields.xy = null;
        }
        if (typeof input.saturation === "number") {
            patchFields.saturation = input.saturation;
            patchFields.color_mode = "hs";
            patchFields.xy = null;
        }
        if (typeof input.brightness === "number" && input.brightness > 0) {
            patchFields.brightness = input.brightness;
        }
    } else {
        return resources;
    }

    const targetIsGroup = (target.kind as string) === "light_group";
    const memberExtSet = new Set<string>(
        targetIsGroup &&
            Array.isArray((target.metadata as Record<string, unknown> | undefined)?.member_light_external_ids)
            ? ((target.metadata as Record<string, unknown>).member_light_external_ids as string[])
            : [],
    );

    // 1. Apply patch to target (and cascade to reachable member lights if target is a room)
    const memberCascadePatch: Record<string, unknown> = {};
    if (typeof patchFields.on === "boolean") memberCascadePatch.on = patchFields.on;
    if (typeof patchFields.brightness === "number" && patchFields.brightness > 0) {
        memberCascadePatch.brightness = patchFields.brightness;
    }
    if (typeof patchFields.color_temp_k === "number") {
        memberCascadePatch.color_temp_k = patchFields.color_temp_k;
        memberCascadePatch.color_mode = "ct";
        memberCascadePatch.xy = null;
    }
    if (typeof patchFields.hue === "number") {
        memberCascadePatch.hue = patchFields.hue;
        memberCascadePatch.color_mode = "hs";
        memberCascadePatch.xy = null;
    }
    if (typeof patchFields.saturation === "number") {
        memberCascadePatch.saturation = patchFields.saturation;
        memberCascadePatch.color_mode = "hs";
        memberCascadePatch.xy = null;
    }

    const afterDirect = resources.map((r) => {
        if (r.id === target.id) {
            return { ...r, state: { ...asState(r), ...patchFields } };
        }
        if (
            targetIsGroup &&
            r.integration_instance_id === target.integration_instance_id &&
            memberExtSet.has(r.external_id) &&
            isLightReachable(r) &&
            Object.keys(memberCascadePatch).length > 0
        ) {
            return { ...r, state: { ...asState(r), ...memberCascadePatch } };
        }
        return r;
    });

    if (targetIsGroup) {
        return afterDirect;
    }

    // 2. If target is an individual light, recompute any owning Room's `on` and average lit `brightness`
    return afterDirect.map((r) => {
        if (
            (r.kind as string) !== "light_group" ||
            r.integration_instance_id !== target.integration_instance_id
        ) {
            return r;
        }
        const meta = (r.metadata ?? {}) as Record<string, unknown>;
        const extIds = Array.isArray(meta.member_light_external_ids)
            ? (meta.member_light_external_ids as string[])
            : [];
        if (!extIds.includes(target.external_id)) {
            return r;
        }
        const members = afterDirect.filter(
            (m) =>
                m.integration_instance_id === r.integration_instance_id &&
                extIds.includes(m.external_id) &&
                isLightReachable(m),
        );
        const lit = members.filter((m) => asBool(asState(m).on) === true);
        const anyOn = lit.length > 0;
        const st = asState(r);
        const nextBri = anyOn
            ? Math.round(lit.reduce((acc, m) => acc + (asNum(asState(m).brightness) ?? 100), 0) / lit.length)
            : (asNum(st.brightness) ?? 100);
        return {
            ...r,
            state: {
                ...st,
                on: anyOn,
                brightness: nextBri,
            },
        };
    });
}

function cieXyToRgb(x: number, y: number): [number, number, number] {
    const ySafe = Math.max(0.001, y);
    const bigY = 1.0;
    const bigX = (bigY / ySafe) * x;
    const bigZ = (bigY / ySafe) * Math.max(0, 1 - x - ySafe);

    const rLin = bigX * 1.656492 - bigY * 0.354851 - bigZ * 0.255038;
    const gLin = -bigX * 0.707196 + bigY * 1.655397 + bigZ * 0.036152;
    const bLin = bigX * 0.051713 - bigY * 0.121364 + bigZ * 1.01153;

    const maxC = Math.max(1, rLin, gLin, bLin);
    const gamma = (c: number) => {
        const v = Math.max(0, Math.min(1, c / maxC));
        const g = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
        return Math.round(Math.max(0, Math.min(1, g)) * 255);
    };
    return [gamma(rLin), gamma(gLin), gamma(bLin)];
}

const KELVIN_STOPS: ReadonlyArray<readonly [number, readonly [number, number, number]]> = [
    [2000, [255, 138, 48]],
    [2700, [255, 186, 108]],
    [3500, [255, 218, 168]],
    [4500, [255, 240, 218]],
    [5600, [226, 239, 255]],
    [6500, [198, 226, 255]],
];

export function kelvinToRgb(k: number): [number, number, number] {
    const first = KELVIN_STOPS[0];
    const last = KELVIN_STOPS[KELVIN_STOPS.length - 1];
    if (!first || !last) return [255, 186, 108];
    if (k <= first[0]) {
        const [r, g, b] = first[1];
        return [r, g, b];
    }
    for (let i = 1; i < KELVIN_STOPS.length; i++) {
        const prev = KELVIN_STOPS[i - 1];
        const next = KELVIN_STOPS[i];
        if (!prev || !next) continue;
        const [k1, c1] = prev;
        const [k2, c2] = next;
        if (k <= k2) {
            const t = (k - k1) / (k2 - k1);
            return [
                Math.round(c1[0] + (c2[0] - c1[0]) * t),
                Math.round(c1[1] + (c2[1] - c1[1]) * t),
                Math.round(c1[2] + (c2[2] - c1[2]) * t),
            ];
        }
    }
    const [r, g, b] = last[1];
    return [r, g, b];
}

/**
 * Computes WCAG-optimal dark or light foreground ink for solid light-colored icon badges
 * so glyphs stay high-contrast across warm white, daylight, and deep saturated colors.
 */
export function getLightBadgeContrastInk(rgb: [number, number, number]): string {
    const toLinear = (c: number) => {
        const s = Math.max(0, Math.min(255, c)) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const luminance = 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
    return luminance > 0.185 ? "rgb(14, 15, 18)" : "rgb(255, 255, 255)";
}

/** Resolves the member individual lights belonging to a `light_group` resource. */
export function getLightGroupMembers(group: Resource, allLights: Resource[]): Resource[] {
    if ((group.kind as string) !== "light_group") return [];
    const meta = (group.metadata ?? {}) as Record<string, unknown>;
    const extIds = Array.isArray(meta.member_light_external_ids)
        ? (meta.member_light_external_ids as string[])
        : [];
    if (extIds.length > 0) {
        const matched = allLights.filter(
            (l) =>
                l.integration_instance_id === group.integration_instance_id && extIds.includes(l.external_id),
        );
        if (matched.length > 0) return matched;
    }
    // Fallback: match lights tagged with the same room/group label on the same integration
    const targetName = group.name.trim().toLowerCase();
    if (!targetName) return [];
    return allLights.filter((l) => {
        if (l.integration_instance_id !== group.integration_instance_id) return false;
        const lm = (l.metadata ?? {}) as Record<string, unknown>;
        const ls = asState(l);
        const roomLabel =
            (typeof ls.room_name === "string" && ls.room_name) ||
            (typeof lm.room_name === "string" && lm.room_name) ||
            (typeof lm.hue_room === "string" && lm.hue_room) ||
            (typeof lm.group_label === "string" && lm.group_label) ||
            "";
        return roomLabel.trim().toLowerCase() === targetName;
    });
}

export function hsvToRgb(hueDeg: number, satPct: number): [number, number, number] {
    const h = ((hueDeg % 360) + 360) % 360;
    const s = Math.max(0, Math.min(1, satPct / 100));
    const c = s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = 1 - c;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) {
        r = c;
        g = x;
    } else if (h < 120) {
        r = x;
        g = c;
    } else if (h < 180) {
        g = c;
        b = x;
    } else if (h < 240) {
        g = x;
        b = c;
    } else if (h < 300) {
        r = x;
        b = c;
    } else {
        r = c;
        b = x;
    }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function rgbToHsv(r: number, g: number, b: number): [number, number] {
    const rn = Math.max(0, Math.min(255, r)) / 255;
    const gn = Math.max(0, Math.min(255, g)) / 255;
    const bn = Math.max(0, Math.min(255, b)) / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;
    let h = 0;
    if (delta > 0.0001) {
        if (max === rn) {
            h = 60 * (((gn - bn) / delta) % 6);
        } else if (max === gn) {
            h = 60 * ((bn - rn) / delta + 2);
        } else {
            h = 60 * ((rn - gn) / delta + 4);
        }
    }
    if (h < 0) h += 360;
    const s = max <= 0.0001 ? 0 : (delta / max) * 100;
    return [Math.round(h) % 360, Math.round(Math.max(0, Math.min(100, s)))];
}

export function resolveLightRgb(resource: Resource, allLights?: Resource[]): [number, number, number] {
    const fromSingle = (item: Resource): [number, number, number] | null => {
        const st = asState(item);
        const colorMode = typeof st.color_mode === "string" ? st.color_mode : null;
        const k = asNum(st.color_temp_k);
        const hue = asNum(st.hue);
        const sat = asNum(st.saturation);

        if (colorMode === "ct" && k !== null) {
            return kelvinToRgb(k);
        }
        const xy = st.xy as { x?: unknown; y?: unknown } | undefined;
        if (colorMode === "xy" && xy && typeof xy.x === "number" && typeof xy.y === "number") {
            return cieXyToRgb(xy.x, xy.y);
        }
        if (colorMode === "hs" && hue !== null && sat !== null) {
            if (sat <= 3 && k !== null) {
                return kelvinToRgb(k);
            }
            return hsvToRgb(hue, sat);
        }
        if (hue !== null && sat !== null && sat > 8) {
            return hsvToRgb(hue, sat);
        }
        const rgb = st.rgb;
        if (
            Array.isArray(rgb) &&
            rgb.length >= 3 &&
            typeof rgb[0] === "number" &&
            typeof rgb[1] === "number" &&
            typeof rgb[2] === "number"
        ) {
            return [
                Math.max(0, Math.min(255, Math.round(rgb[0]))),
                Math.max(0, Math.min(255, Math.round(rgb[1]))),
                Math.max(0, Math.min(255, Math.round(rgb[2]))),
            ];
        }
        if (xy && typeof xy.x === "number" && typeof xy.y === "number") {
            return cieXyToRgb(xy.x, xy.y);
        }
        if (k !== null) {
            return kelvinToRgb(k);
        }
        return null;
    };

    const isActivelyColored = (item: Resource): boolean => {
        const st = asState(item);
        const mode = typeof st.color_mode === "string" ? st.color_mode : null;
        if (mode === "xy") {
            const xy = st.xy as { x?: unknown; y?: unknown } | undefined;
            return Boolean(xy && typeof xy.x === "number" && typeof xy.y === "number");
        }
        if (mode === "hs") {
            const sat = asNum(st.saturation);
            return sat !== null && sat > 8;
        }
        return false;
    };

    const direct = fromSingle(resource);

    if (allLights && (resource.kind as string) === "light_group") {
        const members = getLightGroupMembers(resource, allLights);
        if (members.length > 0) {
            const litMembers = members.filter(
                (m) => isLightReachable(m) && asBool(asState(m).on) === true && fromSingle(m) !== null,
            );
            const litPreferred =
                litMembers.find(isActivelyColored) ??
                litMembers.find((m) => hasCap(m, "color_control")) ??
                litMembers[0];
            if (litPreferred) {
                const c = fromSingle(litPreferred);
                if (c) return c;
            }
            if (direct) return direct;
            const fallbackMember =
                members.find((m) => hasCap(m, "color_control") && fromSingle(m) !== null) ??
                members.find((m) => fromSingle(m) !== null);
            if (fallbackMember) {
                const c = fromSingle(fallbackMember);
                if (c) return c;
            }
        }
    }

    if (direct) return direct;

    return [250, 189, 47];
}

export const COLOR_TEMP_PRESETS = [
    { label: "Candle", k: 2200, swatch: "#ff9b42" },
    { label: "Warm", k: 2700, swatch: "#ffbe73" },
    { label: "Neutral", k: 4000, swatch: "#fff0d6" },
    { label: "Daylight", k: 5600, swatch: "#dceeff" },
] as const;

export const COLOR_SWATCHES = [
    { name: "Eagles", hue: 162, sat: 94, hex: "#008060" },
    { name: "Amber", hue: 34, sat: 92, hex: "#fe8019" },
    { name: "Sunset", hue: 10, sat: 92, hex: "#fb4934" },
    { name: "Rose", hue: 332, sat: 82, hex: "#d3869b" },
    { name: "Lavender", hue: 268, sat: 80, hex: "#a78bfa" },
    { name: "Ocean", hue: 205, sat: 90, hex: "#38bdf8" },
    { name: "Gold", hue: 48, sat: 92, hex: "#fabd2f" },
    { name: "Warm White", hue: 36, sat: 24, hex: "#fbf1c7" },
] as const;

export const QUICK_BRIGHTNESS = [15, 50, 75, 100] as const;

/** Tactile illuminated brightness bar dynamically tinted to the light's real live RGB color. */
export function LuminousBrightnessBar({
    value,
    isOn,
    label,
    rgb,
    compact = false,
    onCommit,
}: {
    value: number;
    isOn: boolean;
    label: string;
    rgb: [number, number, number];
    compact?: boolean;
    onCommit: (nextBrightness: number) => void;
}) {
    const trackRef = useRef<HTMLDivElement | null>(null);
    const rectRef = useRef<{ left: number; width: number } | null>(null);
    const gestureRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        startTime: number;
        startScroll: number;
        startedAfterScroll: boolean;
        engaged: boolean;
        aborted: boolean;
        lastDetent: number;
    } | null>(null);
    const [dragPct, setDragPct] = useState<number | null>(null);

    const effective = isOn ? (value > 0 ? Math.min(100, Math.round(value)) : 100) : 0;
    const [optShown, setOptShown] = useOptimisticValue<number>(effective, 2200, 900);
    const [optCommitCount, setOptCommitCount] = useState(0);
    const [suppressedCommitCount, setSuppressedCommitCount] = useState(0);
    const [prevIsOn, setPrevIsOn] = useState<boolean>(isOn);
    if (prevIsOn !== isOn) {
        setPrevIsOn(isOn);
        // When a light/room is toggled OFF externally, immediately ignore any lingering
        // brightness-slider optimistic override so the bar glides cleanly to 0% with zero glitch.
        if (!isOn) {
            setSuppressedCommitCount(optCommitCount);
        }
    }
    const effectiveOpt = suppressedCommitCount === optCommitCount ? effective : optShown;
    const shown = dragPct ?? effectiveOpt;
    const [r, g, b] = rgb;
    const fillBg = `linear-gradient(90deg, rgba(${r},${g},${b},0.28) 0%, rgba(${r},${g},${b},0.72) 100%)`;

    const calcPct = (clientX: number): number => {
        const rect = rectRef.current;
        if (!rect || rect.width <= 0) return shown;
        const raw = ((clientX - rect.left) / rect.width) * 100;
        return Math.max(0, Math.min(100, Math.round(raw)));
    };

    const detentBucket = (pct: number) => Math.round(pct / 25);

    const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        const el = trackRef.current;
        if (el) {
            const rect = el.getBoundingClientRect();
            rectRef.current = { left: rect.left, width: rect.width };
        }
        const isTouch = e.pointerType === "touch";
        gestureRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startTime: performance.now(),
            startScroll: isTouch ? getScrollOffsetSum(el) : 0,
            startedAfterScroll: isTouch && wasRecentlyScrolling(220),
            engaged: !isTouch,
            aborted: false,
            lastDetent: detentBucket(effective),
        };
        if (!isTouch) {
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
            setDragPct(calcPct(e.clientX));
        }
    };

    const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        const gest = gestureRef.current;
        if (!gest || gest.aborted || e.pointerId !== gest.pointerId) return;
        if (!gest.engaged) {
            const dx = e.clientX - gest.startX;
            const dy = e.clientY - gest.startY;
            const scrollMoved = Math.abs(getScrollOffsetSum(trackRef.current) - gest.startScroll) >= 2;
            // Vertical scroll or diagonal thumb arc: yield immediately to page scroll
            if (scrollMoved || (Math.abs(dy) >= 6 && Math.abs(dy) >= Math.abs(dx))) {
                gest.aborted = true;
                rectRef.current = null;
                setDragPct(null);
                return;
            }
            // Require deliberate horizontal swipe before engaging touch scrubbing
            if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.8 || Math.abs(dy) >= 12) return;
            gest.engaged = true;
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
            hapticTap("light");
        }
        const pct = calcPct(e.clientX);
        const bucket = detentBucket(pct);
        if (bucket !== gest.lastDetent) {
            gest.lastDetent = bucket;
            hapticTap("light");
        }
        if (pct !== dragPct) {
            setDragPct(pct);
        }
    };

    const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        const gest = gestureRef.current;
        gestureRef.current = null;
        if (!gest || gest.aborted || e.pointerId !== gest.pointerId) {
            setDragPct(null);
            rectRef.current = null;
            return;
        }
        const isTouch = e.pointerType === "touch";
        const totalMove = Math.hypot(e.clientX - gest.startX, e.clientY - gest.startY);
        const scrollMoved = isTouch && Math.abs(getScrollOffsetSum(trackRef.current) - gest.startScroll) >= 2;
        const elapsed = performance.now() - gest.startTime;
        const finalVal = gest.engaged
            ? (dragPct ?? calcPct(e.clientX))
            : !gest.startedAfterScroll && !scrollMoved && totalMove < 6 && elapsed < 260
              ? calcPct(e.clientX)
              : null;
        setDragPct(null);
        rectRef.current = null;
        if (finalVal === null) return;
        hapticTap("light");
        setOptCommitCount((c) => c + 1);
        setOptShown(finalVal);
        onCommit(finalVal);
    };

    const onCancel = () => {
        gestureRef.current = null;
        rectRef.current = null;
        setDragPct(null);
    };

    return (
        <div
            ref={trackRef}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onCancel}
            onClick={(e) => e.stopPropagation()}
            role="slider"
            aria-label={`${label} brightness`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={shown}
            style={{ touchAction: "pan-y" }}
            className={`relative w-full cursor-pointer select-none overflow-hidden rounded-full border border-[var(--border-subtle)]/90 bg-[var(--bg-canvas)]/90 shadow-inner ${
                compact ? "h-9" : "h-12"
            }`}
        >
            <div
                className={`h-full w-full origin-left will-change-transform ${
                    dragPct !== null ? "" : "transition-[transform,opacity] duration-200 ease-out"
                }`}
                style={{
                    transform: `scaleX(${shown / 100})`,
                    opacity: shown > 0 ? 1 : 0,
                    background: fillBg,
                }}
            />
            <div
                aria-hidden="true"
                className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-white/90 shadow-sm ${
                    compact ? "h-4.5 w-1" : "h-5.5 w-1.5"
                } ${dragPct !== null ? "" : "transition-[left,opacity] duration-200 ease-out"}`}
                style={{
                    left: `calc(${Math.max(6, shown)}% - ${compact ? 10 : 12}px)`,
                    opacity: shown >= 6 ? 1 : 0,
                }}
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-between px-3.5 text-xs font-semibold">
                <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)] drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]">
                    <SunDim
                        className="h-4 w-4"
                        style={{ color: shown > 0 ? `rgb(${r},${g},${b})` : "var(--text-muted)" }}
                    />
                    {compact ? "Dimmer" : "Brightness"}
                </span>
                <span className="font-mono text-[12.5px] tabular-nums text-[var(--text-primary)] drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]">
                    {shown > 0 ? `${shown}%` : "Off"}
                </span>
            </div>
        </div>
    );
}

/**
 * Tactile 2D Hue × Saturation Color Canvas (X = 0°..359° Hue, Y = 100%..12% Saturation).
 * Lets users smoothly pick vivid hues along the top and soft pastels toward the bottom.
 */
export function ColorWheelPad({
    currentHue,
    currentSat,
    label,
    onCommit,
}: {
    currentHue?: number | null;
    currentSat?: number | null;
    label: string;
    onCommit: (hue: number, saturation: number) => void;
}) {
    const padRef = useRef<HTMLDivElement | null>(null);
    const rectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
    const dragRef = useRef<{ hue: number; sat: number } | null>(null);
    const [drag, setDrag] = useState<{ hue: number; sat: number } | null>(null);

    const serverHue = currentHue != null ? Math.round(currentHue) : 34;
    const serverSat = currentSat != null ? Math.round(currentSat) : 85;
    const [optHue, setOptHue] = useOptimisticValue<number>(serverHue, 2500);
    const [optSat, setOptSat] = useOptimisticValue<number>(serverSat, 2500);
    const shownHue = drag?.hue ?? optHue;
    const shownSat = drag?.sat ?? optSat;

    const calc = (clientX: number, clientY: number) => {
        const rect = rectRef.current;
        if (!rect || rect.width <= 0 || rect.height <= 0) return { hue: shownHue, sat: shownSat };
        const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
        const hue = Math.round(rx * 359);
        const sat = Math.round(100 - ry * 85); // 100% vivid at top -> 15% pastel at bottom
        return { hue, sat };
    };

    const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        const el = padRef.current;
        if (el) {
            const r = el.getBoundingClientRect();
            rectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
        }
        try {
            e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
            // ignore
        }
        const pt = calc(e.clientX, e.clientY);
        dragRef.current = pt;
        setDrag(pt);
        hapticTap("light");
    };

    const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (!dragRef.current) return;
        const pt = calc(e.clientX, e.clientY);
        dragRef.current = pt;
        setDrag(pt);
    };

    const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (!dragRef.current) return;
        const pt = calc(e.clientX, e.clientY);
        dragRef.current = null;
        rectRef.current = null;
        setDrag(null);
        setOptHue(pt.hue);
        setOptSat(pt.sat);
        hapticTap("light");
        onCommit(pt.hue, pt.sat);
    };

    const onCancel = () => {
        dragRef.current = null;
        rectRef.current = null;
        setDrag(null);
    };

    const dotLeft = `${(shownHue / 359) * 100}%`;
    const dotTop = `${Math.max(0, Math.min(100, ((100 - shownSat) / 85) * 100))}%`;
    const [pr, pg, pb] = hsvToRgb(shownHue, shownSat);

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                    <span
                        className="h-3 w-3 rounded-full border border-white/40 shadow-sm"
                        style={{ backgroundColor: `rgb(${pr},${pg},${pb})` }}
                    />
                    Color Canvas
                </span>
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                    {shownHue}° · {shownSat}% sat
                </span>
            </div>
            <div
                ref={padRef}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onCancel}
                role="slider"
                aria-label={`${label} color picker`}
                aria-valuemin={0}
                aria-valuemax={359}
                aria-valuenow={shownHue}
                style={{
                    touchAction: "none",
                    background:
                        "linear-gradient(180deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.82) 100%), linear-gradient(90deg, #ff3b30 0%, #ff9500 16%, #ffcc00 30%, #34c759 46%, #00c7be 60%, #007aff 74%, #af52de 88%, #ff2d55 100%)",
                }}
                className="relative h-36 w-full cursor-crosshair select-none overflow-hidden rounded-2xl border border-white/15 shadow-inner sm:h-40"
            >
                <span
                    className={`pointer-events-none absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_2px_12px_rgba(0,0,0,0.45)] ${
                        drag ? "scale-110" : "transition-all duration-150"
                    }`}
                    style={{
                        left: dotLeft,
                        top: dotTop,
                        backgroundColor: `rgb(${pr},${pg},${pb})`,
                    }}
                />
            </div>
        </div>
    );
}

/** Interactive full 360° Hue Spectrum drag bar for color-capable lights. */
export function SpectrumColorBar({
    label,
    onCommitHue,
}: {
    label: string;
    onCommitHue: (hue: number) => void;
}) {
    const barRef = useRef<HTMLDivElement | null>(null);
    const rectRef = useRef<{ left: number; width: number } | null>(null);
    const dragHueRef = useRef<number | null>(null);
    const gestureRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        startTime: number;
        startScroll: number;
        startedAfterScroll: boolean;
        engaged: boolean;
        aborted: boolean;
    } | null>(null);
    const [dragHue, setDragHue] = useState<number | null>(null);

    const calcHue = (clientX: number) => {
        const rect = rectRef.current;
        if (!rect || rect.width <= 0) return 30;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return Math.round(ratio * 359);
    };

    const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        const el = barRef.current;
        if (el) {
            const r = el.getBoundingClientRect();
            rectRef.current = { left: r.left, width: r.width };
        }
        const isTouch = e.pointerType === "touch";
        gestureRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startTime: performance.now(),
            startScroll: isTouch ? getScrollOffsetSum(el) : 0,
            startedAfterScroll: isTouch && wasRecentlyScrolling(220),
            engaged: !isTouch,
            aborted: false,
        };
        if (!isTouch) {
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
            const h = calcHue(e.clientX);
            dragHueRef.current = h;
            setDragHue(h);
        }
    };

    const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        const g = gestureRef.current;
        if (!g || g.aborted || e.pointerId !== g.pointerId) return;
        if (!g.engaged) {
            const dx = e.clientX - g.startX;
            const dy = e.clientY - g.startY;
            const scrollMoved = Math.abs(getScrollOffsetSum(barRef.current) - g.startScroll) >= 2;
            if (scrollMoved || (Math.abs(dy) >= 6 && Math.abs(dy) >= Math.abs(dx))) {
                g.aborted = true;
                dragHueRef.current = null;
                rectRef.current = null;
                setDragHue(null);
                return;
            }
            if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.8 || Math.abs(dy) >= 12) return;
            g.engaged = true;
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
            hapticTap("light");
        }
        const h = calcHue(e.clientX);
        if (h !== dragHueRef.current) {
            dragHueRef.current = h;
            setDragHue(h);
        }
    };

    const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        const g = gestureRef.current;
        gestureRef.current = null;
        if (!g || g.aborted || e.pointerId !== g.pointerId) {
            dragHueRef.current = null;
            rectRef.current = null;
            setDragHue(null);
            return;
        }
        const isTouch = e.pointerType === "touch";
        const totalMove = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
        const scrollMoved = isTouch && Math.abs(getScrollOffsetSum(barRef.current) - g.startScroll) >= 2;
        const elapsed = performance.now() - g.startTime;
        const h = g.engaged
            ? (dragHueRef.current ?? calcHue(e.clientX))
            : !g.startedAfterScroll && !scrollMoved && totalMove < 6 && elapsed < 260
              ? calcHue(e.clientX)
              : null;
        dragHueRef.current = null;
        rectRef.current = null;
        setDragHue(null);
        if (h === null) return;
        hapticTap("light");
        onCommitHue(h);
    };

    const onCancel = () => {
        gestureRef.current = null;
        dragHueRef.current = null;
        rectRef.current = null;
        setDragHue(null);
    };

    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1">
                    <Palette className="h-3 w-3 text-[var(--accent)]" />
                    Color Spectrum
                </span>
                {dragHue !== null && <span className="font-mono text-[var(--text-primary)]">{dragHue}°</span>}
            </div>
            <div
                ref={barRef}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onCancel}
                role="slider"
                aria-label={`${label} color spectrum`}
                aria-valuemin={0}
                aria-valuemax={359}
                aria-valuenow={dragHue ?? 0}
                style={{
                    touchAction: "pan-y",
                    background:
                        "linear-gradient(90deg, #ff3b30 0%, #ff9500 16%, #ffcc00 30%, #34c759 46%, #00c7be 60%, #007aff 74%, #af52de 88%, #ff2d55 100%)",
                }}
                className="relative h-8 w-full cursor-pointer select-none rounded-full border border-white/15 shadow-inner"
            >
                {dragHue !== null && (
                    <span
                        className="pointer-events-none absolute top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md"
                        style={{
                            left: `${(dragHue / 359) * 100}%`,
                            backgroundColor: `hsl(${dragHue}, 95%, 52%)`,
                        }}
                    />
                )}
            </div>
        </div>
    );
}

/** Interactive Kelvin Color Temperature drag bar (2000K warm ↔ 6500K cool). */
export function KelvinTempBar({
    currentK,
    label,
    onCommitK,
}: {
    currentK: number | null;
    label: string;
    onCommitK: (k: number) => void;
}) {
    const barRef = useRef<HTMLDivElement | null>(null);
    const rectRef = useRef<{ left: number; width: number } | null>(null);
    const dragKRef = useRef<number | null>(null);
    const gestureRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        startTime: number;
        startScroll: number;
        startedAfterScroll: boolean;
        engaged: boolean;
        aborted: boolean;
    } | null>(null);
    const [dragK, setDragK] = useState<number | null>(null);
    const shownK = dragK ?? (currentK !== null ? Math.round(currentK) : 2700);

    const calcK = (clientX: number) => {
        const rect = rectRef.current;
        if (!rect || rect.width <= 0) return 2700;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return Math.round((2000 + ratio * 4500) / 50) * 50;
    };

    const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        const el = barRef.current;
        if (el) {
            const r = el.getBoundingClientRect();
            rectRef.current = { left: r.left, width: r.width };
        }
        const isTouch = e.pointerType === "touch";
        gestureRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startTime: performance.now(),
            startScroll: isTouch ? getScrollOffsetSum(el) : 0,
            startedAfterScroll: isTouch && wasRecentlyScrolling(220),
            engaged: !isTouch,
            aborted: false,
        };
        if (!isTouch) {
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
            const k = calcK(e.clientX);
            dragKRef.current = k;
            setDragK(k);
        }
    };

    const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        const g = gestureRef.current;
        if (!g || g.aborted || e.pointerId !== g.pointerId) return;
        if (!g.engaged) {
            const dx = e.clientX - g.startX;
            const dy = e.clientY - g.startY;
            const scrollMoved = Math.abs(getScrollOffsetSum(barRef.current) - g.startScroll) >= 2;
            if (scrollMoved || (Math.abs(dy) >= 6 && Math.abs(dy) >= Math.abs(dx))) {
                g.aborted = true;
                dragKRef.current = null;
                rectRef.current = null;
                setDragK(null);
                return;
            }
            if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.8 || Math.abs(dy) >= 12) return;
            g.engaged = true;
            try {
                e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
            hapticTap("light");
        }
        const k = calcK(e.clientX);
        if (k !== dragKRef.current) {
            dragKRef.current = k;
            setDragK(k);
        }
    };

    const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        const g = gestureRef.current;
        gestureRef.current = null;
        if (!g || g.aborted || e.pointerId !== g.pointerId) {
            dragKRef.current = null;
            rectRef.current = null;
            setDragK(null);
            return;
        }
        const isTouch = e.pointerType === "touch";
        const totalMove = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
        const scrollMoved = isTouch && Math.abs(getScrollOffsetSum(barRef.current) - g.startScroll) >= 2;
        const elapsed = performance.now() - g.startTime;
        const k = g.engaged
            ? (dragKRef.current ?? calcK(e.clientX))
            : !g.startedAfterScroll && !scrollMoved && totalMove < 6 && elapsed < 260
              ? calcK(e.clientX)
              : null;
        dragKRef.current = null;
        rectRef.current = null;
        setDragK(null);
        if (k === null) return;
        hapticTap("light");
        onCommitK(k);
    };

    const onCancel = () => {
        gestureRef.current = null;
        dragKRef.current = null;
        rectRef.current = null;
        setDragK(null);
    };

    const thumbPct = Math.max(0, Math.min(100, ((shownK - 2000) / 4500) * 100));

    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span>White Temperature</span>
                <span className="font-mono text-[var(--text-secondary)]">{shownK}K</span>
            </div>
            <div
                ref={barRef}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onCancel}
                role="slider"
                aria-label={`${label} color temperature`}
                aria-valuemin={2000}
                aria-valuemax={6500}
                aria-valuenow={shownK}
                style={{
                    touchAction: "pan-y",
                    background: "linear-gradient(90deg, #ff9638 0%, #ffd296 42%, #fff6e5 68%, #cbe4ff 100%)",
                }}
                className="relative h-6 w-full cursor-pointer select-none rounded-full border border-white/15"
            >
                <span
                    className="pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-neutral-900 bg-white shadow"
                    style={{ left: `${thumbPct}%` }}
                />
            </div>
        </div>
    );
}
