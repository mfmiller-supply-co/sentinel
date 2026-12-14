import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    CheckCircle2,
    ChevronDown,
    Lightbulb,
    Network,
    PlugZap,
    Plus,
    Radar,
    RefreshCw,
    RotateCcw,
    Thermometer,
    Trash2,
    WashingMachine,
    Wifi,
} from "lucide-react";
import { api, sentinelQueries, type DiscoveredNetworkDevice } from "../api/client";
import { SchemaConfigForm } from "../components/SchemaConfigForm";
import { Badge, Button, EmptyState, ModalDialog, PageHeader, Section, healthTone } from "../components/ui";
import { toast } from "../store/toastStore";

function categoryIcon(cat: string) {
    switch (cat) {
        case "thermostat":
        case "climate":
            return Thermometer;
        case "lighting_bridge":
        case "lighting":
        case "light":
            return Lightbulb;
        case "network":
        case "network_security":
            return Network;
        case "outlet":
            return PlugZap;
        case "appliance":
            return WashingMachine;
        default:
            return Wifi;
    }
}

function summarizeInstanceConfig(configRedacted: unknown): string | null {
    if (!configRedacted || typeof configRedacted !== "object") return null;
    const cfg = configRedacted as Record<string, unknown>;
    if (typeof cfg.host === "string" && cfg.host.trim()) return cfg.host.trim();
    if (typeof cfg.bridge_url === "string" && cfg.bridge_url.trim()) return cfg.bridge_url.trim();
    if (typeof cfg.base_url === "string" && cfg.base_url.trim()) return cfg.base_url.trim();
    if (typeof cfg.bridge_ip === "string" && cfg.bridge_ip.trim()) return cfg.bridge_ip.trim();
    if (Array.isArray(cfg.cameras) && cfg.cameras.length > 0) {
        return `${cfg.cameras.length} ${cfg.cameras.length === 1 ? "camera" : "cameras"}`;
    }
    return null;
}

