import { apiFetch } from "./http";

export type TelemetryRange = "1h" | "6h" | "24h" | "7d";

export interface GrafanaDashboardLinks {
    hosts: string;
    unifi_aps: string;
    unifi_clients: string;
    unifi_switch: string;
    unifi_gateway: string;
    ups: string;
}

export interface TelemetryObsConfig {
    prometheus_url: string | null;
    grafana_url: string | null;
    hosts_job?: string | null;
    grafana_dashboards: GrafanaDashboardLinks;
}

export interface TimeSeriesSample {
    ts: number;
    value: number;
}

export interface HostTelemetrySummary {
    host: string;
    role: string | null;
    instance: string;
    kernel: string | null;
    cpu_pct: number | null;
    mem_used_bytes: number | null;
    mem_total_bytes: number | null;
    mem_pct: number | null;
    disk_root_pct: number | null;
    load_1m: number | null;
    load_5m: number | null;
    load_15m: number | null;
    uptime_secs: number | null;
    net_rx_bps: number | null;
    net_tx_bps: number | null;
    cpu_series: TimeSeriesSample[];
    net_rx_series: TimeSeriesSample[];
    net_tx_series: TimeSeriesSample[];
}

export interface WifiBandTelemetry {
    band: string;
    clients: number;
    channel_util_pct: number | null;
    tx_retries: number | null;
}

export interface AccessPointTelemetry {
    name: string;
    cpu_pct: number | null;
    mem_pct: number | null;
    total_clients: number;
    bands: WifiBandTelemetry[];
}

export interface PoePortTelemetry {
    switch_name: string;
    port_num: number;
    port_name: string;
    watts: number;
}

export interface NetworkTelemetrySummary {
    gateway_name: string | null;
    gateway_cpu_pct: number | null;
    gateway_mem_pct: number | null;
    wan_rx_mbps: number | null;
    wan_tx_mbps: number | null;
    wan_latency_ms: number | null;
    total_poe_watts: number;
    active_poe_ports: PoePortTelemetry[];
    access_points: AccessPointTelemetry[];
    total_wifi_clients: number;
    wan_rx_series: TimeSeriesSample[];
    wan_tx_series: TimeSeriesSample[];
}

export interface UpsTelemetrySummary {
    id: string;
    label: string;
    location: string | null;
    model: string | null;
    instance: string;
    status_flags: string[];
    status_label: string;
    on_battery: boolean;
    battery_charge_pct: number | null;
    battery_runtime_secs: number | null;
    input_voltage: number | null;
    ups_load_pct: number | null;
    nominal_realpower_w: number | null;
    voltage_series: TimeSeriesSample[];
    load_series: TimeSeriesSample[];
}

export interface PrometheusTargetView {
    job: string;
    instance: string;
    label: string;
    health: string;
    last_error: string | null;
}

export interface ScraperHealthSummary {
    up: number;
    total: number;
    targets: PrometheusTargetView[];
}

export interface TelemetryOverviewResponse {
    available: boolean;
    configured: boolean;
    range: TelemetryRange;
    fetched_at: string;
    cached: boolean;
    prometheus_url: string | null;
    grafana_url: string | null;
    hosts_job?: string | null;
    grafana_dashboards: GrafanaDashboardLinks;
    error: string | null;
    scraper_health: ScraperHealthSummary;
    hosts: HostTelemetrySummary[];
    network: NetworkTelemetrySummary;
    ups_units: UpsTelemetrySummary[];
}

export const telemetryObsApi = {
    getOverview: (range: TelemetryRange = "6h") =>
        apiFetch<TelemetryOverviewResponse>(`/api/telemetry/overview?range=${encodeURIComponent(range)}`),

    getConfig: () => apiFetch<TelemetryObsConfig>("/api/telemetry/config"),

    saveConfig: (config: TelemetryObsConfig) =>
        apiFetch<TelemetryObsConfig>("/api/telemetry/config", {
            method: "PUT",
            body: JSON.stringify(config),
        }),
};
