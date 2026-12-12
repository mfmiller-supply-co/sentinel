import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import {
    AlertTriangle,
    Battery,
    Car,
    DoorClosed,
    DoorOpen,
    Droplets,
    Flame,
    KeyRound,
    Lock,
    Minus,
    Music2,
    Pause,
    Play,
    Plus,
    Radio,
    ShieldAlert,
    ShieldCheck,
    SkipBack,
    SkipForward,
    Square,
    Trash2,
    Unlock,
    Volume2,
    VolumeX,
    Warehouse,
    Zap,
} from "lucide-react";
import { api, SentinelApiError, type IntegrationInstance, type Resource } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button, HapticTapButton, IosSwitch } from "./ui";

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

interface SetupCardProps {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}

function ConnectedMiniBanner({
    instance,
    resourceCount,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: Omit<SetupCardProps, "onConnected"> & { instance: IntegrationInstance }) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    return (
        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3.5">
            <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                    <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {instance.name}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                        {resourceCount} {resourceCount === 1 ? "device" : "devices"} synced ·{" "}
                        {instance.enabled ? String(instance.status || "active") : "paused"}
                    </div>
                </div>
                <Badge tone={instance.last_error ? "err" : "ok"}>
                    {instance.enabled ? "Connected" : "Paused"}
                </Badge>
            </div>
            {instance.last_error && (
                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-err)]">
                    {instance.last_error}
                </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={restarting}
                    onClick={() => onRestart(instance.id)}
                >
                    Sync Now
                </Button>
                {confirmDelete ? (
                    <div className="flex items-center gap-1.5">
                        <Button
                            size="sm"
                            variant="danger"
                            disabled={deleting}
                            onClick={() => onDelete(instance.id)}
                        >
                            Remove
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                            Cancel
                        </Button>
                    </div>
                ) : (
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
                        <Trash2 className="h-3.5 w-3.5" /> Disconnect
                    </Button>
                )}
            </div>
        </div>
    );
}

// ── 1. Setup Card: Native MQTT 3.1.1 Bridge ──────────────────────────────────

