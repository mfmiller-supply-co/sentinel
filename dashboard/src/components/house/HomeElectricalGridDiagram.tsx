import { useCallback, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
    Background,
    BackgroundVariant,
    BaseEdge,
    Controls,
    EdgeLabelRenderer,
    Handle,
    MiniMap,
    Panel,
    Position,
    ReactFlow,
    ReactFlowProvider,
    getSmoothStepPath,
    useReactFlow,
    type Edge,
    type EdgeProps,
    type EdgeTypes,
    type Node,
    type NodeProps,
    type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
    Activity,
    ArrowUpRight,
    BatteryCharging,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Cpu,
    Droplets,
    Flame,
    Gauge,
    GitBranch,
    Home,
    Lightbulb,
    Maximize2,
    Minimize2,
    Network,
    Pencil,
    PlugZap,
    Plus,
    Server,
    Sparkles,
    Sun,
    UtensilsCrossed,
    X,
    Zap,
} from "lucide-react";
import type {
    EnergyInsightsReport,
    HouseAsset,
    HouseCircuit,
    HouseRelationship,
    Resource,
} from "../../api/client";
import { RollingNumber } from "../RollingNumber";
import { Badge, Button } from "../ui";

// ── Types & Helpers ──────────────────────────────────────────────────────────

type GridViewFilter = "bus" | "all_breakers" | "heavy_240v";

type LoadBusId = "hvac" | "network" | "water" | "kitchen" | "living";

interface UtilityNodeData extends Record<string, unknown> {
    nodeKind: "utility";
    title: string;
    subtitle: string;
    meterModel: string;
    liveWatts: number;
    meteredWatts: number;
    hvacWatts: number;
    panelCount: number;
    circuitCount: number;
}

interface ServicePanelNodeData extends Record<string, unknown> {
    nodeKind: "panel";
    panelId: string;
    title: string;
    subtitle: string;
    isSubpanel: boolean;
    circuitCount: number;
    twoPoleCount: number;
    verifiedCount: number;
    liveWatts: number;
    hasLiveMeter: boolean;
}

interface LoadBusNodeData extends Record<string, unknown> {
    nodeKind: "bus";
    busId: LoadBusId;
    title: string;
    subtitle: string;
    accent: string;
    circuitCount: number;
    twoPoleCount: number;
    slotPreview: string[];
    liveWatts: number;
    statusText: string;
    isActive: boolean;
    expanded: boolean;
    onToggleExpand: () => void;
    circuits: HouseCircuit[];
}

interface BreakerNodeData extends Record<string, unknown> {
    nodeKind: "breaker";
    circuit: HouseCircuit;
    accent: string;
    isTwoPole: boolean;
    liveWatts: number | null;
    statusText: string;
    isActive: boolean;
}

interface ConnectedLoadNodeData extends Record<string, unknown> {
    nodeKind: "load";
    title: string;
    subtitle: string;
    category: "hvac" | "network" | "water" | "lighting" | "appliance" | "outlet";
    accent: string;
    liveWatts: number | null;
    statusBadge: string;
    isActive: boolean;
    routeTo: string;
    assetId?: string;
}

interface ExpansionSlotNodeData extends Record<string, unknown> {
    nodeKind: "expansion";
    slotKey: "smart_panel" | "solar" | "battery" | "ev";
    title: string;
    subtitle: string;
    protocols: string;
    accent: string;
}

type GridNodeData =
    | UtilityNodeData
    | ServicePanelNodeData
    | LoadBusNodeData
    | BreakerNodeData
    | ConnectedLoadNodeData
    | ExpansionSlotNodeData;

type GridFlowNode = Node<GridNodeData>;

interface PowerEdgeData extends Record<string, unknown> {
    color: string;
    active: boolean;
    fast?: boolean;
    dashed?: boolean;
    label?: string;
    watts?: number | null;
    strokeWidth?: number;
}

type PowerFlowEdgeType = Edge<PowerEdgeData, "power_flow">;

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.length > 0 ? v : null;
}

function formatWatts(w: number): string {
    if (w >= 1000) return `${(w / 1000).toFixed(2)} kW`;
    return `${Math.round(w)} W`;
}

function classifyCircuitBus(c: HouseCircuit): LoadBusId | "subpanel_feed" {
    const t = `${c.label_verbatim} ${c.note ?? ""} ${c.load_notes ?? ""}`.toLowerCase();
    if (t.includes("sub panel") || t.includes("subpanel")) return "subpanel_feed";
    if (
        t.includes("hvac") ||
        (t.includes("heat") && !t.includes("water")) ||
        t.includes("furnace") ||
        t.includes("ac ") ||
        t.includes("air handler") ||
        t.includes("condenser")
    ) {
        return "hvac";
    }
    if (
        t.includes("it ") ||
        t.includes("it outlet") ||
        t.includes("network") ||
        t.includes("rack") ||
        t.includes("server") ||
        t.includes("office")
    ) {
        return "network";
    }
    if (
        t.includes("water") ||
        t.includes("well") ||
        t.includes("septic") ||
        t.includes("softner") ||
        t.includes("softener") ||
        t.includes("sump") ||
        t.includes("pump")
    ) {
        return "water";
    }
    if (
        t.includes("range") ||
        t.includes("oven") ||
        t.includes("stove") ||
        t.includes("dish") ||
        t.includes("fridge") ||
        t.includes("refrig") ||
        t.includes("microwave") ||
        t.includes("kitchen") ||
        t.includes("dryer") ||
        t.includes("washer") ||
        t.includes("laundry") ||
        t.includes("disposal")
    ) {
        return "kitchen";
    }
    return "living";
}

function resolveCssColor(varName: string, fallback: string): string {
    if (typeof window === "undefined") return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return v || fallback;
}

function busAppearance(busId: LoadBusId): { title: string; accent: string } {
    switch (busId) {
        case "hvac":
            return { title: "HVAC & Thermal Bus", accent: "var(--accent)" };
        case "network":
            return { title: "IT & Network Rack", accent: "var(--status-info)" };
        case "water":
            return { title: "Hot Water & Treatment", accent: "var(--chart-3)" };
        case "kitchen":
            return { title: "Kitchen & Laundry", accent: "var(--chart-4)" };
        case "living":
            return { title: "Rooms, Lighting & General", accent: "var(--status-ok)" };
    }
}

function BusIcon({ busId }: { busId: LoadBusId }) {
    switch (busId) {
        case "hvac":
            return <Flame className="h-4 w-4" />;
        case "network":
            return <Server className="h-4 w-4" />;
        case "water":
            return <Droplets className="h-4 w-4" />;
        case "kitchen":
            return <UtensilsCrossed className="h-4 w-4" />;
        case "living":
            return <Home className="h-4 w-4" />;
    }
}

function LoadCategoryIcon({ category }: { category: ConnectedLoadNodeData["category"] }) {
    switch (category) {
        case "hvac":
            return <Flame className="h-3.5 w-3.5" />;
        case "network":
            return <Network className="h-3.5 w-3.5" />;
        case "water":
            return <Droplets className="h-3.5 w-3.5" />;
        case "lighting":
            return <Lightbulb className="h-3.5 w-3.5" />;
        case "outlet":
            return <PlugZap className="h-3.5 w-3.5" />;
        default:
            return <Cpu className="h-3.5 w-3.5" />;
    }
}

function ExpansionIcon({ slotKey }: { slotKey: ExpansionSlotNodeData["slotKey"] }) {
    switch (slotKey) {
        case "solar":
            return <Sun className="h-4 w-4" />;
        case "battery":
            return <BatteryCharging className="h-4 w-4" />;
        case "ev":
            return <Zap className="h-4 w-4" />;
        default:
            return <Gauge className="h-4 w-4" />;
    }
}

// ── Custom Animated Power-Flow Edge ──────────────────────────────────────────

