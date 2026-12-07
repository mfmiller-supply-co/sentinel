import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Droplets, Fan, Home, Moon } from "lucide-react";
import { api } from "../../api/client";
import { toast } from "../../store/toastStore";
import { Badge, Button } from "../ui";
import { ConnectedIntegrationBanner, type SetupCardProps } from "./applianceHelpers";

// ── Setup Card: Blueair Air Purifiers ────────────────────────────────────────

export function BlueairSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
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

export function FrigidaireSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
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

export function HomeAssistantSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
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

export function HatchSetupCard({
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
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
