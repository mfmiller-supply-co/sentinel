import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Calendar,
    Check,
    CheckCircle2,
    ChevronRight,
    Clock,
    PauseCircle,
    Pencil,
    Plus,
    Repeat,
    Wrench,
} from "lucide-react";
import { api, sentinelQueries, type HouseMaintenanceTask } from "../../api/client";
import { hapticTap } from "../../pwa/nativeCapabilities";
import { toast } from "../../store/toastStore";
import { Badge, Button, EmptyState, Section, SegmentedControl } from "../ui";
import { MaintenanceTaskModal } from "./MaintenanceTaskModal";

export function formatCadenceLabel(days?: number | null): string {
    if (!days || days <= 0) return "One-time";
    if (days >= 360 && days <= 370) return "Yearly";
    if (days >= 175 && days <= 185) return "Every 6 mo";
    if (days >= 85 && days <= 95) return "Quarterly";
    if (days >= 28 && days <= 31) return "Monthly";
    if (days === 14) return "Every 2 wks";
    if (days === 7) return "Weekly";
    return `Every ${days}d`;
}

export function formatShortDate(iso?: string | null): string | null {
    if (!iso) return null;
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return null;
    const d = new Date(ts);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString([], {
        month: "short",
        day: "numeric",
        ...(sameYear ? {} : { year: "numeric" }),
    });
}

export function dueMeta(
    iso?: string | null,
    status?: string,
    nowMs = Date.now(),
): {
    daysLeft: number | null;
    relative: string;
    dateLabel: string | null;
    tone: "err" | "warn" | "info" | "neutral";
    accentBar: string;
} {
    if (status === "paused") {
        return {
            daysLeft: null,
            relative: "Paused",
            dateLabel: formatShortDate(iso),
            tone: "neutral",
            accentBar: "bg-[var(--border-strong)]",
        };
    }
    const dateLabel = formatShortDate(iso);
    if (!iso) {
        return {
            daysLeft: null,
            relative: "Unscheduled",
            dateLabel: null,
            tone: "neutral",
            accentBar: "bg-[var(--border-strong)]",
        };
    }
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) {
        return {
            daysLeft: null,
            relative: "Scheduled",
            dateLabel: null,
            tone: "neutral",
            accentBar: "bg-[var(--border-strong)]",
        };
    }
    const diffDays = Math.ceil((ts - nowMs) / 86_400_000);
    if (diffDays < 0) {
        return {
            daysLeft: diffDays,
            relative: `${Math.abs(diffDays)}d overdue`,
            dateLabel,
            tone: "err",
            accentBar: "bg-[var(--status-err)]",
        };
    }
    if (diffDays === 0) {
        return {
            daysLeft: 0,
            relative: "Due today",
            dateLabel,
            tone: "warn",
            accentBar: "bg-[var(--status-warn)]",
        };
    }
    if (diffDays <= 7) {
        return {
            daysLeft: diffDays,
            relative: `In ${diffDays}d`,
            dateLabel,
            tone: "warn",
            accentBar: "bg-[var(--status-warn)]",
        };
    }
    if (diffDays <= 30) {
        return {
            daysLeft: diffDays,
            relative: `In ${diffDays}d`,
            dateLabel,
            tone: "info",
            accentBar: "bg-[var(--accent)]",
        };
    }
    return {
        daysLeft: diffDays,
        relative: `In ${diffDays}d`,
        dateLabel,
        tone: "neutral",
        accentBar: "bg-[var(--border-strong)]",
    };
}