function PowerFlowEdge({
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    data,
    selected,
}: EdgeProps<PowerFlowEdgeType>) {
    const [edgePath, labelX, labelY] = getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        borderRadius: 18,
    });

    const color = data?.color ?? "var(--border-strong)";
    const active = data?.active ?? false;
    const fast = data?.fast ?? false;
    const dashed = data?.dashed ?? false;
    const strokeWidth = data?.strokeWidth ?? (active ? 2.6 : 1.7);

    return (
        <>
            {/* Subtle glowing under-rail for energized paths */}
            {active && (
                <BaseEdge
                    id={`${id}-glow`}
                    path={edgePath}
                    style={{
                        stroke: color,
                        strokeWidth: strokeWidth + 4,
                        strokeOpacity: selected ? 0.34 : 0.16,
                    }}
                />
            )}
            {/* Base static busbar line */}
            <BaseEdge
                id={id}
                path={edgePath}
                style={{
                    stroke: color,
                    strokeWidth,
                    strokeOpacity: dashed ? 0.45 : active ? 0.38 : 0.48,
                    strokeDasharray: dashed ? "5 5" : undefined,
                }}
            />
            {/* Animated current-pulse overlay */}
            {active && !dashed && (
                <path
                    d={edgePath}
                    fill="none"
                    stroke={color}
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                    className={fast ? "sentinel-power-flow-edge-fast" : "sentinel-power-flow-edge"}
                />
            )}
            {data?.label && (
                <EdgeLabelRenderer>
                    <div
                        style={{
                            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                            borderColor: active
                                ? `color-mix(in srgb, ${color} 45%, var(--border-subtle))`
                                : "var(--border-subtle)",
                            color: active ? color : "var(--text-muted)",
                        }}
                        className="pointer-events-none absolute rounded-full border bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[9.5px] font-semibold shadow-sm"
                    >
                        {data.label}
                    </div>
                </EdgeLabelRenderer>
            )}
        </>
    );
}

// ── Custom Grid Nodes ────────────────────────────────────────────────────────

function UtilityMeterNode({ data, selected }: NodeProps<Node<UtilityNodeData>>) {
    return (
        <div
            className={`relative w-[264px] overflow-hidden rounded-2xl border bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-md)] transition-all ${
                selected
                    ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/45"
                    : "border-[var(--border-strong)]/80 hover:border-[var(--accent)]/60"
            }`}
        >
            <div
                className="pointer-events-none absolute inset-x-0 top-0 h-1"
                style={{
                    background: "linear-gradient(90deg, var(--accent), var(--status-warn), var(--accent))",
                }}
            />
            <div className="flex items-start justify-between gap-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Zap className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--accent)]">
                            Utility Service
                        </div>
                        <div className="truncate text-[14.5px] font-bold tracking-tight text-[var(--text-primary)]">
                            {data.title}
                        </div>
                    </div>
                </div>
                <span className="shrink-0 rounded-full border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--status-ok)]">
                    240V
                </span>
            </div>

            <div className="mt-3 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 px-3 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[10.5px] font-medium text-[var(--text-muted)]">Live Grid Load</span>
                    <span className="font-mono text-[19px] font-bold text-[var(--text-primary)]">
                        {data.liveWatts >= 1000 ? (
                            <RollingNumber value={data.liveWatts / 1000} decimals={2} suffix=" kW" />
                        ) : (
                            <RollingNumber value={Math.round(data.liveWatts)} suffix=" W" />
                        )}
                    </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)]">
                    <span>{data.meterModel || "Split-Phase 60Hz"}</span>
                    <span>
                        {data.panelCount} panels · {data.circuitCount} ckts
                    </span>
                </div>
            </div>

            <Handle
                type="target"
                position={Position.Top}
                id="gen-in"
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-surface)] !bg-[var(--status-ok)]"
            />
            <Handle
                type="source"
                position={Position.Right}
                id="grid-out"
                className="!h-3 !w-3 !border-2 !border-[var(--bg-surface)] !bg-[var(--accent)]"
            />
            <Handle
                type="target"
                position={Position.Bottom}
                id="backup-in"
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-surface)] !bg-[var(--status-info)]"
            />
        </div>
    );
}

function ServicePanelNode({ data, selected }: NodeProps<Node<ServicePanelNodeData>>) {
    const accent = data.isSubpanel ? "var(--chart-3)" : "var(--status-warn)";
    return (
        <div
            className={`relative w-[272px] overflow-hidden rounded-2xl border bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-md)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/50" : "hover:border-[var(--border-strong)]"
            }`}
            style={{
                borderColor: selected ? accent : `color-mix(in srgb, ${accent} 38%, var(--border-subtle))`,
            }}
        >
            {/* Energized Dual-Phase Busbar Accent */}
            <div
                className="pointer-events-none absolute inset-y-3 left-0 w-1 rounded-r-full"
                style={{ backgroundColor: accent }}
            />

            <div className="flex items-start justify-between gap-2 pl-1">
                <div className="min-w-0">
                    <div
                        className="text-[10px] font-bold uppercase tracking-[0.12em]"
                        style={{ color: accent }}
                    >
                        {data.isSubpanel ? "Subpanel Bus" : "Main Distribution Panel"}
                    </div>
                    <div className="mt-0.5 truncate text-[14px] font-bold tracking-tight text-[var(--text-primary)]">
                        {data.title}
                    </div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">{data.subtitle}</div>
                </div>
                <span className="shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px] font-bold text-[var(--text-primary)]">
                    {data.circuitCount} ckts
                </span>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-1.5 pl-1 font-mono text-[10.5px]">
                <div className="rounded-lg bg-[var(--bg-canvas)]/70 px-2 py-1.5 text-center">
                    <div className="text-[9px] uppercase text-[var(--text-muted)]">240V 2P</div>
                    <div className="font-bold text-[var(--text-primary)]">{data.twoPoleCount}</div>
                </div>
                <div className="rounded-lg bg-[var(--bg-canvas)]/70 px-2 py-1.5 text-center">
                    <div className="text-[9px] uppercase text-[var(--text-muted)]">120V 1P</div>
                    <div className="font-bold text-[var(--text-primary)]">
                        {Math.max(0, data.circuitCount - data.twoPoleCount)}
                    </div>
                </div>
                <div className="rounded-lg bg-[var(--bg-canvas)]/70 px-2 py-1.5 text-center">
                    <div className="text-[9px] uppercase text-[var(--text-muted)]">Live</div>
                    <div className="font-bold" style={{ color: accent }}>
                        {data.liveWatts > 0 ? formatWatts(data.liveWatts) : "—"}
                    </div>
                </div>
            </div>

            <div className="mt-2.5 flex items-center justify-between pl-1 text-[10.5px]">
                <span
                    className={`inline-flex items-center gap-1 font-medium ${
                        data.hasLiveMeter ? "text-[var(--status-ok)]" : "text-[var(--text-muted)]"
                    }`}
                >
                    <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                            backgroundColor: data.hasLiveMeter ? "var(--status-ok)" : "var(--border-strong)",
                        }}
                    />
                    {data.hasLiveMeter ? "Partial live telemetry" : "Smart panel / CT ready"}
                </span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">L1 · L2</span>
            </div>

            <Handle
                type="target"
                position={Position.Left}
                className="!h-3 !w-3 !border-2 !border-[var(--bg-surface)] !bg-[var(--accent)]"
            />
            <Handle
                type="target"
                position={Position.Top}
                id="meter-in"
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-surface)] !bg-[var(--status-ok)]"
            />
            <Handle
                type="source"
                position={Position.Right}
                className="!h-3 !w-3 !border-2 !border-[var(--bg-surface)]"
                style={{ backgroundColor: accent }}
            />
        </div>
    );
}

function LoadBusNode({ data, selected }: NodeProps<Node<LoadBusNodeData>>) {
    return (
        <div
            className={`relative w-[278px] overflow-hidden rounded-2xl border bg-[var(--bg-surface)] p-3.5 shadow-[var(--shadow-sm)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/50" : "hover:border-[var(--border-strong)]"
            }`}
            style={{
                borderColor: selected
                    ? data.accent
                    : data.isActive
                      ? `color-mix(in srgb, ${data.accent} 48%, var(--border-subtle))`
                      : "var(--border-subtle)",
            }}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                    <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                        style={{
                            backgroundColor: `color-mix(in srgb, ${data.accent} 15%, transparent)`,
                            color: data.accent,
                        }}
                    >
                        <BusIcon busId={data.busId} />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                            {data.title}
                        </div>
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                            {data.circuitCount} {data.circuitCount === 1 ? "breaker" : "breakers"}
                            {data.twoPoleCount > 0 ? ` · ${data.twoPoleCount}× 240V` : ""}
                        </div>
                    </div>
                </div>
                <span
                    className="shrink-0 rounded-full px-2 py-0.5 font-mono text-[10.5px] font-semibold"
                    style={{
                        backgroundColor: data.isActive
                            ? `color-mix(in srgb, ${data.accent} 16%, transparent)`
                            : "var(--bg-subtle)",
                        color: data.isActive ? data.accent : "var(--text-muted)",
                    }}
                >
                    {data.statusText}
                </span>
            </div>

            {data.slotPreview.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1">
                    {data.slotPreview.slice(0, 4).map((lbl, idx) => (
                        <span
                            key={`${lbl}-${idx}`}
                            className="max-w-[125px] truncate rounded-md border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                        >
                            {lbl}
                        </span>
                    ))}
                    {data.slotPreview.length > 4 && (
                        <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                            +{data.slotPreview.length - 4}
                        </span>
                    )}
                </div>
            )}

            <div className="mt-2.5 flex items-center justify-between border-t border-[var(--border-subtle)]/55 pt-2">
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        data.onToggleExpand();
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                >
                    {data.expanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-[var(--accent)]" />
                    ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    {data.expanded ? "Collapse breakers" : `Expand ${data.circuitCount} breakers`}
                </button>
                {data.liveWatts > 0 && (
                    <span className="font-mono text-[11px] font-semibold" style={{ color: data.accent }}>
                        {formatWatts(data.liveWatts)}
                    </span>
                )}
            </div>

            <Handle
                type="target"
                position={Position.Left}
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
            <Handle
                type="source"
                position={Position.Right}
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
        </div>
    );
}