export function MqttBridgeSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
    const [name, setName] = useState("Local MQTT Broker");
    const [host, setHost] = useState("192.168.1.50");
    const [port, setPort] = useState("1883");
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [discoveryPrefix, setDiscoveryPrefix] = useState("homeassistant");
    const [enableHa, setEnableHa] = useState(true);
    const [enableZ2m, setEnableZ2m] = useState(true);
    const [devices, setDevices] = useState<
        Array<{
            id: string;
            name: string;
            kind: string;
            state_topic: string;
            command_topic: string;
            payload_on: string;
            payload_off: string;
        }>
    >([]);
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setError(null);
            toast.ok("Connected MQTT 3.1.1 Bridge");
            onConnected();
        },
        onError: (err) => setError(err instanceof Error ? err.message : "Failed to connect MQTT broker"),
    });

    if (instance) {
        return (
            <ConnectedMiniBanner
                instance={instance}
                resourceCount={resourceCount}
                onRestart={onRestart}
                onDelete={onDelete}
                restarting={restarting}
                deleting={deleting}
            />
        );
    }

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!host.trim()) {
            setError("Enter your MQTT broker host or IP address.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "mqtt_bridge",
            name: name.trim() || "Local MQTT Broker",
            enabled: true,
            config: {
                host: host.trim(),
                port: Number(port) || 1883,
                username: username.trim() || undefined,
                password: password || undefined,
                discovery_prefix: discoveryPrefix.trim() || "homeassistant",
                enable_ha_discovery: enableHa,
                enable_zigbee2mqtt: enableZ2m,
                devices: devices
                    .filter((d) => d.name.trim() && d.state_topic.trim())
                    .map((d) => ({
                        id: d.id,
                        name: d.name.trim(),
                        kind: d.kind,
                        state_topic: d.state_topic.trim(),
                        command_topic: d.command_topic.trim() || undefined,
                        payload_on: d.payload_on.trim() || "ON",
                        payload_off: d.payload_off.trim() || "OFF",
                    })),
            },
        });
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-3">
            <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3 text-xs text-[var(--text-secondary)]">
                Pure-Rust local <strong>MQTT 3.1.1</strong> client. Auto-imports <strong>Zigbee2MQTT</strong>,{" "}
                <strong>Home Assistant Discovery</strong>, ESPHome, Ratgdo, Shelly, water leak sensors, and
                contact sensors over one TCP connection.
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Broker Host / IP
                    </label>
                    <input
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                        placeholder="192.168.1.50 or mosquitto.local"
                        required
                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Port
                    </label>
                    <input
                        value={port}
                        onChange={(e) => setPort(e.target.value)}
                        placeholder="1883"
                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                    />
                </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Username (optional)
                    </label>
                    <input
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="mqtt"
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Password (optional)
                    </label>
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
                    />
                </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2">
                    <span className="text-xs font-medium text-[var(--text-primary)]">HA Discovery</span>
                    <IosSwitch
                        size="sm"
                        checked={enableHa}
                        onChange={setEnableHa}
                        ariaLabel="Enable HA Discovery"
                    />
                </div>
                <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2">
                    <span className="text-xs font-medium text-[var(--text-primary)]">Zigbee2MQTT</span>
                    <IosSwitch
                        size="sm"
                        checked={enableZ2m}
                        onChange={setEnableZ2m}
                        ariaLabel="Enable Zigbee2MQTT"
                    />
                </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Bridge Name
                    </label>
                    <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Discovery Prefix
                    </label>
                    <input
                        value={discoveryPrefix}
                        onChange={(e) => setDiscoveryPrefix(e.target.value)}
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                    />
                </div>
            </div>

            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                        Custom MQTT Topics (optional)
                    </span>
                    <button
                        type="button"
                        onClick={() =>
                            setDevices((prev) => [
                                ...prev,
                                {
                                    id: `dev-${prev.length + 1}`,
                                    name: "",
                                    kind: "leak_sensor",
                                    state_topic: "",
                                    command_topic: "",
                                    payload_on: "ON",
                                    payload_off: "OFF",
                                },
                            ])
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)]"
                    >
                        <Plus className="h-3 w-3" /> Add Custom Topic
                    </button>
                </div>
                {devices.map((d, idx) => (
                    <div
                        key={d.id}
                        className="grid grid-cols-1 gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-2.5 sm:grid-cols-12"
                    >
                        <input
                            value={d.name}
                            onChange={(e) =>
                                setDevices((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)),
                                )
                            }
                            placeholder="Water Heater Leak"
                            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs sm:col-span-4"
                        />
                        <select
                            value={d.kind}
                            onChange={(e) =>
                                setDevices((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, kind: e.target.value } : x)),
                                )
                            }
                            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs sm:col-span-3"
                        >
                            <option value="leak_sensor">Leak Sensor</option>
                            <option value="contact_sensor">Door / Window</option>
                            <option value="switch">Switch / Plug</option>
                            <option value="light">Light</option>
                            <option value="lock">Smart Lock</option>
                            <option value="garage_door">Garage Door</option>
                        </select>
                        <input
                            value={d.state_topic}
                            onChange={(e) =>
                                setDevices((prev) =>
                                    prev.map((x, i) =>
                                        i === idx ? { ...x, state_topic: e.target.value } : x,
                                    ),
                                )
                            }
                            placeholder="zigbee2mqtt/leak_basement"
                            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] sm:col-span-4"
                        />
                        <button
                            type="button"
                            aria-label="Remove topic"
                            onClick={() => setDevices((prev) => prev.filter((_, i) => i !== idx))}
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--status-err)] sm:col-span-1"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    </div>
                ))}
            </div>

            {error && <div className="text-xs text-[var(--status-err)]">{error}</div>}
            <Button type="submit" variant="primary" disabled={createMut.isPending} className="w-full">
                <Radio className="h-4 w-4" />
                {createMut.isPending ? "Connecting Broker…" : "Connect MQTT Bridge"}
            </Button>
        </form>
    );
}

// ── 2. Setup Card: Whole-Home Media (Sonos, Plex, Apple TV) ──────────────────

