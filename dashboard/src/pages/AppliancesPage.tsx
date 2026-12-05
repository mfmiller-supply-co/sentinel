import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    Battery,
    ChevronDown,
    ChevronRight,
    Clock,
    Droplets,
    ExternalLink,
    Fan,
    Home,
    Minus,
    Moon,
    Pause,
    Play,
    Plug,
    PlugZap,
    Plus,
    RefreshCw,
    RotateCw,
    Square,
    Timer,
    Trash2,
    UserCheck,
    Volume2,
    WashingMachine,
    Zap,
} from "lucide-react";
import { api, sentinelQueries, type IntegrationInstance, type Resource } from "../api/client";
import {
    AssignedMembersPills,
    DeviceAssignmentModal,
    readAssignedUserIds,
} from "../components/DeviceAssignmentEditor";
import { DeviceSchedulePanel } from "../components/DeviceSchedulePanel";
import { Badge, Button, IosSwitch, ModalDialog, StatusDot } from "../components/ui";
import { toast } from "../store/toastStore";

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
    return typeof v === "string" && v.length > 0 ? v : null;
}

function formatDuration(secs: number): string {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    return `${Math.max(1, m)}m`;
}

function providerStatusTone(inst: IntegrationInstance): "ok" | "warn" | "err" | "muted" {
    if (!inst.enabled) return "muted";
    const status = String(inst.status ?? "").toLowerCase();
    if (status === "connected" || status === "healthy" || status === "active") return "ok";
    if (status === "degraded" || status === "connecting" || status === "syncing") return "warn";
    if (inst.last_error) return "err";
    return "ok";
}

function isRunningState(opState: string): boolean {
    const lower = opState.toLowerCase();
    return (
        lower.includes("run") ||
        lower.includes("wash") ||
        lower.includes("dry") ||
        lower.includes("spin") ||
        lower.includes("rinse") ||
        lower.includes("heat")
    );
}

interface ConnectedCardHeaderProps {
    instance: IntegrationInstance;
    resourceCount: number;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}

function ConnectedIntegrationBanner({
    instance,
    resourceCount,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: ConnectedCardHeaderProps) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const tone = providerStatusTone(instance);

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                    <StatusDot tone={tone} />
                    <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {instance.name}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                            {resourceCount} {resourceCount === 1 ? "device" : "devices"} synced
                        </div>
                    </div>
                </div>
                <Badge tone={tone === "ok" ? "ok" : tone === "err" ? "err" : "warn"}>
                    {instance.enabled ? String(instance.status || "active") : "paused"}
                </Badge>
            </div>

            {instance.last_error && (
                <div className="flex items-start gap-2 rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-[11.5px] text-[var(--status-err)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="break-words">{instance.last_error}</span>
                </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={restarting}
                    onClick={() => onRestart(instance.id)}
                >
                    <RotateCw className={`h-3.5 w-3.5 ${restarting ? "animate-spin" : ""}`} />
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
                            Confirm Remove
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                            Cancel
                        </Button>
                    </div>
                ) : (
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDelete(true)}
                        className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                    >
                        <Trash2 className="h-3.5 w-3.5" />
                        Disconnect
                    </Button>
                )}
            </div>
        </div>
    );
}

// ── Setup Card: LG ThinQ ──────────────────────────────────────────────────────

function LgThinQSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}) {
    const [patToken, setPatToken] = useState("");
    const [country, setCountry] = useState("US");
    const [region, setRegion] = useState("aic");
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setPatToken("");
            setError(null);
            onConnected();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "Failed to connect LG ThinQ");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!patToken.trim()) {
            setError("Paste your LG ThinQ Personal Access Token first.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "lg_thinq",
            name: "LG ThinQ Appliances",
            enabled: true,
            config: {
                pat_token: patToken.trim(),
                country: country.trim().toUpperCase() || "US",
                region,
            },
        });
    };

    return (
        <div className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div>
                <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                            <WashingMachine className="h-5 w-5" />
                        </div>
                        <div>
                            <h3 className="text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                LG ThinQ
                            </h3>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                Washer, dryer, fridge &amp; range · Official PAT
                            </p>
                        </div>
                    </div>
                    <Badge tone={instance ? "ok" : "accent"}>{instance ? "Connected" : "~30 sec"}</Badge>
                </div>

                {instance ? (
                    <div className="mt-4">
                        <ConnectedIntegrationBanner
                            instance={instance}
                            resourceCount={resourceCount}
                            onRestart={onRestart}
                            onDelete={onDelete}
                            restarting={restarting}
                            deleting={deleting}
                        />
                    </div>
                ) : (
                    <>
                        <ol className="mt-3.5 space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                            <li>
                                1. Open{" "}
                                <a
                                    href="https://connect-pat.lgthinq.com"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 font-semibold text-[var(--accent)] hover:underline"
                                >
                                    connect-pat.lgthinq.com
                                    <ExternalLink className="h-3 w-3" />
                                </a>{" "}
                                and sign in with your LG ThinQ account.
                            </li>
                            <li>
                                2. Click <strong>Add New Token</strong>, enable all device permissions, and
                                copy it.
                            </li>
                            <li>
                                3. Paste the token below — Sentinel discovers all LG appliances immediately.
                            </li>
                        </ol>

                        <form onSubmit={handleSubmit} className="mt-3.5 space-y-2.5">
                            <div>
                                <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                    Personal Access Token (PAT)
                                </label>
                                <input
                                    type="password"
                                    value={patToken}
                                    onChange={(e) => setPatToken(e.target.value)}
                                    placeholder="thinqpat_..."
                                    autoComplete="off"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                                <div>
                                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                        Country
                                    </label>
                                    <input
                                        type="text"
                                        value={country}
                                        onChange={(e) => setCountry(e.target.value)}
                                        maxLength={2}
                                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] uppercase text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                        Region
                                    </label>
                                    <select
                                        value={region}
                                        onChange={(e) => setRegion(e.target.value)}
                                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                    >
                                        <option value="aic">Americas (aic)</option>
                                        <option value="eic">Europe (eic)</option>
                                        <option value="kic">Korea (kic)</option>
                                    </select>
                                </div>
                            </div>

                            {error && (
                                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-[11.5px] text-[var(--status-err)]">
                                    {error}
                                </div>
                            )}

                            <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                disabled={createMut.isPending}
                                className="w-full"
                            >
                                {createMut.isPending ? "Connecting..." : "Connect LG ThinQ"}
                            </Button>
                        </form>
                    </>
                )}
            </div>
        </div>
    );
}

// ── Setup Card: Bosch Home Connect ────────────────────────────────────────────

function BoschHomeConnectSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}) {
    const [accessToken, setAccessToken] = useState("");
    const [showRefresh, setShowRefresh] = useState(false);
    const [refreshToken, setRefreshToken] = useState("");
    const [clientId, setClientId] = useState("");
    const [clientSecret, setClientSecret] = useState("");
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setAccessToken("");
            setRefreshToken("");
            setError(null);
            onConnected();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "Failed to connect Bosch Home Connect");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        const hasAccess = accessToken.trim().length > 0;
        const hasRefresh = refreshToken.trim().length > 0 && clientId.trim().length > 0;
        if (!hasAccess && !hasRefresh) {
            setError("Paste a Home Connect OAuth2 Access Token (or Refresh Token + Client ID).");
            return;
        }
        setError(null);
        const config: Record<string, unknown> = {
            access_token: accessToken.trim(),
            base_url: "https://api.home-connect.com",
        };
        if (refreshToken.trim()) config.refresh_token = refreshToken.trim();
        if (clientId.trim()) config.client_id = clientId.trim();
        if (clientSecret.trim()) config.client_secret = clientSecret.trim();

        createMut.mutate({
            provider_key: "bosch_home_connect",
            name: "Bosch Dishwasher (Home Connect)",
            enabled: true,
            config,
        });
    };

    return (
        <div className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div>
                <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                            <Timer className="h-5 w-5" />
                        </div>
                        <div>
                            <h3 className="text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                Bosch Home Connect
                            </h3>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                Dishwasher cycle progress, door &amp; real-time SSE
                            </p>
                        </div>
                    </div>
                    <Badge tone={instance ? "ok" : "neutral"}>{instance ? "Connected" : "OAuth2"}</Badge>
                </div>

                {instance ? (
                    <div className="mt-4">
                        <ConnectedIntegrationBanner
                            instance={instance}
                            resourceCount={resourceCount}
                            onRestart={onRestart}
                            onDelete={onDelete}
                            restarting={restarting}
                            deleting={deleting}
                        />
                    </div>
                ) : (
                    <>
                        <ol className="mt-3.5 space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                            <li>
                                1. Sign in at{" "}
                                <a
                                    href="https://developer.home-connect.com"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 font-semibold text-[var(--accent)] hover:underline"
                                >
                                    developer.home-connect.com
                                    <ExternalLink className="h-3 w-3" />
                                </a>{" "}
                                with your Home Connect app email.
                            </li>
                            <li>
                                2. Register an Application (OAuth Flow: <strong>Device Flow</strong> or{" "}
                                <strong>Authorization Code</strong>) and authorize your account.
                            </li>
                            <li>
                                3. Paste the OAuth token below (add Refresh Token + Client ID for automatic
                                renewal).
                            </li>
                        </ol>

                        <form onSubmit={handleSubmit} className="mt-3.5 space-y-2.5">
                            <div>
                                <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                    OAuth2 Access Token
                                </label>
                                <input
                                    type="password"
                                    value={accessToken}
                                    onChange={(e) => setAccessToken(e.target.value)}
                                    placeholder="eyJhbGciOi..."
                                    autoComplete="off"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>

                            <button
                                type="button"
                                onClick={() => setShowRefresh((v) => !v)}
                                className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                {showRefresh ? (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                ) : (
                                    <ChevronRight className="h-3.5 w-3.5" />
                                )}
                                Auto-refresh credentials (recommended)
                            </button>

                            {showRefresh && (
                                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-2.5">
                                    <input
                                        type="password"
                                        value={refreshToken}
                                        onChange={(e) => setRefreshToken(e.target.value)}
                                        placeholder="OAuth2 Refresh Token"
                                        autoComplete="off"
                                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                    />
                                    <input
                                        type="text"
                                        value={clientId}
                                        onChange={(e) => setClientId(e.target.value)}
                                        placeholder="Home Connect Client ID"
                                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                    />
                                    <input
                                        type="password"
                                        value={clientSecret}
                                        onChange={(e) => setClientSecret(e.target.value)}
                                        placeholder="Client Secret (optional)"
                                        autoComplete="off"
                                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                    />
                                </div>
                            )}

                            {error && (
                                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-[11.5px] text-[var(--status-err)]">
                                    {error}
                                </div>
                            )}

                            <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                disabled={createMut.isPending}
                                className="w-full"
                            >
                                {createMut.isPending ? "Connecting..." : "Connect Bosch Dishwasher"}
                            </Button>
                        </form>
                    </>
                )}
            </div>
        </div>
    );
}

// ── Setup Card: Smart Life / Tuya ─────────────────────────────────────────────

function SmartLifeSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}) {
    const [accessId, setAccessId] = useState("");
    const [accessSecret, setAccessSecret] = useState("");
    const [region, setRegion] = useState("us");
    const [uid, setUid] = useState("");
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setAccessId("");
            setAccessSecret("");
            setUid("");
            setError(null);
            onConnected();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "Failed to connect Smart Life / Tuya");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!accessId.trim() || !accessSecret.trim()) {
            setError("Enter both your Tuya Access ID and Access Secret.");
            return;
        }
        setError(null);
        const config: Record<string, unknown> = {
            access_id: accessId.trim(),
            access_secret: accessSecret.trim(),
            region,
        };
        if (uid.trim()) config.uid = uid.trim();

        createMut.mutate({
            provider_key: "tuya_smart_life",
            name: "Smart Life Plugs",
            enabled: true,
            config,
        });
    };

    return (
        <div className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div>
                <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                            <PlugZap className="h-5 w-5" />
                        </div>
                        <div>
                            <h3 className="text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                Smart Life / Tuya
                            </h3>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                Smart plugs &amp; power meters · Bridges to Apple Home
                            </p>
                        </div>
                    </div>
                    <Badge tone={instance ? "ok" : "info"}>{instance ? "Connected" : "No Code Needed"}</Badge>
                </div>

                {instance ? (
                    <div className="mt-4">
                        <ConnectedIntegrationBanner
                            instance={instance}
                            resourceCount={resourceCount}
                            onRestart={onRestart}
                            onDelete={onDelete}
                            restarting={restarting}
                            deleting={deleting}
                        />
                    </div>
                ) : (
                    <>
                        <ol className="mt-3.5 space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                            <li>
                                1. Create a free Cloud Project at{" "}
                                <a
                                    href="https://iot.tuya.com"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 font-semibold text-[var(--accent)] hover:underline"
                                >
                                    iot.tuya.com
                                    <ExternalLink className="h-3 w-3" />
                                </a>{" "}
                                (<strong>Smart Home</strong> · US Data Center) with <em>IoT Core</em> enabled.
                            </li>
                            <li>
                                2. Open <strong>Devices → Link Tuya App Account</strong> and scan the QR code
                                inside your Smart Life phone app.
                            </li>
                            <li>
                                3. Copy <strong>Access ID</strong> &amp; <strong>Access Secret</strong> from
                                Overview — Sentinel bridges your plugs to Apple Home too.
                            </li>
                        </ol>

                        <form onSubmit={handleSubmit} className="mt-3.5 space-y-2.5">
                            <div>
                                <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                    Access ID (Client ID)
                                </label>
                                <input
                                    type="text"
                                    value={accessId}
                                    onChange={(e) => setAccessId(e.target.value)}
                                    placeholder="e.g. 9x7k..."
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>

                            <div>
                                <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                    Access Secret (Client Secret)
                                </label>
                                <input
                                    type="password"
                                    value={accessSecret}
                                    onChange={(e) => setAccessSecret(e.target.value)}
                                    placeholder="32-character secret"
                                    autoComplete="off"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>

                            <div className="flex items-center justify-between gap-2">
                                <select
                                    value={region}
                                    onChange={(e) => setRegion(e.target.value)}
                                    aria-label="Tuya Data Center"
                                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                >
                                    <option value="us">Western America (us)</option>
                                    <option value="us-east">Eastern America (us-east)</option>
                                    <option value="eu">Central Europe (eu)</option>
                                    <option value="eu-west">Western Europe (eu-west)</option>
                                    <option value="in">India (in)</option>
                                    <option value="cn">China (cn)</option>
                                </select>

                                <button
                                    type="button"
                                    onClick={() => setShowAdvanced((v) => !v)}
                                    className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                >
                                    {showAdvanced ? (
                                        <ChevronDown className="h-3.5 w-3.5" />
                                    ) : (
                                        <ChevronRight className="h-3.5 w-3.5" />
                                    )}
                                    UID (optional)
                                </button>
                            </div>

                            {showAdvanced && (
                                <input
                                    type="text"
                                    value={uid}
                                    onChange={(e) => setUid(e.target.value)}
                                    placeholder="App Account UID (optional — auto-discovered if blank)"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            )}

                            {error && (
                                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-[11.5px] text-[var(--status-err)]">
                                    {error}
                                </div>
                            )}

                            <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                disabled={createMut.isPending}
                                className="w-full"
                            >
                                {createMut.isPending ? "Connecting..." : "Connect Smart Life Plugs"}
                            </Button>
                        </form>
                    </>
                )}
            </div>
        </div>
    );
}

