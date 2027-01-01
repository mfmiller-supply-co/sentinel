import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Background,
    BackgroundVariant,
    Controls,
    Handle,
    Panel,
    Position,
    ReactFlow,
    type Edge,
    type Node,
    type NodeProps,
    type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
    ArchiveRestore,
    Focus,
    GitFork,
    Link2,
    List,
    Loader2,
    Network,
    Pin,
    PinOff,
    RotateCcw,
} from "lucide-react";
import { memoryBankApi, memoryBankKeys } from "../api/memoryBankApi";
import type { GraphNode, MemoryEdge, MemoryKind } from "../api/typesDomain";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

interface MemoryFlowNodeData extends Record<string, unknown> {
    node: GraphNode;
    accent: string;
}

type MemoryFlowNode = Node<MemoryFlowNodeData, "memory_node">;

function kindAccentCssVar(kind: MemoryKind, status: string): string {
    if (status === "archived" || status === "superseded") {
        return "var(--status-stale)";
    }
    switch (kind) {
        case "fact":
            return "var(--accent)";
        case "entity":
            return "var(--status-info)";
        case "procedure":
            return "var(--status-ok)";
        case "episode":
            return "var(--chart-4)";
        case "pointer":
            return "var(--status-warn)";
        default:
            return "var(--accent)";
    }
}

function MemoryGraphFlowNode({ data, selected }: NodeProps<MemoryFlowNode>) {
    const { node, accent } = data;
    const saliencePct = Math.round(Math.max(0, Math.min(1, node.salience)) * 100);
    const isArchived = node.status === "archived" || node.status === "superseded";

    return (
        <div
            className={`relative w-[205px] rounded-2xl border bg-[var(--bg-surface)] px-3 py-2.5 shadow-[var(--shadow-sm)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/60" : "hover:border-[var(--border-strong)]"
            } ${isArchived ? "opacity-75" : ""}`}
            style={{
                borderColor: selected ? accent : "var(--border-subtle)",
            }}
        >
            <div
                className="absolute inset-y-2.5 left-0 w-1 rounded-r-full"
                style={{ backgroundColor: accent }}
            />
            <Handle
                type="target"
                position={Position.Left}
                className="!h-2 !w-2 !border !border-[var(--bg-canvas)] !bg-[var(--text-muted)]"
            />
            <div className="min-w-0 space-y-1 pl-1.5">
                <div className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="truncate font-bold uppercase tracking-wider" style={{ color: accent }}>
                        {node.kind}
                    </span>
                    <span className="font-mono tabular-nums text-[var(--text-muted)]">{saliencePct}%</span>
                </div>
                <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                    {node.title}
                </div>
                <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                    <span className="truncate font-mono">{node.status}</span>
                    {node.pinned && <span className="font-semibold text-[var(--accent)]">pinned</span>}
                    {node.pointer_uri && <Link2 className="h-2.5 w-2.5 shrink-0 text-[var(--status-warn)]" />}
                </div>
            </div>
            <Handle
                type="source"
                position={Position.Right}
                className="!h-2 !w-2 !border !border-[var(--bg-canvas)] !bg-[var(--text-muted)]"
            />
        </div>
    );
}

const MEMORY_NODE_TYPES: NodeTypes = {
    memory_node: MemoryGraphFlowNode,
};

const EMPTY_GRAPH_NODES: GraphNode[] = [];
const EMPTY_GRAPH_EDGES: MemoryEdge[] = [];

