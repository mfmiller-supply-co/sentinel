import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { api } from "../api/client";
import { Badge, MetricStrip, PageHeader, Section, formatBytes, healthTone } from "../components/ui";

function formatUptime(totalSeconds: number): string {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 60)
        return `${Math.max(0, Math.floor(totalSeconds))}s`;
    const days = Math.floor(totalSeconds / 86_400);
    const hours = Math.floor((totalSeconds % 86_400) / 3_600);
    const mins = Math.floor((totalSeconds % 3_600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
}

export function RuntimePage() {
    const { data: rt } = useQuery({
        queryKey: ["runtime-introspection"],
        queryFn: api.runtimeIntrospection,
        refetchInterval: 10_000,
    });
    const [workersOpen, setWorkersOpen] = useState(false);

    const tasks = rt?.supervised_tasks ?? [];
    const unhealthyTasks = tasks.filter(
        (t) => t.state.toLowerCase() !== "running" && t.state.toLowerCase() !== "healthy",
    );
    const recentErrors = rt?.recent_errors ?? [];

    return (
        <div className="w-full space-y-5 pb-8">
            <PageHeader
                title="System Health"
                description="Live server uptime, active connections, device freshness, and background services."
            />

            <MetricStrip
                items={[
                    {
                        label: "Uptime",
                        value: formatUptime(rt?.uptime_seconds ?? 0),
                        hint: "since last restart",
                    },
                    {
                        label: "Live Clients",
                        value: rt?.active_ws_connections ?? 0,
                        hint: `${rt?.active_subscriptions ?? 0} live streams`,
                    },
                    {
                        label: "Command Speed",
                        value: `${rt?.command_latency.p95_ms ?? 0} ms`,
                        hint: `median ${rt?.command_latency.p50_ms ?? 0} ms`,
                    },
                    {
                        label: "Memory",
                        value: rt?.memory_rss_bytes ? formatBytes(rt.memory_rss_bytes) : "—",
                        hint: `${rt?.dropped_messages_total ?? 0} dropped`,
                    },
                ]}
            />

            {recentErrors.length > 0 && (
                <Section
                    title={`Recent Errors (${recentErrors.length})`}
                    actions={<Badge tone="err">Attention</Badge>}
                >
                    <div className="space-y-1.5 text-xs">
                        {recentErrors.slice(-5).map((e, i) => (
                            <div
                                key={i}
                                className="flex items-start gap-2 rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-[var(--status-err)]"
                            >
                                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                <span>
                                    <span className="font-mono font-semibold">{e.source}</span>: {e.message}
                                </span>
                            </div>
                        ))}
                    </div>
                </Section>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
                <Section title="Device Freshness" subtitle="Live sync state across connected devices">
                    <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="rounded-xl bg-[var(--status-ok-bg)]/60 p-3">
                            <div className="font-mono text-lg font-semibold tabular-nums text-[var(--status-ok)]">
                                {rt?.resource_freshness.fresh ?? 0}
                            </div>
                            <div className="text-[11px] font-medium text-[var(--text-secondary)]">Fresh</div>
                        </div>
                        <div className="rounded-xl bg-[var(--status-warn-bg)]/60 p-3">
                            <div className="font-mono text-lg font-semibold tabular-nums text-[var(--status-warn)]">
                                {rt?.resource_freshness.stale ?? 0}
                            </div>
                            <div className="text-[11px] font-medium text-[var(--text-secondary)]">Stale</div>
                        </div>
                        <div className="rounded-xl bg-[var(--bg-subtle)] p-3">
                            <div className="font-mono text-lg font-semibold tabular-nums text-[var(--text-secondary)]">
                                {rt?.resource_freshness.offline ?? 0}
                            </div>
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">Offline</div>
                        </div>
                    </div>
                </Section>

                <Section title="Activity Totals" subtitle="Counters since server boot">
                    <div className="divide-y divide-[var(--border-subtle)] text-xs">
                        <div className="flex items-center justify-between py-2 first:pt-0">
                            <span className="text-[var(--text-secondary)]">Events processed</span>
                            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                {(rt?.event_throughput_total ?? 0).toLocaleString()}
                            </span>
                        </div>
                        <div className="flex items-center justify-between py-2">
                            <span className="text-[var(--text-secondary)]">Commands run</span>
                            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                {(rt?.command_throughput_total ?? 0).toLocaleString()}
                            </span>
                        </div>
                        <div className="flex items-center justify-between py-2 last:pb-0">
                            <span className="text-[var(--text-secondary)]">Automations (OK / Failed)</span>
                            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                {rt?.automation_stats.recent_succeeded ?? 0} /{" "}
                                {rt?.automation_stats.recent_failed ?? 0}
                            </span>
                        </div>
                    </div>
                </Section>
            </div>

            {/* Collapsible Background Workers */}
            <section className="sentinel-surface-card overflow-hidden rounded-2xl">
                <button
                    type="button"
                    onClick={() => setWorkersOpen((o) => !o)}
                    className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left sm:px-5"
                >
                    <div className="flex items-center gap-2.5">
                        <div>
                            <div className="flex items-center gap-2">
                                <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                                    Background Services
                                </span>
                                <Badge tone={unhealthyTasks.length === 0 ? "ok" : "warn"}>
                                    {unhealthyTasks.length === 0
                                        ? `${tasks.length} healthy`
                                        : `${unhealthyTasks.length} attention`}
                                </Badge>
                            </div>
                            <div className="text-xs text-[var(--text-muted)]">
                                Supervised polling loops, HomeKit bridge, and scheduler tasks
                            </div>
                        </div>
                    </div>
                    <ChevronDown
                        className={`h-4.5 w-4.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                            workersOpen ? "rotate-180" : ""
                        }`}
                    />
                </button>
                {workersOpen && (
                    <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] px-4 py-1 sm:px-5">
                        {tasks.map((task) => (
                            <div
                                key={task.name}
                                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                            >
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span className="font-mono font-medium text-[var(--text-primary)]">
                                            {task.name}
                                        </span>
                                        <Badge tone={healthTone(task.state)}>{task.state}</Badge>
                                        {task.restart_count > 0 && (
                                            <span className="text-[11px] text-[var(--status-warn)]">
                                                {task.restart_count} restarts
                                            </span>
                                        )}
                                    </div>
                                    {task.last_error && (
                                        <div className="mt-0.5 text-[var(--status-err)]">
                                            {task.last_error}
                                        </div>
                                    )}
                                </div>
                                <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                    {new Date(task.last_transition_at).toLocaleTimeString()}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}