export function MaintenanceTaskCard({
    task,
    nowMs,
    busy,
    hideAssetLink = false,
    onComplete,
    onEdit,
}: {
    task: HouseMaintenanceTask;
    nowMs: number;
    busy: boolean;
    hideAssetLink?: boolean;
    onComplete: (task: HouseMaintenanceTask) => void;
    onEdit: (task: HouseMaintenanceTask) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const meta = dueMeta(task.next_due_at, task.status, nowMs);
    const cadence = formatCadenceLabel(task.recurrence_days);
    const lastDone = formatShortDate(task.last_completed_at);
    const isPaused = task.status === "paused";
    const hasLongDesc = (task.description?.length ?? 0) > 105;

    return (
        <div
            className={`group relative flex min-w-0 flex-col justify-between gap-3 overflow-hidden rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-surface)]/80 p-3.5 pl-4 transition-colors hover:border-[var(--border-strong)] ${
                isPaused ? "opacity-75" : ""
            }`}
        >
            {/* Left urgency accent strip */}
            <span
                aria-hidden="true"
                className={`absolute inset-y-2.5 left-1.5 w-[3px] rounded-full ${meta.accentBar}`}
            />

            <div className="space-y-2">
                {/* Top metadata: Equipment link + Due urgency badge */}
                <div className="flex items-start justify-between gap-2">
                    {!hideAssetLink ? (
                        <Link
                            to="/house/assets/$assetId"
                            params={{ assetId: task.asset_id }}
                            className="inline-flex min-w-0 items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                        >
                            <Wrench className="h-3 w-3 shrink-0 opacity-75" />
                            <span className="truncate">{task.asset_name ?? "Equipment"}</span>
                        </Link>
                    ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                            <Repeat className="h-3 w-3" />
                            {cadence}
                        </span>
                    )}

                    <Badge tone={meta.tone} className="shrink-0">
                        {isPaused && <PauseCircle className="h-3 w-3" />}
                        {meta.relative}
                    </Badge>
                </div>

                {/* Clear Task Title */}
                <div>
                    <h3 className="text-[14px] font-semibold leading-snug text-[var(--text-primary)] sm:text-[13.5px]">
                        {task.title}
                    </h3>
                    {task.description && (
                        <div className="mt-1">
                            <p
                                className={`text-[12.5px] leading-relaxed text-[var(--text-secondary)] sm:text-[12px] ${
                                    expanded ? "" : "line-clamp-2"
                                }`}
                            >
                                {task.description}
                            </p>
                            {hasLongDesc && (
                                <button
                                    type="button"
                                    onClick={() => setExpanded((v) => !v)}
                                    className="mt-0.5 cursor-pointer text-[11px] font-medium text-[var(--accent)] hover:underline"
                                >
                                    {expanded ? "Show less" : "Read full steps"}
                                </button>
                            )}
                        </div>
                    )}
                </div>

                {/* Schedule & history chips */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-muted)]">
                    {meta.dateLabel && (
                        <span className="inline-flex items-center gap-1 font-mono">
                            <Calendar className="h-3 w-3 opacity-75" />
                            Due {meta.dateLabel}
                        </span>
                    )}
                    {!hideAssetLink && (
                        <span className="inline-flex items-center gap-1">
                            <Repeat className="h-3 w-3 opacity-75" />
                            {cadence}
                        </span>
                    )}
                    {lastDone && (
                        <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3 opacity-75" />
                            Last done {lastDone}
                        </span>
                    )}
                </div>
            </div>

            {/* Clean Action Row */}
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/55 pt-2.5">
                <button
                    type="button"
                    onClick={() => onEdit(task)}
                    className="sentinel-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                </button>
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => onComplete(task)}
                    className="!min-h-[32px] !px-3 !text-[12px]"
                >
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                    {busy ? "Logging…" : "Mark Done"}
                </Button>
            </div>
        </div>
    );
}

