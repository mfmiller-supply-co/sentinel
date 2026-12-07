import { api } from "../../api/client";
import type { TwinAtmosphereState } from "./twinAtmosphere";

export const TWIN_AMBIENT_LIGHTING_PREF_KEY = "twin_ambient_lighting";

export type TwinAmbientScheduleKind = "dusk_to_time" | "dusk_to_dawn" | "fixed_window" | "always_on" | "off";

export type TwinAmbientColorPreset =
    | "warm_edison"
    | "soft_white"
    | "festive_multi"
    | "amber_fall"
    | "ice_blue"
    | "custom";

export interface TwinAmbientLightConfig {
    schedule: TwinAmbientScheduleKind;
    /** 24h HH:MM used by fixed_window */
    startTime: string;
    /** 24h HH:MM used by dusk_to_time and fixed_window */
    endTime: string;
    colorPreset: TwinAmbientColorPreset;
    colorHex: string;
    brightnessPct: number;
    overrideMode?: "auto" | "force_on" | "force_off";
}

export interface TwinAmbientGroup {
    id: string;
    name: string;
    config: TwinAmbientLightConfig;
}

export interface TwinAmbientLightingState {
    version: 1;
    groups: TwinAmbientGroup[];
    /** Maps 3D equipment assetId -> groupId */
    assetGroupById: Record<string, string>;
    /** Maps 3D equipment assetId -> standalone timer config */
    assetConfigById: Record<string, TwinAmbientLightConfig>;
}

export const EMPTY_AMBIENT_LIGHTING_STATE: TwinAmbientLightingState = {
    version: 1,
    groups: [],
    assetGroupById: {},
    assetConfigById: {},
};

export const AMBIENT_COLOR_PRESETS: Record<
    TwinAmbientColorPreset,
    { label: string; hex: string; swatch: string; festiveMulti?: boolean }
> = {
    warm_edison: { label: "Warm Edison (2400K)", hex: "#ffbe6b", swatch: "#ffbe6b" },
    soft_white: { label: "Soft White (3000K)", hex: "#ffe4be", swatch: "#ffe4be" },
    festive_multi: {
        label: "Christmas Multi-Color",
        hex: "#ffd166",
        swatch: "linear-gradient(135deg,#ef4444,#22c55e,#fbbf24,#38bdf8)",
        festiveMulti: true,
    },
    amber_fall: { label: "Halloween Amber", hex: "#ff7a18", swatch: "#ff7a18" },
    ice_blue: { label: "Winter Ice White", hex: "#bae6fd", swatch: "#bae6fd" },
    custom: { label: "Custom Color", hex: "#ffbe6b", swatch: "#ffbe6b" },
};

export const DEFAULT_AMBIENT_CONFIG: TwinAmbientLightConfig = {
    schedule: "dusk_to_time",
    startTime: "17:30",
    endTime: "22:00",
    colorPreset: "warm_edison",
    colorHex: "#ffbe6b",
    brightnessPct: 85,
    overrideMode: "auto",
};

export const AMBIENT_GROUP_TEMPLATES: ReadonlyArray<{
    label: string;
    name: string;
    config: TwinAmbientLightConfig;
}> = [
    {
        label: "Patio String Lights",
        name: "Patio String Lights",
        config: {
            schedule: "dusk_to_time",
            startTime: "18:00",
            endTime: "22:00",
            colorPreset: "warm_edison",
            colorHex: "#ffbe6b",
            brightnessPct: 85,
            overrideMode: "auto",
        },
    },
    {
        label: "Christmas Lights",
        name: "Christmas Lights",
        config: {
            schedule: "dusk_to_time",
            startTime: "17:00",
            endTime: "23:00",
            colorPreset: "festive_multi",
            colorHex: "#ffd166",
            brightnessPct: 95,
            overrideMode: "auto",
        },
    },
    {
        label: "Landscape / Path",
        name: "Landscape Lights",
        config: {
            schedule: "dusk_to_dawn",
            startTime: "18:00",
            endTime: "06:30",
            colorPreset: "soft_white",
            colorHex: "#ffe4be",
            brightnessPct: 70,
            overrideMode: "auto",
        },
    },
];

function parseHhMm(raw: string, fallbackMins: number): number {
    const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
    if (!m) return fallbackMins;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
        return fallbackMins;
    }
    return h * 60 + min;
}

