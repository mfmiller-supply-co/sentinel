import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    CheckCircle2,
    Lightbulb,
    Network,
    PlugZap,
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
import { Badge, Button, EmptyState, PageHeader, Section, healthTone } from "../components/ui";

const DEFAULT_NAMES: Record<string, string> = {
    ecobee: "Ecobee Smart Thermostat Premium",
    philips_hue: "Philips Hue Bridge",
    unifi_protect: "Main UniFi Protect",
    unifi_network: "UniFi OS Network",
    smart_outlets: "Smart Outlet",
    bosch_home_connect: "Bosch Home Connect",
    lg_thinq: "LG ThinQ Appliances",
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
    const formRef = useRef<HTMLDivElement | null>(null);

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
    const [formError, setFormError] = useState<string | null>(null);
    const [formSuccess, setFormSuccess] = useState<string | null>(null);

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
            setFormSuccess(`Connected "${inst.name}" and synced devices.`);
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
            setFormSuccess(`Paired "${inst.name}" locally via HomeKit HAP-IP!`);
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
            setFormSuccess(`Paired "${inst.name}" via local Hue Bridge API v2!`);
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
            setFormSuccess(`Connected "${inst.name}" using your UniFi Protect credentials!`);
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
        formRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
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
        }

        createMut.mutate({
            provider_key: selectedProvider,
            name: name.trim() || selectedProvider,
            enabled: true,
            config,
        });
    };

    const unconfiguredCount = discovered.filter((d) => !d.already_configured).length;

    return (
        <div className="mx-auto max-w-6xl space-y-5">
            <PageHeader
                title="Integrations & Auto-Discovery"
                description="Continuous local mDNS/UDP network discovery, zero-cloud HomeKit & Hue pairing, UniFi Network telemetry, and smart appliances."
            />

            {/* ── Live LAN Auto-Discovery Radar ── */}
            <Section
                title="Discovered on Your Network"
                subtitle="Continuously watching _hap._tcp (Ecobee / HomeKit), _hue._tcp, _shelly._tcp, TP-Link Kasa UDP 9999 & UniFi OS"
                actions={
                    <div className="flex items-center gap-2">
                        {unconfiguredCount > 0 && <Badge tone="info">{unconfiguredCount} ready to add</Badge>}
                        <Button
                            size="sm"
                            onClick={() => scanMut.mutate()}
                            disabled={scanMut.isPending || isFetchingDiscovered}
                        >
                            <Radar
                                className={`h-3.5 w-3.5 ${
                                    scanMut.isPending || isFetchingDiscovered ? "animate-spin" : ""
                                }`}
                            />
                            {scanMut.isPending ? "Scanning LAN…" : "Scan Network"}
                        </Button>
                    </div>
                }
            >
                {discovered.length === 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-4 py-3 text-xs text-[var(--text-secondary)]">
                        <span>
                            No new LAN devices reported yet. Click <strong>Scan Network</strong> to probe mDNS
                            & Kasa UDP, or select any provider below to add manually.
                        </span>
                    </div>
                ) : (
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {discovered.map((dev) => {
                            const Icon = categoryIcon(dev.category);
                            return (
                                <div
                                    key={dev.id}
                                    className={`flex flex-col justify-between gap-2.5 rounded-[var(--radius-sm)] border p-3.5 transition ${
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
                                                <Badge tone="ok">Ready to Pair</Badge>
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
                                        <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                                            {dev.setup_hint}
                                        </p>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 pt-1">
                                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                            {dev.provider_key}
                                        </span>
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

            <div className="grid gap-5 lg:grid-cols-3">
                <Section title="Configured Instances" className="lg:col-span-2">
                    {instances.length === 0 ? (
                        <EmptyState
                            title="No integrations configured"
                            description="Pair a discovered device above or configure a provider on the right."
                        />
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]">
                            {instances.map((inst) => (
                                <div key={inst.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                                                    {inst.name}
                                                </span>
                                                <Badge tone={healthTone(inst.status)}>{inst.status}</Badge>
                                                <Badge>{inst.provider_key}</Badge>
                                            </div>
                                            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                                                Last sync:{" "}
                                                {inst.last_sync_at
                                                    ? new Date(inst.last_sync_at).toLocaleString()
                                                    : "never"}
                                                {inst.reconnect_attempts > 0
                                                    ? ` · reconnect attempts: ${inst.reconnect_attempts}`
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
                                                onClick={() => syncMut.mutate(inst.id)}
                                                disabled={syncMut.isPending}
                                            >
                                                <RefreshCw className="h-3.5 w-3.5" /> Sync
                                            </Button>
                                            <Button
                                                size="sm"
                                                onClick={() => restartMut.mutate(inst.id)}
                                                title="Restart this integration worker without restarting Sentinel"
                                            >
                                                <RotateCcw className="h-3.5 w-3.5" /> Restart
                                            </Button>
                                            <Button
                                                size="sm"
                                                onClick={() =>
                                                    toggleMut.mutate({
                                                        id: inst.id,
                                                        enabled: !inst.enabled,
                                                    })
                                                }
                                            >
                                                {inst.enabled ? "Disable" : "Enable"}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="danger"
                                                aria-label={`Delete ${inst.name}`}
                                                onClick={() => deleteMut.mutate(inst.id)}
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        </div>
                                    </div>
                                    <pre className="overflow-x-auto rounded bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                                        {JSON.stringify(inst.config_redacted)}
                                    </pre>
                                </div>
                            ))}
                        </div>
                    )}
                </Section>

                <div ref={formRef}>
                    <Section title="Add & Pair Integration" subtitle="Credentials encrypted at rest">
                        <form onSubmit={handleSubmit} className="space-y-3">
                            <div>
                                <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                    Provider
                                </label>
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
                    </Section>
                </div>
            </div>

            <Section
                title="Provider Capability & Apple Home Positioning Matrix"
                subtitle="Explicit disclosure of native Apple Home support, vendor-app elimination, locality, and VLAN requirements"
            >
                <div className="space-y-4">
                    {descriptors.map((desc) => (
                        <div
                            key={desc.provider_key}
                            className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-3.5"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <span className="text-[13.5px] font-semibold">{desc.display_name}</span>
                                    <span className="ml-2 font-mono text-xs text-[var(--text-muted)]">
                                        {desc.provider_key}
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    <Badge tone="ok">{desc.execution_locality}</Badge>
                                    <Badge tone="info">
                                        Native Apple Home: {desc.native_apple_home_compatibility}
                                    </Badge>
                                </div>
                            </div>
                            <p className="mt-1 text-xs text-[var(--text-secondary)]">{desc.description}</p>
                            <div className="mt-3 grid gap-3 text-xs md:grid-cols-3">
                                <div>
                                    <div className="font-medium text-[var(--text-primary)]">
                                        Exposed by Sentinel
                                    </div>
                                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--text-secondary)]">
                                        {desc.capabilities_exposed_by_sentinel.map((c) => (
                                            <li key={c}>{c}</li>
                                        ))}
                                    </ul>
                                </div>
                                <div>
                                    <div className="font-medium text-[var(--text-primary)]">
                                        Published to Apple Home
                                    </div>
                                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--text-secondary)]">
                                        {desc.capabilities_published_to_apple_home.length > 0 ? (
                                            desc.capabilities_published_to_apple_home.map((c) => (
                                                <li key={c}>{c}</li>
                                            ))
                                        ) : (
                                            <li className="text-[var(--text-muted)]">
                                                Managed natively inside Sentinel
                                            </li>
                                        )}
                                    </ul>
                                </div>
                                <div>
                                    <div className="font-medium text-[var(--text-primary)]">
                                        Vendor Dependencies & Parity
                                    </div>
                                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--text-secondary)]">
                                        {desc.vendor_app_dependencies.map((c) => (
                                            <li key={c}>{c}</li>
                                        ))}
                                        {desc.parity_and_limitations.map((c) => (
                                            <li key={c}>{c}</li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </Section>
        </div>
    );
}