export function UpcomingMaintenanceCard({
    variant = "full",
    maxItems = 6,
    filterAssetIds,
    defaultAssetId,
}: {
    variant?: "compact" | "full";
    maxItems?: number;
    filterAssetIds?: Set<string> | null;
    defaultAssetId?: string;
}) {
    const qc = useQueryClient();
    const [nowMs] = useState(() => Date.now());
    const [showAll, setShowAll] = useState(false);
    const [statusFilter, setStatusFilter] = useState<"active" | "paused" | "all">("active");
    const [modalOpen, setModalOpen] = useState(false);
    const [editingTask, setEditingTask] = useState<HouseMaintenanceTask | null>(null);

    const { data: tasks = [] } = useQuery(sentinelQueries.houseMaintenanceTasks(null));

    const completeMut = useMutation({
        mutationFn: (task: HouseMaintenanceTask) =>
            api.houseCompleteMaintenanceTask(task.id).then((res) => ({ res, title: task.title })),
        onSuccess: ({ res, title }) => {
            hapticTap();
            const nextDate = formatShortDate(res.task.next_due_at);
            toast.ok(nextDate ? `Logged "${title}" · next due ${nextDate}` : `Marked "${title}" complete`);
            void Promise.all([
                qc.invalidateQueries({ queryKey: ["house-maintenance-tasks"] }),
                qc.invalidateQueries({ queryKey: ["house-maintenance-entries"] }),
                qc.invalidateQueries({ queryKey: ["house-overview"] }),
                qc.invalidateQueries({ queryKey: ["house-asset"] }),
                qc.invalidateQueries({ queryKey: ["house-asset-detail"] }),
            ]);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not complete maintenance task");
        },
    });

    const scopedTasks = useMemo(() => {
        if (!filterAssetIds) return tasks;
        return tasks.filter((t) => filterAssetIds.has(t.asset_id));
    }, [tasks, filterAssetIds]);

    const sortedActive = useMemo(() => {
        return scopedTasks
            .filter((t) => t.status === "active")
            .sort((a, b) => {
                const ta = a.next_due_at ? Date.parse(a.next_due_at) : Number.MAX_SAFE_INTEGER;
                const tb = b.next_due_at ? Date.parse(b.next_due_at) : Number.MAX_SAFE_INTEGER;
                return ta - tb;
            });
    }, [scopedTasks]);

    const pausedTasks = useMemo(() => scopedTasks.filter((t) => t.status === "paused"), [scopedTasks]);

    const filteredFull = useMemo(() => {
        const pool =
            statusFilter === "active"
                ? sortedActive
                : statusFilter === "paused"
                  ? pausedTasks
                  : [...sortedActive, ...pausedTasks];
        return pool;
    }, [statusFilter, sortedActive, pausedTasks]);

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
            <div className="sentinel-surface-card overflow-hidden rounded-2xl p-3.5 sm:px-4 sm:py-3">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Wrench className="h-3.5 w-3.5" />
                        </span>
                        <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                            Maintenance
                        </span>
                        {overdueCount > 0 ? (
                            <Badge tone="err" className="shrink-0 whitespace-nowrap">
                                {overdueCount} overdue
                            </Badge>
                        ) : (
                            <Badge tone="info" className="shrink-0 whitespace-nowrap">
                                {compactSoon.length} due
                            </Badge>
                        )}
                    </div>
                    <Link
                        to="/house"
                        className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[12px] font-medium text-[var(--accent)] hover:underline"
                    >
                        All ({sortedActive.length})
                        <ChevronRight className="h-3.5 w-3.5" />
                    </Link>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {preview.map((task) => {
                        const meta = dueMeta(task.next_due_at, task.status, nowMs);
                        const busy = completeMut.isPending && completeMut.variables?.id === task.id;
                        return (
                            <div
                                key={task.id}
                                className="flex min-w-0 items-center justify-between gap-2.5 overflow-hidden rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/60 px-3 py-2.5"
                            >
                                <div className="min-w-0 flex-1">
                                    <Link
                                        to="/house/assets/$assetId"
                                        params={{ assetId: task.asset_id }}
                                        className="block truncate text-[13px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
                                    >
                                        {task.title}
                                    </Link>
                                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                                        <span
                                            className={`shrink-0 whitespace-nowrap font-mono font-semibold ${
                                                meta.tone === "err"
                                                    ? "text-[var(--status-err)]"
                                                    : meta.tone === "warn"
                                                      ? "text-[var(--status-warn)]"
                                                      : "text-[var(--accent)]"
                                            }`}
                                        >
                                            {meta.relative}
                                        </span>
                                        {meta.dateLabel && (
                                            <span className="shrink-0 whitespace-nowrap">
                                                · {meta.dateLabel}
                                            </span>
                                        )}
                                        {task.asset_name && (
                                            <span className="min-w-0 truncate">· {task.asset_name}</span>
                                        )}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => completeMut.mutate(task)}
                                    title="Mark done & schedule next cycle"
                                    className="sentinel-btn inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-semibold text-[var(--text-primary)] hover:border-[var(--status-ok)]/50 hover:bg-[var(--status-ok-bg)] hover:text-[var(--status-ok)] disabled:opacity-50"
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

    const visible = showAll ? filteredFull : filteredFull.slice(0, maxItems);
    const overdueCount = sortedActive.filter(
        (t) => t.next_due_at && Date.parse(t.next_due_at) < nowMs,
    ).length;

    return (
        <>
            <Section
                title="Recurring Maintenance Schedule"
                subtitle="Scheduled upkeep for your home's equipment. Mark Done logs service history and rolls the next due date forward automatically."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        {overdueCount > 0 && <Badge tone="err">{overdueCount} overdue</Badge>}
                        {pausedTasks.length > 0 && (
                            <SegmentedControl<"active" | "paused" | "all">
                                value={statusFilter}
                                onChange={(next) => {
                                    setStatusFilter(next);
                                    setShowAll(false);
                                }}
                                size="xs"
                                tone="accent"
                                ariaLabel="Maintenance task filter"
                                options={[
                                    { value: "active", label: `Active (${sortedActive.length})` },
                                    { value: "paused", label: `Paused (${pausedTasks.length})` },
                                    { value: "all", label: "All" },
                                ]}
                            />
                        )}
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                                setEditingTask(null);
                                setModalOpen(true);
                            }}
                        >
                            <Plus className="h-3.5 w-3.5" />
                            Add Task
                        </Button>
                    </div>
                }
            >
                {visible.length === 0 ? (
                    <EmptyState
                        title={
                            filterAssetIds
                                ? "No recurring tasks for this system"
                                : statusFilter === "paused"
                                  ? "No paused tasks"
                                  : "No recurring maintenance tasks yet"
                        }
                        description="Add recurring reminders for HVAC filters, softener salt, water heater flushes, septic checks, or UPS battery tests."
                        action={
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setEditingTask(null);
                                    setModalOpen(true);
                                }}
                            >
                                <Plus className="h-3.5 w-3.5" />
                                Add Recurring Task
                            </Button>
                        }
                    />
                ) : (
                    <>
                        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                            {visible.map((task) => (
                                <MaintenanceTaskCard
                                    key={task.id}
                                    task={task}
                                    nowMs={nowMs}
                                    busy={completeMut.isPending && completeMut.variables?.id === task.id}
                                    onComplete={(t) => completeMut.mutate(t)}
                                    onEdit={(t) => {
                                        setEditingTask(t);
                                        setModalOpen(true);
                                    }}
                                />
                            ))}
                        </div>

                        {filteredFull.length > maxItems && (
                            <div className="mt-3.5 flex justify-center">
                                <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>
                                    {showAll
                                        ? "Show fewer"
                                        : `Show all ${filteredFull.length} maintenance tasks`}
                                </Button>
                            </div>
                        )}
                    </>
                )}
            </Section>

            <MaintenanceTaskModal
                open={modalOpen}
                onOpenChange={(open) => {
                    setModalOpen(open);
                    if (!open) setEditingTask(null);
                }}
                task={editingTask}
                defaultAssetId={defaultAssetId}
            />
        </>
    );
}