function BreakerNode({ data, selected }: NodeProps<Node<BreakerNodeData>>) {
    const c = data.circuit;
    const isVerified = c.verification_status === "verified";
    return (
        <div
            className={`relative w-[256px] overflow-hidden rounded-xl border bg-[var(--bg-surface)] px-3 py-2.5 shadow-[var(--shadow-sm)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/55" : "hover:border-[var(--border-strong)]"
            }`}
            style={{
                borderColor: selected
                    ? data.accent
                    : data.isTwoPole
                      ? `color-mix(in srgb, ${data.accent} 45%, var(--border-subtle))`
                      : "var(--border-subtle)",
            }}
        >
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span
                        className="flex h-6 min-w-[30px] shrink-0 items-center justify-center rounded-md px-1 font-mono text-[10.5px] font-bold"
                        style={{
                            backgroundColor: data.isTwoPole
                                ? `color-mix(in srgb, ${data.accent} 18%, transparent)`
                                : "var(--bg-subtle)",
                            color: data.isTwoPole ? data.accent : "var(--text-primary)",
                        }}
                    >
                        {c.positions.join("/")}
                    </span>
                    <div className="min-w-0">
                        <div className="flex items-center gap-1">
                            <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                {c.label_verbatim}
                            </span>
                            {isVerified && (
                                <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                            )}
                        </div>
                        <div className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                            <span>{data.isTwoPole ? "240V · 2P" : "120V · 1P"}</span>
                            {c.amperes ? <span>· {c.amperes}A</span> : null}
                        </div>
                    </div>
                </div>

                {/* Mini Breaker Toggle + Live/CT Pill */}
                <div className="flex shrink-0 items-center gap-1.5">
                    <span
                        className="rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-semibold"
                        style={{
                            backgroundColor: data.isActive
                                ? `color-mix(in srgb, ${data.accent} 16%, transparent)`
                                : "var(--bg-subtle)",
                            color: data.isActive ? data.accent : "var(--text-muted)",
                        }}
                    >
                        {data.liveWatts !== null ? formatWatts(data.liveWatts) : data.statusText}
                    </span>
                    <div className="flex h-6 w-3.5 items-center justify-center rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)]">
                        <span
                            className="block h-3 w-1.5 rounded-sm"
                            style={{
                                backgroundColor: data.isActive
                                    ? data.accent
                                    : data.isTwoPole
                                      ? "var(--accent)"
                                      : "var(--text-muted)",
                            }}
                        />
                    </div>
                </div>
            </div>

            <Handle
                type="target"
                position={Position.Left}
                className="!h-2 !w-2 !border !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
            <Handle
                type="source"
                position={Position.Right}
                className="!h-2 !w-2 !border !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
        </div>
    );
}

function ConnectedLoadNode({ data, selected }: NodeProps<Node<ConnectedLoadNodeData>>) {
    return (
        <div
            className={`relative w-[248px] overflow-hidden rounded-2xl border bg-[var(--bg-surface)] px-3.5 py-3 shadow-[var(--shadow-sm)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/50" : "hover:border-[var(--border-strong)]"
            }`}
            style={{
                borderColor: selected
                    ? data.accent
                    : data.isActive
                      ? `color-mix(in srgb, ${data.accent} 42%, var(--border-subtle))`
                      : "var(--border-subtle)",
            }}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                        style={{
                            backgroundColor: `color-mix(in srgb, ${data.accent} 15%, transparent)`,
                            color: data.accent,
                        }}
                    >
                        <LoadCategoryIcon category={data.category} />
                    </span>
                    <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {data.title}
                        </div>
                        <div className="truncate text-[10.5px] text-[var(--text-muted)]">{data.subtitle}</div>
                    </div>
                </div>
                <span
                    className={`h-2 w-2 shrink-0 rounded-full ${data.isActive ? "animate-pulse" : ""}`}
                    style={{
                        backgroundColor: data.isActive ? data.accent : "var(--border-strong)",
                    }}
                />
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-2 text-[10.5px]">
                <span
                    className="rounded-full px-2 py-0.5 font-mono font-semibold"
                    style={{
                        backgroundColor: data.isActive
                            ? `color-mix(in srgb, ${data.accent} 14%, transparent)`
                            : "var(--bg-subtle)",
                        color: data.isActive ? data.accent : "var(--text-muted)",
                    }}
                >
                    {data.statusBadge}
                </span>
                {data.liveWatts !== null && data.liveWatts > 0 && (
                    <span className="font-mono font-bold text-[var(--text-primary)]">
                        {formatWatts(data.liveWatts)}
                    </span>
                )}
            </div>

            <Handle
                type="target"
                position={Position.Left}
                className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
        </div>
    );
}

function ExpansionSlotNode({ data, selected }: NodeProps<Node<ExpansionSlotNodeData>>) {
    return (
        <div
            className={`relative w-[244px] rounded-2xl border border-dashed bg-[var(--bg-surface)]/85 px-3.5 py-3 transition-all ${
                selected
                    ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/40"
                    : "border-[var(--border-strong)]/70 hover:border-[var(--accent)]/60"
            }`}
        >
            <div className="flex items-start gap-2.5">
                <span
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-dashed"
                    style={{
                        borderColor: `color-mix(in srgb, ${data.accent} 55%, transparent)`,
                        color: data.accent,
                        backgroundColor: `color-mix(in srgb, ${data.accent} 10%, transparent)`,
                    }}
                >
                    <ExpansionIcon slotKey={data.slotKey} />
                </span>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {data.title}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.25 text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                            Ready
                        </span>
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)]">
                        {data.subtitle}
                    </div>
                    <div className="mt-1 truncate font-mono text-[9.5px] text-[var(--text-secondary)] opacity-80">
                        {data.protocols}
                    </div>
                </div>
            </div>

            <Handle
                type="source"
                position={Position.Bottom}
                id="bottom-out"
                className="!h-2 !w-2 !border !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
            <Handle
                type="source"
                position={Position.Top}
                id="top-out"
                className="!h-2 !w-2 !border !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
            <Handle
                type="target"
                position={Position.Left}
                id="left-in"
                className="!h-2 !w-2 !border !border-[var(--bg-surface)]"
                style={{ backgroundColor: data.accent }}
            />
        </div>
    );
}

const GRID_NODE_TYPES: NodeTypes = {
    utility: UtilityMeterNode,
    panel: ServicePanelNode,
    bus: LoadBusNode,
    breaker: BreakerNode,
    load: ConnectedLoadNode,
    expansion: ExpansionSlotNode,
};

const GRID_EDGE_TYPES: EdgeTypes = {
    power_flow: PowerFlowEdge,
};

// ── Inner Graph Component ────────────────────────────────────────────────────

