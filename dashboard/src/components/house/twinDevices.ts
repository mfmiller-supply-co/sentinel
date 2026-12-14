import { api, type Resource } from "../../api/client";
import { hasCap, resolveLightRgb } from "../LightControls";
import type { TwinCameraCalibrationPair, TwinCameraGroundCalibration } from "./twinCameraPresence";
import { buildingZUpToGltf } from "./twinTypes";

export const TWIN_DEVICE_PINS_PREF_KEY = "twin_device_pins";
export const TWIN_HOUSE_ASSET_LINKS_PREF_KEY = "twin_house_asset_links";
export const TWIN_SEASONAL_TAGS_PREF_KEY = "twin_seasonal_tags";
export const TWIN_HIDDEN_ASSETS_PREF_KEY = "twin_hidden_assets";

export type TwinSeason = "spring" | "summer" | "autumn" | "winter";
export type TwinSeasonMode = "auto" | TwinSeason;

export const TWIN_SEASONS: ReadonlyArray<{ id: TwinSeason; label: string; shortLabel: string }> = [
    { id: "spring", label: "Spring", shortLabel: "Spring" },
    { id: "summer", label: "Summer", shortLabel: "Summer" },
    { id: "autumn", label: "Autumn", shortLabel: "Autumn" },
    { id: "winter", label: "Winter", shortLabel: "Winter" },
];

/** Resolves the Northern Hemisphere botanical season for a given date (Dec–Mar 19 = winter, etc.) */
export function getActiveSeasonForDate(now: Date = new Date()): TwinSeason {
    const m = now.getMonth() + 1;
    const d = now.getDate();
    const md = m * 100 + d;
    if (md >= 320 && md <= 620) return "spring";
    if (md >= 621 && md <= 921) return "summer";
    if (md >= 922 && md <= 1130) return "autumn";
    return "winter";
}

/** Returns a representative local date inside a previewed season so seasonal decor rules match */
export function representativeDateForSeason(season: TwinSeason, year = new Date().getFullYear()): Date {
    switch (season) {
        case "spring":
            return new Date(year, 4, 15, 12, 0, 0);
        case "summer":
            return new Date(year, 6, 15, 12, 0, 0);
        case "autumn":
            return new Date(year, 9, 20, 12, 0, 0);
        case "winter":
            return new Date(year, 11, 15, 12, 0, 0);
    }
}

export async function loadTwinHiddenAssetIds(): Promise<string[]> {
    try {
        const res = await api.getPreference(TWIN_HIDDEN_ASSETS_PREF_KEY);
        const val = (res as { value?: unknown })?.value;
        if (Array.isArray(val)) {
            return val.filter((x): x is string => typeof x === "string" && x.length > 0);
        }
        if (val && typeof val === "object" && Array.isArray((val as { ids?: unknown }).ids)) {
            return (val as { ids: unknown[] }).ids.filter(
                (x): x is string => typeof x === "string" && x.length > 0,
            );
        }
    } catch {
        // ignore missing preference
    }
    return [];
}

export async function saveTwinHiddenAssetIds(ids: ReadonlyArray<string>): Promise<void> {
    await api.putPreference(TWIN_HIDDEN_ASSETS_PREF_KEY, { ids: Array.from(new Set(ids)) });
}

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
    /** Optional 4-point visual landmark ground calibration (no AprilTags) for exact 3D presence */
    groundCalibration?: TwinCameraGroundCalibration;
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
    const name = resource.name.toLowerCase();
    if (
        hasCap(resource, "network_gateway") ||
        role === "gateway" ||
        role === "router" ||
        Array.isArray(st.networks) ||
        typeof st.wan_ip === "string" ||
        typeof st.wan_status === "string"
    ) {
        return "gateway";
    }
    if (
        role === "switch" ||
        st.ports_total !== undefined ||
        st.poe_budget_watts !== undefined ||
        hasCap(resource, "energy_monitoring")
    ) {
        return "switch";
    }
    if (
        st.mount_style === "wall" ||
        role === "wall_ap" ||
        name.includes("wall ap") ||
        name.includes("in-wall")
    ) {
        return "wall_ap";
    }
    if (
        role === "ap" ||
        st.channel_6g !== undefined ||
        st.channel_5g !== undefined ||
        st.tx_power_dbm !== undefined ||
        st.rssi_avg_dbm !== undefined
    ) {
        return "ap";
    }
    return "ap";
}

export function isWifiApResource(resource: Resource): boolean {
    const netRole = classifyNetworkRole(resource);
    if (netRole === "ap" || netRole === "wall_ap") return true;
    const text = `${resource.name} ${resource.model ?? ""}`.toLowerCase();
    return text.includes("access point") || text.includes("wall ap") || text.includes("wi-fi ap");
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

export interface SmartLightLiveVisual {
    isOn: boolean;
    brightnessPct: number;
    colorHex: string;
    colorTempK: number | null;
}

export function extractSmartLightState(resource: Resource, allResources?: Resource[]): SmartLightLiveVisual {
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

    let colorHex: string;
    if (typeof st.hex === "string" && /^#[0-9a-fA-F]{6}$/.test(st.hex)) {
        colorHex = st.hex;
    } else if (
        Array.isArray(st.xy) &&
        st.xy.length >= 2 &&
        typeof st.xy[0] === "number" &&
        typeof st.xy[1] === "number" &&
        colorMode !== "ct"
    ) {
        const fakeRes = {
            ...resource,
            state: { ...st, xy: { x: st.xy[0], y: st.xy[1] } },
        };
        const [r, g, b] = resolveLightRgb(fakeRes, allResources);
        colorHex = rgbToHex(r, g, b);
    } else if (colorMode === "ct" && colorTempK !== null) {
        colorHex = kelvinToHex(colorTempK);
    } else {
        // Reuse Sentinel's exact LightControls color resolver (handles CIE xy, hs/xy,
        // RGB/HS, Kelvin ct, and light_group member lights identically to LightsPage)
        const [r, g, b] = resolveLightRgb(resource, allResources);
        colorHex = rgbToHex(r, g, b);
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
    if (kind === "doorbell" || hasCap(resource, "multi_lens")) {
        return { hfovDeg: 138, vfovDeg: 95, pitchDeg: -10, rangeM: 8 };
    }
    if (kind === "floodlight") {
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

function parseGroundCalibration(raw: unknown): TwinCameraGroundCalibration | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.pairs) || !Array.isArray(obj.homography) || obj.homography.length !== 9) {
        return undefined;
    }
    const homography = obj.homography.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
    if (homography.length !== 9) return undefined;
    const pairs: TwinCameraCalibrationPair[] = [];
    for (const p of obj.pairs) {
        if (!p || typeof p !== "object") continue;
        const po = p as Record<string, unknown>;
        const uv = po.imageUv;
        const w = po.worldZUp;
        if (
            Array.isArray(uv) &&
            uv.length >= 2 &&
            typeof uv[0] === "number" &&
            typeof uv[1] === "number" &&
            Array.isArray(w) &&
            w.length >= 3 &&
            typeof w[0] === "number" &&
            typeof w[1] === "number" &&
            typeof w[2] === "number"
        ) {
            pairs.push({ imageUv: [uv[0], uv[1]], worldZUp: [w[0], w[1], w[2]] });
        }
    }
    if (pairs.length < 4) return undefined;
    return { pairs, homography };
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
            groundCalibration: parseGroundCalibration(r.groundCalibration),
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
