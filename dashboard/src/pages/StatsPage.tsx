import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
    Activity,
    Award,
    Calendar,
    Camera,
    Clock,
    Flame,
    Lightbulb,
    MoonStar,
    RefreshCw,
    Shield,
    Sparkles,
    Thermometer,
    Users,
    Wifi,
    Workflow,
    Zap,
} from "lucide-react";
import { api, type DailyStatPoint, type StatsRangeKey, type StatsRankedEntity } from "../api/client";
import { EnergyInsightsPanel } from "../components/EnergyInsightsPanel";
import { HomePulseArt } from "../components/HomePulseArt";
import { HomeWrappedModal } from "../components/HomeWrappedModal";
import { Badge, Button, SegmentedControl } from "../components/ui";
import { toast } from "../store/toastStore";

function fmtNum(n: number): string {
    return new Intl.NumberFormat().format(Math.round(n));
}

function fmtCompact(n: number): string {
    const abs = Math.abs(n);
    if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
    if (abs >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
    return fmtNum(n);
}

function RankedBarList({
    items,
    emptyText,
    barColor = "var(--accent)",
}: {
    items: StatsRankedEntity[];
    emptyText: string;
    barColor?: string;
}) {
    if (items.length === 0) {
        return <div className="py-4 text-center text-xs text-[var(--text-muted)]">{emptyText}</div>;
    }
    const maxCount = Math.max(1, ...items.map((i) => i.count));
    return (
        <div className="space-y-2.5">
            {items.map((item, idx) => {
                const pct = Math.max(6, Math.round((item.count / maxCount) * 100));
                return (
                    <div key={`${item.name}-${idx}`} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                            <div className="flex min-w-0 items-center gap-2">
                                <span className="font-mono text-[10.5px] font-bold text-[var(--text-muted)]">
                                    {idx + 1}.
                                </span>
                                <span className="truncate font-semibold text-[var(--text-primary)]">
                                    {item.name}
                                </span>
                                {item.subtitle && (
                                    <span className="hidden truncate text-[11px] text-[var(--text-muted)] sm:inline">
                                        {item.subtitle}
                                    </span>
                                )}
                            </div>
                            <span className="shrink-0 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-secondary)]">
                                {fmtNum(item.count)}
                                <span className="ml-1 text-[10.5px] text-[var(--text-muted)]">
                                    ({Math.round(item.share_pct)}%)
                                </span>
                            </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                            <div
                                style={{ width: `${pct}%`, backgroundColor: barColor }}
                                className="h-full rounded-full transition-all duration-500"
                            />
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

function ActivityHeatmap({ days, range }: { days: DailyStatPoint[]; range: StatsRangeKey }) {
    const [hovered, setHovered] = useState<DailyStatPoint | null>(null);
    const [todayIso] = useState(() => new Date().toISOString().slice(0, 10));

    const gridDays = useMemo(() => {
        const byDay = new Map(days.map((d) => [d.day, d]));
        const totalSlots =
            range === "24h" ? 7 : range === "7d" ? 14 : range === "30d" ? 35 : range === "90d" ? 91 : 182;
        const baseMs = Date.parse(`${todayIso}T12:00:00Z`);
        const out: Array<{ day: string; score: number; point: DailyStatPoint | null }> = [];
        for (let i = totalSlots - 1; i >= 0; i--) {
            const key = new Date(baseMs - i * 86_400_000).toISOString().slice(0, 10);
            const pt = byDay.get(key) ?? null;
            const score = pt
                ? pt.motion_events +
                  pt.smart_detections * 2 +
                  pt.light_events +
                  pt.total_commands * 3 +
                  pt.automation_runs * 2 +
                  Math.round(pt.total_events / 2500)
                : 0;
            out.push({ day: key, score, point: pt });
        }
        return out;
    }, [days, range, todayIso]);

    const maxScore = Math.max(1, ...gridDays.map((g) => g.score));

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
                {gridDays.map((cell) => {
                    const ratio = cell.score > 0 ? cell.score / maxScore : 0;
                    const opacity =
                        ratio === 0
                            ? 0.12
                            : ratio < 0.25
                              ? 0.35
                              : ratio < 0.55
                                ? 0.62
                                : ratio < 0.85
                                  ? 0.82
                                  : 1;
                    return (
                        <button
                            key={cell.day}
                            type="button"
                            onMouseEnter={() => setHovered(cell.point)}
                            onFocus={() => setHovered(cell.point)}
                            onMouseLeave={() => setHovered(null)}
                            title={`${cell.day}: ${cell.point ? `${fmtNum(cell.point.total_events)} signals` : "No data"}`}
                            style={{
                                backgroundColor: ratio === 0 ? "var(--bg-subtle)" : "var(--accent)",
                                opacity: ratio === 0 ? 0.55 : opacity,
                            }}
                            className="h-4 w-4 cursor-pointer rounded-[4px] border border-white/5 transition-transform hover:scale-125 focus:outline-none sm:h-4.5 sm:w-4.5"
                        />
                    );
                })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                {hovered ? (
                    <span className="font-mono text-[var(--text-primary)]">
                        <strong className="text-[var(--accent)]">{hovered.day}</strong> ·{" "}
                        {fmtNum(hovered.total_events)} signals ·{" "}
                        {hovered.motion_events + hovered.smart_detections} detections ·{" "}
                        {hovered.total_commands} cmds
                        {hovered.avg_temp_f !== null && hovered.avg_temp_f !== undefined
                            ? ` · ${hovered.avg_temp_f.toFixed(1)}°F`
                            : ""}
                    </span>
                ) : (
                    <span>Hover any day square to inspect daily telemetry &amp; climate.</span>
                )}
                <div className="flex items-center gap-1 text-[10.5px]">
                    <span>Quiet</span>
                    {[0.18, 0.4, 0.68, 1].map((op) => (
                        <span
                            key={op}
                            style={{ backgroundColor: "var(--accent)", opacity: op }}
                            className="h-3 w-3 rounded-[3px]"
                        />
                    ))}
                    <span>Busy</span>
                </div>
            </div>
        </div>
    );
}

export function StatsPage() {
    const qc = useQueryClient();
    const navigate = useNavigate();
    const search = useSearch({ strict: false }) as { wrapped?: string };
    const [range, setRange] = useState<StatsRangeKey>("30d");
    const [wrappedOpen, setWrappedOpen] = useState(
        () => new URLSearchParams(window.location.search).get("wrapped") === "1",
    );
    const [hoveredHour, setHoveredHour] = useState<number | null>(null);
    const [{ currentYear, isDecember }] = useState(() => {
        const d = new Date();
        return { currentYear: d.getFullYear(), isDecember: d.getMonth() === 11 };
    });
    const isWrappedModalOpen = wrappedOpen || search.wrapped === "1";

    const { data: report, isLoading } = useQuery({
        queryKey: ["stats-overview", range],
        queryFn: () => api.getStatsOverview(range),
        staleTime: 30_000,
    });

    const { data: appearance } = useQuery({
        queryKey: ["preference", "appearance"],
        queryFn: () => api.getPreference("appearance"),
        staleTime: 60_000,
    });
    const householdName =
        typeof (appearance as { household_name?: string } | undefined)?.household_name === "string"
            ? (appearance as { household_name: string }).household_name
            : "Sentinel Home";

    const refreshMut = useMutation({
        mutationFn: api.refreshStats,
        onSuccess: (res) => {
            toast.ok(`Refreshed ${res.days_updated} daily rollups`);
            void qc.invalidateQueries({ queryKey: ["stats-overview"] });
            void qc.invalidateQueries({ queryKey: ["stats-wrapped"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to refresh stats");
        },
    });

    const hourlyValues = useMemo(() => report?.hourly_rhythm.map((h) => h.activity) ?? [], [report]);
    const maxHour = Math.max(1, ...hourlyValues);
    const inspectedHour = hoveredHour !== null ? (report?.hourly_rhythm[hoveredHour] ?? null) : null;

    const totalCameraMoments = report
        ? report.security.total_motion + report.security.total_smart_detections
        : 0;

    const hvacTotal = report
        ? report.climate.hvac_heating_samples +
          report.climate.hvac_cooling_samples +
          report.climate.hvac_idle_samples
        : 0;
    const heatPct = hvacTotal > 0 && report ? (report.climate.hvac_heating_samples / hvacTotal) * 100 : 0;
    const coolPct = hvacTotal > 0 && report ? (report.climate.hvac_cooling_samples / hvacTotal) * 100 : 0;

    return (
        <div className="w-full space-y-5 pb-10">
            {/* ── Architectural 3D Smart Home Hero Stage ── */}
            <section className="relative overflow-hidden rounded-[26px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-md)] sm:p-7">
                <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(320px,0.85fr)]">
                    {/* Left: Title, Controls & Headline KPIs */}
                    <div className="flex min-w-0 flex-col justify-between gap-5">
                        <div className="space-y-3">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-bold tracking-wider uppercase text-[var(--accent)]">
                                    <Sparkles className="h-3 w-3" />
                                    {report?.wrapped.persona_title ?? "Household Telemetry"}
                                </span>
                                {report?.first_recorded_at && (
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                        Tracking since {report.first_recorded_at}
                                    </span>
                                )}
                            </div>
                            <div>
                                <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-primary)] sm:text-4xl">
                                    Home Stats &amp; Pulse
                                </h1>
                                <p className="mt-1.5 max-w-xl text-xs leading-relaxed text-[var(--text-secondary)] sm:text-[13.5px]">
                                    Real-time telemetry across cameras, lighting, climate, rack power, and
                                    automations — stored 100% locally.
                                </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                <button
                                    type="button"
                                    onClick={() => setWrappedOpen(true)}
                                    className={`sentinel-btn sentinel-btn-primary inline-flex h-10 cursor-pointer items-center gap-2 rounded-full px-4 text-xs font-bold text-[var(--accent-fg)] shadow-md ${
                                        isDecember
                                            ? "ring-2 ring-[var(--accent)]/50 ring-offset-2 ring-offset-[var(--bg-surface)]"
                                            : ""
                                    }`}
                                >
                                    <Sparkles className="h-3.5 w-3.5" />
                                    <span>{currentYear} Home Wrapped</span>
                                </button>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={refreshMut.isPending}
                                    onClick={() => refreshMut.mutate()}
                                    title="Recompute daily telemetry rollups"
                                >
                                    <RefreshCw
                                        className={`h-3.5 w-3.5 ${refreshMut.isPending ? "animate-spin" : ""}`}
                                    />
                                    <span className="hidden sm:inline">Refresh</span>
                                </Button>
                            </div>
                        </div>

                        {/* Timeframe Switcher */}
                        <div className="flex flex-wrap items-center gap-2">
                            <SegmentedControl
                                ariaLabel="Stats timeframe"
                                value={range}
                                onChange={setRange}
                                tone="accent"
                                className="w-full sm:w-auto sm:min-w-[390px]"
                                options={[
                                    { value: "24h", label: "24h" },
                                    { value: "7d", label: "7d" },
                                    { value: "30d", label: "30d" },
                                    { value: "90d", label: "90d" },
                                    { value: "year", label: `${currentYear}` },
                                    { value: "all", label: "All" },
                                ]}
                            />
                        </div>
                    </div>

                    {/* Right: Crisp Vector Radial Pulse + Interactive Particle Field */}
                    <div className="relative h-[250px] overflow-hidden rounded-[22px] border border-[var(--border-subtle)]/80 bg-[radial-gradient(circle_at_50%_50%,color-mix(in_srgb,var(--accent)_10%,transparent)_0%,color-mix(in_srgb,var(--bg-canvas)_92%,transparent)_72%)] sm:h-[290px]">
                        <HomePulseArt
                            mode="hero"
                            hourlyActivity={hourlyValues}
                            peakHour={report?.wrapped.signature_hour ?? 19}
                            energyLevel={
                                report ? Math.min(1.2, Math.max(0.35, report.total_events / 80_000)) : 0.6
                            }
                        />
                        <div className="pointer-events-none absolute right-3 bottom-3 left-3 flex items-center justify-between gap-2 text-[10.5px] font-medium text-[var(--text-muted)]">
                            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-0.5 backdrop-blur-md">
                                24h Home Pulse
                            </span>
                            {report && (
                                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-0.5 font-mono text-[var(--accent)] backdrop-blur-md">
                                    Peak {report.wrapped.signature_hour_label}
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                {/* 4 Frosted Liquid-Glass Headline KPI Cards */}
                <div className="mt-5 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
                    <div
                        title={report ? fmtNum(report.total_events) : undefined}
                        className="min-w-0 rounded-2xl border border-white/12 bg-[color-mix(in_srgb,var(--bg-canvas)_68%,transparent)] p-3.5 backdrop-blur-xl sm:p-4"
                    >
                        <div className="flex items-center justify-between gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] sm:text-[11px]">
                            <span className="truncate">Local Signals</span>
                            <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        </div>
                        <div className="mt-1.5 truncate font-mono text-xl font-extrabold tabular-nums sm:text-3xl">
                            {report ? fmtCompact(report.total_events) : "—"}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)] sm:text-[11.5px]">
                            {report
                                ? `${fmtCompact(report.total_commands)} cmds · ${report.active_days}d`
                                : "Loading…"}
                        </div>
                    </div>

                    <div
                        title={report ? fmtNum(totalCameraMoments) : undefined}
                        className="min-w-0 rounded-2xl border border-white/12 bg-[color-mix(in_srgb,var(--bg-canvas)_68%,transparent)] p-3.5 backdrop-blur-xl sm:p-4"
                    >
                        <div className="flex items-center justify-between gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] sm:text-[11px]">
                            <span className="truncate">Camera Moments</span>
                            <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                        </div>
                        <div className="mt-1.5 truncate font-mono text-xl font-extrabold tabular-nums sm:text-3xl">
                            {report ? fmtCompact(totalCameraMoments) : "—"}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)] sm:text-[11.5px]">
                            {report
                                ? `${report.security.total_smart_detections} AI · ${report.security.total_motion} motion`
                                : "Loading…"}
                        </div>
                    </div>

                    <div className="min-w-0 rounded-2xl border border-white/12 bg-[color-mix(in_srgb,var(--bg-canvas)_68%,transparent)] p-3.5 backdrop-blur-xl sm:p-4">
                        <div className="flex items-center justify-between gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] sm:text-[11px]">
                            <span className="truncate">Indoor Comfort</span>
                            <Thermometer className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                        </div>
                        <div className="mt-1.5 truncate font-mono text-xl font-extrabold tabular-nums sm:text-3xl">
                            {report?.climate.avg_temp_f !== null && report?.climate.avg_temp_f !== undefined
                                ? `${report.climate.avg_temp_f.toFixed(1)}°F`
                                : "—"}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)] sm:text-[11.5px]">
                            {report?.climate.avg_humidity_pct !== null &&
                            report?.climate.avg_humidity_pct !== undefined
                                ? `${Math.round(report.climate.avg_humidity_pct)}% RH · ${report.climate.hvac_active_pct.toFixed(0)}% HVAC`
                                : "Climate telemetry"}
                        </div>
                    </div>

                    <div className="min-w-0 rounded-2xl border border-white/12 bg-[color-mix(in_srgb,var(--bg-canvas)_68%,transparent)] p-3.5 backdrop-blur-xl sm:p-4">
                        <div className="flex items-center justify-between gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] sm:text-[11px]">
                            <span className="truncate">Rack PoE &amp; LAN</span>
                            <Zap className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        </div>
                        <div className="mt-1.5 truncate font-mono text-xl font-extrabold tabular-nums sm:text-3xl">
                            {report?.network.avg_poe_watts !== null &&
                            report?.network.avg_poe_watts !== undefined
                                ? `${report.network.avg_poe_watts.toFixed(1)}W`
                                : "—"}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)] sm:text-[11.5px]">
                            {report
                                ? `${report.network.peak_clients} LAN${
                                      report.network.estimated_poe_kwh
                                          ? ` · ~${report.network.estimated_poe_kwh} kWh`
                                          : ""
                                  }`
                                : "Loading…"}
                        </div>
                    </div>
                </div>
            </section>

            {isLoading || !report ? (
                <div className="sentinel-surface-card rounded-2xl p-10 text-center text-sm text-[var(--text-muted)]">
                    Crunching household telemetry…
                </div>
            ) : (
                <>
                    {/* ── Row 1: 24-Hour Home Rhythm + Activity Heatmap ── */}
                    <div className="grid gap-5 lg:grid-cols-12">
                        <section className="sentinel-surface-card space-y-4 rounded-2xl p-5 lg:col-span-7">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                        <Clock className="h-4 w-4 text-[var(--accent)]" />
                                        24-Hour Home Rhythm
                                    </h2>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        When your house wakes up, peaks, and winds down
                                    </p>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <Badge tone="info">Peak {report.wrapped.signature_hour_label}</Badge>
                                    <Badge tone="neutral">
                                        <span className="inline-flex items-center gap-1">
                                            <MoonStar className="h-3 w-3 text-[var(--status-warn)]" />
                                            {Math.round(report.wrapped.night_owl_pct)}% night
                                        </span>
                                    </Badge>
                                </div>
                            </div>

                            <div className="flex h-40 items-end gap-1 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3">
                                {report.hourly_rhythm.map((h) => {
                                    const pct = Math.max(6, Math.round((h.activity / maxHour) * 100));
                                    const isPeak = h.hour === report.wrapped.signature_hour;
                                    const isHovered = hoveredHour === h.hour;
                                    return (
                                        <button
                                            key={h.hour}
                                            type="button"
                                            onMouseEnter={() => setHoveredHour(h.hour)}
                                            onFocus={() => setHoveredHour(h.hour)}
                                            onMouseLeave={() => setHoveredHour(null)}
                                            aria-label={`${h.label}: ${h.activity} events`}
                                            className="group flex h-full flex-1 cursor-pointer flex-col justify-end focus:outline-none"
                                        >
                                            <div
                                                style={{ height: `${pct}%` }}
                                                className={`w-full rounded-t-md transition-all ${
                                                    isHovered || isPeak
                                                        ? "bg-[var(--accent)] shadow-[0_0_12px_var(--accent)]"
                                                        : h.hour >= 22 || h.hour <= 4
                                                          ? "bg-[var(--status-warn)]/65 group-hover:bg-[var(--status-warn)]"
                                                          : "bg-[var(--accent)]/45 group-hover:bg-[var(--accent)]/80"
                                                }`}
                                            />
                                        </button>
                                    );
                                })}
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                                <span className="font-mono">12 AM · 6 AM · 12 PM · 6 PM · 11 PM</span>
                                {inspectedHour ? (
                                    <span className="font-mono text-[var(--text-primary)]">
                                        <strong className="text-[var(--accent)]">
                                            {inspectedHour.label}
                                        </strong>{" "}
                                        · {fmtNum(inspectedHour.activity)} events · {inspectedHour.detections}{" "}
                                        detections · {inspectedHour.commands} cmds
                                    </span>
                                ) : (
                                    <span>Hover any hour bar for details</span>
                                )}
                            </div>
                        </section>

                        <section className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5 lg:col-span-5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                        <Calendar className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                        Activity Heatmap
                                    </h2>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Daily pulse across {report.active_days} recorded{" "}
                                        {report.active_days === 1 ? "day" : "days"}
                                    </p>
                                </div>
                                {report.busiest_day && (
                                    <Badge tone="ok">Peak: {report.busiest_day.day}</Badge>
                                )}
                            </div>

                            <ActivityHeatmap days={report.days} range={range} />
                        </section>
                    </div>

                    {/* ── Row 2: Security & Cameras + Lighting & Atmosphere ── */}
                    <div className="grid gap-5 lg:grid-cols-2">
                        <section className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                        <Shield className="h-4 w-4 shrink-0 text-[var(--status-warn)]" />
                                        Security &amp; Perimeter
                                    </h2>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Motion events, AI smart detections, and busiest cameras
                                    </p>
                                </div>
                                <Badge tone="warn">{fmtCompact(totalCameraMoments)} total</Badge>
                            </div>

                            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                                {[
                                    { label: "Motion", value: report.security.total_motion },
                                    { label: "Person", value: report.security.person },
                                    { label: "Vehicle", value: report.security.vehicle },
                                    { label: "Package", value: report.security.package },
                                    { label: "Animal", value: report.security.animal },
                                    { label: "Ring", value: report.security.doorbell_rings },
                                ].map((m) => (
                                    <div
                                        key={m.label}
                                        title={fmtNum(m.value)}
                                        className="min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2 py-2 text-center"
                                    >
                                        <div className="truncate font-mono text-sm font-bold tabular-nums sm:text-base">
                                            {fmtCompact(m.value)}
                                        </div>
                                        <div className="truncate text-[10px] text-[var(--text-muted)] sm:text-[10.5px]">
                                            {m.label}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="border-t border-[var(--border-subtle)] pt-3">
                                <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Most Active Cameras
                                </div>
                                <RankedBarList
                                    items={report.security.top_cameras}
                                    emptyText="No camera detections recorded in this range yet."
                                    barColor="var(--status-warn)"
                                />
                            </div>
                        </section>

                        <section className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                        <Lightbulb className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                        Lighting &amp; Atmosphere
                                    </h2>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Room switches, dimmer adjustments, colors, and scenes
                                    </p>
                                </div>
                                <Badge tone="info">
                                    {fmtCompact(
                                        report.lighting.light_events + report.lighting.light_commands,
                                    )}{" "}
                                    shifts
                                </Badge>
                            </div>

                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                {[
                                    { label: "Toggles", value: report.lighting.switch_toggles },
                                    { label: "Dimmers", value: report.lighting.brightness_changes },
                                    { label: "Colors", value: report.lighting.color_changes },
                                    { label: "Scenes", value: report.lighting.scene_activations },
                                ].map((m) => (
                                    <div
                                        key={m.label}
                                        title={fmtNum(m.value)}
                                        className="min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-2 text-center"
                                    >
                                        <div className="truncate font-mono text-sm font-bold tabular-nums sm:text-base">
                                            {fmtCompact(m.value)}
                                        </div>
                                        <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                            {m.label}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="border-t border-[var(--border-subtle)] pt-3">
                                <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Most Controlled Rooms &amp; Lamps
                                </div>
                                <RankedBarList
                                    items={report.lighting.top_lights}
                                    emptyText="No light commands recorded in this range yet."
                                    barColor="var(--accent)"
                                />
                            </div>
                        </section>
                    </div>

                    {/* ── Row 3: Climate & Comfort + Network, Power & Apps ── */}
                    <div className="grid gap-5 lg:grid-cols-2">
                        <section className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                        <Flame className="h-4 w-4 shrink-0 text-[var(--status-ok)]" />
                                        Climate &amp; Comfort
                                    </h2>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Indoor temperature swing, humidity, and HVAC duty cycle
                                    </p>
                                </div>
                                <Badge tone="ok">{fmtCompact(report.climate.climate_events)} readings</Badge>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Average</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--accent)]">
                                        {report.climate.avg_temp_f !== null &&
                                        report.climate.avg_temp_f !== undefined
                                            ? `${report.climate.avg_temp_f.toFixed(1)}°F`
                                            : "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Min / Max</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold">
                                        {report.climate.min_temp_f !== null &&
                                        report.climate.min_temp_f !== undefined &&
                                        report.climate.max_temp_f !== null &&
                                        report.climate.max_temp_f !== undefined
                                            ? `${report.climate.min_temp_f.toFixed(0)}–${report.climate.max_temp_f.toFixed(0)}°`
                                            : "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Avg Target</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold">
                                        {report.climate.avg_target_temp_f !== null &&
                                        report.climate.avg_target_temp_f !== undefined
                                            ? `${report.climate.avg_target_temp_f.toFixed(1)}°F`
                                            : "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Humidity</div>
                                    <div className="mt-0.5 font-mono text-lg font-bold text-[var(--status-ok)]">
                                        {report.climate.avg_humidity_pct !== null &&
                                        report.climate.avg_humidity_pct !== undefined
                                            ? `${Math.round(report.climate.avg_humidity_pct)}%`
                                            : "—"}
                                    </div>
                                </div>
                            </div>

                            <div className="space-y-1.5">
                                <div className="flex justify-between text-xs">
                                    <span className="text-[var(--text-secondary)]">HVAC Duty Cycle</span>
                                    <span className="font-mono text-[var(--text-muted)]">
                                        Heat {heatPct.toFixed(0)}% · Cool {coolPct.toFixed(0)}% · Idle{" "}
                                        {Math.max(0, 100 - heatPct - coolPct).toFixed(0)}%
                                    </span>
                                </div>
                                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                    {heatPct > 0 && (
                                        <div
                                            style={{ width: `${heatPct}%`, backgroundColor: "var(--accent)" }}
                                            className="h-full"
                                        />
                                    )}
                                    {coolPct > 0 && (
                                        <div
                                            style={{ width: `${coolPct}%`, backgroundColor: "#38bdf8" }}
                                            className="h-full"
                                        />
                                    )}
                                </div>
                            </div>
                        </section>

                        <section className="sentinel-surface-card space-y-4 rounded-2xl p-5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                        <Wifi className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                        Network, Power &amp; Launcher
                                    </h2>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Switch PoE draw, connected devices, and top self-hosted apps
                                    </p>
                                </div>
                                <Badge tone="neutral">
                                    {fmtCompact(report.network.network_events)} pings
                                </Badge>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                                <div className="min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">
                                        Avg / Peak PoE
                                    </div>
                                    <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums text-[var(--accent)] sm:text-base">
                                        {report.network.avg_poe_watts !== null &&
                                        report.network.avg_poe_watts !== undefined
                                            ? `${report.network.avg_poe_watts.toFixed(1)}W`
                                            : "—"}
                                        {report.network.peak_poe_watts !== null &&
                                        report.network.peak_poe_watts !== undefined
                                            ? ` / ${report.network.peak_poe_watts.toFixed(0)}W`
                                            : ""}
                                    </div>
                                </div>
                                <div className="min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Est. Energy</div>
                                    <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums sm:text-base">
                                        {report.network.estimated_poe_kwh !== null &&
                                        report.network.estimated_poe_kwh !== undefined
                                            ? `${report.network.estimated_poe_kwh} kWh`
                                            : "—"}
                                    </div>
                                </div>
                                <div className="col-span-2 min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3 sm:col-span-1">
                                    <div className="text-[10.5px] text-[var(--text-muted)]">Guest Passes</div>
                                    <div className="mt-0.5 truncate font-mono text-sm font-bold tabular-nums sm:text-base">
                                        {fmtCompact(report.network.guest_passes_issued)}
                                    </div>
                                </div>
                            </div>

                            <div className="border-t border-[var(--border-subtle)] pt-3">
                                <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Most Launched Apps
                                </div>
                                <RankedBarList
                                    items={report.network.top_apps}
                                    emptyText="Launch apps from your Sentinel home launcher to track favorites."
                                    barColor="var(--status-ok)"
                                />
                            </div>
                        </section>
                    </div>

                    {/* ── Whole-Home Energy, Rack PoE & HVAC Cost/Anomaly Insights ── */}
                    <EnergyInsightsPanel />

                    {/* ── Row 4: Household Leaderboard, Automations & Record Milestones ── */}
                    <div className="grid gap-5 lg:grid-cols-3">
                        <section className="sentinel-surface-card space-y-3 rounded-2xl p-5">
                            <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                <Users className="h-4 w-4 text-[var(--accent)]" />
                                Who Runs the House
                            </h2>
                            <RankedBarList
                                items={report.top_actors}
                                emptyText="No household commands recorded yet."
                            />
                        </section>

                        <section className="sentinel-surface-card space-y-3 rounded-2xl p-5">
                            <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                <Workflow className="h-4 w-4 text-[var(--status-ok)]" />
                                Top Commands &amp; Rules
                            </h2>
                            <RankedBarList
                                items={
                                    report.top_automations.length > 0
                                        ? report.top_automations
                                        : report.top_commands
                                }
                                emptyText="No commands or automation runs yet."
                                barColor="var(--status-ok)"
                            />
                        </section>

                        <section className="sentinel-surface-card space-y-3 rounded-2xl p-5">
                            <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                <Award className="h-4 w-4 text-[var(--status-warn)]" />
                                Records &amp; Milestones
                            </h2>
                            <div className="space-y-2">
                                {[
                                    report.busiest_day,
                                    report.warmest_day,
                                    report.coolest_day,
                                    report.peak_power_day,
                                ]
                                    .filter((d): d is NonNullable<typeof d> => Boolean(d))
                                    .map((rec) => (
                                        <div
                                            key={rec.label}
                                            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-3 py-2 text-xs"
                                        >
                                            <div>
                                                <div className="font-semibold text-[var(--text-primary)]">
                                                    {rec.label}
                                                </div>
                                                <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                    {rec.day}
                                                </div>
                                            </div>
                                            <span className="font-mono font-bold text-[var(--accent)]">
                                                {rec.value} {rec.unit}
                                            </span>
                                        </div>
                                    ))}
                                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-3 py-2 text-xs">
                                    <span className="font-semibold text-[var(--text-primary)]">
                                        Healthy Fleet
                                    </span>
                                    <span className="font-mono font-bold text-[var(--status-ok)]">
                                        {report.healthy_resources} / {report.tracked_resources}
                                    </span>
                                </div>
                            </div>
                        </section>
                    </div>
                </>
            )}

            <HomeWrappedModal
                open={isWrappedModalOpen}
                onClose={() => {
                    setWrappedOpen(false);
                    if (search.wrapped === "1") {
                        void navigate({ to: "/stats", search: { wrapped: undefined }, replace: true });
                    }
                }}
                initialYear={currentYear}
                householdName={householdName}
            />
        </div>
    );
}
