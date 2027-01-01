import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    AppWindow,
    BarChart3,
    BatteryCharging,
    Bell,
    Bookmark,
    Brain,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Cpu,
    Database,
    ExternalLink,
    Home,
    House,
    Lightbulb,
    Loader2,
    Minus,
    Palette,
    Play,
    Plug,
    Plus,
    Power,
    Radar,
    Server,
    ShieldAlert,
    ShieldCheck,
    Sparkles,
    Terminal,
    Thermometer,
    Timer,
    Trash2,
    Tv,
    Users,
    Wifi,
    Workflow,
    X,
    Zap,
} from "lucide-react";
import { api, type AiToolTrace } from "../api/client";
import {
    aiKnowledgeApi,
    type AiRoutine,
    type AiScheduledTimer,
    type RoutineSuggestion,
} from "../api/aiKnowledgeApi";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { HapticTapButton } from "./ui";

function formatMb(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
    if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
    return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function KnowledgeRecallWidget({
    data,
    toolName,
    onOpenMemory,
}: {
    data: Record<string, unknown>;
    toolName: string;
    onOpenMemory?: () => void;
}) {
    const [expanded, setExpanded] = useState(toolName === "semantic_recall");
    const hits = Array.isArray(data.hits) ? (data.hits as Array<Record<string, unknown>>) : [];
    if (hits.length === 0) return null;

    const uniqueSources = Array.from(new Set(hits.map((h) => String(h.source_kind ?? "doc"))));

    return (
        <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] shadow-sm">
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-[var(--bg-canvas)]/50"
            >
                <span className="flex min-w-0 items-center gap-2 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Database className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="truncate">
                        {toolName === "semantic_recall" ? "Semantic Recall" : "Vector Context"} ·{" "}
                        {hits.length} match{hits.length === 1 ? "" : "es"}
                    </span>
                    <span className="hidden truncate text-[11px] font-normal text-[var(--text-muted)] sm:inline">
                        ({uniqueSources.join(", ")})
                    </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                    )}
                </span>
            </button>
            {expanded && (
                <div className="space-y-1.5 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/45 p-2.5">
                    {hits.slice(0, 6).map((h, i) => {
                        const route = typeof h.route === "string" ? h.route : null;
                        const pct = typeof h.relevance_pct === "number" ? h.relevance_pct : null;
                        return (
                            <div
                                key={i}
                                className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2.5 py-2"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex min-w-0 items-center gap-1.5">
                                        <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                            {String(h.source_kind ?? "doc")}
                                        </span>
                                        <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                            {String(h.title ?? "Context")}
                                        </span>
                                        {typeof h.section === "string" && h.section && (
                                            <span className="truncate text-[10.5px] text-[var(--text-muted)]">
                                                › {h.section}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {pct !== null && (
                                            <span className="font-mono text-[10px] font-semibold tabular-nums text-[var(--status-ok)]">
                                                {pct}%
                                            </span>
                                        )}
                                        {route && (
                                            <Link
                                                to={route}
                                                className="text-[10.5px] font-semibold text-[var(--accent)] hover:underline"
                                            >
                                                Open →
                                            </Link>
                                        )}
                                    </div>
                                </div>
                                {typeof h.snippet === "string" && h.snippet && (
                                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                        {h.snippet}
                                    </p>
                                )}
                            </div>
                        );
                    })}
                    {onOpenMemory && (
                        <div className="flex justify-end pt-0.5">
                            <button
                                type="button"
                                onClick={onOpenMemory}
                                className="cursor-pointer text-[11px] font-semibold text-[var(--accent)] hover:underline"
                            >
                                Inspect Vector DB &amp; System Prompt →
                            </button>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

function HomeOverviewWidget({ data }: { data: Record<string, unknown> }) {
    const lightsOn = typeof data.lights_on === "number" ? data.lights_on : 0;
    const camCount = typeof data.camera_count === "number" ? data.camera_count : 0;
    const offline = typeof data.offline_count === "number" ? data.offline_count : 0;
    const total = typeof data.total_resources === "number" ? data.total_resources : 0;
    const thermos = Array.isArray(data.thermostats)
        ? (data.thermostats as Array<Record<string, unknown>>)
        : [];

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Home className="h-4 w-4 text-[var(--accent)]" />
                    <span>Home Overview</span>
                </span>
                <Link
                    to="/"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Dashboard</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Link
                    to="/lights"
                    className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-2.5 py-2 transition hover:border-[var(--accent)]/55"
                >
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Lights On
                    </div>
                    <div className="mt-0.5 font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                        {lightsOn}
                    </div>
                </Link>
                <Link
                    to="/security"
                    className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-2.5 py-2 transition hover:border-[var(--accent)]/55"
                >
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Cameras
                    </div>
                    <div className="mt-0.5 font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                        {camCount}
                    </div>
                </Link>
                <Link
                    to="/climate"
                    className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-2.5 py-2 transition hover:border-[var(--accent)]/55"
                >
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Climate
                    </div>
                    <div className="mt-0.5 font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                        {thermos[0]?.temp_f != null
                            ? `${Math.round(Number(thermos[0].temp_f))}°F`
                            : `${thermos.length}`}
                    </div>
                </Link>
                <Link
                    to="/resources"
                    className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-2.5 py-2 transition hover:border-[var(--accent)]/55"
                >
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Health
                    </div>
                    <div
                        className={`mt-0.5 font-mono text-[13px] font-bold tabular-nums ${
                            offline > 0 ? "text-[var(--status-warn)]" : "text-[var(--status-ok)]"
                        }`}
                    >
                        {offline > 0 ? `${offline} offline` : `${total} online`}
                    </div>
                </Link>
            </div>
        </div>
    );
}

function InteractiveLightStatusWidget({ data }: { data: Record<string, unknown> }) {
    const qc = useQueryClient();
    const lights = Array.isArray(data.lights) ? (data.lights as Array<Record<string, unknown>>) : [];
    const [overrides, setOverrides] = useState<Record<string, boolean>>({});
    const [busyId, setBusyId] = useState<string | null>(null);

    if (lights.length === 0) return null;

    const toggleLight = async (id: string, name: string, nextOn: boolean) => {
        setBusyId(id);
        try {
            await api.executeCommand({
                resource_id: id,
                command_name: "switch.set_state",
                input: { on: nextOn },
            });
            setOverrides((prev) => ({ ...prev, [id]: nextOn }));
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`${nextOn ? "Turned on" : "Turned off"} ${name}`);
        } catch {
            toast.err(`Could not toggle ${name}`);
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Lightbulb className="h-4 w-4 text-[var(--accent)]" />
                    <span>Lights ({lights.length})</span>
                </span>
                <Link
                    to="/lights"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>All Lights</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {lights.slice(0, 8).map((l, idx) => {
                    const id = typeof l.id === "string" ? l.id : "";
                    const name = typeof l.name === "string" ? l.name : "Light";
                    const isOn = id && id in overrides ? overrides[id] : l.on === true;
                    const bri = typeof l.brightness === "number" ? l.brightness : null;
                    return (
                        <div
                            key={id || idx}
                            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-2.5 py-2"
                        >
                            <div className="min-w-0">
                                <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                    {name}
                                </div>
                                <div className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                    {isOn ? (bri !== null ? `On · ${bri}%` : "On") : "Off"}
                                </div>
                            </div>
                            {id && (
                                <button
                                    type="button"
                                    disabled={busyId === id}
                                    onClick={() => void toggleLight(id, name, !isOn)}
                                    className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition active:scale-95 ${
                                        isOn
                                            ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {busyId === id ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                        <Power className="h-3 w-3" />
                                    )}
                                    <span>{isOn ? "On" : "Off"}</span>
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function ScenesWidget({ tool, data }: { tool: string; data: Record<string, unknown> }) {
    const [activating, setActivating] = useState<string | null>(null);
    const scenes = Array.isArray(data.scenes) ? (data.scenes as Array<Record<string, unknown>>) : [];
    const summary = typeof data.summary === "string" ? data.summary : null;

    const handleActivate = async (name: string) => {
        setActivating(name);
        try {
            await api.executeAgentAction("activate_unified_scene", { scene_name: name });
            toast.ok(`Activated scene “${name}”`);
        } catch {
            toast.err(`Could not activate ${name}`);
        } finally {
            setActivating(null);
        }
    };

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Palette className="h-4 w-4 text-[var(--accent)]" />
                    <span>
                        {tool === "set_adaptive_lighting" ? "Circadian Adaptive Lighting" : "Lighting Scenes"}
                    </span>
                </span>
                <Link
                    to="/lights"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Lights</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            {summary && <div className="text-[12px] text-[var(--text-secondary)]">{summary}</div>}
            {scenes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {scenes.slice(0, 10).map((s, idx) => {
                        const name = typeof s.name === "string" ? s.name : `Scene ${idx + 1}`;
                        return (
                            <button
                                key={`${name}-${idx}`}
                                type="button"
                                disabled={activating === name}
                                onClick={() => void handleActivate(name)}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)] active:scale-95 disabled:opacity-50"
                            >
                                {activating === name ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                    <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                                )}
                                <span>{name}</span>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

function ThermostatAdjustWidget({ data }: { data: Record<string, unknown> }) {
    const qc = useQueryClient();
    const id = typeof data.resource_id === "string" ? data.resource_id : null;
    const name =
        typeof data.thermostat === "string"
            ? data.thermostat
            : typeof data.name === "string"
              ? data.name
              : "Thermostat";
    const initialTarget = typeof data.target_temp_f === "number" ? Math.round(data.target_temp_f) : null;
    const [target, setTarget] = useState<number | null>(initialTarget);
    const [busy, setBusy] = useState(false);

    const stepTemp = async (delta: number) => {
        if (target === null) return;
        const next = Math.max(55, Math.min(82, target + delta));
        setBusy(true);
        try {
            if (id) {
                await api.executeCommand({
                    resource_id: id,
                    command_name: "climate.set_temperature",
                    input: { target_temp_f: next },
                });
            } else {
                await api.executeAgentAction("set_thermostat", {
                    thermostat: name,
                    target_temp_f: next,
                });
            }
            setTarget(next);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`${name} set to ${next}°F`);
        } catch {
            toast.err("Could not adjust thermostat");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm">
            <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Thermometer className="h-4.5 w-4.5" />
                </span>
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {name}
                        </span>
                        <Link
                            to="/climate"
                            className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                        >
                            Climate →
                        </Link>
                    </div>
                    <div className="font-mono text-[11.5px] tabular-nums text-[var(--text-muted)]">
                        {target !== null ? `Target ${target}°F` : String(data.summary ?? "Updated")}
                        {typeof data.mode === "string" ? ` · ${data.mode}` : ""}
                    </div>
                </div>
            </div>
            {target !== null && (
                <div className="flex items-center gap-1.5">
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => void stepTemp(-1)}
                        aria-label="Decrease temperature"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 active:scale-95 disabled:opacity-50"
                    >
                        <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[3.2rem] text-center font-mono text-[13.5px] font-bold tabular-nums text-[var(--text-primary)]">
                        {target}°F
                    </span>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => void stepTemp(1)}
                        aria-label="Increase temperature"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 active:scale-95 disabled:opacity-50"
                    >
                        <Plus className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}
        </div>
    );
}

function HomelabPulseWidget({ data }: { data: Record<string, unknown> }) {
    const monitors = Array.isArray(data.uptime_monitors)
        ? (data.uptime_monitors as Array<Record<string, unknown>>)
        : [];
    const upsUnits = Array.isArray(data.ups_units) ? (data.ups_units as Array<Record<string, unknown>>) : [];
    const poePorts = Array.isArray(data.poe_ports) ? (data.poe_ports as Array<Record<string, unknown>>) : [];
    const upCount = monitors.filter((m) => m.up === true).length;

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Server className="h-4 w-4 text-[var(--accent)]" />
                    <span>Homelab & UPS Pulse</span>
                </span>
                <div className="flex items-center gap-2.5 text-[11px] font-semibold">
                    <Link to="/telemetry" className="text-[var(--accent)] hover:underline">
                        Telemetry →
                    </Link>
                    <Link to="/network" className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                        Network
                    </Link>
                </div>
            </div>
            <div className="flex flex-wrap gap-2 font-mono text-[11.5px] tabular-nums">
                {monitors.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-1.5">
                        <Activity className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                        <span>
                            Monitors {upCount}/{monitors.length} UP
                        </span>
                    </span>
                )}
                {upsUnits.map((u, i) => (
                    <span
                        key={i}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-1.5"
                    >
                        <BatteryCharging className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                        <span>
                            {String(u.name ?? "UPS")}{" "}
                            {typeof u.battery_charge_pct === "number"
                                ? `${Math.round(u.battery_charge_pct)}%`
                                : ""}
                            {typeof u.ups_load_pct === "number"
                                ? ` · ${Math.round(u.ups_load_pct)}% load`
                                : ""}
                        </span>
                    </span>
                ))}
                {poePorts.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-1.5">
                        <Zap className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                        <span>{poePorts.length} active PoE ports</span>
                    </span>
                )}
            </div>
        </div>
    );
}

function AutomationsWidget({ data }: { data: Record<string, unknown> }) {
    const qc = useQueryClient();
    const list = Array.isArray(data.automations) ? (data.automations as Array<Record<string, unknown>>) : [];
    const [toggled, setToggled] = useState<Record<string, boolean>>({});
    const [busyId, setBusyId] = useState<string | null>(null);

    const handleToggle = async (id: string, name: string, nextEnabled: boolean) => {
        setBusyId(id);
        try {
            await api.executeAgentAction("toggle_automation", {
                automation_id: id,
                enabled: nextEnabled,
            });
            setToggled((prev) => ({ ...prev, [id]: nextEnabled }));
            void qc.invalidateQueries({ queryKey: ["automations"] });
            toast.ok(`${nextEnabled ? "Enabled" : "Paused"} “${name}”`);
        } catch {
            toast.err(`Could not toggle ${name}`);
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Workflow className="h-4 w-4 text-[var(--accent)]" />
                    <span>Automations{list.length > 0 ? ` (${list.length})` : ""}</span>
                </span>
                <Link
                    to="/automations"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Manage</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            {list.length > 0 ? (
                <div className="space-y-1.5">
                    {list.slice(0, 6).map((a, i) => {
                        const id = typeof a.id === "string" ? a.id : "";
                        const name = typeof a.name === "string" ? a.name : "Automation";
                        const enabled = id && id in toggled ? toggled[id] : a.enabled === true;
                        return (
                            <div
                                key={id || i}
                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-3 py-2"
                            >
                                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                    {name}
                                </span>
                                {id && (
                                    <button
                                        type="button"
                                        disabled={busyId === id}
                                        onClick={() => void handleToggle(id, name, !enabled)}
                                        className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition ${
                                            enabled
                                                ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                                        }`}
                                    >
                                        {busyId === id ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                                        <span>{enabled ? "Active" : "Paused"}</span>
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
            ) : (
                <div className="text-[12px] text-[var(--text-secondary)]">
                    {String(data.summary ?? "Automation status updated")}
                </div>
            )}
        </div>
    );
}

function HouseRegistryWidget({ data }: { data: Record<string, unknown> }) {
    const assets = Array.isArray(data.assets) ? (data.assets as Array<Record<string, unknown>>) : [];
    const tasks = Array.isArray(data.tasks) ? (data.tasks as Array<Record<string, unknown>>) : [];
    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <House className="h-4 w-4 text-[var(--accent)]" />
                    <span>House Registry & Maintenance</span>
                </span>
                <Link
                    to="/house"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Open Registry</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            {assets.length > 0 && (
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {assets.slice(0, 6).map((a, i) => (
                        <div
                            key={i}
                            className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-2.5 py-2"
                        >
                            <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                {String(a.name ?? a.title ?? "Asset")}
                            </div>
                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                {[a.category, a.manufacturer, a.model].filter(Boolean).join(" · ") ||
                                    "Registered"}
                            </div>
                        </div>
                    ))}
                </div>
            )}
            {tasks.length > 0 && (
                <div className="space-y-1">
                    {tasks.slice(0, 4).map((t, i) => (
                        <div
                            key={i}
                            className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-canvas)]/50 px-2.5 py-1.5 text-[11.5px]"
                        >
                            <span className="truncate text-[var(--text-primary)]">
                                {String(t.title ?? t.name ?? "Task")}
                            </span>
                            {typeof t.due_date === "string" && (
                                <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                                    {t.due_date}
                                </span>
                            )}
                        </div>
                    ))}
                </div>
            )}
            {assets.length === 0 && tasks.length === 0 && typeof data.summary === "string" && (
                <div className="text-[12px] text-[var(--text-secondary)]">{data.summary}</div>
            )}
        </div>
    );
}

function SecurityPostureWidget({ data }: { data: Record<string, unknown> }) {
    return (
        <Link
            to="/trust"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm transition hover:border-[var(--accent)]/60"
        >
            <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--status-ok-bg)] text-[var(--status-ok)]">
                    <ShieldCheck className="h-4 w-4" />
                </span>
                <div>
                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Firewall & Trust Posture
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                        {String(data.summary ?? "Reviewed active trust rules and device posture")}
                    </div>
                </div>
            </div>
            <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)]">
                <span>Firewall</span>
                <ExternalLink className="h-3 w-3" />
            </span>
        </Link>
    );
}

function IntegrationsWidget({ tool, data }: { tool: string; data: Record<string, unknown> }) {
    const items = Array.isArray(data.integrations)
        ? (data.integrations as Array<Record<string, unknown>>)
        : Array.isArray(data.devices)
          ? (data.devices as Array<Record<string, unknown>>)
          : [];
    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    {tool === "trigger_discovery_scan" ? (
                        <Radar className="h-4 w-4 text-[var(--accent)]" />
                    ) : (
                        <Plug className="h-4 w-4 text-[var(--accent)]" />
                    )}
                    <span>
                        {tool === "trigger_discovery_scan" ? "LAN Discovery Scan" : "Connected Integrations"}
                    </span>
                </span>
                <Link
                    to="/integrations"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Providers</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            <div className="flex flex-wrap gap-1.5">
                {items.slice(0, 12).map((it, i) => {
                    const name = String(it.name ?? it.provider_key ?? "Device");
                    const ok =
                        it.enabled === true ||
                        String(it.status ?? "").toLowerCase() === "connected" ||
                        it.already_configured === true;
                    return (
                        <span
                            key={i}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                                ok
                                    ? "border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)]/50 text-[var(--text-primary)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-muted)]"
                            }`}
                        >
                            <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                    ok ? "bg-[var(--status-ok)]" : "bg-[var(--text-muted)]"
                                }`}
                            />
                            <span>{name}</span>
                        </span>
                    );
                })}
            </div>
        </div>
    );
}

function HomeKitWidget({ data }: { data: Record<string, unknown> }) {
    const running = data.running === true;
    const paired = data.paired === true;
    const pub = typeof data.published_count === "number" ? data.published_count : 0;
    return (
        <Link
            to="/homekit"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm transition hover:border-[var(--accent)]/60"
        >
            <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Home className="h-4 w-4" />
                </span>
                <div>
                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Apple HomeKit Bridge
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        {running ? "Running" : "Stopped"} · {paired ? "Paired" : "Unpaired"} · {pub} published
                    </div>
                </div>
            </div>
            <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)]">
                <span>HomeKit</span>
                <ExternalLink className="h-3 w-3" />
            </span>
        </Link>
    );
}

function LauncherAppsWidget({ data }: { data: Record<string, unknown> }) {
    const apps = Array.isArray(data.apps)
        ? (data.apps as Array<Record<string, unknown>>)
        : data.app && typeof data.app === "object"
          ? [data.app as Record<string, unknown>]
          : [];
    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <AppWindow className="h-4 w-4 text-[var(--accent)]" />
                    <span>Apps & Bookmarks</span>
                </span>
                <Link
                    to="/apps"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Manage Apps</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            {apps.length > 0 ? (
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {apps.slice(0, 8).map((a, i) => {
                        const url = typeof a.url === "string" ? a.url : "#";
                        return (
                            <a
                                key={i}
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                className="group flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 px-3 py-2 transition hover:border-[var(--accent)]/60"
                            >
                                <div className="min-w-0">
                                    <div className="truncate text-[12px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                        {String(a.name ?? "App")}
                                    </div>
                                    <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                        {url.replace(/^https?:\/\//, "")}
                                    </div>
                                </div>
                                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                            </a>
                        );
                    })}
                </div>
            ) : (
                <div className="text-[12px] text-[var(--text-secondary)]">
                    {String(data.summary ?? "Updated Apps launcher")}
                </div>
            )}
        </div>
    );
}

function VisionSubjectsWidget({ data }: { data: Record<string, unknown> }) {
    const subjects = Array.isArray(data.subjects) ? (data.subjects as Array<Record<string, unknown>>) : [];
    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Users className="h-4 w-4 text-[var(--accent)]" />
                    <span>Visual Memory ({subjects.length})</span>
                </span>
                <Link
                    to="/security"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Cameras</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            <div className="flex flex-wrap gap-1.5">
                {subjects.map((s, i) => (
                    <span
                        key={i}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-1 text-[11.5px]"
                    >
                        <span className="font-semibold text-[var(--text-primary)]">
                            {String(s.name ?? "Subject")}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            {String(s.kind ?? "person")} · {Number(s.sample_count ?? 0)} samples
                        </span>
                    </span>
                ))}
            </div>
        </div>
    );
}

function UptimeProbeWidget({ data }: { data: Record<string, unknown> }) {
    const status = String(data.status ?? "pending").toLowerCase();
    const isUp = status === "up";
    const isDeg = status === "degraded";
    const dotClass = isUp
        ? "bg-[var(--status-ok)]"
        : isDeg
          ? "bg-[var(--status-warn)]"
          : "bg-[var(--status-err)]";
    const toneClass = isUp
        ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/30 text-[var(--status-ok)]"
        : isDeg
          ? "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/35 text-[var(--status-warn)]"
          : "border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/35 text-[var(--status-err)]";

    return (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm">
            <div className="flex min-w-0 items-center gap-2.5">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotClass}`} />
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {String(data.name ?? "Uptime Monitor")}
                        </span>
                        <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${toneClass}`}
                        >
                            {status}
                        </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        {typeof data.latency_ms === "number" && <span>{data.latency_ms}ms</span>}
                        {typeof data.status_code === "number" && <span>HTTP {data.status_code}</span>}
                        {typeof data.tls_days_remaining === "number" && (
                            <span>{data.tls_days_remaining}d TLS</span>
                        )}
                        {typeof data.message === "string" && data.message && (
                            <span className="truncate font-sans text-[11px]">{data.message}</span>
                        )}
                    </div>
                </div>
            </div>
            <Link
                to="/telemetry"
                className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
            >
                <span>Uptime</span>
                <ExternalLink className="h-3 w-3" />
            </Link>
        </div>
    );
}

function InfraLogsWidget({ data }: { data: Record<string, unknown> }) {
    const entries = Array.isArray(data.entries) ? (data.entries as Array<Record<string, unknown>>) : [];
    const errorCount = typeof data.error_count === "number" ? data.error_count : 0;
    const warnCount = typeof data.warn_count === "number" ? data.warn_count : 0;
    const sinceMins = typeof data.since_mins === "number" ? data.since_mins : 60;
    const hosts = Array.isArray(data.hosts) ? (data.hosts as string[]) : [];
    const [expanded, setExpanded] = useState(entries.length > 0 && entries.length <= 8);

    return (
        <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] shadow-sm">
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-[var(--bg-canvas)]/50"
            >
                <div className="flex min-w-0 items-center gap-2">
                    <Terminal className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Infrastructure Logs · {entries.length} line{entries.length === 1 ? "" : "s"}
                    </span>
                    <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                        ({sinceMins}m)
                    </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                    {errorCount > 0 && (
                        <span className="rounded-full bg-[var(--status-err-bg)] px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--status-err)]">
                            {errorCount} err
                        </span>
                    )}
                    {warnCount > 0 && (
                        <span className="rounded-full bg-[var(--status-warn-bg)] px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--status-warn)]">
                            {warnCount} warn
                        </span>
                    )}
                    {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                </div>
            </button>
            {hosts.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/35 px-3.5 py-1.5">
                    {hosts.slice(0, 6).map((h) => (
                        <span
                            key={h}
                            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-secondary)]"
                        >
                            {h}
                        </span>
                    ))}
                </div>
            )}
            {expanded && (
                <div className="max-h-64 space-y-1 overflow-y-auto border-t border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/60 p-2.5 font-mono text-[11px]">
                    {entries.length === 0 ? (
                        <div className="px-1 py-2 text-[var(--text-muted)]">
                            {String(data.summary ?? "No log lines matched this window.")}
                        </div>
                    ) : (
                        entries.slice(0, 25).map((entry, idx) => {
                            const lv = String(entry.level ?? "").toLowerCase();
                            const isErr = lv.includes("err") || lv.includes("crit") || lv.includes("alert");
                            const isWarn = lv.includes("warn");
                            const tsRaw = typeof entry.ts === "string" ? entry.ts : "";
                            const timeLabel = tsRaw
                                ? new Date(tsRaw).toLocaleTimeString([], {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      second: "2-digit",
                                  })
                                : "";
                            return (
                                <div
                                    key={idx}
                                    className="rounded-lg border border-[var(--border-subtle)]/65 bg-[var(--bg-surface)] px-2.5 py-1.5 leading-snug"
                                >
                                    <div className="mb-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                                        {timeLabel && <span className="tabular-nums">{timeLabel}</span>}
                                        {typeof entry.host === "string" && entry.host && (
                                            <span className="font-semibold text-[var(--text-secondary)]">
                                                {entry.host}
                                            </span>
                                        )}
                                        {typeof entry.unit === "string" && entry.unit && (
                                            <span className="truncate text-[var(--accent)]">
                                                {entry.unit}
                                            </span>
                                        )}
                                        {lv && (
                                            <span
                                                className={`uppercase ${
                                                    isErr
                                                        ? "font-semibold text-[var(--status-err)]"
                                                        : isWarn
                                                          ? "font-semibold text-[var(--status-warn)]"
                                                          : "text-[var(--text-muted)]"
                                                }`}
                                            >
                                                {lv}
                                            </span>
                                        )}
                                    </div>
                                    <div className="break-words text-[var(--text-primary)]">
                                        {String(entry.line ?? "")}
                                    </div>
                                </div>
                            );
                        })
                    )}
                </div>
            )}
        </div>
    );
}

function InfraDiagnosisWidget({ data }: { data: Record<string, unknown> }) {
    const score = typeof data.score === "number" ? data.score : 100;
    const overall = String(data.overall ?? "healthy");
    const subsystems = Array.isArray(data.subsystems)
        ? (data.subsystems as Array<Record<string, unknown>>)
        : [];
    const findings = Array.isArray(data.findings) ? (data.findings as Array<Record<string, unknown>>) : [];

    const scoreTone =
        overall === "critical"
            ? "border-[var(--status-err)]/45 bg-[var(--status-err-bg)] text-[var(--status-err)]"
            : overall === "degraded"
              ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
              : "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]";

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11.5px] font-bold tabular-nums ${scoreTone}`}
                    >
                        <span>{score}/100</span>
                    </span>
                    <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        5-Layer Infrastructure Health
                    </span>
                </div>
                <Link
                    to="/telemetry"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Telemetry</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>

            {subsystems.length > 0 && (
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {subsystems.map((s, i) => {
                        const st = String(s.status ?? "ok");
                        const dot =
                            st === "critical"
                                ? "bg-[var(--status-err)]"
                                : st === "warning"
                                  ? "bg-[var(--status-warn)]"
                                  : st === "info" || st === "unknown"
                                    ? "bg-[var(--text-muted)]"
                                    : "bg-[var(--status-ok)]";
                        return (
                            <div
                                key={i}
                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/60 px-2.5 py-2"
                            >
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
                                    <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                        {String(s.name ?? "Layer")}
                                    </span>
                                </span>
                                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                    {String(s.detail ?? "")}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}

            {findings.length > 0 && (
                <div className="space-y-1.5 border-t border-[var(--border-subtle)]/70 pt-2">
                    {findings.slice(0, 6).map((f, i) => {
                        const sev = String(f.severity ?? "warning");
                        return (
                            <div
                                key={i}
                                className={`rounded-xl border px-2.5 py-1.5 text-[11.5px] ${
                                    sev === "critical"
                                        ? "border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/35"
                                        : "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/30"
                                }`}
                            >
                                <div className="font-semibold text-[var(--text-primary)]">
                                    {String(f.title ?? "Finding")}
                                </div>
                                {typeof f.detail === "string" && f.detail && (
                                    <div className="text-[11px] text-[var(--text-secondary)]">{f.detail}</div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

function ProxmoxClusterWidget({ data }: { data: Record<string, unknown> }) {
    const available = data.available === true;
    const workloads = Array.isArray(data.workloads) ? (data.workloads as Array<Record<string, unknown>>) : [];
    const storages = Array.isArray(data.storages) ? (data.storages as Array<Record<string, unknown>>) : [];

    if (!available) {
        return (
            <div className="rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm">
                <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Server className="h-4 w-4 text-[var(--accent)]" />
                    <span>Proxmox VE</span>
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                    {String(data.hint ?? data.summary ?? "Proxmox API token not configured yet.")}
                </p>
            </div>
        );
    }

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Server className="h-4 w-4 text-[var(--accent)]" />
                    <span>
                        Proxmox VE ({Number(data.running_count ?? 0)}/
                        {Number(data.total_workloads ?? workloads.length)} running)
                    </span>
                </span>
                <Link
                    to="/telemetry"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Telemetry</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            {workloads.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {workloads.slice(0, 12).map((w, i) => {
                        const running = w.status === "running";
                        return (
                            <span
                                key={i}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-1 text-[11px]"
                            >
                                <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                        running ? "bg-[var(--status-ok)]" : "bg-[var(--text-muted)]"
                                    }`}
                                />
                                <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                    {String(w.vmid ?? "")}
                                </span>
                                <span className="font-medium text-[var(--text-primary)]">
                                    {String(w.name ?? "workload")}
                                </span>
                                {typeof w.mem_max_gb === "number" && (
                                    <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                        {w.mem_max_gb}G
                                    </span>
                                )}
                            </span>
                        );
                    })}
                </div>
            )}
            {storages.length > 0 && (
                <div className="flex flex-wrap gap-2 border-t border-[var(--border-subtle)]/65 pt-2 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                    {storages.slice(0, 5).map((st, i) => (
                        <span key={i}>
                            {String(st.storage ?? "pool")}:{" "}
                            {typeof st.used_pct === "number" ? `${st.used_pct}%` : "—"}
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}

function TimelineSynthesisWidget({ data }: { data: Record<string, unknown> }) {
    const [catFilter, setCatFilter] = useState<string>("all");
    const events = Array.isArray(data.events) ? (data.events as Array<Record<string, unknown>>) : [];
    const windowLabel = typeof data.window_label === "string" ? data.window_label : "Timeline";
    const summary = typeof data.summary === "string" ? data.summary : "";
    const filtered =
        catFilter === "all" ? events : events.filter((e) => String(e.category ?? "") === catFilter);

    const categories = ["all", "camera", "presence", "device", "infra"];

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Household Timeline · {windowLabel}</span>
                    </div>
                    {summary && <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{summary}</p>}
                </div>
                <div className="flex flex-wrap gap-1">
                    {categories.map((cat) => (
                        <button
                            key={cat}
                            type="button"
                            onClick={() => setCatFilter(cat)}
                            className={`cursor-pointer rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize transition ${
                                catFilter === cat
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {cat}
                        </button>
                    ))}
                </div>
            </div>

            {filtered.length === 0 ? (
                <div className="rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2.5 text-[11.5px] text-[var(--text-muted)]">
                    No matching events in this window.
                </div>
            ) : (
                <div className="max-h-72 divide-y divide-[var(--border-subtle)]/60 overflow-y-auto rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55">
                    {filtered.slice(0, 30).map((ev, idx) => {
                        const tsRaw = typeof ev.timestamp === "string" ? ev.timestamp : "";
                        const timeText = tsRaw
                            ? new Date(tsRaw).toLocaleTimeString([], {
                                  hour: "numeric",
                                  minute: "2-digit",
                              })
                            : "";
                        const thumb =
                            typeof ev.thumbnail_url === "string" && ev.thumbnail_url
                                ? ev.thumbnail_url
                                : null;
                        const cat = String(ev.category ?? "device");
                        return (
                            <div key={idx} className="flex items-start gap-2.5 px-3 py-2">
                                {thumb && (
                                    <img
                                        src={thumb}
                                        alt={String(ev.title ?? "Camera snapshot")}
                                        loading="lazy"
                                        className="h-11 w-16 shrink-0 rounded-lg border border-[var(--border-subtle)] object-cover"
                                    />
                                )}
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                            {String(ev.title ?? "Event")}
                                        </span>
                                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                            {timeText}
                                        </span>
                                    </div>
                                    <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--text-secondary)]">
                                        {String(ev.detail ?? "")}
                                    </p>
                                    <span className="mt-1 inline-block rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[var(--text-muted)]">
                                        {cat}
                                    </span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

function LokiAnomalyWidget({ data }: { data: Record<string, unknown> }) {
    const anomalies = Array.isArray(data.anomalies) ? (data.anomalies as Array<Record<string, unknown>>) : [];
    const topStreams = Array.isArray(data.top_streams)
        ? (data.top_streams as Array<Record<string, unknown>>)
        : [];
    const rows = anomalies.length > 0 ? anomalies : topStreams.slice(0, 6);
    const summary = typeof data.summary === "string" ? data.summary : "Loki log volume check";

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Loki Volume Anomalies</span>
                </span>
                <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                        anomalies.length > 0
                            ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                            : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                    }`}
                >
                    {anomalies.length > 0 ? `${anomalies.length} spike(s)` : "Normal"}
                </span>
            </div>
            <p className="text-[11.5px] text-[var(--text-secondary)]">{summary}</p>
            {rows.length > 0 && (
                <div className="space-y-1.5">
                    {rows.slice(0, 6).map((row, idx) => {
                        const isSpike = row.is_spike === true;
                        const ratio = typeof row.spike_ratio === "number" ? row.spike_ratio : 1;
                        const curr = typeof row.current_15m === "number" ? row.current_15m : 0;
                        const base = typeof row.baseline_15m_avg === "number" ? row.baseline_15m_avg : 0;
                        return (
                            <div
                                key={idx}
                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/65 px-2.5 py-1.5 text-[11.5px]"
                            >
                                <div className="min-w-0">
                                    <div className="truncate font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                                        {String(row.host ?? "host")} /{" "}
                                        {String(row.unit ?? row.job ?? "stream")}
                                    </div>
                                    <div className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                        {Math.round(curr)} lines (15m) · baseline {base.toFixed(1)}
                                    </div>
                                </div>
                                <span
                                    className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10.5px] font-bold tabular-nums ${
                                        isSpike
                                            ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    {ratio.toFixed(1)}×
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

function DraftAutomationRuleWidget({ data }: { data: Record<string, unknown> }) {
    const def = (data.definition ?? {}) as Record<string, unknown>;
    const name = typeof def.name === "string" ? def.name : "Compiled Automation";
    const explanation = typeof data.explanation === "string" ? data.explanation : "";
    const triggers = Array.isArray(def.triggers) ? def.triggers : [];
    const conditions = Array.isArray(def.conditions) ? def.conditions : [];
    const actions = Array.isArray(def.actions) ? def.actions : [];

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Workflow className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Rule Preview: {name}</span>
                </span>
                <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]">
                    &lt;1 ms · $0 LLM
                </span>
            </div>
            {explanation && <p className="text-[11.5px] text-[var(--text-secondary)]">{explanation}</p>}
            <div className="grid grid-cols-3 gap-1.5 text-[10.5px]">
                <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-1.5">
                    <div className="text-[var(--text-muted)]">Triggers</div>
                    <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        {triggers.length}
                    </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-1.5">
                    <div className="text-[var(--text-muted)]">Conditions</div>
                    <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        {conditions.length}
                    </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-1.5">
                    <div className="text-[var(--text-muted)]">Actions</div>
                    <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        {actions.length}
                    </div>
                </div>
            </div>
        </div>
    );
}

function GuardedActionWidget({
    trace,
    messageId,
    traceIndex,
    onApproved,
}: {
    trace: AiToolTrace;
    messageId?: string;
    traceIndex?: number;
    onApproved?: () => void;
}) {
    const qc = useQueryClient();
    const data = trace.result ?? {};
    const isPendingInit = trace.status === "pending_approval" || data.pending_approval === true;
    const [doneResult, setDoneResult] = useState<Record<string, unknown> | null>(
        !isPendingInit && data.ok === true ? data : null,
    );

    const execMut = useMutation({
        mutationFn: () => {
            const toolName = typeof data.tool_name === "string" ? data.tool_name : trace.tool;
            const args = (data.arguments as Record<string, unknown> | undefined) ?? trace.arguments ?? {};
            return api.executeAgentAction(toolName, args, { messageId, traceIndex });
        },
        onSuccess: (res) => {
            if (res.error) {
                toast.err(String(res.error));
                return;
            }
            setDoneResult(res);
            hapticTap("success");
            toast.ok(typeof res.summary === "string" ? res.summary : "Action completed");
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
            void qc.invalidateQueries({ queryKey: ["ai-knowledge-stats"] });
            onApproved?.();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Action failed"),
    });

    const isDone = Boolean(doneResult) || (!isPendingInit && data.ok === true);
    const label =
        (typeof doneResult?.summary === "string" && doneResult.summary) ||
        (typeof data.summary === "string" && data.summary) ||
        trace.summary ||
        trace.tool.replace(/_/g, " ");

    const Icon =
        trace.tool === "run_system_backup"
            ? Database
            : trace.tool === "power_cycle_poe_port"
              ? Zap
              : trace.tool === "control_unifi_infrastructure"
                ? data.action === "toggle_wifi_ssid"
                    ? Wifi
                    : Server
                : trace.tool === "control_proxmox_workload"
                  ? Cpu
                  : trace.tool === "manage_uptime_monitor"
                    ? Activity
                    : trace.tool === "runbook_delete"
                      ? Trash2
                      : trace.tool === "send_household_push"
                        ? Bell
                        : isDone
                          ? CheckCircle2
                          : ShieldAlert;

    return (
        <div
            className={`flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2.5 shadow-sm ${
                isDone
                    ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/35"
                    : "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/35"
            }`}
        >
            <div className="flex min-w-0 items-center gap-2.5">
                <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                        isDone
                            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                            : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                    }`}
                >
                    <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {label}
                    </div>
                    {doneResult && typeof doneResult.snapshot_bytes === "number" && (
                        <div className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                            {formatMb(doneResult.snapshot_bytes)} verified ·{" "}
                            {Number(doneResult.resources_count ?? 0)} resources ·{" "}
                            {Number(doneResult.duration_ms ?? 0)}ms
                        </div>
                    )}
                </div>
            </div>
            {isDone ? (
                <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-semibold text-[var(--status-ok)]">
                    <Check className="h-3.5 w-3.5" />
                    <span>Done</span>
                </span>
            ) : (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="medium"
                    disabled={execMut.isPending}
                    onClick={() => execMut.mutate()}
                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
                >
                    {execMut.isPending ? (
                        <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Running…</span>
                        </>
                    ) : (
                        <>
                            <Check className="h-3.5 w-3.5" />
                            <span>Approve & Run</span>
                        </>
                    )}
                </HapticTapButton>
            )}
        </div>
    );
}

/**
 * Extended interactive widget dispatcher ensuring 100% of Sentinel AI tools
 * render a clean, purposeful interactive card inside chat.
 */
function formatCountdownClock(totalSecs: number): string {
    const s = Math.max(0, Math.floor(totalSecs));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
        return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatLocalClock(iso: string, fallback?: string): string {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return fallback ?? "";
    return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function SingleTimerRow({ initialTimer }: { initialTimer: AiScheduledTimer }) {
    const qc = useQueryClient();
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [busyAction, setBusyAction] = useState<"extend" | "run" | "cancel" | null>(null);

    const { data: liveList } = useQuery({
        queryKey: ["ai-scheduled-timers"],
        queryFn: () => aiKnowledgeApi.listTimers(true),
        staleTime: 8_000,
        refetchInterval: (q) => {
            const found = q.state.data?.timers.find((t) => t.id === initialTimer.id);
            const st = found?.status ?? initialTimer.status;
            return st === "scheduled" || st === "running" ? 10_000 : false;
        },
        retry: false,
    });

    const timer = liveList?.timers.find((t) => t.id === initialTimer.id) ?? initialTimer;
    const isActive = timer.status === "scheduled" || timer.status === "running";
    const fireAtMs = Date.parse(timer.fire_at);
    const remainingSecs =
        isActive && Number.isFinite(fireAtMs) ? Math.max(0, Math.ceil((fireAtMs - nowMs) / 1000)) : 0;
    const progressPct =
        isActive && timer.duration_secs > 0
            ? Math.max(0, Math.min(100, (remainingSecs / timer.duration_secs) * 100))
            : 0;

    useEffect(() => {
        if (!isActive) return;
        const id = window.setInterval(() => {
            const nextNow = Date.now();
            setNowMs(nextNow);
            if (Number.isFinite(fireAtMs) && nextNow >= fireAtMs + 1500) {
                void qc.invalidateQueries({ queryKey: ["ai-scheduled-timers"] });
                void qc.invalidateQueries({ queryKey: ["resources"] });
            }
        }, 1000);
        return () => window.clearInterval(id);
    }, [fireAtMs, isActive, qc]);

    const handleExtend = async () => {
        if (busyAction) return;
        setBusyAction("extend");
        try {
            await aiKnowledgeApi.extendTimer(timer.id, 300);
            hapticTap("light");
            toast.ok("Added 5 minutes");
            await qc.invalidateQueries({ queryKey: ["ai-scheduled-timers"] });
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not extend timer");
        } finally {
            setBusyAction(null);
        }
    };

    const handleRunNow = async () => {
        if (busyAction) return;
        setBusyAction("run");
        try {
            await aiKnowledgeApi.runTimerNow(timer.id);
            hapticTap("success");
            toast.ok(`Ran: ${timer.label}`);
            await qc.invalidateQueries({ queryKey: ["ai-scheduled-timers"] });
            await qc.invalidateQueries({ queryKey: ["resources"] });
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not run timer");
        } finally {
            setBusyAction(null);
        }
    };

    const handleCancel = async () => {
        if (busyAction) return;
        setBusyAction("cancel");
        try {
            await aiKnowledgeApi.cancelTimer(timer.id);
            hapticTap("light");
            toast.ok("Timer cancelled");
            await qc.invalidateQueries({ queryKey: ["ai-scheduled-timers"] });
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not cancel timer");
        } finally {
            setBusyAction(null);
        }
    };

    const isDone = timer.status === "completed";
    const isCancelled = timer.status === "cancelled" || timer.status === "expired";
    const isFailed = timer.status === "failed";
    const fireLabel = formatLocalClock(timer.fire_at, timer.fire_at_local);

    return (
        <div className="sentinel-msg-enter overflow-hidden rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] shadow-xs">
            <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                            isActive
                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                : isDone
                                  ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                  : isFailed
                                    ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        {isDone ? (
                            <CheckCircle2 className="h-4.5 w-4.5" />
                        ) : isCancelled ? (
                            <X className="h-4 w-4" />
                        ) : (
                            <Timer className="h-4.5 w-4.5" />
                        )}
                    </span>
                    <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-semibold leading-tight text-[var(--text-primary)]">
                            {timer.label}
                        </div>
                        <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                            {isActive
                                ? `One-time${fireLabel ? ` · ${fireLabel}` : ""}`
                                : timer.result_summary ||
                                  (isDone ? "Completed" : isCancelled ? "Cancelled" : "Could not complete")}
                        </div>
                    </div>
                </div>

                {isActive ? (
                    <div className="shrink-0 font-mono text-[19px] font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
                        {formatCountdownClock(remainingSecs)}
                    </div>
                ) : (
                    <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            isDone
                                ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : isFailed
                                  ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                  : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        {isDone ? "Done" : isFailed ? "Failed" : "Cancelled"}
                    </span>
                )}
            </div>

            {isActive && (
                <>
                    <div className="h-[2px] w-full bg-[var(--border-subtle)]/55">
                        <div
                            className="h-full bg-[var(--accent)] transition-[width] duration-1000 ease-linear"
                            style={{ width: `${progressPct}%` }}
                        />
                    </div>
                    <div className="flex items-center justify-end gap-1.5 bg-[var(--bg-canvas)]/40 px-3 py-2">
                        <HapticTapButton
                            scrollSafe
                            hapticStyle="light"
                            disabled={busyAction !== null}
                            onClick={() => void handleExtend()}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/55 hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-50"
                        >
                            {busyAction === "extend" ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                                <Plus className="h-3 w-3" />
                            )}
                            <span>5m</span>
                        </HapticTapButton>
                        <HapticTapButton
                            scrollSafe
                            hapticStyle="medium"
                            disabled={busyAction !== null}
                            onClick={() => void handleRunNow()}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/55 hover:text-[var(--accent)] active:scale-95 disabled:opacity-50"
                        >
                            {busyAction === "run" ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                                <Play className="h-2.5 w-2.5 fill-current" />
                            )}
                            <span>Run now</span>
                        </HapticTapButton>
                        <HapticTapButton
                            scrollSafe
                            hapticStyle="light"
                            disabled={busyAction !== null}
                            onClick={() => void handleCancel()}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)]/55 hover:text-[var(--status-err)] active:scale-95 disabled:opacity-50"
                        >
                            {busyAction === "cancel" ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                                <X className="h-3 w-3" />
                            )}
                            <span>Cancel</span>
                        </HapticTapButton>
                    </div>
                </>
            )}
        </div>
    );
}

function ScheduledTimersWidget({ data }: { data: Record<string, unknown> }) {
    const single = data.timer && typeof data.timer === "object" ? (data.timer as AiScheduledTimer) : null;
    const list = Array.isArray(data.timers) ? (data.timers as AiScheduledTimer[]) : [];
    const items = single ? [single] : list;

    if (items.length === 0) {
        return (
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3.5 py-2.5 text-[12px] text-[var(--text-muted)]">
                <Timer className="h-4 w-4 text-[var(--accent)]" />
                <span>No active timers right now.</span>
            </div>
        );
    }

    return (
        <div className="space-y-2">
            {items.map((t) => (
                <SingleTimerRow key={t.id} initialTimer={t} />
            ))}
        </div>
    );
}

/**
 * Persistent compact live-countdown pill docked quietly inside the chat pane
 * whenever ≥1 one-shot timer is scheduled, letting the user extend, run early,
 * or cancel from any conversation.
 */
export function ActiveTimersPillBar() {
    const [expanded, setExpanded] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const { data } = useQuery({
        queryKey: ["ai-timers-active"],
        queryFn: () => aiKnowledgeApi.listTimers(false),
        refetchInterval: 10_000,
    });
    const activeTimers = (data?.timers ?? []).filter((t) => t.status === "scheduled");

    useEffect(() => {
        if (activeTimers.length === 0) return;
        const id = window.setInterval(() => setNowMs(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [activeTimers.length]);

    if (activeTimers.length === 0) return null;

    const soonest = activeTimers[0]!;
    const remainSecs = Math.max(0, Math.ceil((new Date(soonest.fire_at).getTime() - nowMs) / 1000));
    const mm = Math.floor(remainSecs / 60);
    const ss = remainSecs % 60;
    const clock = `${mm}:${String(ss).padStart(2, "0")}`;

    return (
        <div className="mx-auto w-full max-w-3xl px-3 pt-1.5 sm:px-6">
            <div className="rounded-2xl border border-[var(--accent)]/30 bg-[var(--bg-surface)]/90 px-3 py-1.5 shadow-xs">
                <div className="flex items-center justify-between gap-2">
                    <button
                        type="button"
                        onClick={() => {
                            hapticTap("light");
                            setExpanded((v) => !v);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                        <Timer className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                            {soonest.label}
                        </span>
                        <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[var(--accent)]">
                            {clock}
                        </span>
                        {activeTimers.length > 1 && (
                            <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                                +{activeTimers.length - 1} more
                            </span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            hapticTap("light");
                            setExpanded((v) => !v);
                        }}
                        aria-label={expanded ? "Collapse timers" : "Manage active timers"}
                        className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                        )}
                    </button>
                </div>

                <div
                    className="sentinel-collapse"
                    data-open={expanded ? "true" : "false"}
                    aria-hidden={!expanded}
                >
                    <div className="sentinel-collapse-inner">
                        <div className="mt-2 space-y-2 border-t border-[var(--border-subtle)]/60 pt-2">
                            {activeTimers.map((t) => (
                                <SingleTimerRow key={t.id} initialTimer={t} />
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

function RoutineCardWidget({ data }: { data: Record<string, unknown> }) {
    const qc = useQueryClient();
    const single = data.routine && typeof data.routine === "object" ? (data.routine as AiRoutine) : null;
    const list = Array.isArray(data.routines) ? (data.routines as AiRoutine[]) : [];
    const routines = single ? [single] : list;
    const [runningId, setRunningId] = useState<string | null>(null);

    const handleRun = async (r: AiRoutine) => {
        setRunningId(r.id);
        try {
            hapticTap("medium");
            const res = await aiKnowledgeApi.runRoutine(r.id);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["ai-timers-active"] });
            toast.ok(typeof res.summary === "string" ? res.summary : `Ran routine "${r.name}"`);
        } catch {
            toast.err(`Could not run routine "${r.name}"`);
        } finally {
            setRunningId(null);
        }
    };

    if (routines.length === 0) {
        return (
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3.5 py-2.5 text-[12px] text-[var(--text-muted)]">
                <Workflow className="h-4 w-4 text-[var(--accent)]" />
                <span>No saved household routines yet.</span>
            </div>
        );
    }

    return (
        <div className="space-y-2">
            {routines.map((r) => (
                <div
                    key={r.id}
                    className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm"
                >
                    <div className="flex items-center justify-between gap-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Workflow className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                                <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                    {r.name}
                                </div>
                                <div className="truncate text-[11px] text-[var(--text-muted)]">
                                    {r.description ||
                                        `${r.steps.length} step${r.steps.length === 1 ? "" : "s"}`}
                                    {r.run_count > 0 ? ` · Ran ${r.run_count}×` : ""}
                                </div>
                            </div>
                        </div>
                        <HapticTapButton
                            scrollSafe
                            hapticStyle="medium"
                            disabled={runningId === r.id}
                            onClick={() => void handleRun(r)}
                            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
                        >
                            {runningId === r.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                                <Play className="h-3 w-3 fill-current" />
                            )}
                            <span>Run</span>
                        </HapticTapButton>
                    </div>
                    {r.steps.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)]/55 pt-2">
                            {r.steps.map((st, si) => {
                                const delayLabel =
                                    st.delay_seconds >= 60
                                        ? `+${Math.round(st.delay_seconds / 60)}m`
                                        : st.delay_seconds > 0
                                          ? `+${st.delay_seconds}s`
                                          : "Now";
                                return (
                                    <span
                                        key={`${r.id}-st-${si}`}
                                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
                                    >
                                        <span className="font-mono text-[10px] font-semibold text-[var(--accent)]">
                                            {delayLabel}
                                        </span>
                                        <span className="truncate">
                                            {st.label || st.tool.replace(/_/g, " ")}
                                        </span>
                                    </span>
                                );
                            })}
                        </div>
                    )}
                </div>
            ))}
        </div>
    );
}

function toneCssVar(tone?: string): string {
    switch (tone) {
        case "ok":
            return "var(--status-ok)";
        case "warn":
            return "var(--status-warn)";
        case "err":
            return "var(--status-err)";
        case "info":
            return "var(--status-info)";
        default:
            return "var(--accent)";
    }
}

const CHART_PALETTE = [
    "var(--accent)",
    "var(--status-info)",
    "var(--status-ok)",
    "var(--status-warn)",
    "var(--status-err)",
];

function InlineChartWidget({ data }: { data: Record<string, unknown> }) {
    const title = typeof data.title === "string" ? data.title : "Chart";
    const subtitle = typeof data.subtitle === "string" ? data.subtitle : null;
    const chartType = data.chart_type === "bar" || data.chart_type === "area" ? data.chart_type : "line";
    const unit = typeof data.unit === "string" ? data.unit : "";
    const labels = Array.isArray(data.labels) ? data.labels.map(String) : [];
    const series = Array.isArray(data.series)
        ? (data.series as Array<{ name?: string; tone?: string; values?: number[] }>).filter(
              (s) => Array.isArray(s.values) && s.values.length > 0,
          )
        : [];
    const [activeIdx, setActiveIdx] = useState<number | null>(null);

    if (series.length === 0) return null;

    const pointCount = Math.max(labels.length, ...series.map((s) => (s.values ? s.values.length : 0)));
    const allVals = series.flatMap((s) => s.values ?? []).filter((n) => Number.isFinite(n));
    const minVal = Math.min(0, ...allVals);
    const maxVal = Math.max(1, ...allVals);
    const span = Math.max(0.0001, maxVal - minVal);

    const W = 520;
    const H = 168;
    const padL = 36;
    const padR = 14;
    const padT = 12;
    const padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xAt = (i: number) => (pointCount <= 1 ? padL + plotW / 2 : padL + (i / (pointCount - 1)) * plotW);
    const yAt = (v: number) => padT + plotH - ((v - minVal) / span) * plotH;

    const hoveredIdx = activeIdx !== null ? Math.min(activeIdx, pointCount - 1) : null;

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                        <BarChart3 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        <span className="truncate">{title}</span>
                    </div>
                    {subtitle && <div className="text-[11px] text-[var(--text-muted)]">{subtitle}</div>}
                </div>
                {hoveredIdx !== null && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] tabular-nums">
                        <span className="font-semibold text-[var(--text-primary)]">
                            {labels[hoveredIdx] ?? `#${hoveredIdx + 1}`}
                        </span>
                        {series.map((s, si) => {
                            const val = s.values?.[hoveredIdx];
                            if (typeof val !== "number") return null;
                            const stroke = s.tone
                                ? toneCssVar(s.tone)
                                : CHART_PALETTE[si % CHART_PALETTE.length];
                            return (
                                <span
                                    key={si}
                                    className="inline-flex items-center gap-1 font-mono text-[var(--text-secondary)]"
                                >
                                    <span
                                        className="h-1.5 w-1.5 rounded-full"
                                        style={{ backgroundColor: stroke }}
                                    />
                                    {Number.isInteger(val) ? val : val.toFixed(1)}
                                    {unit}
                                </span>
                            );
                        })}
                    </div>
                )}
            </div>

            <div className="w-full overflow-x-auto">
                <svg
                    viewBox={`0 0 ${W} ${H}`}
                    className="h-44 w-full min-w-[260px] select-none"
                    onMouseLeave={() => setActiveIdx(null)}
                >
                    {[0, 0.5, 1].map((t, gi) => {
                        const y = padT + plotH * (1 - t);
                        const tickVal = minVal + span * t;
                        return (
                            <g key={gi}>
                                <line
                                    x1={padL}
                                    x2={W - padR}
                                    y1={y}
                                    y2={y}
                                    stroke="var(--border-subtle)"
                                    strokeDasharray={gi === 0 ? undefined : "3 3"}
                                    strokeWidth="1"
                                />
                                <text
                                    x={padL - 6}
                                    y={y + 3}
                                    textAnchor="end"
                                    fontSize="9.5"
                                    fill="var(--text-muted)"
                                    className="font-mono"
                                >
                                    {Math.abs(tickVal) >= 100
                                        ? Math.round(tickVal)
                                        : Number.isInteger(tickVal)
                                          ? tickVal
                                          : tickVal.toFixed(1)}
                                </text>
                            </g>
                        );
                    })}

                    {chartType === "bar" ? (
                        series.map((s, si) => {
                            const vals = s.values ?? [];
                            const color = s.tone
                                ? toneCssVar(s.tone)
                                : CHART_PALETTE[si % CHART_PALETTE.length];
                            const groupW = plotW / Math.max(1, pointCount);
                            const barW = Math.max(
                                4,
                                Math.min(26, (groupW * 0.72) / Math.max(1, series.length)),
                            );
                            return vals.map((v, vi) => {
                                const x =
                                    padL + vi * groupW + (groupW - barW * series.length) / 2 + si * barW;
                                const y = yAt(v);
                                const h = Math.max(1.5, padT + plotH - y);
                                return (
                                    <rect
                                        key={`${si}-${vi}`}
                                        x={x}
                                        y={y}
                                        width={Math.max(2, barW - 2)}
                                        height={h}
                                        rx={3}
                                        fill={color}
                                        fillOpacity={hoveredIdx === vi ? 1 : 0.82}
                                        onMouseEnter={() => setActiveIdx(vi)}
                                        onClick={() => setActiveIdx(vi)}
                                    />
                                );
                            });
                        })
                    ) : (
                        <>
                            {series.map((s, si) => {
                                const vals = s.values ?? [];
                                const color = s.tone
                                    ? toneCssVar(s.tone)
                                    : CHART_PALETTE[si % CHART_PALETTE.length];
                                const pts = vals
                                    .map((v, vi) => `${xAt(vi).toFixed(1)},${yAt(v).toFixed(1)}`)
                                    .join(" ");
                                const areaPts =
                                    vals.length > 1
                                        ? `${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${pts} ${xAt(vals.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`
                                        : "";
                                return (
                                    <g key={si}>
                                        {chartType === "area" && areaPts && (
                                            <polygon points={areaPts} fill={color} fillOpacity="0.14" />
                                        )}
                                        <polyline
                                            fill="none"
                                            stroke={color}
                                            strokeWidth="2.2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            points={pts}
                                        />
                                        {vals.map((v, vi) => (
                                            <circle
                                                key={vi}
                                                cx={xAt(vi)}
                                                cy={yAt(v)}
                                                r={hoveredIdx === vi ? 4.2 : 2.3}
                                                fill={color}
                                            />
                                        ))}
                                    </g>
                                );
                            })}
                            {hoveredIdx !== null && (
                                <line
                                    x1={xAt(hoveredIdx)}
                                    x2={xAt(hoveredIdx)}
                                    y1={padT}
                                    y2={padT + plotH}
                                    stroke="var(--border-strong)"
                                    strokeDasharray="2 2"
                                    strokeWidth="1"
                                />
                            )}
                            {Array.from({ length: pointCount }).map((_, vi) => {
                                const sliceW = plotW / Math.max(1, pointCount);
                                const x = pointCount <= 1 ? padL : Math.max(padL, xAt(vi) - sliceW / 2);
                                return (
                                    <rect
                                        key={`hit-${vi}`}
                                        x={x}
                                        y={padT}
                                        width={sliceW}
                                        height={plotH}
                                        fill="transparent"
                                        onMouseEnter={() => setActiveIdx(vi)}
                                        onClick={() => setActiveIdx(vi)}
                                    />
                                );
                            })}
                        </>
                    )}

                    {/* X-axis labels (first, middle, last) */}
                    {labels.length > 0 &&
                        Array.from(new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1])).map(
                            (li) => (
                                <text
                                    key={`xl-${li}`}
                                    x={
                                        chartType === "bar"
                                            ? padL + (li + 0.5) * (plotW / Math.max(1, pointCount))
                                            : xAt(li)
                                    }
                                    y={H - 5}
                                    textAnchor={
                                        li === 0 ? "start" : li === labels.length - 1 ? "end" : "middle"
                                    }
                                    fontSize="9.5"
                                    fill="var(--text-muted)"
                                    className="font-mono"
                                >
                                    {labels[li]}
                                </text>
                            ),
                        )}
                </svg>
            </div>

            {series.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)]/55 pt-2">
                    {series.map((s, si) => {
                        const color = s.tone ? toneCssVar(s.tone) : CHART_PALETTE[si % CHART_PALETTE.length];
                        const latest = s.values?.[s.values.length - 1];
                        return (
                            <span
                                key={si}
                                className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]"
                            >
                                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
                                <span className="font-medium">{s.name ?? `Series ${si + 1}`}</span>
                                {typeof latest === "number" && (
                                    <span className="font-mono tabular-nums text-[var(--text-muted)]">
                                        {Number.isInteger(latest) ? latest : latest.toFixed(1)}
                                        {unit}
                                    </span>
                                )}
                            </span>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

export function LiveTaskPlanCard({
    title,
    steps,
}: {
    title: string;
    steps: Array<{ label: string; status: string }>;
}) {
    if (steps.length === 0) return null;
    const doneCnt = steps.filter((s) => s.status === "done").length;

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/85 bg-[var(--bg-surface)]/95 p-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Workflow className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span className="truncate">{title}</span>
                </span>
                <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--accent)]">
                    {doneCnt}/{steps.length}
                </span>
            </div>
            <div className="space-y-1">
                {steps.map((st, idx) => {
                    const isDone = st.status === "done";
                    const isRunning = st.status === "in_progress";
                    const isSkipped = st.status === "skipped";
                    return (
                        <div key={`${idx}-${st.label}`} className="flex items-center gap-2 text-[12px]">
                            {isDone ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                            ) : isRunning ? (
                                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                            ) : (
                                <span className="h-3 w-3 shrink-0 rounded-full border border-[var(--border-strong)]" />
                            )}
                            <span
                                className={`truncate ${
                                    isDone
                                        ? "text-[var(--text-secondary)]"
                                        : isRunning
                                          ? "font-medium text-[var(--text-primary)]"
                                          : isSkipped
                                            ? "line-through text-[var(--text-muted)]"
                                            : "text-[var(--text-muted)]"
                                }`}
                            >
                                {st.label}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

/**
 * Real-time live event strip inside `/assistant`, listening to Sentinel's WebSocket
 * domain events so alerts, doorbell rings, uptime flips, and fired timers appear
 * quietly with 1-tap "Ask Sentinel".
 */
export function AssistantLivePulseBar({ onInvestigate }: { onInvestigate: (prompt: string) => void }) {
    const qc = useQueryClient();
    const [pulse, setPulse] = useState<{
        id: string;
        label: string;
        prompt: string;
        tone: "warn" | "ok" | "info";
    } | null>(null);

    useEffect(() => {
        const formatSmartLabel = (raw: string): string | null => {
            const norm = raw.trim().toLowerCase();
            if (norm === "person") return "Person spotted";
            if (norm === "package") return "Package spotted";
            if (norm === "vehicle") return "Vehicle spotted";
            if (norm === "animal") return "Animal spotted";
            if (norm === "face") return "Face recognized";
            if (norm === "license_plate" || norm === "licenseplate") return "License plate spotted";
            return null;
        };

        const resolveResourceName = (resourceId?: string): string => {
            if (!resourceId) return "";
            const cached = qc.getQueryData<Array<{ id?: string; name?: string; label?: string }>>([
                "resources",
            ]);
            if (!Array.isArray(cached)) return "";
            const match = cached.find((r) => r.id === resourceId);
            if (!match) return "";
            return (match.name || match.label || "").trim();
        };

        const handler = (ev: Event) => {
            const detail = (
                ev as CustomEvent<{
                    id?: string;
                    event_type?: string;
                    resource_id?: string;
                    payload?: Record<string, unknown>;
                }>
            ).detail;
            if (!detail || !detail.event_type) return;
            const et = detail.event_type;
            const p = detail.payload ?? {};
            const name =
                (typeof p.camera_name === "string" && p.camera_name.trim()) ||
                (typeof p.name === "string" && p.name.trim()) ||
                (typeof p.label === "string" && p.label.trim()) ||
                resolveResourceName(detail.resource_id);
            if (et === "uptime.monitor.down") {
                setPulse({
                    id: detail.id ?? String(Date.now()),
                    label: `Service down: ${name || "Uptime monitor"}`,
                    prompt: `Investigate why ${name || "the uptime monitor"} just went down using telemetry and Loki logs.`,
                    tone: "warn",
                });
            } else if (et === "uptime.monitor.recovered") {
                setPulse({
                    id: detail.id ?? String(Date.now()),
                    label: `Recovered: ${name || "Service back online"}`,
                    prompt: `Summarize the brief outage and recovery for ${name || "the uptime monitor"}.`,
                    tone: "ok",
                });
            } else if (et === "doorbell.ring") {
                setPulse({
                    id: detail.id ?? String(Date.now()),
                    label: name ? `Doorbell ring · ${name}` : "Doorbell ring detected",
                    prompt: "Check the front door camera live and tell me who is at the door.",
                    tone: "info",
                });
            } else if (et === "smart.detected") {
                const rawDet =
                    (typeof p.smart_type === "string" && p.smart_type) ||
                    (typeof p.detection_type === "string" && p.detection_type) ||
                    (typeof p.object_type === "string" && p.object_type) ||
                    "";
                const heading = formatSmartLabel(rawDet);
                if (!heading) return;
                setPulse({
                    id: detail.id ?? String(Date.now()),
                    label: name ? `${heading} · ${name}` : heading,
                    prompt: `Check the latest ${name || "camera"} ${rawDet.toLowerCase()} detection and summarize what happened.`,
                    tone: "info",
                });
            } else if (et === "ai.timer.fired") {
                setPulse({
                    id: detail.id ?? String(Date.now()),
                    label: `Timer completed: ${name || "Scheduled action"}`,
                    prompt: "List my recent completed and active timers.",
                    tone: "ok",
                });
            } else if (et === "ai.triage.created") {
                setPulse({
                    id: detail.id ?? String(Date.now()),
                    label: `New autonomous triage brief${name ? `: ${name}` : ""}`,
                    prompt: "Summarize the latest autonomous triage brief and recommend next steps.",
                    tone: "warn",
                });
            }
        };
        window.addEventListener("sentinel:live-event", handler);
        return () => window.removeEventListener("sentinel:live-event", handler);
    }, [qc]);

    // Auto-clear non-critical live pulses after 25s so stale detections never linger
    useEffect(() => {
        if (!pulse || pulse.tone === "warn") return;
        const timer = window.setTimeout(() => setPulse(null), 25_000);
        return () => window.clearTimeout(timer);
    }, [pulse]);

    if (!pulse) return null;

    const dotClass =
        pulse.tone === "warn"
            ? "bg-[var(--status-warn)]"
            : pulse.tone === "ok"
              ? "bg-[var(--status-ok)]"
              : "bg-[var(--accent)]";

    return (
        <div className="mx-auto w-full max-w-3xl px-3 pt-1.5 sm:px-6">
            <div className="sentinel-msg-enter flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] shadow-xs">
                <div className="flex min-w-0 items-center gap-2">
                    <span className={`h-2 w-2 shrink-0 animate-pulse rounded-full ${dotClass}`} />
                    <span className="truncate font-medium text-[var(--text-primary)]">{pulse.label}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => {
                            hapticTap("light");
                            const prompt = pulse.prompt;
                            setPulse(null);
                            onInvestigate(prompt);
                        }}
                        className="cursor-pointer rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)] transition hover:brightness-110 active:scale-95"
                    >
                        Ask Sentinel
                    </button>
                    <button
                        type="button"
                        onClick={() => setPulse(null)}
                        aria-label="Dismiss live event"
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-3 w-3" />
                    </button>
                </div>
            </div>
        </div>
    );
}

/**
 * Surfaces deterministic $0 detected household patterns as 1-tap "Save as Routine" cards.
 */
export function RoutineSuggestionsStrip() {
    const qc = useQueryClient();
    const [dismissedIds, setDismissedIds] = useState<string[]>([]);
    const [savingId, setSavingId] = useState<string | null>(null);
    const { data } = useQuery({
        queryKey: ["ai-routine-suggestions"],
        queryFn: () => aiKnowledgeApi.listRoutineSuggestions(),
        staleTime: 120_000,
        retry: false,
    });

    const visible = (data?.suggestions ?? []).filter((s) => !dismissedIds.includes(s.id));
    if (visible.length === 0) return null;

    const handleSave = async (sug: RoutineSuggestion) => {
        setSavingId(sug.id);
        try {
            hapticTap("medium");
            await aiKnowledgeApi.saveRoutine({
                name: sug.suggested_name,
                description: `${sug.time_window} · ${sug.reason}`,
                steps: sug.steps,
            });
            setDismissedIds((prev) => [...prev, sug.id]);
            void qc.invalidateQueries({ queryKey: ["ai-routine-suggestions"] });
            toast.ok(`Saved routine "${sug.suggested_name}"`);
        } catch {
            toast.err("Could not save routine");
        } finally {
            setSavingId(null);
        }
    };

    return (
        <div className="space-y-1.5 text-left">
            <div className="flex items-center gap-1.5 px-1 text-[10.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                <span>Detected Pattern · 1-Tap Routine</span>
            </div>
            {visible.slice(0, 2).map((sug) => (
                <div
                    key={sug.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--accent)]/30 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-xs"
                >
                    <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {sug.suggested_name}
                        </div>
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                            {sug.reason} · {sug.time_window}
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        <button
                            type="button"
                            disabled={savingId === sug.id}
                            onClick={() => void handleSave(sug)}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 text-[11px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
                        >
                            {savingId === sug.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                                <Plus className="h-3 w-3" />
                            )}
                            <span>Save Routine</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setDismissedIds((prev) => [...prev, sug.id])}
                            aria-label="Dismiss suggestion"
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                        >
                            <X className="h-3 w-3" />
                        </button>
                    </div>
                </div>
            ))}
        </div>
    );
}

function SentinelTvWidget({ data }: { data: Record<string, unknown> }) {
    const rooms = Array.isArray(data.rooms) ? (data.rooms as Array<Record<string, unknown>>) : [];
    const singleRoom: Array<Record<string, unknown>> =
        typeof data.room_slug === "string"
            ? [
                  {
                      room_slug: data.room_slug,
                      display_name: data.room_slug.replace(/-/g, " "),
                      status: data.ok ? "online" : "unknown",
                      active_state: typeof data.action === "string" ? data.action : "live",
                  },
              ]
            : [];
    const items = rooms.length > 0 ? rooms : singleRoom;
    const [busySlug, setBusySlug] = useState<string | null>(null);

    const runTvAction = async (roomSlug: string, action: string, label: string) => {
        setBusySlug(`${roomSlug}:${action}`);
        try {
            hapticTap("light");
            await api.executeAgentAction("control_tv_intermission", {
                room: roomSlug,
                action,
            });
            toast.ok(label);
        } catch {
            toast.err(`Could not run ${label}`);
        } finally {
            setBusySlug(null);
        }
    };

    if (items.length === 0) return null;

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Tv className="h-4 w-4 text-[var(--accent)]" />
                    <span>Sentinel TV</span>
                </span>
                <Link
                    to="/tv"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>TV Console</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            <div className="space-y-2">
                {items.map((rm, idx) => {
                    const slug = String(rm.room_slug ?? `room-${idx}`);
                    const name = String(rm.display_name ?? slug);
                    const state = String(rm.active_state ?? "idle");
                    const status = String(rm.status ?? "offline");
                    const prog =
                        rm.detected_program && typeof rm.detected_program === "object"
                            ? (rm.detected_program as Record<string, unknown>)
                            : null;
                    const progTitle =
                        prog && typeof prog.title === "string" && prog.title ? prog.title : null;
                    const inIntermission = state.toLowerCase().includes("intermission");

                    return (
                        <div
                            key={slug}
                            className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/60 px-3 py-2.5"
                        >
                            <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                        className={`h-2 w-2 rounded-full ${
                                            status === "online"
                                                ? "bg-[var(--status-ok)]"
                                                : "bg-[var(--text-muted)]"
                                        }`}
                                    />
                                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        {name}
                                    </span>
                                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium capitalize text-[var(--text-secondary)]">
                                        {state.replace(/_/g, " ")}
                                    </span>
                                </div>
                                {progTitle && (
                                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                                        {progTitle}
                                    </div>
                                )}
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={busySlug !== null}
                                    onClick={() =>
                                        void runTvAction(
                                            slug,
                                            inIntermission ? "return_to_tv" : "force_intermission",
                                            inIntermission
                                                ? `Returned ${name} to TV`
                                                : `Switched ${name} to Intermission`,
                                        )
                                    }
                                    className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)]/50 active:scale-95 disabled:opacity-50"
                                >
                                    {inIntermission ? "Return to TV" : "Intermission"}
                                </button>
                                <button
                                    type="button"
                                    disabled={busySlug !== null}
                                    onClick={() => void runTvAction(slug, "snooze", `Snoozed ${name} for 2h`)}
                                    className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-50"
                                >
                                    Snooze 2h
                                </button>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

export function renderExtendedToolWidget(
    tr: AiToolTrace,
    idx: number,
    onOpenMemory: () => void,
    onApproved?: () => void,
    messageId?: string,
): React.ReactNode | null {
    const r = tr.result;
    if (!r || tr.status === "error") return null;

    if (
        tr.status === "pending_approval" ||
        r.pending_approval === true ||
        tr.tool === "run_system_backup" ||
        tr.tool === "power_cycle_poe_port" ||
        tr.tool === "control_unifi_infrastructure" ||
        tr.tool === "control_proxmox_workload" ||
        tr.tool === "manage_uptime_monitor" ||
        tr.tool === "save_upload_to_runbook" ||
        tr.tool === "runbook_delete"
    ) {
        return (
            <GuardedActionWidget
                key={`guard-${idx}`}
                trace={tr}
                messageId={messageId}
                traceIndex={idx}
                onApproved={onApproved}
            />
        );
    }

    switch (tr.tool) {
        case "get_home_overview":
            return <HomeOverviewWidget key={`ov-${idx}`} data={r} />;
        case "get_light_status":
            return <InteractiveLightStatusWidget key={`ls-${idx}`} data={r} />;
        case "list_unified_scenes":
        case "activate_unified_scene":
        case "activate_hue_scene":
        case "create_unified_scene":
        case "set_adaptive_lighting":
            return <ScenesWidget key={`sc-${idx}`} tool={tr.tool} data={r} />;
        case "set_thermostat":
            return <ThermostatAdjustWidget key={`th-${idx}`} data={r} />;
        case "get_homelab_pulse":
            return <HomelabPulseWidget key={`hp-${idx}`} data={r} />;
        case "list_automations":
        case "toggle_automation":
        case "create_automation_recipe":
        case "dry_run_automation":
            return <AutomationsWidget key={`auto-${idx}`} data={r} />;
        case "search_house_registry":
        case "log_house_maintenance":
            return <HouseRegistryWidget key={`hr-${idx}`} data={r} />;
        case "get_security_posture":
            return <SecurityPostureWidget key={`sp-${idx}`} data={r} />;
        case "list_integrations":
        case "trigger_discovery_scan":
            return <IntegrationsWidget key={`int-${idx}`} tool={tr.tool} data={r} />;
        case "get_homekit_status":
            return <HomeKitWidget key={`hk-${idx}`} data={r} />;
        case "list_launcher_apps":
        case "manage_launcher_app":
            return <LauncherAppsWidget key={`apps-${idx}`} data={r} />;
        case "list_vision_subjects":
            return <VisionSubjectsWidget key={`vis-${idx}`} data={r} />;
        case "save_upload_to_house_registry": {
            const route = typeof r.route === "string" ? r.route : "/house";
            return (
                <Link
                    key={`hreg-up-${idx}`}
                    to={route as never}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/25 px-3.5 py-2.5 shadow-sm transition hover:border-[var(--accent)]/60"
                >
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--status-ok-bg)] text-[var(--status-ok)]">
                            <House className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                            <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                {String(r.summary ?? "Saved to House Registry")}
                            </div>
                            <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                {String(r.filename ?? "")}
                                {typeof r.asset_name === "string" && r.asset_name ? ` · ${r.asset_name}` : ""}
                            </div>
                        </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)]">
                        <span>View</span>
                        <ExternalLink className="h-3 w-3" />
                    </span>
                </Link>
            );
        }
        case "diagnose_infrastructure":
            return <InfraDiagnosisWidget key={`diag-${idx}`} data={r} />;
        case "proxmox_cluster_status":
            return <ProxmoxClusterWidget key={`pve-${idx}`} data={r} />;
        case "test_uptime_monitor":
            return <UptimeProbeWidget key={`uprobe-${idx}`} data={r} />;
        case "query_infra_logs":
        case "query_loki_logs":
            return <InfraLogsWidget key={`logs-${idx}`} data={r} />;
        case "loki_log_volume_anomalies":
            return <LokiAnomalyWidget key={`loki-anom-${idx}`} data={r} />;
        case "correlate_household_timeline":
            return <TimelineSynthesisWidget key={`tl-${idx}`} data={r} />;
        case "draft_automation_rule":
            return <DraftAutomationRuleWidget key={`draft-rule-${idx}`} data={r} />;
        case "get_uptime_status": {
            const up = typeof r.up === "number" ? r.up : 0;
            const tot = typeof r.total === "number" ? r.total : 0;
            const down = typeof r.down === "number" ? r.down : 0;
            const deg = typeof r.degraded === "number" ? r.degraded : 0;
            const monitors = Array.isArray(r.monitors) ? (r.monitors as Array<Record<string, unknown>>) : [];
            return (
                <div
                    key={`upt-${idx}`}
                    className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                            <Activity
                                className={`h-4 w-4 ${
                                    down > 0
                                        ? "text-[var(--status-err)]"
                                        : deg > 0
                                          ? "text-[var(--status-warn)]"
                                          : "text-[var(--status-ok)]"
                                }`}
                            />
                            <span>
                                Uptime Monitors ({up}/{tot} UP)
                            </span>
                        </span>
                        <div className="flex items-center gap-2.5 text-[11px] font-semibold">
                            <Link to="/telemetry" className="text-[var(--accent)] hover:underline">
                                Telemetry →
                            </Link>
                            <a
                                href="/status"
                                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                Status Board
                            </a>
                        </div>
                    </div>
                    {monitors.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {monitors.slice(0, 12).map((m, mi) => {
                                const st = String(m.status ?? "pending");
                                const dot =
                                    st === "up"
                                        ? "bg-[var(--status-ok)]"
                                        : st === "degraded"
                                          ? "bg-[var(--status-warn)]"
                                          : st === "down"
                                            ? "bg-[var(--status-err)]"
                                            : "bg-[var(--text-muted)]";
                                return (
                                    <span
                                        key={mi}
                                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-1 text-[11px]"
                                    >
                                        <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
                                        <span className="font-medium text-[var(--text-primary)]">
                                            {String(m.name ?? "Monitor")}
                                        </span>
                                        {typeof m.latency_ms === "number" && (
                                            <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                                {m.latency_ms}ms
                                            </span>
                                        )}
                                    </span>
                                );
                            })}
                        </div>
                    )}
                </div>
            );
        }
        case "knowledge_recall":
            // Background auto-RAG runs silently without cluttering everyday replies with a technical database card
            return null;
        case "semantic_recall":
            return (
                <KnowledgeRecallWidget
                    key={`krec-${idx}`}
                    data={r}
                    toolName={tr.tool}
                    onOpenMemory={onOpenMemory}
                />
            );
        case "get_home_stats":
            return (
                <Link
                    key={`stats-${idx}`}
                    to="/stats"
                    className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm transition hover:border-[var(--accent)]/60"
                >
                    <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <BarChart3 className="h-4 w-4 text-[var(--accent)]" />
                        <span>{String(r.summary ?? "Home Stats & Runtime")}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)]">
                        <span>Stats</span>
                        <ExternalLink className="h-3 w-3" />
                    </span>
                </Link>
            );
        case "send_doorbell_message":
        case "snooze_camera_alerts":
        case "create_camera_bookmark":
        case "list_camera_bookmarks":
            return (
                <Link
                    key={`cam-act-${idx}`}
                    to="/security"
                    className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm transition hover:border-[var(--accent)]/60"
                >
                    <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Bookmark className="h-4 w-4 text-[var(--accent)]" />
                        <span>{String(r.summary ?? tr.summary ?? "Camera action completed")}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)]">
                        <span>Cameras</span>
                        <ExternalLink className="h-3 w-3" />
                    </span>
                </Link>
            );
        case "list_memories":
        case "list_memory_modules":
        case "toggle_or_sync_memory_module":
            return (
                <button
                    key={`mems-${idx}`}
                    type="button"
                    onClick={onOpenMemory}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 text-left shadow-sm transition hover:border-[var(--accent)]/60"
                >
                    <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Brain className="h-4 w-4 text-[var(--accent)]" />
                        <span>{String(r.summary ?? tr.summary ?? "Sentinel Memory")}</span>
                    </span>
                    <span className="text-[11.5px] font-semibold text-[var(--accent)]">Manage →</span>
                </button>
            );
        case "schedule_timer":
        case "list_timers":
        case "cancel_timer":
            return <ScheduledTimersWidget key={`timer-${idx}`} data={r} />;
        case "save_routine":
        case "list_routines":
        case "run_routine":
        case "delete_routine":
            return <RoutineCardWidget key={`routine-${idx}`} data={r} />;
        case "get_tv_status":
        case "control_tv_intermission":
        case "set_tv_profile":
            return <SentinelTvWidget key={`tv-${idx}`} data={r} />;
        case "render_chart":
            return <InlineChartWidget key={`chart-${idx}`} data={r} />;
        case "update_task_plan": {
            const title = typeof r.title === "string" ? r.title : "Working Plan";
            const steps = Array.isArray(r.steps) ? (r.steps as Array<{ label: string; status: string }>) : [];
            return <LiveTaskPlanCard key={`plan-${idx}`} title={title} steps={steps} />;
        }
        case "clip_url_to_reader":
        case "send_household_push":
        case "create_guest_wifi_pass":
        case "control_device_display":
        case "list_linked_devices":
        case "add_family_member":
        case "assign_device_to_member":
            return (
                <div
                    key={`gen-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm"
                >
                    <span className="inline-flex items-center gap-2 text-[12.5px] font-medium text-[var(--text-primary)]">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-ok)]" />
                        <span>{String(r.summary ?? tr.summary ?? tr.tool.replace(/_/g, " "))}</span>
                    </span>
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                </div>
            );
        default:
            return null;
    }
}
