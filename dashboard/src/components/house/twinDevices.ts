import { api, type Resource } from "../../api/client";
import { buildingZUpToGltf } from "./twinTypes";

export const TWIN_DEVICE_PINS_PREF_KEY = "twin_device_pins";
export const TWIN_HOUSE_ASSET_LINKS_PREF_KEY = "twin_house_asset_links";
export const TWIN_SEASONAL_TAGS_PREF_KEY = "twin_seasonal_tags";

export type TwinSeasonalPreset =
    | "always"
    | "spring"
    | "summer"
    | "fall_halloween"
    | "winter_holiday"
    | "custom";

export interface TwinSeasonalRule {
    preset: Exclude<TwinSeasonalPreset, "always">;
    /** 1-12 */
    startMonth?: number;
    /** 1-31 */
    startDay?: number;
    /** 1-12 */
    endMonth?: number;
    /** 1-31 */
    endDay?: number;
}

export const SEASONAL_PRESET_META: Record<
    Exclude<TwinSeasonalPreset, "always">,
    { label: string; shortLabel: string; rangeLabel: string; start: [number, number]; end: [number, number] }
> = {
    fall_halloween: {
        label: "Fall & Halloween",
        shortLabel: "Fall",
        rangeLabel: "Sep 15 – Nov 15",
        start: [9, 15],
        end: [11, 15],
    },
    winter_holiday: {
        label: "Winter & Holidays",
        shortLabel: "Winter",
        rangeLabel: "Nov 20 – Jan 10",
        start: [11, 20],
        end: [1, 10],
    },
    spring: {
        label: "Spring",
        shortLabel: "Spring",
        rangeLabel: "Mar 20 – Jun 20",
        start: [3, 20],
        end: [6, 20],
    },
    summer: {
        label: "Summer",
        shortLabel: "Summer",
        rangeLabel: "Jun 21 – Sep 14",
        start: [6, 21],
        end: [9, 14],
    },
    custom: {
        label: "Custom Dates",
        shortLabel: "Seasonal",
        rangeLabel: "Custom window",
        start: [10, 1],
        end: [10, 31],
    },
};

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthDayKey(month: number, day: number): number {
    return month * 100 + day;
}

/** Returns true if an asset with this seasonal rule should be visible on `now` (supports Dec→Jan wrap). */
export function isSeasonalRuleActive(rule: TwinSeasonalRule | undefined, now: Date = new Date()): boolean {
    if (!rule) return true;
    const meta = SEASONAL_PRESET_META[rule.preset];
    if (!meta) return true;
    const sm = rule.preset === "custom" ? (rule.startMonth ?? meta.start[0]) : meta.start[0];
    const sd = rule.preset === "custom" ? (rule.startDay ?? meta.start[1]) : meta.start[1];
    const em = rule.preset === "custom" ? (rule.endMonth ?? meta.end[0]) : meta.end[0];
    const ed = rule.preset === "custom" ? (rule.endDay ?? meta.end[1]) : meta.end[1];

    const cur = monthDayKey(now.getMonth() + 1, now.getDate());
    const start = monthDayKey(sm, sd);
    const end = monthDayKey(em, ed);
    if (start <= end) {
        return cur >= start && cur <= end;
    }
    // Wraps across year boundary (e.g. Nov 20 → Jan 10)
    return cur >= start || cur <= end;
}

export function describeSeasonalRule(rule: TwinSeasonalRule): string {
    if (rule.preset !== "custom") {
        return `${SEASONAL_PRESET_META[rule.preset].shortLabel} (${SEASONAL_PRESET_META[rule.preset].rangeLabel})`;
    }
    const sm = Math.max(1, Math.min(12, rule.startMonth ?? 10));
    const sd = Math.max(1, Math.min(31, rule.startDay ?? 1));
    const em = Math.max(1, Math.min(12, rule.endMonth ?? 10));
    const ed = Math.max(1, Math.min(31, rule.endDay ?? 31));
    return `${MONTH_SHORT[sm - 1]} ${sd} – ${MONTH_SHORT[em - 1]} ${ed}`;
}