function ElectricalGridCanvas({
    circuits,
    assets,
    relationships,
    resources,
    energy,
    onEditCircuit,
}: {
    circuits: HouseCircuit[];
    assets: HouseAsset[];
    relationships: HouseRelationship[];
    resources: Resource[];
    energy?: EnergyInsightsReport | null;
    onEditCircuit: (circuit: HouseCircuit) => void;
}) {
    const { fitView } = useReactFlow();
    const [viewFilter, setViewFilter] = useState<GridViewFilter>("bus");
    const [expandedBuses, setExpandedBuses] = useState<Record<string, boolean>>({});
    const [showExpansion, setShowExpansion] = useState<boolean>(true);
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
    const [fullscreen, setFullscreen] = useState<boolean>(false);

    const scheduleFitView = useCallback(() => {
        window.setTimeout(() => {
            void fitView({ padding: 0.16, duration: 360 });
        }, 50);
    }, [fitView]);

    const toggleBus = useCallback(
        (busId: LoadBusId) => {
            setExpandedBuses((prev) => ({ ...prev, [busId]: !prev[busId] }));
            scheduleFitView();
        },
        [scheduleFitView],
    );

    // Live household telemetry aggregation from Sentinel resources
    const liveTelemetry = useMemo(() => {
        const thermostats = resources.filter((r) => (r.kind as string) === "thermostat");
        const heatingZones = thermostats.filter(
            (t) => (asStr(asState(t).hvac_state) ?? "").toLowerCase() === "heating",
        );
        const coolingZones = thermostats.filter(
            (t) => (asStr(asState(t).hvac_state) ?? "").toLowerCase() === "cooling",
        );
        const hvacHeatW = (energy?.settings.hvac_heat_kw ?? 3.5) * 1000;
        const hvacCoolW = (energy?.settings.hvac_cool_kw ?? 3.2) * 1000;
        const hvacWatts = heatingZones.length * hvacHeatW + coolingZones.length * hvacCoolW;
        const hvacState: "heating" | "cooling" | "idle" =
            heatingZones.length > 0 ? "heating" : coolingZones.length > 0 ? "cooling" : "idle";

        const netDevices = resources.filter((r) => (r.kind as string) === "network_device");
        const rackPoeWatts = netDevices.reduce((sum, d) => {
            const st = asState(d);
            return sum + (asNum(st.power_w) ?? asNum(st.poe_power_w) ?? asNum(st.poe_watts) ?? 0);
        }, 0);
        const totalClients = netDevices.reduce(
            (sum, d) => sum + (asNum(asState(d).connected_clients) ?? 0),
            0,
        );

        const lights = resources.filter(
            (r) => (r.kind as string) === "light" || (r.kind as string) === "floodlight",
        );
        const litLights = lights.filter((l) => l.health !== "unreachable" && asState(l).on === true);
        const estLightsWatts = litLights.reduce((sum, l) => {
            const br = asNum(asState(l).brightness) ?? 100;
            return sum + Math.max(2, (br / 100) * 9.5);
        }, 0);

        const outlets = resources.filter(
            (r) => (r.kind as string) === "outlet" || (r.kind as string) === "switch",
        );
        const smartOutletWatts = outlets.reduce((sum, o) => {
            const st = asState(o);
            return sum + (asNum(st.power_w) ?? asNum(st.power_watts) ?? 0);
        }, 0);

        const meteredWatts = rackPoeWatts + smartOutletWatts;
        const totalLiveWatts = meteredWatts + hvacWatts + estLightsWatts + (energy?.live.overhead_watts ?? 0);

        return {
            thermostats,
            hvacState,
            hvacWatts,
            rackPoeWatts,
            totalClients,
            lightsCount: lights.length,
            litLightsCount: litLights.length,
            estLightsWatts,
            outlets,
            smartOutletWatts,
            meteredWatts,
            totalLiveWatts,
        };
    }, [resources, energy]);

    // Build deterministic, cleanly-spaced React Flow graph
    const { nodes, edges } = useMemo<{
        nodes: GridFlowNode[];
        edges: PowerFlowEdgeType[];
    }>(() => {
        const outNodes: GridFlowNode[] = [];
        const outEdges: PowerFlowEdgeType[] = [];

        const meterAsset = assets.find((a) => a.id === "elec-utility-meter");
        const socketAsset = assets.find((a) => a.id === "elec-meter-socket");
        const panelAssets = assets.filter(
            (a) =>
                a.system_id === "sys-electrical" &&
                (a.id.includes("main") ||
                    a.id.includes("panel") ||
                    a.id.includes("septic") ||
                    a.name.toLowerCase().includes("panel")),
        );

        const panelIds = Array.from(
            new Set([...panelAssets.map((p) => p.id), ...circuits.map((c) => c.panel_asset_id)]),
        );
        const mainPanelId = panelIds.find((id) => id.includes("main")) ?? panelIds[0] ?? "elec-main";
        const subpanelIds = panelIds.filter((id) => id !== mainPanelId);

        const mainPanelAsset = assets.find((a) => a.id === mainPanelId);
        const mainCircuits = circuits.filter((c) => c.panel_asset_id === mainPanelId);

        // X Coordinates for crisp left-to-right electrical busbar alignment
        const X_UTIL = 40;
        const X_PANEL = 390;
        const X_BUS = 760;
        const X_LOAD = 1140;

        // 1. Build Load Buses / Breakers first so we know total vertical height to vertically center Utility + Main Panel!
        const circuitsByBus: Record<LoadBusId, HouseCircuit[]> = {
            hvac: [],
            network: [],
            water: [],
            kitchen: [],
            living: [],
        };
        let subpanelFeederCircuit: HouseCircuit | null = null;

        for (const c of mainCircuits) {
            const cls = classifyCircuitBus(c);
            if (cls === "subpanel_feed") {
                subpanelFeederCircuit = c;
            } else {
                circuitsByBus[cls].push(c);
            }
        }

        // Helper to inspect assets for each bus
        const hvacAssets = assets.filter((a) => a.system_id === "sys-hvac");
        const netAssets = assets.filter((a) => a.system_id === "sys-network");
        const waterAssets = assets.filter(
            (a) => a.system_id === "sys-water" && (a.id.includes("heater") || a.id.includes("softener")),
        );
        const subpanelFedIds = new Set(
            relationships
                .filter((r) => r.relationship_type === "feeds" && subpanelIds.includes(r.source_id))
                .map((r) => r.target_id),
        );
        const subpanelAssets = assets.filter(
            (a) => subpanelFedIds.has(a.id) || a.id.includes("well-pump") || a.id.includes("wastewater"),
        );

        let curY = 120;

        if (viewFilter === "bus") {
            const busOrder: LoadBusId[] = ["hvac", "network", "water", "kitchen", "living"];

            for (const busId of busOrder) {
                const busCircuits = circuitsByBus[busId];
                if (busCircuits.length === 0) continue;

                const { title, accent } = busAppearance(busId);
                const twoPoleCount = busCircuits.filter((c) => c.pole_count >= 2).length;
                const isExpanded = Boolean(expandedBuses[busId]);

                let liveWatts = 0;
                let statusText = "Standby";
                let isActive = false;
                let fast = false;

                if (busId === "hvac") {
                    liveWatts = liveTelemetry.hvacWatts;
                    if (liveTelemetry.hvacState === "heating") {
                        statusText = "Heating";
                        isActive = true;
                        fast = true;
                    } else if (liveTelemetry.hvacState === "cooling") {
                        statusText = "Cooling";
                        isActive = true;
                        fast = true;
                    } else {
                        statusText = "Idle";
                    }
                } else if (busId === "network") {
                    liveWatts = liveTelemetry.rackPoeWatts;
                    isActive = liveWatts > 0 || liveTelemetry.totalClients > 0;
                    statusText = liveWatts > 0 ? `${liveWatts.toFixed(1)}W PoE` : "Online";
                } else if (busId === "living") {
                    liveWatts = liveTelemetry.estLightsWatts + liveTelemetry.smartOutletWatts;
                    isActive = liveTelemetry.litLightsCount > 0 || liveTelemetry.smartOutletWatts > 0;
                    statusText =
                        liveTelemetry.litLightsCount > 0
                            ? `${liveTelemetry.litLightsCount} lights on`
                            : "Standby";
                } else {
                    statusText = "CT Ready";
                }

                const busNodeId = `bus-${busId}`;
                const startY = curY;

                // Determine downstream load nodes for this bus
                const downstreamLoads: ConnectedLoadNodeData[] = [];
                if (busId === "hvac") {
                    const outdoor = hvacAssets.find((a) => a.id.includes("outdoor"));
                    const indoor = hvacAssets.find((a) => a.id.includes("air-handler"));
                    const avgTemp =
                        liveTelemetry.thermostats.length > 0
                            ? liveTelemetry.thermostats.reduce((s, t) => {
                                  const st = asState(t);
                                  return s + (asNum(st.temp_f) ?? asNum(st.current_temp_f) ?? 70);
                              }, 0) / liveTelemetry.thermostats.length
                            : null;
                    downstreamLoads.push({
                        nodeKind: "load",
                        title: outdoor?.name ?? "Outdoor HVAC Condenser",
                        subtitle:
                            [outdoor?.manufacturer, outdoor?.model].filter(Boolean).join(" ") ||
                            "240V Condenser / Heat Pump",
                        category: "hvac",
                        accent:
                            liveTelemetry.hvacState === "cooling" ? "var(--status-info)" : "var(--accent)",
                        liveWatts: liveTelemetry.hvacWatts > 0 ? liveTelemetry.hvacWatts : null,
                        statusBadge:
                            liveTelemetry.hvacState === "heating"
                                ? "Heating Active"
                                : liveTelemetry.hvacState === "cooling"
                                  ? "Cooling Active"
                                  : avgTemp !== null
                                    ? `${avgTemp.toFixed(1)}°F · Idle`
                                    : "Idle",
                        isActive: liveTelemetry.hvacState !== "idle",
                        routeTo: outdoor ? `/house/assets/${outdoor.id}` : "/climate",
                        assetId: outdoor?.id,
                    });
                    if (indoor) {
                        downstreamLoads.push({
                            nodeKind: "load",
                            title: indoor.name,
                            subtitle: [indoor.manufacturer, "Blower & Aux Heat"].filter(Boolean).join(" · "),
                            category: "hvac",
                            accent: "var(--accent)",
                            liveWatts: null,
                            statusBadge: liveTelemetry.hvacState !== "idle" ? "Fan Running" : "Standby",
                            isActive: liveTelemetry.hvacState !== "idle",
                            routeTo: `/house/assets/${indoor.id}`,
                            assetId: indoor.id,
                        });
                    }
                } else if (busId === "network") {
                    const rackSwitch = netAssets.find((a) => a.id.includes("switch"));
                    const rackUps = netAssets.find((a) => a.id.includes("ups"));
                    downstreamLoads.push({
                        nodeKind: "load",
                        title: rackSwitch?.name ?? "Core Rack & PoE",
                        subtitle: `${liveTelemetry.totalClients} clients · Gateway + Switch + APs`,
                        category: "network",
                        accent: "var(--status-info)",
                        liveWatts: liveTelemetry.rackPoeWatts,
                        statusBadge: "Live PoE Metered",
                        isActive: true,
                        routeTo: "/network",
                        assetId: rackSwitch?.id,
                    });
                    if (rackUps) {
                        downstreamLoads.push({
                            nodeKind: "load",
                            title: rackUps.name,
                            subtitle: "Battery Backup · NAS & Fiber ONT",
                            category: "network",
                            accent: "var(--status-info)",
                            liveWatts: null,
                            statusBadge: "Protected",
                            isActive: true,
                            routeTo: `/house/assets/${rackUps.id}`,
                            assetId: rackUps.id,
                        });
                    }
                } else if (busId === "water") {
                    for (const wa of waterAssets.slice(0, 2)) {
                        downstreamLoads.push({
                            nodeKind: "load",
                            title: wa.name,
                            subtitle: wa.category.replaceAll("_", " "),
                            category: "water",
                            accent: "var(--chart-3)",
                            liveWatts: null,
                            statusBadge: "CT Ready",
                            isActive: false,
                            routeTo: `/house/assets/${wa.id}`,
                            assetId: wa.id,
                        });
                    }
                } else if (busId === "living") {
                    downstreamLoads.push({
                        nodeKind: "load",
                        title: "Whole-Home Smart Lighting",
                        subtitle: `Smart Lighting (${liveTelemetry.lightsCount} lights)`,
                        category: "lighting",
                        accent: "var(--status-warn)",
                        liveWatts:
                            liveTelemetry.estLightsWatts > 0
                                ? Math.round(liveTelemetry.estLightsWatts)
                                : null,
                        statusBadge:
                            liveTelemetry.litLightsCount > 0
                                ? `${liveTelemetry.litLightsCount}/${liveTelemetry.lightsCount} On`
                                : "All Off",
                        isActive: liveTelemetry.litLightsCount > 0,
                        routeTo: "/lights",
                    });
                    if (liveTelemetry.outlets.length > 0) {
                        downstreamLoads.push({
                            nodeKind: "load",
                            title: `Smart Outlets (${liveTelemetry.outlets.length})`,
                            subtitle: "Metered smart plugs & switches",
                            category: "outlet",
                            accent: "var(--status-ok)",
                            liveWatts:
                                liveTelemetry.smartOutletWatts > 0 ? liveTelemetry.smartOutletWatts : null,
                            statusBadge: liveTelemetry.smartOutletWatts > 0 ? "Metered" : "Connected",
                            isActive: liveTelemetry.smartOutletWatts > 0,
                            routeTo: "/appliances",
                        });
                    }
                }

                if (!isExpanded) {
                    outNodes.push({
                        id: busNodeId,
                        type: "bus",
                        position: { x: X_BUS, y: startY },
                        data: {
                            nodeKind: "bus",
                            busId,
                            title,
                            subtitle: `${busCircuits.length} circuits`,
                            accent,
                            circuitCount: busCircuits.length,
                            twoPoleCount,
                            slotPreview: busCircuits.map(
                                (c) => `[${c.positions.join("/")}] ${c.label_verbatim}`,
                            ),
                            liveWatts,
                            statusText,
                            isActive,
                            expanded: false,
                            onToggleExpand: () => toggleBus(busId),
                            circuits: busCircuits,
                        },
                    });

                    outEdges.push({
                        id: `e-${mainPanelId}-${busNodeId}`,
                        source: `panel-${mainPanelId}`,
                        target: busNodeId,
                        type: "power_flow",
                        data: {
                            color: accent,
                            active: isActive,
                            fast,
                            label:
                                liveWatts > 0
                                    ? formatWatts(liveWatts)
                                    : twoPoleCount > 0
                                      ? "240V Bus"
                                      : undefined,
                            watts: liveWatts,
                        },
                    });

                    // Place connected load nodes neatly aligned to the right of this bus
                    const loadSpacing = 112;
                    downstreamLoads.forEach((ld, lIdx) => {
                        const loadId = `load-${busId}-${lIdx}`;
                        outNodes.push({
                            id: loadId,
                            type: "load",
                            position: { x: X_LOAD, y: startY + lIdx * loadSpacing },
                            data: ld,
                        });
                        outEdges.push({
                            id: `e-${busNodeId}-${loadId}`,
                            source: busNodeId,
                            target: loadId,
                            type: "power_flow",
                            data: {
                                color: ld.accent,
                                active: ld.isActive,
                                fast: busId === "hvac" && ld.isActive,
                            },
                        });
                    });

                    const spanH = Math.max(170, downstreamLoads.length * loadSpacing + 24);
                    curY += spanH;
                } else {
                    // Expanded Bus: show Bus Header + fanned-out individual Breaker cards!
                    outNodes.push({
                        id: busNodeId,
                        type: "bus",
                        position: { x: X_BUS, y: startY },
                        data: {
                            nodeKind: "bus",
                            busId,
                            title,
                            subtitle: `${busCircuits.length} circuits`,
                            accent,
                            circuitCount: busCircuits.length,
                            twoPoleCount,
                            slotPreview: [],
                            liveWatts,
                            statusText,
                            isActive,
                            expanded: true,
                            onToggleExpand: () => toggleBus(busId),
                            circuits: busCircuits,
                        },
                    });
                    outEdges.push({
                        id: `e-${mainPanelId}-${busNodeId}`,
                        source: `panel-${mainPanelId}`,
                        target: busNodeId,
                        type: "power_flow",
                        data: {
                            color: accent,
                            active: isActive,
                            fast,
                            label: liveWatts > 0 ? formatWatts(liveWatts) : undefined,
                        },
                    });

                    busCircuits.forEach((c, idx) => {
                        const brkId = `breaker-${c.id}`;
                        const brkWatts =
                            busId === "network" && idx === 0 && liveTelemetry.rackPoeWatts > 0
                                ? liveTelemetry.rackPoeWatts
                                : busId === "hvac" && idx === 0 && liveTelemetry.hvacWatts > 0
                                  ? liveTelemetry.hvacWatts
                                  : null;
                        outNodes.push({
                            id: brkId,
                            type: "breaker",
                            position: { x: X_LOAD, y: startY + idx * 82 },
                            data: {
                                nodeKind: "breaker",
                                circuit: c,
                                accent,
                                isTwoPole: c.pole_count >= 2,
                                liveWatts: brkWatts,
                                statusText: brkWatts !== null ? formatWatts(brkWatts) : "CT Ready",
                                isActive: brkWatts !== null && brkWatts > 0,
                            },
                        });
                        outEdges.push({
                            id: `e-${busNodeId}-${brkId}`,
                            source: busNodeId,
                            target: brkId,
                            type: "power_flow",
                            data: {
                                color: accent,
                                active: brkWatts !== null && brkWatts > 0,
                                strokeWidth: c.pole_count >= 2 ? 2.2 : 1.5,
                            },
                        });
                    });

                    curY += Math.max(165, busCircuits.length * 82 + 36);
                }
            }
        } else {
            // Individual Breakers View (`all_breakers` or `heavy_240v`)
            const shownCircuits =
                viewFilter === "heavy_240v"
                    ? mainCircuits.filter((c) => c.pole_count >= 2 || (c.amperes ?? 0) >= 30)
                    : mainCircuits;

            const sorted = [...shownCircuits].sort(
                (a, b) => (a.positions[0] ?? 999) - (b.positions[0] ?? 999),
            );

            // Lay out in 2 neat columns when > 10 breakers so it stays super compact and readable!
            const useTwoCols = sorted.length > 10;
            const half = Math.ceil(sorted.length / 2);

            sorted.forEach((c, idx) => {
                const cls = classifyCircuitBus(c);
                const accent = cls === "subpanel_feed" ? "var(--chart-3)" : busAppearance(cls).accent;
                const col = useTwoCols && idx >= half ? 1 : 0;
                const row = useTwoCols && idx >= half ? idx - half : idx;
                const x = col === 0 ? X_BUS : X_LOAD;
                const y = 120 + row * 82;
                const isNet = cls === "network";
                const isHvac = cls === "hvac";
                const liveWatts =
                    isNet && liveTelemetry.rackPoeWatts > 0
                        ? liveTelemetry.rackPoeWatts
                        : isHvac && liveTelemetry.hvacWatts > 0
                          ? liveTelemetry.hvacWatts
                          : null;

                const brkId = `breaker-${c.id}`;
                outNodes.push({
                    id: brkId,
                    type: "breaker",
                    position: { x, y },
                    data: {
                        nodeKind: "breaker",
                        circuit: c,
                        accent,
                        isTwoPole: c.pole_count >= 2,
                        liveWatts,
                        statusText: c.pole_count >= 2 ? "240V" : "CT Ready",
                        isActive: liveWatts !== null && liveWatts > 0,
                    },
                });
                outEdges.push({
                    id: `e-${mainPanelId}-${brkId}`,
                    source: `panel-${mainPanelId}`,
                    target: brkId,
                    type: "power_flow",
                    data: {
                        color: accent,
                        active: liveWatts !== null && liveWatts > 0,
                        strokeWidth: c.pole_count >= 2 ? 2.2 : 1.4,
                    },
                });
            });

            curY = 120 + (useTwoCols ? half : sorted.length) * 82 + 40;
        }

        // 2. Add Subpanels cleanly below the main branches
        for (const subId of subpanelIds) {
            const subAsset = assets.find((a) => a.id === subId);
            const subCircuits = circuits.filter((c) => c.panel_asset_id === subId);
            const subNodeId = `panel-${subId}`;
            const subY = curY + 20;

            outNodes.push({
                id: subNodeId,
                type: "panel",
                position: { x: X_PANEL, y: subY },
                data: {
                    nodeKind: "panel",
                    panelId: subId,
                    title: subAsset?.name ?? "Subpanel",
                    subtitle: subAsset?.manufacturer ?? "Distribution Subpanel",
                    isSubpanel: true,
                    circuitCount: subCircuits.length,
                    twoPoleCount: subCircuits.filter((c) => c.pole_count >= 2).length,
                    verifiedCount: subCircuits.filter((c) => c.verification_status === "verified").length,
                    liveWatts: 0,
                    hasLiveMeter: false,
                },
            });

            outEdges.push({
                id: `e-${mainPanelId}-${subNodeId}`,
                source: `panel-${mainPanelId}`,
                target: subNodeId,
                type: "power_flow",
                data: {
                    color: "var(--chart-3)",
                    active: true,
                    label: subpanelFeederCircuit
                        ? `Feed [${subpanelFeederCircuit.positions.join("/")}] 240V`
                        : "Subpanel Feed",
                    strokeWidth: 2.4,
                },
            });

            subCircuits.forEach((c, idx) => {
                const brkId = `breaker-${c.id}`;
                outNodes.push({
                    id: brkId,
                    type: "breaker",
                    position: { x: X_BUS, y: subY + idx * 82 },
                    data: {
                        nodeKind: "breaker",
                        circuit: c,
                        accent: "var(--chart-3)",
                        isTwoPole: c.pole_count >= 2,
                        liveWatts: null,
                        statusText: "CT Ready",
                        isActive: false,
                    },
                });
                outEdges.push({
                    id: `e-${subNodeId}-${brkId}`,
                    source: subNodeId,
                    target: brkId,
                    type: "power_flow",
                    data: {
                        color: "var(--chart-3)",
                        active: false,
                        strokeWidth: c.pole_count >= 2 ? 2.1 : 1.5,
                    },
                });
            });

            subpanelAssets.slice(0, 2).forEach((sa, idx) => {
                const loadId = `load-sub-${sa.id}`;
                outNodes.push({
                    id: loadId,
                    type: "load",
                    position: { x: X_LOAD, y: subY + idx * 112 },
                    data: {
                        nodeKind: "load",
                        title: sa.name,
                        subtitle: sa.category.replaceAll("_", " "),
                        category: "water",
                        accent: "var(--chart-3)",
                        liveWatts: null,
                        statusBadge: "Subpanel Load",
                        isActive: false,
                        routeTo: `/house/assets/${sa.id}`,
                        assetId: sa.id,
                    },
                });
                const srcId = subCircuits[idx] ? `breaker-${subCircuits[idx].id}` : subNodeId;
                outEdges.push({
                    id: `e-${srcId}-${loadId}`,
                    source: srcId,
                    target: loadId,
                    type: "power_flow",
                    data: {
                        color: "var(--chart-3)",
                        active: false,
                    },
                });
            });

            curY = subY + Math.max(190, Math.max(subCircuits.length * 82, subpanelAssets.length * 112)) + 30;
        }

        // 3. Place Utility Meter + Main Distribution Panel vertically centered beside the main branches
        const mainCenterY = Math.max(180, Math.round((curY - 120) * 0.36));

        outNodes.unshift(
            {
                id: "utility-grid",
                type: "utility",
                position: { x: X_UTIL, y: mainCenterY },
                data: {
                    nodeKind: "utility",
                    title: meterAsset?.name ?? "Utility Grid & Meter",
                    subtitle: socketAsset?.manufacturer ?? "240V Split-Phase Service",
                    meterModel: meterAsset?.model ?? "Smart Utility Meter",
                    liveWatts: liveTelemetry.totalLiveWatts,
                    meteredWatts: liveTelemetry.meteredWatts,
                    hvacWatts: liveTelemetry.hvacWatts,
                    panelCount: panelIds.length,
                    circuitCount: circuits.length,
                },
            },
            {
                id: `panel-${mainPanelId}`,
                type: "panel",
                position: { x: X_PANEL, y: mainCenterY - 8 },
                data: {
                    nodeKind: "panel",
                    panelId: mainPanelId,
                    title: mainPanelAsset?.name ?? "Main Distribution Panel",
                    subtitle: mainPanelAsset?.manufacturer ?? "Square D / Service Panel",
                    isSubpanel: false,
                    circuitCount: mainCircuits.length,
                    twoPoleCount: mainCircuits.filter((c) => c.pole_count >= 2).length,
                    verifiedCount: mainCircuits.filter((c) => c.verification_status === "verified").length,
                    liveWatts: liveTelemetry.totalLiveWatts,
                    hasLiveMeter: liveTelemetry.meteredWatts > 0,
                },
            },
        );

        outEdges.unshift({
            id: `e-utility-main`,
            source: "utility-grid",
            sourceHandle: "grid-out",
            target: `panel-${mainPanelId}`,
            type: "power_flow",
            data: {
                color: "var(--accent)",
                active: true,
                fast: liveTelemetry.totalLiveWatts >= 1500,
                strokeWidth: 3.4,
                label:
                    liveTelemetry.totalLiveWatts > 0
                        ? formatWatts(liveTelemetry.totalLiveWatts)
                        : "240V Main",
            },
        });

        // 4. Optional Future Expansion Slots (Solar, Battery, Smart Breaker / CT Clamps, EV Charger)
        if (showExpansion) {
            outNodes.push(
                {
                    id: "exp-solar",
                    type: "expansion",
                    position: { x: X_UTIL + 10, y: mainCenterY - 148 },
                    data: {
                        nodeKind: "expansion",
                        slotKey: "solar",
                        title: "Solar PV Inverter",
                        subtitle: "Future generation feed-in",
                        protocols: "Enphase · SolarEdge · SunSpec",
                        accent: "var(--status-warn)",
                    },
                },
                {
                    id: "exp-smart-panel",
                    type: "expansion",
                    position: { x: X_PANEL + 14, y: mainCenterY - 148 },
                    data: {
                        nodeKind: "expansion",
                        slotKey: "smart_panel",
                        title: "Smart Breaker / CT Monitor",
                        subtitle: "Plug in live per-circuit watts",
                        protocols: "SPAN · Emporia Vue · Shelly 3EM",
                        accent: "var(--status-ok)",
                    },
                },
                {
                    id: "exp-battery",
                    type: "expansion",
                    position: { x: X_UTIL + 10, y: mainCenterY + 210 },
                    data: {
                        nodeKind: "expansion",
                        slotKey: "battery",
                        title: "Home Battery / Backup",
                        subtitle: "Transfer switch & storage",
                        protocols: "Powerwall · Generac · EcoFlow",
                        accent: "var(--status-info)",
                    },
                },
            );

            outEdges.push(
                {
                    id: "e-exp-solar",
                    source: "exp-solar",
                    sourceHandle: "bottom-out",
                    target: "utility-grid",
                    targetHandle: "gen-in",
                    type: "power_flow",
                    data: { color: "var(--status-warn)", active: false, dashed: true, label: "Solar Ready" },
                },
                {
                    id: "e-exp-smart-panel",
                    source: "exp-smart-panel",
                    sourceHandle: "bottom-out",
                    target: `panel-${mainPanelId}`,
                    targetHandle: "meter-in",
                    type: "power_flow",
                    data: { color: "var(--status-ok)", active: false, dashed: true, label: "CT Telemetry" },
                },
                {
                    id: "e-exp-battery",
                    source: "exp-battery",
                    sourceHandle: "top-out",
                    target: "utility-grid",
                    targetHandle: "backup-in",
                    type: "power_flow",
                    data: { color: "var(--status-info)", active: false, dashed: true, label: "Backup" },
                },
            );
        }

        return { nodes: outNodes, edges: outEdges };
    }, [assets, circuits, relationships, liveTelemetry, viewFilter, expandedBuses, showExpansion, toggleBus]);

    const selectedNode = useMemo(
        () => nodes.find((n) => n.id === selectedNodeId) ?? null,
        [nodes, selectedNodeId],
    );

    return (
        <div
            className={
                fullscreen
                    ? "fixed inset-3 z-50 flex flex-col overflow-hidden rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-2xl"
                    : "relative flex h-[640px] w-full flex-col overflow-hidden rounded-[26px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] shadow-[var(--shadow-md)] sm:h-[700px]"
            }
        >
            <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={GRID_NODE_TYPES}
                edgeTypes={GRID_EDGE_TYPES}
                onNodeClick={(_, node) => setSelectedNodeId(node.id)}
                onPaneClick={() => setSelectedNodeId(null)}
                fitView
                fitViewOptions={{ padding: 0.16 }}
                minZoom={0.28}
                maxZoom={1.75}
                proOptions={{ hideAttribution: true }}
                className="flex-1"
            >
                <Background
                    variant={BackgroundVariant.Dots}
                    gap={24}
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
                        const d = n.data as GridNodeData | undefined;
                        if (!d) return resolveCssColor("--text-muted", "gray");
                        if (d.nodeKind === "utility") return resolveCssColor("--status-warn", "gold");
                        if (d.nodeKind === "panel") {
                            return d.isSubpanel
                                ? resolveCssColor("--chart-3", "teal")
                                : resolveCssColor("--status-warn", "gold");
                        }
                        if (d.nodeKind === "expansion") return resolveCssColor("--border-strong", "gray");
                        if (d.accent.startsWith("var(")) {
                            return resolveCssColor(d.accent.slice(4, -1).trim(), "orange");
                        }
                        return d.accent;
                    }}
                    maskColor="rgba(0, 0, 0, 0.35)"
                    className="hidden !rounded-xl !border !border-[var(--border-subtle)] !bg-[var(--bg-surface)]/90 sm:block"
                />

                {/* Top-Left Architectural HUD */}
                <Panel
                    position="top-left"
                    className="m-3 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2"
                >
                    <div className="sentinel-canvas-hud inline-flex items-center gap-2.5 rounded-2xl px-3.5 py-2">
                        <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Zap className="h-4 w-4" />
                        </span>
                        <div className="leading-tight">
                            <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                                Home Power Grid
                            </div>
                            <div className="flex items-center gap-2 font-mono text-[13px] font-bold text-[var(--text-primary)]">
                                {liveTelemetry.totalLiveWatts >= 1000 ? (
                                    <RollingNumber
                                        value={liveTelemetry.totalLiveWatts / 1000}
                                        decimals={2}
                                        suffix=" kW"
                                    />
                                ) : (
                                    <RollingNumber
                                        value={Math.round(liveTelemetry.totalLiveWatts)}
                                        suffix=" W"
                                    />
                                )}
                                <span className="text-[10.5px] font-normal text-[var(--text-muted)]">
                                    · {circuits.length} circuits
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* View Mode Pills */}
                    <div className="sentinel-canvas-hud inline-flex items-center rounded-2xl p-1 text-[11.5px]">
                        {(
                            [
                                { id: "bus", label: "Bus View" },
                                { id: "heavy_240v", label: "240V Heavy" },
                                { id: "all_breakers", label: `All (${circuits.length})` },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                    setViewFilter(opt.id);
                                    scheduleFitView();
                                }}
                                className={`cursor-pointer rounded-xl px-2.5 py-1 font-semibold transition ${
                                    viewFilter === opt.id
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </Panel>

                {/* Top-Right Controls: Future Expansion Slots + Fullscreen */}
                <Panel position="top-right" className="m-3 flex items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => {
                            setShowExpansion((v) => !v);
                            scheduleFitView();
                        }}
                        className={`sentinel-canvas-hud inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[11.5px] font-semibold transition ${
                            showExpansion
                                ? "border-[var(--status-ok)]/45 text-[var(--status-ok)]"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Future Slots</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setFullscreen((v) => !v);
                            scheduleFitView();
                        }}
                        title={fullscreen ? "Exit fullscreen" : "Expand grid diagram"}
                        aria-label={fullscreen ? "Exit fullscreen" : "Expand grid diagram"}
                        className="sentinel-canvas-hud flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                    >
                        {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                    </button>
                </Panel>

                {/* Bottom-Left Subtle Legend */}
                <Panel
                    position="bottom-left"
                    className="sentinel-canvas-hud m-3 hidden items-center gap-3 rounded-xl px-3 py-1.5 text-[10.5px] text-[var(--text-muted)] md:flex"
                >
                    <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
                        Live Power Flow
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[var(--status-info)]" />
                        Metered PoE / Cooling
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full border border-dashed border-[var(--status-ok)]" />
                        Smart Breaker / Solar Ready
                    </span>
                </Panel>
            </ReactFlow>

            {/* Floating Inspector Drawer when any node is tapped */}
            {selectedNode && (
                <aside className="sentinel-glass-sheet absolute right-3 bottom-3 left-3 z-30 max-h-[55%] overflow-y-auto rounded-2xl border border-[var(--border-strong)] p-4 shadow-2xl sm:top-16 sm:bottom-auto sm:left-auto sm:max-h-[calc(100%-80px)] sm:w-[320px]">
                    <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                            <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--accent)]">
                                {selectedNode.data.nodeKind === "utility"
                                    ? "Utility Service"
                                    : selectedNode.data.nodeKind === "panel"
                                      ? "Distribution Panel"
                                      : selectedNode.data.nodeKind === "bus"
                                        ? "Circuit Load Bus"
                                        : selectedNode.data.nodeKind === "breaker"
                                          ? "Circuit Breaker"
                                          : selectedNode.data.nodeKind === "load"
                                            ? "Connected Equipment"
                                            : "Hardware Expansion Slot"}
                            </div>
                            <h3 className="mt-0.5 truncate text-[15px] font-bold text-[var(--text-primary)]">
                                {selectedNode.data.nodeKind === "breaker"
                                    ? selectedNode.data.circuit.label_verbatim
                                    : selectedNode.data.title}
                            </h3>
                        </div>
                        <button
                            type="button"
                            onClick={() => setSelectedNodeId(null)}
                            aria-label="Close inspector"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>

                    {selectedNode.data.nodeKind === "breaker" && (
                        <div className="mt-3 space-y-3 text-xs">
                            <div className="grid grid-cols-3 gap-2 font-mono">
                                <div className="rounded-xl bg-[var(--bg-canvas)]/70 p-2 text-center">
                                    <div className="text-[9.5px] text-[var(--text-muted)]">Slots</div>
                                    <div className="font-bold text-[var(--text-primary)]">
                                        {selectedNode.data.circuit.positions.join("/")}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-[var(--bg-canvas)]/70 p-2 text-center">
                                    <div className="text-[9.5px] text-[var(--text-muted)]">Poles</div>
                                    <div className="font-bold text-[var(--text-primary)]">
                                        {selectedNode.data.isTwoPole ? "2P 240V" : "1P 120V"}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-[var(--bg-canvas)]/70 p-2 text-center">
                                    <div className="text-[9.5px] text-[var(--text-muted)]">Rating</div>
                                    <div className="font-bold text-[var(--text-primary)]">
                                        {selectedNode.data.circuit.amperes
                                            ? `${selectedNode.data.circuit.amperes}A`
                                            : "Unset"}
                                    </div>
                                </div>
                            </div>

                            {selectedNode.data.circuit.note && (
                                <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 text-[11.5px] text-[var(--text-secondary)]">
                                    {selectedNode.data.circuit.note}
                                </p>
                            )}

                            <div className="rounded-xl border border-dashed border-[var(--border-strong)]/70 bg-[var(--bg-canvas)]/55 p-2.5 text-[11px] text-[var(--text-muted)]">
                                {selectedNode.data.liveWatts !== null ? (
                                    <span className="flex items-center gap-1.5 font-medium text-[var(--status-ok)]">
                                        <Activity className="h-3.5 w-3.5" />
                                        Live telemetry active: {formatWatts(selectedNode.data.liveWatts)}
                                    </span>
                                ) : (
                                    <span>
                                        Ready for live per-circuit watts as soon as you attach a SPAN panel,
                                        Emporia Vue, Shelly CT clamp, or smart plug.
                                    </span>
                                )}
                            </div>

                            <Button
                                size="sm"
                                variant="primary"
                                className="w-full"
                                onClick={() => {
                                    if (selectedNode.data.nodeKind === "breaker") {
                                        onEditCircuit(selectedNode.data.circuit);
                                    }
                                }}
                            >
                                <Pencil className="h-3.5 w-3.5" />
                                Edit Breaker Label, Amps &amp; Notes
                            </Button>
                        </div>
                    )}

                    {selectedNode.data.nodeKind === "bus" && (
                        <div className="mt-3 space-y-3 text-xs">
                            <p className="text-[12px] text-[var(--text-secondary)]">
                                Groups {selectedNode.data.circuitCount} circuits cleanly under one busbar. Tap
                                any circuit below to edit or expand them onto the graph.
                            </p>
                            <div className="max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
                                {selectedNode.data.circuits.map((c) => (
                                    <button
                                        key={c.id}
                                        type="button"
                                        onClick={() => onEditCircuit(c)}
                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 px-2.5 py-2 text-left transition hover:border-[var(--accent)]"
                                    >
                                        <span className="flex min-w-0 items-center gap-2">
                                            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--text-primary)]">
                                                {c.positions.join("/")}
                                            </span>
                                            <span className="truncate font-medium text-[var(--text-primary)]">
                                                {c.label_verbatim}
                                            </span>
                                        </span>
                                        <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                                            {c.pole_count >= 2 ? "240V" : "120V"}
                                            {c.amperes ? ` · ${c.amperes}A` : ""}
                                        </span>
                                    </button>
                                ))}
                            </div>
                            <Button
                                size="sm"
                                variant="secondary"
                                className="w-full"
                                onClick={selectedNode.data.onToggleExpand}
                            >
                                <GitBranch className="h-3.5 w-3.5" />
                                {selectedNode.data.expanded
                                    ? "Collapse Breakers on Diagram"
                                    : "Expand Breakers on Diagram"}
                            </Button>
                        </div>
                    )}

                    {selectedNode.data.nodeKind === "panel" && (
                        <div className="mt-3 space-y-3 text-xs">
                            <div className="flex flex-wrap gap-1.5">
                                <Badge tone="neutral">{selectedNode.data.circuitCount} circuits</Badge>
                                <Badge tone="warn">{selectedNode.data.twoPoleCount} double-pole 240V</Badge>
                                <Badge tone="ok">{selectedNode.data.verifiedCount} verified</Badge>
                            </div>
                            <p className="text-[11.5px] text-[var(--text-secondary)]">
                                {selectedNode.data.subtitle}. Connect a smart circuit monitor (SPAN, Emporia
                                Vue, Shelly Pro 3EM, or MQTT CT clamps) to stream live wattage straight onto
                                every breaker node.
                            </p>
                            <Link
                                to="/house/assets/$assetId"
                                params={{ assetId: selectedNode.data.panelId }}
                                className="block"
                            >
                                <Button size="sm" variant="secondary" className="w-full">
                                    Open Panel Asset Record
                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                </Button>
                            </Link>
                        </div>
                    )}

                    {selectedNode.data.nodeKind === "load" && (
                        <div className="mt-3 space-y-3 text-xs">
                            <p className="text-[12px] text-[var(--text-secondary)]">
                                {selectedNode.data.subtitle}
                            </p>
                            <div className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2 font-mono">
                                <span className="text-[var(--text-muted)]">Status</span>
                                <span className="font-semibold text-[var(--text-primary)]">
                                    {selectedNode.data.statusBadge}
                                </span>
                            </div>
                            <Link to={selectedNode.data.routeTo} className="block">
                                <Button size="sm" variant="primary" className="w-full">
                                    Inspect Live Device / Asset
                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                </Button>
                            </Link>
                        </div>
                    )}

                    {selectedNode.data.nodeKind === "utility" && (
                        <div className="mt-3 space-y-2.5 text-xs">
                            <p className="text-[12px] text-[var(--text-secondary)]">
                                Primary 240V split-phase utility feed ({selectedNode.data.meterModel}). Totals
                                combine live network PoE, smart outlets, and active HVAC runtime estimates.
                            </p>
                            <Link to="/stats" className="block">
                                <Button size="sm" variant="secondary" className="w-full">
                                    Open Energy &amp; Cost Analytics
                                    <ArrowUpRight className="h-3.5 w-3.5" />
                                </Button>
                            </Link>
                        </div>
                    )}

                    {selectedNode.data.nodeKind === "expansion" && (
                        <div className="mt-3 space-y-3 text-xs">
                            <p className="text-[12px] text-[var(--text-secondary)]">
                                {selectedNode.data.subtitle}. Compatible with{" "}
                                <span className="font-semibold text-[var(--text-primary)]">
                                    {selectedNode.data.protocols}
                                </span>
                                . Once connected via Integrations or MQTT Bridge, live telemetry binds
                                straight into this busbar automatically.
                            </p>
                            <Link to="/integrations" className="block">
                                <Button size="sm" variant="primary" className="w-full">
                                    <Plus className="h-3.5 w-3.5" />
                                    Connect Hardware in Integrations
                                </Button>
                            </Link>
                        </div>
                    )}
                </aside>
            )}
        </div>
    );
}

export function HomeElectricalGridDiagram(props: {
    circuits: HouseCircuit[];
    assets: HouseAsset[];
    relationships: HouseRelationship[];
    resources: Resource[];
    energy?: EnergyInsightsReport | null;
    onEditCircuit: (circuit: HouseCircuit) => void;
}) {
    return (
        <ReactFlowProvider>
            <ElectricalGridCanvas {...props} />
        </ReactFlowProvider>
    );
}