// ── Setup Card: Blueair Air Purifiers ────────────────────────────────────────

function BlueairSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}) {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [region, setRegion] = useState("us");
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setPassword("");
            setError(null);
            toast.ok("Connected Blueair");
            onConnected();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "Failed to connect Blueair");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!email.trim() || !password) {
            setError("Enter your Blueair email and password.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "blueair",
            name: "Blueair Air Purifiers",
            enabled: true,
            config: {
                email: email.trim(),
                password,
                region,
            },
        });
    };

    return (
        <div className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div>
                <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                            <Fan className="h-5 w-5" />
                        </div>
                        <div>
                            <h3 className="text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                Blueair
                            </h3>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                Air purifiers · speed, Auto/Night, PM2.5 &amp; filter
                            </p>
                        </div>
                    </div>
                    <Badge tone={instance ? "ok" : "accent"}>{instance ? "Connected" : "Sign in"}</Badge>
                </div>

                {instance ? (
                    <div className="mt-4">
                        <ConnectedIntegrationBanner
                            instance={instance}
                            resourceCount={resourceCount}
                            onRestart={onRestart}
                            onDelete={onDelete}
                            restarting={restarting}
                            deleting={deleting}
                        />
                    </div>
                ) : (
                    <form onSubmit={handleSubmit} className="mt-3.5 space-y-2.5">
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Email
                            </label>
                            <input
                                type="email"
                                autoComplete="username"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder="you@example.com"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            <div className="col-span-2">
                                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                    Password
                                </label>
                                <input
                                    type="password"
                                    autoComplete="current-password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder="Blueair app password"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                    Region
                                </label>
                                <select
                                    value={region}
                                    onChange={(e) => setRegion(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
                                >
                                    <option value="us">US</option>
                                    <option value="eu">EU</option>
                                    <option value="au">AU</option>
                                    <option value="cn">CN</option>
                                </select>
                            </div>
                        </div>

                        {error && (
                            <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                                {error}
                            </div>
                        )}

                        <Button type="submit" variant="primary" size="sm" disabled={createMut.isPending}>
                            {createMut.isPending ? "Signing in…" : "Connect Blueair"}
                        </Button>
                    </form>
                )}
            </div>
        </div>
    );
}

// ── Setup Card: Frigidaire Dehumidifiers & ACs ───────────────────────────────

function FrigidaireSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}) {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setPassword("");
            setError(null);
            toast.ok("Connected Frigidaire");
            onConnected();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "Failed to connect Frigidaire");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!email.trim() || !password) {
            setError("Enter your Frigidaire email and password.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "frigidaire",
            name: "Frigidaire Smart Appliances",
            enabled: true,
            config: {
                email: email.trim(),
                password,
                country_code: "US",
            },
        });
    };

    return (
        <div className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div>
                <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                            <Droplets className="h-5 w-5" />
                        </div>
                        <div>
                            <h3 className="text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                Frigidaire
                            </h3>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                Dehumidifiers &amp; ACs · humidity, temp &amp; bucket alerts
                            </p>
                        </div>
                    </div>
                    <Badge tone={instance ? "ok" : "accent"}>{instance ? "Connected" : "Sign in"}</Badge>
                </div>

                {instance ? (
                    <div className="mt-4">
                        <ConnectedIntegrationBanner
                            instance={instance}
                            resourceCount={resourceCount}
                            onRestart={onRestart}
                            onDelete={onDelete}
                            restarting={restarting}
                            deleting={deleting}
                        />
                    </div>
                ) : (
                    <form onSubmit={handleSubmit} className="mt-3.5 space-y-2.5">
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Email
                            </label>
                            <input
                                type="email"
                                autoComplete="username"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder="you@example.com"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Password
                            </label>
                            <input
                                type="password"
                                autoComplete="current-password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="Frigidaire app password"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>

                        {error && (
                            <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                                {error}
                            </div>
                        )}

                        <Button type="submit" variant="primary" size="sm" disabled={createMut.isPending}>
                            {createMut.isPending ? "Signing in…" : "Connect Frigidaire"}
                        </Button>
                    </form>
                )}
            </div>
        </div>
    );
}

// ── Setup Card: Home Assistant Universal Bridge ──────────────────────────────

function HomeAssistantSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}) {
    const [baseUrl, setBaseUrl] = useState("");
    const [accessToken, setAccessToken] = useState("");
    const [excludePrefixes, setExcludePrefixes] = useState("");
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setAccessToken("");
            setError(null);
            toast.ok("Connected Home Assistant Bridge");
            onConnected();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "Failed to connect Home Assistant");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!baseUrl.trim() || !accessToken.trim()) {
            setError("Enter your Home Assistant URL and Long-Lived Access Token.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "home_assistant",
            name: "Home Assistant Bridge",
            enabled: true,
            config: {
                base_url: baseUrl.trim(),
                access_token: accessToken.trim(),
                exclude_entity_prefixes: excludePrefixes.trim() || undefined,
            },
        });
    };

    return (
        <div className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Home className="h-5 w-5" />
                    </div>
                    <div>
                        <h3 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                            Home Assistant Bridge
                        </h3>
                        <p className="text-[12px] text-[var(--text-muted)]">
                            One local WebSocket bridge for Blueair, Frigidaire, Dyson, Govee, Roborock &amp;
                            3,000+ brands
                        </p>
                    </div>
                </div>
                <Badge tone={instance ? "ok" : "accent"}>{instance ? "Connected" : "Universal"}</Badge>
            </div>

            {instance ? (
                <div className="mt-4">
                    <ConnectedIntegrationBanner
                        instance={instance}
                        resourceCount={resourceCount}
                        onRestart={onRestart}
                        onDelete={onDelete}
                        restarting={restarting}
                        deleting={deleting}
                    />
                </div>
            ) : (
                <form onSubmit={handleSubmit} className="mt-4 space-y-3">
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Home Assistant URL
                            </label>
                            <input
                                type="text"
                                value={baseUrl}
                                onChange={(e) => setBaseUrl(e.target.value)}
                                placeholder="http://homeassistant.local:8123"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Long-Lived Access Token (HA Profile → Security)
                            </label>
                            <input
                                type="password"
                                value={accessToken}
                                onChange={(e) => setAccessToken(e.target.value)}
                                placeholder="eyJhbGciOi..."
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={() => setShowAdvanced((v) => !v)}
                        className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                        {showAdvanced ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        Optional entity filters
                    </button>

                    {showAdvanced && (
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Exclude Entity Prefixes (avoid duplicates with native Hue/Ecobee)
                            </label>
                            <input
                                type="text"
                                value={excludePrefixes}
                                onChange={(e) => setExcludePrefixes(e.target.value)}
                                placeholder="light.hue_, climate.ecobee_"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                    )}

                    {error && (
                        <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                            {error}
                        </div>
                    )}

                    <Button type="submit" variant="primary" size="sm" disabled={createMut.isPending}>
                        {createMut.isPending ? "Connecting…" : "Connect Home Assistant"}
                    </Button>
                </form>
            )}
        </div>
    );
}

