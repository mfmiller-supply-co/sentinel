import { useSortable } from "@dnd-kit/react/sortable";
import { Link } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, GripVertical, UserCheck } from "lucide-react";
import type { HouseholdMemberSummary, Resource } from "../../api/client";
import { AssignedMembersPills, readAssignedUserIds } from "../DeviceAssignmentEditor";
import { CLIMATE_SORTABLE_TRANSITION, asBool, asNum, asState } from "./climateHelpers";

export function SortableRoomSensorCard({
    sensor,
    index,
    totalCount,
    avgIndoorF,
    reorderMode,
    members = [],
    onAssign,
    onMoveOrder,
}: {
    sensor: Resource;
    index: number;
    totalCount: number;
    avgIndoorF: number | null;
    reorderMode: boolean;
    members?: HouseholdMemberSummary[];
    onAssign?: () => void;
    onMoveOrder: (delta: -1 | 1) => void;
}) {
    const { ref, handleRef, isDragging } = useSortable({
        id: sensor.id,
        index,
        group: "room_sensors",
        type: "room_sensor",
        transition: CLIMATE_SORTABLE_TRANSITION,
    });

    const st = asState(sensor);
    const tf = asNum(st.current_temp_f);
    const occ = asBool(st.occupied);
    const delta = tf !== null && avgIndoorF !== null ? Math.round((tf - avgIndoorF) * 10) / 10 : null;

    const inner = (
        <div className="flex w-full items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
                {reorderMode && (
                    <button
                        ref={handleRef}
                        type="button"
                        aria-label={`Drag to reorder ${sensor.name}`}
                        className="flex h-8 w-8 shrink-0 cursor-grab items-center justify-center rounded-xl border border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)] active:cursor-grabbing"
                        style={{ touchAction: "none" }}
                    >
                        <GripVertical className="h-4 w-4" />
                    </button>
                )}
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                                occ
                                    ? "bg-[var(--status-ok)] shadow-[0_0_8px_color-mix(in_srgb,var(--status-ok)_65%,transparent)]"
                                    : "bg-[var(--border-strong)]"
                            }`}
                        />
                        <span className="truncate text-sm font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                            {sensor.name}
                        </span>
                    </div>
                    <div className="mt-0.5 pl-4 text-[11px] text-[var(--text-muted)]">
                        {occ ? "Occupied" : "Clear"}
                        {delta !== null && Math.abs(delta) >= 0.3
                            ? ` · ${delta > 0 ? `+${delta}°` : `${delta}°`}`
                            : ""}
                    </div>
                    <div className="mt-1 pl-4">
                        <AssignedMembersPills resource={sensor} members={members} />
                    </div>
                </div>
            </div>

            {reorderMode ? (
                <div className="flex shrink-0 items-center gap-1">
                    <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => onMoveOrder(-1)}
                        aria-label={`Move ${sensor.name} up`}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] disabled:opacity-30"
                    >
                        <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        disabled={index === totalCount - 1}
                        onClick={() => onMoveOrder(1)}
                        aria-label={`Move ${sensor.name} down`}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] disabled:opacity-30"
                    >
                        <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                </div>
            ) : (
                <div className="flex shrink-0 items-center gap-2">
                    {onAssign && (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onAssign();
                            }}
                            title={`Assign ${sensor.name} to a family member`}
                            aria-label={`Assign ${sensor.name} to a family member`}
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border transition ${
                                readAssignedUserIds(sensor).length > 0
                                    ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <UserCheck className="h-3.5 w-3.5" />
                        </button>
                    )}
                    <div className="font-mono text-2xl font-medium tracking-tight tabular-nums text-[var(--text-primary)]">
                        {tf !== null ? `${tf.toFixed(1)}°` : "—"}
                    </div>
                </div>
            )}
        </div>
    );

    if (reorderMode) {
        return (
            <div
                ref={ref}
                className={`sentinel-surface-card flex items-center rounded-2xl px-4 py-3.5 ring-1 ring-[var(--accent)]/40 transition ${
                    isDragging ? "opacity-45 ring-2 ring-[var(--accent)]" : ""
                }`}
            >
                {inner}
            </div>
        );
    }

    return (
        <Link
            ref={ref}
            to="/resources/$resourceId"
            params={{ resourceId: sensor.id }}
            className="group sentinel-surface-card flex items-center rounded-2xl px-4 py-3.5 transition hover:border-[var(--border-strong)]"
        >
            {inner}
        </Link>
    );
}
