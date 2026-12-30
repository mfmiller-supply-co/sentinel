import { apiFetch } from "./http";

export type UptimeMonitorKind = "icmp" | "tcp" | "http" | "https" | "push";

export interface UptimeTickView {
    status: "up" | "down" | "degraded" | string;
    latency_ms: number | null;
    status_code?: number | null;
    tls_days_remaining?: number | null;
    message?: string | null;
    checked_at: string;
}

export interface UptimeMonitorView {
    id: string;
    slug: string;
    name: string;
    group_name: string;
    kind: UptimeMonitorKind | string;
    target: string;
    sni_host: string | null;
    interval_secs: number;
    retries: number;
    timeout_ms: number;
    ignore_tls: boolean;
    check_tls_expiry_days: number | null;
    has_push_token: boolean;
    heartbeat_ttl_secs: number | null;
    enabled: boolean;
    sort_order: number;
    status: string;
    latency_ms: number | null;
    status_code: number | null;
    tls_days_remaining: number | null;
    message: string | null;
    last_checked_at: string | null;
    uptime_24h_pct: number | null;
    uptime_7d_pct: number | null;
    uptime_30d_pct: number | null;
    ticks: UptimeTickView[];
}

export interface UptimeGroupSummary {
    group_name: string;
    up: number;
    degraded: number;
    down: number;
    total: number;
    monitors: UptimeMonitorView[];
}

export interface UptimeSummaryResponse {
    overall_status: string;
    up: number;
    degraded: number;
    down: number;
    paused: number;
    total: number;
    last_checked_at: string | null;
    groups: UptimeGroupSummary[];
}

export interface PublicStatusItem {
    slug: string;
    name: string;
    kind: string;
    status: string;
    latency_ms: number | null;
    tls_days_remaining: number | null;
    uptime_24h_pct: number | null;
    uptime_30d_pct: number | null;
    last_checked_at: string | null;
    ticks: Array<{
        status: string;
        latency_ms: number | null;
        checked_at: string;
    }>;
}

export interface PublicStatusGroup {
    group_name: string;
    up: number;
    degraded: number;
    down: number;
    total: number;
    monitors: PublicStatusItem[];
}

export interface PublicStatusResponse {
    overall_status: string;
    up: number;
    degraded: number;
    down: number;
    total: number;
    last_checked_at: string | null;
    groups: PublicStatusGroup[];
}

export interface CreateUptimeMonitorRequest {
    name: string;
    slug?: string;
    group_name: string;
    kind: UptimeMonitorKind;
    target: string;
    sni_host?: string | null;
    interval_secs?: number;
    retries?: number;
    timeout_ms?: number;
    ignore_tls?: boolean;
    check_tls_expiry_days?: number | null;
    heartbeat_ttl_secs?: number | null;
    enabled?: boolean;
    sort_order?: number;
}

export interface UpdateUptimeMonitorRequest {
    name?: string;
    group_name?: string;
    kind?: UptimeMonitorKind;
    target?: string;
    sni_host?: string | null;
    interval_secs?: number;
    retries?: number;
    timeout_ms?: number;
    ignore_tls?: boolean;
    check_tls_expiry_days?: number | null;
    heartbeat_ttl_secs?: number | null;
    enabled?: boolean;
    sort_order?: number;
}

export interface CreateUptimeMonitorResponse {
    monitor: UptimeMonitorView;
    push_token: string | null;
}

export interface RotatePushTokenResponse {
    monitor_id: string;
    slug: string;
    push_token: string;
}

export interface UptimeAlertsConfig {
    webhook_url: string | null;
    notify_down: boolean;
    notify_recovered: boolean;
    notify_cert_expiring: boolean;
}

export const uptimeApi = {
    getSummary: () => apiFetch<UptimeSummaryResponse>("/api/v1/uptime/summary"),

    getPublicStatus: async (): Promise<{ status: number; data: PublicStatusResponse | null }> => {
        const resp = await fetch("/api/v1/uptime/public-status", {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
        });
        if (!resp.ok) {
            return { status: resp.status, data: null };
        }
        const data = (await resp.json()) as PublicStatusResponse;
        return { status: resp.status, data };
    },

    createMonitor: (req: CreateUptimeMonitorRequest) =>
        apiFetch<CreateUptimeMonitorResponse>("/api/v1/uptime/monitors", {
            method: "POST",
            body: JSON.stringify(req),
        }),

    updateMonitor: (id: string, req: UpdateUptimeMonitorRequest) =>
        apiFetch<UptimeMonitorView>(`/api/v1/uptime/monitors/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify(req),
        }),

    deleteMonitor: (id: string) =>
        apiFetch<void>(`/api/v1/uptime/monitors/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),

    testMonitor: (id: string) =>
        apiFetch<UptimeMonitorView>(`/api/v1/uptime/monitors/${encodeURIComponent(id)}/test`, {
            method: "POST",
        }),

    rotatePushToken: (id: string) =>
        apiFetch<RotatePushTokenResponse>(
            `/api/v1/uptime/monitors/${encodeURIComponent(id)}/rotate-push-token`,
            { method: "POST" },
        ),

    getAlerts: () => apiFetch<UptimeAlertsConfig>("/api/v1/uptime/alerts"),

    saveAlerts: (cfg: UptimeAlertsConfig) =>
        apiFetch<UptimeAlertsConfig>("/api/v1/uptime/alerts", {
            method: "PUT",
            body: JSON.stringify(cfg),
        }),
};
