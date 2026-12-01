import { Home, Moon, Plane, Sun, Flame, Sparkles } from "lucide-react";
import type { Resource } from "../api/client";

export const CLIMATE_MIN_TEMP_F = 50;
export const CLIMATE_MAX_TEMP_F = 88;
export const COMFORT_PREF_KEY = "climate_comfort_settings";

export type ComfortIconKey = "home" | "sleep" | "away" | "sun" | "flame" | "sparkles";
export type ComfortModeOption = "keep" | "heat" | "cool" | "auto" | "off";

export interface ThermostatComfortOverride {
    heatF: number;
    coolF: number;
    mode?: ComfortModeOption;
}

export interface ComfortSetting {
    id: string;
    name: string;
    icon: ComfortIconKey;
    heatF: number;
    coolF: number;
    mode: ComfortModeOption;
    builtin?: boolean;
    /** Optional per-thermostat target overrides keyed by Resource ID */
    overrides?: Record<string, ThermostatComfortOverride>;
}

export const DEFAULT_COMFORT_SETTINGS: ComfortSetting[] = [
    { id: "home", name: "Home", icon: "home", heatF: 70, coolF: 74, mode: "keep", builtin: true },
    { id: "sleep", name: "Sleep", icon: "sleep", heatF: 66, coolF: 72, mode: "keep", builtin: true },
    { id: "away", name: "Away", icon: "away", heatF: 62, coolF: 78, mode: "keep", builtin: true },
];

export const COMFORT_ICONS: Array<{ id: ComfortIconKey; label: string; Icon: typeof Home }> = [
    { id: "home", label: "Home", Icon: Home },
    { id: "sleep", label: "Sleep", Icon: Moon },
    { id: "away", label: "Away", Icon: Plane },
    { id: "sun", label: "Morning", Icon: Sun },
    { id: "flame", label: "Warm", Icon: Flame },
    { id: "sparkles", label: "Custom", Icon: Sparkles },
];

export function getComfortIcon(key: ComfortIconKey) {
    return COMFORT_ICONS.find((i) => i.id === key)?.Icon ?? Home;
}

function clampHeat(v: unknown, fallback: number): number {
    const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
    return Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F - 2, n));
}

function clampCool(v: unknown, heatF: number, fallback: number): number {
    const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
    return Math.max(heatF + 2, Math.min(CLIMATE_MAX_TEMP_F, n));
}

function parseMode(v: unknown, fallback: ComfortModeOption = "keep"): ComfortModeOption {
    const s = String(v ?? "");
    return ["keep", "heat", "cool", "auto", "off"].includes(s) ? (s as ComfortModeOption) : fallback;
}

export function parseComfortSettings(raw: unknown): ComfortSetting[] {
    if (!raw || typeof raw !== "object") return DEFAULT_COMFORT_SETTINGS;
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.items) || obj.items.length === 0) return DEFAULT_COMFORT_SETTINGS;
    const parsed: ComfortSetting[] = [];
    for (const item of obj.items) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        if (typeof r.id !== "string" || typeof r.name !== "string") continue;
        const heatF = clampHeat(r.heatF, 70);
        const coolF = clampCool(r.coolF, heatF, 74);
        const mode = parseMode(r.mode, "keep");
        const icon = (
            ["home", "sleep", "away", "sun", "flame", "sparkles"].includes(String(r.icon))
                ? String(r.icon)
                : "home"
        ) as ComfortIconKey;

        let overrides: Record<string, ThermostatComfortOverride> | undefined;
        if (r.overrides && typeof r.overrides === "object") {
            const rawOverrides = r.overrides as Record<string, unknown>;
            const nextOverrides: Record<string, ThermostatComfortOverride> = {};
            for (const [tid, ov] of Object.entries(rawOverrides)) {
                if (!ov || typeof ov !== "object") continue;
                const ovObj = ov as Record<string, unknown>;
                const oHeat = clampHeat(ovObj.heatF, heatF);
                const oCool = clampCool(ovObj.coolF, oHeat, coolF);
                nextOverrides[tid] = {
                    heatF: oHeat,
                    coolF: oCool,
                    mode: ovObj.mode ? parseMode(ovObj.mode, mode) : undefined,
                };
            }
            if (Object.keys(nextOverrides).length > 0) {
                overrides = nextOverrides;
            }
        }

        parsed.push({
            id: r.id,
            name: r.name,
            icon,
            heatF,
            coolF,
            mode,
            builtin: Boolean(r.builtin),
            overrides,
        });
    }
    return parsed.length > 0 ? parsed : DEFAULT_COMFORT_SETTINGS;
}

export function resolveThermostatComfortTarget(
    setting: ComfortSetting,
    thermostatId: string,
): { heatF: number; coolF: number; mode: ComfortModeOption; isCustom: boolean } {
    const ov = setting.overrides?.[thermostatId];
    if (ov) {
        return {
            heatF: ov.heatF,
            coolF: ov.coolF,
            mode: ov.mode ?? setting.mode,
            isCustom: true,
        };
    }
    return {
        heatF: setting.heatF,
        coolF: setting.coolF,
        mode: setting.mode,
        isCustom: false,
    };
}

export function buildComfortCommandForThermostat(
    setting: ComfortSetting,
    thermostat: Resource,
): { command_name: string; resource_id: string; input: Record<string, unknown> } {
    const resolved = resolveThermostatComfortTarget(setting, thermostat.id);
    const st =
        typeof thermostat.state === "object" && thermostat.state !== null
            ? (thermostat.state as Record<string, unknown>)
            : {};
    const currentMode = typeof st.mode === "string" && st.mode ? st.mode.toLowerCase() : "heat";
    const effectiveMode = resolved.mode === "keep" ? currentMode : resolved.mode;

    if (effectiveMode === "off") {
        return {
            command_name: "climate.set_mode",
            resource_id: thermostat.id,
            input: { mode: "off" },
        };
    }

    const input: Record<string, unknown> = {};
    if (resolved.mode !== "keep") {
        input.mode = resolved.mode;
    }
    if (effectiveMode === "auto") {
        input.heat_setpoint_f = resolved.heatF;
        input.cool_setpoint_f = resolved.coolF;
    } else {
        input.target_temp_f = effectiveMode === "cool" ? resolved.coolF : resolved.heatF;
        input.heat_setpoint_f = resolved.heatF;
        input.cool_setpoint_f = resolved.coolF;
    }

    return {
        command_name: "climate.set_target_temperature",
        resource_id: thermostat.id,
        input,
    };
}
