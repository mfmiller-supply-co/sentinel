import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
    Background,
    BackgroundVariant,
    Controls,
    Handle,
    MiniMap,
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
    ArrowUpRight,
    Cpu,
    Droplets,
    Flame,
    Maximize2,
    Minimize2,
    Network,
    Shield,
    Wrench,
    Zap,
} from "lucide-react";
import type { HouseAsset, HouseRelationship } from "../../api/client";

interface HouseNodeData extends Record<string, unknown> {
    assetId: string;
    name: string;
    subtitle: string;
    category: string;
    accent: string;
    status: string;
    hasAssetRecord: boolean;
}

type HouseFlowNode = Node<HouseNodeData, "house_asset">;

function resolveCssColor(varName: string, fallback: string): string {
    if (typeof window === "undefined") return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return v || fallback;
}

function systemAccent(category: string): { color: string; label: string } {
    const c = category.toLowerCase();
    if (c.includes("electr") || c.includes("panel") || c.includes("circuit") || c.includes("power")) {
        return { color: "var(--status-warn)", label: "Electrical" };
    }
    if (
        c.includes("hvac") ||
        c.includes("thermo") ||
        c.includes("furnace") ||
        c.includes("heat") ||
        c.includes("air")
    ) {
        return { color: "var(--accent)", label: "HVAC" };
    }
    if (
        c.includes("net") ||
        c.includes("wifi") ||
        c.includes("switch") ||
        c.includes("router") ||
        c.includes("isp")
    ) {
        return { color: "var(--status-info)", label: "Network" };
    }
    if (c.includes("sec") || c.includes("cam") || c.includes("alarm") || c.includes("lock")) {
        return { color: "var(--status-err)", label: "Security" };
    }
    if (c.includes("plumb") || c.includes("water") || c.includes("sump") || c.includes("septic")) {
        return { color: "var(--chart-3)", label: "Plumbing" };
    }
    if (c.includes("appl") || c.includes("wash") || c.includes("kitchen")) {
        return { color: "var(--chart-4)", label: "Appliance" };
    }
    return { color: "var(--status-ok)", label: category || "System" };
}

function SystemIcon({ category }: { category: string }) {
    const c = category.toLowerCase();
    if (c.includes("electr") || c.includes("panel") || c.includes("power"))
        return <Zap className="h-4 w-4" />;
    if (c.includes("hvac") || c.includes("thermo") || c.includes("heat"))
        return <Flame className="h-4 w-4" />;
    if (c.includes("net") || c.includes("switch") || c.includes("router"))
        return <Network className="h-4 w-4" />;
    if (c.includes("sec") || c.includes("cam")) return <Shield className="h-4 w-4" />;
    if (c.includes("plumb") || c.includes("water")) return <Droplets className="h-4 w-4" />;
    if (c.includes("appl")) return <Cpu className="h-4 w-4" />;
    return <Wrench className="h-4 w-4" />;
}

function HouseAssetFlowNode({ data, selected }: NodeProps<HouseFlowNode>) {
    return (
        <div
            className={`relative w-[240px] rounded-2xl border bg-[var(--bg-surface)] px-3.5 py-3 shadow-[var(--shadow-md)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/60" : "hover:border-[var(--border-strong)]"
            }`}
            style={{
                borderColor: selected ? data.accent : "var(--border-subtle)",
            }}
        >
            <div
                className="absolute inset-y-3 left-0 w-1 rounded-r-full"
                style={{ backgroundColor: data.accent }}
            />
            <Handle
                type="target"
                position={Position.Left}
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-canvas)] !bg-[var(--text-muted)]"
            />
            <div className="flex items-start gap-2.5 pl-1.5">
                <div
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border"
                    style={{
                        borderColor: `color-mix(in srgb, ${data.accent} 32%, transparent)`,
                        backgroundColor: `color-mix(in srgb, ${data.accent} 14%, transparent)`,
                        color: data.accent,
                    }}
                >
                    <SystemIcon category={data.category} />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                        <span
                            className="truncate text-[10px] font-bold uppercase tracking-[0.12em]"
                            style={{ color: data.accent }}
                        >
                            {data.category}
                        </span>
                        {data.hasAssetRecord && (
                            <Link
                                to="/house/assets/$assetId"
                                params={{ assetId: data.assetId }}
                                onClick={(e) => e.stopPropagation()}
                                title="Open asset record"
                                className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                        )}
                    </div>
                    <div className="mt-0.5 truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {data.name}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                        {data.subtitle}
                    </div>
                </div>
            </div>
            <Handle
                type="source"
                position={Position.Right}
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-canvas)] !bg-[var(--text-muted)]"
            />
        </div>
    );
}