export async function loadTwinSeasonalRules(): Promise<Record<string, TwinSeasonalRule>> {
    try {
        const res = await api.getPreference(TWIN_SEASONAL_TAGS_PREF_KEY);
        if (!res || typeof res !== "object" || Array.isArray(res)) return {};
        const container =
            res.value && typeof res.value === "object" && !Array.isArray(res.value)
                ? (res.value as Record<string, unknown>)
                : (res as Record<string, unknown>);
        const raw = container.rules ?? container;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
        const out: Record<string, TwinSeasonalRule> = {};
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            if (!v || typeof v !== "object" || Array.isArray(v)) continue;
            const r = v as Record<string, unknown>;
            const preset = r.preset;
            if (
                preset === "fall_halloween" ||
                preset === "winter_holiday" ||
                preset === "spring" ||
                preset === "summer" ||
                preset === "custom"
            ) {
                out[k] = {
                    preset,
                    startMonth: typeof r.startMonth === "number" ? r.startMonth : undefined,
                    startDay: typeof r.startDay === "number" ? r.startDay : undefined,
                    endMonth: typeof r.endMonth === "number" ? r.endMonth : undefined,
                    endDay: typeof r.endDay === "number" ? r.endDay : undefined,
                };
            }
        }
        return out;
    } catch {
        return {};
    }
}

export async function saveTwinSeasonalRules(rules: Record<string, TwinSeasonalRule>): Promise<void> {
    await api.putPreference(TWIN_SEASONAL_TAGS_PREF_KEY, { version: 1, rules });
}

export async function loadTwinHouseAssetLinks(): Promise<Record<string, string>> {
    try {
        const res = await api.getPreference(TWIN_HOUSE_ASSET_LINKS_PREF_KEY);
        if (!res || typeof res !== "object" || Array.isArray(res)) return {};
        const container =
            res.value && typeof res.value === "object" && !Array.isArray(res.value)
                ? (res.value as Record<string, unknown>)
                : (res as Record<string, unknown>);
        const rawLinks = container.links ?? container;
        if (!rawLinks || typeof rawLinks !== "object" || Array.isArray(rawLinks)) return {};
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawLinks as Record<string, unknown>)) {
            if (typeof k === "string" && typeof v === "string" && k.length > 0 && v.length > 0) {
                out[k] = v;
            }
        }
        return out;
    } catch {
        return {};
    }
}

export async function saveTwinHouseAssetLinks(links: Record<string, string>): Promise<void> {
    await api.putPreference(TWIN_HOUSE_ASSET_LINKS_PREF_KEY, { version: 1, links });
}

export interface TwinDevicePin {
    resourceId: string;
    /** Optional 3D Twin equipment asset ID (binds directly to the real 3D .glb model — zero synthetic bubble!) */
    linkedAssetId?: string;
    /** World position in Building Z-up meters [x=East, y=North, z=Up] (used when not linked to a 3D model) */
    positionZUp: [number, number, number];
    /** Floor bucket ("fl_exterior" | "fl_site" | "fl_lower" | "fl_main") */
    floorId: string;
    /** Horizontal aim azimuth in degrees (0 = North, 90 = East, 180 = South, 270 = West) */
    yawDeg: number;
    /** Vertical tilt in degrees (negative = angled down toward ground, e.g. -18) */
    pitchDeg: number;
    /** Horizontal field of view in degrees (e.g. 105 for turret, 138 for doorbell) */
    hfovDeg: number;
    /** Vertical field of view in degrees (e.g. 58) */
    vfovDeg: number;
    /** Visual coverage cone reach in meters (cameras) or Wi-Fi radius in meters (APs) */
    rangeM: number;
    /** Whether this device's FOV cone or Wi-Fi coverage dome renders */
    showFov: boolean;
    /** Optional Wi-Fi AP mount geometry ("ceiling" = 360° dome, "wall" = directional hemisphere) */
    mountStyle?: "ceiling" | "wall";
    /** Optional Wi-Fi band preset ("2.4" | "5" | "6") */
    wifiBand?: "2.4" | "5" | "6";
}

export interface TwinDevicePinsPayload {
    schema_version: 1;
    pins: TwinDevicePin[];
}

export type NetworkDeviceRole = "gateway" | "switch" | "wall_ap" | "ap";

export function classifyNetworkRole(resource: Resource): NetworkDeviceRole | null {
    if (String(resource.kind) !== "network_device") return null;
    const st = (resource.state ?? {}) as Record<string, unknown>;
    const role = typeof st.device_role === "string" ? st.device_role.toLowerCase() : "";
    const model = (resource.model ?? "").toLowerCase();
    const name = resource.name.toLowerCase();
    if (role.includes("udm") || role.includes("ugw") || role.includes("uxg") || model.includes("udm")) {
        return "gateway";
    }
    if (role.includes("usw") || model.includes("usw") || model.includes("usl") || model.includes("usmini")) {
        return "switch";
    }
    if (
        model.includes("-iw") ||
        model.includes("in-wall") ||
        model.includes("u6iw") ||
        model.includes("u7iw") ||
        name.includes("wall ap") ||
        name.includes("in-wall")
    ) {
        return "wall_ap";
    }
    return "ap";
}