function buildMemoryFlowGraph(
    rawNodes: GraphNode[],
    rawEdges: MemoryEdge[],
    centerId: string | null,
): { nodes: MemoryFlowNode[]; edges: Edge[] } {
    if (rawNodes.length === 0) return { nodes: [], edges: [] };

    const sorted = [...rawNodes].sort((a, b) => {
        if (centerId && a.id === centerId) return -1;
        if (centerId && b.id === centerId) return 1;
        if (b.salience !== a.salience) return b.salience - a.salience;
        return a.title.localeCompare(b.title);
    });

    const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(sorted.length))));
    const flowNodes: MemoryFlowNode[] = sorted.map((node, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        return {
            id: node.id,
            type: "memory_node",
            position: { x: 24 + col * 245, y: 24 + row * 108 },
            data: {
                node,
                accent: kindAccentCssVar(node.kind, node.status),
            },
        };
    });

    const visibleIds = new Set(rawNodes.map((n) => n.id));
    const flowEdges: Edge[] = rawEdges
        .filter((e) => visibleIds.has(e.source_id) && visibleIds.has(e.target_id))
        .map((e) => ({
            id: e.id,
            source: e.source_id,
            target: e.target_id,
            type: "smoothstep",
            animated: e.relation === "points_to" || e.relation === "co_recalled_with",
            label: `${e.relation.replaceAll("_", " ")} (${e.weight.toFixed(1)})`,
            labelStyle: {
                fill: "var(--text-secondary)",
                fontSize: 10,
                fontWeight: 600,
                fontVariantNumeric: "tabular-nums",
            },
            labelBgStyle: {
                fill: "var(--bg-surface-solid)",
                fillOpacity: 0.94,
                stroke: "var(--border-subtle)",
            },
            labelBgPadding: [5, 2],
            labelBgBorderRadius: 6,
            style: {
                stroke:
                    e.relation === "supersedes"
                        ? "var(--status-err)"
                        : e.relation === "points_to"
                          ? "var(--status-warn)"
                          : "var(--border-strong)",
                strokeWidth: Math.min(3, Math.max(1.2, e.weight)),
                strokeDasharray: e.relation === "supersedes" ? "4 3" : undefined,
            },
        }));

    return { nodes: flowNodes, edges: flowEdges };
}

