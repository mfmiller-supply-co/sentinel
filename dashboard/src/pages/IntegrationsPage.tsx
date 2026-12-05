import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Camera,
    CheckCircle2,
    ChevronDown,
    Lightbulb,
    Network,
    PlugZap,
    Plus,
    QrCode,
    Radar,
    RefreshCw,
    RotateCcw,
    ShieldCheck,
    Thermometer,
    Trash2,
    WashingMachine,
    Wifi,
} from "lucide-react";
import { api, sentinelQueries, type DiscoveredNetworkDevice } from "../api/client";
import { LifxSetupModal } from "../components/LifxSetupModal";
import {
    EvVehicleSetupCard,
    LocksGarageSetupCard,
    MediaHubSetupCard,
    MqttBridgeSetupCard,
} from "../components/UniversalHardwareCards";
import { Badge, Button, EmptyState, ModalDialog, PageHeader, Section, healthTone } from "../components/ui";
import { toast } from "../store/toastStore";

type RtspSourceMode = "wyze_bridge" | "go2rtc" | "frigate" | "manual";

interface ManualRtspCameraDraft {
    id: string;
    name: string;
    rtsp_url: string;
    snapshot_url: string;
    username: string;
    password: string;
    is_doorbell: boolean;
}

const DEFAULT_NAMES: Record<string, string> = {
    ecobee: "Ecobee Smart Thermostat Premium",
    philips_hue: "Philips Hue Bridge",
    lifx: "LIFX Wi-Fi Lights",
    unifi_protect: "Main UniFi Protect",
    rtsp_cameras: "Wyze & RTSP Cameras",
    unifi_network: "UniFi OS Network",
    smart_outlets: "Smart Outlet",
    bosch_home_connect: "Bosch Home Connect",
    lg_thinq: "LG ThinQ Appliances",
    mqtt_bridge: "Local MQTT Broker",
    media_hub: "Whole-Home Media",
    locks_garage: "Locks & Garage Doors",
    ev_vehicle: "Connected EV",
    mock_household: "Household Simulator",
};