export function MediaHubSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
    const [sonos, setSonos] = useState<Array<{ id: string; name: string; ip: string }>>([
        { id: "living-room", name: "Living Room Sonos", ip: "" },
    ]);
    const [plexUrl, setPlexUrl] = useState("");
    const [plexToken, setPlexToken] = useState("");
    const [pauseOnDoorbell, setPauseOnDoorbell] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setError(null);
            toast.ok("Connected Whole-Home Media Hub");
            onConnected();
        },
        onError: (err) => setError(err instanceof Error ? err.message : "Failed to connect Media Hub"),
    });

    if (instance) {
        return (
            <ConnectedMiniBanner
                instance={instance}
                resourceCount={resourceCount}
                onRestart={onRestart}
                onDelete={onDelete}
                restarting={restarting}
                deleting={deleting}
            />
        );
    }

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        const validSonos = sonos
            .filter((s) => s.name.trim() && s.ip.trim())
            .map((s) => ({
                id: s.id || s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
                name: s.name.trim(),
                ip: s.ip.trim(),
                port: 1400,
            }));
        if (validSonos.length === 0 && !plexUrl.trim()) {
            setError("Add at least one Sonos speaker IP or your local Plex Media Server URL.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "media_hub",
            name: "Whole-Home Media",
            enabled: true,
            config: {
                sonos_speakers: validSonos,
                plex_url: plexUrl.trim() || undefined,
                plex_token: plexToken.trim() || undefined,
                pause_on_doorbell: pauseOnDoorbell,
            },
        });
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-3">
            <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3 text-xs text-[var(--text-secondary)]">
                Direct local <strong>Sonos UPnP/SOAP</strong> playback &amp; volume control plus live{" "}
                <strong>Plex Media Server</strong> Now Playing sessions. Zero cloud accounts required.
            </div>
            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                        Sonos Speakers (Local IP · Port 1400)
                    </span>
                    <button
                        type="button"
                        onClick={() =>
                            setSonos((prev) => [
                                ...prev,
                                { id: `sonos-${prev.length + 1}`, name: "", ip: "" },
                            ])
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)]"
                    >
                        <Plus className="h-3 w-3" /> Add Speaker
                    </button>
                </div>
                {sonos.map((sp, idx) => (
                    <div key={sp.id} className="grid grid-cols-12 gap-1.5">
                        <input
                            value={sp.name}
                            onChange={(e) =>
                                setSonos((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)),
                                )
                            }
                            placeholder="Living Room Beam"
                            className="col-span-6 h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                        />
                        <input
                            value={sp.ip}
                            onChange={(e) =>
                                setSonos((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, ip: e.target.value } : x)),
                                )
                            }
                            placeholder="192.168.1.85"
                            className="col-span-5 h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                        />
                        <button
                            type="button"
                            aria-label="Remove speaker"
                            onClick={() => setSonos((prev) => prev.filter((_, i) => i !== idx))}
                            className="col-span-1 flex h-9 items-center justify-center text-[var(--text-muted)] hover:text-[var(--status-err)]"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    </div>
                ))}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Plex Server URL (optional)
                    </label>
                    <input
                        value={plexUrl}
                        onChange={(e) => setPlexUrl(e.target.value)}
                        placeholder="http://192.168.1.20:32400"
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        X-Plex-Token (optional)
                    </label>
                    <input
                        type="password"
                        value={plexToken}
                        onChange={(e) => setPlexToken(e.target.value)}
                        placeholder="••••••••"
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                    />
                </div>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2.5">
                <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                        Pause on Doorbell Ring
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                        Automatically pause speakers when your doorbell rings.
                    </div>
                </div>
                <IosSwitch
                    size="sm"
                    checked={pauseOnDoorbell}
                    onChange={setPauseOnDoorbell}
                    ariaLabel="Pause media on doorbell"
                />
            </div>
            {error && <div className="text-xs text-[var(--status-err)]">{error}</div>}
            <Button type="submit" variant="primary" disabled={createMut.isPending} className="w-full">
                <Music2 className="h-4 w-4" />
                {createMut.isPending ? "Connecting Media…" : "Connect Whole-Home Media"}
            </Button>
        </form>
    );
}

// ── 3. Setup Card: Smart Locks & Garage Doors ────────────────────────────────

