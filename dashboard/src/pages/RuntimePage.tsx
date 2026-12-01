import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { Badge, MetricStrip, PageHeader, Section, formatBytes, healthTone } from "../components/ui";

export function RuntimePage() {
    const { data: rt } = useQuery({
        queryKey: ["runtime-introspection"],
        queryFn: api.runtimeIntrospection,
    });

    return (
        <div className="mx-auto max-w-6xl space-y-5">
            <PageHeader
                title="Runtime Inspector"
                description="Live introspection of Sentinel's asynchronous Tokio runtime, supervised tasks, WebSocket connections, latency percentiles, and backpressure."
            />

            <MetricStrip
                items={[
                    {
                        label: "Uptime",
                        value: `${rt?.uptime_seconds ?? 0}s`,
                        hint: `seq #${rt?.current_sequence ?? 0}`,
                    },
                    {
                        label: "WS Connections",
                        value: rt?.active_ws_connections ?? 0,
                        hint: `${rt?.active_subscriptions ?? 0} active subs`,
                    },
                    {
                        label: "Command p95",
                        value: `${rt?.command_latency.p95_ms ?? 0} ms`,
                        hint: `p50 ${rt?.command_latency.p50_ms ?? 0}ms (${rt?.command_latency.sample_count ?? 0})`,
                    },
                    {
                        label: "Dropped / Queued",
                        value: `${rt?.dropped_messages_total ?? 0} / ${rt?.outbound_queue_depth ?? 0}`,
                        hint: rt?.memory_rss_bytes ? formatBytes(rt.memory_rss_bytes) : "RSS n/a",
                    },
                ]}
            />

            <div className="grid gap-5 lg:grid-cols-2">
                <Section
                    title="Supervised Tasks"
                    subtitle="Task lifecycle states, dependencies, and restart counters"
                >
                    <div className="divide-y divide-[var(--border-subtle)]">
                        {(rt?.supervised_tasks ?? []).map((task) => (
                            <div
                                key={task.name}
                                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                            >
                                <div>
                                    <div className="flex items-center gap-2">
                                        <span className="font-mono font-medium">{task.name}</span>
                                        <Badge tone={healthTone(task.state)}>{task.state}</Badge>
                                    </div>
                                    <div className="mt-0.5 text-[var(--text-muted)]">
                                        kind: {task.kind} · restarts: {task.restart_count}
                                        {task.dependencies.length > 0
                                            ? ` · deps: ${task.dependencies.join(", ")}`
                                            : ""}
                                    </div>
                                    {task.last_error && (
                                        <div className="mt-0.5 text-[var(--status-err)]">
                                            {task.last_error}
                                        </div>
                                    )}
                                </div>
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                    {new Date(task.last_transition_at).toLocaleTimeString()}
                                </span>
                            </div>
                        ))}
                    </div>
                </Section>

                <Section title="Throughput, Freshness & Automation Stats">
                    <dl className="space-y-2 text-xs">
                        <div className="flex justify-between">
                            <dt className="text-[var(--text-muted)]">Total Events Emitted</dt>
                            <dd className="font-mono font-medium">{rt?.event_throughput_total ?? 0}</dd>
                        </div>
                        <div className="flex justify-between">
                            <dt className="text-[var(--text-muted)]">Total Commands Processed</dt>
                            <dd className="font-mono font-medium">{rt?.command_throughput_total ?? 0}</dd>
                        </div>
                        <div className="flex justify-between">
                            <dt className="text-[var(--text-muted)]">Latency p50 / p95 / p99</dt>
                            <dd className="font-mono font-medium">
                                {rt?.command_latency.p50_ms ?? 0}ms / {rt?.command_latency.p95_ms ?? 0}ms /{" "}
                                {rt?.command_latency.p99_ms ?? 0}ms
                            </dd>
                        </div>
                        <div className="flex justify-between border-t border-[var(--border-subtle)] pt-2">
                            <dt className="text-[var(--text-muted)]">Resource Freshness</dt>
                            <dd className="font-mono">
                                fresh {rt?.resource_freshness.fresh ?? 0} · stale{" "}
                                {rt?.resource_freshness.stale ?? 0} · offline{" "}
                                {rt?.resource_freshness.offline ?? 0}
                            </dd>
                        </div>
                        <div className="flex justify-between">
                            <dt className="text-[var(--text-muted)]">Automations (OK / Failed / Skipped)</dt>
                            <dd className="font-mono">
                                {rt?.automation_stats.recent_succeeded ?? 0} /{" "}
                                {rt?.automation_stats.recent_failed ?? 0} /{" "}
                                {rt?.automation_stats.recent_skipped ?? 0}
                            </dd>
                        </div>
                    </dl>

                    {(rt?.recent_errors.length ?? 0) > 0 && (
                        <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
                            <div className="mb-1.5 text-xs font-medium text-[var(--status-err)]">
                                Recent Errors
                            </div>
                            <div className="space-y-1.5 text-xs">
                                {rt?.recent_errors.slice(-5).map((e, i) => (
                                    <div key={i} className="rounded bg-[var(--status-err-bg)] px-2.5 py-1.5">
                                        <span className="font-mono font-medium">{e.source}</span>: {e.message}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </Section>
            </div>
        </div>
    );
}
