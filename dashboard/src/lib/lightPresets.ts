import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Resource } from "../api/client";
import {
    asBool,
    asNum,
    hasCap,
    isLightReachable,
    kelvinToRgb,
    resolveLightRgb,
    rgbToHsv,
} from "../components/LightControls";

export const CUSTOM_LIGHT_PRESETS_PREF_KEY = "custom_light_presets";
export const CUSTOM_LIGHT_PRESETS_QUERY_KEY = ["preference", CUSTOM_LIGHT_PRESETS_PREF_KEY] as const;

export interface LightPresetStop {
    mode: "color" | "ct";
    /** Hex string like "#dc2626" for color stops (used for preview & conversion). */
    hex?: string;
    hue?: number;
    saturation?: number;
    /** Color temperature in Kelvin (2000–6500) for white stops. */
    kelvin?: number;
}

export interface CustomLightPreset {
    id: string;
    name: string;
    brightness: number;
    stops: LightPresetStop[];
    created_at: string;
}

export interface PresetCommandPlan {
    resource_id: string;
    command_name: string;
    input: Record<string, unknown>;
}

export function rgbToHex(r: number, g: number, b: number): string {
    const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
    return "#" + [clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, "0")).join("");
}

export function hexToRgb(hex: string): [number, number, number] {
    const clean = hex.trim().replace(/^#/, "");
    if (/^[0-9a-f]{3}$/i.test(clean)) {
        const c0 = clean.charAt(0);
        const c1 = clean.charAt(1);
        const c2 = clean.charAt(2);
        const r = Number.parseInt(c0 + c0, 16);
        const g = Number.parseInt(c1 + c1, 16);
        const b = Number.parseInt(c2 + c2, 16);
        return [r, g, b];
    }
    if (/^[0-9a-f]{6}$/i.test(clean)) {
        const r = Number.parseInt(clean.slice(0, 2), 16);
        const g = Number.parseInt(clean.slice(2, 4), 16);
        const b = Number.parseInt(clean.slice(4, 6), 16);
        return [r, g, b];
    }
    return [255, 214, 170];
}

export function hexToHsv(hex: string): { hue: number; saturation: number } {
    const [r, g, b] = hexToRgb(hex);
    const [hue, saturation] = rgbToHsv(r, g, b);
    return { hue: Math.round(hue), saturation: Math.round(saturation) };
}

export function stopPreviewHex(stop: LightPresetStop): string {
    if (stop.mode === "ct") {
        const [r, g, b] = kelvinToRgb(stop.kelvin ?? 2700);
        return rgbToHex(r, g, b);
    }
    if (stop.hex && /^#[0-9a-f]{3,6}$/i.test(stop.hex.trim())) {
        return stop.hex.trim();
    }
    const h = stop.hue ?? 0;
    const s = stop.saturation ?? 100;
    const c = Math.max(0, Math.min(1, s / 100));
    const hh = ((h % 360) + 360) % 360;
    const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
    const m = 1 - c;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hh < 60) [r1, g1, b1] = [c, x, 0];
    else if (hh < 120) [r1, g1, b1] = [x, c, 0];
    else if (hh < 180) [r1, g1, b1] = [0, c, x];
    else if (hh < 240) [r1, g1, b1] = [0, x, c];
    else if (hh < 300) [r1, g1, b1] = [x, 0, c];
    else [r1, g1, b1] = [c, 0, x];
    return rgbToHex((r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255);
}

export function presetOrbBackground(stops: LightPresetStop[]): string {
    const colors = stops.map(stopPreviewHex).slice(0, 4);
    const first = colors[0];
    if (!first) return "var(--accent)";
    const second = colors[1];
    if (!second) return first;
    if (colors.length === 2) {
        return `linear-gradient(135deg, ${first} 0%, ${first} 48%, ${second} 52%, ${second} 100%)`;
    }
    const step = 100 / colors.length;
    const segments = colors
        .map((hex, i) => `${hex} ${Math.round(i * step)}% ${Math.round((i + 1) * step)}%`)
        .join(", ");
    return `conic-gradient(from 25deg, ${segments})`;
}

export function parseCustomLightPresets(raw: unknown): CustomLightPreset[] {
    if (!raw || typeof raw !== "object") return [];
    const obj = raw as Record<string, unknown>;
    const container =
        obj.value && typeof obj.value === "object" ? (obj.value as Record<string, unknown>) : obj;
    const arr = Array.isArray(container.presets) ? container.presets : [];
    const out: CustomLightPreset[] = [];
    for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        const name = typeof rec.name === "string" ? rec.name.trim() : "";
        if (!id || !name) continue;
        const brightness = Math.max(
            1,
            Math.min(100, Math.round(typeof rec.brightness === "number" ? rec.brightness : 100)),
        );
        const rawStops = Array.isArray(rec.stops) ? rec.stops : [];
        const stops: LightPresetStop[] = [];
        for (const s of rawStops) {
            if (!s || typeof s !== "object") continue;
            const sr = s as Record<string, unknown>;
            const mode = sr.mode === "ct" ? "ct" : "color";
            if (mode === "ct") {
                const k = Math.max(
                    2000,
                    Math.min(6500, Math.round(typeof sr.kelvin === "number" ? sr.kelvin : 2700)),
                );
                stops.push({ mode: "ct", kelvin: k });
            } else {
                const hex = typeof sr.hex === "string" ? sr.hex.trim() : undefined;
                const derived = hex ? hexToHsv(hex) : null;
                const hue =
                    typeof sr.hue === "number"
                        ? ((Math.round(sr.hue) % 360) + 360) % 360
                        : (derived?.hue ?? 0);
                const saturation =
                    typeof sr.saturation === "number"
                        ? Math.max(0, Math.min(100, Math.round(sr.saturation)))
                        : (derived?.saturation ?? 100);
                stops.push({
                    mode: "color",
                    hex: hex ?? stopPreviewHex({ mode: "color", hue, saturation }),
                    hue,
                    saturation,
                });
            }
        }
        if (stops.length === 0) continue;
        out.push({
            id,
            name,
            brightness,
            stops,
            created_at: typeof rec.created_at === "string" ? rec.created_at : new Date().toISOString(),
        });
    }
    return out;
}

