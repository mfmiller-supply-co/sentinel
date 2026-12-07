import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { Link, useNavigate } from "@tanstack/react-router";
import {
    AlertTriangle,
    BookOpen,
    CheckCircle2,
    ChevronRight,
    MapPin,
    PauseCircle,
    Pencil,
    Plus,
    Workflow,
    Wrench,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type HouseAsset,
    type HouseAssetSpecification,
    type HouseMaintenanceEntry,
    type HouseMaintenanceTask,
} from "../../api/client";
import { hapticTap } from "../../pwa/nativeCapabilities";
import { toast } from "../../store/toastStore";
import { Badge, Button, EmptyState, SegmentedControl } from "../ui";
import { HouseDataTable } from "./HouseDataTable";
import { connectivityStatusMeta, equipmentStatusMeta, formatSpecValue, systemIcon } from "./HouseShared";
import { MaintenanceTaskModal } from "./MaintenanceTaskModal";
import { MaintenanceTaskCard, dueMeta, formatCadenceLabel, formatShortDate } from "./UpcomingMaintenanceCard";
import { formatSpecKey, type AssetTaskSummary } from "./houseHelpers";

const taskCol = createColumnHelper<HouseMaintenanceTask>();
const historyCol = createColumnHelper<HouseMaintenanceEntry>();
const specCol = createColumnHelper<HouseAssetSpecification>();

export interface HouseDeviceRow {
    asset: HouseAsset;
    systemName: string;
    systemSlug: string;
    brandModel: string;
    taskSummary: AssetTaskSummary | undefined;
    manualCount: number;
    automationCount: number;
    isLive: boolean;
}

const deviceCol = createColumnHelper<HouseDeviceRow>();

const DEVICE_COLUMNS = [
    deviceCol.accessor((row) => row.asset.name, {
        id: "device",
        header: "Device",
        cell: (info) => {
            const { asset, systemSlug, isLive } = info.row.original;
            return (
                <div className="flex min-w-0 items-center gap-3">
                    <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        {systemIcon(systemSlug)}
                        {isLive && (
                            <span
                                title="Live connected"
                                className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[var(--status-ok)] ring-2 ring-[var(--bg-surface)]"
                            />
                        )}
                    </span>
                    <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                            {asset.name}
                        </div>
                        {asset.location_text && (
                            <div className="mt-0.5 inline-flex max-w-[240px] items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                <MapPin className="h-3 w-3 shrink-0 opacity-75" />
                                <span className="truncate">{asset.location_text}</span>
                            </div>
                        )}
                    </div>
                </div>
            );
        },
    }),
    deviceCol.accessor("systemName", {
        header: "System",
        cell: (info) => <Badge tone="neutral">{info.getValue() || "Home"}</Badge>,
    }),
    deviceCol.accessor("brandModel", {
        header: "Brand / Model",
        cell: (info) => (
            <span className="block max-w-[220px] truncate text-[var(--text-secondary)]">
                {info.getValue() || "—"}
            </span>
        ),
    }),
    deviceCol.accessor(
        (row) => {
            const t = row.taskSummary;
            if (!t || t.total === 0) return 0;
            return t.overdue * 1000 + t.dueSoon * 100 + t.total;
        },
        {
            id: "todos",
            header: "Todos",
            cell: (info) => {
                const { asset, taskSummary: t } = info.row.original;
                if (asset.import_conflicts.length > 0) {
                    return (
                        <Badge tone="err">
                            <AlertTriangle className="h-3 w-3" />
                            Conflict
                        </Badge>
                    );
                }
                if (!t || t.total === 0) {
                    const eq = equipmentStatusMeta(asset.equipment_status);
                    const conn = connectivityStatusMeta(asset.connectivity_status);
                    if (info.row.original.isLive) {
                        return <Badge tone={conn.tone}>{conn.label}</Badge>;
                    }
                    if (asset.equipment_status === "out_of_service") {
                        return <Badge tone={eq.tone}>{eq.label}</Badge>;
                    }
                    return <span className="text-[var(--text-muted)]">—</span>;
                }
                if (t.overdue > 0) {
                    return (
                        <Badge tone="err">
                            <Wrench className="h-3 w-3" />
                            {t.overdue} overdue
                        </Badge>
                    );
                }
                if (t.dueSoon > 0) {
                    return (
                        <Badge tone="warn">
                            <Wrench className="h-3 w-3" />
                            {t.dueSoon} due soon
                        </Badge>
                    );
                }
                return (
                    <Badge tone="neutral">
                        <Wrench className="h-3 w-3" />
                        {t.total} {t.total === 1 ? "todo" : "todos"}
                    </Badge>
                );
            },
        },
    ),
    deviceCol.accessor((row) => row.manualCount + row.automationCount, {
        id: "resources",
        header: "Manuals & Rules",
        meta: { align: "right" },
        cell: (info) => {
            const { manualCount, automationCount } = info.row.original;
            return (
                <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                    {manualCount > 0 && (
                        <Badge tone="info">
                            <BookOpen className="h-3 w-3" />
                            {manualCount}
                        </Badge>
                    )}
                    {automationCount > 0 && (
                        <Badge tone="accent">
                            <Workflow className="h-3 w-3" />
                            {automationCount}
                        </Badge>
                    )}
                    {manualCount === 0 && automationCount === 0 && (
                        <span className="text-[var(--text-muted)]">—</span>
                    )}
                    <ChevronRight className="ml-1 h-4 w-4 text-[var(--text-muted)]" />
                </div>
            );
        },
    }),
];

