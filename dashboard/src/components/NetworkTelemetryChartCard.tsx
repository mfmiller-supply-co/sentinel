import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, Globe, Users, Zap } from "lucide-react";
import { api } from "../api/client";
import { RollingNumber } from "./RollingNumber";

const WINDOWS = [
    { hours: 6, label: "6h" },
    { hours: 24, label: "24h" },
    { hours: 72, label: "3d" },
    { hours: 168, label: "7d" },
] as const;

type MetricTab = "latency" | "poe" | "clients";

function formatTime(ms: number, multiDay: boolean): string {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    return multiDay
        ? d.toLocaleDateString([], { weekday: "short", hour: "numeric" })
        : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function NetworkTelemetryChartCard() {
    const [hours, setHours] = useState<number>(24);
    const [metric, setMetric] = useState<MetricTab>("latency");

    const { data: report, isLoading } = useQuery({
        queryKey: ["telemetry-series", hours],
        queryFn: () => api.getTelemetrySeries(hours),
        staleTime: 30_000,
        refetchInterval: 60_000,
    });

    const wan = report?.wan;
    const multiDay = hours > 24;

    const chartData = useMemo(() => {
        if (!wan?.points) return [];
        return wan.points
            .map((p) => ({
                ts: Date.parse(p.timestamp),
                status: p.status,
                latency: p.avg_latency_ms,
                dns: p.dns_ms,
                poe: p.poe_watts,
                clients: p.clients,
            }))
            .filter((row) => Number.isFinite(row.ts));
    }, [wan]);

    const statusTone =
        wan?.current_status === "down"
            ? "var(--status-err)"
            : wan?.current_status === "degraded"
              ? "var(--status-warn)"
              : "var(--status-ok)";

    const statusLabel =
        wan?.current_status === "down"
            ? "WAN Down"
            : wan?.current_status === "degraded"
              ? "Degraded"
              : "ISP Healthy";

    return (
        <section className="sentinel-surface-card space-y-4 rounded-[22px] p-4 sm:p-5">
            {/* Header + Metric & Window Switchers */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5">
                    <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{
                            backgroundColor: statusTone,
                            boxShadow: `0 0 10px ${statusTone}`,
                        }}
                    />
                    <div>
                        <div className="flex items-center gap-2">
                            <h2 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                                ISP, DNS &amp; Network Telemetry
                            </h2>
                            <span
                                className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                                style={{
                                    backgroundColor: `color-mix(in srgb, ${statusTone} 14%, transparent)`,
                                    color: statusTone,
                                }}
                            >
                                {statusLabel}
                                {wan && wan.probe_count > 0 ? ` · ${wan.uptime_pct.toFixed(1)}%` : ""}
                            </span>
                        </div>
                        <p className="text-[11.5px] text-[var(--text-muted)]">
                            60-second probes to Cloudflare &amp; Google + live UniFi PoE &amp; client history
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                        {(
                            [
                                { id: "latency", label: "Latency & DNS", Icon: Globe },
                                { id: "poe", label: "PoE", Icon: Zap },
                                { id: "clients", label: "Clients", Icon: Users },
                            ] as const
                        ).map(({ id, label, Icon }) => (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setMetric(id)}
                                className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 font-semibold transition ${
                                    metric === id
                                        ? "sentinel-nav-pill-active"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon className="h-3 w-3" />
                                {label}
                            </button>
                        ))}
                    </div>

                    <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                        {WINDOWS.map((opt) => (
                            <button
                                key={opt.hours}
                                type="button"
                                onClick={() => setHours(opt.hours)}
                                className={`cursor-pointer rounded-full px-2.5 py-1 font-semibold transition ${
                                    hours === opt.hours
                                        ? "sentinel-nav-pill-active"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* Live KPI Strip with Rolling Digits */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/45 px-3 py-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        WAN Ping
                    </div>
                    <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--text-primary)]">
                        {wan?.latest_latency_ms !== null && wan?.latest_latency_ms !== undefined ? (
                            <RollingNumber value={wan.latest_latency_ms} decimals={1} suffix=" ms" />
                        ) : (
                            "—"
                        )}
                    </div>
                    {wan?.avg_latency_ms !== null && wan?.avg_latency_ms !== undefined && (
                        <div className="text-[10.5px] text-[var(--text-muted)]">
                            avg {wan.avg_latency_ms}ms · max {wan.max_latency_ms ?? wan.avg_latency_ms}ms
                        </div>
                    )}
                </div>

                <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/45 px-3 py-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        DNS Lookup
                    </div>
                    <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--status-info)]">
                        {wan?.latest_dns_ms !== null && wan?.latest_dns_ms !== undefined ? (
                            <RollingNumber value={wan.latest_dns_ms} decimals={1} suffix=" ms" />
                        ) : (
                            "—"
                        )}
                    </div>
                    {wan?.avg_dns_ms !== null && wan?.avg_dns_ms !== undefined && (
                        <div className="text-[10.5px] text-[var(--text-muted)]">avg {wan.avg_dns_ms}ms</div>
                    )}
                </div>

                <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/45 px-3 py-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Jitter
                    </div>
                    <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--text-primary)]">
                        {wan?.latest_jitter_ms !== null && wan?.latest_jitter_ms !== undefined ? (
                            <RollingNumber value={wan.latest_jitter_ms} decimals={1} suffix=" ms" />
                        ) : (
                            "—"
                        )}
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)]">
                        {wan?.probe_count ?? 0} probes
                    </div>
                </div>

                <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/45 px-3 py-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        ISP Uptime
                    </div>
                    <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--status-ok)]">
                        <RollingNumber value={wan?.uptime_pct ?? 100} decimals={1} suffix="%" />
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)]">
                        past {hours === 168 ? "7 days" : `${hours}h`}
                    </div>
                </div>
            </div>

            {/* Interactive Recharts Area Chart */}
            {isLoading && chartData.length === 0 ? (
                <div className="h-48 w-full animate-pulse rounded-2xl bg-[var(--bg-subtle)]/60" />
            ) : chartData.length < 2 ? (
                <div className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] py-8 text-[12.5px] text-[var(--text-muted)]">
                    <Activity className="h-4 w-4 text-[var(--accent)]" />
                    <span>
                        WAN health probes just started — live latency, DNS &amp; PoE curves appear within 2
                        minutes.
                    </span>
                </div>
            ) : (
                <div className="h-52 w-full sm:h-56">
                    <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData} margin={{ top: 8, right: 10, left: -16, bottom: 0 }}>
                            <defs>
                                <linearGradient id="wan-primary" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor="var(--accent)" stopOpacity={0.3} />
                                    <stop offset="95%" stopColor="var(--accent)" stopOpacity={0.0} />
                                </linearGradient>
                                <linearGradient id="wan-secondary" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor="var(--status-info)" stopOpacity={0.22} />
                                    <stop offset="95%" stopColor="var(--status-info)" stopOpacity={0.0} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid
                                strokeDasharray="3 3"
                                stroke="var(--border-subtle)"
                                strokeOpacity={0.45}
                                vertical={false}
                            />
                            <XAxis
                                dataKey="ts"
                                type="number"
                                domain={["dataMin", "dataMax"]}
                                tickFormatter={(v) => formatTime(Number(v), multiDay)}
                                tick={{ fill: "var(--text-muted)", fontSize: 10.5 }}
                                axisLine={false}
                                tickLine={false}
                                minTickGap={44}
                            />
                            <YAxis
                                tickFormatter={(v) =>
                                    metric === "latency" ? `${v}ms` : metric === "poe" ? `${v}W` : `${v}`
                                }
                                tick={{ fill: "var(--text-muted)", fontSize: 10.5 }}
                                axisLine={false}
                                tickLine={false}
                                width={48}
                            />
                            <Tooltip
                                contentStyle={{
                                    backgroundColor: "var(--bg-elevated)",
                                    borderColor: "var(--border-strong)",
                                    borderRadius: "14px",
                                    fontSize: "12px",
                                    boxShadow: "var(--shadow-md)",
                                }}
                                labelStyle={{
                                    color: "var(--text-muted)",
                                    marginBottom: "4px",
                                    fontFamily: "var(--font-mono)",
                                    fontSize: "11px",
                                }}
                                labelFormatter={(val) => formatTime(Number(val), multiDay)}
                                formatter={(val, name) => {
                                    const n = Number(val);
                                    if (name === "latency") return [`${n.toFixed(1)} ms`, "WAN Ping"];
                                    if (name === "dns") return [`${n.toFixed(1)} ms`, "DNS Lookup"];
                                    if (name === "poe") return [`${n.toFixed(1)} W`, "PoE Draw"];
                                    return [`${Math.round(n)}`, "Clients"];
                                }}
                            />
                            {metric === "latency" ? (
                                <>
                                    <Area
                                        type="monotone"
                                        dataKey="latency"
                                        stroke="var(--accent)"
                                        strokeWidth={2.2}
                                        fill="url(#wan-primary)"
                                        dot={false}
                                        connectNulls
                                    />
                                    <Area
                                        type="monotone"
                                        dataKey="dns"
                                        stroke="var(--status-info)"
                                        strokeWidth={1.8}
                                        fill="url(#wan-secondary)"
                                        dot={false}
                                        connectNulls
                                    />
                                </>
                            ) : metric === "poe" ? (
                                <Area
                                    type="monotone"
                                    dataKey="poe"
                                    stroke="var(--accent)"
                                    strokeWidth={2.2}
                                    fill="url(#wan-primary)"
                                    dot={false}
                                    connectNulls
                                />
                            ) : (
                                <Area
                                    type="monotone"
                                    dataKey="clients"
                                    stroke="var(--status-ok)"
                                    strokeWidth={2.2}
                                    fill="url(#wan-secondary)"
                                    dot={false}
                                    connectNulls
                                />
                            )}
                        </AreaChart>
                    </ResponsiveContainer>
                </div>
            )}

            {/* Mini Uptime Heartbeat Ribbon */}
            {chartData.length > 0 && (
                <div className="space-y-1 border-t border-[var(--border-subtle)]/55 pt-2.5">
                    <div className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full">
                        {chartData.slice(-60).map((pt, idx) => (
                            <div
                                key={`${pt.ts}-${idx}`}
                                title={`${formatTime(pt.ts, multiDay)} · ${pt.status}${pt.latency !== null ? ` (${pt.latency}ms)` : ""}`}
                                className="h-full flex-1 rounded-sm"
                                style={{
                                    backgroundColor:
                                        pt.status === "down"
                                            ? "var(--status-err)"
                                            : pt.status === "degraded"
                                              ? "var(--status-warn)"
                                              : "var(--status-ok)",
                                    opacity: pt.status === "up" ? 0.78 : 1,
                                }}
                            />
                        ))}
                    </div>
                    <div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                        <span>ISP heartbeat ({Math.min(60, chartData.length)} recent samples)</span>
                        <span>Now</span>
                    </div>
                </div>
            )}
        </section>
    );
}
