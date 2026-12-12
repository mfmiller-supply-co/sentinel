import { Trash2 } from "lucide-react";
import type {
    AutomationCompareOp,
    AutomationCondition,
    AutomationDefinition,
    Resource,
} from "../../api/client";
import { Button } from "../ui";
import {
    COMMON_EVENT_PRESETS,
    COMMON_STATE_FIELDS,
    COMPARE_OP_LABELS,
    WEEKDAY_KEYS,
    WEEKDAY_LABELS,
    buildLocalScheduleExpr,
    buildSolarScheduleExpr,
    parseLocalScheduleExpr,
    type AutomationAction,
    type AutomationTrigger,
    type SentinelFlowNode,
} from "./flowModel";

interface HueSceneOption {
    id: string;
    name: string;
}

function getResourceScenes(res: Resource | undefined): HueSceneOption[] {
    if (!res || typeof res.state !== "object" || res.state === null) return [];
    const s = (res.state as Record<string, unknown>).scenes;
    return Array.isArray(s) ? (s as HueSceneOption[]) : [];
}

function parseScalarValue(raw: string): unknown {
    const trimmed = raw.trim();
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    if (trimmed.length > 0 && Number.isFinite(Number(trimmed))) return Number(trimmed);
    return trimmed;
}

interface NodeInspectorProps {
    node: SentinelFlowNode | null;
    draft: AutomationDefinition;
    resources: Resource[];
    onUpdateTrigger: (nodeId: string, next: AutomationTrigger) => void;
    onUpdateCondition: (nodeId: string, next: AutomationCondition) => void;
    onUpdateAction: (nodeId: string, next: AutomationAction) => void;
    onDeleteNode: (nodeId: string) => void;
    onUpdatePolicy: (patch: Partial<AutomationDefinition["policy"]>) => void;
    onUpdateDescription: (description: string) => void;
}