function buildMaintenanceTaskColumns(opts: {
    nowMs: number;
    hideAssetColumn: boolean;
    busyTaskId: string | null;
    onComplete: (task: HouseMaintenanceTask) => void;
    onEdit: (task: HouseMaintenanceTask) => void;
}) {
    return [
        taskCol.accessor("title", {
            header: "Task",
            cell: (info) => {
                const t = info.row.original;
                return (
                    <div className="min-w-0 max-w-md">
                        <div className="font-semibold text-[var(--text-primary)]">{t.title}</div>
                        {t.description && (
                            <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                                {t.description}
                            </div>
                        )}
                    </div>
                );
            },
        }),
        ...(opts.hideAssetColumn
            ? []
            : [
                  taskCol.accessor((row) => row.asset_name ?? row.asset_id, {
                      id: "device",
                      header: "Device",
                      cell: (info) => {
                          const t = info.row.original;
                          return (
                              <Link
                                  to="/house/assets/$assetId"
                                  params={{ assetId: t.asset_id }}
                                  className="inline-flex max-w-[180px] truncate font-medium text-[var(--accent)] hover:underline"
                              >
                                  {t.asset_name ?? t.asset_id}
                              </Link>
                          );
                      },
                  }),
              ]),
        taskCol.accessor(
            (row) => {
                if (row.status === "paused") return Number.MAX_SAFE_INTEGER - 1;
                if (!row.next_due_at) return Number.MAX_SAFE_INTEGER;
                const ts = Date.parse(row.next_due_at);
                return Number.isFinite(ts) ? ts : Number.MAX_SAFE_INTEGER;
            },
            {
                id: "due",
                header: "Due",
                cell: (info) => {
                    const t = info.row.original;
                    const meta = dueMeta(t.next_due_at, t.status, opts.nowMs);
                    return (
                        <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
                            <Badge tone={meta.tone}>
                                {t.status === "paused" && <PauseCircle className="h-3 w-3" />}
                                {meta.relative}
                            </Badge>
                            {meta.dateLabel && (
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                    {meta.dateLabel}
                                </span>
                            )}
                        </div>
                    );
                },
            },
        ),
        taskCol.accessor((row) => row.recurrence_days ?? 0, {
            id: "cadence",
            header: "Cadence",
            cell: (info) => (
                <span className="whitespace-nowrap text-[var(--text-secondary)]">
                    {formatCadenceLabel(info.row.original.recurrence_days)}
                </span>
            ),
        }),
        taskCol.accessor((row) => row.last_completed_at ?? "", {
            id: "last_done",
            header: "Last Done",
            cell: (info) => (
                <span className="whitespace-nowrap font-mono text-[11.5px] text-[var(--text-muted)]">
                    {formatShortDate(info.row.original.last_completed_at) ?? "—"}
                </span>
            ),
        }),
        taskCol.display({
            id: "actions",
            header: "",
            meta: { align: "right" },
            enableSorting: false,
            cell: (info) => {
                const t = info.row.original;
                const busy = opts.busyTaskId === t.id;
                return (
                    <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => opts.onComplete(t)}
                            className="!min-h-[30px] !px-2.5 !text-[11.5px]"
                        >
                            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                            {busy ? "Logging…" : "Done"}
                        </Button>
                        <button
                            type="button"
                            onClick={() => opts.onEdit(t)}
                            aria-label={`Edit ${t.title}`}
                            title="Edit todo"
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <Pencil className="h-3.5 w-3.5" />
                        </button>
                    </div>
                );
            },
        }),
    ];
}