/**
 * Captures the live color/Kelvin palette and brightness from a room's lights so the user can
 * style their bulbs (e.g. Red + Green + Warm Gold for Christmas) and save it in 1 tap.
 */
export function capturePresetFromLights(lights: Resource[]): {
    brightness: number;
    stops: LightPresetStop[];
} {
    const reachable = lights.filter(isLightReachable);
    const lit = reachable.filter((l) => {
        const st = (typeof l.state === "object" && l.state !== null ? l.state : {}) as Record<
            string,
            unknown
        >;
        return asBool(st.on) === true;
    });
    const source = lit.length > 0 ? lit : reachable.length > 0 ? reachable : lights;
    if (source.length === 0) {
        return {
            brightness: 85,
            stops: [{ mode: "ct", kelvin: 2700 }],
        };
    }

    let briSum = 0;
    let briCount = 0;
    const stops: LightPresetStop[] = [];
    for (const light of source) {
        const st = (typeof light.state === "object" && light.state !== null ? light.state : {}) as Record<
            string,
            unknown
        >;
        const bri = asNum(st.brightness);
        if (bri !== null && bri > 0) {
            briSum += bri;
            briCount += 1;
        }
        const colorMode = typeof st.color_mode === "string" ? st.color_mode : "";
        const ctK = asNum(st.color_temp_k);
        const hue = asNum(st.hue);
        const sat = asNum(st.saturation);

        if (colorMode === "ct" || (ctK !== null && (sat === null || sat <= 12))) {
            stops.push({
                mode: "ct",
                kelvin: Math.max(2000, Math.min(6500, Math.round(ctK ?? 2700))),
            });
        } else if (hasCap(light, "color_control") || hue !== null || colorMode === "hs") {
            const [r, g, b] = resolveLightRgb(light);
            const [derivedH, derivedS] = rgbToHsv(r, g, b);
            const h = Math.round(hue ?? derivedH);
            const s = Math.round(sat ?? derivedS);
            if (s <= 10 && ctK !== null) {
                stops.push({
                    mode: "ct",
                    kelvin: Math.max(2000, Math.min(6500, Math.round(ctK))),
                });
            } else {
                stops.push({
                    mode: "color",
                    hex: rgbToHex(r, g, b),
                    hue: ((h % 360) + 360) % 360,
                    saturation: Math.max(0, Math.min(100, s)),
                });
            }
        } else {
            stops.push({
                mode: "ct",
                kelvin: Math.max(2000, Math.min(6500, Math.round(ctK ?? 2700))),
            });
        }
    }

    // Keep exact multi-bulb palette up to 8 stops; if every bulb is identical, collapse to 1 clean stop
    const uniqueKeys = new Set(
        stops.map((s) =>
            s.mode === "ct"
                ? `ct:${Math.round((s.kelvin ?? 2700) / 100)}`
                : `c:${Math.round((s.hue ?? 0) / 8)}:${Math.round((s.saturation ?? 100) / 10)}`,
        ),
    );
    const firstStop = stops[0];
    const finalStops: LightPresetStop[] =
        uniqueKeys.size === 1 && firstStop ? [firstStop] : stops.slice(0, 8);

    const avgBri = briCount > 0 ? Math.max(10, Math.min(100, Math.round(briSum / briCount))) : 85;
    return {
        brightness: avgBri,
        stops: finalStops,
    };
}