export function isWifiApResource(resource: Resource): boolean {
    const netRole = classifyNetworkRole(resource);
    if (netRole === "ap" || netRole === "wall_ap") return true;
    const text = `${resource.name} ${resource.model ?? ""}`.toLowerCase();
    return (
        text.includes("access point") ||
        text.includes("wall ap") ||
        text.includes("u6-") ||
        text.includes("u7-") ||
        text.includes("uap")
    );
}

export function isCameraLikeResource(resource: Resource): boolean {
    const kind = String(resource.kind);
    return kind === "camera" || kind === "doorbell" || kind === "floodlight";
}

export function isLightResource(resource: Resource): boolean {
    const kind = String(resource.kind);
    if (kind === "light" || kind === "light_group" || kind === "floodlight") return true;
    if (kind === "switch" || kind === "outlet") {
        const n = resource.name.toLowerCase();
        return (
            n.includes("light") ||
            n.includes("lamp") ||
            n.includes("sconce") ||
            n.includes("porch") ||
            n.includes("chandelier") ||
            n.includes("pendant") ||
            n.includes("fixture")
        );
    }
    return false;
}

function clampByte(n: number): number {
    return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
    return `#${clampByte(r).toString(16).padStart(2, "0")}${clampByte(g).toString(16).padStart(2, "0")}${clampByte(b).toString(16).padStart(2, "0")}`;
}

/** Converts color temperature in Kelvin (1800K–9000K) to a realistic sRGB hex string. */
export function kelvinToHex(kelvin: number): string {
    const temp = Math.max(1500, Math.min(10000, kelvin)) / 100;
    const r = temp <= 66 ? 255 : 329.698727446 * Math.pow(Math.max(1, temp - 60), -0.1332047592);
    const g =
        temp <= 66
            ? 99.4708025861 * Math.log(Math.max(1, temp)) - 161.1195681661
            : 288.1221695283 * Math.pow(Math.max(1, temp - 60), -0.0755148492);
    const b =
        temp >= 66
            ? 255
            : temp <= 19
              ? 0
              : 138.5177312231 * Math.log(Math.max(1, temp - 10)) - 305.0447927307;
    return rgbToHex(r, g, b);
}

/** Converts Hue (0–360) and Saturation (0–100) to vivid sRGB hex for smart light emission. */
function hsToHex(hueDeg: number, satPct: number): string {
    const h = (((hueDeg % 360) + 360) % 360) / 60;
    const s = Math.max(0, Math.min(100, satPct)) / 100;
    const c = s;
    const x = c * (1 - Math.abs((h % 2) - 1));
    const m = 1 - c;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 1) {
        r = c;
        g = x;
    } else if (h < 2) {
        r = x;
        g = c;
    } else if (h < 3) {
        g = c;
        b = x;
    } else if (h < 4) {
        g = x;
        b = c;
    } else if (h < 5) {
        r = x;
        b = c;
    } else {
        r = c;
        b = x;
    }
    return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

export interface SmartLightLiveVisual {
    isOn: boolean;
    brightnessPct: number;
    colorHex: string;
    colorTempK: number | null;
}

export function extractSmartLightState(resource: Resource): SmartLightLiveVisual {
    const st = (resource.state ?? {}) as Record<string, unknown>;
    const isOn = st.on === true || st.power === true || st.state === "on";
    const rawBri =
        typeof st.brightness === "number"
            ? st.brightness
            : typeof st.level === "number"
              ? st.level
              : isOn
                ? 100
                : 0;
    const brightnessPct = Math.max(0, Math.min(100, rawBri <= 1 && rawBri > 0 ? rawBri * 100 : rawBri));

    const colorMode = typeof st.color_mode === "string" ? st.color_mode.toLowerCase() : "";
    const colorTempK =
        typeof st.color_temp_k === "number"
            ? st.color_temp_k
            : typeof st.kelvin === "number"
              ? st.kelvin
              : typeof st.color_temp === "number" && st.color_temp > 500
                ? st.color_temp
                : null;

    let colorHex = "#ffcf8c"; // warm 2800K residential glow default
    if (typeof st.hex === "string" && /^#[0-9a-fA-F]{6}$/.test(st.hex)) {
        colorHex = st.hex;
    } else if (
        Array.isArray(st.rgb) &&
        st.rgb.length >= 3 &&
        typeof st.rgb[0] === "number" &&
        typeof st.rgb[1] === "number" &&
        typeof st.rgb[2] === "number"
    ) {
        colorHex = rgbToHex(st.rgb[0], st.rgb[1], st.rgb[2]);
    } else if (
        (colorMode === "hs" || colorMode === "rgb" || colorMode === "xy" || colorTempK === null) &&
        typeof st.hue === "number" &&
        typeof st.saturation === "number" &&
        st.saturation > 5
    ) {
        colorHex = hsToHex(st.hue, st.saturation);
    } else if (colorTempK !== null) {
        colorHex = kelvinToHex(colorTempK);
    }

    return {
        isOn,
        brightnessPct,
        colorHex,
        colorTempK,
    };
}

