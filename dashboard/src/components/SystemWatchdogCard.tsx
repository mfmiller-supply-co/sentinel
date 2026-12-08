import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    CheckCircle2,
    Database,
    HardDrive,
    Loader2,
    Plug,
    RefreshCw,
    ShieldCheck,
    Wrench,
    Zap,
} from "lucide-react";
import { api, type WatchdogHealResponse } from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button, formatBytes } from "./ui";

function checkIcon(id: string) {
    switch (id) {
        case "database":
            return Database;
        case "integrations":
            return Plug;
        case "nas_backup":
            return HardDrive;
        case "automations":
            return Zap;
        default:
            return ShieldCheck;
    }
}

export function SystemWatchdogCard() {
    const queryClient = useQueryClient();
    const [lastHeal, setLastHeal] = useState<WatchdogHealResponse | null>(null);

    const { data, isLoading, isFetching, refetch } = useQuery({
        queryKey: ["system-watchdog"],
        queryFn: api.getSystemWatchdog,
        staleTime: 25_000,
    });

    const healMut = useMutation({
        mutationFn: () =>
            api.runSystemWatchdogHeal({
                checkpoint_wal: true,
                reconnect_degraded_integrations: true,
                trigger_stale_backup: true,
            }),
        onSuccess: (res) => {
            setLastHeal(res);
            queryClient.setQueryData(["system-watchdog"], res.status_after);
            void queryClient.invalidateQueries({ queryKey: ["system-diagnostics"] });
            void queryClient.invalidateQueries({ queryKey: ["proactive-insights"] });
            toast.ok("Self-heal check complete");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Self-heal failed");
        },
    });

    if (isLoading && !data) {
        return <div className="h-36 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/50" />;
    }

    if (!data) return null;

    const statusTone =
        data.overall_status === "healthy" ? "ok" : data.overall_status === "attention" ? "warn" : "err";
    const statusLabel =
        data.overall_status === "healthy"
            ? "All Systems Healthy"
            : data.overall_status === "attention"
              ? "Attention Suggested"
              : "Degraded";

    return (
        <section
            aria-label="Self-Healing System Watchdog"
            className="sentinel-surface-card space-y-3.5 rounded-2xl p-4 sm:p-5"
        >
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
                        <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                            Appliance Health Watchdog
                        </h3>
                        <Badge tone={statusTone}>{statusLabel}</Badge>
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">
                        DB {formatBytes(data.db_size_bytes)} · WAL {formatBytes(data.wal_size_bytes)} ·
                        Monitors SQLite integrity, bridges, NAS backup freshness, devices &amp; automations.
                    </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={isFetching}
                        onClick={() => void refetch()}
                        title="Re-run health checks"
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
                    </Button>
                    <Button
                        size="sm"
                        variant="primary"
                        disabled={healMut.isPending}
                        onClick={() => healMut.mutate()}
                    >
                        {healMut.isPending ? (
                            <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Healing…
                            </>
                        ) : (
                            <>
                                <Wrench className="h-3.5 w-3.5" />
                                Run Self-Heal
                            </>
                        )}
                    </Button>
                </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {data.checks.map((chk) => {
                    const Icon = checkIcon(chk.id);
                    const isOk = chk.status === "ok";
                    const isCrit = chk.status === "critical";
                    return (
                        <div
                            key={chk.id}
                            className="flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 p-3"
                        >
                            <span
                                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                                    isOk
                                        ? "bg-emerald-500/15 text-emerald-400"
                                        : isCrit
                                          ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                          : "bg-amber-500/15 text-amber-400"
                                }`}
                            >
                                {isOk ? (
                                    <Icon className="h-3.5 w-3.5" />
                                ) : (
                                    <AlertTriangle className="h-3.5 w-3.5" />
                                )}
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1.5">
                                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                        {chk.label}
                                    </span>
                                    {isOk && <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />}
                                </div>
                                <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                                    {chk.summary}
                                </p>
                                {chk.detail && (
                                    <p className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)]">
                                        {chk.detail}
                                    </p>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {lastHeal && lastHeal.actions.length > 0 && (
                <div className="space-y-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-[11.5px]">
                    <div className="font-semibold text-[var(--text-primary)]">Latest Self-Heal Report</div>
                    {lastHeal.actions.map((a, idx) => (
                        <div
                            key={idx}
                            className={`flex items-center gap-1.5 ${
                                a.succeeded ? "text-emerald-400" : "text-[var(--status-err)]"
                            }`}
                        >
                            {a.succeeded ? (
                                <CheckCircle2 className="h-3 w-3 shrink-0" />
                            ) : (
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                            )}
                            <span className="text-[var(--text-secondary)]">{a.detail}</span>
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}
