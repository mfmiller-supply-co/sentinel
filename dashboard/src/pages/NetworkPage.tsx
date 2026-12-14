import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
    BatteryLow,
    BatteryMedium,
    CheckCircle2,
    Cpu,
    Globe,
    Radio,
    RefreshCw,
    Router,
    Server,
    Signal,
    Users,
    Wifi,
    Zap,
} from "lucide-react";
import { api, sentinelQueries, type DiscoveredNetworkDevice, type Resource } from "../api/client";
import { GuestWifiCard } from "../components/GuestWifiCard";
import { HouseholdPresenceCard, normalizeLanClientList } from "../components/HouseholdPresenceCard";
import { hasCap } from "../components/LightControls";
import { NetworkTelemetryChartCard } from "../components/NetworkTelemetryChartCard";
import { RollingNumber } from "../components/RollingNumber";
import { VirtualList } from "../components/VirtualList";
import { Badge, Button, EmptyState, StatusDot } from "../components/ui";

function resolveCssColor(varName: string, fallback: string): string {
    if (typeof window === "undefined") return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return v || fallback;
}

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.length > 0 ? v : null;
}

function formatUptime(secs: number | null): string {
    if (!secs || secs <= 0) return "Offline";
    const d = Math.floor(secs / 86400);
    const h = Math.floor((secs % 86400) / 3600);
    const m = Math.floor((secs % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
}

function classifyRole(r: Resource): "gateway" | "switch" | "ap" {
    const st = asState(r);
    const role = (asStr(st.device_role) ?? "").toLowerCase();
    if (
        role === "switch" ||
        st.ports_total !== undefined ||
        st.poe_budget_watts !== undefined ||
        (hasCap(r, "energy_monitoring") && !Array.isArray(st.networks) && !st.wan_ip && !st.wan_status)
    ) {
        return "switch";
    }
    if (
        role === "ap" ||
        st.channel_6g !== undefined ||
        st.channel_5g !== undefined ||
        st.tx_power_dbm !== undefined ||
        st.rssi_avg_dbm !== undefined
    ) {
        return "ap";
    }
    if (
        hasCap(r, "network_gateway") ||
        role === "gateway" ||
        role === "router" ||
        Array.isArray(st.networks) ||
        typeof st.wan_ip === "string" ||
        typeof st.wan_status === "string" ||
        (typeof st.matter_thread === "object" && st.matter_thread !== null)
    ) {
        return "gateway";
    }
    return "ap";
}

function readDevicePowerW(st: Record<string, unknown>): number | null {
    return asNum(st.power_w) ?? asNum(st.poe_power_w) ?? asNum(st.poe_watts);
}

interface UniFiMatterDevice {
    id: string;
    name: string;
    mac: string | null;
    ip: string | null;
    protocol: string;
    border_router: string | null;
    signal_dbm: number | null;
    battery_pct: number | null;
    firmware: string | null;
    vendor: string | null;
    model: string | null;
    online: boolean;
}

interface MatterThreadSummary {
    matter_capable: boolean;
    gateway_firmware: string | null;
    network_version: string | null;
    mdns_enabled: boolean | null;
    ipv6_configured: boolean;
    ipv6_vlans: string[];
    low_battery_count: number;
    devices: UniFiMatterDevice[];
}

function parseMatterThreadSummary(
    gw: Resource | undefined,
    gwState: Record<string, unknown>,
): MatterThreadSummary | null {
    const raw = gwState.matter_thread;
    if (typeof raw !== "object" || raw === null) return null;
    const obj = raw as Record<string, unknown>;
    const rawDevices = Array.isArray(obj.devices) ? obj.devices : [];
    const devices: UniFiMatterDevice[] = rawDevices
        .filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null)
        .map((d) => ({
            id: asStr(d.id) ?? asStr(d.mac) ?? "unknown",
            name: asStr(d.name) ?? "Matter Device",
            mac: asStr(d.mac),
            ip: asStr(d.ip),
            protocol: asStr(d.protocol) ?? "thread",
            border_router: asStr(d.border_router),
            signal_dbm: asNum(d.signal_dbm),
            battery_pct: asNum(d.battery_pct),
            firmware: asStr(d.firmware),
            vendor: asStr(d.vendor),
            model: asStr(d.model),
            online: typeof d.online === "boolean" ? d.online : true,
        }));
    const rawVlans = Array.isArray(obj.ipv6_vlans) ? obj.ipv6_vlans : [];
    const capMatter =
        Boolean(gw && (hasCap(gw, "matter_bridge") || hasCap(gw, "thread_border_router"))) ||
        obj.matter_capable === true ||
        obj.unifi_matter_capable === true;
    return {
        matter_capable: capMatter,
        gateway_firmware: asStr(obj.gateway_firmware),
        network_version: asStr(obj.network_version),
        mdns_enabled: typeof obj.mdns_enabled === "boolean" ? obj.mdns_enabled : null,
        ipv6_configured: obj.ipv6_configured === true,
        ipv6_vlans: rawVlans.filter((v): v is string => typeof v === "string" && v.length > 0),
        low_battery_count: asNum(obj.low_battery_count) ?? 0,
        devices,
    };
}

interface LanNodeData extends Record<string, unknown> {
    kind: "isp" | "gateway" | "switch" | "ap" | "thread_br";
    name: string;
    subtitle: string;
    online: boolean;
    clients?: number;
    poeWatts?: number | null;
    cpuPct?: number | null;
    resourceId?: string;
}

type LanFlowNode = Node<LanNodeData, "lan_device">;

function LanTopologyNode({ data, selected }: NodeProps<LanFlowNode>) {
    const Icon =
        data.kind === "isp"
            ? Globe
            : data.kind === "gateway"
              ? Router
              : data.kind === "switch"
                ? Server
                : data.kind === "thread_br"
                  ? Radio
                  : Wifi;

    const accent = !data.online
        ? "var(--status-err)"
        : data.kind === "isp"
          ? "var(--chart-6)"
          : data.kind === "gateway"
            ? "var(--accent)"
            : data.kind === "switch"
              ? "var(--status-warn)"
              : data.kind === "thread_br"
                ? "var(--chart-4)"
                : "var(--status-info)";

    return (
        <div
            className={`relative w-[228px] rounded-2xl border bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-[var(--shadow-md)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/60" : "hover:border-[var(--border-strong)]"
            } ${!data.online ? "border-dashed opacity-80" : ""}`}
            style={{
                borderColor: !data.online
                    ? "var(--status-err)"
                    : selected
                      ? "var(--accent)"
                      : "var(--border-subtle)",
            }}
        >
            <div
                className="absolute inset-y-2.5 left-0 w-1 rounded-r-full"
                style={{ backgroundColor: accent }}
            />
            {data.kind !== "isp" && (
                <Handle
                    type="target"
                    position={Position.Left}
                    className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-canvas)] !bg-[var(--text-muted)]"
                />
            )}
            <div className="flex items-start gap-2.5 pl-1">
                <div
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]"
                    style={{ color: accent }}
                >
                    <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {data.name}
                        </span>
                        <StatusDot tone={data.online ? "ok" : "err"} />
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                        {data.subtitle}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        {typeof data.clients === "number" && data.clients > 0 && (
                            <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                                {data.clients} cli
                            </span>
                        )}
                        {data.poeWatts !== null && data.poeWatts !== undefined && data.poeWatts > 0 && (
                            <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 font-semibold text-[var(--accent)]">
                                {data.poeWatts.toFixed(1)}W PoE
                            </span>
                        )}
                        {data.cpuPct !== null && data.cpuPct !== undefined && (
                            <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-muted)]">
                                CPU {Math.round(data.cpuPct)}%
                            </span>
                        )}
                        {!data.online && (
                            <span className="rounded-md bg-[var(--status-err-bg)] px-1.5 py-0.5 font-semibold text-[var(--status-err)]">
                                Offline
                            </span>
                        )}
                    </div>
                </div>
            </div>
            {data.kind !== "ap" && data.kind !== "thread_br" && (
                <Handle
                    type="source"
                    position={Position.Right}
                    className="!h-2.5 !w-2.5 !border-2 !border-[var(--bg-canvas)] !bg-[var(--text-muted)]"
                />
            )}
        </div>
    );
}

