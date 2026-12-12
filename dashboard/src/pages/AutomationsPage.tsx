import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Background,
    BackgroundVariant,
    Controls,
    MiniMap,
    Panel,
    ReactFlow,
    addEdge,
    type Connection,
    type Edge,
    type OnEdgesChange,
    type OnNodesChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
    CheckCircle2,
    Clock,
    Filter,
    FlaskConical,
    Hourglass,
    LayoutGrid,
    Pause,
    Play,
    Plus,
    Power,
    Radio,
    Save,
    Sparkles,
    Trash2,
    Workflow,
    Zap,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type AutomationCondition,
    type AutomationDefinition,
    type DryRunResult,
    type Resource,
} from "../api/client";
import { HouseholdPresenceCard } from "../components/HouseholdPresenceCard";
import { HouseholdScheduleTimeline } from "../components/HouseholdScheduleTimeline";
import { SmartRecipesPanel } from "../components/SmartRecipesPanel";
import { Badge, Button, IosSwitch, SegmentedControl, healthTone } from "../components/ui";
import { SENTINEL_FLOW_NODE_TYPES } from "../components/automation/FlowNodes";
import { NaturalLanguageRuleBar } from "../components/automation/NaturalLanguageRuleBar";
import { NodeInspector } from "../components/automation/NodeInspector";
import {
    automationToFlowGraph,
    buildBlueprintAutomations,
    describeAction,
    describeCondition,
    describeTrigger,
    flowGraphToAutomation,
    type AutomationAction,
    type AutomationTrigger,
    type SentinelFlowNode,
} from "../components/automation/flowModel";
import { generateUuid } from "../utils/uuid";

function createBlankAutomation(resources: Resource[]): AutomationDefinition {
    const now = new Date().toISOString();
    const firstLight = resources.find(
        (r) => (r.kind as string) === "light_group" || (r.kind as string) === "light",
    );
    return {
        id: generateUuid(),
        name: "New Household Flow",
        description: "",
        enabled: true,
        triggers: [{ type: "schedule", expression: "local:18:30" }],
        conditions: [],
        actions: [
            {
                type: "invoke_command",
                command_name: "switch.set_state",
                resource_id: firstLight?.id ?? resources[0]?.id ?? null,
                input: { on: true },
            },
        ],
        policy: {
            max_concurrency: 1,
            cooldown_seconds: 30,
            debounce_seconds: 0,
            max_chain_depth: 4,
            on_failure: "stop",
        },
        created_at: now,
        updated_at: now,
    };
}