export function LocksGarageSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
    const [entries, setEntries] = useState<
        Array<{
            id: string;
            name: string;
            kind: "lock" | "garage_door";
            backend: "ratgdo" | "opengarage" | "http_rest" | "webhook";
            base_url: string;
            api_token: string;
            auto_lock_seconds: string;
        }>
    >([
        {
            id: "garage-1",
            name: "Main Garage Door",
            kind: "garage_door",
            backend: "ratgdo",
            base_url: "",
            api_token: "",
            auto_lock_seconds: "300",
        },
    ]);
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setError(null);
            toast.ok("Connected Smart Locks & Garage Doors");
            onConnected();
        },
        onError: (err) => setError(err instanceof Error ? err.message : "Failed to connect Locks & Garage"),
    });

    if (instance) {
        return (
            <ConnectedMiniBanner
                instance={instance}
                resourceCount={resourceCount}
                onRestart={onRestart}
                onDelete={onDelete}
                restarting={restarting}
                deleting={deleting}
            />
        );
    }

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        const valid = entries
            .filter((x) => x.name.trim() && x.base_url.trim())
            .map((x) => ({
                id: x.id,
                name: x.name.trim(),
                kind: x.kind,
                backend: x.backend,
                base_url: x.base_url.trim(),
                api_token: x.api_token.trim() || undefined,
                auto_lock_seconds: Math.max(0, Number(x.auto_lock_seconds) || 0),
            }));
        if (valid.length === 0) {
            setError("Add at least one Smart Lock or Garage Door with a name and local URL.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "locks_garage",
            name: "Locks & Garage Doors",
            enabled: true,
            config: { entries: valid },
        });
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-3">
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-[var(--text-secondary)]">
                Connect local <strong>Ratgdo</strong>, <strong>OpenGarage</strong>, or REST smart locks.
                Unlock and Open actions always enforce server-side confirmation tokens and Policy Firewall
                checks.
            </div>
            <div className="space-y-2.5">
                {entries.map((entry, idx) => (
                    <div
                        key={entry.id}
                        className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3"
                    >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <input
                                value={entry.name}
                                onChange={(e) =>
                                    setEntries((prev) =>
                                        prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)),
                                    )
                                }
                                placeholder="Front Door Lock / Garage"
                                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                            />
                            <select
                                value={entry.kind}
                                onChange={(e) =>
                                    setEntries((prev) =>
                                        prev.map((x, i) =>
                                            i === idx
                                                ? { ...x, kind: e.target.value as "lock" | "garage_door" }
                                                : x,
                                        ),
                                    )
                                }
                                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs"
                            >
                                <option value="garage_door">Garage Door</option>
                                <option value="lock">Smart Lock</option>
                            </select>
                            <select
                                value={entry.backend}
                                onChange={(e) =>
                                    setEntries((prev) =>
                                        prev.map((x, i) =>
                                            i === idx
                                                ? {
                                                      ...x,
                                                      backend: e.target.value as
                                                          | "ratgdo"
                                                          | "opengarage"
                                                          | "http_rest"
                                                          | "webhook",
                                                  }
                                                : x,
                                        ),
                                    )
                                }
                                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs"
                            >
                                <option value="ratgdo">Ratgdo (Local ESPHome)</option>
                                <option value="opengarage">OpenGarage</option>
                                <option value="http_rest">Local REST Bridge</option>
                                <option value="webhook">Webhook</option>
                            </select>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                            <input
                                value={entry.base_url}
                                onChange={(e) =>
                                    setEntries((prev) =>
                                        prev.map((x, i) =>
                                            i === idx ? { ...x, base_url: e.target.value } : x,
                                        ),
                                    )
                                }
                                placeholder="http://192.168.1.92"
                                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs sm:col-span-6"
                            />
                            <input
                                type="password"
                                value={entry.api_token}
                                onChange={(e) =>
                                    setEntries((prev) =>
                                        prev.map((x, i) =>
                                            i === idx ? { ...x, api_token: e.target.value } : x,
                                        ),
                                    )
                                }
                                placeholder="Device key / token (optional)"
                                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs sm:col-span-4"
                            />
                            <input
                                type="number"
                                min={0}
                                value={entry.auto_lock_seconds}
                                onChange={(e) =>
                                    setEntries((prev) =>
                                        prev.map((x, i) =>
                                            i === idx ? { ...x, auto_lock_seconds: e.target.value } : x,
                                        ),
                                    )
                                }
                                title="Auto-lock seconds (0 = off)"
                                placeholder="300s"
                                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-xs sm:col-span-2"
                            />
                        </div>
                    </div>
                ))}
                <button
                    type="button"
                    onClick={() =>
                        setEntries((prev) => [
                            ...prev,
                            {
                                id: `access-${prev.length + 1}`,
                                name: "",
                                kind: "lock",
                                backend: "http_rest",
                                base_url: "",
                                api_token: "",
                                auto_lock_seconds: "180",
                            },
                        ])
                    }
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--accent)]"
                >
                    <Plus className="h-3.5 w-3.5" /> Add Another Lock / Garage
                </button>
            </div>
            {error && <div className="text-xs text-[var(--status-err)]">{error}</div>}
            <Button type="submit" variant="primary" disabled={createMut.isPending} className="w-full">
                <KeyRound className="h-4 w-4" />
                {createMut.isPending ? "Connecting…" : "Connect Locks & Garage"}
            </Button>
        </form>
    );
}

// ── 4. Setup Card: EV / Connected Vehicle ────────────────────────────────────