export function formatTime12h(hhmm: string): string {
    const mins = parseHhMm(hhmm, 22 * 60);
    const h24 = Math.floor(mins / 60);
    const m = mins % 60;
    const suffix = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function describeAmbientSchedule(config: TwinAmbientLightConfig): string {
    if (config.overrideMode === "force_on") return "Preview On";
    if (config.overrideMode === "force_off") return "Forced Off";
    switch (config.schedule) {
        case "dusk_to_time":
            return `Dusk → ${formatTime12h(config.endTime)}`;
        case "dusk_to_dawn":
            return "Dusk → Dawn";
        case "fixed_window":
            return `${formatTime12h(config.startTime)} → ${formatTime12h(config.endTime)}`;
        case "always_on":
            return "Always On";
        case "off":
            return "Off";
    }
}

/**
 * Evaluates whether a timer-scheduled ambient light should be lit right now,
 * synced with live NOAA solar elevation / atmosphere dusk state.
 */
export function evaluateAmbientLightOn(
    config: TwinAmbientLightConfig,
    atmosphere: TwinAtmosphereState | null,
    now: Date = new Date(),
): boolean {
    if (config.overrideMode === "force_on") return true;
    if (config.overrideMode === "force_off" || config.schedule === "off") return false;
    if (config.schedule === "always_on") return true;

    const curMins = now.getHours() * 60 + now.getMinutes();
    const isDark = atmosphere
        ? atmosphere.isNight || atmosphere.phase === "dusk" || atmosphere.sunAltDeg < 4
        : curMins >= 18 * 60 || curMins < 6 * 60;

    if (config.schedule === "dusk_to_dawn") {
        return isDark;
    }

    if (config.schedule === "dusk_to_time") {
        if (!isDark) return false;
        const endMins = parseHhMm(config.endTime, 22 * 60);
        if (endMins >= 12 * 60) {
            return curMins >= 12 * 60 && curMins < endMins;
        }
        // Cutoff is after midnight (e.g. 00:30 or 01:00)
        return curMins >= 12 * 60 || curMins < endMins;
    }

    // fixed_window
    const startMins = parseHhMm(config.startTime, 17 * 60 + 30);
    const endMins = parseHhMm(config.endTime, 22 * 60);
    if (startMins <= endMins) {
        return curMins >= startMins && curMins < endMins;
    }
    return curMins >= startMins || curMins < endMins;
}

export function resolveEffectiveAmbientConfig(
    assetId: string,
    state: TwinAmbientLightingState,
): { config: TwinAmbientLightConfig; group: TwinAmbientGroup | null } | null {
    const groupId = state.assetGroupById[assetId];
    if (groupId) {
        const grp = state.groups.find((g) => g.id === groupId) ?? null;
        if (grp) return { config: grp.config, group: grp };
    }
    const standalone = state.assetConfigById[assetId];
    if (standalone) return { config: standalone, group: null };
    return null;
}

function sanitizeConfig(raw: unknown): TwinAmbientLightConfig | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const schedule: TwinAmbientScheduleKind =
        r.schedule === "dusk_to_time" ||
        r.schedule === "dusk_to_dawn" ||
        r.schedule === "fixed_window" ||
        r.schedule === "always_on" ||
        r.schedule === "off"
            ? r.schedule
            : "dusk_to_time";
    const colorPreset: TwinAmbientColorPreset =
        r.colorPreset === "warm_edison" ||
        r.colorPreset === "soft_white" ||
        r.colorPreset === "festive_multi" ||
        r.colorPreset === "amber_fall" ||
        r.colorPreset === "ice_blue" ||
        r.colorPreset === "custom"
            ? r.colorPreset
            : "warm_edison";
    const colorHex =
        typeof r.colorHex === "string" && /^#[0-9a-fA-F]{6}$/.test(r.colorHex)
            ? r.colorHex
            : AMBIENT_COLOR_PRESETS[colorPreset].hex;
    const brightnessPct =
        typeof r.brightnessPct === "number" && Number.isFinite(r.brightnessPct)
            ? Math.max(10, Math.min(100, Math.round(r.brightnessPct)))
            : 85;
    const overrideMode =
        r.overrideMode === "force_on" || r.overrideMode === "force_off" || r.overrideMode === "auto"
            ? r.overrideMode
            : "auto";
    return {
        schedule,
        startTime:
            typeof r.startTime === "string" && /^\d{1,2}:\d{2}$/.test(r.startTime) ? r.startTime : "17:30",
        endTime: typeof r.endTime === "string" && /^\d{1,2}:\d{2}$/.test(r.endTime) ? r.endTime : "22:00",
        colorPreset,
        colorHex,
        brightnessPct,
        overrideMode,
    };
}

export async function loadTwinAmbientLighting(): Promise<TwinAmbientLightingState> {
    try {
        const res = await api.getPreference(TWIN_AMBIENT_LIGHTING_PREF_KEY);
        if (!res || typeof res !== "object" || Array.isArray(res)) return EMPTY_AMBIENT_LIGHTING_STATE;
        const container =
            res.value && typeof res.value === "object" && !Array.isArray(res.value)
                ? (res.value as Record<string, unknown>)
                : (res as Record<string, unknown>);

        const groups: TwinAmbientGroup[] = [];
        if (Array.isArray(container.groups)) {
            for (const g of container.groups) {
                if (!g || typeof g !== "object") continue;
                const obj = g as Record<string, unknown>;
                const cfg = sanitizeConfig(obj.config);
                if (typeof obj.id === "string" && obj.id && typeof obj.name === "string" && obj.name && cfg) {
                    groups.push({ id: obj.id, name: obj.name, config: cfg });
                }
            }
        }
        const assetGroupById: Record<string, string> = {};
        if (container.assetGroupById && typeof container.assetGroupById === "object") {
            for (const [k, v] of Object.entries(container.assetGroupById as Record<string, unknown>)) {
                if (typeof k === "string" && typeof v === "string" && k && v) {
                    assetGroupById[k] = v;
                }
            }
        }
        const assetConfigById: Record<string, TwinAmbientLightConfig> = {};
        if (container.assetConfigById && typeof container.assetConfigById === "object") {
            for (const [k, v] of Object.entries(container.assetConfigById as Record<string, unknown>)) {
                const cfg = sanitizeConfig(v);
                if (typeof k === "string" && k && cfg) {
                    assetConfigById[k] = cfg;
                }
            }
        }
        return { version: 1, groups, assetGroupById, assetConfigById };
    } catch {
        return EMPTY_AMBIENT_LIGHTING_STATE;
    }
}

export async function saveTwinAmbientLighting(state: TwinAmbientLightingState): Promise<void> {
    await api.putPreference(TWIN_AMBIENT_LIGHTING_PREF_KEY, state);
}