export function AutomationsPage() {
    const qc = useQueryClient();
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: runs = [] } = useQuery({
        queryKey: ["automation-runs"],
        queryFn: () => api.listAutomationRuns(30),
    });
    const { data: resources = [] } = useQuery(sentinelQueries.resources());

    const [pageMode, setPageMode] = useState<"schedule" | "recipes" | "rules" | "studio">("schedule");
    const [railTab, setRailTab] = useState<"flows" | "blueprints" | "runs">("flows");
    const [activeDraft, setActiveDraft] = useState<AutomationDefinition | null>(null);
    const [nodes, setNodes] = useState<SentinelFlowNode[]>([]);
    const [edges, setEdges] = useState<Edge[]>([]);
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
    const [dirty, setDirty] = useState(false);
    const [dryRunResult, setDryRunResult] = useState<DryRunResult | null>(null);
    const [statusBanner, setStatusBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

    const loadDefinitionIntoCanvas = useCallback(
        (def: AutomationDefinition, markDirty = false) => {
            const graph = automationToFlowGraph(def, resources);
            setActiveDraft(def);
            setNodes(graph.nodes);
            setEdges(graph.edges);
            setSelectedNodeId(graph.nodes[0]?.id ?? null);
            setDirty(markDirty);
            setDryRunResult(null);
            setStatusBanner(null);
        },
        [resources],
    );

    // Lazily initialize canvas with first saved automation (or a fresh flow) once data loads
    const effectiveDraft = activeDraft ?? automations[0] ?? null;
    if (effectiveDraft && !activeDraft) {
        const graph = automationToFlowGraph(effectiveDraft, resources);
        setActiveDraft(effectiveDraft);
        setNodes(graph.nodes);
        setEdges(graph.edges);
        setSelectedNodeId(graph.nodes[0]?.id ?? null);
    }

    const dryRunMut = useMutation({
        mutationFn: api.dryRunAutomation,
        onSuccess: (res) => {
            setDryRunResult(res);
            setStatusBanner(null);
        },
        onError: (err) => {
            setStatusBanner({
                tone: "err",
                text: err instanceof Error ? err.message : "Dry-run failed",
            });
        },
    });

    const saveMut = useMutation({
        mutationFn: api.saveAutomation,
        onSuccess: (saved) => {
            setActiveDraft(saved);
            setDirty(false);
            setDryRunResult(null);
            setStatusBanner({ tone: "ok", text: `Saved "${saved.name}"` });
            void qc.invalidateQueries({ queryKey: ["automations"] });
        },
        onError: (err) => {
            setStatusBanner({
                tone: "err",
                text: err instanceof Error ? err.message : "Failed to save automation",
            });
        },
    });

    const triggerMut = useMutation({
        mutationFn: (automationId: string) =>
            api.executeCommand({
                command_name: "automation.trigger",
                input: { automation_id: automationId },
            }),
        onSuccess: () => {
            setStatusBanner({ tone: "ok", text: "Executed flow — check Run History for details." });
            void qc.invalidateQueries({ queryKey: ["automation-runs"] });
        },
        onError: (err) => {
            setStatusBanner({
                tone: "err",
                text: err instanceof Error ? err.message : "Failed to run automation",
            });
        },
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteAutomation,
        onSuccess: (_, deletedId) => {
            void qc.invalidateQueries({ queryKey: ["automations"] });
            if (activeDraft?.id === deletedId) {
                const fallback = automations.find((a) => a.id !== deletedId);
                if (fallback) {
                    loadDefinitionIntoCanvas(fallback, false);
                } else {
                    setActiveDraft(null);
                    setNodes([]);
                    setEdges([]);
                    setSelectedNodeId(null);
                }
            }
        },
    });

    const onNodesChange: OnNodesChange<SentinelFlowNode> = useCallback((changes) => {
        setNodes((nds) => changes.applyTo(nds));
    }, []);

    const onEdgesChange: OnEdgesChange<Edge> = useCallback((changes) => {
        setEdges((eds) => changes.applyTo(eds));
    }, []);

    const onConnect = useCallback((conn: Connection) => {
        setEdges((eds) =>
            addEdge(
                {
                    ...conn,
                    type: "smoothstep",
                    animated: true,
                    style: { stroke: "rgba(56, 189, 248, 0.72)", strokeWidth: 2 },
                },
                eds,
            ),
        );
        setDirty(true);
    }, []);

    const compileCurrent = (): AutomationDefinition | null => {
        if (!activeDraft) return null;
        return flowGraphToAutomation(activeDraft, nodes, edges);
    };

    const handleAutoLayout = () => {
        const compiled = compileCurrent();
        if (!compiled) return;
        const graph = automationToFlowGraph(compiled, resources);
        setNodes(graph.nodes);
        setEdges(graph.edges);
        setSelectedNodeId(null);
    };

    const addNodeToCanvas = (
        kind: "schedule" | "event" | "time_window" | "threshold" | "action" | "delay",
    ) => {
        const base = activeDraft ?? createBlankAutomation(resources);
        if (!activeDraft) {
            setActiveDraft(base);
        }

        const existingTriggers = nodes.filter((n) => n.data.role === "trigger");
        const existingConds = nodes.filter((n) => n.data.role === "condition");
        const existingActions = nodes.filter((n) => n.data.role === "action");

        if (kind === "schedule" || kind === "event") {
            const trigger: AutomationTrigger =
                kind === "schedule"
                    ? { type: "schedule", expression: "local:21:00" }
                    : { type: "event", event_type: "motion.detected", resource_id: null };
            const id = `trig-${generateUuid().slice(0, 6)}`;
            const desc = describeTrigger(trigger, resources);
            const newNode: SentinelFlowNode = {
                id,
                type: "trigger",
                position: { x: 40, y: 50 + existingTriggers.length * 136 },
                data: { role: "trigger", trigger, ...desc },
            };
            const targetId = existingConds[0]?.id ?? existingActions[0]?.id;
            setNodes((prev) => [...prev, newNode]);
            if (targetId) {
                setEdges((prev) => [
                    ...prev,
                    {
                        id: `e-${id}-${targetId}`,
                        source: id,
                        target: targetId,
                        type: "smoothstep",
                        animated: base.enabled,
                        style: { stroke: "rgba(56, 189, 248, 0.65)", strokeWidth: 2 },
                    },
                ]);
            }
            setSelectedNodeId(id);
            setDirty(true);
            return;
        }

        if (kind === "time_window" || kind === "threshold") {
            const condition: AutomationCondition =
                kind === "time_window"
                    ? { type: "time_window", start_hhmm: "18:00", end_hhmm: "06:30" }
                    : {
                          type: "resource_state_compare",
                          resource_id: resources[0]?.id ?? "",
                          field: "current_temp_f",
                          op: "gt",
                          value: 72,
                      };
            const id = `cond-${generateUuid().slice(0, 6)}`;
            const desc = describeCondition(condition, resources);
            const newNode: SentinelFlowNode = {
                id,
                type: "condition",
                position: { x: 360, y: 50 + existingConds.length * 136 },
                data: { role: "condition", condition, ...desc },
            };
            const nextEdges: Edge[] = [];
            for (const tr of existingTriggers) {
                nextEdges.push({
                    id: `e-${tr.id}-${id}`,
                    source: tr.id,
                    target: id,
                    type: "smoothstep",
                    animated: base.enabled,
                    style: { stroke: "rgba(56, 189, 248, 0.65)", strokeWidth: 2 },
                });
            }
            if (existingActions[0]) {
                nextEdges.push({
                    id: `e-${id}-${existingActions[0].id}`,
                    source: id,
                    target: existingActions[0].id,
                    type: "smoothstep",
                    animated: base.enabled,
                    style: { stroke: "rgba(167, 139, 250, 0.72)", strokeWidth: 2 },
                });
            }
            setNodes((prev) => [...prev, newNode]);
            setEdges((prev) => [...prev, ...nextEdges]);
            setSelectedNodeId(id);
            setDirty(true);
            return;
        }

        const firstLight = resources.find(
            (r) => (r.kind as string) === "light" || (r.kind as string) === "light_group",
        );
        const action: AutomationAction =
            kind === "delay"
                ? { type: "delay", duration_ms: 300_000 }
                : {
                      type: "invoke_command",
                      command_name: "switch.set_state",
                      resource_id: firstLight?.id ?? resources[0]?.id ?? null,
                      input: { on: false },
                  };
        const id = `act-${generateUuid().slice(0, 6)}`;
        const stepIndex = existingActions.length + 1;
        const desc = describeAction(action, resources);
        const startX = existingConds.length > 0 ? 680 : 380;
        const col = existingActions.length % 3;
        const row = Math.floor(existingActions.length / 3);
        const newNode: SentinelFlowNode = {
            id,
            type: "action",
            position: { x: startX + col * 290, y: 50 + row * 150 },
            data: { role: "action", action, stepIndex, ...desc },
        };
        const prevAction = existingActions[existingActions.length - 1];
        const sourceId = prevAction?.id ?? existingConds[0]?.id ?? existingTriggers[0]?.id;
        setNodes((prev) => [...prev, newNode]);
        if (sourceId) {
            setEdges((prev) => [
                ...prev,
                {
                    id: `e-${sourceId}-${id}`,
                    source: sourceId,
                    target: id,
                    type: "smoothstep",
                    animated: base.enabled,
                    style: { stroke: "rgba(34, 211, 238, 0.68)", strokeWidth: 2 },
                },
            ]);
        }
        setSelectedNodeId(id);
        setDirty(true);
    };

    const updateTriggerNode = (nodeId: string, next: AutomationTrigger) => {
        const desc = describeTrigger(next, resources);
        setNodes((prev) =>
            prev.map((n) =>
                n.id === nodeId && n.data.role === "trigger"
                    ? { ...n, data: { ...n.data, trigger: next, ...desc } }
                    : n,
            ),
        );
        setDirty(true);
    };

    const updateConditionNode = (nodeId: string, next: AutomationCondition) => {
        const desc = describeCondition(next, resources);
        setNodes((prev) =>
            prev.map((n) =>
                n.id === nodeId && n.data.role === "condition"
                    ? { ...n, data: { ...n.data, condition: next, ...desc } }
                    : n,
            ),
        );
        setDirty(true);
    };

    const updateActionNode = (nodeId: string, next: AutomationAction) => {
        const desc = describeAction(next, resources);
        setNodes((prev) =>
            prev.map((n) =>
                n.id === nodeId && n.data.role === "action"
                    ? { ...n, data: { ...n.data, action: next, ...desc } }
                    : n,
            ),
        );
        setDirty(true);
    };

    const deleteNode = (nodeId: string) => {
        setNodes((prev) => prev.filter((n) => n.id !== nodeId));
        setEdges((prev) => prev.filter((e) => e.source !== nodeId && e.target !== nodeId));
        if (selectedNodeId === nodeId) setSelectedNodeId(null);
        setDirty(true);
    };

    const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null;
    const blueprints = buildBlueprintAutomations(resources);
    const isSavedFlow = activeDraft ? automations.some((a) => a.id === activeDraft.id) : false;
    const triggerCount = nodes.filter((n) => n.data.role === "trigger").length;
    const conditionCount = nodes.filter((n) => n.data.role === "condition").length;
    const actionCount = nodes.filter((n) => n.data.role === "action").length;

    const initialNlPrompt =
        typeof window !== "undefined"
            ? (new URLSearchParams(window.location.search).get("prompt") ?? "")
            : "";

    return (
        <div className="w-full space-y-5 pb-8">
            {/* Clean Native Automations Header + Animated Mode Switcher */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between md:pb-1">
                <div className="min-w-0">
                    <h1 className="hidden text-[24px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                        Automations
                    </h1>
                    <p className="text-[13px] leading-relaxed text-[var(--text-muted)] md:mt-1 md:text-[13px] md:text-[var(--text-secondary)]">
                        {automations.filter((a) => a.enabled).length} active of {automations.length} rules
                    </p>
                </div>

                <SegmentedControl
                    ariaLabel="Automations view"
                    value={pageMode}
                    onChange={setPageMode}
                    tone="surface"
                    className="w-full sm:w-auto sm:min-w-[420px]"
                    options={[
                        { value: "schedule", label: "Schedule" },
                        { value: "recipes", label: "Recipes" },
                        { value: "rules", label: `Rules (${automations.length})` },
                        { value: "studio", label: "Studio" },
                    ]}
                />
            </div>

            <NaturalLanguageRuleBar
                resources={resources}
                initialPrompt={initialNlPrompt}
                saving={saveMut.isPending}
                onOpenInStudio={(def) => {
                    loadDefinitionIntoCanvas(def, true);
                    setPageMode("studio");
                }}
                onSaveDirect={(def) => {
                    saveMut.mutate(def);
                }}
            />

            {pageMode === "schedule" && (
                <HouseholdScheduleTimeline
                    automations={automations}
                    resources={resources}
                    onEditAutomation={(def) => {
                        loadDefinitionIntoCanvas(def, false);
                        setPageMode("studio");
                    }}
                />
            )}

            {pageMode === "recipes" && (
                <div className="space-y-5">
                    <SmartRecipesPanel />
                    <HouseholdPresenceCard />
                </div>
            )}

            {pageMode === "rules" && (
                <section className="sentinel-surface-card space-y-3 rounded-[22px] p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
                            All Rules &amp; Timers
                        </h2>
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                                loadDefinitionIntoCanvas(createBlankAutomation(resources), true);
                                setPageMode("studio");
                            }}
                        >
                            <Plus className="h-3.5 w-3.5" /> Custom Flow
                        </Button>
                    </div>
                    {automations.length === 0 ? (
                        <p className="py-8 text-center text-[13.5px] text-[var(--text-muted)]">
                            No rules yet — toggle any 1-tap recipe under Recipes or add a timer on any device.
                        </p>
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]/65">
                            {automations.map((def) => (
                                <div
                                    key={def.id}
                                    className={`flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-1 last:pb-1 ${
                                        def.enabled ? "" : "opacity-60"
                                    }`}
                                >
                                    <button
                                        type="button"
                                        onClick={() => {
                                            loadDefinitionIntoCanvas(def, false);
                                            setPageMode("studio");
                                        }}
                                        className="min-w-0 flex-1 cursor-pointer text-left"
                                    >
                                        <div className="truncate text-[14.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]">
                                            {def.name}
                                        </div>
                                        <div className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                                            {def.triggers[0]
                                                ? describeTrigger(def.triggers[0], resources).title
                                                : "Manual"}
                                            {def.actions[0]
                                                ? ` → ${describeAction(def.actions[0], resources).title}`
                                                : ""}
                                        </div>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <button
                                            type="button"
                                            title="Run now"
                                            aria-label={`Run ${def.name}`}
                                            onClick={() => triggerMut.mutate(def.id)}
                                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        >
                                            <Play className="h-3.5 w-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={`Delete ${def.name}`}
                                            onClick={() => deleteMut.mutate(def.id)}
                                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                        <div className="pl-1">
                                            <IosSwitch
                                                size="sm"
                                                checked={def.enabled}
                                                ariaLabel={`Toggle ${def.name}`}
                                                onChange={(next) =>
                                                    saveMut.mutate({
                                                        ...def,
                                                        enabled: next,
                                                        updated_at: new Date().toISOString(),
                                                    })
                                                }
                                            />
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {pageMode === "studio" && (
                <>
                    {/* Studio Top Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Workflow className="h-5 w-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                                {activeDraft ? (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <input
                                            value={activeDraft.name}
                                            onChange={(e) => {
                                                setActiveDraft({ ...activeDraft, name: e.target.value });
                                                setDirty(true);
                                            }}
                                            placeholder="Flow name..."
                                            className="min-w-[200px] max-w-[360px] flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-[17px] font-bold tracking-tight text-[var(--text-primary)] outline-none transition hover:border-[var(--border-subtle)] focus:border-[var(--accent)] focus:bg-[var(--bg-canvas)]"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const nextEnabled = !activeDraft.enabled;
                                                setActiveDraft({ ...activeDraft, enabled: nextEnabled });
                                                setEdges((eds) =>
                                                    eds.map((e) => ({ ...e, animated: nextEnabled })),
                                                );
                                                setDirty(true);
                                            }}
                                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                                                activeDraft.enabled
                                                    ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                                            }`}
                                        >
                                            {activeDraft.enabled ? (
                                                <>
                                                    <Power className="h-3 w-3" /> Active
                                                </>
                                            ) : (
                                                <>
                                                    <Pause className="h-3 w-3" /> Paused
                                                </>
                                            )}
                                        </button>
                                        {dirty && (
                                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-warn-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-warn)]">
                                                Unsaved
                                            </span>
                                        )}
                                    </div>
                                ) : (
                                    <div>
                                        <h2 className="text-[17px] font-bold text-[var(--text-primary)]">
                                            Automation Studio
                                        </h2>
                                        <p className="text-xs text-[var(--text-muted)]">
                                            Visual node-based flows across Lights, Climate, Cameras & Security
                                        </p>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                    loadDefinitionIntoCanvas(createBlankAutomation(resources), true)
                                }
                            >
                                <Plus className="h-3.5 w-3.5" /> New Flow
                            </Button>
                            {activeDraft && (
                                <>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={handleAutoLayout}
                                        title="Auto-arrange flow nodes"
                                    >
                                        <LayoutGrid className="h-3.5 w-3.5" /> Auto-Layout
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={dryRunMut.isPending}
                                        onClick={() => {
                                            const compiled = compileCurrent();
                                            if (compiled) dryRunMut.mutate(compiled);
                                        }}
                                    >
                                        <FlaskConical className="h-3.5 w-3.5" /> Dry Run
                                    </Button>
                                    {isSavedFlow && (
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            disabled={triggerMut.isPending}
                                            onClick={() => triggerMut.mutate(activeDraft.id)}
                                        >
                                            <Play className="h-3.5 w-3.5" /> Run Now
                                        </Button>
                                    )}
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        disabled={saveMut.isPending || !activeDraft.name.trim()}
                                        onClick={() => {
                                            const compiled = compileCurrent();
                                            if (compiled) saveMut.mutate(compiled);
                                        }}
                                    >
                                        <Save className="h-3.5 w-3.5" />
                                        {saveMut.isPending ? "Saving..." : "Save Flow"}
                                    </Button>
                                    {isSavedFlow && (
                                        <Button
                                            size="sm"
                                            variant="danger"
                                            title="Delete flow"
                                            onClick={() => deleteMut.mutate(activeDraft.id)}
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                    {/* Dry-Run & Status Feedback Strip */}
                    {(dryRunResult || statusBanner) && (
                        <div className="space-y-2">
                            {statusBanner && (
                                <div
                                    className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium ${
                                        statusBanner.tone === "ok"
                                            ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                            : "border-[var(--status-err)]/35 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                    }`}
                                >
                                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                                    <span>{statusBanner.text}</span>
                                </div>
                            )}
                            {dryRunResult && (
                                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 font-semibold">
                                            <Badge tone={dryRunResult.valid ? "ok" : "err"}>
                                                {dryRunResult.valid ? "Valid Graph" : "Issues Found"}
                                            </Badge>
                                            <Badge tone={dryRunResult.would_execute ? "info" : "neutral"}>
                                                {dryRunResult.would_execute
                                                    ? "Gates Currently Pass"
                                                    : "Gates Currently Hold"}
                                            </Badge>
                                            <span className="text-[var(--text-muted)]">
                                                {dryRunResult.planned_actions.length} planned step(s)
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setDryRunResult(null)}
                                            className="cursor-pointer text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        >
                                            Dismiss
                                        </button>
                                    </div>
                                    {dryRunResult.issues.length > 0 && (
                                        <div className="mt-2 space-y-1">
                                            {dryRunResult.issues.map((iss, idx) => (
                                                <div
                                                    key={idx}
                                                    className={
                                                        iss.severity === "error"
                                                            ? "text-[var(--status-err)]"
                                                            : "text-[var(--status-warn)]"
                                                    }
                                                >
                                                    [{iss.severity.toUpperCase()}] {iss.message}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {/* 3-Pane React Flow Studio */}
                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[270px_minmax(0,1fr)_310px]">
                        {/* Left Rail: Flows / Blueprints / Run History */}
                        <aside className="flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 xl:h-[660px]">
                            <div className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
                                {(
                                    [
                                        { id: "flows", label: `Flows (${automations.length})` },
                                        { id: "blueprints", label: "Templates" },
                                        { id: "runs", label: `Runs (${runs.length})` },
                                    ] as const
                                ).map((t) => (
                                    <button
                                        key={t.id}
                                        type="button"
                                        onClick={() => setRailTab(t.id)}
                                        className={`h-8 cursor-pointer rounded-lg text-[11px] font-semibold transition ${
                                            railTab === t.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {t.label}
                                    </button>
                                ))}
                            </div>

                            <div className="mt-3 flex-1 space-y-2 overflow-y-auto pr-0.5">
                                {railTab === "flows" && (
                                    <>
                                        {automations.length === 0 ? (
                                            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center">
                                                <p className="text-xs font-medium text-[var(--text-secondary)]">
                                                    No saved flows yet
                                                </p>
                                                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                                                    Start from Templates or click New Flow.
                                                </p>
                                                <Button
                                                    size="sm"
                                                    variant="primary"
                                                    className="mt-3"
                                                    onClick={() => setRailTab("blueprints")}
                                                >
                                                    <Sparkles className="h-3.5 w-3.5" /> Browse Templates
                                                </Button>
                                            </div>
                                        ) : (
                                            automations.map((auto) => {
                                                const selected = activeDraft?.id === auto.id;
                                                return (
                                                    <button
                                                        key={auto.id}
                                                        type="button"
                                                        onClick={() => loadDefinitionIntoCanvas(auto, false)}
                                                        className={`w-full cursor-pointer rounded-xl border p-3 text-left transition ${
                                                            selected
                                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/35"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 hover:border-[var(--border-strong)]"
                                                        }`}
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                                {auto.name}
                                                            </span>
                                                            <span
                                                                className={`h-2 w-2 shrink-0 rounded-full ${
                                                                    auto.enabled
                                                                        ? "bg-[var(--status-ok)]"
                                                                        : "bg-[var(--text-muted)]"
                                                                }`}
                                                            />
                                                        </div>
                                                        <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                                                            {auto.triggers.length} trigger ·{" "}
                                                            {auto.conditions.length > 0
                                                                ? `${auto.conditions.length} gate · `
                                                                : ""}
                                                            {auto.actions.length} step
                                                            {auto.actions.length === 1 ? "" : "s"}
                                                        </div>
                                                    </button>
                                                );
                                            })
                                        )}
                                    </>
                                )}

                                {railTab === "blueprints" &&
                                    blueprints.map((bp) => (
                                        <button
                                            key={bp.id}
                                            type="button"
                                            onClick={() => loadDefinitionIntoCanvas(bp.build(), true)}
                                            className="w-full cursor-pointer rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3 text-left transition hover:border-[var(--accent)]"
                                        >
                                            <div className="flex items-center justify-between gap-1.5">
                                                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                    {bp.title}
                                                </span>
                                                <Badge tone="info">{bp.category}</Badge>
                                            </div>
                                            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                                                {bp.tagline}
                                            </p>
                                        </button>
                                    ))}

                                {railTab === "runs" &&
                                    (runs.length === 0 ? (
                                        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-muted)]">
                                            No executions recorded yet.
                                        </div>
                                    ) : (
                                        runs.map((run) => (
                                            <div
                                                key={run.id}
                                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 text-xs"
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="truncate font-semibold text-[var(--text-primary)]">
                                                        {run.automation_name}
                                                    </span>
                                                    <Badge tone={healthTone(run.status)}>{run.status}</Badge>
                                                </div>
                                                <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                                                    {run.summary}
                                                </div>
                                                <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
                                                    {new Date(run.started_at).toLocaleTimeString()}
                                                </div>
                                            </div>
                                        ))
                                    ))}
                            </div>
                        </aside>

                        {/* Center React Flow Interactive Canvas */}
                        <section className="relative h-[540px] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] xl:h-[660px]">
                            {activeDraft ? (
                                <ReactFlow
                                    nodes={nodes}
                                    edges={edges}
                                    nodeTypes={SENTINEL_FLOW_NODE_TYPES}
                                    onNodesChange={onNodesChange}
                                    onEdgesChange={onEdgesChange}
                                    onNodesDelete={() => setDirty(true)}
                                    onEdgesDelete={() => setDirty(true)}
                                    onConnect={onConnect}
                                    onNodeClick={(_, node) => setSelectedNodeId(node.id)}
                                    onPaneClick={() => setSelectedNodeId(null)}
                                    className="dark"
                                    fitView
                                    fitViewOptions={{ padding: 0.25 }}
                                    proOptions={{ hideAttribution: true }}
                                >
                                    <Background
                                        variant={BackgroundVariant.Dots}
                                        gap={22}
                                        size={1.2}
                                        color="var(--border-strong)"
                                    />
                                    <Controls
                                        showInteractive={false}
                                        className="!rounded-xl !border !border-[var(--border-subtle)] !bg-[var(--bg-surface)]"
                                    />
                                    <MiniMap
                                        pannable
                                        zoomable
                                        nodeColor={(n) =>
                                            n.type === "trigger"
                                                ? "var(--status-warn)"
                                                : n.type === "condition"
                                                  ? "var(--chart-4)"
                                                  : "var(--accent)"
                                        }
                                        maskColor="rgba(0, 0, 0, 0.45)"
                                        className="!rounded-xl !border !border-[var(--border-subtle)] !bg-[var(--bg-surface)]"
                                    />

                                    {/* Quick-Add Node Palette */}
                                    <Panel position="top-left">
                                        <div className="sentinel-canvas-hud flex flex-wrap items-center gap-1.5 rounded-xl p-1.5">
                                            <button
                                                type="button"
                                                onClick={() => addNodeToCanvas("schedule")}
                                                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--status-warn)] transition hover:opacity-90"
                                            >
                                                <Clock className="h-3.5 w-3.5" /> + Schedule
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => addNodeToCanvas("event")}
                                                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-[var(--status-info)]/30 bg-[var(--status-info-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--status-info)] transition hover:opacity-90"
                                            >
                                                <Radio className="h-3.5 w-3.5" /> + Event
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => addNodeToCanvas("time_window")}
                                                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                                            >
                                                <Filter className="h-3.5 w-3.5 text-[var(--chart-4)]" /> +
                                                Time Gate
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => addNodeToCanvas("threshold")}
                                                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                                            >
                                                <Filter className="h-3.5 w-3.5 text-[var(--syntax-keyword)]" />{" "}
                                                + Sensor Gate
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => addNodeToCanvas("action")}
                                                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent)] transition hover:opacity-90"
                                            >
                                                <Zap className="h-3.5 w-3.5" /> + Action
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => addNodeToCanvas("delay")}
                                                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                            >
                                                <Hourglass className="h-3.5 w-3.5" /> + Delay
                                            </button>
                                        </div>
                                    </Panel>

                                    {/* Live Pipeline Stats Pill */}
                                    <Panel position="bottom-left">
                                        <div className="sentinel-canvas-hud rounded-full px-3 py-1 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                                            {triggerCount} trigger{triggerCount === 1 ? "" : "s"} →{" "}
                                            {conditionCount} gate{conditionCount === 1 ? "" : "s"} →{" "}
                                            {actionCount} step
                                            {actionCount === 1 ? "" : "s"} · cooldown{" "}
                                            {activeDraft.policy.cooldown_seconds}s
                                        </div>
                                    </Panel>
                                </ReactFlow>
                            ) : (
                                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--accent)]">
                                        <Workflow className="h-7 w-7" />
                                    </div>
                                    <div>
                                        <div className="text-base font-semibold text-[var(--text-primary)]">
                                            Build Visual Household Automations
                                        </div>
                                        <p className="mt-1 max-w-md text-xs text-[var(--text-muted)]">
                                            Connect Camera motion, Hue scenes, Ecobee room sensors, delays,
                                            and local-time windows on an interactive flow graph.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap justify-center gap-2 pt-1">
                                        <Button
                                            size="sm"
                                            variant="primary"
                                            onClick={() =>
                                                loadDefinitionIntoCanvas(
                                                    createBlankAutomation(resources),
                                                    true,
                                                )
                                            }
                                        >
                                            <Plus className="h-3.5 w-3.5" /> Create Blank Flow
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => {
                                                const firstBp = blueprints[0];
                                                if (firstBp) {
                                                    loadDefinitionIntoCanvas(firstBp.build(), true);
                                                }
                                            }}
                                        >
                                            <Sparkles className="h-3.5 w-3.5" /> Load Motion Welcome Template
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </section>

                        {/* Right Inspector Panel */}
                        <aside className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 xl:h-[660px] xl:overflow-y-auto">
                            {activeDraft ? (
                                <NodeInspector
                                    node={selectedNode}
                                    draft={activeDraft}
                                    resources={resources}
                                    onUpdateTrigger={updateTriggerNode}
                                    onUpdateCondition={updateConditionNode}
                                    onUpdateAction={updateActionNode}
                                    onDeleteNode={deleteNode}
                                    onUpdatePolicy={(patch) => {
                                        setActiveDraft({
                                            ...activeDraft,
                                            policy: { ...activeDraft.policy, ...patch },
                                        });
                                        setDirty(true);
                                    }}
                                    onUpdateDescription={(description) => {
                                        setActiveDraft({ ...activeDraft, description });
                                        setDirty(true);
                                    }}
                                />
                            ) : (
                                <div className="text-xs text-[var(--text-muted)]">
                                    Select or create a flow to inspect triggers, conditions, actions, and
                                    guardrails.
                                </div>
                            )}
                        </aside>
                    </div>
                </>
            )}
        </div>
    );
}