export function MemoryGraphInspector() {
    const qc = useQueryClient();
    const [includeArchived, setIncludeArchived] = useState(false);
    const [centerId, setCenterId] = useState<string | null>(null);
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
    const [viewMode, setViewMode] = useState<"graph" | "list">("graph");

    const { data: graphRes, isLoading } = useQuery({
        queryKey: centerId
            ? memoryBankKeys.neighborhood(centerId, 1)
            : memoryBankKeys.graph({ include_archived: includeArchived, limit: 80 }),
        queryFn: () =>
            centerId
                ? memoryBankApi.getNeighborhood(centerId, 1)
                : memoryBankApi.getGraph({ include_archived: includeArchived, limit: 80 }),
        staleTime: 10_000,
    });

    const graphNodes = graphRes?.nodes ?? EMPTY_GRAPH_NODES;
    const graphEdges = graphRes?.edges ?? EMPTY_GRAPH_EDGES;
    const activeNodeId =
        selectedNodeId && graphNodes.some((n) => n.id === selectedNodeId)
            ? selectedNodeId
            : (graphNodes[0]?.id ?? null);

    const selectedGraphNode = graphNodes.find((n) => n.id === activeNodeId) ?? null;

    const { data: selectedDetail } = useQuery({
        queryKey: memoryBankKeys.memory(activeNodeId ?? ""),
        queryFn: () => memoryBankApi.getMemory(activeNodeId ?? ""),
        enabled: Boolean(activeNodeId),
        staleTime: 10_000,
    });

    const pinMut = useMutation({
        mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => memoryBankApi.pinMemory(id, pinned),
        onSuccess: (updated) => {
            hapticTap("light");
            void qc.invalidateQueries({ queryKey: memoryBankKeys.all });
            toast.ok(updated.pinned ? `Pinned "${updated.title}"` : `Unpinned "${updated.title}"`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not update pin"),
    });

    const restoreMut = useMutation({
        mutationFn: (id: string) => memoryBankApi.restoreMemory(id, false),
        onSuccess: (restored) => {
            hapticTap("medium");
            void qc.invalidateQueries({ queryKey: memoryBankKeys.all });
            toast.ok(`Restored "${restored.title}" to active`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not restore note"),
    });

    const { nodes: flowNodes, edges: flowEdges } = useMemo(
        () => buildMemoryFlowGraph(graphNodes, graphEdges, centerId),
        [centerId, graphEdges, graphNodes],
    );

    const neighbors = useMemo(() => {
        if (!activeNodeId) return [];
        const nodeMap = new Map(graphNodes.map((n) => [n.id, n]));
        const out: Array<{ edge: MemoryEdge; neighbor: GraphNode; direction: "out" | "in" }> = [];
        for (const edge of graphEdges) {
            if (edge.source_id === activeNodeId) {
                const target = nodeMap.get(edge.target_id);
                if (target) out.push({ edge, neighbor: target, direction: "out" });
            } else if (edge.target_id === activeNodeId) {
                const source = nodeMap.get(edge.source_id);
                if (source) out.push({ edge, neighbor: source, direction: "in" });
            }
        }
        return out;
    }, [activeNodeId, graphEdges, graphNodes]);

    return (
        <div className="min-w-0 space-y-3" data-testid="memory-bank-graph-panel">
            {/* Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Network className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                        <span>Memory Graph</span>
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        {graphNodes.length} nodes · {graphEdges.length} edges
                    </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    {centerId && (
                        <Button size="sm" variant="secondary" onClick={() => setCenterId(null)}>
                            <RotateCcw className="h-3 w-3" />
                            <span>Full Graph</span>
                        </Button>
                    )}

                    <button
                        type="button"
                        aria-pressed={includeArchived}
                        onClick={() => {
                            setCenterId(null);
                            setIncludeArchived((v) => !v);
                        }}
                        className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 text-[11.5px] font-semibold transition ${
                            includeArchived
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <span>Include Archived</span>
                    </button>

                    <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]">
                        <button
                            type="button"
                            onClick={() => setViewMode("graph")}
                            aria-pressed={viewMode === "graph"}
                            className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 font-semibold transition ${
                                viewMode === "graph"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <GitFork className="h-3 w-3" />
                            <span>Canvas</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode("list")}
                            aria-pressed={viewMode === "list"}
                            className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 font-semibold transition ${
                                viewMode === "list"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <List className="h-3 w-3" />
                            <span>List</span>
                        </button>
                    </div>
                </div>
            </div>

            {isLoading ? (
                <div className="flex items-center justify-center py-10 text-xs text-[var(--text-muted)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Loading knowledge graph…
                </div>
            ) : graphNodes.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                    No memory nodes in graph yet. Chat with Sentinel or run a reindex to populate the graph.
                </div>
            ) : viewMode === "graph" ? (
                <div
                    data-testid="memory-graph-canvas"
                    className="relative h-[320px] w-full min-w-0 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] sm:h-[360px]"
                >
                    <ReactFlow
                        nodes={flowNodes}
                        edges={flowEdges}
                        nodeTypes={MEMORY_NODE_TYPES}
                        onNodeClick={(_, node) => setSelectedNodeId(node.id)}
                        fitView
                        fitViewOptions={{ padding: 0.16, minZoom: 0.45, maxZoom: 1.15 }}
                        minZoom={0.3}
                        maxZoom={2}
                        nodesDraggable
                        nodesConnectable={false}
                        proOptions={{ hideAttribution: true }}
                    >
                        <Background
                            variant={BackgroundVariant.Dots}
                            gap={20}
                            size={1.1}
                            color="var(--border-strong)"
                        />
                        <Controls
                            showInteractive={false}
                            className="!rounded-xl !border !border-[var(--border-subtle)] !bg-[var(--bg-surface)]"
                        />
                        <Panel position="bottom-left">
                            <div className="sentinel-canvas-hud flex flex-wrap items-center gap-2.5 rounded-full px-3 py-1 text-[10.5px] text-[var(--text-secondary)]">
                                <span>Tap a node to inspect</span>
                            </div>
                        </Panel>
                    </ReactFlow>
                </div>
            ) : (
                <div
                    data-testid="memory-graph-list"
                    className="max-h-[300px] space-y-1.5 overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-2.5"
                >
                    {graphNodes.map((n) => {
                        const isSelected = n.id === activeNodeId;
                        return (
                            <button
                                key={n.id}
                                type="button"
                                onClick={() => setSelectedNodeId(n.id)}
                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                                    isSelected
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                        : "border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] hover:border-[var(--border-strong)]"
                                }`}
                            >
                                <div className="min-w-0">
                                    <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        {n.title}
                                    </div>
                                    <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                        {n.kind} · {n.status} · {n.rel_path}
                                    </div>
                                </div>
                                <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[var(--accent)]">
                                    {Math.round(n.salience * 100)}%
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}

            {/* Selected Node Inspector & 1-Hop Neighborhood */}
            {selectedGraphNode && (
                <div
                    data-testid="memory-graph-inspector-detail"
                    className="min-w-0 space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5"
                >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <Badge tone="accent">{selectedGraphNode.kind}</Badge>
                                <Badge tone={selectedGraphNode.status === "archived" ? "warn" : "ok"}>
                                    {selectedGraphNode.status}
                                </Badge>
                                <Badge tone="neutral">{selectedGraphNode.trust_tier}</Badge>
                                <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                    {Math.round(selectedGraphNode.salience * 100)}% salience
                                </span>
                            </div>
                            <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                {selectedGraphNode.title}
                            </h3>
                            <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                {selectedGraphNode.rel_path}
                                {selectedGraphNode.pointer_uri ? ` · ${selectedGraphNode.pointer_uri}` : ""}
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setCenterId(selectedGraphNode.id)}
                            >
                                <Focus className="h-3.5 w-3.5" />
                                <span>1-Hop Focus</span>
                            </Button>
                            {selectedGraphNode.status === "archived" ? (
                                <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={restoreMut.isPending}
                                    onClick={() => restoreMut.mutate(selectedGraphNode.id)}
                                >
                                    <ArchiveRestore className="h-3.5 w-3.5" />
                                    <span>Restore</span>
                                </Button>
                            ) : (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={pinMut.isPending}
                                    onClick={() =>
                                        pinMut.mutate({
                                            id: selectedGraphNode.id,
                                            pinned: !(
                                                selectedGraphNode.pinned ||
                                                selectedGraphNode.status === "pinned"
                                            ),
                                        })
                                    }
                                >
                                    {selectedGraphNode.pinned || selectedGraphNode.status === "pinned" ? (
                                        <>
                                            <PinOff className="h-3.5 w-3.5" />
                                            <span>Unpin</span>
                                        </>
                                    ) : (
                                        <>
                                            <Pin className="h-3.5 w-3.5" />
                                            <span>Pin</span>
                                        </>
                                    )}
                                </Button>
                            )}
                        </div>
                    </div>

                    {selectedDetail?.body && (
                        <p className="line-clamp-4 whitespace-pre-wrap rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                            {selectedDetail.body}
                        </p>
                    )}

                    {neighbors.length > 0 && (
                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                                1-Hop Connections ({neighbors.length})
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {neighbors.map(({ edge, neighbor, direction }) => (
                                    <button
                                        key={edge.id}
                                        type="button"
                                        onClick={() => setSelectedNodeId(neighbor.id)}
                                        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                                    >
                                        <span className="font-mono text-[10px] text-[var(--accent)]">
                                            {direction === "out" ? "→" : "←"} {edge.relation}
                                        </span>
                                        <span className="max-w-[160px] truncate font-medium">
                                            {neighbor.title}
                                        </span>
                                        <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                            {edge.weight.toFixed(1)}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