export function EvVehicleSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
    const [backend, setBackend] = useState<"tessie" | "tesla_fleet" | "custom_rest">("tessie");
    const [name, setName] = useState("Family EV");
    const [vin, setVin] = useState("");
    const [apiToken, setApiToken] = useState("");
    const [baseUrl, setBaseUrl] = useState("");
    const [offPeakStart, setOffPeakStart] = useState("23:00");
    const [offPeakEnd, setOffPeakEnd] = useState("06:00");
    const [chargeLimit, setChargeLimit] = useState("80");
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setError(null);
            toast.ok(`Connected EV "${name.trim() || "Family EV"}"`);
            onConnected();
        },
        onError: (err) => setError(err instanceof Error ? err.message : "Failed to connect EV"),
    });

    if (instance) {
        return (
            <ConnectedMiniBanner
                instance={instance}
                resourceCount={resourceCount}
                onRestart={onRestart}
                onDelete={onDelete}
                restarting={restarting}
                deleting={deleting}
            />
        );
    }

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!vin.trim()) {
            setError("Enter your vehicle VIN.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "ev_vehicle",
            name: name.trim() || "Family EV",
            enabled: true,
            config: {
                backend,
                name: name.trim() || "Family EV",
                vin: vin.trim().toUpperCase(),
                api_token: apiToken.trim(),
                base_url: baseUrl.trim(),
                off_peak_start_hhmm: offPeakStart,
                off_peak_end_hhmm: offPeakEnd,
                default_charge_limit_pct: Math.min(100, Math.max(50, Number(chargeLimit) || 80)),
            },
        });
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-3">
            <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3 text-xs text-[var(--text-secondary)]">
                Track battery SoC %, range, charging kW, and trigger 1-tap{" "}
                <strong>Cabin Pre-Conditioning</strong> or <strong>Off-Peak Charging</strong> from your phone.
            </div>
            <div className="grid grid-cols-3 gap-1.5">
                {(
                    [
                        { id: "tessie", label: "Tessie" },
                        { id: "tesla_fleet", label: "Tesla Fleet" },
                        { id: "custom_rest", label: "Custom REST" },
                    ] as const
                ).map((b) => (
                    <button
                        key={b.id}
                        type="button"
                        onClick={() => setBackend(b.id)}
                        className={`cursor-pointer rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                            backend === b.id
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                        }`}
                    >
                        {b.label}
                    </button>
                ))}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Vehicle Name
                    </label>
                    <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Model Y"
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        VIN
                    </label>
                    <input
                        value={vin}
                        onChange={(e) => setVin(e.target.value)}
                        placeholder="5YJYGDEE..."
                        required
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs uppercase"
                    />
                </div>
            </div>
            <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                    API Access Token
                </label>
                <input
                    type="password"
                    value={apiToken}
                    onChange={(e) => setApiToken(e.target.value)}
                    placeholder="Bearer token from Tessie / Tesla Fleet"
                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs"
                />
            </div>
            {backend === "custom_rest" && (
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Custom Telemetry Base URL
                    </label>
                    <input
                        value={baseUrl}
                        onChange={(e) => setBaseUrl(e.target.value)}
                        placeholder="http://192.168.1.50:4000"
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs"
                    />
                </div>
            )}
            <div className="grid grid-cols-3 gap-2">
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Off-Peak Start
                    </label>
                    <input
                        type="time"
                        value={offPeakStart}
                        onChange={(e) => setOffPeakStart(e.target.value)}
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-xs"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Off-Peak End
                    </label>
                    <input
                        type="time"
                        value={offPeakEnd}
                        onChange={(e) => setOffPeakEnd(e.target.value)}
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-xs"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                        Target Limit %
                    </label>
                    <input
                        type="number"
                        min={50}
                        max={100}
                        value={chargeLimit}
                        onChange={(e) => setChargeLimit(e.target.value)}
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-xs"
                    />
                </div>
            </div>
            {error && <div className="text-xs text-[var(--status-err)]">{error}</div>}
            <Button type="submit" variant="primary" disabled={createMut.isPending} className="w-full">
                <Car className="h-4 w-4" />
                {createMut.isPending ? "Connecting Vehicle…" : "Connect EV"}
            </Button>
        </form>
    );
}

// ── 5. Tactile Mobile Control Cards ──────────────────────────────────────────