const LAN_NODE_TYPES: NodeTypes = {
    lan_device: LanTopologyNode,
};

function buildLanTopology(
    devices: Resource[],
    threadBorderRouters: DiscoveredNetworkDevice[],
    matterDeviceCount: number,
): { nodes: LanFlowNode[]; edges: Edge[] } {
    const gateways = devices.filter((d) => classifyRole(d) === "gateway");
    const switches = devices.filter((d) => classifyRole(d) === "switch");
    const aps = devices.filter((d) => classifyRole(d) === "ap");

    const nodes: LanFlowNode[] = [];
    const edges: Edge[] = [];

    const primaryGw = gateways[0];
    const gwSt = primaryGw ? asState(primaryGw) : {};
    const ispName = asStr(gwSt.isp_name) ?? "Internet / WAN";
    const wanIp = asStr(gwSt.wan_ip);
    const wanOk = (asStr(gwSt.wan_status) ?? "ok").toLowerCase() === "ok";

    // Tier 0: ISP Node
    const ispId = "isp-wan";
    nodes.push({
        id: ispId,
        type: "lan_device",
        position: { x: 20, y: 180 },
        data: {
            kind: "isp",
            name: ispName,
            subtitle: wanIp ? `WAN ${wanIp}` : "Broadband Uplink",
            online: wanOk,
        },
    });

    // Tier 1: Gateways
    const gwIds: string[] = [];
    gateways.forEach((gw, i) => {
        const st = asState(gw);
        const online = gw.health === "healthy";
        const id = `dev-${gw.id}`;
        gwIds.push(id);
        nodes.push({
            id,
            type: "lan_device",
            position: { x: 310, y: 180 + i * 130 },
            data: {
                kind: "gateway",
                name: gw.name,
                subtitle: [gw.model, asStr(st.ip)].filter(Boolean).join(" · "),
                online,
                clients: asNum(st.connected_clients) ?? 0,
                poeWatts: readDevicePowerW(st),
                cpuPct: asNum(st.cpu_pct),
                resourceId: gw.id,
            },
        });
        edges.push({
            id: `e-isp-${id}`,
            source: ispId,
            target: id,
            type: "smoothstep",
            animated: online,
            style: { stroke: "var(--chart-6)", strokeWidth: 2.2 },
        });
    });

    const coreParentId = gwIds[0] ?? ispId;

    // Tier 2: Switches (sort core PoE switch first)
    const sortedSwitches = [...switches].sort((a, b) => {
        const pa = readDevicePowerW(asState(a)) ?? 0;
        const pb = readDevicePowerW(asState(b)) ?? 0;
        return pb - pa || a.name.localeCompare(b.name);
    });
    const switchIds: string[] = [];
    const switchStartY = Math.max(40, 180 - ((sortedSwitches.length - 1) * 124) / 2);
    sortedSwitches.forEach((sw, i) => {
        const st = asState(sw);
        const online = sw.health === "healthy";
        const id = `dev-${sw.id}`;
        switchIds.push(id);
        nodes.push({
            id,
            type: "lan_device",
            position: { x: 610, y: switchStartY + i * 124 },
            data: {
                kind: "switch",
                name: sw.name,
                subtitle: [sw.model, asStr(st.ip)].filter(Boolean).join(" · "),
                online,
                clients: asNum(st.connected_clients) ?? 0,
                poeWatts: readDevicePowerW(st),
                cpuPct: asNum(st.cpu_pct),
                resourceId: sw.id,
            },
        });
        edges.push({
            id: `e-${coreParentId}-${id}`,
            source: coreParentId,
            target: id,
            type: "smoothstep",
            animated: online,
            style: {
                stroke: online ? "var(--accent)" : "var(--status-err)",
                strokeWidth: online ? 2 : 1.5,
                strokeDasharray: online ? undefined : "5 4",
            },
        });
    });

    // Tier 3: Access Points (parent to primary PoE switch if present, otherwise gateway)
    const apParentId = switchIds[0] ?? coreParentId;
    const sortedAps = [...aps].sort((a, b) => a.name.localeCompare(b.name));
    const apStartY = Math.max(20, 180 - ((sortedAps.length - 1) * 116) / 2);
    sortedAps.forEach((ap, i) => {
        const st = asState(ap);
        const online = ap.health === "healthy";
        const id = `dev-${ap.id}`;
        nodes.push({
            id,
            type: "lan_device",
            position: { x: 920, y: apStartY + i * 116 },
            data: {
                kind: "ap",
                name: ap.name,
                subtitle: [ap.model, asStr(st.ip)].filter(Boolean).join(" · "),
                online,
                clients: asNum(st.connected_clients) ?? 0,
                poeWatts: readDevicePowerW(st),
                cpuPct: asNum(st.cpu_pct),
                resourceId: ap.id,
            },
        });
        edges.push({
            id: `e-${apParentId}-${id}`,
            source: apParentId,
            target: id,
            type: "smoothstep",
            animated: online,
            style: {
                stroke: online ? "var(--status-info)" : "var(--status-err)",
                strokeWidth: 1.8,
                strokeDasharray: online ? undefined : "5 4",
            },
        });
    });

    // Tier 3b: Thread Border Routers (Matter-over-Thread mesh bridges discovered via _meshcop._udp)
    if (threadBorderRouters.length > 0) {
        const tbrBaseY = apStartY + sortedAps.length * 116 + 24;
        threadBorderRouters.forEach((br, idx) => {
            const id = `tbr-${br.id}`;
            const nn = br.txt_records?.nn;
            nodes.push({
                id,
                type: "lan_device",
                position: { x: 920, y: tbrBaseY + idx * 116 },
                data: {
                    kind: "thread_br",
                    name: br.display_name,
                    subtitle: [nn ? `Thread: ${nn}` : "Thread Border Router", br.host]
                        .filter(Boolean)
                        .join(" · "),
                    online: true,
                    clients: idx === 0 && matterDeviceCount > 0 ? matterDeviceCount : undefined,
                },
            });
            edges.push({
                id: `e-${apParentId}-${id}`,
                source: apParentId,
                target: id,
                type: "smoothstep",
                animated: true,
                style: {
                    stroke: "var(--chart-4)",
                    strokeWidth: 1.8,
                    strokeDasharray: "6 3",
                },
            });
        });
    }

    return { nodes, edges };
}

