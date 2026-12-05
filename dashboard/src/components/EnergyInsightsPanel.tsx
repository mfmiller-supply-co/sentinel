import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    CheckCircle2,
    DollarSign,
    Flame,
    Info,
    Server,
    SlidersHorizontal,
    Zap,
} from "lucide-react";
import { api, type EnergySettings } from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

export function EnergyInsightsPanel() {
    const qc = useQueryClient();
    const [settingsOpen, setSettingsOpen] = useState(false);

    const { data: energy } = useQuery({
        queryKey: ["energy-insights"],
        queryFn: () => api.getEnergyInsights(),
        refetchInterval: 30_000,
    });

    const [draftRate, setDraftRate] = useState<string>("");
    const [draftHeatKw, setDraftHeatKw] = useState<string>("");
    const [draftCoolKw, setDraftCoolKw] = useState<string>("");
    const [draftOverheadW, setDraftOverheadW] = useState<string>("");

    const saveSettings = useMutation({
        mutationFn: (body: EnergySettings) => api.updateEnergySettings(body),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["energy-insights"] });
            setSettingsOpen(false);
            toast.ok("Utility tariff settings saved");
        },
        onError: () => toast.err("Could not save energy settings"),
    });

    if (!energy) return null;

    const cur = energy.settings.currency || "$";
    const maxDayKwh = Math.max(1, ...energy.daily_series.map((d) => d.total_kwh));

    const openSettings = () => {
        setDraftRate(String(energy.settings.rate_per_kwh));
        setDraftHeatKw(String(energy.settings.hvac_heat_kw));
        setDraftCoolKw(String(energy.settings.hvac_cool_kw));
        setDraftOverheadW(String(energy.settings.always_on_overhead_watts));
        setSettingsOpen((v) => !v);
    };

    const handleSave = () => {
        saveSettings.mutate({
            currency: energy.settings.currency || "$",
            rate_per_kwh: Number(draftRate) || 0.16,
            hvac_heat_kw: Number(draftHeatKw) || 3.5,
            hvac_cool_kw: Number(draftCoolKw) || 3.2,
            always_on_overhead_watts: Math.max(0, Number(draftOverheadW) || 0),
        });
    };

    return (
        <section className="sentinel-surface-card space-y-4 rounded-2xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                        <Zap className="h-4.5 w-4.5" />
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <h2 className="text-[16px] font-bold tracking-tight text-[var(--text-primary)]">
                                Energy, Rack PoE &amp; HVAC Cost Insights
                            </h2>
                            <Badge tone="neutral">
                                {cur}
                                {energy.settings.rate_per_kwh.toFixed(2)}/kWh
                            </Badge>
                        </div>
                        <p className="text-[12px] text-[var(--text-muted)]">
                            Live power draw, projected monthly electricity spend, and 7-day baseline anomaly
                            checks.
                        </p>
                    </div>
                </div>

                <Button size="sm" variant="secondary" onClick={openSettings}>
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Utility Rate</span>
                </Button>
            </div>

            {/* Inline Tariff & Overhead Settings */}
            {settingsOpen && (
                <div className="grid gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/85 p-3.5 text-[12px] sm:grid-cols-2 lg:grid-cols-5">
                    <label className="space-y-1">
                        <span className="font-medium text-[var(--text-secondary)]">Rate ({cur}/kWh)</span>
                        <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={draftRate}
                            onChange={(e) => setDraftRate(e.target.value)}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--text-primary)]"
                        />
                    </label>
                    <label className="space-y-1">
                        <span className="font-medium text-[var(--text-secondary)]">HVAC Heat (kW)</span>
                        <input
                            type="number"
                            step="0.1"
                            min="0.2"
                            value={draftHeatKw}
                            onChange={(e) => setDraftHeatKw(e.target.value)}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--text-primary)]"
                        />
                    </label>
                    <label className="space-y-1">
                        <span className="font-medium text-[var(--text-secondary)]">HVAC Cool (kW)</span>
                        <input
                            type="number"
                            step="0.1"
                            min="0.2"
                            value={draftCoolKw}
                            onChange={(e) => setDraftCoolKw(e.target.value)}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--text-primary)]"
                        />
                    </label>
                    <label className="space-y-1">
                        <span className="font-medium text-[var(--text-secondary)]">
                            Rack/NAS Baseline (W)
                        </span>
                        <input
                            type="number"
                            step="5"
                            min="0"
                            value={draftOverheadW}
                            onChange={(e) => setDraftOverheadW(e.target.value)}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--text-primary)]"
                        />
                    </label>
                    <div className="flex items-end justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            size="sm"
                            variant="primary"
                            disabled={saveSettings.isPending}
                            onClick={handleSave}
                        >
                            Save
                        </Button>
                    </div>
                </div>
            )}

            {/* Headline KPI Strip */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                        <Zap className="h-3.5 w-3.5 text-amber-400" />
                        <span>Live Draw</span>
                    </div>
                    <div className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
                        {Math.round(energy.live.total_live_watts)}W
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {cur}
                        {energy.live.live_cost_per_hour.toFixed(3)}/hr · PoE{" "}
                        {energy.live.rack_poe_watts.toFixed(1)}W
                    </div>
                </div>

                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                        <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
                        <span>Projected / Mo</span>
                    </div>
                    <div className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
                        {cur}
                        {energy.periods.projected_monthly_cost.toFixed(2)}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        ~{energy.periods.projected_monthly_kwh.toFixed(0)} kWh/mo · Today {cur}
                        {energy.periods.today_cost.toFixed(2)}
                    </div>
                </div>

                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                        <Server className="h-3.5 w-3.5 text-sky-400" />
                        <span>Rack PoE (7d Avg)</span>
                    </div>
                    <div className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
                        {energy.periods.rack_poe_avg_watts_7d.toFixed(1)}W
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        ~{cur}
                        {energy.periods.rack_poe_monthly_est_cost.toFixed(2)}/mo continuous
                    </div>
                </div>

                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)] uppercase">
                        <Flame className="h-3.5 w-3.5 text-rose-400" />
                        <span>HVAC Runtime</span>
                    </div>
                    <div className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
                        {energy.periods.hvac_today_hours.toFixed(1)}h
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        7d avg {energy.periods.hvac_7d_avg_hours.toFixed(1)}h/d · ~{cur}
                        {energy.periods.hvac_monthly_est_cost.toFixed(2)}/mo
                    </div>
                </div>
            </div>

            {/* Anomalies + 14-Day Stacked Energy Chart + Device Breakdown */}
            <div className="grid gap-4 lg:grid-cols-12">
                <div className="space-y-2 lg:col-span-5">
                    <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                        Baseline &amp; Anomaly Insights
                    </div>
                    {energy.anomalies.map((anom) => (
                        <div
                            key={anom.title}
                            className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-[12px] ${
                                anom.severity === "warn"
                                    ? "border-amber-500/40 bg-amber-500/10 text-[var(--text-primary)]"
                                    : anom.severity === "info"
                                      ? "border-sky-500/35 bg-sky-500/10 text-[var(--text-primary)]"
                                      : "border-emerald-500/30 bg-emerald-500/8 text-[var(--text-primary)]"
                            }`}
                        >
                            {anom.severity === "warn" ? (
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                            ) : anom.severity === "info" ? (
                                <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                            ) : (
                                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                            )}
                            <div className="min-w-0">
                                <div className="font-semibold">{anom.title}</div>
                                <div className="text-[11.5px] text-[var(--text-secondary)]">
                                    {anom.detail}
                                </div>
                            </div>
                        </div>
                    ))}

                    {energy.live.devices.length > 0 && (
                        <div className="pt-1">
                            <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                Top Live Consumers
                            </div>
                            <div className="space-y-1">
                                {energy.live.devices.slice(0, 5).map((dev) => (
                                    <div
                                        key={`${dev.name}-${dev.category}`}
                                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/60 px-2.5 py-1.5 text-[12px]"
                                    >
                                        <span className="truncate text-[var(--text-primary)]">
                                            {dev.name}
                                        </span>
                                        <span className="shrink-0 font-mono font-semibold text-amber-400">
                                            {dev.watts.toFixed(1)}W
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                {/* 14-day stacked kWh bar chart */}
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5 lg:col-span-7">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                        <span className="font-semibold text-[var(--text-secondary)]">
                            14-Day Estimated kWh (Rack PoE vs HVAC)
                        </span>
                        <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1">
                                <span className="h-2.5 w-2.5 rounded-xs bg-sky-400" />
                                Rack &amp; Always-On
                            </span>
                            <span className="inline-flex items-center gap-1">
                                <span className="h-2.5 w-2.5 rounded-xs bg-amber-400" />
                                HVAC
                            </span>
                        </div>
                    </div>
                    <div className="flex h-36 items-end gap-1.5 pt-2">
                        {energy.daily_series.map((d) => {
                            const basePct = Math.max(2, (d.base_kwh / maxDayKwh) * 100);
                            const hvacPct = (d.hvac_kwh / maxDayKwh) * 100;
                            return (
                                <div
                                    key={d.day}
                                    title={`${d.day}: ${d.total_kwh.toFixed(1)} kWh (${cur}${d.cost.toFixed(2)})`}
                                    className="group flex h-full flex-1 flex-col items-center justify-end gap-1"
                                >
                                    <div className="flex h-full w-full flex-col justify-end overflow-hidden rounded-t-md bg-[var(--bg-subtle)]/40">
                                        {hvacPct > 0 && (
                                            <div
                                                style={{ height: `${Math.min(100, hvacPct)}%` }}
                                                className="w-full bg-amber-400/85 transition-all group-hover:bg-amber-300"
                                            />
                                        )}
                                        <div
                                            style={{ height: `${Math.min(100, basePct)}%` }}
                                            className="w-full bg-sky-400/85 transition-all group-hover:bg-sky-300"
                                        />
                                    </div>
                                    <span className="font-mono text-[9px] text-[var(--text-muted)]">
                                        {d.day.slice(8)}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        </section>
    );
}
