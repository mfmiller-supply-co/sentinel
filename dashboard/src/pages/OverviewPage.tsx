import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ShieldAlert } from "lucide-react";
import { api } from "../api/client";
import { ProactiveInsightsCard } from "../components/ProactiveInsightsCard";
import { TvQuickControlCard } from "../components/tv/TvQuickControlCard";
import {
    Badge,
    EmptyState,
    MetricStrip,
    PageHeader,
    Section,
    StatusDot,
    formatAppleHomeMode,
    healthTone,
} from "../components/ui";
import { readFavorites } from "../navigation/registry";
import { DailyBriefingWidget } from "../widgets/DailyBriefingWidget";

export function OverviewPage() {
    const { data: resources = [] } = useQuery({ queryKey: ["resources"], queryFn: api.listResources });
    const { data: liveStates = [] } = useQuery({ queryKey: ["live-state"], queryFn: api.listLiveState });
    const { data: integrations = [] } = useQuery({
        queryKey: ["integrations"],
        queryFn: api.listIntegrations,
    });
    const { data: events = [] } = useQuery({
        queryKey: ["events"],
        queryFn: () => api.listEvents({ limit: 25 }),
    });
    const { data: diag } = useQuery({
        queryKey: ["system-diagnostics"],
        queryFn: api.systemDiagnostics,
    });
    const { data: homekit } = useQuery({
        queryKey: ["homekit-status"],
        queryFn: api.homekitStatus,
    });

    const liveById = new Map(liveStates.map((s) => [s.resource_id, s]));
    const favorites = readFavorites();
    const pinnedResources =
        favorites.length > 0 ? resources.filter((r) => favorites.includes(r.id)) : resources.slice(0, 6);

    const issues = [
        ...integrations
            .filter((i) => i.enabled && i.status !== "healthy")
            .map((i) => ({
                id: i.id,
                title: `Integration '${i.name}' is ${i.status}`,
                detail: i.last_error ?? "Reconnecting with exponential backoff",
                to: "/integrations",
            })),
        ...resources
            .filter(
                (r) =>
                    r.health === "degraded" || r.health === "unreachable" || r.trust_state === "quarantined",
            )
            .map((r) => ({
                id: r.id,
                title: `${r.name} (${r.health} / ${r.trust_state})`,
                detail: `${r.kind} — inspect diagnostics or trust state`,
                to: `/resources/${r.id}`,
            })),
    ];

    return (
        <div className="w-full space-y-5">
            <PageHeader
                title="Household Overview"
                description="Authoritative operational control plane extending Apple Home as your primary everyday interface."
            />

            <MetricStrip
                items={[
                    { label: "Resources", value: resources.length, hint: "tracked" },
                    {
                        label: "Apple Home Native",
                        value: diag?.apple_home_native_count ?? 0,
                        hint: "direct, unproxied",
                    },
                    {
                        label: "Bridged by Sentinel",
                        value: homekit?.published_accessories ?? 0,
                        hint: homekit?.running ? `HAP :${homekit.port}` : "bridge idle",
                    },
                    {
                        label: "Integrations",
                        value: `${diag?.integrations_healthy ?? 0}/${diag?.integrations_total ?? integrations.length}`,
                        hint: "healthy",
                    },
                ]}
            />

            <ProactiveInsightsCard />

            <TvQuickControlCard />

            <Section
                title="Daily Home Briefing"
                subtitle="Cross-subsystem rollup of security detections, saved bookmarks, device resilience, climate tips, and House maintenance"
            >
                <DailyBriefingWidget />
            </Section>

            {issues.length > 0 && (
                <Section
                    title="Actionable Issues"
                    subtitle="Degraded integrations, unreachable nodes, or quarantined resources"
                >
                    <div className="divide-y divide-[var(--border-subtle)]">
                        {issues.map((issue) => (
                            <div
                                key={issue.id}
                                className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0"
                            >
                                <div className="flex items-start gap-2.5">
                                    <ShieldAlert className="mt-0.5 h-4 w-4 text-[var(--status-warn)]" />
                                    <div>
                                        <div className="text-[13px] font-medium text-[var(--text-primary)]">
                                            {issue.title}
                                        </div>
                                        <div className="text-xs text-[var(--text-muted)]">{issue.detail}</div>
                                    </div>
                                </div>
                                <Link
                                    to={issue.to}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                                >
                                    Inspect <ArrowUpRight className="h-3.5 w-3.5" />
                                </Link>
                            </div>
                        ))}
                    </div>
                </Section>
            )}

            <div className="grid gap-5 lg:grid-cols-3">
                <Section
                    title="Household Resources"
                    subtitle="Observed live state & Apple Home posture"
                    className="lg:col-span-2"
                    actions={
                        <Link
                            to="/resources"
                            className="text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                            Full inventory
                        </Link>
                    }
                >
                    {pinnedResources.length === 0 ? (
                        <EmptyState
                            title="No resources discovered yet"
                            description="Configure an integration or the local simulator under Integrations to begin discovery."
                        />
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]">
                            {pinnedResources.map((r) => {
                                const live = liveById.get(r.id);
                                const ah = formatAppleHomeMode(r.apple_home_mode);
                                const pending = (live?.pending_commands.length ?? 0) > 0;
                                return (
                                    <Link
                                        key={r.id}
                                        to="/resources/$resourceId"
                                        params={{ resourceId: r.id }}
                                        className="flex flex-wrap items-center justify-between gap-2 py-2.5 transition-colors first:pt-0 last:pb-0 hover:bg-[var(--bg-subtle)]/50"
                                    >
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <StatusDot
                                                    tone={
                                                        r.health === "healthy"
                                                            ? "ok"
                                                            : r.health === "degraded"
                                                              ? "warn"
                                                              : "err"
                                                    }
                                                />
                                                <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                                                    {r.name}
                                                </span>
                                                {pending && <Badge tone="warn">Pending intent</Badge>}
                                            </div>
                                            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                                                {r.manufacturer ?? "Local"} {r.model ?? r.kind}
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <Badge tone={ah.tone}>{ah.label}</Badge>
                                            <Badge tone={healthTone(live?.freshness ?? r.health)}>
                                                {live?.freshness ?? r.health}
                                            </Badge>
                                        </div>
                                    </Link>
                                );
                            })}
                        </div>
                    )}
                </Section>

                <Section
                    title="Recent Activity"
                    subtitle="Live domain events"
                    actions={
                        <Link
                            to="/activity"
                            className="text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                            Timeline
                        </Link>
                    }
                >
                    {events.length === 0 ? (
                        <EmptyState title="Quiet household" description="Events stream here in real time." />
                    ) : (
                        <div className="space-y-2.5">
                            {events.slice(0, 8).map((ev) => (
                                <div key={ev.id} className="border-l-2 border-[var(--border-subtle)] pl-2.5">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                                            {ev.event_type}
                                        </span>
                                        <span className="text-[10.5px] text-[var(--text-muted)]">
                                            {new Date(ev.timestamp).toLocaleTimeString()}
                                        </span>
                                    </div>
                                    <div className="text-[11px] text-[var(--text-muted)]">{ev.source}</div>
                                </div>
                            ))}
                        </div>
                    )}
                </Section>
            </div>
        </div>
    );
}
