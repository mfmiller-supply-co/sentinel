import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    Area,
    AreaChart,
    CartesianGrid,
    ReferenceArea,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import { Activity, Droplets, Thermometer } from "lucide-react";
import { api } from "../api/client";

const WINDOWS = [
    { hours: 24, label: "24h" },
    { hours: 72, label: "3d" },
    { hours: 168, label: "7d" },
] as const;

const SERIES_COLORS = ["var(--accent)", "var(--status-info)", "var(--status-ok)", "var(--chart-6)"] as const;

interface MergedClimateRow {
    ts: number;
    [key: string]: number | null | undefined;
}

function formatAxisTick(ms: number, multiDay: boolean): string {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    return multiDay
        ? d.toLocaleDateString([], { weekday: "short", hour: "numeric" })
        : d.toLocaleTimeString([], { hour: "numeric" });
}

function formatTooltipTime(ms: number, multiDay: boolean): string {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    return multiDay
        ? d.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })
        : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function ClimateTelemetryChartCard({ orderedThermostatIds }: { orderedThermostatIds?: string[] }) {
    const [hours, setHours] = useState<number>(24);
    const [metric, setMetric] = useState<"temp" | "humidity">("temp");

    const { data: report, isLoading } = useQuery({
        queryKey: ["telemetry-series", hours],
        queryFn: () => api.getTelemetrySeries(hours),
        staleTime: 30_000,
        refetchInterval: 60_000,
    });

    const thermostats = useMemo(() => {
        if (!report?.thermostats) return [];
        if (!orderedThermostatIds || orderedThermostatIds.length === 0) {
            return report.thermostats;
        }
        const idxMap = new Map(orderedThermostatIds.map((id, i) => [id, i]));
        return [...report.thermostats].sort(
            (a, b) => (idxMap.get(a.resource_id) ?? 999) - (idxMap.get(b.resource_id) ?? 999),
        );
    }, [report, orderedThermostatIds]);

    // Bucket all thermostats onto a unified sorted timestamp grid so multi-zone tooltips align cleanly
    const chartData = useMemo<MergedClimateRow[]>(() => {
        if (thermostats.length === 0) return [];
        const bucketMs = hours <= 24 ? 15 * 60_000 : hours <= 72 ? 45 * 60_000 : 120 * 60_000;
        const rows = new Map<number, MergedClimateRow>();

        for (const t of thermostats) {
            for (const pt of t.points) {
                const rawMs = Date.parse(pt.timestamp);
                if (!Number.isFinite(rawMs)) continue;
                const bucket = Math.round(rawMs / bucketMs) * bucketMs;
                const existing = rows.get(bucket) ?? { ts: bucket };
                const val = metric === "temp" ? pt.temp_f : pt.humidity_pct;
                if (val !== null && Number.isFinite(val)) {
                    existing[t.resource_id] = val;
                }
                rows.set(bucket, existing);
            }
        }

        const sorted = Array.from(rows.values()).sort((a, b) => a.ts - b.ts);
        // Forward-fill short gaps between zones so hover tooltips always show all zones
        const lastKnown = new Map<string, number>();
        for (const row of sorted) {
            for (const t of thermostats) {
                const v = row[t.resource_id];
                if (typeof v === "number") {
                    lastKnown.set(t.resource_id, v);
                } else {
                    const prev = lastKnown.get(t.resource_id);
                    if (prev !== undefined) {
                        row[t.resource_id] = prev;
                    }
                }
            }
        }
        return sorted;
    }, [thermostats, hours, metric]);

    const yDomain = useMemo<[number, number]>(() => {
        const vals: number[] = [];
        for (const row of chartData) {
            for (const t of thermostats) {
                const v = row[t.resource_id];
                if (typeof v === "number") vals.push(v);
            }
        }
        if (vals.length === 0) return metric === "temp" ? [64, 76] : [30, 70];
        const min = Math.min(...vals);
        const max = Math.max(...vals);
        const pad = metric === "temp" ? 1.5 : 5;
        return [Math.floor(min - pad), Math.ceil(max + pad)];
    }, [chartData, thermostats, metric]);

    const activeBands = useMemo(() => {
        if (!report?.active_bands || chartData.length < 2) return [];
        const minTs = chartData[0]?.ts ?? 0;
        const maxTs = chartData[chartData.length - 1]?.ts ?? 0;
        return report.active_bands
            .map((b) => ({
                state: b.state,
                x1: Math.max(minTs, Date.parse(b.start)),
                x2: Math.min(maxTs, Date.parse(b.end)),
            }))
            .filter((b) => Number.isFinite(b.x1) && Number.isFinite(b.x2) && b.x2 > b.x1);
    }, [report, chartData]);

    const multiDay = hours > 24;

    return (
        <section className="space-y-2.5 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 px-0.5">
                    <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <h2 className="text-[13px] font-semibold text-[var(--text-muted)]">
                        Temperature &amp; Humidity History
                    </h2>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                        <button
                            type="button"
                            onClick={() => setMetric("temp")}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 font-semibold transition ${
                                metric === "temp"
                                    ? "sentinel-nav-pill-active"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Thermometer className="h-3 w-3" />
                            Temp
                        </button>
                        <button
                            type="button"
                            onClick={() => setMetric("humidity")}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 font-semibold transition ${
                                metric === "humidity"
                                    ? "sentinel-nav-pill-active"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Droplets className="h-3 w-3" />
                            Humidity
                        </button>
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

            <div className="sentinel-surface-card space-y-3 rounded-[22px] p-4 sm:p-5">
                {isLoading && chartData.length === 0 ? (
                    <div className="h-52 w-full animate-pulse rounded-2xl bg-[var(--bg-subtle)]/60" />
                ) : chartData.length < 2 ? (
                    <p className="py-10 text-center text-[13px] text-[var(--text-muted)]">
                        Gathering climate samples — live curves populate automatically as your thermostat
                        reports changes.
                    </p>
                ) : (
                    <>
                        <div className="h-56 w-full sm:h-64">
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart
                                    data={chartData}
                                    margin={{ top: 8, right: 10, left: -16, bottom: 0 }}
                                >
                                    <defs>
                                        {thermostats.map((t, idx) => {
                                            const color =
                                                SERIES_COLORS[idx % SERIES_COLORS.length] ?? "var(--accent)";
                                            return (
                                                <linearGradient
                                                    key={t.resource_id}
                                                    id={`clim-grad-${idx}`}
                                                    x1="0"
                                                    y1="0"
                                                    x2="0"
                                                    y2="1"
                                                >
                                                    <stop offset="5%" stopColor={color} stopOpacity={0.28} />
                                                    <stop offset="95%" stopColor={color} stopOpacity={0.0} />
                                                </linearGradient>
                                            );
                                        })}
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
                                        tickFormatter={(v) => formatAxisTick(Number(v), multiDay)}
                                        tick={{ fill: "var(--text-muted)", fontSize: 10.5 }}
                                        axisLine={false}
                                        tickLine={false}
                                        minTickGap={42}
                                    />
                                    <YAxis
                                        domain={yDomain}
                                        tickFormatter={(v) => (metric === "temp" ? `${v}°` : `${v}%`)}
                                        tick={{ fill: "var(--text-muted)", fontSize: 10.5 }}
                                        axisLine={false}
                                        tickLine={false}
                                        width={44}
                                    />
                                    {metric === "temp" &&
                                        activeBands.map((b, idx) => (
                                            <ReferenceArea
                                                key={`${b.x1}-${idx}`}
                                                x1={b.x1}
                                                x2={b.x2}
                                                fill={
                                                    b.state === "heating"
                                                        ? "var(--accent)"
                                                        : "var(--status-info)"
                                                }
                                                fillOpacity={0.14}
                                                strokeOpacity={0}
                                            />
                                        ))}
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
                                        labelFormatter={(val) => formatTooltipTime(Number(val), multiDay)}
                                        formatter={(val, name) => {
                                            const n = Number(val);
                                            const label =
                                                thermostats.find((t) => t.resource_id === name)?.name ??
                                                String(name);
                                            return [
                                                metric === "temp"
                                                    ? `${n.toFixed(1)}°F`
                                                    : `${Math.round(n)}% RH`,
                                                label,
                                            ];
                                        }}
                                    />
                                    {thermostats.map((t, idx) => {
                                        const color =
                                            SERIES_COLORS[idx % SERIES_COLORS.length] ?? "var(--accent)";
                                        return (
                                            <Area
                                                key={t.resource_id}
                                                type="monotone"
                                                dataKey={t.resource_id}
                                                name={t.resource_id}
                                                stroke={color}
                                                strokeWidth={2.2}
                                                fill={`url(#clim-grad-${idx})`}
                                                dot={false}
                                                activeDot={{ r: 4, strokeWidth: 0 }}
                                                connectNulls
                                            />
                                        );
                                    })}
                                </AreaChart>
                            </ResponsiveContainer>
                        </div>

                        {/* Legend */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/55 pt-2.5 text-[11px] text-[var(--text-muted)]">
                            <div className="flex flex-wrap items-center gap-3">
                                {thermostats.map((t, idx) => (
                                    <span
                                        key={t.resource_id}
                                        className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]"
                                    >
                                        <span
                                            className="h-2.5 w-2.5 rounded-full"
                                            style={{
                                                backgroundColor: SERIES_COLORS[idx % SERIES_COLORS.length],
                                            }}
                                        />
                                        {t.name}
                                    </span>
                                ))}
                            </div>
                            {metric === "temp" && activeBands.length > 0 && (
                                <span className="text-[10.5px]">
                                    Shaded bands = active HVAC heating / cooling
                                </span>
                            )}
                        </div>
                    </>
                )}
            </div>
        </section>
    );
}