const HOUSE_NODE_TYPES: NodeTypes = {
    house_asset: HouseAssetFlowNode,
};

function buildHouseTopology(
    relationships: HouseRelationship[],
    assetMap: Map<string, HouseAsset>,
): { nodes: HouseFlowNode[]; edges: Edge[]; relByEdgeId: Map<string, HouseRelationship> } {
    const involvedIds = new Set<string>();
    const outAdj = new Map<string, string[]>();
    const inDeg = new Map<string, number>();

    for (const r of relationships) {
        involvedIds.add(r.source_id);
        involvedIds.add(r.target_id);
        if (!inDeg.has(r.source_id)) inDeg.set(r.source_id, 0);
        if (!inDeg.has(r.target_id)) inDeg.set(r.target_id, 0);
        outAdj.set(r.source_id, [...(outAdj.get(r.source_id) ?? []), r.target_id]);
        inDeg.set(r.target_id, (inDeg.get(r.target_id) ?? 0) + 1);
    }

    // Assign topological column depth (0 = upstream source, 1+ = downstream)
    const depth = new Map<string, number>();
    const queue: string[] = [];
    for (const id of involvedIds) {
        if ((inDeg.get(id) ?? 0) === 0) {
            depth.set(id, 0);
            queue.push(id);
        }
    }
    let guard = 0;
    while (queue.length > 0 && guard < 1000) {
        guard += 1;
        const cur = queue.shift();
        if (!cur) continue;
        const curDepth = depth.get(cur) ?? 0;
        for (const nxt of outAdj.get(cur) ?? []) {
            const nextDepth = Math.max(depth.get(nxt) ?? 0, Math.min(curDepth + 1, 5));
            if ((depth.get(nxt) ?? -1) < nextDepth) {
                depth.set(nxt, nextDepth);
                queue.push(nxt);
            }
        }
    }
    for (const id of involvedIds) {
        if (!depth.has(id)) depth.set(id, 0);
    }

    const columns = new Map<number, string[]>();
    for (const id of involvedIds) {
        const col = depth.get(id) ?? 0;
        columns.set(col, [...(columns.get(col) ?? []), id]);
    }

    const nodes: HouseFlowNode[] = [];
    for (const [col, ids] of [...columns.entries()].sort((a, b) => a[0] - b[0])) {
        ids.sort((a, b) => {
            const na = assetMap.get(a)?.name ?? a;
            const nb = assetMap.get(b)?.name ?? b;
            return na.localeCompare(nb);
        });
        ids.forEach((id, rowIdx) => {
            const asset = assetMap.get(id);
            const rawCat = asset?.category || asset?.system_id || "system";
            const meta = systemAccent(rawCat);
            const subtitle =
                [asset?.manufacturer, asset?.model].filter(Boolean).join(" · ") ||
                (asset ? asset.equipment_status.replaceAll("_", " ") : "Referenced asset");
            nodes.push({
                id,
                type: "house_asset",
                position: { x: 40 + col * 280, y: 40 + rowIdx * 108 },
                data: {
                    assetId: id,
                    name: asset?.name ?? id,
                    subtitle,
                    category: meta.label,
                    accent: meta.color,
                    status: asset?.connectivity_status ?? "unknown",
                    hasAssetRecord: Boolean(asset),
                },
            });
        });
    }

    const relByEdgeId = new Map<string, HouseRelationship>();
    const edges: Edge[] = relationships.map((r) => {
        const verified = r.verification_status === "verified";
        const srcCat = assetMap.get(r.source_id)?.category ?? "";
        const stroke = verified ? systemAccent(srcCat).color : "rgba(148, 163, 184, 0.5)";
        const edgeId = `rel-${r.id}`;
        relByEdgeId.set(edgeId, r);
        return {
            id: edgeId,
            source: r.source_id,
            target: r.target_id,
            type: "smoothstep",
            animated: verified,
            label: r.relationship_type.replaceAll("_", " "),
            labelStyle: {
                fill: verified ? "var(--text-primary)" : "var(--text-secondary)",
                fontSize: 10,
                fontWeight: 600,
            },
            labelBgStyle: {
                fill: "var(--bg-surface-solid)",
                fillOpacity: 0.94,
                stroke: "var(--border-subtle)",
            },
            labelBgPadding: [6, 3],
            labelBgBorderRadius: 6,
            style: {
                stroke,
                strokeWidth: verified ? 2 : 1.5,
                strokeDasharray: verified ? undefined : "5 4",
            },
        };
    });

    return { nodes, edges, relByEdgeId };
}

