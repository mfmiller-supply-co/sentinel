import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarClock, Check, CheckCircle2, ChevronRight, Wrench } from "lucide-react";
import { api, sentinelQueries, type HouseMaintenanceTask } from "../../api/client";
import { hapticTap } from "../../pwa/nativeCapabilities";
import { toast } from "../../store/toastStore";
import { Badge, Button, Section } from "../ui";

function formatCadence(days?: number | null): string | null {
    if (!days || days <= 0) return null;
    if (days >= 360) return "Yearly";
    if (days >= 175 && days <= 185) return "Every 6 mo";
    if (days >= 85 && days <= 95) return "Quarterly";
    if (days >= 28 && days <= 31) return "Monthly";
    return `Every ${days}d`;
}

function dueMeta(
    iso?: string | null,
    nowMs = Date.now(),
): {
    daysLeft: number | null;
    label: string;
    tone: "err" | "warn" | "info" | "neutral";
} {
    if (!iso) return { daysLeft: null, label: "No date", tone: "neutral" };
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return { daysLeft: null, label: "Scheduled", tone: "neutral" };
    const diffDays = Math.ceil((ts - nowMs) / 86_400_000);
    if (diffDays < 0) {
        return { daysLeft: diffDays, label: `${Math.abs(diffDays)}d overdue`, tone: "err" };
    }
    if (diffDays === 0) {
        return { daysLeft: 0, label: "Due today", tone: "warn" };
    }
    if (diffDays <= 7) {
        return { daysLeft: diffDays, label: `In ${diffDays}d`, tone: "warn" };
    }
    if (diffDays <= 30) {
        return { daysLeft: diffDays, label: `In ${diffDays}d`, tone: "info" };
    }
    return { daysLeft: diffDays, label: `In ${diffDays}d`, tone: "neutral" };
}

