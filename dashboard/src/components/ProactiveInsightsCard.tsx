import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
    AlertTriangle,
    ArrowUpRight,
    CheckCircle2,
    Lightbulb,
    Loader2,
    RefreshCw,
    ShieldAlert,
    Sparkles,
    Thermometer,
    Wand2,
    Wrench,
    Zap,
} from "lucide-react";
import { api, type ProactiveInsight, type ProactiveInsightAction } from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

function categoryIcon(category: string) {
    switch (category) {
        case "maintenance":
            return Wrench;
        case "climate":
            return Thermometer;
        case "lighting":
            return Lightbulb;
        case "automations":
            return Zap;
        case "security":
        case "devices":
            return ShieldAlert;
        default:
            return Sparkles;
    }
}

function severityTone(severity: string): "err" | "warn" | "accent" {
    if (severity === "critical") return "err";
    if (severity === "warning") return "warn";
    return "accent";
}

export function ProactiveInsightsCard({ compact = false }: { compact?: boolean }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    const { data, isLoading, isFetching, refetch } = useQuery({
        queryKey: ["proactive-insights"],
        queryFn: api.getProactiveInsights,
        staleTime: 30_000,
        refetchInterval: 90_000,
    });

    const commandMut = useMutation({
        mutationFn: async (action: ProactiveInsightAction) => {
            if (!action.command_name) throw new Error("Missing command name");
            return api.executeCommand({
                command_name: action.command_name,
                resource_id: action.resource_id ?? null,
                input: action.input ?? {},
            });
        },
        onSuccess: (_res, action) => {
            toast.ok(`Executed "${action.label}"`);
            void queryClient.invalidateQueries({ queryKey: ["proactive-insights"] });
            void queryClient.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not run action");
        },
    });

    const handleAction = (action: ProactiveInsightAction) => {
        if (action.kind === "command" && action.command_name) {
            commandMut.mutate(action);
            return;
        }
        if (action.kind === "compile_automation" && action.prompt) {
            void navigate({
                to: "/automations",
                search: { prompt: action.prompt } as Record<string, string>,
            });
            return;
        }
        if (action.href) {
            const [pathPart, queryPart] = action.href.split("?");
            const searchObj: Record<string, string> = {};
            if (queryPart) {
                for (const [k, v] of new URLSearchParams(queryPart).entries()) {
                    searchObj[k] = v;
                }
            }
            void navigate({
                to: pathPart || "/",
                search: Object.keys(searchObj).length > 0 ? searchObj : undefined,
            });
        }
    };

    if (isLoading && !data) {
        return <div className="h-28 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/50" />;
    }

    if (!data) return null;

    const visibleInsights: ProactiveInsight[] = compact ? data.insights.slice(0, 4) : data.insights;

    return (
        <section
            aria-label="Proactive Sentinel Insights"
            className="sentinel-surface-card space-y-3 rounded-[22px] p-4 sm:p-5"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Sparkles className="h-4 w-4" />
                    </span>
                    <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                            <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                                Proactive Sentinel Insights
                            </h2>
                            {data.counts.critical > 0 && (
                                <Badge tone="err">{data.counts.critical} Critical</Badge>
                            )}
                            {data.counts.warning > 0 && (
                                <Badge tone="warn">{data.counts.warning} Warning</Badge>
                            )}
                            {data.counts.critical === 0 && data.counts.warning === 0 && (
                                <Badge tone="ok">
                                    <span className="inline-flex items-center gap-1">
                                        <CheckCircle2 className="h-3 w-3" /> All Clear
                                    </span>
                                </Badge>
                            )}
                        </div>
                        <p className="text-[11.5px] text-[var(--text-muted)]">{data.summary}</p>
                    </div>
                </div>

                <Button
                    size="sm"
                    variant="ghost"
                    disabled={isFetching}
                    onClick={() => void refetch()}
                    title="Refresh insights"
                >
                    <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
                </Button>
            </div>

            {visibleInsights.length === 0 ? (
                <div className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/50 px-3.5 py-3 text-xs text-[var(--text-secondary)]">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-ok)]" />
                    <span>
                        Maintenance schedules, devices, lighting, climate, and automations all look healthy
                        right now.
                    </span>
                </div>
            ) : (
                <div className="space-y-2">
                    {visibleInsights.map((item) => {
                        const Icon = categoryIcon(item.category);
                        const tone = severityTone(item.severity);
                        return (
                            <div
                                key={item.id}
                                className="flex flex-col gap-2.5 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 p-3 sm:flex-row sm:items-center sm:justify-between"
                            >
                                <div className="flex min-w-0 items-start gap-2.5">
                                    <span
                                        className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                                            tone === "err"
                                                ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                                : tone === "warn"
                                                  ? "bg-amber-500/15 text-amber-400"
                                                  : "bg-[var(--accent-soft)] text-[var(--accent)]"
                                        }`}
                                    >
                                        {tone === "err" ? (
                                            <AlertTriangle className="h-3.5 w-3.5" />
                                        ) : (
                                            <Icon className="h-3.5 w-3.5" />
                                        )}
                                    </span>
                                    <div className="min-w-0">
                                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                            {item.title}
                                        </div>
                                        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                                            {item.detail}
                                        </p>
                                    </div>
                                </div>

                                {item.actions.length > 0 && (
                                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                        {item.actions.map((act, idx) => (
                                            <Button
                                                key={`${item.id}-act-${idx}`}
                                                size="sm"
                                                variant={act.kind === "command" ? "primary" : "secondary"}
                                                disabled={commandMut.isPending}
                                                onClick={() => handleAction(act)}
                                            >
                                                {commandMut.isPending && act.kind === "command" ? (
                                                    <Loader2 className="h-3 w-3 animate-spin" />
                                                ) : act.kind === "compile_automation" ? (
                                                    <Wand2 className="h-3 w-3" />
                                                ) : act.kind === "navigate" ? (
                                                    <ArrowUpRight className="h-3 w-3" />
                                                ) : (
                                                    <Zap className="h-3 w-3" />
                                                )}
                                                {act.label}
                                            </Button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