function buildServiceHistoryColumns(opts: { assetMap?: Map<string, string>; hideAssetColumn: boolean }) {
    return [
        historyCol.accessor((row) => row.service_date ?? "", {
            id: "date",
            header: "Date",
            cell: (info) => {
                const raw = info.row.original.service_date;
                return (
                    <span className="whitespace-nowrap font-mono text-[11.5px] text-[var(--text-muted)]">
                        {formatShortDate(raw) ?? raw ?? "Undated"}
                    </span>
                );
            },
        }),
        historyCol.accessor("work_performed", {
            header: "Work Performed",
            cell: (info) => {
                const entry = info.row.original;
                return (
                    <div className="min-w-0 max-w-md">
                        <div className="font-semibold text-[var(--text-primary)]">{entry.work_performed}</div>
                        {entry.notes && (
                            <div className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--text-muted)]">
                                {entry.notes}
                            </div>
                        )}
                    </div>
                );
            },
        }),
        ...(opts.hideAssetColumn
            ? []
            : [
                  historyCol.accessor(
                      (row) => row.asset_name ?? opts.assetMap?.get(row.asset_id) ?? row.asset_id,
                      {
                          id: "device",
                          header: "Device",
                          cell: (info) => {
                              const entry = info.row.original;
                              return (
                                  <Link
                                      to="/house/assets/$assetId"
                                      params={{ assetId: entry.asset_id }}
                                      className="inline-flex max-w-[180px] truncate font-medium text-[var(--accent)] hover:underline"
                                  >
                                      {entry.asset_name ??
                                          opts.assetMap?.get(entry.asset_id) ??
                                          entry.asset_id}
                                  </Link>
                              );
                          },
                      },
                  ),
              ]),
        historyCol.accessor((row) => row.provider ?? "", {
            id: "provider",
            header: "Provider",
            cell: (info) => (
                <span className="text-[var(--text-secondary)]">{info.row.original.provider || "—"}</span>
            ),
        }),
    ];
}