export function HouseTopologyGraph({
    relationships,
    assetMap,
    onEditRelationship,
}: {
    relationships: HouseRelationship[];
    assetMap: Map<string, HouseAsset>;
    onEditRelationship: (r: HouseRelationship) => void;
}) {
    const [fullscreen, setFullscreen] = useState(false);
    const { nodes, edges, relByEdgeId } = buildHouseTopology(relationships, assetMap);

    return (
        <div
            className={
                fullscreen
                    ? "fixed inset-0 z-[70] bg-[var(--bg-canvas)]"
                    : "relative h-[calc(100dvh-230px)] min-h-[600px] w-full overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
            }
        >
            <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={HOUSE_NODE_TYPES}
                onEdgeClick={(_, edge) => {
                    const rel = relByEdgeId.get(edge.id);
                    if (rel) onEditRelationship(rel);
                }}
                className="dark"
                fitView
                fitViewOptions={{ padding: 0.1, minZoom: 0.65, maxZoom: 1.15 }}
                minZoom={0.35}
                maxZoom={2}
                nodesDraggable
                nodesConnectable={false}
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
                    nodeColor={(n) => {
                        const d = n.data as HouseNodeData | undefined;
                        if (d?.accent?.startsWith("var(")) {
                            const varName = d.accent.slice(4, -1).trim();
                            return resolveCssColor(varName, "orange");
                        }
                        return d?.accent ?? resolveCssColor("--accent", "orange");
                    }}
                    maskColor="rgba(0, 0, 0, 0.45)"
                    className="!rounded-xl !border !border-[var(--border-subtle)] !bg-[var(--bg-surface)]"
                />
                <Panel position="top-right">
                    <button
                        type="button"
                        onClick={() => setFullscreen((f) => !f)}
                        className="sentinel-canvas-hud inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                    >
                        {fullscreen ? (
                            <>
                                <Minimize2 className="h-3.5 w-3.5" />
                                Exit Fullscreen
                            </>
                        ) : (
                            <>
                                <Maximize2 className="h-3.5 w-3.5" />
                                Expand
                            </>
                        )}
                    </button>
                </Panel>
                <Panel position="bottom-left">
                    <div className="sentinel-canvas-hud flex flex-wrap items-center gap-3 rounded-full px-3.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                        <span>
                            {nodes.length} assets · {edges.length} links
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-0.5 w-4 bg-[var(--status-info)]" /> Verified
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-0.5 w-4 border-t border-dashed border-[var(--text-muted)]" />{" "}
                            Tentative
                        </span>
                        <span className="text-[var(--text-muted)]">Click any link to edit</span>
                    </div>
                </Panel>
            </ReactFlow>
        </div>
    );
}