export function LockControlCard({ resource, onRefresh }: { resource: Resource; onRefresh: () => void }) {
    const st = asState(resource);
    const isLocked = asBool(st.locked) ?? true;
    const battery = asNum(st.battery_pct);
    const autoLockSecs = asNum((resource.metadata as Record<string, unknown> | undefined)?.auto_lock_seconds);
    const [pendingConfirmToken, setPendingConfirmToken] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const runCmd = async (commandName: "lock.lock" | "lock.unlock", confirmationToken?: string) => {
        setBusy(true);
        try {
            await api.executeCommand({
                command_name: commandName,
                resource_id: resource.id,
                input: {},
                confirmation_token: confirmationToken,
            });
            setPendingConfirmToken(null);
            hapticTap("success");
            toast.ok(commandName === "lock.lock" ? `Locked ${resource.name}` : `Unlocked ${resource.name}`);
            onRefresh();
        } catch (err) {
            if (err instanceof SentinelApiError && err.confirmationToken) {
                setPendingConfirmToken(err.confirmationToken);
                hapticTap("medium");
            } else {
                hapticTap("error");
                toast.err(err instanceof Error ? err.message : "Lock command failed");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            className={`sentinel-surface-card space-y-3 rounded-[22px] border p-4 ${
                isLocked
                    ? "border-[var(--border-subtle)]"
                    : "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/35"
            }`}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                    <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                            isLocked
                                ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                        }`}
                    >
                        {isLocked ? <Lock className="h-5 w-5" /> : <Unlock className="h-5 w-5" />}
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                            <span
                                className={
                                    isLocked
                                        ? "font-semibold text-[var(--status-ok)]"
                                        : "font-semibold text-[var(--status-warn)]"
                                }
                            >
                                {isLocked ? "Locked" : "Unlocked"}
                            </span>
                            {battery !== null && (
                                <span className="inline-flex items-center gap-0.5 font-mono">
                                    · <Battery className="h-3 w-3" /> {Math.round(battery)}%
                                </span>
                            )}
                            {autoLockSecs !== null && autoLockSecs > 0 && (
                                <span>· Auto-lock {Math.round(autoLockSecs / 60)}m</span>
                            )}
                        </div>
                    </div>
                </div>
                <Badge tone={isLocked ? "ok" : "warn"}>{isLocked ? "Secured" : "Open"}</Badge>
            </div>

            {pendingConfirmToken ? (
                <div className="space-y-2 rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-warn)]">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        Confirm unlock for {resource.name}?
                    </div>
                    <div className="flex gap-2">
                        <HapticTapButton
                            disabled={busy}
                            onClick={() => void runCmd("lock.unlock", pendingConfirmToken)}
                            className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--status-warn)] text-xs font-bold text-[var(--accent-fg)] shadow-sm"
                        >
                            <Unlock className="h-3.5 w-3.5" /> Confirm Unlock
                        </HapticTapButton>
                        <Button size="sm" variant="ghost" onClick={() => setPendingConfirmToken(null)}>
                            Cancel
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-2">
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("lock.lock")}
                        className={`flex h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-bold transition ${
                            isLocked
                                ? "border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "bg-[var(--status-ok)] text-[var(--accent-fg)] shadow-sm"
                        }`}
                    >
                        <Lock className="h-3.5 w-3.5" /> Lock
                    </HapticTapButton>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("lock.unlock")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                        <Unlock className="h-3.5 w-3.5" /> Unlock
                    </HapticTapButton>
                </div>
            )}
        </div>
    );
}

export function GarageDoorControlCard({
    resource,
    onRefresh,
}: {
    resource: Resource;
    onRefresh: () => void;
}) {
    const st = asState(resource);
    const doorState = asStr(st.door_state) ?? (asBool(st.is_open) ? "open" : "closed");
    const isOpen = asBool(st.is_open) ?? doorState.toLowerCase().includes("open");
    const obstruction = asBool(st.obstruction) ?? false;
    const [pendingConfirmToken, setPendingConfirmToken] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const runCmd = async (
        commandName: "garage.open" | "garage.close" | "garage.stop",
        confirmationToken?: string,
    ) => {
        setBusy(true);
        try {
            await api.executeCommand({
                command_name: commandName,
                resource_id: resource.id,
                input: {},
                confirmation_token: confirmationToken,
            });
            setPendingConfirmToken(null);
            hapticTap("success");
            toast.ok(`Sent ${commandName.replace("garage.", "")} to ${resource.name}`);
            onRefresh();
        } catch (err) {
            if (err instanceof SentinelApiError && err.confirmationToken) {
                setPendingConfirmToken(err.confirmationToken);
                hapticTap("medium");
            } else {
                hapticTap("error");
                toast.err(err instanceof Error ? err.message : "Garage command failed");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            className={`sentinel-surface-card space-y-3 rounded-[22px] border p-4 ${
                obstruction
                    ? "border-[var(--status-err)]/50 bg-[var(--status-err-bg)]/45"
                    : isOpen
                      ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/35"
                      : "border-[var(--border-subtle)]"
            }`}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                    <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                            isOpen
                                ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                        }`}
                    >
                        <Warehouse className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="mt-0.5 text-[12px] capitalize text-[var(--text-muted)]">
                            Status:{" "}
                            <span className="font-semibold text-[var(--text-primary)]">{doorState}</span>
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-1.5">
                    {obstruction && <Badge tone="err">Obstruction</Badge>}
                    <Badge tone={isOpen ? "warn" : "ok"}>{isOpen ? "Open" : "Closed"}</Badge>
                </div>
            </div>

            {pendingConfirmToken ? (
                <div className="space-y-2 rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-warn)]">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        Confirm opening {resource.name}?
                    </div>
                    <div className="flex gap-2">
                        <HapticTapButton
                            disabled={busy}
                            onClick={() => void runCmd("garage.open", pendingConfirmToken)}
                            className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--status-warn)] text-xs font-bold text-[var(--accent-fg)]"
                        >
                            Confirm Open
                        </HapticTapButton>
                        <Button size="sm" variant="ghost" onClick={() => setPendingConfirmToken(null)}>
                            Cancel
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-3 gap-2">
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("garage.close")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-xs font-bold text-[var(--status-ok)]"
                    >
                        Close
                    </HapticTapButton>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("garage.stop")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                        <Square className="h-3 w-3" /> Stop
                    </HapticTapButton>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("garage.open")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] text-xs font-semibold text-[var(--status-warn)]"
                    >
                        Open
                    </HapticTapButton>
                </div>
            )}
        </div>
    );
}