export function defaultFovForResource(resource: Resource): {
    hfovDeg: number;
    vfovDeg: number;
    pitchDeg: number;
    rangeM: number;
    mountStyle?: "ceiling" | "wall";
    wifiBand?: "2.4" | "5" | "6";
} {
    const netRole = classifyNetworkRole(resource);
    if (netRole === "wall_ap") {
        return {
            hfovDeg: 140,
            vfovDeg: 90,
            pitchDeg: 0,
            rangeM: 8.5,
            mountStyle: "wall",
            wifiBand: "5",
        };
    }
    if (netRole === "ap" || isWifiApResource(resource)) {
        return {
            hfovDeg: 180,
            vfovDeg: 90,
            pitchDeg: 0,
            rangeM: 12,
            mountStyle: "ceiling",
            wifiBand: "5",
        };
    }
    const kind = String(resource.kind);
    const nameLower = resource.name.toLowerCase();
    if (kind === "doorbell" || nameLower.includes("doorbell")) {
        return { hfovDeg: 138, vfovDeg: 95, pitchDeg: -10, rangeM: 8 };
    }
    if (kind === "floodlight" || nameLower.includes("flood")) {
        return { hfovDeg: 120, vfovDeg: 70, pitchDeg: -22, rangeM: 12 };
    }
    return { hfovDeg: 105, vfovDeg: 58, pitchDeg: -18, rangeM: 11 };
}

export function deviceAccentHex(resource: Resource): string {
    const kind = String(resource.kind);
    if (kind === "camera" || kind === "doorbell") return "#10b981";
    if (isWifiApResource(resource)) return "#38bdf8";
    if (kind === "network_device") return "#818cf8";
    if (kind === "floodlight" || kind === "light" || kind === "light_group") return "#f59e0b";
    if (kind === "thermostat" || kind === "climate") return "#06b6d4";
    if (kind === "lock" || kind === "garage_door" || kind === "sensor") return "#a855f7";
    return "#3b82f6";
}

export function cardinalDirection(yawDeg: number): string {
    const norm = ((yawDeg % 360) + 360) % 360;
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    return dirs[Math.round(norm / 45) % 8] ?? "N";
}

/**
 * Convert a glTF Y-up world coordinate `(x, y, z)` back to Building Z-up meters `(x=East, y=North, z=Up)`.
 */
export function gltfToBuildingZUp(x: number, y: number, z: number): [number, number, number] {
    return [Number(x.toFixed(3)), Number((-z).toFixed(3)), Number(y.toFixed(3))];
}

/**
 * Compute a nice 3D camera fly-to pose to inspect a pinned device and its coverage frustum.
 */
export function computeDevicePinFocusPose(pin: TwinDevicePin): {
    target: [number, number, number];
    position: [number, number, number];
} {
    const [tx, ty, tz] = buildingZUpToGltf(pin.positionZUp[0], pin.positionZUp[1], pin.positionZUp[2]);
    // Step slightly out along the device's look direction + offset upward/sideways so the FOV cone is framed cleanly
    const yawRad = (pin.yawDeg * Math.PI) / 180;
    const fx = Math.sin(yawRad);
    const fz = -Math.cos(yawRad);
    const camYaw = yawRad + 0.52;
    const dist = 6.5;
    const px = tx + Math.sin(camYaw) * dist;
    const pz = tz - Math.cos(camYaw) * dist;
    const py = Math.max(1.8, ty + 2.8);
    return {
        target: [tx + fx * 1.4, Math.max(0.4, ty - 0.3), tz + fz * 1.4],
        position: [px, py, pz],
    };
}