function MetricBar({ label, pct }: { label: string; pct: number }) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    const barColor =
        clamped >= 85
            ? "bg-[var(--status-err)]"
            : clamped >= 65
              ? "bg-[var(--status-warn)]"
              : "bg-[var(--accent)]";
    return (
        <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-muted)]">{label}</span>
                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                    {clamped}%
                </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                <div
                    className={`h-full rounded-full transition-all ${barColor}`}
                    style={{ width: `${clamped}%` }}
                />
            </div>
        </div>
    );
}

export function NetworkPage() {
    const qc = useQueryClient();
    const {
        data: resources = [],
        refetch: refetchResources,
        isFetching: isFetchingResources,
    } = useQuery(sentinelQueries.resources());
    const {
        data: lanClientsResp,
        refetch: refetchLanClients,
        isFetching: isFetchingLanClients,
    } = useQuery({
        queryKey: ["network-clients"],
        queryFn: api.listLanClients,
        staleTime: 20_000,
    });
    const { data: discovered = [] } = useQuery(sentinelQueries.discoveredDevices());
    const devices = resources.filter((r) => (r.kind as string) === "network_device");

    const [viewMode, setViewMode] = useState<"overview" | "clients" | "matter" | "topology">("overview");
    const [clientSearch, setClientSearch] = useState("");
    const [clientsRefreshing, setClientsRefreshing] = useState(false);
    const [clientsRefreshed, setClientsRefreshed] = useState(false);
    const [roleFilter, setRoleFilter] = useState<"all" | "gateway" | "switch" | "ap" | "offline">("all");
    const [confirmRebootId, setConfirmRebootId] = useState<string | null>(null);
    const activeClients = normalizeLanClientList(lanClientsResp?.clients ?? []);

    const handleRefreshClients = async () => {
        if (clientsRefreshing || isFetchingResources || isFetchingLanClients) return;
        setClientsRefreshing(true);
        setClientsRefreshed(false);
        const started = Date.now();
        try {
            await Promise.all([refetchResources(), refetchLanClients()]);
        } finally {
            const elapsed = Date.now() - started;
            if (elapsed < 450) {
                await new Promise((r) => window.setTimeout(r, 450 - elapsed));
            }
            setClientsRefreshing(false);
            setClientsRefreshed(true);
            window.setTimeout(() => setClientsRefreshed(false), 1800);
        }
    };

    const scanMut = useMutation({
        mutationFn: api.triggerDiscoveryScan,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["discovered-devices"] });
        },
    });

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onSuccess: () => {
            setConfirmRebootId(null);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    if (devices.length === 0) {
        return (
            <div className="w-full py-8">
                <EmptyState
                    title="No Network Devices Discovered"
                    description="Connect a network gateway integration in Integrations to visualize gateways, PoE switches, Wi-Fi access points, and live clients."
                    action={
                        <Link to="/integrations">
                            <Button variant="primary">Connect Network Gateway →</Button>
                        </Link>
                    }
                />
            </div>
        );
    }

    const onlineCount = devices.filter((d) => d.health === "healthy").length;
    const offlineCount = devices.length - onlineCount;
    const totalClients = devices.reduce((acc, d) => acc + (asNum(asState(d).connected_clients) ?? 0), 0);
    const totalPoe = devices.reduce((acc, d) => acc + (readDevicePowerW(asState(d)) ?? 0), 0);
    const primaryGw = devices.find((d) => classifyRole(d) === "gateway");
    const gwState = primaryGw ? asState(primaryGw) : {};
    const ispName = asStr(gwState.isp_name);
    const wanLatency = asNum(gwState.wan_latency_ms);
    const matterSummary = parseMatterThreadSummary(primaryGw, gwState);
    const threadBorderRouters = discovered.filter(
        (d) => d.category === "thread_border_router" || d.protocol === "thread_meshcop",
    );
    const mdnsMatterDevices = discovered.filter(
        (d) =>
            d.category === "matter_device" ||
            d.protocol === "matter" ||
            d.protocol === "matter_commissioning",
    );
    const unifiMatterDevices = matterSummary?.devices ?? [];
    const totalMatterNodes = unifiMatterDevices.length + mdnsMatterDevices.length;

    const filteredDevices = devices
        .filter((d) => {
            if (roleFilter === "offline") return d.health !== "healthy";
            if (roleFilter === "all") return true;
            return classifyRole(d) === roleFilter;
        })
        .sort((a, b) => {
            const rank = { gateway: 0, switch: 1, ap: 2 };
            const ra = rank[classifyRole(a)];
            const rb = rank[classifyRole(b)];
            if (ra !== rb) return ra - rb;
            return (asNum(asState(b).connected_clients) ?? 0) - (asNum(asState(a).connected_clients) ?? 0);
        });

    const { nodes, edges } = buildLanTopology(devices, threadBorderRouters, totalMatterNodes);

    return (
        <div className="w-full space-y-5 pb-8">
            {/* Clean Native Header */}
            <div className="mb-3.5 flex min-w-0 flex-wrap items-end justify-between gap-3 md:mb-6 md:gap-4">
                <div className="min-w-0">
                    <h1 className="hidden text-[24px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                        Network
                    </h1>
                    <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--text-muted)] md:mt-1 md:text-[13px] md:text-[var(--text-secondary)]">
                        {onlineCount}/{devices.length} online · {totalClients} connected
                        {totalPoe > 0 ? ` · ${totalPoe.toFixed(0)}W PoE` : ""}
                        {ispName ? ` · ${ispName}` : ""}
                        {wanLatency !== null ? ` (${Math.round(wanLatency)}ms)` : ""}
                    </p>
                </div>

                <div className="inline-flex flex-wrap rounded-2xl bg-[var(--bg-subtle)] p-1">
                    {(
                        [
                            { id: "overview", label: "Overview" },
                            { id: "clients", label: `Clients (${activeClients.length || totalClients})` },
                            {
                                id: "matter",
                                label: `Matter & Thread (${threadBorderRouters.length + totalMatterNodes})`,
                            },
                            { id: "topology", label: "Topology" },
                        ] as const
                    ).map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => setViewMode(tab.id)}
                            className={`min-h-[36px] cursor-pointer rounded-xl px-3.5 text-[13px] font-semibold transition ${
                                viewMode === tab.id
                                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>
            </div>

            {viewMode === "overview" && (
                <div className="space-y-4">
                    <NetworkTelemetryChartCard />
                    <GuestWifiCard />
                    <HouseholdPresenceCard />
                </div>
            )}

            {/* KPI Strip (shown in Overview) */}
            {viewMode === "overview" && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="sentinel-surface-card rounded-2xl p-4">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Server className="h-3.5 w-3.5 text-[var(--accent)]" /> Hardware
                        </div>
                        <div className="mt-1 flex items-baseline gap-2">
                            <span className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                                {onlineCount}/{devices.length}
                            </span>
                            {offlineCount > 0 && <Badge tone="err">{offlineCount} offline</Badge>}
                        </div>
                    </div>
                    <div className="sentinel-surface-card rounded-2xl p-4">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Users className="h-3.5 w-3.5 text-[var(--accent)]" /> Clients
                        </div>
                        <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                            <RollingNumber value={totalClients} />
                        </div>
                    </div>
                    <div className="sentinel-surface-card rounded-2xl p-4">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Zap className="h-3.5 w-3.5 text-[var(--accent)]" /> PoE Power
                        </div>
                        <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--accent)]">
                            {totalPoe.toFixed(1)}W
                        </div>
                    </div>
                    <div className="sentinel-surface-card rounded-2xl p-4">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Globe className="h-3.5 w-3.5 text-[var(--status-ok)]" /> Internet
                        </div>
                        <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                            {wanLatency !== null
                                ? `${Math.round(wanLatency)}ms`
                                : formatUptime(asNum(gwState.uptime_seconds))}
                        </div>
                    </div>
                </div>
            )}

            {/* Live Connected Clients Tab */}
            {viewMode === "clients" && (
                <section className="sentinel-surface-card space-y-3 rounded-[22px] p-4 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                            Connected Devices ({activeClients.length})
                        </h2>
                        <div className="flex w-full items-center gap-2 sm:w-auto">
                            <input
                                type="text"
                                value={clientSearch}
                                onChange={(e) => setClientSearch(e.target.value)}
                                placeholder="Filter by name, IP, or MAC…"
                                className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] sm:w-64"
                            />
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={clientsRefreshing || isFetchingResources}
                                onClick={() => void handleRefreshClients()}
                            >
                                {clientsRefreshing || isFetchingResources ? (
                                    <>
                                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                        Refreshing…
                                    </>
                                ) : clientsRefreshed ? (
                                    <>
                                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                        Updated
                                    </>
                                ) : (
                                    <>
                                        <RefreshCw className="h-3.5 w-3.5" />
                                        Refresh
                                    </>
                                )}
                            </Button>
                        </div>
                    </div>
                    {activeClients.length === 0 ? (
                        <p className="py-6 text-center text-[13px] text-[var(--text-muted)]">
                            Waiting for next network client sync…
                        </p>
                    ) : (
                        <VirtualList
                            items={activeClients.filter((c) => {
                                const q = clientSearch.trim().toLowerCase();
                                return (
                                    !q ||
                                    c.name.toLowerCase().includes(q) ||
                                    c.ip.includes(q) ||
                                    c.mac.includes(q)
                                );
                            })}
                            estimateSize={54}
                            getItemKey={(c) => c.mac}
                            itemClassName="border-b border-[var(--border-subtle)]/60 last:border-b-0"
                            renderItem={(c) => (
                                <div className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
                                    <div className="flex min-w-0 items-center gap-2.5">
                                        <Wifi
                                            className={`h-4 w-4 shrink-0 ${
                                                c.is_wired
                                                    ? "text-[var(--text-muted)]"
                                                    : "text-[var(--accent)]"
                                            }`}
                                        />
                                        <div className="min-w-0">
                                            <div className="truncate font-medium text-[var(--text-primary)]">
                                                {c.name}
                                            </div>
                                            <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                {c.ip || c.mac}
                                                {c.essid ? ` · ${c.essid}` : c.is_wired ? " · Wired" : ""}
                                            </div>
                                        </div>
                                    </div>
                                    {c.signal !== null && c.signal !== undefined && (
                                        <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)]">
                                            {c.signal} dBm
                                        </span>
                                    )}
                                </div>
                            )}
                        />
                    )}
                </section>
            )}

            {/* Matter & Thread Mesh Tab (UniFi Network 11 + Local mDNS) */}
            {viewMode === "matter" && (
                <section className="space-y-4">
                    {/* UniFi Matter & Thread Readiness Banner */}
                    <div className="sentinel-surface-card space-y-4 rounded-[22px] p-4 sm:p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <div className="flex items-center gap-2">
                                    <Radio className="h-4 w-4 text-[var(--chart-4)]" />
                                    <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                        Matter &amp; Thread Mesh Readiness
                                    </h2>
                                    {matterSummary?.matter_capable && (
                                        <Badge tone="ok">Matter-Aware Gateway</Badge>
                                    )}
                                </div>
                                <p className="mt-1 text-xs text-[var(--text-muted)]">
                                    Your local gateway provides Thread mesh, RSSI, and battery observability
                                    alongside Sentinel&apos;s local mDNS Thread Border Router discovery.
                                </p>
                            </div>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={scanMut.isPending}
                                onClick={() => scanMut.mutate()}
                            >
                                <RefreshCw
                                    className={`h-3.5 w-3.5 ${scanMut.isPending ? "animate-spin" : ""}`}
                                />
                                {scanMut.isPending ? "Scanning LAN…" : "Rescan mDNS"}
                            </Button>
                        </div>

                        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3">
                                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>{primaryGw?.name ?? "Local Gateway"}</span>
                                    <CheckCircle2
                                        className={`h-3.5 w-3.5 ${
                                            matterSummary?.matter_capable
                                                ? "text-[var(--status-ok)]"
                                                : "text-[var(--text-muted)]"
                                        }`}
                                    />
                                </div>
                                <div className="mt-1 font-mono text-xs font-semibold text-[var(--text-primary)]">
                                    {matterSummary?.gateway_firmware
                                        ? `OS ${matterSummary.gateway_firmware}`
                                        : primaryGw?.firmware_version
                                          ? `v${primaryGw.firmware_version}`
                                          : "Syncing…"}
                                </div>
                                {matterSummary?.network_version && (
                                    <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                        Network {matterSummary.network_version}
                                    </div>
                                )}
                            </div>

                            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3">
                                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>Thread Border Routers</span>
                                    <Radio
                                        className={`h-3.5 w-3.5 ${
                                            threadBorderRouters.length > 0
                                                ? "text-[var(--chart-4)]"
                                                : "text-[var(--text-muted)]"
                                        }`}
                                    />
                                </div>
                                <div className="mt-1 font-mono text-xs font-semibold text-[var(--text-primary)]">
                                    {threadBorderRouters.length > 0
                                        ? `${threadBorderRouters.length} active on LAN`
                                        : "None detected yet"}
                                </div>
                                <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                    _meshcop._udp.local
                                </div>
                            </div>

                            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3">
                                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>IPv6 / Thread ULA</span>
                                    <CheckCircle2
                                        className={`h-3.5 w-3.5 ${
                                            matterSummary?.ipv6_configured || threadBorderRouters.length > 0
                                                ? "text-[var(--status-ok)]"
                                                : "text-[var(--status-warn)]"
                                        }`}
                                    />
                                </div>
                                <div className="mt-1 font-mono text-xs font-semibold text-[var(--text-primary)]">
                                    {matterSummary?.ipv6_configured
                                        ? `${matterSummary.ipv6_vlans.length} VLAN${matterSummary.ipv6_vlans.length === 1 ? "" : "s"}`
                                        : threadBorderRouters.length > 0
                                          ? "Active via TBR ULA"
                                          : "Enable IPv6 on IoT VLAN"}
                                </div>
                                {matterSummary && matterSummary.ipv6_vlans.length > 0 && (
                                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                        {matterSummary.ipv6_vlans.join(", ")}
                                    </div>
                                )}
                            </div>

                            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3">
                                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>mDNS Discovery</span>
                                    <CheckCircle2
                                        className={`h-3.5 w-3.5 ${
                                            matterSummary?.mdns_enabled !== false
                                                ? "text-[var(--status-ok)]"
                                                : "text-[var(--status-warn)]"
                                        }`}
                                    />
                                </div>
                                <div className="mt-1 font-mono text-xs font-semibold text-[var(--text-primary)]">
                                    {matterSummary?.mdns_enabled === true
                                        ? "Enabled on Gateway"
                                        : matterSummary?.mdns_enabled === false
                                          ? "Disabled on Gateway"
                                          : "Active on LAN"}
                                </div>
                                <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                    Required across VLANs
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Active Thread Border Routers */}
                    <div className="sentinel-surface-card space-y-3 rounded-[22px] p-4 sm:p-5">
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Active Thread Border Routers ({threadBorderRouters.length})
                            </h3>
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                Live mDNS (_meshcop._udp)
                            </span>
                        </div>
                        {threadBorderRouters.length === 0 ? (
                            <p className="py-4 text-center text-xs text-[var(--text-muted)]">
                                No Thread Border Routers discovered yet. Apple TV 4K, HomePod mini / 2nd Gen,
                                gateway border routers, and Home Assistant OTBR automatically appear here.
                            </p>
                        ) : (
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                {threadBorderRouters.map((br) => (
                                    <div
                                        key={br.id}
                                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5"
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="flex items-center gap-2">
                                                <Radio className="h-4 w-4 text-[var(--chart-4)]" />
                                                <span className="text-sm font-semibold text-[var(--text-primary)]">
                                                    {br.display_name}
                                                </span>
                                            </div>
                                            <StatusDot tone="ok" />
                                        </div>
                                        <div className="mt-1.5 space-y-1 font-mono text-[11px] text-[var(--text-muted)]">
                                            {br.model && <div>{br.model}</div>}
                                            {br.txt_records?.nn && (
                                                <div>
                                                    Mesh:{" "}
                                                    <span className="text-[var(--text-secondary)]">
                                                        {br.txt_records.nn}
                                                    </span>
                                                </div>
                                            )}
                                            <div>
                                                {br.host}
                                                {br.port ? `:${br.port}` : ""}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Matter & Thread Devices (UniFi Network 11 + Local mDNS) */}
                    <div className="sentinel-surface-card space-y-3 rounded-[22px] p-4 sm:p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Matter &amp; Thread Devices ({totalMatterNodes})
                            </h3>
                            {matterSummary && matterSummary.low_battery_count > 0 && (
                                <Badge tone="warn">{matterSummary.low_battery_count} low battery</Badge>
                            )}
                        </div>

                        {totalMatterNodes === 0 ? (
                            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 p-4 text-xs text-[var(--text-secondary)]">
                                <div className="font-semibold text-[var(--text-primary)]">
                                    Optimal Multi-Admin Setup (Local Gateway + Sentinel)
                                </div>
                                <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[var(--text-muted)]">
                                    <li>
                                        Commission Matter/Thread devices into{" "}
                                        <strong className="text-[var(--text-primary)]">Home Assistant</strong>{" "}
                                        (or <strong className="text-[var(--text-primary)]">Apple Home</strong>
                                        ) as your primary Matter controller — Sentinel automatically controls
                                        any Home Assistant Matter entity and can allowlist it in your Guest
                                        Portal.
                                    </li>
                                    <li>
                                        Generate a Matter multi-admin pairing code from that controller and
                                        add it in your{" "}
                                        <strong className="text-[var(--text-primary)]">
                                            Gateway → Devices / Matter
                                        </strong>{" "}
                                        settings to unlock Thread mesh topology, RSSI, firmware, and battery
                                        telemetry here.
                                    </li>
                                    <li>
                                        Your{" "}
                                        {threadBorderRouters.length > 0 ? threadBorderRouters.length : "LAN"}{" "}
                                        Thread Border Router
                                        {threadBorderRouters.length === 1 ? "" : "s"} bridge IPv6 traffic
                                        automatically — keep mDNS enabled across your IoT VLAN.
                                    </li>
                                </ol>
                            </div>
                        ) : (
                            <div className="divide-y divide-[var(--border-subtle)]/60">
                                {unifiMatterDevices.map((dev) => (
                                    <div
                                        key={`unifi-${dev.id}`}
                                        className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-[13px]"
                                    >
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <Cpu className="h-4 w-4 shrink-0 text-[var(--chart-4)]" />
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <StatusDot tone={dev.online ? "ok" : "err"} />
                                                    <span className="truncate font-medium text-[var(--text-primary)]">
                                                        {dev.name}
                                                    </span>
                                                    <Badge tone="neutral">{dev.protocol}</Badge>
                                                </div>
                                                <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                    {[
                                                        dev.vendor,
                                                        dev.model,
                                                        dev.border_router ? `via ${dev.border_router}` : null,
                                                        dev.firmware ? `fw ${dev.firmware}` : null,
                                                        dev.ip ?? dev.mac,
                                                    ]
                                                        .filter(Boolean)
                                                        .join(" · ")}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-3 font-mono text-[11.5px]">
                                            {dev.signal_dbm !== null && (
                                                <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                                                    <Signal className="h-3.5 w-3.5" /> {dev.signal_dbm} dBm
                                                </span>
                                            )}
                                            {dev.battery_pct !== null && (
                                                <span
                                                    className={`inline-flex items-center gap-1 ${
                                                        dev.battery_pct <= 20
                                                            ? "font-semibold text-[var(--status-warn)]"
                                                            : "text-[var(--text-muted)]"
                                                    }`}
                                                >
                                                    {dev.battery_pct <= 20 ? (
                                                        <BatteryLow className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <BatteryMedium className="h-3.5 w-3.5" />
                                                    )}
                                                    {dev.battery_pct}%
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                                {mdnsMatterDevices.map((dev) => (
                                    <div
                                        key={`mdns-${dev.id}`}
                                        className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-[13px]"
                                    >
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <Cpu className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <StatusDot tone="ok" />
                                                    <span className="truncate font-medium text-[var(--text-primary)]">
                                                        {dev.display_name}
                                                    </span>
                                                    <Badge tone="neutral">
                                                        {dev.protocol === "matter_commissioning"
                                                            ? "Ready to Pair"
                                                            : "Matter LAN"}
                                                    </Badge>
                                                </div>
                                                <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                    {[dev.model, `${dev.host}:${dev.port}`]
                                                        .filter(Boolean)
                                                        .join(" · ")}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </section>
            )}

            {/* Interactive React Flow Live LAN Topology */}
            {viewMode === "topology" && (
                <section className="space-y-2.5">
                    <div className="flex items-center gap-2.5">
                        <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                            Live LAN Topology
                        </span>
                        <div className="h-px flex-1 bg-[var(--border-subtle)]/70" />
                    </div>
                    <div
                        className={`relative w-full overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] ${
                            viewMode === "topology" ? "h-[600px]" : "h-[430px]"
                        }`}
                    >
                        <ReactFlow
                            nodes={nodes}
                            edges={edges}
                            nodeTypes={LAN_NODE_TYPES}
                            className="dark"
                            fitView
                            fitViewOptions={{ padding: 0.18 }}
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
                                    const d = n.data as LanNodeData | undefined;
                                    if (!d?.online) return resolveCssColor("--status-err", "crimson");
                                    if (d.kind === "gateway") return resolveCssColor("--accent", "orange");
                                    if (d.kind === "switch") return resolveCssColor("--status-warn", "gold");
                                    if (d.kind === "thread_br") return resolveCssColor("--chart-4", "plum");
                                    return resolveCssColor("--status-info", "teal");
                                }}
                                maskColor="rgba(0, 0, 0, 0.45)"
                                className="!rounded-xl !border !border-[var(--border-subtle)] !bg-[var(--bg-surface)]"
                            />
                            <Panel position="bottom-left">
                                <div className="sentinel-canvas-hud flex flex-wrap items-center gap-3 rounded-full px-3.5 py-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                                    <span>Gateway → Switches → Wi-Fi APs</span>
                                    <span>·</span>
                                    <span>{totalClients} clients</span>
                                    {totalPoe > 0 && <span>· {totalPoe.toFixed(1)}W PoE</span>}
                                </div>
                            </Panel>
                        </ReactFlow>
                    </div>
                </section>
            )}

            {/* Device Fleet Grid */}
            {viewMode === "overview" && (
                <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap gap-1.5">
                            {(
                                [
                                    { id: "all", label: `All (${devices.length})` },
                                    {
                                        id: "gateway",
                                        label: `Gateways (${devices.filter((d) => classifyRole(d) === "gateway").length})`,
                                    },
                                    {
                                        id: "switch",
                                        label: `Switches (${devices.filter((d) => classifyRole(d) === "switch").length})`,
                                    },
                                    {
                                        id: "ap",
                                        label: `Access Points (${devices.filter((d) => classifyRole(d) === "ap").length})`,
                                    },
                                    ...(offlineCount > 0
                                        ? [{ id: "offline" as const, label: `Offline (${offlineCount})` }]
                                        : []),
                                ] as const
                            ).map((f) => (
                                <button
                                    key={f.id}
                                    type="button"
                                    onClick={() => setRoleFilter(f.id)}
                                    className={`cursor-pointer rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                                        roleFilter === f.id
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {f.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
                        {filteredDevices.map((d) => {
                            const st = asState(d);
                            const role = classifyRole(d);
                            const online = d.health === "healthy";
                            const ip = asStr(st.ip);
                            const mac = asStr(st.mac);
                            const cpu = asNum(st.cpu_pct);
                            const mem = asNum(st.memory_pct);
                            const poe = readDevicePowerW(st);
                            const clients = asNum(st.connected_clients) ?? 0;
                            const uptime = asNum(st.uptime_seconds);
                            const RoleIcon = role === "gateway" ? Router : role === "switch" ? Server : Wifi;
                            const confirming = confirmRebootId === d.id;

                            return (
                                <article
                                    key={d.id}
                                    className={`sentinel-surface-card flex flex-col justify-between gap-3.5 rounded-2xl p-4 ${
                                        !online
                                            ? "border-dashed border-[var(--status-err)]/50 opacity-85"
                                            : ""
                                    }`}
                                >
                                    <div className="space-y-3">
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="flex min-w-0 items-center gap-2.5">
                                                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                                                    <RoleIcon className="h-5 w-5" />
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-2">
                                                        <StatusDot tone={online ? "ok" : "err"} />
                                                        <h3 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                                                            {d.name}
                                                        </h3>
                                                    </div>
                                                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                        {[
                                                            d.model,
                                                            d.firmware_version
                                                                ? `v${d.firmware_version}`
                                                                : null,
                                                        ]
                                                            .filter(Boolean)
                                                            .join(" · ")}
                                                    </div>
                                                </div>
                                            </div>
                                            <Link
                                                to="/resources/$resourceId"
                                                params={{ resourceId: d.id }}
                                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                title="Inspect raw device telemetry"
                                            >
                                                <ArrowUpRight className="h-4 w-4" />
                                            </Link>
                                        </div>

                                        <div className="grid grid-cols-3 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-2.5 text-center">
                                            <div>
                                                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                                                    Clients
                                                </div>
                                                <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)]">
                                                    {clients}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                                                    Uptime
                                                </div>
                                                <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)]">
                                                    {formatUptime(uptime)}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                                                    {poe !== null && poe > 0 ? "PoE" : "Status"}
                                                </div>
                                                <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--accent)]">
                                                    {poe !== null && poe > 0
                                                        ? `${poe.toFixed(1)}W`
                                                        : online
                                                          ? "OK"
                                                          : "Down"}
                                                </div>
                                            </div>
                                        </div>

                                        {(cpu !== null || mem !== null) && (
                                            <div className="grid grid-cols-2 gap-3">
                                                {cpu !== null && <MetricBar label="CPU" pct={cpu} />}
                                                {mem !== null && <MetricBar label="Memory" pct={mem} />}
                                            </div>
                                        )}
                                    </div>

                                    <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
                                        <div className="min-w-0 truncate font-mono text-[var(--text-muted)]">
                                            {ip ?? mac ?? "—"}
                                        </div>
                                        {online && (
                                            <div className="flex shrink-0 items-center gap-1.5">
                                                {confirming ? (
                                                    <>
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            onClick={() => setConfirmRebootId(null)}
                                                        >
                                                            Cancel
                                                        </Button>
                                                        <Button
                                                            size="sm"
                                                            variant="danger"
                                                            disabled={cmdMut.isPending}
                                                            onClick={() =>
                                                                cmdMut.mutate({
                                                                    command_name: "device.reboot",
                                                                    resource_id: d.id,
                                                                    input: {},
                                                                })
                                                            }
                                                        >
                                                            Confirm Reboot
                                                        </Button>
                                                    </>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => setConfirmRebootId(d.id)}
                                                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--status-warn)] hover:text-[var(--text-primary)]"
                                                    >
                                                        <RefreshCw className="h-3 w-3" /> Reboot
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                </section>
            )}
        </div>
    );
}