export function MediaPlayerControlCard({
    resource,
    busy,
    onCommand,
}: {
    resource: Resource;
    busy: boolean;
    onCommand: (commandName: string, input: Record<string, unknown>) => void;
}) {
    const st = asState(resource);
    const playback = asStr(st.playback_state) ?? "idle";
    const isPlaying = playback.toLowerCase() === "playing";
    const title = asStr(st.track_title) ?? "Nothing playing";
    const artist = asStr(st.artist);
    const volume = Math.round(asNum(st.volume) ?? 25);
    const muted = asBool(st.muted) ?? false;

    return (
        <div className="sentinel-surface-card space-y-3 rounded-[22px] border border-[var(--border-subtle)] p-4">
            <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                    <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                            isPlaying
                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        <Music2 className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="truncate text-[12px] text-[var(--text-secondary)]">
                            {title}
                            {artist ? ` · ${artist}` : ""}
                        </div>
                    </div>
                </div>
                <Badge tone={isPlaying ? "ok" : "neutral"}>{playback}</Badge>
            </div>

            <div className="grid grid-cols-4 gap-2">
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand("media.previous", {})}
                    className="flex h-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    ariaLabel="Previous track"
                >
                    <SkipBack className="h-4 w-4" />
                </HapticTapButton>
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand(isPlaying ? "media.pause" : "media.play", {})}
                    className="col-span-2 flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] text-xs font-bold text-[var(--accent-fg)] shadow-sm"
                >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    {isPlaying ? "Pause" : "Play"}
                </HapticTapButton>
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand("media.next", {})}
                    className="flex h-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    ariaLabel="Next track"
                >
                    <SkipForward className="h-4 w-4" />
                </HapticTapButton>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-2xl bg-[var(--bg-subtle)]/75 px-3 py-2">
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand("media.set_mute", { muted: !muted })}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-primary)]"
                    ariaLabel={muted ? "Unmute" : "Mute"}
                >
                    {muted ? (
                        <VolumeX className="h-4 w-4 text-[var(--status-err)]" />
                    ) : (
                        <Volume2 className="h-4 w-4" />
                    )}
                </HapticTapButton>
                <div className="flex items-center gap-2">
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => onCommand("media.set_volume", { volume: Math.max(0, volume - 5) })}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        ariaLabel="Volume down"
                    >
                        <Minus className="h-3.5 w-3.5" />
                    </HapticTapButton>
                    <span className="min-w-[40px] text-center font-mono text-xs font-bold text-[var(--text-primary)]">
                        {volume}%
                    </span>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => onCommand("media.set_volume", { volume: Math.min(100, volume + 5) })}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        ariaLabel="Volume up"
                    >
                        <Plus className="h-3.5 w-3.5" />
                    </HapticTapButton>
                </div>
            </div>
        </div>
    );
}

