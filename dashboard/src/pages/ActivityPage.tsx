import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Activity,
    KeyRound,
    Lightbulb,
    LogIn,
    LogOut,
    Search,
    ShieldAlert,
    Sparkles,
    Terminal,
    Thermometer,
    User,
    UserPlus,
    Users,
    Workflow,
} from "lucide-react";
import { api, sentinelQueries, type AuditRecord, type CommandExecution, type Resource } from "../api/client";
import { VirtualList } from "../components/VirtualList";
import { Badge, Button, PageHeader, Section, healthTone } from "../components/ui";

function asObj(v: unknown): Record<string, unknown> {
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function describeAuditRecord(
    rec: AuditRecord,
    resourceById: Map<string, Resource>,
): {
    headline: string;
    subtext: string;
    icon: "auth" | "light" | "climate" | "scene" | "auto" | "user" | "cmd";
} {
    const detail = asObj(rec.detail);
    const input = asObj(detail.input);
    const resId = typeof detail.resource_id === "string" ? detail.resource_id : null;
    const res = resId ? resourceById.get(resId) : undefined;
    const resName =
        (typeof detail.resource_name === "string" && detail.resource_name) ||
        res?.name ||
        (rec.target_id ? `${rec.target_type} ${rec.target_id.slice(0, 8)}` : rec.target_type);

    switch (rec.action) {
        case "auth.login":
            return { headline: "Signed in to Sentinel", subtext: "Dashboard session started", icon: "auth" };
        case "auth.login_failed":
            return {
                headline: "Failed sign-in attempt",
                subtext:
                    typeof detail.reason === "string"
                        ? detail.reason.replaceAll("_", " ")
                        : "invalid credentials",
                icon: "auth",
            };
        case "auth.logout":
            return { headline: "Signed out", subtext: "Session ended", icon: "auth" };
        case "user.created":
            return {
                headline: `Created household user "${String(detail.username ?? "")}"`,
                subtext: "Account management",
                icon: "user",
            };
        case "user.password_updated":
            return {
                headline: `Updated password for "${String(detail.username ?? "")}"`,
                subtext: "Account security",
                icon: "user",
            };
        case "user.deleted":
            return {
                headline: `Removed household user "${String(detail.username ?? "")}"`,
                subtext: "Account management",
                icon: "user",
            };
        case "switch.set_state": {
            const on = input.on === true;
            return {
                headline: `Turned ${resName} ${on ? "On" : "Off"}`,
                subtext: rec.action,
                icon: "light",
            };
        }
        case "light.set_brightness": {
            const b = typeof input.brightness === "number" ? input.brightness : null;
            return {
                headline: b !== null ? `Dimmed ${resName} to ${b}%` : `Adjusted ${resName} brightness`,
                subtext: rec.action,
                icon: "light",
            };
        }
        case "light.set_color_temp": {
            const k = typeof input.color_temp_k === "number" ? input.color_temp_k : null;
            return {
                headline: k !== null ? `Set ${resName} white temp to ${k}K` : `Set ${resName} white temp`,
                subtext: rec.action,
                icon: "light",
            };
        }
        case "light.set_color":
            return {
                headline: `Changed ${resName} color`,
                subtext: typeof input.hue === "number" ? `Hue ${Math.round(input.hue)}°` : rec.action,
                icon: "light",
            };
        case "scene.activate": {
            const sceneId = typeof input.scene_id === "string" ? input.scene_id : null;
            const scenes =
                res && typeof res.state === "object" && res.state !== null
                    ? ((res.state as Record<string, unknown>).scenes as
                          | Array<{ id: string; name: string }>
                          | undefined)
                    : undefined;
            const scName = sceneId ? scenes?.find((s) => s.id === sceneId)?.name : undefined;
            return {
                headline: scName
                    ? `Activated "${scName}" on ${resName}`
                    : `Activated Hue scene on ${resName}`,
                subtext: rec.action,
                icon: "scene",
            };
        }
        case "climate.set_target_temperature": {
            const tf = typeof input.target_temp_f === "number" ? input.target_temp_f : null;
            const heat = typeof input.heat_setpoint_f === "number" ? input.heat_setpoint_f : null;
            const cool = typeof input.cool_setpoint_f === "number" ? input.cool_setpoint_f : null;
            const targetDesc =
                tf !== null
                    ? `${tf}°F`
                    : heat !== null
                      ? `heat ${heat}°F`
                      : cool !== null
                        ? `cool ${cool}°F`
                        : "target";
            return {
                headline: `Set ${resName} to ${targetDesc}`,
                subtext: rec.action,
                icon: "climate",
            };
        }
        case "climate.set_mode":
            return {
                headline: `Switched ${resName} mode to ${String(input.mode ?? "").toUpperCase()}`,
                subtext: rec.action,
                icon: "climate",
            };
        case "automation.save":
            return {
                headline: `Saved automation "${String(detail.name ?? "Flow")}"`,
                subtext: detail.enabled === false ? "Saved paused" : "Saved active",
                icon: "auto",
            };
        case "automation.delete":
            return {
                headline: "Deleted automation",
                subtext: rec.target_id ?? "",
                icon: "auto",
            };
        case "automation.trigger":
            return {
                headline: "Manually ran automation flow",
                subtext: rec.action,
                icon: "auto",
            };
        default:
            return {
                headline: `${rec.action} · ${resName}`,
                subtext: `${rec.target_type} · ${rec.transport}`,
                icon: "cmd",
            };
    }
}

function describeCommand(cmd: CommandExecution, resourceById: Map<string, Resource>): string {
    const res = cmd.resource_id ? resourceById.get(cmd.resource_id) : undefined;
    const inp = asObj(cmd.input_redacted);
    const target = res?.name ?? (cmd.resource_id ? cmd.resource_id.slice(0, 8) : "System");
    if (cmd.command_name === "switch.set_state") {
        return `Turned ${target} ${inp.on === true ? "On" : "Off"}`;
    }
    if (cmd.command_name === "light.set_brightness" && typeof inp.brightness === "number") {
        return `Set ${target} to ${inp.brightness}%`;
    }
    if (cmd.command_name === "climate.set_target_temperature" && typeof inp.target_temp_f === "number") {
        return `Set ${target} to ${inp.target_temp_f}°F`;
    }
    if (cmd.command_name === "climate.set_mode" && typeof inp.mode === "string") {
        return `Set ${target} mode → ${inp.mode.toUpperCase()}`;
    }
    return `${cmd.command_name} → ${target}`;
}

function ActionIcon({ kind, action }: { kind: string; action: string }) {
    if (action === "auth.login") return <LogIn className="h-4 w-4 text-[var(--status-ok)]" />;
    if (action === "auth.logout") return <LogOut className="h-4 w-4 text-[var(--text-muted)]" />;
    if (action === "auth.login_failed") return <ShieldAlert className="h-4 w-4 text-[var(--status-err)]" />;
    if (action === "user.created") return <UserPlus className="h-4 w-4 text-[var(--accent)]" />;
    if (action === "user.password_updated") return <KeyRound className="h-4 w-4 text-[var(--status-warn)]" />;
    if (kind === "light") return <Lightbulb className="h-4 w-4 text-[var(--status-warn)]" />;
    if (kind === "climate") return <Thermometer className="h-4 w-4 text-[var(--accent)]" />;
    if (kind === "scene") return <Sparkles className="h-4 w-4 text-[var(--accent)]" />;
    if (kind === "auto") return <Workflow className="h-4 w-4 text-[var(--accent)]" />;
    if (kind === "user") return <Users className="h-4 w-4 text-[var(--accent)]" />;
    return <Terminal className="h-4 w-4 text-[var(--text-muted)]" />;
}

export function ActivityPage() {
    const [tab, setTab] = useState<"user_activity" | "commands" | "events" | "audit">("user_activity");
    const [selectedActor, setSelectedActor] = useState<string>("all");
    const [searchFilter, setSearchFilter] = useState("");

    const { data: users = [] } = useQuery({
        queryKey: ["users"],
        queryFn: api.listUsers,
    });
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: events = [] } = useQuery({
        queryKey: ["events"],
        queryFn: () => api.listEvents({ limit: 150 }),
    });
    const { data: executions = [] } = useQuery({
        queryKey: ["command-executions"],
        queryFn: () => api.listCommandExecutions(120),
    });
    const { data: audit = [] } = useQuery({
        queryKey: ["audit"],
        queryFn: () => api.listAudit(200),
    });

    const resourceById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);
    const q = searchFilter.trim().toLowerCase();

    // Build distinct actor chips from household accounts + audit/command actors
    const actorChips = useMemo(() => {
        const actorCounts = new Map<string, number>();
        for (const u of users) actorCounts.set(u.username, 0);
        for (const a of audit) {
            actorCounts.set(a.actor_label, (actorCounts.get(a.actor_label) ?? 0) + 1);
        }
        return [...actorCounts.entries()].sort((a, b) => b[1] - a[1]);
    }, [users, audit]);

    const filteredAudit = useMemo(
        () =>
            audit.filter((rec) => {
                if (selectedActor !== "all" && rec.actor_label !== selectedActor) return false;
                if (!q) return true;
                const desc = describeAuditRecord(rec, resourceById);
                return (
                    rec.actor_label.toLowerCase().includes(q) ||
                    rec.action.toLowerCase().includes(q) ||
                    desc.headline.toLowerCase().includes(q) ||
                    rec.correlation_id.toLowerCase().includes(q)
                );
            }),
        [audit, selectedActor, q, resourceById],
    );

    const filteredCommands = useMemo(
        () =>
            executions.filter((cmd) => {
                if (selectedActor !== "all" && cmd.actor_label !== selectedActor) return false;
                if (!q) return true;
                const desc = describeCommand(cmd, resourceById);
                return (
                    cmd.actor_label.toLowerCase().includes(q) ||
                    cmd.command_name.toLowerCase().includes(q) ||
                    desc.toLowerCase().includes(q) ||
                    cmd.correlation_id.toLowerCase().includes(q)
                );
            }),
        [executions, selectedActor, q, resourceById],
    );

    const filteredEvents = useMemo(
        () =>
            events.filter(
                (e) =>
                    !q ||
                    e.event_type.toLowerCase().includes(q) ||
                    e.source.toLowerCase().includes(q) ||
                    (e.correlation_id ?? "").toLowerCase().includes(q),
            ),
        [events, q],
    );

    return (
        <div className="w-full space-y-5 pb-8">
            <PageHeader
                title="Activity Log"
                description="Recent actions, alerts, and automations across your home."
                actions={
                    <Link to="/system">
                        <Button size="sm" variant="secondary">
                            <Users className="h-3.5 w-3.5" /> Household ({users.length})
                        </Button>
                    </Link>
                }
            />

            {/* Per-User Filter Strip */}
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5">
                <button
                    type="button"
                    onClick={() => setSelectedActor("all")}
                    className={`inline-flex min-h-[44px] sm:min-h-0 sm:h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition ${
                        selectedActor === "all"
                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    <Activity className="h-3.5 w-3.5" />
                    Everyone ({audit.length})
                </button>
                {actorChips.map(([label, count]) => (
                    <button
                        key={label}
                        type="button"
                        onClick={() => setSelectedActor(label)}
                        className={`inline-flex min-h-[44px] sm:min-h-0 sm:h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition ${
                            selectedActor === label
                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <User className="h-3 w-3" />
                        <span>{label}</span>
                        <span className="font-mono text-[10.5px] opacity-75">{count}</span>
                    </button>
                ))}
            </div>

            <Section
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                value={searchFilter}
                                onChange={(e) => setSearchFilter(e.target.value)}
                                placeholder="Search user, device, or action..."
                                className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-2.5 pl-8 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                            />
                        </div>
                        {(
                            [
                                { id: "user_activity", label: `Activity (${filteredAudit.length})` },
                                { id: "commands", label: `Commands (${filteredCommands.length})` },
                                { id: "events", label: `Events (${events.length})` },
                                { id: "audit", label: "Raw Log" },
                            ] as const
                        ).map((t) => (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setTab(t.id)}
                                className={`min-h-[44px] sm:min-h-0 sm:h-8 cursor-pointer rounded-lg px-2.5 text-xs font-semibold transition ${
                                    tab === t.id
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {t.label}
                            </button>
                        ))}
                    </div>
                }
            >
                {tab === "user_activity" &&
                    (filteredAudit.length === 0 ? (
                        <p className="py-8 text-center text-xs text-[var(--text-muted)]">
                            No matching user activity yet.
                        </p>
                    ) : (
                        <VirtualList
                            items={filteredAudit}
                            estimateSize={60}
                            getItemKey={(rec) => rec.id}
                            itemClassName="border-b border-[var(--border-subtle)] last:border-b-0"
                            renderItem={(rec) => {
                                const desc = describeAuditRecord(rec, resourceById);
                                return (
                                    <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                                        <div className="flex min-w-0 items-center gap-3">
                                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                                                <ActionIcon kind={desc.icon} action={rec.action} />
                                            </div>
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
                                                        {rec.actor_label}
                                                    </span>
                                                    <span className="font-medium text-[var(--text-primary)]">
                                                        {desc.headline}
                                                    </span>
                                                </div>
                                                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                                    {desc.subtext} · via {rec.transport}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex shrink-0 items-center gap-2">
                                            <Badge tone={rec.outcome === "succeeded" ? "ok" : "err"}>
                                                {rec.outcome}
                                            </Badge>
                                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                {new Date(rec.created_at).toLocaleString([], {
                                                    month: "short",
                                                    day: "numeric",
                                                    hour: "numeric",
                                                    minute: "2-digit",
                                                    second: "2-digit",
                                                })}
                                            </span>
                                        </div>
                                    </div>
                                );
                            }}
                        />
                    ))}

                {tab === "commands" && (
                    <VirtualList
                        items={filteredCommands}
                        estimateSize={46}
                        getItemKey={(cmd) => cmd.id}
                        itemClassName="border-b border-[var(--border-subtle)] last:border-b-0"
                        renderItem={(cmd) => (
                            <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
                                        {cmd.actor_label}
                                    </span>
                                    <span className="font-medium text-[var(--text-primary)]">
                                        {describeCommand(cmd, resourceById)}
                                    </span>
                                    <span className="text-[var(--text-muted)]">({cmd.transport})</span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <Badge
                                        tone={healthTone(
                                            cmd.status === "confirmed" || cmd.status === "succeeded"
                                                ? "healthy"
                                                : cmd.status,
                                        )}
                                    >
                                        {cmd.status}
                                    </Badge>
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                        {new Date(cmd.created_at).toLocaleTimeString()}
                                    </span>
                                </div>
                            </div>
                        )}
                    />
                )}

                {tab === "events" && (
                    <VirtualList
                        items={filteredEvents}
                        estimateSize={44}
                        getItemKey={(ev) => ev.id}
                        itemClassName="border-b border-[var(--border-subtle)] last:border-b-0"
                        renderItem={(ev) => (
                            <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                                <div>
                                    <span className="font-mono font-medium text-[var(--text-primary)]">
                                        {ev.event_type}
                                    </span>
                                    <span className="ml-2 text-[var(--text-muted)]">{ev.source}</span>
                                    {ev.correlation_id && (
                                        <span className="ml-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                                            corr:{ev.correlation_id.slice(0, 8)}
                                        </span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <Badge
                                        tone={
                                            ev.severity === "warning"
                                                ? "warn"
                                                : ev.severity === "critical"
                                                  ? "err"
                                                  : "neutral"
                                        }
                                    >
                                        {ev.severity}
                                    </Badge>
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                        {new Date(ev.timestamp).toLocaleTimeString()}
                                    </span>
                                </div>
                            </div>
                        )}
                    />
                )}

                {tab === "audit" && (
                    <VirtualList
                        items={filteredAudit}
                        estimateSize={44}
                        getItemKey={(rec) => rec.id}
                        itemClassName="border-b border-[var(--border-subtle)] last:border-b-0"
                        renderItem={(rec) => (
                            <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                                <div>
                                    <span className="font-mono font-medium">{rec.action}</span>
                                    <span className="ml-2 text-[var(--text-muted)]">
                                        {rec.actor_label} · {rec.transport} · {rec.target_type}
                                    </span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <Badge tone={rec.outcome === "succeeded" ? "ok" : "err"}>
                                        {rec.outcome}
                                    </Badge>
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                        {new Date(rec.created_at).toLocaleTimeString()}
                                    </span>
                                </div>
                            </div>
                        )}
                    />
                )}
            </Section>
        </div>
    );
}