export function NodeInspector({
    node,
    draft,
    resources,
    onUpdateTrigger,
    onUpdateCondition,
    onUpdateAction,
    onDeleteNode,
    onUpdatePolicy,
    onUpdateDescription,
}: NodeInspectorProps) {
    if (!node) {
        return (
            <div className="space-y-4">
                <div>
                    <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--accent)]">
                        Flow Settings & Guardrails
                    </div>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                        Click any node on the canvas to configure it, or tune execution guardrails below.
                    </p>
                </div>

                <div>
                    <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Description
                    </label>
                    <textarea
                        rows={2}
                        value={draft.description ?? ""}
                        onChange={(e) => onUpdateDescription(e.target.value)}
                        placeholder="What does this automation do?"
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Cooldown (s)
                        </label>
                        <input
                            type="number"
                            min={0}
                            value={draft.policy.cooldown_seconds}
                            onChange={(e) =>
                                onUpdatePolicy({
                                    cooldown_seconds: Math.max(0, Number(e.target.value) || 0),
                                })
                            }
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Debounce (s)
                        </label>
                        <input
                            type="number"
                            min={0}
                            value={draft.policy.debounce_seconds}
                            onChange={(e) =>
                                onUpdatePolicy({
                                    debounce_seconds: Math.max(0, Number(e.target.value) || 0),
                                })
                            }
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Max Concurrency
                        </label>
                        <input
                            type="number"
                            min={1}
                            max={16}
                            value={draft.policy.max_concurrency}
                            onChange={(e) =>
                                onUpdatePolicy({
                                    max_concurrency: Math.max(1, Number(e.target.value) || 1),
                                })
                            }
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Loop Max Depth
                        </label>
                        <input
                            type="number"
                            min={1}
                            max={16}
                            value={draft.policy.max_chain_depth}
                            onChange={(e) =>
                                onUpdatePolicy({
                                    max_chain_depth: Math.max(1, Number(e.target.value) || 1),
                                })
                            }
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                </div>

                <div>
                    <label className="mb-1.5 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        On Step Failure
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                        {(["stop", "continue"] as const).map((fp) => (
                            <button
                                key={fp}
                                type="button"
                                onClick={() => onUpdatePolicy({ on_failure: fp })}
                                className={`h-9 cursor-pointer rounded-xl border text-xs font-semibold capitalize transition ${
                                    draft.policy.on_failure === fp
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                }`}
                            >
                                {fp === "stop" ? "Stop Flow" : "Continue"}
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        );
    }

    const { data } = node;

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                <div>
                    <div className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-[var(--accent)]">
                        {data.role === "trigger"
                            ? "Trigger Node"
                            : data.role === "condition"
                              ? "Condition Gate"
                              : `Action · Step ${data.stepIndex}`}
                    </div>
                    <div className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
                        {data.title}
                    </div>
                </div>
                <Button size="sm" variant="danger" title="Delete node" onClick={() => onDeleteNode(node.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                </Button>
            </div>

            {data.role === "trigger" && (
                <TriggerEditor
                    trigger={data.trigger}
                    resources={resources}
                    onChange={(next) => onUpdateTrigger(node.id, next)}
                />
            )}

            {data.role === "condition" && (
                <ConditionEditor
                    condition={data.condition}
                    resources={resources}
                    onChange={(next) => onUpdateCondition(node.id, next)}
                />
            )}

            {data.role === "action" && (
                <ActionEditor
                    action={data.action}
                    resources={resources}
                    onChange={(next) => onUpdateAction(node.id, next)}
                />
            )}
        </div>
    );
}

function TriggerEditor({
    trigger,
    resources,
    onChange,
}: {
    trigger: AutomationTrigger;
    resources: Resource[];
    onChange: (next: AutomationTrigger) => void;
}) {
    return (
        <div className="space-y-3.5">
            <div>
                <label className="mb-1.5 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Trigger Type
                </label>
                <div className="grid grid-cols-3 gap-1">
                    {(
                        [
                            { id: "schedule", label: "Schedule" },
                            { id: "event", label: "Event" },
                            { id: "state_transition", label: "State" },
                        ] as const
                    ).map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => {
                                if (t.id === trigger.type) return;
                                if (t.id === "schedule") {
                                    onChange({ type: "schedule", expression: "local:18:30" });
                                } else if (t.id === "event") {
                                    onChange({
                                        type: "event",
                                        event_type: "motion.detected",
                                        resource_id: null,
                                    });
                                } else {
                                    onChange({
                                        type: "state_transition",
                                        resource_id: resources[0]?.id ?? "",
                                        field: "on",
                                        from: null,
                                        to: true,
                                    });
                                }
                            }}
                            className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold transition ${
                                trigger.type === t.id
                                    ? "border-[var(--status-warn)]/70 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                            }`}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
            </div>

            {trigger.type === "schedule" &&
                (() => {
                    const parsed = parseLocalScheduleExpr(trigger.expression);
                    const solarMode =
                        parsed.mode === "sunrise" || parsed.mode === "sunset" ? parsed.mode : null;
                    const toggleDay = (d: string) => {
                        const next = parsed.days.includes(d)
                            ? parsed.days.filter((x) => x !== d)
                            : [...parsed.days, d];
                        onChange({
                            type: "schedule",
                            expression: solarMode
                                ? buildSolarScheduleExpr(solarMode, parsed.offsetMinutes, next)
                                : buildLocalScheduleExpr(parsed.hhmm, next),
                        });
                    };

                    return (
                        <div className="space-y-3">
                            <div className="grid grid-cols-2 gap-1.5">
                                <button
                                    type="button"
                                    onClick={() =>
                                        onChange({
                                            type: "schedule",
                                            expression: buildLocalScheduleExpr(parsed.hhmm, parsed.days),
                                        })
                                    }
                                    className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold ${
                                        parsed.mode === "local"
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    Clock Time
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        onChange({
                                            type: "schedule",
                                            expression: buildSolarScheduleExpr(
                                                "sunset",
                                                parsed.offsetMinutes,
                                                parsed.days,
                                            ),
                                        })
                                    }
                                    className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold ${
                                        parsed.mode === "sunset"
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    Sunset
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        onChange({
                                            type: "schedule",
                                            expression: buildSolarScheduleExpr(
                                                "sunrise",
                                                parsed.offsetMinutes,
                                                parsed.days,
                                            ),
                                        })
                                    }
                                    className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold ${
                                        parsed.mode === "sunrise"
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    Sunrise
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        onChange({
                                            type: "schedule",
                                            expression: `every:${parsed.everySecs}s`,
                                        })
                                    }
                                    className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold ${
                                        parsed.mode === "every"
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    Interval
                                </button>
                            </div>

                            {parsed.mode === "every" ? (
                                <div>
                                    <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Repeat Every
                                    </label>
                                    <div className="flex flex-wrap gap-1.5">
                                        {[
                                            { label: "1m", secs: 60 },
                                            { label: "5m", secs: 300 },
                                            { label: "15m", secs: 900 },
                                            { label: "30m", secs: 1800 },
                                            { label: "1h", secs: 3600 },
                                        ].map((p) => (
                                            <button
                                                key={p.secs}
                                                type="button"
                                                onClick={() =>
                                                    onChange({
                                                        type: "schedule",
                                                        expression: `every:${p.secs}s`,
                                                    })
                                                }
                                                className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                                                    parsed.everySecs === p.secs
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                                }`}
                                            >
                                                {p.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            ) : (
                                <>
                                    {solarMode ? (
                                        <div>
                                            <label className="mb-1.5 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                Offset
                                            </label>
                                            <div className="flex flex-wrap gap-1.5">
                                                {[-30, -15, 0, 15, 30, 60].map((mins) => (
                                                    <button
                                                        key={mins}
                                                        type="button"
                                                        onClick={() =>
                                                            onChange({
                                                                type: "schedule",
                                                                expression: buildSolarScheduleExpr(
                                                                    solarMode,
                                                                    mins,
                                                                    parsed.days,
                                                                ),
                                                            })
                                                        }
                                                        className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                                                            parsed.offsetMinutes === mins
                                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                                        }`}
                                                    >
                                                        {mins === 0
                                                            ? "Exact"
                                                            : mins > 0
                                                              ? `+${mins}m`
                                                              : `−${Math.abs(mins)}m`}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    ) : (
                                        <div>
                                            <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                Time (Local)
                                            </label>
                                            <input
                                                type="time"
                                                value={parsed.hhmm}
                                                onChange={(e) =>
                                                    onChange({
                                                        type: "schedule",
                                                        expression: buildLocalScheduleExpr(
                                                            e.target.value,
                                                            parsed.days,
                                                        ),
                                                    })
                                                }
                                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-sm font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                                            />
                                        </div>
                                    )}
                                    <div>
                                        <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            <span>Days</span>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    onChange({
                                                        type: "schedule",
                                                        expression: solarMode
                                                            ? buildSolarScheduleExpr(
                                                                  solarMode,
                                                                  parsed.offsetMinutes,
                                                                  [],
                                                              )
                                                            : `local:${parsed.hhmm}`,
                                                    })
                                                }
                                                className="cursor-pointer text-[var(--accent)] hover:underline"
                                            >
                                                Every day
                                            </button>
                                        </div>
                                        <div className="grid grid-cols-7 gap-1">
                                            {WEEKDAY_KEYS.map((d) => {
                                                const active =
                                                    parsed.days.length === 0 || parsed.days.includes(d);
                                                return (
                                                    <button
                                                        key={d}
                                                        type="button"
                                                        onClick={() => toggleDay(d)}
                                                        className={`flex h-8 cursor-pointer items-center justify-center rounded-lg border text-xs font-bold transition ${
                                                            active
                                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                                                        }`}
                                                    >
                                                        {WEEKDAY_LABELS[d]}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    );
                })()}

            {trigger.type === "event" && (
                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Event Preset
                        </label>
                        <select
                            value={
                                COMMON_EVENT_PRESETS.some((p) => p.value === trigger.event_type)
                                    ? trigger.event_type
                                    : "__custom__"
                            }
                            onChange={(e) => {
                                if (e.target.value !== "__custom__") {
                                    onChange({ ...trigger, event_type: e.target.value });
                                }
                            }}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                            {COMMON_EVENT_PRESETS.map((p) => (
                                <option key={p.value} value={p.value}>
                                    [{p.category}] {p.label}
                                </option>
                            ))}
                            <option value="__custom__">Custom event type...</option>
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Event Key
                        </label>
                        <input
                            value={trigger.event_type}
                            onChange={(e) => onChange({ ...trigger, event_type: e.target.value })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Specific Device (Optional)
                        </label>
                        <select
                            value={trigger.resource_id ?? ""}
                            onChange={(e) =>
                                onChange({
                                    ...trigger,
                                    resource_id: e.target.value || null,
                                })
                            }
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                            <option value="">Any device emitting this event</option>
                            {resources.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} ({r.kind})
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
            )}

            {trigger.type === "state_transition" && (
                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Watched Device
                        </label>
                        <select
                            value={trigger.resource_id}
                            onChange={(e) => onChange({ ...trigger, resource_id: e.target.value })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                            {resources.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} ({r.kind})
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            State Field
                        </label>
                        <select
                            value={trigger.field}
                            onChange={(e) => onChange({ ...trigger, field: e.target.value })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                            {COMMON_STATE_FIELDS.map((f) => (
                                <option key={f.value} value={f.value}>
                                    {f.label} ({f.value})
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            New Value (true / false / text / number)
                        </label>
                        <input
                            value={String(trigger.to ?? "")}
                            onChange={(e) => onChange({ ...trigger, to: parseScalarValue(e.target.value) })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                </div>
            )}
        </div>
    );
}

function ConditionEditor({
    condition,
    resources,
    onChange,
}: {
    condition: AutomationCondition;
    resources: Resource[];
    onChange: (next: AutomationCondition) => void;
}) {
    return (
        <div className="space-y-3.5">
            <div>
                <label className="mb-1.5 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Gate Type
                </label>
                <div className="grid grid-cols-3 gap-1">
                    {(
                        [
                            { id: "time_window", label: "Time" },
                            { id: "resource_state_compare", label: "Threshold" },
                            { id: "resource_state_equals", label: "Equals" },
                        ] as const
                    ).map((c) => (
                        <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                                if (c.id === condition.type) return;
                                if (c.id === "time_window") {
                                    onChange({
                                        type: "time_window",
                                        start_hhmm: "18:00",
                                        end_hhmm: "06:30",
                                    });
                                } else if (c.id === "resource_state_compare") {
                                    onChange({
                                        type: "resource_state_compare",
                                        resource_id: resources[0]?.id ?? "",
                                        field: "current_temp_f",
                                        op: "gt",
                                        value: 72,
                                    });
                                } else {
                                    onChange({
                                        type: "resource_state_equals",
                                        resource_id: resources[0]?.id ?? "",
                                        field: "on",
                                        expected: true,
                                    });
                                }
                            }}
                            className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold transition ${
                                condition.type === c.id
                                    ? "border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                            }`}
                        >
                            {c.label}
                        </button>
                    ))}
                </div>
            </div>

            {condition.type === "time_window" && (
                <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                        <div>
                            <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                After (Local)
                            </label>
                            <input
                                type="time"
                                value={condition.start_hhmm}
                                onChange={(e) => onChange({ ...condition, start_hhmm: e.target.value })}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Until (Local)
                            </label>
                            <input
                                type="time"
                                value={condition.end_hhmm}
                                onChange={(e) => onChange({ ...condition, end_hhmm: e.target.value })}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                            />
                        </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {[
                            { label: "Night (6PM–6:30AM)", s: "18:00", e: "06:30" },
                            { label: "Daytime (7AM–7PM)", s: "07:00", e: "19:00" },
                            { label: "Late (10PM–6AM)", s: "22:00", e: "06:00" },
                        ].map((p) => (
                            <button
                                key={p.label}
                                type="button"
                                onClick={() =>
                                    onChange({
                                        type: "time_window",
                                        start_hhmm: p.s,
                                        end_hhmm: p.e,
                                    })
                                }
                                className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[10.5px] text-[var(--text-secondary)] hover:border-[var(--chart-4)]"
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {condition.type === "resource_state_compare" && (
                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Device / Sensor
                        </label>
                        <select
                            value={condition.resource_id}
                            onChange={(e) => onChange({ ...condition, resource_id: e.target.value })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        >
                            {resources.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} ({r.kind})
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Field
                        </label>
                        <select
                            value={condition.field}
                            onChange={(e) => onChange({ ...condition, field: e.target.value })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        >
                            {COMMON_STATE_FIELDS.map((f) => (
                                <option key={f.value} value={f.value}>
                                    {f.label}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Operator
                        </label>
                        <div className="grid grid-cols-6 gap-1">
                            {(["gt", "gte", "lt", "lte", "eq", "neq"] as AutomationCompareOp[]).map((op) => (
                                <button
                                    key={op}
                                    type="button"
                                    onClick={() => onChange({ ...condition, op })}
                                    className={`h-8 cursor-pointer rounded-lg border font-mono text-xs font-bold ${
                                        condition.op === op
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    {COMPARE_OP_LABELS[op]}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Threshold Value
                        </label>
                        <input
                            value={String(condition.value ?? "")}
                            onChange={(e) =>
                                onChange({
                                    ...condition,
                                    value: parseScalarValue(e.target.value),
                                })
                            }
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                        />
                    </div>
                </div>
            )}

            {condition.type === "resource_state_equals" && (
                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Device
                        </label>
                        <select
                            value={condition.resource_id}
                            onChange={(e) => onChange({ ...condition, resource_id: e.target.value })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        >
                            {resources.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} ({r.kind})
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Field
                        </label>
                        <select
                            value={condition.field}
                            onChange={(e) => onChange({ ...condition, field: e.target.value })}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        >
                            {COMMON_STATE_FIELDS.map((f) => (
                                <option key={f.value} value={f.value}>
                                    {f.label}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Expected Value
                        </label>
                        <input
                            value={String(condition.expected ?? "")}
                            onChange={(e) =>
                                onChange({
                                    ...condition,
                                    expected: parseScalarValue(e.target.value),
                                })
                            }
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                        />
                    </div>
                </div>
            )}
        </div>
    );
}

function ActionEditor({
    action,
    resources,
    onChange,
}: {
    action: AutomationAction;
    resources: Resource[];
    onChange: (next: AutomationAction) => void;
}) {
    const isDelay = action.type === "delay";
    const targetRes =
        action.type === "invoke_command" && action.resource_id
            ? resources.find((r) => r.id === action.resource_id)
            : undefined;
    const scenes = getResourceScenes(targetRes);

    return (
        <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1.5">
                <button
                    type="button"
                    onClick={() => {
                        if (!isDelay) return;
                        onChange({
                            type: "invoke_command",
                            command_name: "switch.set_state",
                            resource_id: resources[0]?.id ?? null,
                            input: { on: true },
                        });
                    }}
                    className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold ${
                        !isDelay
                            ? "border-[var(--status-info)]/70 bg-[var(--status-info-bg)] text-[var(--status-info)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                    }`}
                >
                    Device Command
                </button>
                <button
                    type="button"
                    onClick={() => {
                        if (isDelay) return;
                        onChange({ type: "delay", duration_ms: 300_000 });
                    }}
                    className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold ${
                        isDelay
                            ? "border-[var(--status-info)]/70 bg-[var(--status-info-bg)] text-[var(--status-info)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                    }`}
                >
                    Wait / Delay
                </button>
            </div>

            {action.type === "delay" ? (
                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Duration (seconds, max 3600s)
                        </label>
                        <input
                            type="number"
                            min={1}
                            max={3600}
                            value={Math.round(action.duration_ms / 1000)}
                            onChange={(e) =>
                                onChange({
                                    type: "delay",
                                    duration_ms:
                                        Math.max(1, Math.min(3600, Number(e.target.value) || 1)) * 1000,
                                })
                            }
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                        />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {[
                            { label: "30s", ms: 30_000 },
                            { label: "2m", ms: 120_000 },
                            { label: "5m", ms: 300_000 },
                            { label: "10m", ms: 600_000 },
                            { label: "30m", ms: 1_800_000 },
                        ].map((p) => (
                            <button
                                key={p.ms}
                                type="button"
                                onClick={() => onChange({ type: "delay", duration_ms: p.ms })}
                                className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                                    action.duration_ms === p.ms
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                }`}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                </div>
            ) : (
                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Target Device / Room
                        </label>
                        <select
                            value={action.resource_id ?? ""}
                            onChange={(e) => {
                                const nextId = e.target.value || null;
                                const nextRes = resources.find((r) => r.id === nextId);
                                let nextCmd = action.command_name;
                                let nextInput = action.input;
                                if (
                                    (nextRes?.kind as string) === "thermostat" &&
                                    !nextCmd.startsWith("climate.")
                                ) {
                                    nextCmd = "climate.set_target_temperature";
                                    nextInput = { target_temp_f: 70 };
                                } else if (
                                    ((nextRes?.kind as string) === "light" ||
                                        (nextRes?.kind as string) === "light_group") &&
                                    nextCmd.startsWith("climate.")
                                ) {
                                    nextCmd = "switch.set_state";
                                    nextInput = { on: true };
                                }
                                onChange({
                                    ...action,
                                    resource_id: nextId,
                                    command_name: nextCmd,
                                    input: nextInput,
                                });
                            }}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        >
                            <option value="">Select device...</option>
                            {resources.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} ({r.kind})
                                </option>
                            ))}
                        </select>
                    </div>

                    <div>
                        <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Action
                        </label>
                        <select
                            value={action.command_name}
                            onChange={(e) => {
                                const cmd = e.target.value;
                                const defaults: Record<string, Record<string, unknown>> = {
                                    "switch.set_state": { on: true },
                                    "light.set_brightness": { brightness: 80 },
                                    "light.set_color_temp": { color_temp_k: 2700, brightness: 75 },
                                    "light.set_color": { hue: 30, saturation: 90, brightness: 80 },
                                    "scene.activate": { scene_id: scenes[0]?.id ?? "" },
                                    "climate.set_target_temperature": { target_temp_f: 70 },
                                    "climate.set_mode": { mode: "heat" },
                                };
                                onChange({
                                    ...action,
                                    command_name: cmd,
                                    input: defaults[cmd] ?? {},
                                });
                            }}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        >
                            <option value="switch.set_state">Power On / Off</option>
                            <option value="light.set_brightness">Set Brightness (%)</option>
                            <option value="light.set_color_temp">Set White Temp (K)</option>
                            <option value="light.set_color">Set Color Hue</option>
                            <option value="scene.activate">Activate Hue Scene</option>
                            <option value="climate.set_target_temperature">Set Thermostat Temp (°F)</option>
                            <option value="climate.set_mode">Set Thermostat Mode</option>
                        </select>
                    </div>

                    {/* Smart parameter controls per canonical command */}
                    {action.command_name === "switch.set_state" && (
                        <div className="grid grid-cols-2 gap-1.5">
                            {[
                                { label: "Turn On", val: true },
                                { label: "Turn Off", val: false },
                            ].map((opt) => {
                                const curOn = (action.input as Record<string, unknown>)?.on === true;
                                return (
                                    <button
                                        key={opt.label}
                                        type="button"
                                        onClick={() => onChange({ ...action, input: { on: opt.val } })}
                                        className={`h-9 cursor-pointer rounded-xl border text-xs font-semibold ${
                                            curOn === opt.val
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    {action.command_name === "light.set_brightness" && (
                        <div className="space-y-1.5">
                            <div className="flex justify-between text-xs">
                                <span className="text-[var(--text-muted)]">Brightness</span>
                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                    {Number((action.input as Record<string, unknown>)?.brightness ?? 80)}%
                                </span>
                            </div>
                            <input
                                type="range"
                                min={0}
                                max={100}
                                value={Number((action.input as Record<string, unknown>)?.brightness ?? 80)}
                                onChange={(e) =>
                                    onChange({
                                        ...action,
                                        input: { brightness: Number(e.target.value) },
                                    })
                                }
                                className="w-full accent-[var(--accent)]"
                            />
                        </div>
                    )}

                    {action.command_name === "light.set_color_temp" && (
                        <div className="space-y-2.5">
                            <div className="space-y-1">
                                <div className="flex justify-between text-xs">
                                    <span className="text-[var(--text-muted)]">Kelvin</span>
                                    <span className="font-mono font-semibold">
                                        {Number(
                                            (action.input as Record<string, unknown>)?.color_temp_k ?? 2700,
                                        )}
                                        K
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    min={2000}
                                    max={6500}
                                    step={100}
                                    value={Number(
                                        (action.input as Record<string, unknown>)?.color_temp_k ?? 2700,
                                    )}
                                    onChange={(e) =>
                                        onChange({
                                            ...action,
                                            input: {
                                                ...(action.input as Record<string, unknown>),
                                                color_temp_k: Number(e.target.value),
                                            },
                                        })
                                    }
                                    className="w-full accent-amber-400"
                                />
                            </div>
                            <div className="space-y-1">
                                <div className="flex justify-between text-xs">
                                    <span className="text-[var(--text-muted)]">Brightness</span>
                                    <span className="font-mono font-semibold">
                                        {Number((action.input as Record<string, unknown>)?.brightness ?? 75)}%
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    min={10}
                                    max={100}
                                    value={Number(
                                        (action.input as Record<string, unknown>)?.brightness ?? 75,
                                    )}
                                    onChange={(e) =>
                                        onChange({
                                            ...action,
                                            input: {
                                                ...(action.input as Record<string, unknown>),
                                                brightness: Number(e.target.value),
                                            },
                                        })
                                    }
                                    className="w-full accent-[var(--accent)]"
                                />
                            </div>
                        </div>
                    )}

                    {action.command_name === "light.set_color" && (
                        <div className="space-y-2">
                            <div className="flex justify-between text-xs">
                                <span className="text-[var(--text-muted)]">Color Hue</span>
                                <span className="font-mono font-semibold">
                                    {Number((action.input as Record<string, unknown>)?.hue ?? 30)}°
                                </span>
                            </div>
                            <input
                                type="range"
                                min={0}
                                max={360}
                                value={Number((action.input as Record<string, unknown>)?.hue ?? 30)}
                                onChange={(e) =>
                                    onChange({
                                        ...action,
                                        input: {
                                            hue: Number(e.target.value),
                                            saturation: 92,
                                            brightness: Number(
                                                (action.input as Record<string, unknown>)?.brightness ?? 85,
                                            ),
                                        },
                                    })
                                }
                                className="w-full accent-[var(--accent)]"
                            />
                        </div>
                    )}

                    {action.command_name === "scene.activate" && (
                        <div>
                            <label className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Hue Scene
                            </label>
                            {scenes.length > 0 ? (
                                <select
                                    value={String((action.input as Record<string, unknown>)?.scene_id ?? "")}
                                    onChange={(e) =>
                                        onChange({
                                            ...action,
                                            input: { scene_id: e.target.value },
                                        })
                                    }
                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                                >
                                    <option value="">Choose scene...</option>
                                    {scenes.map((sc) => (
                                        <option key={sc.id} value={sc.id}>
                                            {sc.name}
                                        </option>
                                    ))}
                                </select>
                            ) : (
                                <p className="text-[11px] text-[var(--status-warn)]">
                                    Select a Hue Room (e.g. Porch) above to pick from its scenes.
                                </p>
                            )}
                        </div>
                    )}

                    {action.command_name === "climate.set_target_temperature" && (
                        <div className="space-y-1.5">
                            <div className="flex justify-between text-xs">
                                <span className="text-[var(--text-muted)]">Target Temp</span>
                                <span className="font-mono text-sm font-bold text-[var(--accent)]">
                                    {Number((action.input as Record<string, unknown>)?.target_temp_f ?? 70)}
                                    °F
                                </span>
                            </div>
                            <input
                                type="range"
                                min={55}
                                max={82}
                                value={Number((action.input as Record<string, unknown>)?.target_temp_f ?? 70)}
                                onChange={(e) =>
                                    onChange({
                                        ...action,
                                        input: { target_temp_f: Number(e.target.value) },
                                    })
                                }
                                className="w-full accent-orange-400"
                            />
                        </div>
                    )}

                    {action.command_name === "climate.set_mode" && (
                        <div className="grid grid-cols-4 gap-1">
                            {(["off", "heat", "cool", "auto"] as const).map((m) => {
                                const cur = String((action.input as Record<string, unknown>)?.mode ?? "heat");
                                return (
                                    <button
                                        key={m}
                                        type="button"
                                        onClick={() => onChange({ ...action, input: { mode: m } })}
                                        className={`h-8 cursor-pointer rounded-lg border text-[11px] font-semibold capitalize ${
                                            cur === m
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {m}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
