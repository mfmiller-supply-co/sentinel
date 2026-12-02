import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calendar, CheckCircle2, PauseCircle, PlayCircle, Trash2 } from "lucide-react";
import { api, sentinelQueries, type HouseAsset, type HouseMaintenanceTask } from "../../api/client";
import { hapticTap } from "../../pwa/nativeCapabilities";
import { toast } from "../../store/toastStore";
import { Button, ModalDialog, SegmentedControl } from "../ui";

const CADENCE_PRESETS: Array<{ days: number; label: string }> = [
    { days: 30, label: "Monthly" },
    { days: 90, label: "Quarterly" },
    { days: 180, label: "6 Months" },
    { days: 365, label: "Yearly" },
];

function toDateInputValue(iso?: string | null): string {
    if (!iso) return "";
    const match = iso.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match?.[1]) return match[1];
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    return new Date(ts).toISOString().slice(0, 10);
}

function addDaysDateString(days: number): string {
    const dt = new Date(Date.now() + days * 86_400_000);
    return dt.toISOString().slice(0, 10);
}

function MaintenanceTaskForm({
    task,
    defaultAssetId,
    lockedAssetId,
    assets,
    onClose,
}: {
    task: HouseMaintenanceTask | null;
    defaultAssetId?: string;
    lockedAssetId?: string;
    assets: HouseAsset[];
    onClose: () => void;
}) {
    const qc = useQueryClient();
    const isEdit = Boolean(task);

    const [assetId, setAssetId] = useState(
        lockedAssetId ?? task?.asset_id ?? defaultAssetId ?? assets[0]?.id ?? "",
    );
    const [title, setTitle] = useState(task?.title ?? "");
    const [description, setDescription] = useState(task?.description ?? "");
    const [recurrenceDays, setRecurrenceDays] = useState(
        task?.recurrence_days != null ? String(task.recurrence_days) : "90",
    );
    const [nextDueDate, setNextDueDate] = useState(() =>
        task?.next_due_at ? toDateInputValue(task.next_due_at) : addDaysDateString(90),
    );
    const [status, setStatus] = useState<"active" | "paused">(
        task?.status === "paused" ? "paused" : "active",
    );
    const [confirmDelete, setConfirmDelete] = useState(false);

    const invalidateAll = async () => {
        await Promise.all([
            qc.invalidateQueries({ queryKey: ["house-maintenance-tasks"] }),
            qc.invalidateQueries({ queryKey: ["house-maintenance-entries"] }),
            qc.invalidateQueries({ queryKey: ["house-overview"] }),
            qc.invalidateQueries({ queryKey: ["house-asset"] }),
            qc.invalidateQueries({ queryKey: ["house-asset-detail"] }),
        ]);
    };

    const saveMut = useMutation({
        mutationFn: async () => {
            const parsedDays = Number.parseInt(recurrenceDays, 10);
            return api.houseUpsertMaintenanceTask({
                id: task?.id ?? null,
                asset_id: assetId,
                title: title.trim(),
                description: description.trim() || null,
                recurrence_days: Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : null,
                next_due_at: nextDueDate.trim(),
                status,
            });
        },
        onSuccess: async (saved) => {
            hapticTap();
            toast.ok(isEdit ? `Updated "${saved.title}"` : `Added "${saved.title}"`);
            await invalidateAll();
            onClose();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save maintenance task");
        },
    });

    const deleteMut = useMutation({
        mutationFn: async () => {
            if (!task) return;
            await api.houseDeleteMaintenanceTask(task.id);
        },
        onSuccess: async () => {
            hapticTap();
            toast.ok(`Deleted "${task?.title ?? "task"}"`);
            await invalidateAll();
            onClose();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not delete task");
        },
    });

    const parsedDaysNum = Number.parseInt(recurrenceDays, 10);
    const canSave = Boolean(assetId && title.trim() && !saveMut.isPending && !deleteMut.isPending);

    return (
        <div className="space-y-4 text-[14px] sm:text-xs">
            {/* Equipment selector (hidden if locked to a single asset detail page) */}
            {!lockedAssetId && (
                <label className="block space-y-1.5">
                    <span className="font-semibold text-[var(--text-primary)]">Equipment</span>
                    <select
                        value={assetId}
                        onChange={(e) => setAssetId(e.target.value)}
                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] sm:h-9 sm:text-xs"
                    >
                        <option value="" disabled>
                            Choose equipment…
                        </option>
                        {assets.map((a) => (
                            <option key={a.id} value={a.id}>
                                {a.name}
                                {a.location_text ? ` — ${a.location_text}` : ""}
                            </option>
                        ))}
                    </select>
                </label>
            )}

            {/* Task Title */}
            <label className="block space-y-1.5">
                <span className="font-semibold text-[var(--text-primary)]">Task Title</span>
                <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Replace 16×25×4 MERV-11 HVAC air filter"
                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] sm:h-9 sm:text-xs"
                />
            </label>

            {/* Quick Cadence Presets + Custom Interval + Next Due Date */}
            <div className="space-y-2">
                <span className="block font-semibold text-[var(--text-primary)]">Repeat Schedule</span>
                <div className="flex flex-wrap gap-1.5">
                    {CADENCE_PRESETS.map((preset) => {
                        const active = parsedDaysNum === preset.days;
                        return (
                            <button
                                key={preset.days}
                                type="button"
                                onClick={() => {
                                    setRecurrenceDays(String(preset.days));
                                    if (!isEdit) {
                                        setNextDueDate(addDaysDateString(preset.days));
                                    }
                                }}
                                className={`sentinel-btn h-8 cursor-pointer rounded-full border px-3 text-[12px] font-medium transition-colors sm:h-7 sm:text-[11.5px] ${
                                    active
                                        ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {preset.label}
                            </button>
                        );
                    })}
                    <button
                        type="button"
                        onClick={() => setRecurrenceDays("")}
                        className={`sentinel-btn h-8 cursor-pointer rounded-full border px-3 text-[12px] font-medium transition-colors sm:h-7 sm:text-[11.5px] ${
                            !recurrenceDays.trim()
                                ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        One-time
                    </button>
                </div>

                <div className="grid gap-3 pt-1 sm:grid-cols-2">
                    <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                            Every (days)
                        </span>
                        <input
                            type="number"
                            min={1}
                            max={3650}
                            value={recurrenceDays}
                            onChange={(e) => setRecurrenceDays(e.target.value)}
                            placeholder="Blank for one-time"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] sm:h-9 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--text-secondary)]">
                            <Calendar className="h-3 w-3" />
                            Next Due Date
                        </span>
                        <input
                            type="date"
                            value={nextDueDate}
                            onChange={(e) => setNextDueDate(e.target.value)}
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[15px] text-[var(--text-primary)] sm:h-9 sm:text-xs"
                        />
                    </label>
                </div>
            </div>

            {/* Instructions / Parts / Procedure Notes */}
            <label className="block space-y-1.5">
                <span className="font-semibold text-[var(--text-primary)]">Steps, Parts &amp; Notes</span>
                <textarea
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Part numbers, filter size, shutoff steps, or contractor notes…"
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[15px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] sm:p-2.5 sm:text-xs"
                />
            </label>

            {/* Status toggle when editing */}
            {isEdit && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/40 px-3 py-2.5">
                    <div>
                        <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            Reminder Status
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">
                            Paused tasks stay saved without sending push reminders.
                        </div>
                    </div>
                    <SegmentedControl<"active" | "paused">
                        value={status}
                        onChange={setStatus}
                        size="xs"
                        tone="accent"
                        ariaLabel="Task reminder status"
                        options={[
                            {
                                value: "active",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <PlayCircle className="h-3 w-3" />
                                        Active
                                    </span>
                                ),
                            },
                            {
                                value: "paused",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <PauseCircle className="h-3 w-3" />
                                        Paused
                                    </span>
                                ),
                            },
                        ]}
                    />
                </div>
            )}

            {/* Footer actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-3">
                {isEdit ? (
                    confirmDelete ? (
                        <div className="flex items-center gap-1.5">
                            <Button
                                size="sm"
                                variant="danger"
                                disabled={deleteMut.isPending}
                                onClick={() => deleteMut.mutate()}
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                                {deleteMut.isPending ? "Deleting…" : "Confirm Delete"}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                                Keep
                            </Button>
                        </div>
                    ) : (
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmDelete(true)}
                            className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete Task
                        </Button>
                    )
                ) : (
                    <span />
                )}

                <div className="flex items-center gap-2">
                    <Button size="sm" variant="ghost" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button size="sm" variant="primary" disabled={!canSave} onClick={() => saveMut.mutate()}>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {saveMut.isPending ? "Saving…" : isEdit ? "Save Changes" : "Create Task"}
                    </Button>
                </div>
            </div>
        </div>
    );
}

export function MaintenanceTaskModal({
    open,
    onOpenChange,
    task = null,
    defaultAssetId,
    lockedAssetId,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    task?: HouseMaintenanceTask | null;
    defaultAssetId?: string;
    lockedAssetId?: string;
}) {
    const { data: assets = [] } = useQuery(sentinelQueries.houseAssets(null));

    return (
        <ModalDialog
            open={open}
            onOpenChange={onOpenChange}
            title={task ? "Edit Recurring Service Task" : "New Recurring Service Task"}
            description={
                task
                    ? "Update cadence, next due date, instructions, or pause push reminders."
                    : "Schedule recurring upkeep with automatic daytime push reminders 3 days before it's due."
            }
            size="md"
        >
            {open && (
                <MaintenanceTaskForm
                    key={task?.id ?? `new-${lockedAssetId ?? defaultAssetId ?? "any"}`}
                    task={task}
                    defaultAssetId={defaultAssetId}
                    lockedAssetId={lockedAssetId}
                    assets={assets}
                    onClose={() => onOpenChange(false)}
                />
            )}
        </ModalDialog>
    );
}