function categoryIcon(cat: string) {
    switch (cat) {
        case "thermostat":
            return Thermometer;
        case "lighting_bridge":
        case "light":
            return Lightbulb;
        case "network":
            return Network;
        case "outlet":
            return PlugZap;
        case "appliance":
            return WashingMachine;
        default:
            return Wifi;
    }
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

    const [selectedProvider, setSelectedProvider] = useState("ecobee");
    const [name, setName] = useState<string>("Ecobee Smart Thermostat Premium");
    const [host, setHost] = useState("");
    const [port, setPort] = useState("3689");
    const [hapCode, setHapCode] = useState("");
    const [protectAuthMode, setProtectAuthMode] = useState<"local_login" | "api_key">("local_login");
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [apiKey, setApiKey] = useState("");
    const [site, setSite] = useState("default");
    const [acceptInvalidCerts, setAcceptInvalidCerts] = useState(true);
    const [outletProtocol, setOutletProtocol] = useState("kasa_local");
    const [boschRefreshToken, setBoschRefreshToken] = useState("");
    const [boschClientId, setBoschClientId] = useState("");
    const [boschClientSecret, setBoschClientSecret] = useState("");
    const [lgCountry, setLgCountry] = useState("US");
    const [lgRegion, setLgRegion] = useState("aic");
    const [rtspSourceMode, setRtspSourceMode] = useState<RtspSourceMode>("wyze_bridge");
    const [rtspBridgeUrl, setRtspBridgeUrl] = useState("");
    const [rtspHostOverride, setRtspHostOverride] = useState("");
    const [rtspPort, setRtspPort] = useState("8554");
    const [rtspCameras, setRtspCameras] = useState<ManualRtspCameraDraft[]>([
        {
            id: "cam-1",
            name: "",
            rtsp_url: "",
            snapshot_url: "",
            username: "",
            password: "",
            is_doorbell: false,
        },
    ]);
    const [formError, setFormError] = useState<string | null>(null);
    const [formSuccess, setFormSuccess] = useState<string | null>(null);
    const [addOpen, setAddOpen] = useState(false);
    const [lifxModalOpen, setLifxModalOpen] = useState(false);
    const [showAlreadyAdded, setShowAlreadyAdded] = useState(false);
    const [matrixOpen, setMatrixOpen] = useState(false);

    const invalidateAll = () => {
        void qc.invalidateQueries({ queryKey: ["integrations"] });
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["discovered-devices"] });
        void qc.invalidateQueries({ queryKey: ["house-overview"] });
        void qc.invalidateQueries({ queryKey: ["house-assets"] });
    };

    const scanMut = useMutation({
        mutationFn: api.triggerDiscoveryScan,
        onSuccess: (list) => {
            qc.setQueryData(["discovered-devices"], list);
        },
    });

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: (inst) => {
            setFormError(null);
            setFormSuccess(null);
            setAddOpen(false);
            toast.ok(`Connected "${inst.name}" and synced devices.`);
            setApiKey("");
            setPassword("");
            invalidateAll();
        },
        onError: (err) => {
            setFormSuccess(null);
            setFormError(err instanceof Error ? err.message : "Failed to add integration");
        },
    });

    const pairHapMut = useMutation({
        mutationFn: api.pairHapIntegration,
        onSuccess: (inst) => {
            setFormError(null);
            setFormSuccess(null);
            setAddOpen(false);
            toast.ok(`Paired "${inst.name}" locally via HomeKit.`);
            setHapCode("");
            invalidateAll();
        },
        onError: (err) => {
            setFormSuccess(null);
            setFormError(err instanceof Error ? err.message : "HAP pairing failed");
        },
    });

    const pairHueMut = useMutation({
        mutationFn: api.pairHueIntegration,
        onSuccess: (inst) => {
            setFormError(null);
            setFormSuccess(null);
            setAddOpen(false);
            toast.ok(`Paired "${inst.name}" via local Hue Bridge.`);
            invalidateAll();
        },
        onError: (err) => {
            setFormSuccess(null);
            setFormError(err instanceof Error ? err.message : "Hue Bridge pairing failed");
        },
    });

    const reuseProtectMut = useMutation({
        mutationFn: () =>
            api.connectUniFiNetworkFromProtect({
                name: name.trim() || undefined,
                site: site.trim() || "default",
            }),
        onSuccess: (inst) => {
            setFormError(null);
            setFormSuccess(null);
            setAddOpen(false);
            toast.ok(`Connected "${inst.name}" using UniFi Protect credentials.`);
            invalidateAll();
        },
        onError: (err) => {
            setFormSuccess(null);
            setFormError(err instanceof Error ? err.message : "Failed to connect UniFi Network");
        },
    });

    const syncMut = useMutation({
        mutationFn: (integrationId: string) =>
            api.executeCommand({
                command_name: "integration.sync",
                input: { integration_id: integrationId },
            }),
        onSuccess: invalidateAll,
    });

    const toggleMut = useMutation({
        mutationFn: (v: { id: string; enabled: boolean }) => api.toggleIntegration(v.id, v.enabled),
        onSuccess: () => void qc.invalidateQueries({ queryKey: ["integrations"] }),
    });

    const restartMut = useMutation({
        mutationFn: (id: string) => api.restartIntegration(id),
        onSuccess: () => void qc.invalidateQueries({ queryKey: ["integrations"] }),
    });

    const deleteMut = useMutation({
        mutationFn: (id: string) => api.deleteIntegration(id),
        onSuccess: invalidateAll,
    });

    const selectProvider = (key: string) => {
        setSelectedProvider(key);
        setName(DEFAULT_NAMES[key] ?? key);
        setFormError(null);
        setFormSuccess(null);
        if (key === "smart_outlets") {
            setPort("9999");
        } else if (key === "ecobee") {
            setPort("3689");
        }
    };

    const prefillFromDiscovered = (dev: DiscoveredNetworkDevice) => {
        setFormError(null);
        setFormSuccess(null);
        setSelectedProvider(dev.provider_key);
        setName(dev.display_name);
        setHost(dev.host);
        if (dev.port > 0) setPort(String(dev.port));
        if (dev.provider_key === "smart_outlets") {
            setOutletProtocol(
                dev.protocol === "shelly_rpc" || dev.protocol === "kasa_local" ? dev.protocol : "kasa_local",
            );
        }
        setAddOpen(true);
    };

    const hasProtectInstance = instances.some((i) => i.provider_key === "unifi_protect");
    const isSubmitting =
        createMut.isPending || pairHapMut.isPending || pairHueMut.isPending || reuseProtectMut.isPending;

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        setFormError(null);
        setFormSuccess(null);

        if (selectedProvider === "ecobee") {
            pairHapMut.mutate({
                host: host.trim(),
                port: Number(port) || 3689,
                setup_code: hapCode.trim(),
                name: name.trim() || "Ecobee Smart Thermostat Premium",
                provider_key: "ecobee",
            });
            return;
        }

        if (selectedProvider === "lifx") {
            setAddOpen(false);
            setLifxModalOpen(true);
            return;
        }

        if (selectedProvider === "philips_hue") {
            if (apiKey.trim()) {
                createMut.mutate({
                    provider_key: "philips_hue",
                    name: name.trim() || "Philips Hue Bridge",
                    enabled: true,
                    config: { host: host.trim(), api_key: apiKey.trim() },
                });
            } else {
                pairHueMut.mutate({
                    host: host.trim(),
                    name: name.trim() || "Philips Hue Bridge",
                });
            }
            return;
        }

        let config: Record<string, unknown> = { emit_interval_seconds: 0 };
        if (selectedProvider === "unifi_protect") {
            config =
                protectAuthMode === "local_login"
                    ? {
                          host: host.startsWith("http") ? host : `https://${host}`,
                          username,
                          password,
                          accept_invalid_certs: acceptInvalidCerts,
                      }
                    : {
                          host: host.startsWith("http") ? host : `https://${host}`,
                          api_key: apiKey,
                          accept_invalid_certs: acceptInvalidCerts,
                      };
        } else if (selectedProvider === "unifi_network") {
            config =
                protectAuthMode === "local_login"
                    ? {
                          host: host.trim(),
                          username,
                          password,
                          site: site.trim() || "default",
                          verify_tls: !acceptInvalidCerts,
                      }
                    : {
                          host: host.trim(),
                          api_key: apiKey,
                          site: site.trim() || "default",
                          verify_tls: !acceptInvalidCerts,
                      };
        } else if (selectedProvider === "smart_outlets") {
            config = {
                host: host.trim(),
                port: Number(port) || (outletProtocol === "kasa_local" ? 9999 : 80),
                name: name.trim() || undefined,
                protocol: outletProtocol,
            };
        } else if (selectedProvider === "bosch_home_connect") {
            config = {
                access_token: apiKey.trim(),
                refresh_token: boschRefreshToken.trim() || undefined,
                client_id: boschClientId.trim() || undefined,
                client_secret: boschClientSecret.trim() || undefined,
            };
        } else if (selectedProvider === "lg_thinq") {
            config = {
                pat_token: apiKey.trim(),
                country: lgCountry.trim().toUpperCase() || "US",
                region: lgRegion,
            };
        } else if (selectedProvider === "rtsp_cameras") {
            const cleanedCameras = rtspCameras
                .filter((c) => c.name.trim() || c.rtsp_url.trim())
                .map((c) => ({
                    name: c.name.trim(),
                    rtsp_url: c.rtsp_url.trim(),
                    snapshot_url: c.snapshot_url.trim() || undefined,
                    username: c.username.trim() || undefined,
                    password: c.password || undefined,
                    is_doorbell: c.is_doorbell,
                }));

            if (rtspSourceMode === "manual") {
                if (cleanedCameras.length === 0) {
                    setFormError("Add at least one camera with a name and rtsp:// URL.");
                    return;
                }
                config = {
                    source_mode: "manual",
                    cameras: cleanedCameras,
                    verify_tls: !acceptInvalidCerts,
                };
            } else {
                const bridge = rtspBridgeUrl.trim();
                if (!bridge) {
                    setFormError("Enter the local Bridge URL (for example http://192.168.1.50:5000).");
                    return;
                }
                const normalizedBridge =
                    bridge.startsWith("http://") || bridge.startsWith("https://")
                        ? bridge
                        : `http://${bridge}`;
                config = {
                    source_mode: rtspSourceMode,
                    bridge_url: normalizedBridge,
                    api_key: apiKey.trim() || undefined,
                    rtsp_host: rtspHostOverride.trim() || undefined,
                    rtsp_port: Number(rtspPort) || 8554,
                    username: username.trim() || undefined,
                    password: password || undefined,
                    verify_tls: !acceptInvalidCerts,
                    cameras: cleanedCameras.length > 0 ? cleanedCameras : undefined,
                };
            }
        }

        createMut.mutate({
            provider_key: selectedProvider,
            name: name.trim() || selectedProvider,
            enabled: true,
            config,
        });
    };

    const unconfiguredDiscovered = discovered.filter((d) => !d.already_configured);
    const configuredDiscoveredCount = discovered.length - unconfiguredDiscovered.length;
    const visibleDiscovered = showAlreadyAdded ? discovered : unconfiguredDiscovered;

    return (
        <div className="w-full space-y-5 pb-8">
            <PageHeader
                title="Integrations"
                description="Connected smart home hubs and automatic local network discovery."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="secondary" onClick={() => setLifxModalOpen(true)}>
                            <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Scan LIFX QR
                        </Button>
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                                setFormError(null);
                                setFormSuccess(null);
                                setAddOpen(true);
                            }}
                        >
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
                            <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>
                                <Plus className="h-3.5 w-3.5" />
                                Add Integration
                            </Button>
                        }
                    />
                ) : (
                    <div className="divide-y divide-[var(--border-subtle)]">
                        {instances.map((inst) => (
                            <div key={inst.id} className="py-3 first:pt-0 last:pb-0">
                                <div className="flex flex-wrap items-center justify-between gap-2.5">
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                {inst.name}
                                            </span>
                                            <Badge tone={healthTone(inst.status)}>{inst.status}</Badge>
                                        </div>
                                        <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                                            {(() => {
                                                const cfg = inst.config_redacted as
                                                    | Record<string, unknown>
                                                    | undefined;
                                                const hostVal =
                                                    typeof cfg?.host === "string"
                                                        ? cfg.host
                                                        : typeof cfg?.bridge_url === "string"
                                                          ? cfg.bridge_url
                                                          : typeof cfg?.bridge_ip === "string"
                                                            ? cfg.bridge_ip
                                                            : Array.isArray(cfg?.cameras)
                                                              ? `${cfg.cameras.length} RTSP ${cfg.cameras.length === 1 ? "camera" : "cameras"}`
                                                              : null;
                                                return hostVal ? (
                                                    <span className="mr-2 font-mono">{hostVal} ·</span>
                                                ) : null;
                                            })()}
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
                        ))}
                    </div>
                )}
            </Section>

            {/* ── 2. New Devices Found on Local Network ── */}
            <Section
                title="Discovered on Your Network"
                subtitle="Automatically finds local HomeKit, Hue, UniFi, Shelly, and Kasa hubs"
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

            {/* ── Add / Pair Integration Modal ── */}
            <ModalDialog
                open={addOpen}
                size="md"
                onOpenChange={setAddOpen}
                title="Add Integration"
                description="Credentials are encrypted at rest inside Sentinel's local vault."
            >
                <div className="space-y-3">
                    <div>
                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">Provider</label>
                        <select
                            value={selectedProvider}
                            onChange={(e) => selectProvider(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                        >
                            {descriptors.map((d) => (
                                <option key={d.provider_key} value={d.provider_key}>
                                    {d.display_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    {selectedProvider === "mqtt_bridge" ? (
                        <MqttBridgeSetupCard
                            instance={null}
                            resourceCount={0}
                            onConnected={() => {
                                setAddOpen(false);
                                invalidateAll();
                            }}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    ) : selectedProvider === "media_hub" ? (
                        <MediaHubSetupCard
                            instance={null}
                            resourceCount={0}
                            onConnected={() => {
                                setAddOpen(false);
                                invalidateAll();
                            }}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    ) : selectedProvider === "locks_garage" ? (
                        <LocksGarageSetupCard
                            instance={null}
                            resourceCount={0}
                            onConnected={() => {
                                setAddOpen(false);
                                invalidateAll();
                            }}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    ) : selectedProvider === "ev_vehicle" ? (
                        <EvVehicleSetupCard
                            instance={null}
                            resourceCount={0}
                            onConnected={() => {
                                setAddOpen(false);
                                invalidateAll();
                            }}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    ) : (
                        <form onSubmit={handleSubmit} className="space-y-3">
                            <div>
                                <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                    Instance Name
                                </label>
                                <input
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                                />
                            </div>

                            {/* ── Ecobee Smart Thermostat Premium (Local HAP-IP) ── */}
                            {selectedProvider === "ecobee" && (
                                <div className="space-y-2.5 rounded-[var(--radius-sm)] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                        <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
                                        100% Local HomeKit Pairing (Zero Cloud)
                                    </div>
                                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                        On your Ecobee Premium, open{" "}
                                        <strong>Menu → Settings → HomeKit</strong> (or Reset → Disconnect from
                                        HomeKit if already in Apple Home) to show its 8-digit pairing code.
                                    </p>
                                    <div className="grid grid-cols-3 gap-2">
                                        <div className="col-span-2">
                                            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                                Ecobee IP
                                            </label>
                                            <input
                                                value={host}
                                                onChange={(e) => setHost(e.target.value)}
                                                placeholder="e.g. 192.168.1.25"
                                                required
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                                HAP Port
                                            </label>
                                            <input
                                                value={port}
                                                onChange={(e) => setPort(e.target.value)}
                                                placeholder="3689"
                                                required
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                    </div>
                                    <div>
                                        <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                            8-Digit HomeKit Setup Code
                                        </label>
                                        <input
                                            value={hapCode}
                                            onChange={(e) => setHapCode(e.target.value)}
                                            placeholder="123-45-678"
                                            required
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-sm tracking-widest"
                                        />
                                    </div>
                                </div>
                            )}

                            {/* ── LIFX Wi-Fi Lights (Matter QR + Local UDP LAN) ── */}
                            {selectedProvider === "lifx" && (
                                <div className="space-y-2.5 rounded-[var(--radius-sm)] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                        <QrCode className="h-4 w-4 text-[var(--accent)]" />
                                        100% Local LIFX Wi-Fi Control (No Bridge, No Cloud)
                                    </div>
                                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                        Open the interactive LIFX Setup &amp; Matter QR Scanner to scan bulb
                                        stickers, discover bulbs across your LAN &amp; IoT VLAN, name each
                                        bulb, and assign Rooms right inside Sentinel.
                                    </p>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="primary"
                                        onClick={() => {
                                            setAddOpen(false);
                                            setLifxModalOpen(true);
                                        }}
                                    >
                                        <QrCode className="h-3.5 w-3.5" />
                                        Open LIFX QR Scanner &amp; Setup →
                                    </Button>
                                </div>
                            )}

                            {/* ── Philips Hue Bridge (1-Tap Link Button) ── */}
                            {selectedProvider === "philips_hue" && (
                                <div className="space-y-2.5 rounded-[var(--radius-sm)] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                        <Lightbulb className="h-4 w-4 text-[var(--accent)]" />
                                        1-Tap Physical Bridge Pairing
                                    </div>
                                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                        Press the round physical <strong>Link button</strong> on top of your
                                        Hue Bridge, then tap <strong>Pair Hue Bridge</strong> within 30
                                        seconds.
                                    </p>
                                    <div>
                                        <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                            Hue Bridge IP
                                        </label>
                                        <input
                                            value={host}
                                            onChange={(e) => setHost(e.target.value)}
                                            placeholder="192.168.1.40"
                                            required
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                        />
                                    </div>
                                    <div>
                                        <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                                            Existing Hue API Key (optional — leave blank to pair)
                                        </label>
                                        <input
                                            type="password"
                                            value={apiKey}
                                            onChange={(e) => setApiKey(e.target.value)}
                                            placeholder="Auto-generated via Link button"
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                        />
                                    </div>
                                </div>
                            )}

                            {/* ── RTSP, Wyze Bridge, go2rtc & Frigate Cameras ── */}
                            {selectedProvider === "rtsp_cameras" && (
                                <div className="space-y-3 rounded-[var(--radius-sm)] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/20 p-3">
                                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                        <Camera className="h-4 w-4 text-[var(--accent)]" />
                                        Wyze Bridge &amp; Generic RTSP Cameras
                                    </div>

                                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                        {(
                                            [
                                                { id: "wyze_bridge", label: "Wyze Bridge" },
                                                { id: "go2rtc", label: "go2rtc" },
                                                { id: "frigate", label: "Frigate" },
                                                { id: "manual", label: "Direct RTSP" },
                                            ] as const
                                        ).map((preset) => (
                                            <button
                                                key={preset.id}
                                                type="button"
                                                onClick={() => {
                                                    setRtspSourceMode(preset.id);
                                                    setFormError(null);
                                                    if (preset.id === "wyze_bridge") {
                                                        setName("Wyze Bridge Cameras");
                                                        setRtspPort("8554");
                                                    } else if (preset.id === "go2rtc") {
                                                        setName("go2rtc Cameras");
                                                        setRtspPort("8554");
                                                    } else if (preset.id === "frigate") {
                                                        setName("Frigate Cameras");
                                                        setRtspPort("8554");
                                                    } else {
                                                        setName("Direct RTSP Cameras");
                                                    }
                                                }}
                                                className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-center text-[11.5px] font-semibold transition ${
                                                    rtspSourceMode === preset.id
                                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {preset.label}
                                            </button>
                                        ))}
                                    </div>

                                    {rtspSourceMode !== "manual" ? (
                                        <>
                                            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                                {rtspSourceMode === "wyze_bridge" ? (
                                                    <>
                                                        Point Sentinel at your local{" "}
                                                        <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px]">
                                                            docker-wyze-bridge
                                                        </code>{" "}
                                                        container to auto-discover every Wyze Cam v2/v3/v4,
                                                        Pan, Outdoor, and Doorbell with zero firmware
                                                        flashing.
                                                    </>
                                                ) : rtspSourceMode === "go2rtc" ? (
                                                    <>
                                                        Auto-discovers every configured stream from{" "}
                                                        <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px]">
                                                            /api/streams
                                                        </code>{" "}
                                                        with instant JPEG snapshots and RTSP relay.
                                                    </>
                                                ) : (
                                                    <>
                                                        Auto-discovers enabled cameras from Frigate&apos;s{" "}
                                                        <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px]">
                                                            /api/config
                                                        </code>{" "}
                                                        and pulls RTSP + live snapshots over your LAN.
                                                    </>
                                                )}
                                            </p>

                                            <div className="grid grid-cols-3 gap-2">
                                                <div className="col-span-2">
                                                    <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                                        Bridge URL
                                                    </label>
                                                    <input
                                                        value={rtspBridgeUrl}
                                                        onChange={(e) => setRtspBridgeUrl(e.target.value)}
                                                        placeholder={
                                                            rtspSourceMode === "go2rtc"
                                                                ? "http://192.168.1.50:1984"
                                                                : "http://192.168.1.50:5000"
                                                        }
                                                        required
                                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                                        RTSP Port
                                                    </label>
                                                    <input
                                                        value={rtspPort}
                                                        onChange={(e) => setRtspPort(e.target.value)}
                                                        placeholder="8554"
                                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                    />
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-2 gap-2">
                                                <div>
                                                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                                                        Bridge / RTSP Username (optional)
                                                    </label>
                                                    <input
                                                        value={username}
                                                        onChange={(e) => setUsername(e.target.value)}
                                                        placeholder="wb"
                                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                                                        Bridge / RTSP Password (optional)
                                                    </label>
                                                    <input
                                                        type="password"
                                                        value={password}
                                                        onChange={(e) => setPassword(e.target.value)}
                                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                    />
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-2 gap-2">
                                                <div>
                                                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                                                        API Key / WB_API (optional)
                                                    </label>
                                                    <input
                                                        type="password"
                                                        value={apiKey}
                                                        onChange={(e) => setApiKey(e.target.value)}
                                                        placeholder="Leave blank if open on LAN"
                                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                                                        RTSP Host Override (optional)
                                                    </label>
                                                    <input
                                                        value={rtspHostOverride}
                                                        onChange={(e) => setRtspHostOverride(e.target.value)}
                                                        placeholder="Same as Bridge URL host"
                                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                    />
                                                </div>
                                            </div>
                                        </>
                                    ) : (
                                        <>
                                            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                                Add any local RTSP camera directly — Wyze with Thingino /{" "}
                                                <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px]">
                                                    wz_mini_hacks
                                                </code>
                                                , Reolink, TP-Link Tapo, Amcrest, Hikvision, or Dahua.
                                                H.265/HEVC and PCM audio are converted automatically for
                                                browser playback.
                                            </p>

                                            <div className="max-h-64 space-y-2.5 overflow-y-auto pr-0.5">
                                                {rtspCameras.map((cam, idx) => (
                                                    <div
                                                        key={cam.id}
                                                        className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                                                                Camera #{idx + 1}
                                                            </span>
                                                            <div className="flex items-center gap-3">
                                                                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={cam.is_doorbell}
                                                                        onChange={(e) =>
                                                                            setRtspCameras((prev) =>
                                                                                prev.map((row) =>
                                                                                    row.id === cam.id
                                                                                        ? {
                                                                                              ...row,
                                                                                              is_doorbell:
                                                                                                  e.target
                                                                                                      .checked,
                                                                                          }
                                                                                        : row,
                                                                                ),
                                                                            )
                                                                        }
                                                                    />
                                                                    Doorbell
                                                                </label>
                                                                {rtspCameras.length > 1 && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() =>
                                                                            setRtspCameras((prev) =>
                                                                                prev.filter(
                                                                                    (row) =>
                                                                                        row.id !== cam.id,
                                                                                ),
                                                                            )
                                                                        }
                                                                        className="cursor-pointer text-[11px] font-medium text-[var(--status-err)] hover:underline"
                                                                    >
                                                                        Remove
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                            <input
                                                                value={cam.name}
                                                                onChange={(e) =>
                                                                    setRtspCameras((prev) =>
                                                                        prev.map((row) =>
                                                                            row.id === cam.id
                                                                                ? {
                                                                                      ...row,
                                                                                      name: e.target.value,
                                                                                  }
                                                                                : row,
                                                                        ),
                                                                    )
                                                                }
                                                                placeholder="Name (e.g. Front Porch)"
                                                                required
                                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                                                            />
                                                            <input
                                                                value={cam.rtsp_url}
                                                                onChange={(e) =>
                                                                    setRtspCameras((prev) =>
                                                                        prev.map((row) =>
                                                                            row.id === cam.id
                                                                                ? {
                                                                                      ...row,
                                                                                      rtsp_url:
                                                                                          e.target.value,
                                                                                  }
                                                                                : row,
                                                                        ),
                                                                    )
                                                                }
                                                                placeholder="rtsp://192.168.1.90/ch0"
                                                                required
                                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs"
                                                            />
                                                        </div>
                                                        <div className="grid grid-cols-2 gap-2">
                                                            <input
                                                                value={cam.username}
                                                                onChange={(e) =>
                                                                    setRtspCameras((prev) =>
                                                                        prev.map((row) =>
                                                                            row.id === cam.id
                                                                                ? {
                                                                                      ...row,
                                                                                      username:
                                                                                          e.target.value,
                                                                                  }
                                                                                : row,
                                                                        ),
                                                                    )
                                                                }
                                                                placeholder="Username (optional)"
                                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs"
                                                            />
                                                            <input
                                                                type="password"
                                                                value={cam.password}
                                                                onChange={(e) =>
                                                                    setRtspCameras((prev) =>
                                                                        prev.map((row) =>
                                                                            row.id === cam.id
                                                                                ? {
                                                                                      ...row,
                                                                                      password:
                                                                                          e.target.value,
                                                                                  }
                                                                                : row,
                                                                        ),
                                                                    )
                                                                }
                                                                placeholder="Password (optional)"
                                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs"
                                                            />
                                                        </div>
                                                        <input
                                                            value={cam.snapshot_url}
                                                            onChange={(e) =>
                                                                setRtspCameras((prev) =>
                                                                    prev.map((row) =>
                                                                        row.id === cam.id
                                                                            ? {
                                                                                  ...row,
                                                                                  snapshot_url:
                                                                                      e.target.value,
                                                                              }
                                                                            : row,
                                                                    ),
                                                                )
                                                            }
                                                            placeholder="Optional Snapshot URL (auto-grabs frame from RTSP if blank)"
                                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px]"
                                                        />
                                                    </div>
                                                ))}
                                            </div>

                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="secondary"
                                                onClick={() =>
                                                    setRtspCameras((prev) => [
                                                        ...prev,
                                                        {
                                                            id: `cam-${Date.now()}-${prev.length + 1}`,
                                                            name: "",
                                                            rtsp_url: "",
                                                            snapshot_url: "",
                                                            username: "",
                                                            password: "",
                                                            is_doorbell: false,
                                                        },
                                                    ])
                                                }
                                            >
                                                <Plus className="h-3.5 w-3.5" /> Add Another Camera
                                            </Button>
                                        </>
                                    )}
                                </div>
                            )}

                            {/* ── UniFi Protect & UniFi Network ── */}
                            {(selectedProvider === "unifi_protect" ||
                                selectedProvider === "unifi_network") && (
                                <>
                                    {selectedProvider === "unifi_network" && hasProtectInstance && (
                                        <div className="rounded-[var(--radius-sm)] border border-[var(--accent)]/35 bg-[var(--accent-soft)]/30 p-3">
                                            <div className="text-xs font-semibold text-[var(--text-primary)]">
                                                1-Click Connect from UniFi Protect
                                            </div>
                                            <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                                                Reuse your existing encrypted UniFi OS console credentials
                                                server-side without re-typing your password.
                                            </p>
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="primary"
                                                className="mt-2"
                                                disabled={isSubmitting}
                                                onClick={() => reuseProtectMut.mutate()}
                                            >
                                                {reuseProtectMut.isPending
                                                    ? "Connecting UniFi Network…"
                                                    : "Reuse UniFi Protect Credentials"}
                                            </Button>
                                        </div>
                                    )}
                                    <div>
                                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                            UniFi OS Console Host / IP
                                        </label>
                                        <input
                                            value={host}
                                            onChange={(e) => setHost(e.target.value)}
                                            placeholder="192.168.1.1"
                                            required
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                        />
                                    </div>
                                    {selectedProvider === "unifi_network" && (
                                        <div>
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Site Name
                                            </label>
                                            <input
                                                value={site}
                                                onChange={(e) => setSite(e.target.value)}
                                                placeholder="default"
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                    )}
                                    <div>
                                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                            Authentication Method
                                        </label>
                                        <select
                                            value={protectAuthMode}
                                            onChange={(e) =>
                                                setProtectAuthMode(
                                                    e.target.value as "local_login" | "api_key",
                                                )
                                            }
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                                        >
                                            <option value="local_login">
                                                Local UniFi OS Username & Password (Recommended)
                                            </option>
                                            <option value="api_key">
                                                Local Integration API Key (X-API-Key)
                                            </option>
                                        </select>
                                    </div>
                                    {protectAuthMode === "local_login" ? (
                                        <>
                                            <div>
                                                <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                    Local Admin Username
                                                </label>
                                                <input
                                                    value={username}
                                                    onChange={(e) => setUsername(e.target.value)}
                                                    placeholder="sentinel"
                                                    required
                                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                />
                                            </div>
                                            <div>
                                                <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                    Local Admin Password
                                                </label>
                                                <input
                                                    type="password"
                                                    value={password}
                                                    onChange={(e) => setPassword(e.target.value)}
                                                    required
                                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                                />
                                            </div>
                                        </>
                                    ) : (
                                        <div>
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Local Integration API Key (X-API-Key)
                                            </label>
                                            <input
                                                type="password"
                                                value={apiKey}
                                                onChange={(e) => setApiKey(e.target.value)}
                                                required
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                    )}
                                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                                        <input
                                            type="checkbox"
                                            checked={acceptInvalidCerts}
                                            onChange={(e) => setAcceptInvalidCerts(e.target.checked)}
                                        />
                                        Accept self-signed local controller TLS certificate
                                    </label>
                                </>
                            )}

                            {/* ── Smart Outlets (Kasa / Shelly) ── */}
                            {selectedProvider === "smart_outlets" && (
                                <>
                                    <div>
                                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                            Local Protocol
                                        </label>
                                        <select
                                            value={outletProtocol}
                                            onChange={(e) => {
                                                setOutletProtocol(e.target.value);
                                                setPort(e.target.value === "kasa_local" ? "9999" : "80");
                                            }}
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                                        >
                                            <option value="kasa_local">TP-Link Kasa (Local TCP 9999)</option>
                                            <option value="shelly_rpc">
                                                Shelly Gen2 / Gen3 (Local HTTP RPC)
                                            </option>
                                            <option value="shelly_gen1">Shelly Gen1 (Local HTTP)</option>
                                        </select>
                                    </div>
                                    <div className="grid grid-cols-3 gap-2">
                                        <div className="col-span-2">
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Outlet IP Address
                                            </label>
                                            <input
                                                value={host}
                                                onChange={(e) => setHost(e.target.value)}
                                                placeholder="192.168.1.75"
                                                required
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Port
                                            </label>
                                            <input
                                                value={port}
                                                onChange={(e) => setPort(e.target.value)}
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* ── Bosch Home Connect ── */}
                            {selectedProvider === "bosch_home_connect" && (
                                <>
                                    <div>
                                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                            OAuth2 Access Token
                                        </label>
                                        <input
                                            type="password"
                                            value={apiKey}
                                            onChange={(e) => setApiKey(e.target.value)}
                                            required
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                        />
                                    </div>
                                    <div>
                                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                            Refresh Token (optional)
                                        </label>
                                        <input
                                            type="password"
                                            value={boschRefreshToken}
                                            onChange={(e) => setBoschRefreshToken(e.target.value)}
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                        />
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Client ID (opt)
                                            </label>
                                            <input
                                                value={boschClientId}
                                                onChange={(e) => setBoschClientId(e.target.value)}
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Client Secret (opt)
                                            </label>
                                            <input
                                                type="password"
                                                value={boschClientSecret}
                                                onChange={(e) => setBoschClientSecret(e.target.value)}
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* ── LG ThinQ Connect ── */}
                            {selectedProvider === "lg_thinq" && (
                                <>
                                    <div>
                                        <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                            LG ThinQ Personal Access Token (PAT)
                                        </label>
                                        <input
                                            type="password"
                                            value={apiKey}
                                            onChange={(e) => setApiKey(e.target.value)}
                                            placeholder="From connect-pat.lgthinq.com"
                                            required
                                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                        />
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Country
                                            </label>
                                            <input
                                                value={lgCountry}
                                                onChange={(e) => setLgCountry(e.target.value)}
                                                placeholder="US"
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-xs"
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                                Region
                                            </label>
                                            <select
                                                value={lgRegion}
                                                onChange={(e) => setLgRegion(e.target.value)}
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs"
                                            >
                                                <option value="aic">Americas (aic)</option>
                                                <option value="eic">Europe (eic)</option>
                                                <option value="kic">Korea (kic)</option>
                                            </select>
                                        </div>
                                    </div>
                                </>
                            )}

                            {formError && (
                                <div className="rounded bg-[var(--status-err-bg)] px-2.5 py-2 text-xs text-[var(--status-err)]">
                                    {formError}
                                </div>
                            )}
                            {formSuccess && (
                                <div className="rounded bg-[var(--status-ok-bg)] px-2.5 py-2 text-xs text-[var(--status-ok)]">
                                    {formSuccess}
                                </div>
                            )}

                            <Button type="submit" variant="primary" size="sm" disabled={isSubmitting}>
                                {selectedProvider === "ecobee"
                                    ? pairHapMut.isPending
                                        ? "Pairing via HAP-IP…"
                                        : "Pair Ecobee Locally"
                                    : selectedProvider === "philips_hue" && !apiKey.trim()
                                      ? pairHueMut.isPending
                                          ? "Contacting Hue Bridge…"
                                          : "Pair Hue Bridge"
                                      : createMut.isPending
                                        ? "Connecting…"
                                        : "Configure Integration"}
                            </Button>
                        </form>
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

            {lifxModalOpen && (
                <LifxSetupModal
                    open={lifxModalOpen}
                    onOpenChange={setLifxModalOpen}
                    onConfigured={invalidateAll}
                />
            )}
        </div>
    );
}
