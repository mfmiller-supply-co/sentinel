import { api, type Resource } from "../../api/client";
import { buildingZUpToGltf } from "./twinTypes";

export const TWIN_DEVICE_PINS_PREF_KEY = "twin_device_pins";

export interface TwinDevicePin {
    resourceId: string;
    /** World position in Building Z-up meters [x=East, y=North, z=Up] */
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
    /** Visual coverage cone reach in meters */
    rangeM: number;
    /** Whether this camera's FOV cone renders when global FOV is enabled */
    showFov: boolean;
}

export interface TwinDevicePinsPayload {
    schema_version: 1;
    pins: TwinDevicePin[];
}

export function isCameraLikeResource(resource: Resource): boolean {
    const kind = String(resource.kind);
    return kind === "camera" || kind === "doorbell" || kind === "floodlight";
}

export function defaultFovForResource(resource: Resource): {
    hfovDeg: number;
    vfovDeg: number;
    pitchDeg: number;
    rangeM: number;
} {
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
    if (kind === "floodlight" || kind === "light" || kind === "light_group") return "#f59e0b";
    if (kind === "thermostat" || kind === "climate") return "#38bdf8";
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
            positionZUp: [pos[0], pos[1], pos[2]],
            floorId: typeof r.floorId === "string" && r.floorId ? r.floorId : "fl_exterior",
            yawDeg: typeof r.yawDeg === "number" ? r.yawDeg : 180,
            pitchDeg: typeof r.pitchDeg === "number" ? r.pitchDeg : -18,
            hfovDeg: typeof r.hfovDeg === "number" ? r.hfovDeg : 105,
            vfovDeg: typeof r.vfovDeg === "number" ? r.vfovDeg : 58,
            rangeM: typeof r.rangeM === "number" ? r.rangeM : 11,
            showFov: typeof r.showFov === "boolean" ? r.showFov : true,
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