/**
 * Builds the exact per-bulb (or group fallback) Command Bus actions to apply a custom preset to any room.
 * Multi-color presets cycle their stops across the room's color-capable bulbs (e.g. Bulb 1 Red, Bulb 2 Green,
 * Bulb 3 Gold, Bulb 4 Red...) while white-only bulbs receive the preset's warm/cool Kelvin & brightness.
 */
export function buildRoomPresetCommands(
    preset: CustomLightPreset,
    memberLights: Resource[],
    fallbackGroupIds: string[] = [],
): PresetCommandPlan[] {
    const stops = preset.stops.length > 0 ? preset.stops : [{ mode: "ct" as const, kelvin: 2700 }];
    const bri = Math.max(1, Math.min(100, Math.round(preset.brightness)));
    const fallbackCt = stops.find((s) => s.mode === "ct")?.kelvin ?? 2700;

    if (memberLights.length === 0) {
        const primary: LightPresetStop = stops[0] ?? { mode: "ct", kelvin: 2700 };
        return fallbackGroupIds.map((gid) => {
            if (primary.mode === "color") {
                const hsv =
                    primary.hue !== undefined && primary.saturation !== undefined
                        ? { hue: primary.hue, saturation: primary.saturation }
                        : hexToHsv(primary.hex ?? "#ff8844");
                return {
                    resource_id: gid,
                    command_name: "light.set_color",
                    input: { hue: hsv.hue, saturation: hsv.saturation, brightness: bri },
                };
            }
            return {
                resource_id: gid,
                command_name: "light.set_color_temp",
                input: { color_temp_k: primary.kelvin ?? 2700, brightness: bri },
            };
        });
    }

    // Prefer reachable bulbs, but if all report offline still target them so command-heal can wake them.
    const reachable = memberLights.filter(isLightReachable);
    const targets = reachable.length > 0 ? reachable : memberLights;

    // Sort deterministically by name so multi-bulb palettes apply consistently every tap.
    const sorted = [...targets].sort((a, b) => a.name.localeCompare(b.name));
    const plans: PresetCommandPlan[] = [];
    let colorIdx = 0;

    for (const light of sorted) {
        const supportsColor = hasCap(light, "color_control");
        const supportsCt = hasCap(light, "color_temp_control");
        const supportsDim = hasCap(light, "dimmable");

        if (supportsColor) {
            const stop: LightPresetStop = stops[colorIdx % stops.length] ?? { mode: "ct", kelvin: 2700 };
            colorIdx += 1;
            if (stop.mode === "color") {
                const hsv =
                    stop.hue !== undefined && stop.saturation !== undefined
                        ? { hue: stop.hue, saturation: stop.saturation }
                        : hexToHsv(stop.hex ?? "#ff8844");
                plans.push({
                    resource_id: light.id,
                    command_name: "light.set_color",
                    input: {
                        hue: hsv.hue,
                        saturation: hsv.saturation,
                        brightness: bri,
                    },
                });
            } else if (supportsCt) {
                plans.push({
                    resource_id: light.id,
                    command_name: "light.set_color_temp",
                    input: {
                        color_temp_k: stop.kelvin ?? 2700,
                        brightness: bri,
                    },
                });
            } else {
                const [r, g, b] = kelvinToRgb(stop.kelvin ?? 2700);
                const [h, s] = rgbToHsv(r, g, b);
                plans.push({
                    resource_id: light.id,
                    command_name: "light.set_color",
                    input: {
                        hue: Math.round(h),
                        saturation: Math.round(s),
                        brightness: bri,
                    },
                });
            }
        } else if (supportsCt) {
            plans.push({
                resource_id: light.id,
                command_name: "light.set_color_temp",
                input: {
                    color_temp_k: fallbackCt,
                    brightness: bri,
                },
            });
        } else if (supportsDim) {
            plans.push({
                resource_id: light.id,
                command_name: "light.set_brightness",
                input: { brightness: bri },
            });
        } else {
            plans.push({
                resource_id: light.id,
                command_name: "switch.set_state",
                input: { on: true },
            });
        }
    }

    return plans;
}