export function UpcomingMaintenanceCard({
    variant = "full",
    maxItems = 6,
}: {
    variant?: "compact" | "full";
    maxItems?: number;
}) {
    const qc = useQueryClient();
    const [nowMs] = useState(() => Date.now());
    const [showAll, setShowAll] = useState(false);

    const { data: tasks = [] } = useQuery(sentinelQueries.houseMaintenanceTasks(null));

    const completeMut = useMutation({
        mutationFn: (task: HouseMaintenanceTask) =>
            api.houseCompleteMaintenanceTask(task.id).then((res) => ({ res, title: task.title })),
        onSuccess: ({ res, title }) => {
            hapticTap();
            const nextDate = res.task.next_due_at
                ? new Date(res.task.next_due_at).toLocaleDateString([], {
                      month: "short",
                      day: "numeric",
                  })
                : null;
            toast.ok(nextDate ? `Logged "${title}" · next due ${nextDate}` : `Marked "${title}" complete`);
            void Promise.all([
                qc.invalidateQueries({ queryKey: ["house-maintenance-tasks"] }),
                qc.invalidateQueries({ queryKey: ["house-maintenance-entries"] }),
                qc.invalidateQueries({ queryKey: ["house-overview"] }),
                qc.invalidateQueries({ queryKey: ["house-asset-detail"] }),
            ]);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not complete maintenance task");
        },
    });

    const sortedActive = useMemo(() => {
        return tasks
            .filter((t) => t.status === "active")
            .sort((a, b) => {
                const ta = a.next_due_at ? Date.parse(a.next_due_at) : Number.MAX_SAFE_INTEGER;
                const tb = b.next_due_at ? Date.parse(b.next_due_at) : Number.MAX_SAFE_INTEGER;
                return ta - tb;
            });
    }, [tasks]);

    const compactSoon = useMemo(() => {
        const horizonMs = nowMs + 30 * 86_400_000;
        return sortedActive.filter((t) => t.next_due_at && Date.parse(t.next_due_at) <= horizonMs);
    }, [nowMs, sortedActive]);

    if (variant === "compact") {
        if (compactSoon.length === 0) return null;
        const preview = compactSoon.slice(0, 3);
        const overdueCount = compactSoon.filter(
            (t) => t.next_due_at && Date.parse(t.next_due_at) < nowMs,
        ).length;

        return (
            <div className="sentinel-surface-card rounded-2xl p-3.5 sm:px-4 sm:py-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Wrench className="h-3.5 w-3.5" />
                        </span>
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                            Upcoming Maintenance
                        </span>
                        {overdueCount > 0 ? (
                            <Badge tone="err">{overdueCount} overdue</Badge>
                        ) : (
                            <Badge tone="info">{compactSoon.length} due soon</Badge>
                        )}
                    </div>
                    <Link
                        to="/house"
                        className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--accent)] hover:underline"
                    >
                        View all ({sortedActive.length})
                        <ChevronRight className="h-3.5 w-3.5" />
                    </Link>
                </div>

                <div className="grid gap-2 sm:grid-cols-3">
                    {preview.map((task) => {
                        const meta = dueMeta(task.next_due_at, nowMs);
                        const busy = completeMut.isPending && completeMut.variables?.id === task.id;
                        return (
                            <div
                                key={task.id}
                                className="flex items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/60 px-3 py-2"
                            >
                                <div className="min-w-0">
                                    <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                                        {task.title}
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                        <span
                                            className={`font-mono font-semibold ${
                                                meta.tone === "err"
                                                    ? "text-[var(--status-err)]"
                                                    : meta.tone === "warn"
                                                      ? "text-[var(--status-warn)]"
                                                      : "text-[var(--accent)]"
                                            }`}
                                        >
                                            {meta.label}
                                        </span>
                                        {formatCadence(task.recurrence_days) && (
                                            <span>· {formatCadence(task.recurrence_days)}</span>
                                        )}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => completeMut.mutate(task)}
                                    title="Mark done & schedule next cycle"
                                    className="sentinel-btn inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-semibold text-[var(--text-primary)] hover:border-[var(--status-ok)]/50 hover:bg-[var(--status-ok-bg)] hover:text-[var(--status-ok)] disabled:opacity-50"
                                >
                                    <Check className="h-3.5 w-3.5" />
                                    Done
                                </button>
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    }

    if (sortedActive.length === 0) return null;

    const visible = showAll ? sortedActive : sortedActive.slice(0, maxItems);

    return (
        <Section
            title="Maintenance Schedule"
            subtitle="Recurring household upkeep — tapping Done logs service history and advances the next due date automatically."
            actions={
                <Badge tone="neutral">
                    <CalendarClock className="h-3 w-3" />
                    {sortedActive.length} active
                </Badge>
            }
        >
            <div className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
                {visible.map((task) => {
                    const meta = dueMeta(task.next_due_at, nowMs);
                    const cadence = formatCadence(task.recurrence_days);
                    const busy = completeMut.isPending && completeMut.variables?.id === task.id;
                    return (
                        <div
                            key={task.id}
                            className="flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3.5"
                        >
                            <div className="space-y-1">
                                <div className="flex items-start justify-between gap-2">
                                    <Link
                                        to="/house/assets/$assetId"
                                        params={{ assetId: task.asset_id }}
                                        className="text-[13.5px] font-semibold leading-snug text-[var(--text-primary)] hover:text-[var(--accent)]"
                                    >
                                        {task.title}
                                    </Link>
                                    <Badge tone={meta.tone} className="shrink-0">
                                        {meta.label}
                                    </Badge>
                                </div>
                                {task.description && (
                                    <p className="line-clamp-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
                                        {task.description}
                                    </p>
                                )}
                            </div>

                            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/50 pt-2">
                                <div className="min-w-0 truncate text-[11.5px] text-[var(--text-muted)]">
                                    {task.asset_name ?? "Equipment"}
                                    {cadence ? ` · ${cadence}` : ""}
                                </div>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={busy}
                                    onClick={() => completeMut.mutate(task)}
                                    className="!min-h-[30px] !px-2.5 !text-[11.5px]"
                                >
                                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    {busy ? "Logging…" : "Mark Done"}
                                </Button>
                            </div>
                        </div>
                    );
                })}
            </div>

            {sortedActive.length > maxItems && (
                <div className="mt-3 flex justify-center">
                    <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>
                        {showAll ? "Show fewer" : `Show all ${sortedActive.length} maintenance tasks`}
                    </Button>
                </div>
            )}
        </Section>
    );
}