export function IntegrationsPage() {
    const qc = useQueryClient();

    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
    });
    const { data: instances = [] } = useQuery({
        queryKey: ["integrations"],
        queryFn: api.listIntegrations,
    });
    const { data: discovered = [], isFetching: isFetchingDiscovered } = useQuery(
        sentinelQueries.discoveredDevices(),
    );

    const [selectedProvider, setSelectedProvider] = useState<string>("");
    const [prefillName, setPrefillName] = useState<string | undefined>(undefined);
    const [prefillValues, setPrefillValues] = useState<Record<string, unknown> | undefined>(undefined);
    const [addOpen, setAddOpen] = useState(false);
    const [showAlreadyAdded, setShowAlreadyAdded] = useState(false);
    const [matrixOpen, setMatrixOpen] = useState(false);

    const activeProviderKey = useMemo(() => {
        if (selectedProvider && descriptors.some((d) => d.provider_key === selectedProvider)) {
            return selectedProvider;
        }
        return descriptors[0]?.provider_key ?? "";
    }, [descriptors, selectedProvider]);

    const selectedDescriptor = useMemo(
        () => descriptors.find((d) => d.provider_key === activeProviderKey) ?? null,
        [activeProviderKey, descriptors],
    );

    const invalidateAll = () => {
        void qc.invalidateQueries({ queryKey: ["integrations"] });
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["discovered-devices"] });
        void qc.invalidateQueries({ queryKey: ["house-overview"] });
        void qc.invalidateQueries({ queryKey: ["house-assets"] });
        void qc.invalidateQueries({ queryKey: ["system-architecture"] });
    };

    const scanMut = useMutation({
        mutationFn: api.triggerDiscoveryScan,
        onSuccess: (list) => {
            qc.setQueryData(["discovered-devices"], list);
        },
    });

    const syncMut = useMutation({
        mutationFn: (integrationId: string) =>
            api.executeCommand({
                command_name: "integration.sync",
                input: { integration_id: integrationId },
            }),
        onSuccess: () => {
            toast.ok("Synced integration resources.");
            invalidateAll();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Sync failed");
        },
    });

    const toggleMut = useMutation({
        mutationFn: (v: { id: string; enabled: boolean }) => api.toggleIntegration(v.id, v.enabled),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["integrations"] });
            void qc.invalidateQueries({ queryKey: ["system-architecture"] });
        },
    });

    const restartMut = useMutation({
        mutationFn: (id: string) => api.restartIntegration(id),
        onSuccess: () => {
            toast.ok("Restarted integration worker.");
            void qc.invalidateQueries({ queryKey: ["integrations"] });
        },
    });

    const deleteMut = useMutation({
        mutationFn: (id: string) => api.deleteIntegration(id),
        onSuccess: () => {
            toast.ok("Removed integration.");
            invalidateAll();
        },
    });

    const openAddModal = (providerKey?: string) => {
        setSelectedProvider(providerKey ?? descriptors[0]?.provider_key ?? "");
        setPrefillName(undefined);
        setPrefillValues(undefined);
        setAddOpen(true);
    };

    const prefillFromDiscovered = (dev: DiscoveredNetworkDevice) => {
        const schemaProps =
            selectedDescriptor?.config_schema && typeof selectedDescriptor.config_schema === "object"
                ? (selectedDescriptor.config_schema as Record<string, unknown>).properties
                : undefined;
        const targetDesc = descriptors.find((d) => d.provider_key === dev.provider_key);
        const targetProps =
            targetDesc?.config_schema && typeof targetDesc.config_schema === "object"
                ? ((targetDesc.config_schema as Record<string, unknown>).properties as
                      | Record<string, unknown>
                      | undefined)
                : (schemaProps as Record<string, unknown> | undefined);

        const nextValues: Record<string, unknown> = {
            host: dev.host,
        };
        if (dev.port > 0) {
            nextValues.port = dev.port;
        }
        if (dev.protocol && targetProps && "protocol" in targetProps) {
            nextValues.protocol = dev.protocol;
        }
        setSelectedProvider(dev.provider_key);
        setPrefillName(dev.display_name);
        setPrefillValues(nextValues);
        setAddOpen(true);
    };

    const unconfiguredDiscovered = discovered.filter((d) => !d.already_configured);
    const configuredDiscoveredCount = discovered.length - unconfiguredDiscovered.length;
    const visibleDiscovered = showAlreadyAdded ? discovered : unconfiguredDiscovered;

    return (
        <div className="w-full min-w-0 space-y-5 pb-8">
            <PageHeader
                title="Integrations"
                description="Connected smart home hubs and automatic local network discovery."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="primary" onClick={() => openAddModal()}>
                            <Plus className="h-3.5 w-3.5" />
                            Add Integration
                        </Button>
                    </div>
                }
            />

            {/* ── 1. Connected Hubs First ── */}
            <Section
                title={`Connected Hubs (${instances.length})`}
                subtitle="Active local & cloud bridges syncing devices into Sentinel"
            >
                {instances.length === 0 ? (
                    <EmptyState
                        title="No integrations connected yet"
                        description="Click Add Integration or set up a discovered device below."
                        action={
                            <Button size="sm" variant="primary" onClick={() => openAddModal()}>
                                <Plus className="h-3.5 w-3.5" />
                                Add Integration
                            </Button>
                        }
                    />
                ) : (
                    <div className="divide-y divide-[var(--border-subtle)]">
                        {instances.map((inst) => {
                            const hostSummary = summarizeInstanceConfig(inst.config_redacted);
                            return (
                                <div key={inst.id} className="py-3 first:pt-0 last:pb-0">
                                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                    {inst.name}
                                                </span>
                                                <Badge tone={healthTone(inst.status)}>{inst.status}</Badge>
                                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                    {inst.provider_key}
                                                </span>
                                            </div>
                                            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                                                {hostSummary && (
                                                    <span className="mr-2 font-mono">{hostSummary} ·</span>
                                                )}
                                                Synced{" "}
                                                {inst.last_sync_at
                                                    ? new Date(inst.last_sync_at).toLocaleString()
                                                    : "never"}
                                                {inst.reconnect_attempts > 0
                                                    ? ` · ${inst.reconnect_attempts} retries`
                                                    : ""}
                                            </div>
                                            {inst.last_error && (
                                                <div className="mt-1 text-xs text-[var(--status-err)]">
                                                    {inst.last_error}
                                                </div>
                                            )}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onClick={() => syncMut.mutate(inst.id)}
                                                disabled={syncMut.isPending}
                                            >
                                                <RefreshCw className="h-3.5 w-3.5" /> Sync
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => restartMut.mutate(inst.id)}
                                                title="Restart worker"
                                            >
                                                <RotateCcw className="h-3.5 w-3.5" />
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() =>
                                                    toggleMut.mutate({
                                                        id: inst.id,
                                                        enabled: !inst.enabled,
                                                    })
                                                }
                                            >
                                                {inst.enabled ? "Pause" : "Enable"}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                aria-label={`Delete ${inst.name}`}
                                                onClick={() => deleteMut.mutate(inst.id)}
                                                className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </Section>

            {/* ── 2. New Devices Found on Local Network ── */}
            <Section
                title="Discovered on Your Network"
                subtitle="Automatically discovers local HomeKit, lighting, network, and smart-plug hubs"
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        {configuredDiscoveredCount > 0 && (
                            <Button size="sm" variant="ghost" onClick={() => setShowAlreadyAdded((v) => !v)}>
                                {showAlreadyAdded
                                    ? "Hide added"
                                    : `Show added (${configuredDiscoveredCount})`}
                            </Button>
                        )}
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => scanMut.mutate()}
                            disabled={scanMut.isPending || isFetchingDiscovered}
                        >
                            <Radar
                                className={`h-3.5 w-3.5 ${
                                    scanMut.isPending || isFetchingDiscovered ? "animate-spin" : ""
                                }`}
                            />
                            {scanMut.isPending ? "Scanning…" : "Scan Network"}
                        </Button>
                    </div>
                }
            >
                {visibleDiscovered.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 px-4 py-4 text-center text-xs text-[var(--text-muted)]">
                        {configuredDiscoveredCount > 0
                            ? "All discovered devices on your network are already connected."
                            : "No new devices detected yet. Tap Scan Network or Add Integration above."}
                    </div>
                ) : (
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {visibleDiscovered.map((dev) => {
                            const Icon = categoryIcon(dev.category);
                            return (
                                <div
                                    key={dev.id}
                                    className={`flex flex-col justify-between gap-2.5 rounded-xl border p-3.5 transition ${
                                        dev.already_configured
                                            ? "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 opacity-80"
                                            : "border-[var(--accent)]/35 bg-[var(--bg-subtle)]/55 hover:border-[var(--accent)]"
                                    }`}
                                >
                                    <div className="space-y-1.5">
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="flex min-w-0 items-center gap-2">
                                                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                                                    <Icon className="h-4 w-4" />
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                        {dev.display_name}
                                                    </div>
                                                    <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                        {dev.host}
                                                        {dev.port > 0 ? `:${dev.port}` : ""}
                                                    </div>
                                                </div>
                                            </div>
                                            {dev.already_configured ? (
                                                <Badge tone="ok">
                                                    <span className="inline-flex items-center gap-1">
                                                        <CheckCircle2 className="h-3 w-3" /> Added
                                                    </span>
                                                </Badge>
                                            ) : dev.paired_in_homekit === false ? (
                                                <Badge tone="ok">Ready</Badge>
                                            ) : dev.paired_in_homekit === true ? (
                                                <Badge tone="warn">In Apple Home</Badge>
                                            ) : (
                                                <Badge tone="info">{dev.protocol}</Badge>
                                            )}
                                        </div>
                                        {dev.model && (
                                            <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                                                {[dev.manufacturer, dev.model].filter(Boolean).join(" · ")}
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex items-center justify-end pt-1">
                                        <Button
                                            size="sm"
                                            variant={dev.already_configured ? "secondary" : "primary"}
                                            onClick={() => prefillFromDiscovered(dev)}
                                        >
                                            {dev.already_configured ? "Reconfigure" : "Set Up →"}
                                        </Button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </Section>

            {/* ── Schema-Driven Add / Pair Integration Modal ── */}
            <ModalDialog
                open={addOpen}
                size="md"
                onOpenChange={setAddOpen}
                title="Add Integration"
                description="Credentials are encrypted at rest inside Sentinel's local vault."
            >
                <div className="space-y-3.5">
                    <div>
                        <label
                            htmlFor="integration-provider-select"
                            className="mb-1 block text-xs text-[var(--text-secondary)]"
                        >
                            Provider
                        </label>
                        <select
                            id="integration-provider-select"
                            value={activeProviderKey}
                            onChange={(e) => {
                                setSelectedProvider(e.target.value);
                                setPrefillName(undefined);
                                setPrefillValues(undefined);
                            }}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
                        >
                            {descriptors.map((d) => (
                                <option key={d.provider_key} value={d.provider_key}>
                                    {d.display_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    {selectedDescriptor && (
                        <>
                            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 text-[11.5px] text-[var(--text-secondary)]">
                                <p className="w-full leading-relaxed">{selectedDescriptor.description}</p>
                                <Badge tone="ok">{selectedDescriptor.execution_locality}</Badge>
                                <Badge tone="info">
                                    Apple Home: {selectedDescriptor.native_apple_home_compatibility}
                                </Badge>
                            </div>

                            <SchemaConfigForm
                                key={`${selectedDescriptor.provider_key}-${prefillName ?? ""}-${String(prefillValues?.host ?? "")}`}
                                descriptor={selectedDescriptor}
                                initialValues={prefillValues}
                                initialInstanceName={prefillName ?? selectedDescriptor.display_name}
                                includeInstanceName
                                onConnected={(inst) => {
                                    setAddOpen(false);
                                    toast.ok(
                                        `Connected "${inst?.name ?? selectedDescriptor.display_name}" and synced devices.`,
                                    );
                                    invalidateAll();
                                }}
                            />
                        </>
                    )}
                </div>
            </ModalDialog>

            {/* Collapsible Supported Providers Reference */}
            <section className="sentinel-surface-card overflow-hidden rounded-2xl">
                <button
                    type="button"
                    onClick={() => setMatrixOpen((o) => !o)}
                    className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left sm:px-5"
                >
                    <div>
                        <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                            Supported Providers &amp; Apple Home Capabilities ({descriptors.length})
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                            Local vs. cloud details and HomeKit bridging notes for each provider
                        </div>
                    </div>
                    <ChevronDown
                        className={`h-4.5 w-4.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                            matrixOpen ? "rotate-180" : ""
                        }`}
                    />
                </button>
                {matrixOpen && (
                    <div className="space-y-3 border-t border-[var(--border-subtle)] p-4 sm:p-5">
                        {descriptors.map((desc) => (
                            <div
                                key={desc.provider_key}
                                className="rounded-xl border border-[var(--border-subtle)] p-3.5"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <span className="text-[13.5px] font-semibold">
                                            {desc.display_name}
                                        </span>
                                        <span className="ml-2 font-mono text-xs text-[var(--text-muted)]">
                                            {desc.provider_key}
                                        </span>
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        <Badge tone="ok">{desc.execution_locality}</Badge>
                                        <Badge tone="info">
                                            Apple Home: {desc.native_apple_home_compatibility}
                                        </Badge>
                                    </div>
                                </div>
                                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                                    {desc.description}
                                </p>
                            </div>
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}