function buildAssetSpecColumns(onSourceClick: (sourceRef: string) => void) {
    return [
        specCol.accessor((row) => formatSpecKey(row.spec_key), {
            id: "spec",
            header: "Specification",
            cell: (info) => <span className="font-medium text-[var(--text-primary)]">{info.getValue()}</span>,
        }),
        specCol.accessor((row) => formatSpecValue(row.value, row.unit), {
            id: "value",
            header: "Value",
            cell: (info) => (
                <span className="font-mono text-[13px] font-semibold text-[var(--text-primary)]">
                    {info.getValue()}
                </span>
            ),
        }),
        specCol.accessor((row) => row.source_ref ?? "", {
            id: "source",
            header: "Source",
            meta: { align: "right" },
            cell: (info) => {
                const ref = info.row.original.source_ref;
                if (!ref) return <span className="text-[var(--text-muted)]">—</span>;
                return (
                    <button
                        type="button"
                        onClick={() => onSourceClick(ref)}
                        className="cursor-pointer truncate font-mono text-[11px] text-[var(--accent)] hover:underline"
                    >
                        {ref}
                    </button>
                );
            },
        }),
    ];
}

export function HouseDevicesTable({
    rows,
    renderCard,
    emptyState,
}: {
    rows: HouseDeviceRow[];
    renderCard: (row: HouseDeviceRow) => ReactNode;
    emptyState?: ReactNode;
}) {
    const navigate = useNavigate();

    return (
        <HouseDataTable
            data={rows}
            columns={DEVICE_COLUMNS}
            getRowId={(row) => row.asset.id}
            onRowClick={(row) =>
                void navigate({ to: "/house/assets/$assetId", params: { assetId: row.asset.id } })
            }
            renderMobileCard={renderCard}
            emptyState={emptyState}
        />
    );
}