// ── Hatch Rest Setup Card ────────────────────────────────────────────────────

function HatchSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}) {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | null>(null);

    const createMut = useMutation({
        mutationFn: api.createIntegration,
        onSuccess: () => {
            setPassword("");
            setError(null);
            toast.ok("Connected Hatch Rest & Restore");
            onConnected();
        },
        onError: (err) => {
            setError(err instanceof Error ? err.message : "Failed to connect Hatch");
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!email.trim() || !password) {
            setError("Enter your Hatch Sleep account email and password.");
            return;
        }
        setError(null);
        createMut.mutate({
            provider_key: "hatch_rest",
            name: "Hatch Rest",
            enabled: true,
            config: {
                email: email.trim(),
                password,
            },
        });
    };

    return (
        <div className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div>
                <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)]">
                            <Moon className="h-5 w-5" />
                        </div>
                        <div>
                            <h3 className="text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                Hatch Rest &amp; Restore
                            </h3>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                Sound machines &amp; nightlights · Rest 2nd Gen, Rest+, Rest Mini, Restore
                            </p>
                        </div>
                    </div>
                    <Badge tone={instance ? "ok" : "accent"}>{instance ? "Connected" : "Sign in"}</Badge>
                </div>

                {instance ? (
                    <div className="mt-4">
                        <ConnectedIntegrationBanner
                            instance={instance}
                            resourceCount={resourceCount}
                            onRestart={onRestart}
                            onDelete={onDelete}
                            restarting={restarting}
                            deleting={deleting}
                        />
                    </div>
                ) : (
                    <form onSubmit={handleSubmit} className="mt-3.5 space-y-2.5">
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Hatch Email
                            </label>
                            <input
                                type="email"
                                autoComplete="username"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder="you@example.com"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                Hatch Password
                            </label>
                            <input
                                type="password"
                                autoComplete="current-password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="••••••••"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                            />
                        </div>
                        {error && (
                            <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                                {error}
                            </div>
                        )}
                        <div className="flex items-center justify-between gap-2 pt-1">
                            <span className="text-[11px] text-[var(--text-muted)]">
                                Native Rust AWS IoT shadow · encrypted vault
                            </span>
                            <Button type="submit" size="sm" variant="primary" disabled={createMut.isPending}>
                                {createMut.isPending ? "Connecting…" : "Connect Hatch"}
                            </Button>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
}

// ── Main Devices Page ─────────────────────────────────────────────────────────

type BrandKey =
    | "hatch_rest"
    | "blueair"
    | "frigidaire"
    | "tuya_smart_life"
    | "lg_thinq"
    | "bosch_home_connect"
    | "home_assistant";

const BRAND_CATALOG: Array<{ key: BrandKey; label: string; subtitle: string }> = [
    { key: "hatch_rest", label: "Hatch", subtitle: "Sound machines & nightlights" },
    { key: "blueair", label: "Blueair", subtitle: "Air purifiers" },
    { key: "frigidaire", label: "Frigidaire", subtitle: "Dehumidifiers & ACs" },
    { key: "tuya_smart_life", label: "Smart Life", subtitle: "Smart plugs" },
    { key: "lg_thinq", label: "LG ThinQ", subtitle: "Washer, dryer & fridge" },
    { key: "bosch_home_connect", label: "Bosch", subtitle: "Dishwasher" },
    { key: "home_assistant", label: "Home Assistant", subtitle: "Bridge" },
];

export function AppliancesPage() {
    const qc = useQueryClient();
    const { data: resources = [], isFetching: resourcesFetching } = useQuery(sentinelQueries.resources());
    const { data: integrations = [] } = useQuery({
        queryKey: ["integrations"],
        queryFn: api.listIntegrations,
    });
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: householdMembers = [] } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
        staleTime: 30_000,
    });
    const [pendingCmdId, setPendingCmdId] = useState<string | null>(null);
    const [showSchedules, setShowSchedules] = useState(false);
    const [addSheetOpen, setAddSheetOpen] = useState(false);
    const [selectedBrand, setSelectedBrand] = useState<BrandKey>("hatch_rest");
    const [assigningDevice, setAssigningDevice] = useState<Resource | null>(null);

    const outlets = resources.filter(
        (r) => (r.kind as string) === "outlet" || (r.kind as string) === "switch",
    );
    const outletIds = new Set(outlets.map((o) => o.id));
    const plugScheduleCount = automations.filter(
        (a) =>
            a.triggers.some((t) => t.type === "schedule") &&
            a.actions.some(
                (act) =>
                    act.type === "invoke_command" &&
                    act.resource_id !== null &&
                    act.resource_id !== undefined &&
                    outletIds.has(act.resource_id),
            ),
    ).length;
    const appliances = resources.filter((r) => (r.kind as string) === "appliance");

    const onOutlets = outlets.filter((o) => asBool(asState(o).on) === true);
    const totalWatts = outlets.reduce((sum, o) => sum + (asNum(asState(o).power_watts) ?? 0), 0);

    const hatchInstance = integrations.find((i) => i.provider_key === "hatch_rest") ?? null;
    const lgInstance = integrations.find((i) => i.provider_key === "lg_thinq") ?? null;
    const boschInstance = integrations.find((i) => i.provider_key === "bosch_home_connect") ?? null;
    const tuyaInstance = integrations.find((i) => i.provider_key === "tuya_smart_life") ?? null;
    const haInstance = integrations.find((i) => i.provider_key === "home_assistant") ?? null;
    const blueairInstance = integrations.find((i) => i.provider_key === "blueair") ?? null;
    const frigidaireInstance = integrations.find((i) => i.provider_key === "frigidaire") ?? null;

    const instanceByBrand: Record<BrandKey, IntegrationInstance | null> = {
        hatch_rest: hatchInstance,
        blueair: blueairInstance,
        frigidaire: frigidaireInstance,
        tuya_smart_life: tuyaInstance,
        lg_thinq: lgInstance,
        bosch_home_connect: boschInstance,
        home_assistant: haInstance,
    };

    const countForInstance = (inst: IntegrationInstance | null) =>
        inst ? resources.filter((r) => r.integration_instance_id === inst.id).length : 0;

    const connectedBrands = BRAND_CATALOG.filter((b) => instanceByBrand[b.key] !== null);

    const openBrandSheet = (brand: BrandKey) => {
        setSelectedBrand(brand);
        setAddSheetOpen(true);
    };

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onMutate: async (req) => {
            setPendingCmdId(req.resource_id ?? null);
            if (!req.resource_id) return undefined;
            await qc.cancelQueries({ queryKey: ["resources"] });
            const previous = qc.getQueryData<Resource[]>(["resources"]);
            const input = (req.input ?? {}) as Record<string, unknown>;
            if (req.command_name === "switch.set_state" && typeof input.on === "boolean") {
                qc.setQueryData<Resource[]>(["resources"], (old) =>
                    old?.map((r) =>
                        r.id === req.resource_id ? { ...r, state: { ...asState(r), on: input.on } } : r,
                    ),
                );
            }
            return { previous };
        },
        onSuccess: (_res, req) => {
            setPendingCmdId(null);
            const target = resources.find((r) => r.id === req.resource_id);
            if (target) {
                toast.ok(`Updated ${target.name}`);
            }
        },
        onError: (err, _req, ctx) => {
            setPendingCmdId(null);
            if (ctx?.previous) {
                qc.setQueryData(["resources"], ctx.previous);
            }
            toast.err(err instanceof Error ? err.message : "Command failed");
        },
        onSettled: () => void qc.invalidateQueries({ queryKey: ["resources"] }),
    });

    const restartMut = useMutation({
        mutationFn: api.restartIntegration,
        onSuccess: () => {
            toast.ok("Synced");
            void qc.invalidateQueries({ queryKey: ["integrations"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteIntegration,
        onSuccess: () => {
            toast.ok("Disconnected");
            void qc.invalidateQueries({ queryKey: ["integrations"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    const handleAllPlugsOff = () => {
        for (const o of onOutlets) {
            cmdMut.mutate({
                command_name: "switch.set_state",
                resource_id: o.id,
                input: { on: false },
            });
        }
    };

    const handleRefresh = () => {
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["integrations"] });
    };

    const handleConnected = () => {
        handleRefresh();
        setAddSheetOpen(false);
    };

    const summaryParts: string[] = [];
    if (outlets.length > 0) summaryParts.push(`${onOutlets.length} of ${outlets.length} plugs on`);
    if (totalWatts > 0) summaryParts.push(`${totalWatts.toFixed(0)} W`);
    if (appliances.length > 0) {
        summaryParts.push(`${appliances.length} ${appliances.length === 1 ? "appliance" : "appliances"}`);
    }

    return (
        <div className="w-full space-y-5 pb-8">
            {/* Clean Native Header Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0">
                    <h1 className="hidden text-[26px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                        Devices
                    </h1>
                    {summaryParts.length > 0 && (
                        <p className="text-[13px] text-[var(--text-muted)] md:mt-0.5">
                            {summaryParts.join(" · ")}
                        </p>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {outlets.length > 0 && (
                        <button
                            type="button"
                            onClick={() => setShowSchedules((v) => !v)}
                            className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition active:scale-[0.97] ${
                                showSchedules
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            }`}
                        >
                            <Clock className="h-3.5 w-3.5" />
                            Timers{plugScheduleCount > 0 ? ` (${plugScheduleCount})` : ""}
                        </button>
                    )}
                    {onOutlets.length > 0 && (
                        <button
                            type="button"
                            onClick={handleAllPlugsOff}
                            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3.5 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                        >
                            All Off
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={handleRefresh}
                        aria-label="Refresh devices"
                        className="flex h-[38px] w-[38px] cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.96]"
                    >
                        <RefreshCw className={`h-4 w-4 ${resourcesFetching ? "animate-spin" : ""}`} />
                    </button>
                    <button
                        type="button"
                        onClick={() => setAddSheetOpen(true)}
                        className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-[0.97]"
                    >
                        <Plus className="h-4 w-4" />
                        Add
                    </button>
                </div>
            </div>

            {showSchedules && outlets.length > 0 && <DeviceSchedulePanel domain="plugs" targets={outlets} />}

            {/* Empty State when no devices are connected */}
            {outlets.length === 0 && appliances.length === 0 && (
                <div className="sentinel-surface-card flex flex-col items-center rounded-[24px] px-6 py-10 text-center">
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Plug className="h-7 w-7" />
                    </div>
                    <h2 className="mt-4 text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
                        No devices yet
                    </h2>
                    <p className="mt-1 max-w-sm text-[13.5px] leading-relaxed text-[var(--text-muted)]">
                        Connect your air purifiers, dehumidifiers, smart plugs, or appliances.
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {BRAND_CATALOG.map((brand) => (
                            <button
                                key={brand.key}
                                type="button"
                                onClick={() => openBrandSheet(brand.key)}
                                className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                            >
                                <Plus className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {brand.label}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Smart Plugs */}
            {outlets.length > 0 && (
                <section className="space-y-3">
                    <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                        Smart Plugs
                    </h2>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {outlets.map((o) => {
                            const st = asState(o);
                            const isOn = asBool(st.on) ?? false;
                            const reachable = o.health !== "unreachable";
                            const watts = asNum(st.power_watts);
                            const busy = pendingCmdId === o.id && cmdMut.isPending;

                            return (
                                <div
                                    key={o.id}
                                    className={`sentinel-surface-card flex items-center justify-between gap-3 rounded-[22px] p-4 transition-all ${
                                        !reachable
                                            ? "opacity-70"
                                            : isOn
                                              ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/25"
                                              : ""
                                    }`}
                                >
                                    <Link
                                        to="/resources/$resourceId"
                                        params={{ resourceId: o.id }}
                                        className="group/plug flex min-w-0 flex-1 items-center gap-3"
                                    >
                                        <div
                                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                                                isOn
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                            }`}
                                        >
                                            <PlugZap className="h-5 w-5" />
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1">
                                                <span className="truncate text-[15px] font-semibold tracking-tight text-[var(--text-primary)] group-hover/plug:text-[var(--accent)]">
                                                    {o.name}
                                                </span>
                                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60" />
                                            </div>
                                            <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-[var(--text-muted)]">
                                                {!reachable ? (
                                                    <span className="text-[var(--status-warn)]">Offline</span>
                                                ) : watts !== null && isOn ? (
                                                    <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[var(--accent)]">
                                                        <Zap className="h-3 w-3" />
                                                        {watts.toFixed(1)} W
                                                    </span>
                                                ) : (
                                                    <span>{isOn ? "On" : "Off"}</span>
                                                )}
                                            </div>
                                        </div>
                                    </Link>

                                    <IosSwitch
                                        checked={isOn}
                                        disabled={busy || !reachable}
                                        ariaLabel={`Toggle ${o.name}`}
                                        onChange={(next) =>
                                            cmdMut.mutate({
                                                command_name: "switch.set_state",
                                                resource_id: o.id,
                                                input: { on: next },
                                            })
                                        }
                                    />
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Appliances (Air Purifiers, Dehumidifiers, Washers, Dishwashers) */}
            {appliances.length > 0 && (
                <section className="space-y-3">
                    <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                        Appliances
                    </h2>
                    <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                        {appliances.map((a) => {
                            const st = asState(a);
                            const opState = asStr(st.operation_state) ?? "ready";
                            const program = asStr(st.program_name);
                            const appType = asStr(st.appliance_type);
                            const progress = asNum(st.progress_pct);
                            const remSecs = asNum(st.remaining_seconds);
                            const doorOpen = asBool(st.door_open) ?? false;
                            const fridgeTemp = asNum(st.fridge_temp);
                            const freezerTemp = asNum(st.freezer_temp);
                            const fanPct = asNum(st.percentage);
                            const presetMode = asStr(st.preset_mode);
                            const presetModes = Array.isArray(st.preset_modes)
                                ? st.preset_modes.filter((m): m is string => typeof m === "string")
                                : [];
                            const targetHumidity = asNum(st.target_humidity);
                            const currentHumidity = asNum(st.current_humidity);
                            const minHumidity = asNum(st.min_humidity) ?? 30;
                            const maxHumidity = asNum(st.max_humidity) ?? 80;
                            const isFanLike = appType === "air_purifier" || appType === "fan";
                            const isHumidifierLike = appType === "dehumidifier" || appType === "humidifier";
                            const isSoundMachine = appType === "sound_machine";
                            const hatchVolume = asNum(st.volume) ?? 0;
                            const hatchBrightness = asNum(st.brightness) ?? 0;
                            const hatchSoundName = asStr(st.sound_name) ?? "Off";
                            const hatchBattery = asNum(st.battery_level);
                            const hatchFavorites = Array.isArray(st.favorites)
                                ? (st.favorites as Array<{ id: number; name: string; active?: boolean }>)
                                : [];
                            const isOn = asBool(st.on) ?? isRunningState(opState);
                            const running =
                                isFanLike || isHumidifierLike || isSoundMachine
                                    ? isOn
                                    : isRunningState(opState);
                            const busy = pendingCmdId === a.id && cmdMut.isPending;

                            const statusLine = isSoundMachine
                                ? isOn
                                    ? program || `${hatchSoundName} · ${Math.round(hatchVolume)}%`
                                    : "Standby"
                                : isFanLike
                                  ? isOn
                                      ? [
                                            presetMode
                                                ? `${presetMode.charAt(0).toUpperCase()}${presetMode.slice(1)}`
                                                : null,
                                            fanPct !== null ? `${Math.round(fanPct)}%` : null,
                                        ]
                                            .filter(Boolean)
                                            .join(" · ") || "Running"
                                      : "Off"
                                  : isHumidifierLike
                                    ? [
                                          currentHumidity !== null ? `${currentHumidity}% RH` : null,
                                          isOn ? "Running" : "Off",
                                      ]
                                          .filter(Boolean)
                                          .join(" · ")
                                    : [program, opState].filter(Boolean).join(" · ");

                            return (
                                <div
                                    key={a.id}
                                    className={`sentinel-surface-card flex flex-col justify-between rounded-[22px] p-4 transition-all ${
                                        running ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/20" : ""
                                    }`}
                                >
                                    <div>
                                        <div className="flex items-center justify-between gap-3">
                                            <Link
                                                to="/resources/$resourceId"
                                                params={{ resourceId: a.id }}
                                                className="group/app flex min-w-0 flex-1 items-center gap-3"
                                            >
                                                <div
                                                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                                                        running
                                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                    }`}
                                                >
                                                    {isSoundMachine ? (
                                                        <Moon className="h-5 w-5" />
                                                    ) : isFanLike ? (
                                                        <Fan className="h-5 w-5" />
                                                    ) : isHumidifierLike ? (
                                                        <Droplets className="h-5 w-5" />
                                                    ) : (
                                                        <WashingMachine className="h-5 w-5" />
                                                    )}
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-1">
                                                        <span className="truncate text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)] group-hover/app:text-[var(--accent)]">
                                                            {a.name}
                                                        </span>
                                                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60" />
                                                    </div>
                                                    <div className="mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]">
                                                        {statusLine}
                                                    </div>
                                                    <div className="mt-1">
                                                        <AssignedMembersPills
                                                            resource={a}
                                                            members={householdMembers}
                                                        />
                                                    </div>
                                                </div>
                                            </Link>

                                            <div className="flex shrink-0 items-center gap-1.5">
                                                {hatchBattery !== null && (
                                                    <Badge tone="neutral">
                                                        <Battery className="mr-1 inline h-3 w-3" />
                                                        {Math.round(hatchBattery)}%
                                                    </Badge>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => setAssigningDevice(a)}
                                                    title={`Assign ${a.name} to a family member`}
                                                    aria-label={`Assign ${a.name} to a family member`}
                                                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border transition ${
                                                        readAssignedUserIds(a).length > 0
                                                            ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    <UserCheck className="h-3.5 w-3.5" />
                                                </button>
                                                {doorOpen && <Badge tone="warn">Door Open</Badge>}
                                                {isFanLike || isHumidifierLike || isSoundMachine ? (
                                                    <IosSwitch
                                                        checked={isOn}
                                                        disabled={busy}
                                                        ariaLabel={`Toggle ${a.name}`}
                                                        onChange={(next) =>
                                                            cmdMut.mutate({
                                                                command_name: "switch.set_state",
                                                                resource_id: a.id,
                                                                input: { on: next },
                                                            })
                                                        }
                                                    />
                                                ) : (
                                                    <Badge tone={running ? "ok" : "neutral"}>{opState}</Badge>
                                                )}
                                            </div>
                                        </div>

                                        {isSoundMachine && (
                                            <div className="mt-4 space-y-3">
                                                {/* Volume Presets */}
                                                <div className="space-y-1">
                                                    <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                                                        <span className="inline-flex items-center gap-1">
                                                            <Volume2 className="h-3 w-3 text-[var(--accent)]" />
                                                            Sound Volume
                                                        </span>
                                                        <span className="font-mono text-[var(--text-secondary)]">
                                                            {Math.round(hatchVolume)}%
                                                        </span>
                                                    </div>
                                                    <div className="grid grid-cols-4 gap-1.5 rounded-2xl bg-[var(--bg-subtle)]/80 p-1">
                                                        {[20, 40, 60, 80].map((pct) => {
                                                            const active =
                                                                isOn && Math.abs(hatchVolume - pct) <= 8;
                                                            return (
                                                                <button
                                                                    key={pct}
                                                                    type="button"
                                                                    disabled={busy}
                                                                    onClick={() =>
                                                                        cmdMut.mutate({
                                                                            command_name: "appliance.control",
                                                                            resource_id: a.id,
                                                                            input: {
                                                                                action: "set_volume",
                                                                                volume: pct,
                                                                            },
                                                                        })
                                                                    }
                                                                    className={`h-8 cursor-pointer rounded-xl font-mono text-xs font-semibold transition ${
                                                                        active
                                                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                                    }`}
                                                                >
                                                                    {pct}%
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                </div>

                                                {/* Quick Sound Tracks */}
                                                <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto">
                                                    {[
                                                        { key: "white_noise", label: "White Noise" },
                                                        { key: "brown_noise", label: "Brown Noise" },
                                                        { key: "ocean", label: "Ocean" },
                                                        { key: "rain", label: "Rain" },
                                                        { key: "fan", label: "Fan" },
                                                        { key: "dryer", label: "Dryer" },
                                                        { key: "heartbeat", label: "Heartbeat" },
                                                        { key: "none", label: "Mute" },
                                                    ].map((snd) => {
                                                        const active =
                                                            isOn &&
                                                            hatchSoundName.toLowerCase() ===
                                                                snd.label.toLowerCase();
                                                        return (
                                                            <button
                                                                key={snd.key}
                                                                type="button"
                                                                disabled={busy}
                                                                onClick={() =>
                                                                    cmdMut.mutate({
                                                                        command_name: "appliance.control",
                                                                        resource_id: a.id,
                                                                        input: {
                                                                            action: "set_sound",
                                                                            sound: snd.key,
                                                                        },
                                                                    })
                                                                }
                                                                className={`h-7 shrink-0 cursor-pointer rounded-full border px-2.5 text-[11px] font-semibold transition ${
                                                                    active
                                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                                }`}
                                                            >
                                                                {snd.label}
                                                            </button>
                                                        );
                                                    })}
                                                </div>

                                                {/* Saved Hatch Favorites */}
                                                {hatchFavorites.length > 0 && (
                                                    <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto">
                                                        {hatchFavorites.slice(0, 6).map((fav) => (
                                                            <button
                                                                key={fav.id}
                                                                type="button"
                                                                disabled={busy}
                                                                onClick={() =>
                                                                    cmdMut.mutate({
                                                                        command_name: "appliance.control",
                                                                        resource_id: a.id,
                                                                        input: {
                                                                            action: "play_favorite",
                                                                            favorite_id: fav.id,
                                                                        },
                                                                    })
                                                                }
                                                                className="h-7 shrink-0 cursor-pointer rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)]/35 px-2.5 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]"
                                                            >
                                                                ★ {fav.name}
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}

                                                {/* Sleep Nightlight Colors */}
                                                {asStr(st.product) !== "restMini" && (
                                                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                                                        <div className="flex items-center gap-1.5">
                                                            {[
                                                                {
                                                                    label: "Red",
                                                                    r: 255,
                                                                    g: 30,
                                                                    b: 10,
                                                                    hex: "#ef4444",
                                                                },
                                                                {
                                                                    label: "Amber",
                                                                    r: 255,
                                                                    g: 135,
                                                                    b: 25,
                                                                    hex: "#f59e0b",
                                                                },
                                                                {
                                                                    label: "Warm",
                                                                    r: 255,
                                                                    g: 205,
                                                                    b: 130,
                                                                    hex: "#fde68a",
                                                                },
                                                                {
                                                                    label: "Blue",
                                                                    r: 70,
                                                                    g: 145,
                                                                    b: 255,
                                                                    hex: "#3b82f6",
                                                                },
                                                            ].map((sw) => (
                                                                <button
                                                                    key={sw.label}
                                                                    type="button"
                                                                    disabled={busy}
                                                                    title={`${sw.label} nightlight`}
                                                                    onClick={() =>
                                                                        cmdMut.mutate({
                                                                            command_name: "appliance.control",
                                                                            resource_id: a.id,
                                                                            input: {
                                                                                action: "set_color",
                                                                                r: sw.r,
                                                                                g: sw.g,
                                                                                b: sw.b,
                                                                                brightness:
                                                                                    hatchBrightness > 0
                                                                                        ? Math.round(
                                                                                              hatchBrightness,
                                                                                          )
                                                                                        : 35,
                                                                            },
                                                                        })
                                                                    }
                                                                    style={{ backgroundColor: sw.hex }}
                                                                    className="h-6 w-6 cursor-pointer rounded-full border border-white/25 shadow-xs transition hover:scale-110 active:scale-95"
                                                                />
                                                            ))}
                                                            <button
                                                                type="button"
                                                                disabled={busy}
                                                                onClick={() =>
                                                                    cmdMut.mutate({
                                                                        command_name: "appliance.control",
                                                                        resource_id: a.id,
                                                                        input: { action: "turn_light_off" },
                                                                    })
                                                                }
                                                                className="h-6 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10.5px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                            >
                                                                Light Off
                                                            </button>
                                                        </div>
                                                        <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                            Light {Math.round(hatchBrightness)}%
                                                        </span>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {isFanLike && (
                                            <div className="mt-4 space-y-2.5">
                                                <div className="grid grid-cols-4 gap-1.5 rounded-2xl bg-[var(--bg-subtle)]/80 p-1">
                                                    {[25, 50, 75, 100].map((pct) => {
                                                        const active =
                                                            isOn &&
                                                            fanPct !== null &&
                                                            Math.abs(fanPct - pct) <= 10;
                                                        return (
                                                            <button
                                                                key={pct}
                                                                type="button"
                                                                disabled={busy}
                                                                onClick={() =>
                                                                    cmdMut.mutate({
                                                                        command_name: "appliance.control",
                                                                        resource_id: a.id,
                                                                        input: {
                                                                            action: "set_percentage",
                                                                            percentage: pct,
                                                                        },
                                                                    })
                                                                }
                                                                className={`min-h-[36px] cursor-pointer rounded-xl font-mono text-[12px] font-semibold transition active:scale-[0.97] ${
                                                                    active
                                                                        ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-sm"
                                                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                                }`}
                                                            >
                                                                {pct}%
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                                {presetModes.length > 0 && (
                                                    <div className="flex flex-wrap gap-1.5">
                                                        {presetModes.map((pm) => (
                                                            <button
                                                                key={pm}
                                                                type="button"
                                                                disabled={busy}
                                                                onClick={() =>
                                                                    cmdMut.mutate({
                                                                        command_name: "appliance.control",
                                                                        resource_id: a.id,
                                                                        input: {
                                                                            action: "set_preset_mode",
                                                                            mode: pm,
                                                                        },
                                                                    })
                                                                }
                                                                className={`min-h-[34px] cursor-pointer rounded-full px-3.5 text-[12px] font-semibold capitalize transition active:scale-[0.97] ${
                                                                    presetMode === pm
                                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                                }`}
                                                            >
                                                                {pm}
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {isHumidifierLike && targetHumidity !== null && (
                                            <div className="mt-4 flex items-center justify-between gap-2 rounded-2xl bg-[var(--bg-subtle)]/75 px-3.5 py-2.5">
                                                <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                                    Target Humidity
                                                </span>
                                                <div className="inline-flex items-center gap-2">
                                                    <button
                                                        type="button"
                                                        disabled={busy}
                                                        aria-label="Decrease target humidity"
                                                        onClick={() =>
                                                            cmdMut.mutate({
                                                                command_name: "appliance.control",
                                                                resource_id: a.id,
                                                                input: {
                                                                    action: "set_humidity",
                                                                    humidity: Math.max(
                                                                        minHumidity,
                                                                        targetHumidity - 5,
                                                                    ),
                                                                },
                                                            })
                                                        }
                                                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm transition active:scale-95"
                                                    >
                                                        <Minus className="h-4 w-4" />
                                                    </button>
                                                    <span className="min-w-[46px] text-center font-mono text-[14px] font-semibold text-[var(--accent)]">
                                                        {targetHumidity}%
                                                    </span>
                                                    <button
                                                        type="button"
                                                        disabled={busy}
                                                        aria-label="Increase target humidity"
                                                        onClick={() =>
                                                            cmdMut.mutate({
                                                                command_name: "appliance.control",
                                                                resource_id: a.id,
                                                                input: {
                                                                    action: "set_humidity",
                                                                    humidity: Math.min(
                                                                        maxHumidity,
                                                                        targetHumidity + 5,
                                                                    ),
                                                                },
                                                            })
                                                        }
                                                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm transition active:scale-95"
                                                    >
                                                        <Plus className="h-4 w-4" />
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {progress !== null && (
                                            <div className="mt-4 space-y-1.5">
                                                <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                                                    <span>{program ?? "Cycle"}</span>
                                                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                                                        {progress}%
                                                    </span>
                                                </div>
                                                <div className="h-2.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                                    <div
                                                        className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                                                        style={{
                                                            width: `${Math.min(100, Math.max(0, progress))}%`,
                                                        }}
                                                    />
                                                </div>
                                            </div>
                                        )}

                                        {(asBool(st.bucket_full) ||
                                            asBool(st.filter_needs_attention) ||
                                            asNum(st.pm25) !== null ||
                                            asNum(st.filter_usage_pct) !== null ||
                                            (remSecs !== null && remSecs > 0) ||
                                            fridgeTemp !== null ||
                                            freezerTemp !== null) && (
                                            <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                                {asBool(st.bucket_full) && (
                                                    <Badge tone="warn">Bucket Full</Badge>
                                                )}
                                                {asBool(st.filter_needs_attention) && (
                                                    <Badge tone="warn">Check Filter</Badge>
                                                )}
                                                {asNum(st.pm25) !== null && (
                                                    <Badge tone="info">
                                                        PM2.5 {Math.round(asNum(st.pm25) ?? 0)}
                                                    </Badge>
                                                )}
                                                {asNum(st.filter_usage_pct) !== null && (
                                                    <Badge tone="neutral">
                                                        Filter{" "}
                                                        {Math.max(
                                                            0,
                                                            100 - Math.round(asNum(st.filter_usage_pct) ?? 0),
                                                        )}
                                                        %
                                                    </Badge>
                                                )}
                                                {remSecs !== null && remSecs > 0 && (
                                                    <Badge tone="accent">
                                                        <Timer className="h-3 w-3" />
                                                        {formatDuration(remSecs)} left
                                                    </Badge>
                                                )}
                                                {fridgeTemp !== null && (
                                                    <Badge tone="info">Fridge {fridgeTemp}°</Badge>
                                                )}
                                                {freezerTemp !== null && (
                                                    <Badge tone="info">Freezer {freezerTemp}°</Badge>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    {!isFanLike && !isHumidifierLike && (
                                        <div className="mt-4 flex items-center gap-2 border-t border-[var(--border-subtle)]/60 pt-3">
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                disabled={busy}
                                                onClick={() =>
                                                    cmdMut.mutate({
                                                        command_name: "appliance.control",
                                                        resource_id: a.id,
                                                        input: { action: running ? "pause" : "start" },
                                                    })
                                                }
                                            >
                                                {running ? (
                                                    <>
                                                        <Pause className="h-3.5 w-3.5" />
                                                        Pause
                                                    </>
                                                ) : (
                                                    <>
                                                        <Play className="h-3.5 w-3.5" />
                                                        Resume
                                                    </>
                                                )}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                disabled={busy}
                                                onClick={() =>
                                                    cmdMut.mutate({
                                                        command_name: "appliance.control",
                                                        resource_id: a.id,
                                                        input: { action: "stop" },
                                                    })
                                                }
                                            >
                                                <Square className="h-3 w-3" />
                                                Stop
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Quiet Connected Accounts Strip (tap any to sync or disconnect) */}
            {connectedBrands.length > 0 && (
                <section className="space-y-2 pt-1">
                    <h2 className="px-1 text-[12px] font-semibold text-[var(--text-muted)]">
                        Connected Accounts
                    </h2>
                    <div className="flex flex-wrap gap-2">
                        {connectedBrands.map((brand) => {
                            const inst = instanceByBrand[brand.key];
                            if (!inst) return null;
                            const count = countForInstance(inst);
                            return (
                                <button
                                    key={brand.key}
                                    type="button"
                                    onClick={() => openBrandSheet(brand.key)}
                                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 rounded-full bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] shadow-sm ring-1 ring-[var(--border-subtle)]/70 transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                                >
                                    <StatusDot tone={providerStatusTone(inst)} />
                                    <span>{brand.label}</span>
                                    <span className="text-[11.5px] text-[var(--text-muted)]">{count}</span>
                                </button>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Add / Manage Account Bottom Sheet */}
            <ModalDialog
                open={addSheetOpen}
                onOpenChange={setAddSheetOpen}
                title="Add Device"
                description="Choose a brand to connect or manage."
                size="md"
            >
                <div className="space-y-4">
                    <div className="flex flex-wrap gap-1.5">
                        {BRAND_CATALOG.map((brand) => {
                            const active = selectedBrand === brand.key;
                            const connected = instanceByBrand[brand.key] !== null;
                            return (
                                <button
                                    key={brand.key}
                                    type="button"
                                    onClick={() => setSelectedBrand(brand.key)}
                                    className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition active:scale-[0.97] ${
                                        active
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {connected && (
                                        <span
                                            className={`h-1.5 w-1.5 rounded-full ${
                                                active ? "bg-[var(--accent-fg)]" : "bg-[var(--status-ok)]"
                                            }`}
                                        />
                                    )}
                                    {brand.label}
                                </button>
                            );
                        })}
                    </div>

                    {selectedBrand === "hatch_rest" && (
                        <HatchSetupCard
                            instance={hatchInstance}
                            resourceCount={countForInstance(hatchInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "blueair" && (
                        <BlueairSetupCard
                            instance={blueairInstance}
                            resourceCount={countForInstance(blueairInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "frigidaire" && (
                        <FrigidaireSetupCard
                            instance={frigidaireInstance}
                            resourceCount={countForInstance(frigidaireInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "tuya_smart_life" && (
                        <SmartLifeSetupCard
                            instance={tuyaInstance}
                            resourceCount={countForInstance(tuyaInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "lg_thinq" && (
                        <LgThinQSetupCard
                            instance={lgInstance}
                            resourceCount={countForInstance(lgInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "bosch_home_connect" && (
                        <BoschHomeConnectSetupCard
                            instance={boschInstance}
                            resourceCount={countForInstance(boschInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                    {selectedBrand === "home_assistant" && (
                        <HomeAssistantSetupCard
                            instance={haInstance}
                            resourceCount={countForInstance(haInstance)}
                            onConnected={handleConnected}
                            onRestart={(id) => restartMut.mutate(id)}
                            onDelete={(id) => deleteMut.mutate(id)}
                            restarting={restartMut.isPending}
                            deleting={deleteMut.isPending}
                        />
                    )}
                </div>
            </ModalDialog>

            <DeviceAssignmentModal resource={assigningDevice} onClose={() => setAssigningDevice(null)} />
        </div>
    );
}