export function useCustomLightPresets() {
    const qc = useQueryClient();
    const { data, isLoading } = useQuery({
        queryKey: CUSTOM_LIGHT_PRESETS_QUERY_KEY,
        queryFn: () => api.getPreference(CUSTOM_LIGHT_PRESETS_PREF_KEY),
        staleTime: 60_000,
    });

    const presets = parseCustomLightPresets(data);

    const persistMutation = useMutation({
        mutationFn: async (next: CustomLightPreset[]) => {
            await api.putPreference(CUSTOM_LIGHT_PRESETS_PREF_KEY, { presets: next });
            return next;
        },
        onSuccess: (next) => {
            qc.setQueryData(CUSTOM_LIGHT_PRESETS_QUERY_KEY, {
                key: CUSTOM_LIGHT_PRESETS_PREF_KEY,
                value: { presets: next },
            });
        },
    });

    const savePreset = async (preset: Omit<CustomLightPreset, "id" | "created_at"> & { id?: string }) => {
        const cleanName = preset.name.trim();
        const existingIdx = preset.id
            ? presets.findIndex((p) => p.id === preset.id)
            : presets.findIndex((p) => p.name.toLowerCase() === cleanName.toLowerCase());
        const existingItem = existingIdx >= 0 ? presets[existingIdx] : undefined;
        const saved: CustomLightPreset = {
            id:
                preset.id ??
                (existingItem
                    ? existingItem.id
                    : `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`),
            name: cleanName,
            brightness: Math.max(1, Math.min(100, Math.round(preset.brightness))),
            stops: preset.stops,
            created_at: existingItem ? existingItem.created_at : new Date().toISOString(),
        };
        const next = [...presets];
        if (existingIdx >= 0) {
            next[existingIdx] = saved;
        } else {
            next.unshift(saved);
        }
        await persistMutation.mutateAsync(next);
        return saved;
    };

    const deletePreset = async (id: string) => {
        const next = presets.filter((p) => p.id !== id);
        await persistMutation.mutateAsync(next);
    };

    return {
        presets,
        isLoading,
        saving: persistMutation.isPending,
        savePreset,
        deletePreset,
    };
}
