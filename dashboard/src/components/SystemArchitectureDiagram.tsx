import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Activity,
    ArrowRight,
    ChevronDown,
    ChevronRight,
    Cpu,
    Film,
    Layers,
    Radio,
    RefreshCw,
    Terminal,
    X,
} from "lucide-react";
import {
    api,
    type ArchitectureBusLaneDto,
    type ArchitectureConsumerNodeDto,
    type ArchitectureProviderNodeDto,
    type MetricValue,
} from "../api/client";
import { Badge, Button, Section } from "./ui";

type SelectedNode =
    | { kind: "provider"; data: ArchitectureProviderNodeDto }
    | { kind: "consumer"; data: ArchitectureConsumerNodeDto }
    | null;

const LANE_SHORT_CODE: Record<string, string> = {
    state: "S",
    command: "C",
    telemetry: "T",
    media: "M",
};

function laneToneClass(laneId: string): string {
    switch (laneId) {
        case "state":
            return "border-[var(--status-info)]/40 bg-[var(--status-info-bg)] text-[var(--status-info)]";
        case "command":
            return "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]";
        case "telemetry":
            return "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] text-[var(--status-ok)]";
        case "media":
            return "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] text-[var(--status-warn)]";
        default:
            return "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]";
    }
}

function laneIcon(laneId: string) {
    switch (laneId) {
        case "state":
            return Layers;
        case "command":
            return Terminal;
        case "telemetry":
            return Activity;
        case "media":
            return Film;
        default:
            return Radio;
    }
}

function healthDotClass(status: string): string {
    switch (status.toLowerCase()) {
        case "healthy":
        case "active":
        case "flowing":
            return "bg-[var(--status-ok)]";
        case "degraded":
        case "reconnecting":
            return "bg-[var(--status-warn)]";
        case "offline":
        case "disconnected":
        case "disabled":
            return "bg-[var(--status-err)]";
        default:
            return "bg-[var(--status-stale)]";
    }
}

function statusBadgeTone(status: string): "ok" | "warn" | "err" | "info" | "neutral" {
    switch (status.toLowerCase()) {
        case "healthy":
        case "active":
        case "flowing":
            return "ok";
        case "degraded":
        case "reconnecting":
            return "warn";
        case "offline":
        case "disconnected":
        case "disabled":
            return "err";
        default:
            return "neutral";
    }
}

function formatMetricValue(val: MetricValue | null | undefined): string {
    if (!val) return "—";
    if (val.kind === "number") {
        if (!Number.isFinite(val.value)) return "—";
        if (Math.abs(val.value) >= 100) return val.value.toFixed(0);
        if (Number.isInteger(val.value)) return String(val.value);
        return val.value.toFixed(1);
    }
    if (val.kind === "bool") {
        return val.value ? "true" : "false";
    }
    return val.value;
}

function formatLocality(locality: string): string {
    switch (locality) {
        case "local":
        case "fully_local":
            return "Local";
        case "cloud":
        case "cloud_required":
            return "Cloud";
        case "hybrid":
        case "local_preferred_cloud_optional":
            return "Hybrid";
        default:
            return locality;
    }
}

