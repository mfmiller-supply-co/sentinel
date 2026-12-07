import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink, PlugZap, Timer, WashingMachine } from "lucide-react";
import { api } from "../../api/client";
import { Badge, Button } from "../ui";
import { ConnectedIntegrationBanner, type SetupCardProps } from "./applianceHelpers";

// ── Setup Card: LG ThinQ ──────────────────────────────────────────────────────

export function LgThinQSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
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

export function BoschHomeConnectSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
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

export function SmartLifeSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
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