export function HouseMaintenanceTasksSection({
    filterAssetIds,
    defaultAssetId,
}: {
    filterAssetIds?: Set<string> | null;
    defaultAssetId?: string;
}) {
    const qc = useQueryClient();
    const [nowMs] = useState(() => Date.now());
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

    const activeTasks = useMemo(() => scopedTasks.filter((t) => t.status === "active"), [scopedTasks]);
    const pausedTasks = useMemo(() => scopedTasks.filter((t) => t.status === "paused"), [scopedTasks]);

    const visibleTasks = useMemo(() => {
        if (statusFilter === "active") return activeTasks;
        if (statusFilter === "paused") return pausedTasks;
        return scopedTasks;
    }, [statusFilter, activeTasks, pausedTasks, scopedTasks]);

    return (
        <>
            <div className="space-y-3">
                <MaintenanceTasksTable
                    tasks={visibleTasks}
                    nowMs={nowMs}
                    busyTaskId={completeMut.isPending ? (completeMut.variables?.id ?? null) : null}
                    onComplete={(t) => completeMut.mutate(t)}
                    onEdit={(t) => {
                        setEditingTask(t);
                        setModalOpen(true);
                    }}
                    searchPlaceholder="Filter maintenance todos…"
                    toolbarRight={
                        <div className="flex flex-wrap items-center gap-2">
                            {pausedTasks.length > 0 && (
                                <SegmentedControl<"active" | "paused" | "all">
                                    value={statusFilter}
                                    onChange={setStatusFilter}
                                    size="xs"
                                    tone="accent"
                                    ariaLabel="Maintenance task filter"
                                    options={[
                                        { value: "active", label: `Active (${activeTasks.length})` },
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
                                Add Todo
                            </Button>
                        </div>
                    }
                    emptyState={
                        <EmptyState
                            title={
                                filterAssetIds
                                    ? "No todos for this system"
                                    : statusFilter === "paused"
                                      ? "No paused todos"
                                      : "No maintenance todos yet"
                            }
                            description="Add recurring reminders for HVAC filters, softener salt, water heater flushes, or annual checks."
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
                                    Add Todo
                                </Button>
                            }
                        />
                    }
                />
            </div>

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

export function MaintenanceTasksTable({
    tasks,
    nowMs,
    hideAssetColumn = false,
    busyTaskId = null,
    onComplete,
    onEdit,
    searchPlaceholder,
    toolbarRight,
    emptyState,
}: {
    tasks: HouseMaintenanceTask[];
    nowMs: number;
    hideAssetColumn?: boolean;
    busyTaskId?: string | null;
    onComplete: (task: HouseMaintenanceTask) => void;
    onEdit: (task: HouseMaintenanceTask) => void;
    searchPlaceholder?: string;
    toolbarRight?: ReactNode;
    emptyState?: ReactNode;
}) {
    const columns = buildMaintenanceTaskColumns({
        nowMs,
        hideAssetColumn,
        busyTaskId,
        onComplete,
        onEdit,
    });

    return (
        <HouseDataTable
            data={tasks}
            columns={columns}
            initialSorting={[{ id: "due", desc: false }]}
            getRowId={(row) => row.id}
            searchPlaceholder={searchPlaceholder}
            toolbarRight={toolbarRight}
            emptyState={emptyState}
            renderMobileCard={(task) => (
                <MaintenanceTaskCard
                    task={task}
                    nowMs={nowMs}
                    hideAssetLink={hideAssetColumn}
                    busy={busyTaskId === task.id}
                    onComplete={onComplete}
                    onEdit={onEdit}
                />
            )}
        />
    );
}

export function ServiceHistoryTable({
    entries,
    assetMap,
    hideAssetColumn = false,
    searchPlaceholder,
    toolbarRight,
    emptyState,
}: {
    entries: HouseMaintenanceEntry[];
    assetMap?: Map<string, string>;
    hideAssetColumn?: boolean;
    searchPlaceholder?: string;
    toolbarRight?: ReactNode;
    emptyState?: ReactNode;
}) {
    const columns = buildServiceHistoryColumns({ assetMap, hideAssetColumn });

    return (
        <HouseDataTable
            data={entries}
            columns={columns}
            initialSorting={[{ id: "date", desc: true }]}
            getRowId={(row) => row.id}
            searchPlaceholder={searchPlaceholder}
            toolbarRight={toolbarRight}
            emptyState={emptyState}
            renderMobileCard={(e) => (
                <div className="sentinel-surface-card rounded-xl p-3.5">
                    <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 text-[13.5px] font-semibold text-[var(--text-primary)]">
                            {e.work_performed}
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                            {formatShortDate(e.service_date) ?? e.service_date ?? "Undated"}
                        </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)]">
                        {!hideAssetColumn && (
                            <Link
                                to="/house/assets/$assetId"
                                params={{ assetId: e.asset_id }}
                                className="font-medium text-[var(--accent)] hover:underline"
                            >
                                {e.asset_name ?? assetMap?.get(e.asset_id) ?? e.asset_id}
                            </Link>
                        )}
                        {e.provider && (
                            <span>
                                {!hideAssetColumn ? "· " : ""}
                                {e.provider}
                            </span>
                        )}
                    </div>
                    {e.notes && (
                        <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                            {e.notes}
                        </p>
                    )}
                </div>
            )}
        />
    );
}

export function AssetSpecsTable({
    specs,
    onSourceClick,
}: {
    specs: HouseAssetSpecification[];
    onSourceClick: (sourceRef: string) => void;
}) {
    const columns = buildAssetSpecColumns(onSourceClick);

    return (
        <HouseDataTable
            data={specs}
            columns={columns}
            getRowId={(row) => row.id}
            compact
            searchPlaceholder={specs.length >= 6 ? "Filter specs…" : undefined}
            renderMobileCard={(sp) => (
                <div className="flex flex-col gap-1 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3">
                    <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        {formatSpecKey(sp.spec_key)}
                    </div>
                    <div className="font-mono text-[14px] font-semibold text-[var(--text-primary)]">
                        {formatSpecValue(sp.value, sp.unit)}
                    </div>
                    {sp.source_ref && (
                        <button
                            type="button"
                            onClick={() => onSourceClick(sp.source_ref ?? "")}
                            className="w-fit cursor-pointer truncate font-mono text-[11px] text-[var(--accent)] hover:underline"
                        >
                            Source: {sp.source_ref}
                        </button>
                    )}
                </div>
            )}
        />
    );
}
