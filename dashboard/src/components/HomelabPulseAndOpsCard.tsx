import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    BatteryCharging,
    BellRing,
    Check,
    CloudSun,
    Copy,
    Database,
    Plug,
    Plus,
    Power,
    RefreshCw,
    Server,
    Settings2,
    ShieldCheck,
    Trash2,
    Zap,
} from "lucide-react";
import {
    systemOpsApi,
    type BackupRestoreDrillReport,
    type BriefingSchedulePref,
    type HomelabPulseConfig,
    type NutUpsTarget,
    type PoeSwitchPortView,
} from "../api/systemOpsApi";
import { toast } from "../store/toastStore";
import { Badge, Button, IosSwitch, Section, formatBytes } from "./ui";

function formatRuntime(secs: number | null): string {
    if (secs === null || !Number.isFinite(secs)) return "—";
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h ${m}m`;
}

function PulseConfigEditor({
    initial,
    saving,
    onSave,
    onClose,
}: {
    initial: HomelabPulseConfig;
    saving: boolean;
    onSave: (cfg: HomelabPulseConfig) => void;
    onClose: () => void;
}) {
    const [kumaUrl, setKumaUrl] = useState(initial.uptime_kuma_base_url ?? "");
    const [kumaSlug, setKumaSlug] = useState(initial.uptime_kuma_slug ?? "");
    const [pveUrl, setPveUrl] = useState(initial.proxmox_url ?? "");
    const [pveLabel, setPveLabel] = useState(initial.proxmox_label ?? "Proxmox VE");
    const [nutTargets, setNutTargets] = useState<NutUpsTarget[]>(initial.nut_targets ?? []);

    const addNutTarget = () => {
        setNutTargets((prev) => [...prev, { label: "Rack UPS", host: "", port: 3493, ups_name: "ups" }]);
    };

    return (
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Uptime Kuma Base URL
                    </span>
                    <input
                        type="url"
                        value={kumaUrl}
                        onChange={(e) => setKumaUrl(e.target.value)}
                        placeholder="http://10.0.0.30:3001"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
                <label className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Status Page Slug
                    </span>
                    <input
                        type="text"
                        value={kumaSlug}
                        onChange={(e) => setKumaSlug(e.target.value)}
                        placeholder="status"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
                <label className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Proxmox / Hypervisor URL
                    </span>
                    <input
                        type="url"
                        value={pveUrl}
                        onChange={(e) => setPveUrl(e.target.value)}
                        placeholder="https://10.0.0.10:8006"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
                <label className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Hypervisor Label
                    </span>
                    <input
                        type="text"
                        value={pveLabel}
                        onChange={(e) => setPveLabel(e.target.value)}
                        placeholder="Proxmox VE"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-3">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        NUT UPS Daemons (TCP 3493)
                    </span>
                    <Button size="sm" variant="ghost" onClick={addNutTarget}>
                        <Plus className="h-3.5 w-3.5" /> Add UPS
                    </Button>
                </div>
                {nutTargets.map((t, idx) => (
                    <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                        <input
                            type="text"
                            value={t.label}
                            onChange={(e) =>
                                setNutTargets((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)),
                                )
                            }
                            placeholder="Label (e.g. Rack UPS)"
                            className="h-8.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-primary)] sm:col-span-3"
                        />
                        <input
                            type="text"
                            value={t.host}
                            onChange={(e) =>
                                setNutTargets((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, host: e.target.value } : x)),
                                )
                            }
                            placeholder="Host / IP"
                            className="h-8.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] sm:col-span-4"
                        />
                        <input
                            type="number"
                            value={t.port}
                            onChange={(e) =>
                                setNutTargets((prev) =>
                                    prev.map((x, i) =>
                                        i === idx ? { ...x, port: Number(e.target.value) || 3493 } : x,
                                    ),
                                )
                            }
                            placeholder="3493"
                            className="h-8.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] sm:col-span-2"
                        />
                        <input
                            type="text"
                            value={t.ups_name}
                            onChange={(e) =>
                                setNutTargets((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, ups_name: e.target.value } : x)),
                                )
                            }
                            placeholder="ups"
                            className="h-8.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] sm:col-span-2"
                        />
                        <button
                            type="button"
                            aria-label="Remove UPS target"
                            onClick={() => setNutTargets((prev) => prev.filter((_, i) => i !== idx))}
                            className="flex h-8.5 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--status-err)] sm:col-span-1"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    </div>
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
                            uptime_kuma_base_url: kumaUrl.trim() || null,
                            uptime_kuma_slug: kumaSlug.trim() || null,
                            proxmox_url: pveUrl.trim() || null,
                            proxmox_label: pveLabel.trim() || null,
                            nut_targets: nutTargets.filter((t) => t.host.trim().length > 0),
                        })
                    }
                >
                    {saving ? "Saving…" : "Save Targets"}
                </Button>
            </div>
        </div>
    );
}

/**
 * Unified Operations Suite on `/system`:
 * 1. Live Homelab & UPS Pulse (Uptime Kuma probes, NUT UPS battery/runtime/load, Proxmox health, UniFi PoE Port Cycle)
 * 2. Verified SQLite Backup Restore Drill (1-click PRAGMA integrity_check on an independent snapshot)
 * 3. Scheduled Morning & Bedtime Push Briefings (`briefing.schedule_v1`)
 * 4. Local PoE Weather Station & Custom Sensor Ingestion (`POST /api/v1/telemetry/weather-station`)
 */
export function HomelabPulseAndOpsCard() {
    const qc = useQueryClient();
    const [configOpen, setConfigOpen] = useState(false);
    const [cyclingKey, setCyclingKey] = useState<string | null>(null);
    const [lastDrill, setLastDrill] = useState<BackupRestoreDrillReport | null>(null);
    const [copiedSnippet, setCopiedSnippet] = useState(false);

    const pulseQuery = useQuery({
        queryKey: ["homelab-pulse"],
        queryFn: systemOpsApi.getHomelabPulse,
        refetchInterval: 30_000,
        staleTime: 15_000,
    });

    const stationsQuery = useQuery({
        queryKey: ["local-weather-stations"],
        queryFn: systemOpsApi.listLocalWeatherStations,
        refetchInterval: 60_000,
    });

    const briefingQuery = useQuery({
        queryKey: ["briefing-schedule"],
        queryFn: systemOpsApi.getBriefingSchedule,
        staleTime: 30_000,
    });

    const savePulseMut = useMutation({
        mutationFn: systemOpsApi.saveHomelabPulseConfig,
        onSuccess: () => {
            setConfigOpen(false);
            toast.ok("Homelab Pulse targets saved");
            void qc.invalidateQueries({ queryKey: ["homelab-pulse"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save targets"),
    });

    const poeCycleMut = useMutation({
        mutationFn: (port: PoeSwitchPortView) =>
            systemOpsApi.powerCyclePoePort({
                switch_resource_id: port.switch_resource_id,
                port_idx: port.port_idx,
            }),
        onSuccess: (res) => {
            toast.ok(res.message);
            void qc.invalidateQueries({ queryKey: ["homelab-pulse"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "PoE power-cycle failed"),
        onSettled: () => setCyclingKey(null),
    });

    const drillMut = useMutation({
        mutationFn: systemOpsApi.runBackupRestoreDrill,
        onSuccess: (rep) => {
            setLastDrill(rep);
            void qc.invalidateQueries({ queryKey: ["system-watchdog"] });
            if (rep.ok) {
                toast.ok(
                    `Restore drill passed (${rep.resources_count} resources verified in ${rep.duration_ms}ms)`,
                );
            } else {
                toast.err(`Restore drill failed: ${rep.integrity}`);
            }
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Restore drill failed"),
    });

    const briefingMut = useMutation({
        mutationFn: systemOpsApi.saveBriefingSchedule,
        onSuccess: () => {
            toast.ok("Scheduled briefing preferences updated");
            void qc.invalidateQueries({ queryKey: ["briefing-schedule"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save briefing schedule"),
    });

    const pulse = pulseQuery.data;
    const stations = stationsQuery.data ?? [];
    const briefing: BriefingSchedulePref = briefingQuery.data ?? {};
    const origin = typeof window !== "undefined" ? window.location.origin : "https://sentinel.example.local";

    const ingestCurlSnippet = `curl -fsS -X POST "${origin}/api/v1/telemetry/weather-station" \\
  -H "Authorization: Bearer <YOUR_SENTINEL_API_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"station_id":"backyard-poe-1","name":"Backyard PoE Station","location":"South Eave","temperature_f":64.2,"humidity_pct":48.5,"pressure_hpa":1016.4,"wind_mph":4.8,"poe_watts":2.1}'`;

    const handleCyclePort = (port: PoeSwitchPortView) => {
        const label = port.port_name ? `${port.port_name} (Port ${port.port_idx})` : `Port ${port.port_idx}`;
        if (
            !window.confirm(
                `Power-cycle PoE ${label} on ${port.switch_name}? The attached device will reboot.`,
            )
        ) {
            return;
        }
        setCyclingKey(`${port.switch_resource_id}:${port.port_idx}`);
        poeCycleMut.mutate(port);
    };

    const updateBriefing = (patch: Partial<BriefingSchedulePref>) => {
        briefingMut.mutate({
            enabled: true,
            morning_enabled: briefing.morning_enabled ?? true,
            morning_hhmm: briefing.morning_hhmm ?? "07:30",
            evening_enabled: briefing.evening_enabled ?? true,
            evening_hhmm: briefing.evening_hhmm ?? "21:30",
            ...briefing,
            ...patch,
        });
    };

    return (
        <div className="space-y-4">
            {/* 1. Live Homelab, Uptime Kuma, NUT UPS & UniFi PoE Port Control */}
            <Section
                title="Homelab, UPS & PoE Pulse"
                subtitle="Live Uptime Kuma probes, NUT UPS telemetry, hypervisor reachability, and guarded 1-click UniFi PoE port power-cycling"
                actions={
                    <div className="flex items-center gap-1.5">
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void pulseQuery.refetch()}
                            disabled={pulseQuery.isFetching}
                        >
                            <RefreshCw
                                className={`h-3.5 w-3.5 ${pulseQuery.isFetching ? "animate-spin" : ""}`}
                            />
                            Refresh
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setConfigOpen((v) => !v)}>
                            <Settings2 className="h-3.5 w-3.5" />
                            Configure
                        </Button>
                    </div>
                }
            >
                <div className="space-y-4">
                    {configOpen && (
                        <PulseConfigEditor
                            key={JSON.stringify(pulse?.config ?? {})}
                            initial={
                                pulse?.config ?? {
                                    uptime_kuma_base_url: null,
                                    uptime_kuma_slug: null,
                                    proxmox_url: null,
                                    proxmox_label: null,
                                    nut_targets: [],
                                }
                            }
                            saving={savePulseMut.isPending}
                            onSave={(cfg) => savePulseMut.mutate(cfg)}
                            onClose={() => setConfigOpen(false)}
                        />
                    )}

                    {/* Top Status Grid: Uptime Kuma + Proxmox + NUT UPS */}
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                        {/* Uptime Kuma */}
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                    <Activity className="h-4 w-4 text-[var(--accent)]" />
                                    Uptime Kuma
                                </span>
                                {pulse?.uptime_kuma.configured ? (
                                    <Badge
                                        tone={
                                            !pulse.uptime_kuma.reachable || pulse.uptime_kuma.down_count > 0
                                                ? "err"
                                                : "ok"
                                        }
                                    >
                                        {pulse.uptime_kuma.reachable
                                            ? `${pulse.uptime_kuma.up_count}/${pulse.uptime_kuma.probes.length} up`
                                            : "Unreachable"}
                                    </Badge>
                                ) : (
                                    <Badge tone="neutral">Not configured</Badge>
                                )}
                            </div>
                            {pulse?.uptime_kuma.error && (
                                <p className="mt-2 text-[11.5px] text-[var(--status-err)]">
                                    {pulse.uptime_kuma.error}
                                </p>
                            )}
                            {pulse?.uptime_kuma.probes && pulse.uptime_kuma.probes.length > 0 && (
                                <div className="mt-2.5 flex flex-wrap gap-1.5">
                                    {pulse.uptime_kuma.probes.map((p) => (
                                        <span
                                            key={p.id}
                                            title={
                                                p.uptime_24h_pct !== null
                                                    ? `24h uptime: ${p.uptime_24h_pct}%`
                                                    : undefined
                                            }
                                            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                                p.status === "up"
                                                    ? "border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] text-[var(--text-primary)]"
                                                    : "border-[var(--status-err)]/40 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                            }`}
                                        >
                                            <span
                                                className={`h-1.5 w-1.5 rounded-full ${
                                                    p.status === "up"
                                                        ? "bg-[var(--status-ok)]"
                                                        : "bg-[var(--status-err)]"
                                                }`}
                                            />
                                            <span>{p.name}</span>
                                            {p.ping_ms !== null && (
                                                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                                    {Math.round(p.ping_ms)}ms
                                                </span>
                                            )}
                                        </span>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Proxmox */}
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                    <Server className="h-4 w-4 text-[var(--accent)]" />
                                    {pulse?.proxmox.label || "Proxmox VE"}
                                </span>
                                {pulse?.proxmox.configured ? (
                                    <Badge tone={pulse.proxmox.reachable ? "ok" : "err"}>
                                        {pulse.proxmox.reachable
                                            ? `Online${pulse.proxmox.latency_ms ? ` · ${pulse.proxmox.latency_ms}ms` : ""}`
                                            : "Offline"}
                                    </Badge>
                                ) : (
                                    <Badge tone="neutral">Not configured</Badge>
                                )}
                            </div>
                            <p className="mt-2 text-[12px] text-[var(--text-muted)]">
                                {pulse?.proxmox.error
                                    ? pulse.proxmox.error
                                    : pulse?.proxmox.configured
                                      ? "Hypervisor web API reachable on local LAN."
                                      : "Add your Proxmox URL in Configure to track hypervisor reachability."}
                            </p>
                        </div>

                        {/* NUT UPS Units */}
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                    <BatteryCharging className="h-4 w-4 text-[var(--accent)]" />
                                    UPS &amp; Power (NUT)
                                </span>
                                <Badge
                                    tone={
                                        !pulse || pulse.ups_units.length === 0
                                            ? "neutral"
                                            : pulse.ups_units.some((u) => u.on_battery || !u.reachable)
                                              ? "warn"
                                              : "ok"
                                    }
                                >
                                    {pulse && pulse.ups_units.length > 0
                                        ? `${pulse.ups_units.filter((u) => u.reachable).length}/${pulse.ups_units.length} online`
                                        : "Ready for NUT"}
                                </Badge>
                            </div>
                            {pulse && pulse.ups_units.length > 0 ? (
                                <div className="mt-2 space-y-2">
                                    {pulse.ups_units.map((u) => (
                                        <div
                                            key={u.target}
                                            className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-2 text-[11.5px]"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="font-semibold text-[var(--text-primary)]">
                                                    {u.label}
                                                </span>
                                                <span
                                                    className={`font-mono text-[10.5px] font-semibold ${
                                                        u.on_battery
                                                            ? "text-[var(--status-warn)]"
                                                            : u.reachable
                                                              ? "text-[var(--status-ok)]"
                                                              : "text-[var(--status-err)]"
                                                    }`}
                                                >
                                                    {u.reachable ? u.status || "OL" : "Offline"}
                                                </span>
                                            </div>
                                            {u.reachable ? (
                                                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                                    {u.battery_charge_pct !== null && (
                                                        <span>Batt {Math.round(u.battery_charge_pct)}%</span>
                                                    )}
                                                    {u.battery_runtime_secs !== null && (
                                                        <span>
                                                            Est {formatRuntime(u.battery_runtime_secs)}
                                                        </span>
                                                    )}
                                                    {u.load_pct !== null && (
                                                        <span>Load {Math.round(u.load_pct)}%</span>
                                                    )}
                                                    {u.input_voltage !== null && (
                                                        <span>{u.input_voltage.toFixed(0)}V</span>
                                                    )}
                                                </div>
                                            ) : (
                                                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                                    {u.error}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <p className="mt-2 text-[12px] text-[var(--text-muted)]">
                                    Plug your UPS into Synology or your NUT host and add it under Configure
                                    for live battery, load, and runtime telemetry.
                                </p>
                            )}
                        </div>
                    </div>

                    {/* UniFi PoE Switch Ports (1-click guarded power-cycle) */}
                    {pulse && pulse.poe_ports.length > 0 && (
                        <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-3">
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                                    <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    UniFi PoE Switch Ports ({pulse.poe_ports.length})
                                </span>
                                <span className="text-[11px] text-[var(--text-muted)]">
                                    Power-cycle stuck PoE cameras or chimes without opening UniFi
                                </span>
                            </div>
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                {pulse.poe_ports.map((port) => {
                                    const key = `${port.switch_resource_id}:${port.port_idx}`;
                                    const busy = cyclingKey === key;
                                    return (
                                        <div
                                            key={key}
                                            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3 py-2"
                                        >
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                    <span
                                                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                                            port.up
                                                                ? "bg-[var(--status-ok)]"
                                                                : "bg-[var(--text-muted)]/50"
                                                        }`}
                                                    />
                                                    <span className="font-mono text-[11.5px] text-[var(--accent)]">
                                                        P{port.port_idx}
                                                    </span>
                                                    <span className="truncate">
                                                        {port.port_name || port.switch_name}
                                                    </span>
                                                </div>
                                                <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                    {port.switch_name}
                                                    {port.poe_power_w !== null && port.poe_power_w > 0
                                                        ? ` · ${port.poe_power_w.toFixed(1)}W`
                                                        : ""}
                                                </div>
                                            </div>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                disabled={busy}
                                                onClick={() => handleCyclePort(port)}
                                                title={`Power-cycle PoE Port ${port.port_idx}`}
                                            >
                                                <Power className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                                <span>{busy ? "Cycling…" : "Cycle"}</span>
                                            </Button>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </Section>

            {/* 2. Verified SQLite Restore Drill & Scheduled Push Briefings */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Section
                    title="Verified Backup Restore Drill"
                    subtitle="Runs an independent online SQLite snapshot + PRAGMA integrity_check & row verification"
                    actions={
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={drillMut.isPending}
                            onClick={() => drillMut.mutate()}
                        >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            {drillMut.isPending ? "Verifying…" : "Run Restore Drill"}
                        </Button>
                    }
                >
                    {lastDrill ? (
                        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5 text-[12.5px]">
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                    <Database className="h-4 w-4 text-[var(--status-ok)]" />
                                    PRAGMA integrity_check: {lastDrill.integrity}
                                </span>
                                <Badge tone={lastDrill.ok ? "ok" : "err"}>
                                    {lastDrill.ok ? "Verified" : "Failed"}
                                </Badge>
                            </div>
                            <div className="flex flex-wrap gap-3 font-mono text-[11.5px] text-[var(--text-muted)]">
                                <span>{formatBytes(lastDrill.snapshot_bytes)}</span>
                                <span>{lastDrill.resources_count} resources</span>
                                <span>{lastDrill.integrations_count} integrations</span>
                                <span>{lastDrill.automations_count} automations</span>
                                <span>{lastDrill.duration_ms}ms</span>
                            </div>
                        </div>
                    ) : (
                        <p className="text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                            Verify that Sentinel&apos;s live SQLite WAL database backs up and restores cleanly
                            without corruption. The drill result also feeds directly into the System Watchdog
                            above.
                        </p>
                    )}
                </Section>

                <Section
                    title="Scheduled Push Briefings"
                    subtitle="Deliver concise morning & bedtime household digests via Web Push"
                >
                    <div className="space-y-3">
                        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2.5">
                            <div className="flex items-center gap-2.5">
                                <BellRing className="h-4 w-4 text-[var(--accent)]" />
                                <div>
                                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                        Daily Briefing Push
                                    </div>
                                    <div className="text-[11.5px] text-[var(--text-muted)]">
                                        Weather, recognized camera sightings, offline gear &amp; maintenance
                                        due
                                    </div>
                                </div>
                            </div>
                            <IosSwitch
                                checked={briefing.enabled === true}
                                disabled={briefingMut.isPending}
                                onChange={(next) => updateBriefing({ enabled: next })}
                                ariaLabel="Toggle scheduled push briefings"
                            />
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                            <label className="space-y-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3 py-2">
                                <span className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>Morning</span>
                                    <input
                                        type="checkbox"
                                        checked={briefing.morning_enabled ?? true}
                                        onChange={(e) =>
                                            updateBriefing({ morning_enabled: e.target.checked })
                                        }
                                    />
                                </span>
                                <input
                                    type="time"
                                    value={briefing.morning_hhmm ?? "07:30"}
                                    onChange={(e) => updateBriefing({ morning_hhmm: e.target.value })}
                                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[12.5px] text-[var(--text-primary)]"
                                />
                            </label>
                            <label className="space-y-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3 py-2">
                                <span className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>Bedtime</span>
                                    <input
                                        type="checkbox"
                                        checked={briefing.evening_enabled ?? true}
                                        onChange={(e) =>
                                            updateBriefing({ evening_enabled: e.target.checked })
                                        }
                                    />
                                </span>
                                <input
                                    type="time"
                                    value={briefing.evening_hhmm ?? "21:30"}
                                    onChange={(e) => updateBriefing({ evening_hhmm: e.target.value })}
                                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[12.5px] text-[var(--text-primary)]"
                                />
                            </label>
                        </div>
                    </div>
                </Section>
            </div>

            {/* 3. Local PoE Weather Stations & Custom Sensor Ingestion */}
            <Section
                title="Local PoE Weather Stations & Custom Sensors"
                subtitle="Zero-cloud local HTTP telemetry ingestion for custom PoE Pelican-case weather stations and ESPHome sensors"
                actions={
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                            void navigator.clipboard.writeText(ingestCurlSnippet).then(() => {
                                setCopiedSnippet(true);
                                toast.ok("Copied local weather station ingest snippet");
                                window.setTimeout(() => setCopiedSnippet(false), 1800);
                            });
                        }}
                    >
                        {copiedSnippet ? (
                            <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                        ) : (
                            <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedSnippet ? "Copied" : "Copy cURL"}
                    </Button>
                }
            >
                <div className="space-y-3">
                    {stations.length > 0 ? (
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            {stations.map((st) => (
                                <div
                                    key={st.station_id}
                                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5"
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                                            <CloudSun className="h-4 w-4 text-[var(--accent)]" />
                                            {st.name}
                                        </span>
                                        <Badge tone="ok">{st.station_id}</Badge>
                                    </div>
                                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                                        {st.temperature_f !== null && st.temperature_f !== undefined && (
                                            <span>{st.temperature_f.toFixed(1)}°F</span>
                                        )}
                                        {st.humidity_pct !== null && st.humidity_pct !== undefined && (
                                            <span>{Math.round(st.humidity_pct)}% RH</span>
                                        )}
                                        {st.pressure_hpa !== null && st.pressure_hpa !== undefined && (
                                            <span>{st.pressure_hpa.toFixed(1)} hPa</span>
                                        )}
                                        {st.wind_mph !== null && st.wind_mph !== undefined && (
                                            <span>Wind {st.wind_mph.toFixed(1)} mph</span>
                                        )}
                                        {st.poe_watts !== null && st.poe_watts !== undefined && (
                                            <span>PoE {st.poe_watts.toFixed(1)}W</span>
                                        )}
                                    </div>
                                    <div className="mt-1.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                        Last seen {new Date(st.last_seen_at).toLocaleString()}
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="flex items-center gap-2.5 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 px-3.5 py-3 text-[12.5px] text-[var(--text-muted)]">
                            <Plug className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <span>
                                No local weather stations have checked in yet. POST JSON readings to{" "}
                                <code className="font-mono text-[var(--text-primary)]">
                                    /api/v1/telemetry/weather-station
                                </code>{" "}
                                using a scoped Sentinel API token.
                            </span>
                        </div>
                    )}

                    <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                        <code>{ingestCurlSnippet}</code>
                    </pre>
                </div>
            </Section>
        </div>
    );
}