export function EvVehicleControlCard({
    resource,
    busy,
    onCommand,
}: {
    resource: Resource;
    busy: boolean;
    onCommand: (commandName: string, input: Record<string, unknown>) => void;
}) {
    const st = asState(resource);
    const soc = Math.round(asNum(st.battery_pct) ?? 0);
    const rangeMiles = asNum(st.range_miles);
    const isCharging = asBool(st.is_charging) ?? false;
    const chargingState = asStr(st.charging_state) ?? (isCharging ? "Charging" : "Idle");
    const chargerKw = asNum(st.charger_kw);
    const chargeLimit = Math.round(asNum(st.charge_limit_pct) ?? 80);
    const climateOn = asBool(st.climate_on) ?? false;
    const insideTemp = asNum(st.inside_temp_f);
    const locked = asBool(st.locked) ?? true;
    const offPeakStart = asStr(st.off_peak_start_hhmm);
    const offPeakEnd = asStr(st.off_peak_end_hhmm);

    return (
        <div className="sentinel-surface-card space-y-3.5 rounded-[22px] border border-[var(--border-subtle)] p-4">
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Car className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                            <span>{chargingState}</span>
                            {chargerKw !== null && chargerKw > 0 && (
                                <span className="font-mono text-[var(--status-ok)]">
                                    · {chargerKw.toFixed(1)} kW
                                </span>
                            )}
                            {insideTemp !== null && <span>· Cabin {Math.round(insideTemp)}°F</span>}
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-1.5">
                    {locked ? <Badge tone="ok">Locked</Badge> : <Badge tone="warn">Unlocked</Badge>}
                </div>
            </div>

            {/* Battery SoC Progress */}
            <div className="space-y-1.5">
                <div className="flex items-baseline justify-between text-xs">
                    <span className="font-mono text-lg font-bold text-[var(--text-primary)]">
                        {soc}%
                        {rangeMiles !== null && (
                            <span className="ml-1.5 text-xs font-normal text-[var(--text-muted)]">
                                ({Math.round(rangeMiles)} mi)
                            </span>
                        )}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        Limit {chargeLimit}%
                        {offPeakStart && offPeakEnd ? ` · Off-Peak ${offPeakStart}–${offPeakEnd}` : ""}
                    </span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                    <div
                        className={`h-full rounded-full transition-all ${
                            isCharging ? "bg-emerald-400" : soc <= 20 ? "bg-amber-400" : "bg-[var(--accent)]"
                        }`}
                        style={{ width: `${Math.min(100, Math.max(4, soc))}%` }}
                    />
                </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
                <HapticTapButton
                    disabled={busy}
                    onClick={() =>
                        onCommand(climateOn ? "vehicle.climate_stop" : "vehicle.climate_start", {})
                    }
                    className={`flex h-10 items-center justify-center gap-1 rounded-xl text-xs font-bold transition ${
                        climateOn
                            ? "bg-orange-500 text-white"
                            : "border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    }`}
                >
                    <Flame className="h-3.5 w-3.5" />
                    {climateOn ? "Stop AC" : "Pre-Heat"}
                </HapticTapButton>
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand(isCharging ? "vehicle.charge_stop" : "vehicle.charge_start", {})}
                    className={`flex h-10 items-center justify-center gap-1 rounded-xl text-xs font-bold transition ${
                        isCharging
                            ? "bg-emerald-500 text-white"
                            : "border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    }`}
                >
                    <Zap className="h-3.5 w-3.5" />
                    {isCharging ? "Stop Chg" : "Charge"}
                </HapticTapButton>
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand("vehicle.lock", {})}
                    className="flex h-10 items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-primary)]"
                >
                    <Lock className="h-3.5 w-3.5" /> Lock
                </HapticTapButton>
            </div>

            <div className="grid grid-cols-4 gap-1.5 rounded-xl bg-[var(--bg-subtle)]/70 p-1">
                {[70, 80, 90, 100].map((pct) => (
                    <button
                        key={pct}
                        type="button"
                        disabled={busy}
                        onClick={() => onCommand("vehicle.set_charge_limit", { percent: pct })}
                        className={`h-8 cursor-pointer rounded-lg font-mono text-[11.5px] font-semibold transition ${
                            chargeLimit === pct
                                ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {pct}%
                    </button>
                ))}
            </div>
        </div>
    );
}

export function SafetySensorCard({ resource }: { resource: Resource }) {
    const st = asState(resource);
    const isLeak =
        resource.capabilities.some((c) => (c.kind as string) === "leak_sensing") ||
        typeof st.water_detected === "boolean" ||
        typeof st.leak === "boolean";
    const leakDetected = asBool(st.water_detected) ?? asBool(st.leak) ?? false;
    const contactOpen = asBool(st.contact_open) ?? asBool(st.contact) === false;
    const battery = asNum(st.battery_pct) ?? asNum(st.battery);

    const alertActive = isLeak ? leakDetected : contactOpen;

    return (
        <div
            className={`sentinel-surface-card flex items-center justify-between gap-3 rounded-[20px] border p-3.5 ${
                alertActive
                    ? isLeak
                        ? "border-[var(--status-err)]/60 bg-[var(--status-err-bg)]/50"
                        : "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/45"
                    : "border-[var(--border-subtle)]"
            }`}
        >
            <div className="flex min-w-0 items-center gap-3">
                <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                        alertActive
                            ? isLeak
                                ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                            : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                    }`}
                >
                    {isLeak ? (
                        <Droplets className="h-5 w-5" />
                    ) : contactOpen ? (
                        <DoorOpen className="h-5 w-5" />
                    ) : (
                        <DoorClosed className="h-5 w-5" />
                    )}
                </div>
                <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                        {resource.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                        {isLeak ? (
                            leakDetected ? (
                                <span className="inline-flex items-center gap-1 font-bold text-[var(--status-err)]">
                                    <AlertTriangle className="h-3 w-3" /> Water Leak Detected!
                                </span>
                            ) : (
                                <span className="inline-flex items-center gap-1 text-[var(--status-ok)]">
                                    <ShieldCheck className="h-3 w-3" /> Dry
                                </span>
                            )
                        ) : (
                            <span
                                className={
                                    contactOpen
                                        ? "font-semibold text-[var(--status-warn)]"
                                        : "text-[var(--status-ok)]"
                                }
                            >
                                {contactOpen ? "Open" : "Closed"}
                            </span>
                        )}
                        {battery !== null && <span className="font-mono">· {Math.round(battery)}%</span>}
                    </div>
                </div>
            </div>
            <Badge tone={alertActive ? (isLeak ? "err" : "warn") : "ok"}>
                {isLeak ? (leakDetected ? "LEAK" : "DRY") : contactOpen ? "OPEN" : "CLOSED"}
            </Badge>
        </div>
    );
}
