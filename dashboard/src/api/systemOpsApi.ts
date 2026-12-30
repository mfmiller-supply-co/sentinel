import { apiFetch } from "./http";

export interface NutUpsTarget {
    label: string;
    host: string;
    port: number;
    ups_name: string;
}

export interface HomelabPulseConfig {
    uptime_kuma_base_url: string | null;
    uptime_kuma_slug: string | null;
    proxmox_url: string | null;
    proxmox_label: string | null;
    nut_targets: NutUpsTarget[];
}

export interface UptimeKumaProbeView {
    id: number;
    name: string;
    group: string | null;
    status: "up" | "down" | "pending" | "unknown";
    ping_ms: number | null;
    uptime_24h_pct: number | null;
    last_checked_at: string | null;
    message: string | null;
}

export interface UptimeKumaPulseView {
    configured: boolean;
    reachable: boolean;
    title: string | null;
    up_count: number;
    down_count: number;
    probes: UptimeKumaProbeView[];
    error: string | null;
}

export interface NutUpsReadingView {
    label: string;
    target: string;
    reachable: boolean;
    status: string | null;
    on_battery: boolean;
    battery_charge_pct: number | null;
    battery_runtime_secs: number | null;
    load_pct: number | null;
    input_voltage: number | null;
    model: string | null;
    error: string | null;
}

export interface ProxmoxPulseView {
    configured: boolean;
    label: string;
    reachable: boolean;
    latency_ms: number | null;
    error: string | null;
}

export interface PoeSwitchPortView {
    switch_resource_id: string;
    switch_name: string;
    switch_mac: string;
    port_idx: number;
    port_name: string;
    up: boolean;
    poe_power_w: number | null;
    poe_mode: string;
    last_connection_mac: string | null;
}

export interface HomelabPulseResponse {
    checked_at: string;
    config: HomelabPulseConfig;
    uptime_kuma: UptimeKumaPulseView;
    ups_units: NutUpsReadingView[];
    proxmox: ProxmoxPulseView;
    poe_ports: PoeSwitchPortView[];
}

export interface PowerCyclePoeRequest {
    switch_resource_id?: string;
    switch_name?: string;
    port_idx: number;
}

export interface PowerCyclePoeResponse {
    ok: boolean;
    switch_resource_id: string;
    switch_name: string;
    port_idx: number;
    message: string;
}

export interface BackupRestoreDrillReport {
    verified_at: string;
    ok: boolean;
    integrity: string;
    snapshot_bytes: number;
    resources_count: number;
    integrations_count: number;
    automations_count: number;
    duration_ms: number;
}

export interface LocalWeatherStationRecord {
    station_id: string;
    name: string;
    location?: string | null;
    last_seen_at: string;
    temperature_f?: number | null;
    humidity_pct?: number | null;
    pressure_hpa?: number | null;
    wind_mph?: number | null;
    wind_gust_mph?: number | null;
    wind_dir_deg?: number | null;
    rain_in_hr?: number | null;
    lux?: number | null;
    uv_index?: number | null;
    poe_watts?: number | null;
    battery_pct?: number | null;
    rssi_dbm?: number | null;
    firmware?: string | null;
}

export interface BriefingSchedulePref {
    enabled?: boolean;
    morning_enabled?: boolean;
    morning_hhmm?: string;
    evening_enabled?: boolean;
    evening_hhmm?: string;
}

export const systemOpsApi = {
    getHomelabPulse: () => apiFetch<HomelabPulseResponse>("/api/v1/system/homelab-pulse"),

    saveHomelabPulseConfig: (config: HomelabPulseConfig) =>
        apiFetch<HomelabPulseConfig>("/api/v1/system/homelab-pulse/config", {
            method: "PUT",
            body: JSON.stringify(config),
        }),

    powerCyclePoePort: (req: PowerCyclePoeRequest) =>
        apiFetch<PowerCyclePoeResponse>("/api/v1/system/poe/power-cycle", {
            method: "POST",
            body: JSON.stringify(req),
        }),

    runBackupRestoreDrill: () =>
        apiFetch<BackupRestoreDrillReport>("/api/v1/system/backup/verify", {
            method: "POST",
        }),

    listLocalWeatherStations: () =>
        apiFetch<LocalWeatherStationRecord[]>("/api/v1/telemetry/weather-station"),

    getBriefingSchedule: async (): Promise<BriefingSchedulePref> => {
        try {
            const res = await apiFetch<{ value: BriefingSchedulePref | null }>(
                "/api/v1/preferences/briefing.schedule_v1",
            );
            return res.value ?? {};
        } catch {
            return {};
        }
    },

    saveBriefingSchedule: (value: BriefingSchedulePref) =>
        apiFetch<{ key: string; value: BriefingSchedulePref }>("/api/v1/preferences/briefing.schedule_v1", {
            method: "PUT",
            body: JSON.stringify({ value }),
        }),
};