export function parseTwinDevicePinsPref(raw: Record<string, unknown> | undefined): TwinDevicePin[] {
    if (!raw) return [];
    const container =
        raw.value && typeof raw.value === "object" && !Array.isArray(raw.value)
            ? (raw.value as Record<string, unknown>)
            : raw;
    const arr = container.pins;
    if (!Array.isArray(arr)) return [];

    const out: TwinDevicePin[] = [];
    for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        if (typeof r.resourceId !== "string" || !r.resourceId) continue;
        const pos = r.positionZUp;
        if (
            !Array.isArray(pos) ||
            pos.length < 3 ||
            typeof pos[0] !== "number" ||
            typeof pos[1] !== "number" ||
            typeof pos[2] !== "number"
        ) {
            continue;
        }
        out.push({
            resourceId: r.resourceId,
            linkedAssetId:
                typeof r.linkedAssetId === "string" && r.linkedAssetId ? r.linkedAssetId : undefined,
            positionZUp: [pos[0], pos[1], pos[2]],
            floorId: typeof r.floorId === "string" && r.floorId ? r.floorId : "fl_exterior",
            yawDeg: typeof r.yawDeg === "number" ? r.yawDeg : 180,
            pitchDeg: typeof r.pitchDeg === "number" ? r.pitchDeg : -18,
            hfovDeg: typeof r.hfovDeg === "number" ? r.hfovDeg : 105,
            vfovDeg: typeof r.vfovDeg === "number" ? r.vfovDeg : 58,
            rangeM: typeof r.rangeM === "number" ? r.rangeM : 11,
            showFov: typeof r.showFov === "boolean" ? r.showFov : true,
            mountStyle: r.mountStyle === "wall" || r.mountStyle === "ceiling" ? r.mountStyle : undefined,
            wifiBand:
                r.wifiBand === "2.4" || r.wifiBand === "5" || r.wifiBand === "6" ? r.wifiBand : undefined,
        });
    }
    return out;
}

export async function loadTwinDevicePins(): Promise<TwinDevicePin[]> {
    try {
        const res = await api.getPreference(TWIN_DEVICE_PINS_PREF_KEY);
        return parseTwinDevicePinsPref(res);
    } catch {
        return [];
    }
}

export async function saveTwinDevicePins(pins: TwinDevicePin[]): Promise<void> {
    const payload: TwinDevicePinsPayload = {
        schema_version: 1,
        pins,
    };
    await api.putPreference(TWIN_DEVICE_PINS_PREF_KEY, payload);
}

export function describeResourceLiveState(resource: Resource): string {
    const st = (resource.state ?? {}) as Record<string, unknown>;
    const kind = String(resource.kind);

    if (kind === "camera" || kind === "doorbell") {
        if (st.is_recording === true || st.recording === true) return "Recording · Live";
        if (resource.health === "healthy") return "Live · Online";
        return String(resource.health ?? "Camera");
    }
    if (kind === "network_device") {
        const netRole = classifyNetworkRole(resource);
        const roleLabel =
            netRole === "wall_ap"
                ? "Wall AP"
                : netRole === "ap"
                  ? "Wi-Fi AP"
                  : netRole === "switch"
                    ? "Switch"
                    : "Gateway";
        const clients =
            typeof st.connected_clients === "number"
                ? st.connected_clients
                : typeof st.num_sta === "number"
                  ? st.num_sta
                  : null;
        if (clients !== null) return `${roleLabel} · ${clients} clients`;
        if (typeof st.ip === "string" && st.ip) return `${roleLabel} · ${st.ip}`;
        return `${roleLabel} · ${resource.health === "healthy" ? "Online" : String(resource.health ?? "")}`;
    }
    if (kind === "light" || kind === "light_group" || kind === "switch" || kind === "outlet") {
        const isOn = st.on === true || st.power === true || st.state === "on";
        const bri = typeof st.brightness === "number" ? ` · ${Math.round(st.brightness)}%` : "";
        return isOn ? `On${bri}` : "Off";
    }
    if (kind === "thermostat") {
        const temp =
            typeof st.current_temperature === "number"
                ? `${Math.round(st.current_temperature)}°`
                : typeof st.temperature === "number"
                  ? `${Math.round(st.temperature)}°`
                  : null;
        const mode =
            typeof st.hvac_mode === "string" ? st.hvac_mode : typeof st.mode === "string" ? st.mode : null;
        if (temp && mode) return `${temp} · ${mode}`;
        if (temp) return temp;
    }
    if (kind === "garage_door") {
        if (typeof st.door_state === "string") return st.door_state;
        if (typeof st.state === "string") return st.state;
    }
    if (kind === "lock") {
        if (typeof st.locked === "boolean") return st.locked ? "Locked" : "Unlocked";
    }
    return resource.health === "healthy" ? "Online" : String(resource.health ?? "Ready");
}
