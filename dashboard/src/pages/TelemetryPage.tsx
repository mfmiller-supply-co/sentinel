import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    AlertTriangle,
    ArrowDown,
    ArrowUp,
    BatteryCharging,
    ChevronDown,
    Cpu,
    ExternalLink,
    Gauge,
    HardDrive,
    Network,
    RefreshCw,
    Server,
    Settings2,
    Wifi,
    Zap,
} from "lucide-react";
import {
    Area,
    AreaChart,
    CartesianGrid,
    Line,
    LineChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import {
    telemetryObsApi,
    type GrafanaDashboardLinks,
    type HostTelemetrySummary,
    type TelemetryObsConfig,
    type TelemetryRange,
    type TimeSeriesSample,
} from "../api/telemetryObsApi";
import { Badge, Button, PageHeader, Section, SegmentedControl, formatBytes } from "../components/ui";
import { UptimeBoardPanel } from "../components/UptimeBoardPanel";
import { isAssistantOrApiRoute, useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";

type SectionTab = "all" | "uptime" | "compute" | "network" | "power" | "targets";

const TELEMETRY_SECTION_LABELS: Record<SectionTab, string> = {
    all: "All Telemetry",
    uptime: "Uptime Monitors",
    compute: "Compute Hosts",
    network: "Network & Wi-Fi",
    power: "Power & UPS",
    targets: "Scrape Targets",
};

const HOST_CHART_COLORS = [
    "var(--chart-1)",
    "var(--chart-3)",
    "var(--chart-2)",
    "var(--chart-4)",
    "var(--chart-5)",
];

function formatUptimeShort(secs: number | null): string {
    if (secs === null || !Number.isFinite(secs) || secs < 0) return "—";
    const days = Math.floor(secs / 86_400);
    const hours = Math.floor((secs % 86_400) / 3_600);
    const mins = Math.floor((secs % 3_600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
}

function formatRuntimeShort(secs: number | null): string {
    if (secs === null || !Number.isFinite(secs) || secs < 0) return "—";
    const totalMins = Math.round(secs / 60);
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
}

function formatRateMbps(bps: number | null): string {
    if (bps === null || !Number.isFinite(bps)) return "—";
    const mbps = bps / 1_000_000;
    if (mbps >= 100) return `${mbps.toFixed(0)} Mbps`;
    if (mbps >= 10) return `${mbps.toFixed(1)} Mbps`;
    if (mbps >= 0.1) return `${mbps.toFixed(2)} Mbps`;
    return `${(bps / 1_000).toFixed(0)} Kbps`;
}

function formatTickTime(ts: number, range: TelemetryRange): string {
    const d = new Date(ts * 1000);
    if (range === "7d") {
        return d.toLocaleDateString([], { month: "short", day: "numeric" });
    }
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function joinGrafanaUrl(base: string | null, path: string): string | null {
    if (!base) return null;
    const cleanBase = base.trim().replace(/\/+$/, "");
    if (!cleanBase) return null;
    if (/^https?:\/\//i.test(path)) return path;
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    return `${cleanBase}${cleanPath}`;
}

function gaugeBarTone(pct: number | null): string {
    if (pct === null) return "bg-[var(--border-strong)]";
    if (pct >= 85) return "bg-[var(--status-err)]";
    if (pct >= 70) return "bg-[var(--status-warn)]";
    return "bg-[var(--accent)]";
}

function mergeMultiHostSeries(
    hosts: HostTelemetrySummary[],
    pick: (h: HostTelemetrySummary) => TimeSeriesSample[],
    scale = 1,
): Array<Record<string, number>> {
    const byTs = new Map<number, Record<string, number>>();
    for (const h of hosts) {
        for (const pt of pick(h)) {
            const row = byTs.get(pt.ts) ?? { ts: pt.ts };
            row[h.host] = Math.round(pt.value * scale * 100) / 100;
            byTs.set(pt.ts, row);
        }
    }
    return Array.from(byTs.values()).sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
}

function mergeDualSeries(
    a: TimeSeriesSample[],
    b: TimeSeriesSample[],
    keyA: string,
    keyB: string,
): Array<Record<string, number>> {
    const byTs = new Map<number, Record<string, number>>();
    for (const pt of a) {
        const row = byTs.get(pt.ts) ?? { ts: pt.ts };
        row[keyA] = pt.value;
        byTs.set(pt.ts, row);
    }
    for (const pt of b) {
        const row = byTs.get(pt.ts) ?? { ts: pt.ts };
        row[keyB] = pt.value;
        byTs.set(pt.ts, row);
    }
    return Array.from(byTs.values()).sort((x, y) => (x.ts ?? 0) - (y.ts ?? 0));
}

function GaugeRow({ label, pct, detail }: { label: string; pct: number | null; detail?: string }) {
    const clamped = pct === null ? 0 : Math.max(0, Math.min(100, pct));
    return (
        <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="text-[var(--text-muted)]">{label}</span>
                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                    {pct !== null ? `${pct.toFixed(1)}%` : "—"}
                    {detail && <span className="ml-1.5 font-normal text-[var(--text-muted)]">{detail}</span>}
                </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                    className={`h-full rounded-full transition-all ${gaugeBarTone(pct)}`}
                    style={{ width: `${clamped}%` }}
                />
            </div>
        </div>
    );
}

function TelemetryConfigPanel({
    initial,
    saving,
    onSave,
    onClose,
}: {
    initial: TelemetryObsConfig;
    saving: boolean;
    onSave: (cfg: TelemetryObsConfig) => void;
    onClose: () => void;
}) {
    const [promUrl, setPromUrl] = useState(initial.prometheus_url ?? "");
    const [grafUrl, setGrafUrl] = useState(initial.grafana_url ?? "");
    const [hostsJob, setHostsJob] = useState(initial.hosts_job ?? "");
    const [dashboards, setDashboards] = useState<GrafanaDashboardLinks>(initial.grafana_dashboards);

    return (
        <div className="sentinel-surface-card space-y-3 rounded-2xl border border-[var(--border-subtle)] p-4">
            <div className="flex items-center justify-between gap-2">
                <div>
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        Observability Stack Connection
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                        Sentinel queries Prometheus server-side over LAN so live charts work both locally and
                        remotely.
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Prometheus Base URL
                    </span>
                    <input
                        type="url"
                        value={promUrl}
                        onChange={(e) => setPromUrl(e.target.value)}
                        placeholder="http://10.0.0.31:9090"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
                <label className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Grafana Base URL (Drill-Down Links)
                    </span>
                    <input
                        type="url"
                        value={grafUrl}
                        onChange={(e) => setGrafUrl(e.target.value)}
                        placeholder="https://metrics.example.local"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
                <label className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Hosts Scrape Job (Optional)
                    </span>
                    <input
                        type="text"
                        value={hostsJob}
                        onChange={(e) => setHostsJob(e.target.value)}
                        placeholder="node_hosts"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {(
                    [
                        ["hosts", "Hosts Dashboard"],
                        ["unifi_aps", "UniFi APs"],
                        ["unifi_clients", "UniFi Clients"],
                        ["unifi_switch", "Switch / PoE"],
                        ["unifi_gateway", "Gateway / WAN"],
                        ["ups", "UPS Power"],
                    ] as const
                ).map(([key, label]) => (
                    <label key={key} className="space-y-1">
                        <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            {label}
                        </span>
                        <input
                            type="text"
                            value={dashboards[key]}
                            onChange={(e) => setDashboards((prev) => ({ ...prev, [key]: e.target.value }))}
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </label>
                ))}
            </div>

            <div className="flex justify-end gap-2 pt-1">
                <Button size="sm" variant="ghost" onClick={onClose}>
                    Cancel
                </Button>
                <Button
                    size="sm"
                    variant="primary"
                    disabled={saving}
                    onClick={() =>
                        onSave({
                            prometheus_url: promUrl.trim() || null,
                            grafana_url: grafUrl.trim() || null,
                            hosts_job: hostsJob.trim() || null,
                            grafana_dashboards: dashboards,
                        })
                    }
                >
                    {saving ? "Saving…" : "Save Connection"}
                </Button>
            </div>
        </div>
    );
}

export function TelemetryPage() {
    const qc = useQueryClient();
    const [range, setRange] = useState<TelemetryRange>("6h");
    const [refreshMs, setRefreshMs] = useState<number>(30_000);
    const [sectionTab, setSectionTab] = useState<SectionTab>("all");
    const [selectedHost, setSelectedHost] = useState<string>("all");
    const [grafanaMenuOpen, setGrafanaMenuOpen] = useState(false);
    const [configOpen, setConfigOpen] = useState(false);

    useEffect(() => {
        useAppContextStore.getState().setEntity({
            kind: "telemetry_section",
            id: sectionTab,
            label: TELEMETRY_SECTION_LABELS[sectionTab],
        });
    }, [sectionTab]);

    useEffect(() => {
        return () => {
            if (typeof window !== "undefined" && isAssistantOrApiRoute(window.location.pathname)) return;
            useAppContextStore.getState().setEntity(null);
        };
    }, []);

    const overviewQuery = useQuery({
        queryKey: ["telemetry-overview", range],
        queryFn: () => telemetryObsApi.getOverview(range),
        refetchInterval: refreshMs > 0 ? refreshMs : false,
        staleTime: 10_000,
    });

    const saveConfigMut = useMutation({
        mutationFn: telemetryObsApi.saveConfig,
        onSuccess: () => {
            setConfigOpen(false);
            toast.ok("Telemetry observability settings saved");
            void qc.invalidateQueries({ queryKey: ["telemetry-overview"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save settings"),
    });

    const data = overviewQuery.data;
    const hosts = useMemo(() => data?.hosts ?? [], [data?.hosts]);
    const filteredHosts = useMemo(
        () => (selectedHost === "all" ? hosts : hosts.filter((h) => h.host === selectedHost)),
        [hosts, selectedHost],
    );

    const hostCpuChartData = useMemo(
        () => mergeMultiHostSeries(filteredHosts, (h) => h.cpu_series),
        [filteredHosts],
    );

    const hostNetChartData = useMemo(
        () =>
            mergeMultiHostSeries(
                filteredHosts,
                (h) => {
                    // Combine RX + TX per host into total Mbps
                    const map = new Map<number, number>();
                    for (const pt of h.net_rx_series) map.set(pt.ts, (map.get(pt.ts) ?? 0) + pt.value);
                    for (const pt of h.net_tx_series) map.set(pt.ts, (map.get(pt.ts) ?? 0) + pt.value);
                    return Array.from(map.entries())
                        .sort((a, b) => a[0] - b[0])
                        .map(([ts, value]) => ({ ts, value }));
                },
                1 / 1_000_000,
            ),
        [filteredHosts],
    );

    const wanChartData = useMemo(
        () =>
            mergeDualSeries(
                data?.network.wan_rx_series ?? [],
                data?.network.wan_tx_series ?? [],
                "down",
                "up",
            ),
        [data?.network.wan_rx_series, data?.network.wan_tx_series],
    );

    const grafanaUrl = data?.grafana_url ?? null;
    const grafanaDashboards = data?.grafana_dashboards ?? null;
    const grafanaLinks = useMemo(() => {
        if (!grafanaUrl || !grafanaDashboards) return [];
        return [
            { label: "Compute Hosts", url: joinGrafanaUrl(grafanaUrl, grafanaDashboards.hosts) },
            {
                label: "UniFi Gateway & WAN",
                url: joinGrafanaUrl(grafanaUrl, grafanaDashboards.unifi_gateway),
            },
            { label: "UniFi Wi-Fi APs", url: joinGrafanaUrl(grafanaUrl, grafanaDashboards.unifi_aps) },
            { label: "UniFi Clients", url: joinGrafanaUrl(grafanaUrl, grafanaDashboards.unifi_clients) },
            { label: "Switch & PoE", url: joinGrafanaUrl(grafanaUrl, grafanaDashboards.unifi_switch) },
            { label: "UPS Power", url: joinGrafanaUrl(grafanaUrl, grafanaDashboards.ups) },
        ].filter((item): item is { label: string; url: string } => Boolean(item.url));
    }, [grafanaUrl, grafanaDashboards]);

    const scraper = data?.scraper_health;
    const allTargetsUp = Boolean(scraper && scraper.total > 0 && scraper.up === scraper.total);
    const showUptime = sectionTab === "all" || sectionTab === "uptime";
    const showCompute = sectionTab === "all" || sectionTab === "compute";
    const showNetwork = sectionTab === "all" || sectionTab === "network";
    const showPower = sectionTab === "all" || sectionTab === "power";
    const showTargets = sectionTab === "all" || sectionTab === "targets";

    return (
        <div className="mx-auto w-full max-w-[1480px] min-w-0 space-y-5">
            <PageHeader
                title="Telemetry & Observability"
                description="Live Prometheus compute, UniFi Wi-Fi 7 & PoE, and NUT UPS metrics rendered natively inside Sentinel"
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        {/* Live Prometheus Scraper Pill */}
                        {data && (
                            <button
                                type="button"
                                onClick={() => setSectionTab("targets")}
                                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 font-mono text-[11.5px] font-semibold tabular-nums transition ${
                                    !data.available
                                        ? "border-[var(--status-err)]/40 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                        : allTargetsUp
                                          ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                          : "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                }`}
                            >
                                <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                        !data.available
                                            ? "bg-[var(--status-err)]"
                                            : allTargetsUp
                                              ? "bg-[var(--status-ok)]"
                                              : "bg-[var(--status-warn)]"
                                    }`}
                                />
                                <span>
                                    {data.available && scraper
                                        ? `Prometheus ${scraper.up}/${scraper.total} UP`
                                        : data.configured
                                          ? "Prometheus Offline"
                                          : "Not Configured"}
                                </span>
                            </button>
                        )}

                        {/* Range Selector */}
                        <SegmentedControl
                            value={range}
                            onChange={(v) => setRange(v as TelemetryRange)}
                            options={[
                                { value: "1h", label: "1h" },
                                { value: "6h", label: "6h" },
                                { value: "24h", label: "24h" },
                                { value: "7d", label: "7d" },
                            ]}
                        />

                        {/* Auto-refresh Selector */}
                        <select
                            aria-label="Auto-refresh interval"
                            value={refreshMs}
                            onChange={(e) => setRefreshMs(Number(e.target.value))}
                            className="h-8 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11.5px] text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                            <option value={15_000}>15s</option>
                            <option value={30_000}>30s</option>
                            <option value={0}>Manual</option>
                        </select>

                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={overviewQuery.isFetching}
                            onClick={() => void overviewQuery.refetch()}
                            title="Refresh metrics now"
                        >
                            <RefreshCw
                                className={`h-3.5 w-3.5 ${overviewQuery.isFetching ? "animate-spin" : ""}`}
                            />
                        </Button>

                        {/* Open in Grafana Dropdown */}
                        {grafanaLinks.length > 0 && (
                            <div className="relative">
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => setGrafanaMenuOpen((v) => !v)}
                                >
                                    <span>Grafana</span>
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                                </Button>
                                {grafanaMenuOpen && (
                                    <div
                                        onMouseLeave={() => setGrafanaMenuOpen(false)}
                                        className="absolute right-0 z-30 mt-1.5 w-52 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] p-1 shadow-[var(--shadow-md)]"
                                    >
                                        {grafanaLinks.map((lnk) => (
                                            <a
                                                key={lnk.label}
                                                href={lnk.url}
                                                target="_blank"
                                                rel="noreferrer"
                                                onClick={() => setGrafanaMenuOpen(false)}
                                                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[12.5px] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                            >
                                                <span>{lnk.label}</span>
                                                <ExternalLink className="h-3 w-3 shrink-0 opacity-65" />
                                            </a>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <Button
                            size="sm"
                            variant="ghost"
                            title="Configure Prometheus & Grafana URLs"
                            onClick={() => setConfigOpen((v) => !v)}
                        >
                            <Settings2 className="h-3.5 w-3.5" />
                        </Button>
                    </div>
                }
            />

            {/* Config Panel */}
            {configOpen && (
                <TelemetryConfigPanel
                    key={`${data?.prometheus_url ?? ""}:${data?.grafana_url ?? ""}:${data?.hosts_job ?? ""}`}
                    initial={{
                        prometheus_url: data?.prometheus_url ?? null,
                        grafana_url: data?.grafana_url ?? null,
                        hosts_job: data?.hosts_job ?? null,
                        grafana_dashboards: data?.grafana_dashboards ?? {
                            hosts: "/d/rYdddlPWk",
                            unifi_aps: "/d/g5wFWqxZk",
                            unifi_clients: "/d/jMfvAjxWz",
                            unifi_switch: "/d/FsfxpWaZz",
                            unifi_gateway: "/d/4Yo8IZ-Wk",
                            ups: "/d/80-PUnWMk",
                        },
                    }}
                    saving={saveConfigMut.isPending}
                    onSave={(cfg) => saveConfigMut.mutate(cfg)}
                    onClose={() => setConfigOpen(false)}
                />
            )}

            {/* Graceful Degraded / Unconfigured Banner */}
            {data && !data.available && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-4 py-3.5 text-[13px]">
                    <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[var(--status-warn)]" />
                        <div>
                            <div className="font-semibold text-[var(--text-primary)]">
                                {data.configured
                                    ? "Prometheus metrics temporarily unreachable"
                                    : "Connect your Prometheus observability stack"}
                            </div>
                            <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                                {data.error ??
                                    "Metrics will recover automatically once the Prometheus container is back online."}
                            </div>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button size="sm" variant="secondary" onClick={() => setConfigOpen(true)}>
                            <Settings2 className="h-3.5 w-3.5" />
                            Configure
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void overviewQuery.refetch()}>
                            <RefreshCw className="h-3.5 w-3.5" />
                            Retry
                        </Button>
                    </div>
                </div>
            )}

            {/* Section Tabs */}
            <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
                {(
                    [
                        { id: "all", label: "Overview", Icon: Activity },
                        { id: "uptime", label: "Uptime & Heartbeats", Icon: Zap },
                        { id: "compute", label: `Compute (${hosts.length})`, Icon: Server },
                        {
                            id: "network",
                            label: `Wi-Fi 7 & Switch (${data?.network.access_points.length ?? 0} APs)`,
                            Icon: Wifi,
                        },
                        {
                            id: "power",
                            label: `Power & UPS (${data?.ups_units.length ?? 0})`,
                            Icon: BatteryCharging,
                        },
                        {
                            id: "targets",
                            label: `Scrapers (${scraper?.up ?? 0}/${scraper?.total ?? 0})`,
                            Icon: Gauge,
                        },
                    ] as const
                ).map(({ id, label, Icon }) => {
                    const active = sectionTab === id;
                    return (
                        <button
                            key={id}
                            type="button"
                            onClick={() => setSectionTab(id)}
                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-[12.5px] font-semibold transition ${
                                active
                                    ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Icon className="h-3.5 w-3.5" />
                            <span>{label}</span>
                        </button>
                    );
                })}
            </div>

            {/* Native Uptime Monitor & Heartbeat Board (works even if Prometheus is offline) */}
            {showUptime && (
                <Section
                    title="Uptime & Heartbeat Monitors"
                    subtitle="Native ICMP, TCP, HTTP/TLS expiry, and Push dead-man's-switch monitors with 60-tick sparklines"
                >
                    <UptimeBoardPanel editable />
                </Section>
            )}

            {overviewQuery.isLoading && !data ? (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-4">
                    {[0, 1, 2].map((i) => (
                        <div key={i} className="sentinel-surface-card space-y-3 rounded-2xl p-5">
                            <div className="sentinel-shimmer h-4 w-28 rounded" />
                            <div className="sentinel-shimmer h-7 w-40 rounded" />
                            <div className="sentinel-shimmer h-20 w-full rounded-xl" />
                        </div>
                    ))}
                </div>
            ) : data?.available ? (
                <div className="space-y-5">
                    {/* 1. COMPUTE HOSTS */}
                    {showCompute && (
                        <Section
                            title="Compute Hosts"
                            subtitle="Live node_exporter CPU, memory, root disk, load average, and LAN throughput"
                            actions={
                                hosts.length > 1 ? (
                                    <div className="flex flex-wrap items-center gap-1">
                                        <button
                                            type="button"
                                            onClick={() => setSelectedHost("all")}
                                            className={`h-7 cursor-pointer rounded-lg px-2.5 text-[11.5px] font-semibold transition ${
                                                selectedHost === "all"
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            All ({hosts.length})
                                        </button>
                                        {hosts.map((h) => (
                                            <button
                                                key={h.host}
                                                type="button"
                                                onClick={() => setSelectedHost(h.host)}
                                                className={`h-7 cursor-pointer rounded-lg px-2.5 font-mono text-[11.5px] font-semibold transition ${
                                                    selectedHost === h.host
                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                        : "border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {h.host}
                                            </button>
                                        ))}
                                    </div>
                                ) : undefined
                            }
                        >
                            <div className="space-y-4">
                                <div className="grid grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-3">
                                    {filteredHosts.map((h, idx) => {
                                        const memDetail =
                                            h.mem_used_bytes && h.mem_total_bytes
                                                ? `${formatBytes(h.mem_used_bytes)} / ${formatBytes(h.mem_total_bytes)}`
                                                : undefined;
                                        return (
                                            <div
                                                key={h.host}
                                                className="min-w-0 space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4"
                                            >
                                                <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1.5">
                                                    <div className="min-w-0 flex-1 basis-[150px]">
                                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                            <span
                                                                className="h-2 w-2 shrink-0 rounded-full"
                                                                style={{
                                                                    backgroundColor:
                                                                        HOST_CHART_COLORS[
                                                                            idx % HOST_CHART_COLORS.length
                                                                        ],
                                                                }}
                                                            />
                                                            <span className="break-words font-mono text-[14.5px] font-bold text-[var(--text-primary)]">
                                                                {h.host}
                                                            </span>
                                                            {h.role && <Badge tone="neutral">{h.role}</Badge>}
                                                        </div>
                                                        <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                            {h.kernel ? `Linux ${h.kernel}` : h.instance}
                                                        </div>
                                                    </div>
                                                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                                        Up {formatUptimeShort(h.uptime_secs)}
                                                    </span>
                                                </div>

                                                <div className="space-y-2.5">
                                                    <GaugeRow
                                                        label="CPU"
                                                        pct={h.cpu_pct}
                                                        detail={
                                                            h.load_1m !== null
                                                                ? `load ${h.load_1m.toFixed(2)}`
                                                                : undefined
                                                        }
                                                    />
                                                    <GaugeRow
                                                        label="Memory"
                                                        pct={h.mem_pct}
                                                        detail={memDetail}
                                                    />
                                                    <GaugeRow label="Root Disk" pct={h.disk_root_pct} />
                                                </div>

                                                <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                                    <span className="inline-flex items-center gap-1">
                                                        <ArrowDown className="h-3 w-3 text-[var(--status-info)]" />
                                                        {formatRateMbps(h.net_rx_bps)}
                                                    </span>
                                                    <span className="inline-flex items-center gap-1">
                                                        <ArrowUp className="h-3 w-3 text-[var(--accent)]" />
                                                        {formatRateMbps(h.net_tx_bps)}
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>

                                {/* Multi-Host CPU & Network Charts */}
                                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 p-3.5">
                                        <div className="mb-2.5 flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                                <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                CPU Utilization (%)
                                            </span>
                                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                {range}
                                            </span>
                                        </div>
                                        <div className="h-48 w-full min-w-0">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <LineChart data={hostCpuChartData}>
                                                    <CartesianGrid
                                                        stroke="var(--border-subtle)"
                                                        strokeDasharray="3 3"
                                                        strokeOpacity={0.45}
                                                    />
                                                    <XAxis
                                                        dataKey="ts"
                                                        tickFormatter={(v) =>
                                                            formatTickTime(Number(v), range)
                                                        }
                                                        tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                                                        minTickGap={32}
                                                    />
                                                    <YAxis
                                                        domain={[0, 100]}
                                                        tickFormatter={(v) => `${v}%`}
                                                        tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                                                        width={36}
                                                    />
                                                    <Tooltip
                                                        labelFormatter={(v) =>
                                                            new Date(Number(v) * 1000).toLocaleTimeString()
                                                        }
                                                        contentStyle={{
                                                            backgroundColor: "var(--bg-surface-solid)",
                                                            border: "1px solid var(--border-subtle)",
                                                            borderRadius: 10,
                                                            fontSize: 12,
                                                        }}
                                                    />
                                                    {filteredHosts.map((h, idx) => (
                                                        <Line
                                                            key={h.host}
                                                            type="monotone"
                                                            dataKey={h.host}
                                                            stroke={
                                                                HOST_CHART_COLORS[
                                                                    idx % HOST_CHART_COLORS.length
                                                                ]
                                                            }
                                                            strokeWidth={2}
                                                            dot={false}
                                                            isAnimationActive={false}
                                                        />
                                                    ))}
                                                </LineChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>

                                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 p-3.5">
                                        <div className="mb-2.5 flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                                <Network className="h-3.5 w-3.5 text-[var(--status-info)]" />
                                                Host Network Throughput (Mbps)
                                            </span>
                                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                RX + TX
                                            </span>
                                        </div>
                                        <div className="h-48 w-full min-w-0">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <LineChart data={hostNetChartData}>
                                                    <CartesianGrid
                                                        stroke="var(--border-subtle)"
                                                        strokeDasharray="3 3"
                                                        strokeOpacity={0.45}
                                                    />
                                                    <XAxis
                                                        dataKey="ts"
                                                        tickFormatter={(v) =>
                                                            formatTickTime(Number(v), range)
                                                        }
                                                        tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                                                        minTickGap={32}
                                                    />
                                                    <YAxis
                                                        tickFormatter={(v) => `${v}`}
                                                        tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                                                        width={36}
                                                    />
                                                    <Tooltip
                                                        labelFormatter={(v) =>
                                                            new Date(Number(v) * 1000).toLocaleTimeString()
                                                        }
                                                        contentStyle={{
                                                            backgroundColor: "var(--bg-surface-solid)",
                                                            border: "1px solid var(--border-subtle)",
                                                            borderRadius: 10,
                                                            fontSize: 12,
                                                        }}
                                                    />
                                                    {filteredHosts.map((h, idx) => (
                                                        <Line
                                                            key={h.host}
                                                            type="monotone"
                                                            dataKey={h.host}
                                                            stroke={
                                                                HOST_CHART_COLORS[
                                                                    idx % HOST_CHART_COLORS.length
                                                                ]
                                                            }
                                                            strokeWidth={2}
                                                            dot={false}
                                                            isAnimationActive={false}
                                                        />
                                                    ))}
                                                </LineChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </Section>
                    )}

                    {/* 2. WI-FI 7 & SWITCH (UNIFI) */}
                    {showNetwork && (
                        <Section
                            title="Wi-Fi 7, Gateway & PoE Switch"
                            subtitle={`${data.network.gateway_name ?? "UniFi Gateway"} · live WAN throughput, AP channel utilization, and per-port PoE draw`}
                        >
                            <div className="space-y-4">
                                {/* Top KPI Tiles */}
                                <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2.5">
                                    {[
                                        {
                                            label: "WAN Down",
                                            value:
                                                data.network.wan_rx_mbps !== null
                                                    ? `${data.network.wan_rx_mbps.toFixed(1)} Mbps`
                                                    : "—",
                                        },
                                        {
                                            label: "WAN Up",
                                            value:
                                                data.network.wan_tx_mbps !== null
                                                    ? `${data.network.wan_tx_mbps.toFixed(1)} Mbps`
                                                    : "—",
                                        },
                                        {
                                            label: "WAN Latency",
                                            value:
                                                data.network.wan_latency_ms !== null
                                                    ? `${data.network.wan_latency_ms.toFixed(1)} ms`
                                                    : "—",
                                        },
                                        {
                                            label: "Gateway CPU / RAM",
                                            value:
                                                data.network.gateway_cpu_pct !== null
                                                    ? `${data.network.gateway_cpu_pct.toFixed(0)}% / ${
                                                          data.network.gateway_mem_pct?.toFixed(0) ?? "—"
                                                      }%`
                                                    : "—",
                                        },
                                        {
                                            label: "Wi-Fi Clients",
                                            value: `${data.network.total_wifi_clients}`,
                                        },
                                        {
                                            label: "Switch PoE Draw",
                                            value: `${data.network.total_poe_watts.toFixed(1)} W`,
                                        },
                                    ].map((kpi) => (
                                        <div
                                            key={kpi.label}
                                            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3 py-2.5"
                                        >
                                            <div className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-muted)]">
                                                {kpi.label}
                                            </div>
                                            <div className="mt-1 font-mono text-[15px] font-bold tabular-nums text-[var(--text-primary)]">
                                                {kpi.value}
                                            </div>
                                        </div>
                                    ))}
                                </div>

                                {/* WAN Chart + Top PoE Ports */}
                                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 p-3.5 lg:col-span-8">
                                        <div className="mb-2.5 flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                                <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                WAN Throughput (Mbps)
                                            </span>
                                            <div className="flex items-center gap-3 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                <span className="inline-flex items-center gap-1">
                                                    <span className="h-2 w-2 rounded-full bg-[var(--chart-3)]" />
                                                    Down
                                                </span>
                                                <span className="inline-flex items-center gap-1">
                                                    <span className="h-2 w-2 rounded-full bg-[var(--chart-1)]" />
                                                    Up
                                                </span>
                                            </div>
                                        </div>
                                        <div className="h-52 w-full min-w-0">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <AreaChart data={wanChartData}>
                                                    <CartesianGrid
                                                        stroke="var(--border-subtle)"
                                                        strokeDasharray="3 3"
                                                        strokeOpacity={0.45}
                                                    />
                                                    <XAxis
                                                        dataKey="ts"
                                                        tickFormatter={(v) =>
                                                            formatTickTime(Number(v), range)
                                                        }
                                                        tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                                                        minTickGap={32}
                                                    />
                                                    <YAxis
                                                        tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                                                        width={40}
                                                    />
                                                    <Tooltip
                                                        labelFormatter={(v) =>
                                                            new Date(Number(v) * 1000).toLocaleTimeString()
                                                        }
                                                        contentStyle={{
                                                            backgroundColor: "var(--bg-surface-solid)",
                                                            border: "1px solid var(--border-subtle)",
                                                            borderRadius: 10,
                                                            fontSize: 12,
                                                        }}
                                                    />
                                                    <Area
                                                        type="monotone"
                                                        dataKey="down"
                                                        name="Download (Mbps)"
                                                        stroke="var(--chart-3)"
                                                        fill="var(--chart-3)"
                                                        fillOpacity={0.18}
                                                        strokeWidth={2}
                                                        isAnimationActive={false}
                                                    />
                                                    <Area
                                                        type="monotone"
                                                        dataKey="up"
                                                        name="Upload (Mbps)"
                                                        stroke="var(--chart-1)"
                                                        fill="var(--chart-1)"
                                                        fillOpacity={0.14}
                                                        strokeWidth={2}
                                                        isAnimationActive={false}
                                                    />
                                                </AreaChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>

                                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 p-3.5 lg:col-span-4">
                                        <div className="mb-2.5 flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                                <Zap className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                                Top Active PoE Ports
                                            </span>
                                            <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--accent)]">
                                                {data.network.total_poe_watts.toFixed(1)}W
                                            </span>
                                        </div>
                                        <div className="space-y-2">
                                            {data.network.active_poe_ports.slice(0, 8).map((p) => {
                                                const maxW = Math.max(
                                                    15,
                                                    data.network.active_poe_ports[0]?.watts ?? 15,
                                                );
                                                const widthPct = Math.min(100, (p.watts / maxW) * 100);
                                                return (
                                                    <div
                                                        key={`${p.switch_name}-${p.port_num}`}
                                                        className="space-y-1 text-[11.5px]"
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className="truncate text-[var(--text-secondary)]">
                                                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                                                    P{p.port_num}
                                                                </span>{" "}
                                                                {p.port_name !== `Port ${p.port_num}`
                                                                    ? p.port_name
                                                                    : p.switch_name}
                                                            </span>
                                                            <span className="shrink-0 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                                                {p.watts.toFixed(2)}W
                                                            </span>
                                                        </div>
                                                        <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                                            <div
                                                                className="h-full rounded-full bg-[var(--status-warn)]"
                                                                style={{ width: `${widthPct}%` }}
                                                            />
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                </div>

                                {/* Access Point Cards */}
                                {data.network.access_points.length > 0 && (
                                    <div className="grid grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-3">
                                        {data.network.access_points.map((ap) => (
                                            <div
                                                key={ap.name}
                                                className="min-w-0 space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5"
                                            >
                                                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                                                    <span className="inline-flex min-w-0 flex-1 basis-[140px] items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                                                        <Wifi className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                        <span className="break-words">{ap.name}</span>
                                                    </span>
                                                    <Badge tone="info">{ap.total_clients} clients</Badge>
                                                </div>

                                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                                    <span>
                                                        CPU{" "}
                                                        {ap.cpu_pct !== null
                                                            ? `${ap.cpu_pct.toFixed(1)}%`
                                                            : "—"}
                                                    </span>
                                                    <span>
                                                        RAM{" "}
                                                        {ap.mem_pct !== null
                                                            ? `${ap.mem_pct.toFixed(0)}%`
                                                            : "—"}
                                                    </span>
                                                </div>

                                                <div className="space-y-2 border-t border-[var(--border-subtle)]/60 pt-2">
                                                    {ap.bands.map((b) => (
                                                        <div key={b.band} className="space-y-1 text-[11.5px]">
                                                            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                                                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                                                    {b.band} GHz
                                                                </span>
                                                                <span className="font-mono tabular-nums text-[var(--text-muted)]">
                                                                    {b.clients} sta · util{" "}
                                                                    {b.channel_util_pct !== null
                                                                        ? `${b.channel_util_pct.toFixed(0)}%`
                                                                        : "—"}
                                                                    {b.tx_retries !== null
                                                                        ? ` · ${Math.round(b.tx_retries)} retries`
                                                                        : ""}
                                                                </span>
                                                            </div>
                                                            <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                                                <div
                                                                    className={`h-full rounded-full ${gaugeBarTone(b.channel_util_pct)}`}
                                                                    style={{
                                                                        width: `${Math.min(100, b.channel_util_pct ?? 0)}%`,
                                                                    }}
                                                                />
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </Section>
                    )}

                    {/* 3. POWER & UPS (NUT) */}
                    {showPower && (
                        <Section
                            title="Power & UPS (NUT)"
                            subtitle="Dynamically discovered from network_ups_tools_* — additional UPS units appear automatically"
                        >
                            {data.ups_units.length === 0 ? (
                                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                                    No NUT UPS metrics discovered yet.
                                </div>
                            ) : (
                                <div className="space-y-4">
                                    {data.ups_units.map((u) => {
                                        const upsChartData = mergeDualSeries(
                                            u.voltage_series,
                                            u.load_series,
                                            "voltage",
                                            "load",
                                        );
                                        const estWatts =
                                            u.nominal_realpower_w && u.ups_load_pct !== null
                                                ? Math.round((u.nominal_realpower_w * u.ups_load_pct) / 100)
                                                : null;
                                        return (
                                            <div
                                                key={u.id}
                                                className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4"
                                            >
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <BatteryCharging className="h-4.5 w-4.5 text-[var(--accent)]" />
                                                        <span className="font-mono text-[14.5px] font-bold text-[var(--text-primary)]">
                                                            {u.label}
                                                        </span>
                                                        {u.location && (
                                                            <Badge tone="neutral">{u.location}</Badge>
                                                        )}
                                                        {u.model && <Badge tone="info">{u.model}</Badge>}
                                                    </div>
                                                    <Badge tone={u.on_battery ? "warn" : "ok"}>
                                                        {u.status_label}
                                                    </Badge>
                                                </div>

                                                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2.5">
                                                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            Battery
                                                        </div>
                                                        <div className="mt-1 font-mono text-[16px] font-bold tabular-nums text-[var(--status-ok)]">
                                                            {u.battery_charge_pct !== null
                                                                ? `${u.battery_charge_pct.toFixed(0)}%`
                                                                : "—"}
                                                        </div>
                                                    </div>
                                                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2.5">
                                                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            Runtime Est.
                                                        </div>
                                                        <div className="mt-1 font-mono text-[16px] font-bold tabular-nums text-[var(--text-primary)]">
                                                            {formatRuntimeShort(u.battery_runtime_secs)}
                                                        </div>
                                                    </div>
                                                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2.5">
                                                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            Line Voltage
                                                        </div>
                                                        <div className="mt-1 font-mono text-[16px] font-bold tabular-nums text-[var(--text-primary)]">
                                                            {u.input_voltage !== null
                                                                ? `${u.input_voltage.toFixed(1)} V`
                                                                : "—"}
                                                        </div>
                                                    </div>
                                                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3 py-2.5">
                                                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            UPS Load
                                                        </div>
                                                        <div className="mt-1 font-mono text-[16px] font-bold tabular-nums text-[var(--text-primary)]">
                                                            {u.ups_load_pct !== null
                                                                ? `${u.ups_load_pct.toFixed(0)}%`
                                                                : "—"}
                                                            {estWatts !== null && (
                                                                <span className="ml-1.5 text-[11.5px] font-normal text-[var(--text-muted)]">
                                                                    ~{estWatts}W
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>

                                                {upsChartData.length > 0 && (
                                                    <div className="h-44 w-full min-w-0">
                                                        <ResponsiveContainer width="100%" height="100%">
                                                            <LineChart data={upsChartData}>
                                                                <CartesianGrid
                                                                    stroke="var(--border-subtle)"
                                                                    strokeDasharray="3 3"
                                                                    strokeOpacity={0.45}
                                                                />
                                                                <XAxis
                                                                    dataKey="ts"
                                                                    tickFormatter={(v) =>
                                                                        formatTickTime(Number(v), range)
                                                                    }
                                                                    tick={{
                                                                        fill: "var(--text-muted)",
                                                                        fontSize: 10,
                                                                    }}
                                                                    minTickGap={32}
                                                                />
                                                                <YAxis
                                                                    yAxisId="v"
                                                                    domain={["auto", "auto"]}
                                                                    tickFormatter={(v) => `${v}V`}
                                                                    tick={{
                                                                        fill: "var(--text-muted)",
                                                                        fontSize: 10,
                                                                    }}
                                                                    width={44}
                                                                />
                                                                <YAxis
                                                                    yAxisId="load"
                                                                    orientation="right"
                                                                    domain={[0, 100]}
                                                                    tickFormatter={(v) => `${v}%`}
                                                                    tick={{
                                                                        fill: "var(--text-muted)",
                                                                        fontSize: 10,
                                                                    }}
                                                                    width={38}
                                                                />
                                                                <Tooltip
                                                                    labelFormatter={(v) =>
                                                                        new Date(
                                                                            Number(v) * 1000,
                                                                        ).toLocaleTimeString()
                                                                    }
                                                                    contentStyle={{
                                                                        backgroundColor:
                                                                            "var(--bg-surface-solid)",
                                                                        border: "1px solid var(--border-subtle)",
                                                                        borderRadius: 10,
                                                                        fontSize: 12,
                                                                    }}
                                                                />
                                                                <Line
                                                                    yAxisId="v"
                                                                    type="monotone"
                                                                    dataKey="voltage"
                                                                    name="Line Voltage (V)"
                                                                    stroke="var(--chart-2)"
                                                                    strokeWidth={2}
                                                                    dot={false}
                                                                    isAnimationActive={false}
                                                                />
                                                                <Line
                                                                    yAxisId="load"
                                                                    type="monotone"
                                                                    dataKey="load"
                                                                    name="UPS Load (%)"
                                                                    stroke="var(--chart-1)"
                                                                    strokeWidth={2}
                                                                    dot={false}
                                                                    isAnimationActive={false}
                                                                />
                                                            </LineChart>
                                                        </ResponsiveContainer>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </Section>
                    )}

                    {/* 4. SCRAPER HEALTH & GRAFANA DEEP DRILL-DOWNS */}
                    {showTargets && (
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                            <div className="lg:col-span-7">
                                <Section
                                    title="Prometheus Scrape Targets"
                                    subtitle={`${scraper?.up ?? 0} of ${scraper?.total ?? 0} active exporters reporting cleanly`}
                                >
                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                        {(scraper?.targets ?? []).map((t) => (
                                            <div
                                                key={`${t.job}-${t.instance}-${t.label}`}
                                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3 py-2"
                                            >
                                                <div className="min-w-0">
                                                    <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                        {t.label}
                                                    </div>
                                                    <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                        {t.job} · {t.instance}
                                                    </div>
                                                    {t.last_error && (
                                                        <div className="mt-0.5 truncate text-[10.5px] text-[var(--status-err)]">
                                                            {t.last_error}
                                                        </div>
                                                    )}
                                                </div>
                                                <Badge
                                                    tone={
                                                        t.health === "up"
                                                            ? "ok"
                                                            : t.health === "down"
                                                              ? "err"
                                                              : "warn"
                                                    }
                                                >
                                                    {t.health.toUpperCase()}
                                                </Badge>
                                            </div>
                                        ))}
                                    </div>
                                </Section>
                            </div>

                            <div className="lg:col-span-5">
                                <Section
                                    title="Grafana Deep Drill-Down"
                                    subtitle="Open full interactive dashboards on LAN or Tailscale"
                                >
                                    {grafanaLinks.length > 0 ? (
                                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                            {grafanaLinks.map((lnk) => (
                                                <a
                                                    key={lnk.label}
                                                    href={lnk.url}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3 py-2.5 text-[12.5px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                                                >
                                                    <span className="inline-flex min-w-0 items-center gap-1.5">
                                                        <HardDrive className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                        <span className="truncate">{lnk.label}</span>
                                                    </span>
                                                    <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-65" />
                                                </a>
                                            ))}
                                        </div>
                                    ) : (
                                        <p className="text-[12.5px] text-[var(--text-muted)]">
                                            Add your Grafana URL in Telemetry Settings to enable 1-click deep
                                            links.
                                        </p>
                                    )}
                                </Section>
                            </div>
                        </div>
                    )}
                </div>
            ) : null}
        </div>
    );
}