export function SystemArchitectureDiagram() {
    const {
        data: topology,
        isLoading,
        isFetching,
        error,
        refetch,
    } = useQuery({
        queryKey: ["system-architecture"],
        queryFn: api.getSystemArchitecture,
        refetchInterval: 10_000,
    });

    const [selected, setSelected] = useState<SelectedNode>(null);
    const [highlightedLane, setHighlightedLane] = useState<string | null>(null);
    const [metricsExpanded, setMetricsExpanded] = useState(true);
    const [showUnconfigured, setShowUnconfigured] = useState(true);

    const sortedProviders = useMemo(() => {
        if (!topology) return [];
        const list = showUnconfigured
            ? [...topology.providers]
            : topology.providers.filter((p) => p.instance_count > 0 || p.resource_count > 0);
        return list.sort((a, b) => {
            if (b.enabled_instances !== a.enabled_instances) {
                return b.enabled_instances - a.enabled_instances;
            }
            if (b.resource_count !== a.resource_count) {
                return b.resource_count - a.resource_count;
            }
            return a.display_name.localeCompare(b.display_name);
        });
    }, [showUnconfigured, topology]);

    const totalTelemetryPerMin = useMemo(() => {
        if (!topology) return 0;
        const telLane = topology.lanes.find((l) => l.lane_id === "telemetry");
        return telLane?.throughput_per_min ?? 0;
    }, [topology]);

    const activeProviderCount = useMemo(
        () => topology?.providers.filter((p) => p.enabled_instances > 0).length ?? 0,
        [topology],
    );

    const selectedEdges = useMemo(() => {
        if (!topology || !selected) return [];
        if (selected.kind === "provider") {
            return topology.flows.filter((e) => e.from === selected.data.provider_key);
        }
        return topology.flows.filter((e) => e.to === selected.data.consumer_id);
    }, [selected, topology]);

    const toggleLaneHighlight = (laneId: string) => {
        setHighlightedLane((prev) => (prev === laneId ? null : laneId));
    };

    const renderLanePins = (lanes: string[]) => (
        <div className="flex flex-wrap items-center gap-1">
            {lanes.map((laneId) => (
                <span
                    key={laneId}
                    title={laneId}
                    className={`inline-flex h-5 min-w-5 items-center justify-center rounded border px-1 font-mono text-[10px] font-bold uppercase ${laneToneClass(
                        laneId,
                    )}`}
                >
                    {LANE_SHORT_CODE[laneId] ?? laneId.slice(0, 1)}
                </span>
            ))}
        </div>
    );

    return (
        <Section
            title="Main Bus Architecture"
            subtitle="Auto-introspected 4-lane Factorio bus across providers, runtime lanes, and downstream consumers."
            actions={
                <div className="flex flex-wrap items-center gap-2">
                    {topology && (
                        <Badge tone="accent" className="font-mono tabular-nums">
                            {totalTelemetryPerMin}/min telemetry
                        </Badge>
                    )}
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void refetch()}
                        disabled={isFetching}
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
                        Refresh
                    </Button>
                </div>
            }
        >
            {isLoading && !topology ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                    Introspecting runtime bus topology…
                </div>
            ) : error ? (
                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-4 py-3 text-xs text-[var(--status-err)]">
                    Failed to load architecture topology:{" "}
                    {error instanceof Error ? error.message : "unknown error"}
                </div>
            ) : topology ? (
                <div className="space-y-4">
                    {/* Summary Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 px-3 py-2 text-[11.5px]">
                        <div className="flex flex-wrap items-center gap-3 tabular-nums text-[var(--text-secondary)]">
                            <span>
                                <strong className="text-[var(--text-primary)]">{activeProviderCount}</strong>{" "}
                                / {topology.providers.length} active providers
                            </span>
                            <span>
                                <strong className="text-[var(--text-primary)]">
                                    {topology.lanes.filter((l) => l.status === "flowing").length}
                                </strong>{" "}
                                / {topology.lanes.length} lanes flowing
                            </span>
                            <span>
                                <strong className="text-[var(--text-primary)]">
                                    {topology.consumers.filter((c) => c.status === "active").length}
                                </strong>{" "}
                                / {topology.consumers.length} consumers active
                            </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setShowUnconfigured((v) => !v)}
                                className="cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                {showUnconfigured ? "Active Only" : "Show All Providers"}
                            </button>
                            <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                Updated {new Date(topology.generated_at).toLocaleTimeString()}
                            </span>
                        </div>
                    </div>

                    {/* 3-Column Horizontal Main Bus (stacks vertically below lg) */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                        {/* Left Column: Upstream Providers */}
                        <div className="min-w-0 space-y-2 lg:col-span-4">
                            <div className="flex items-center justify-between px-1">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Upstream Providers ({sortedProviders.length})
                                </span>
                            </div>
                            <div className="max-h-[540px] space-y-2 overflow-y-auto pr-0.5">
                                {sortedProviders.map((prov) => {
                                    const isSelected =
                                        selected?.kind === "provider" &&
                                        selected.data.provider_key === prov.provider_key;
                                    const dimmed =
                                        highlightedLane !== null &&
                                        !prov.active_lanes.includes(highlightedLane);
                                    return (
                                        <button
                                            key={prov.provider_key}
                                            type="button"
                                            aria-label={`Inspect provider ${prov.display_name}`}
                                            onClick={() => setSelected({ kind: "provider", data: prov })}
                                            className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                                                isSelected
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/35"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]/55"
                                            } ${dimmed ? "opacity-45" : ""}`}
                                        >
                                            <div className="min-w-0 flex-1 space-y-1">
                                                <div className="flex items-center gap-2">
                                                    <span
                                                        className={`h-2 w-2 shrink-0 rounded-full ${healthDotClass(
                                                            prov.health_status,
                                                        )}`}
                                                    />
                                                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                        {prov.display_name}
                                                    </span>
                                                </div>
                                                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-medium text-[var(--text-secondary)]">
                                                        {formatLocality(prov.locality)}
                                                    </span>
                                                    <span>
                                                        {prov.resource_count}{" "}
                                                        {prov.resource_count === 1 ? "res" : "res"}
                                                    </span>
                                                    {prov.telemetry_samples_last_min > 0 && (
                                                        <span className="font-mono text-[var(--status-ok)]">
                                                            · {prov.telemetry_samples_last_min}/min
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="flex shrink-0 flex-col items-end gap-1">
                                                {renderLanePins(prov.active_lanes)}
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Center Column: 4-Lane Main Bus Conveyor Matrix */}
                        <div className="min-w-0 space-y-2.5 lg:col-span-4">
                            <div className="flex items-center justify-between px-1">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    4-Lane Main Bus
                                </span>
                                {highlightedLane && (
                                    <button
                                        type="button"
                                        onClick={() => setHighlightedLane(null)}
                                        className="cursor-pointer text-[11px] font-medium text-[var(--accent)] hover:underline"
                                    >
                                        Clear filter
                                    </button>
                                )}
                            </div>

                            <div className="space-y-3">
                                {topology.lanes.map((lane: ArchitectureBusLaneDto) => {
                                    const Icon = laneIcon(lane.lane_id);
                                    const flowing = lane.status === "flowing";
                                    const activeHighlight = highlightedLane === lane.lane_id;
                                    const metrics = lane.active_metrics ?? [];
                                    const mediaProviders = lane.media_providers ?? [];

                                    return (
                                        <div
                                            key={lane.lane_id}
                                            className={`rounded-2xl border p-3 transition ${
                                                activeHighlight
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/20"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                aria-label={`Filter by ${lane.label}`}
                                                onClick={() => toggleLaneHighlight(lane.lane_id)}
                                                className="flex w-full cursor-pointer items-start justify-between gap-2 text-left"
                                            >
                                                <div className="flex min-w-0 items-center gap-2">
                                                    <span
                                                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${laneToneClass(
                                                            lane.lane_id,
                                                        )}`}
                                                    >
                                                        <Icon className="h-3.5 w-3.5" />
                                                    </span>
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                                {lane.label}
                                                            </span>
                                                        </div>
                                                        <div className="line-clamp-1 text-[11px] text-[var(--text-muted)]">
                                                            {lane.description}
                                                        </div>
                                                    </div>
                                                </div>
                                                <Badge tone={statusBadgeTone(lane.status)}>
                                                    {lane.status}
                                                </Badge>
                                            </button>

                                            {/* Conveyor Belt Track */}
                                            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-strong)]/70 bg-[var(--bg-subtle)]/55 px-2.5 py-1.5">
                                                <div className="flex items-center gap-1 text-[var(--text-muted)]">
                                                    <ArrowRight
                                                        className={`h-3.5 w-3.5 ${
                                                            flowing
                                                                ? "text-[var(--status-ok)] motion-safe:animate-pulse"
                                                                : ""
                                                        }`}
                                                    />
                                                    <ArrowRight
                                                        className={`h-3.5 w-3.5 ${
                                                            flowing
                                                                ? "text-[var(--status-ok)] motion-safe:animate-pulse"
                                                                : "opacity-45"
                                                        }`}
                                                    />
                                                    <ArrowRight
                                                        className={`h-3.5 w-3.5 ${
                                                            flowing
                                                                ? "text-[var(--status-ok)] motion-safe:animate-pulse"
                                                                : "opacity-25"
                                                        }`}
                                                    />
                                                </div>
                                                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                                                    <span className="font-semibold text-[var(--text-primary)]">
                                                        {lane.throughput_per_min}/min
                                                    </span>
                                                    <span className="text-[var(--text-muted)]">
                                                        total {lane.total_count}
                                                    </span>
                                                </div>
                                            </div>

                                            {/* Lane-specific live counters */}
                                            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
                                                {lane.lane_id === "state" && (
                                                    <>
                                                        <Badge tone="neutral">
                                                            {lane.tracked_resources} resources
                                                        </Badge>
                                                        <Badge tone="neutral">
                                                            {lane.tracked_lan_clients} LAN clients
                                                        </Badge>
                                                    </>
                                                )}
                                                {lane.lane_id === "command" && (
                                                    <Badge tone="neutral">
                                                        {lane.schema_validated_commands} schema-validated
                                                    </Badge>
                                                )}
                                                {lane.lane_id === "media" &&
                                                    mediaProviders.map((mp) => (
                                                        <Badge key={mp} tone="info">
                                                            {mp}
                                                        </Badge>
                                                    ))}
                                            </div>

                                            {/* Expandable Live Telemetry Metrics */}
                                            {lane.lane_id === "telemetry" && metrics.length > 0 && (
                                                <div className="mt-2.5 border-t border-[var(--border-subtle)]/70 pt-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => setMetricsExpanded((v) => !v)}
                                                        className="flex w-full cursor-pointer items-center justify-between text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                    >
                                                        <span>Live Metrics ({metrics.length})</span>
                                                        {metricsExpanded ? (
                                                            <ChevronDown className="h-3.5 w-3.5" />
                                                        ) : (
                                                            <ChevronRight className="h-3.5 w-3.5" />
                                                        )}
                                                    </button>
                                                    {metricsExpanded && (
                                                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                                                            {metrics.slice(0, 12).map((m) => (
                                                                <span
                                                                    key={m.metric}
                                                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-primary)]"
                                                                >
                                                                    <span className="text-[var(--text-muted)]">
                                                                        {m.metric}
                                                                    </span>
                                                                    <span className="font-semibold text-[var(--accent)]">
                                                                        {formatMetricValue(m.latest_value)}
                                                                        {m.unit ? ` ${m.unit}` : ""}
                                                                    </span>
                                                                    <span className="text-[var(--status-ok)]">
                                                                        {m.rate_per_min}/m
                                                                    </span>
                                                                </span>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Right Column: Downstream Consumers */}
                        <div className="min-w-0 space-y-2 lg:col-span-4">
                            <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Downstream Consumers ({topology.consumers.length})
                            </div>
                            <div className="space-y-2">
                                {topology.consumers.map((cons) => {
                                    const isSelected =
                                        selected?.kind === "consumer" &&
                                        selected.data.consumer_id === cons.consumer_id;
                                    const dimmed =
                                        highlightedLane !== null &&
                                        !cons.subscribed_lanes.includes(highlightedLane);
                                    return (
                                        <button
                                            key={cons.consumer_id}
                                            type="button"
                                            aria-label={`Inspect consumer ${cons.label}`}
                                            onClick={() => setSelected({ kind: "consumer", data: cons })}
                                            className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                                                isSelected
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/35"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]/55"
                                            } ${dimmed ? "opacity-45" : ""}`}
                                        >
                                            <div className="min-w-0 flex-1 space-y-1">
                                                <div className="flex items-center gap-2">
                                                    <span
                                                        className={`h-2 w-2 shrink-0 rounded-full ${healthDotClass(
                                                            cons.status,
                                                        )}`}
                                                    />
                                                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                        {cons.label}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-2 text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                    <span className="capitalize">{cons.status}</span>
                                                    <span>· {cons.active_count} active</span>
                                                </div>
                                            </div>
                                            <div className="shrink-0">
                                                {renderLanePins(cons.subscribed_lanes)}
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    {/* Node Inspector Drawer / Inline Panel */}
                    {selected && (
                        <div className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-subtle)]/45 p-4">
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Cpu className="h-4 w-4 text-[var(--accent)]" />
                                        <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            {selected.kind === "provider"
                                                ? selected.data.display_name
                                                : selected.data.label}
                                        </h3>
                                        <Badge
                                            tone={statusBadgeTone(
                                                selected.kind === "provider"
                                                    ? selected.data.health_status
                                                    : selected.data.status,
                                            )}
                                        >
                                            {selected.kind === "provider"
                                                ? selected.data.health_status
                                                : selected.data.status}
                                        </Badge>
                                    </div>
                                    <p className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                        {selected.kind === "provider"
                                            ? `${selected.data.provider_key} · ${selected.data.category} · ${formatLocality(
                                                  selected.data.locality,
                                              )}`
                                            : selected.data.consumer_id}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    aria-label="Close inspector"
                                    onClick={() => setSelected(null)}
                                    className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>

                            {selected.kind === "provider" ? (
                                <div className="mt-3 space-y-3 text-xs">
                                    <div className="flex flex-wrap gap-3 tabular-nums text-[var(--text-secondary)]">
                                        <span>
                                            Instances:{" "}
                                            <strong className="text-[var(--text-primary)]">
                                                {selected.data.enabled_instances}/
                                                {selected.data.instance_count}
                                            </strong>
                                        </span>
                                        <span>
                                            Resources:{" "}
                                            <strong className="text-[var(--text-primary)]">
                                                {selected.data.resource_count}
                                            </strong>
                                        </span>
                                        <span>
                                            Telemetry rate:{" "}
                                            <strong className="font-mono text-[var(--text-primary)]">
                                                {selected.data.telemetry_samples_last_min}/min
                                            </strong>
                                        </span>
                                    </div>

                                    {selected.data.capabilities.length > 0 && (
                                        <div className="space-y-1">
                                            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                                                Declared Capabilities
                                            </div>
                                            <div className="flex flex-wrap gap-1.5">
                                                {selected.data.capabilities.map((cap) => (
                                                    <Badge key={cap} tone="neutral">
                                                        {cap}
                                                    </Badge>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {selectedEdges.length > 0 && (
                                        <div className="space-y-1">
                                            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                                                Bus Edges
                                            </div>
                                            <div className="flex flex-wrap gap-1.5">
                                                {selectedEdges.map((edge, idx) => (
                                                    <Badge
                                                        key={`${edge.lane_id}-${edge.to}-${idx}`}
                                                        tone="info"
                                                        className="font-mono tabular-nums"
                                                    >
                                                        {edge.lane_id} → {edge.to} ({edge.rate_per_min}/m)
                                                    </Badge>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    <div className="pt-1">
                                        <Link
                                            to="/integrations"
                                            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
                                        >
                                            Manage in Integrations
                                            <ChevronRight className="h-3.5 w-3.5" />
                                        </Link>
                                    </div>
                                </div>
                            ) : (
                                <div className="mt-3 space-y-2.5 text-xs">
                                    <div className="flex flex-wrap items-center gap-3 tabular-nums text-[var(--text-secondary)]">
                                        <span>
                                            Active count:{" "}
                                            <strong className="text-[var(--text-primary)]">
                                                {selected.data.active_count}
                                            </strong>
                                        </span>
                                        <span className="flex items-center gap-1.5">
                                            Subscribed lanes:
                                            {renderLanePins(selected.data.subscribed_lanes)}
                                        </span>
                                    </div>
                                    {selectedEdges.length > 0 && (
                                        <div className="flex flex-wrap gap-1.5">
                                            {selectedEdges.map((edge, idx) => (
                                                <Badge
                                                    key={`${edge.from}-${edge.lane_id}-${idx}`}
                                                    tone="neutral"
                                                    className="font-mono tabular-nums"
                                                >
                                                    {edge.from} → {edge.lane_id} ({edge.rate_per_min}/m)
                                                </Badge>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            ) : null}
        </Section>
    );
}
