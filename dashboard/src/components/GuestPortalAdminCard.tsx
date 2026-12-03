import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertCircle,
    Check,
    Copy,
    ExternalLink,
    Globe,
    Lightbulb,
    Loader2,
    Plus,
    QrCode,
    RefreshCw,
    Search,
    Shield,
    Thermometer,
    Trash2,
} from "lucide-react";
import QRCode from "qrcode";
import {
    api,
    sentinelQueries,
    type GuestAllowedDevice,
    type GuestPortalConfig,
    type Resource,
} from "../api/client";
import { toast } from "../store/toastStore";
import { BUILTIN_THEMES } from "../theme/themes";
import { GuestPassesManager } from "./GuestPassesManager";
import { Badge, Button, IosSwitch, Section } from "./ui";

const GUEST_SAFE_KINDS = new Set(["light", "floodlight", "switch", "outlet", "thermostat", "climate"]);

function GuestPortalEditorForm({
    initial,
    dedicatedGuestAddr,
    resources,
}: {
    initial: GuestPortalConfig;
    dedicatedGuestAddr: string | null;
    resources: Resource[];
}) {
    const qc = useQueryClient();
    const [cfg, setCfg] = useState<GuestPortalConfig>(initial);
    const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
    const [copiedUrl, setCopiedUrl] = useState(false);
    const [lastSavedJson, setLastSavedJson] = useState<string>(() => JSON.stringify(initial));
    const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error">("saved");
    const [saveErrorMsg, setSaveErrorMsg] = useState<string | null>(null);

    // Quick add form state
    const [newEnginePrefix, setNewEnginePrefix] = useState("");
    const [newEngineName, setNewEngineName] = useState("");
    const [newEngineUrl, setNewEngineUrl] = useState("");
    const [newLinkName, setNewLinkName] = useState("");
    const [newLinkUrl, setNewLinkUrl] = useState("");
    const [newLinkDesc, setNewLinkDesc] = useState("");
    const [newLinkCat, setNewLinkCat] = useState("Local Service");
    const [newNoteTitle, setNewNoteTitle] = useState("");
    const [newNoteBody, setNewNoteBody] = useState("");
    const [newNoteIcon, setNewNoteIcon] = useState("info");
    const [selectedDeviceToAdd, setSelectedDeviceToAdd] = useState("");

    const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8443";
    const shareUrl = useMemo(() => {
        const custom = cfg.public_url?.trim();
        const base = custom ? custom.replace(/\/$/, "") : `${origin}/guest`;
        if (cfg.access_mode === "pass" && cfg.pass_token) {
            const sep = base.includes("?") ? "&" : "?";
            return `${base}${sep}pass=${encodeURIComponent(cfg.pass_token)}`;
        }
        return base;
    }, [cfg.access_mode, cfg.pass_token, cfg.public_url, origin]);

    useEffect(() => {
        let cancelled = false;
        void QRCode.toDataURL(shareUrl, { width: 200, margin: 1 })
            .then((url) => {
                if (!cancelled) setQrDataUrl(url);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [shareUrl]);

    const saveMut = useMutation({
        mutationFn: async (payload: GuestPortalConfig) => {
            const snapshot = JSON.stringify(payload);
            const res = await api.saveAdminGuestPortal(payload);
            return { res, snapshot };
        },
        onMutate: () => {
            setSaveStatus("saving");
            setSaveErrorMsg(null);
        },
        onSuccess: ({ res, snapshot }) => {
            setLastSavedJson(snapshot);
            setSaveStatus("saved");
            qc.setQueryData(["admin-guest-portal"], res);
        },
        onError: (err) => {
            setSaveStatus("error");
            setSaveErrorMsg(err instanceof Error ? err.message : "Failed to save");
        },
    });

    const pinTooShort = cfg.access_mode === "pin" && cfg.pin_code.trim().length < 4;
    const serializedCfg = useMemo(() => JSON.stringify(cfg), [cfg]);
    const isDirty = serializedCfg !== lastSavedJson;
    const triggerSave = saveMut.mutate;

    // Debounced auto-save: persists edits automatically after 350ms and broadcasts live to Guest Portal
    useEffect(() => {
        if (pinTooShort || !isDirty) return;
        const timer = window.setTimeout(() => {
            triggerSave(cfg);
        }, 350);
        return () => window.clearTimeout(timer);
    }, [cfg, isDirty, pinTooShort, triggerSave]);

    const rotateMut = useMutation({
        mutationFn: api.rotateGuestPass,
        onSuccess: (res) => {
            const next = { ...cfg, pass_token: res.pass_token };
            setCfg(next);
            setLastSavedJson(JSON.stringify(next));
            void qc.invalidateQueries({ queryKey: ["admin-guest-portal"] });
            toast.ok("Rotated Guest Portal QR pass token");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not rotate pass");
        },
    });

    const eligibleDevices = useMemo(() => {
        const chosen = new Set(cfg.allowed_devices.map((d) => d.resource_id));
        return resources.filter((r) => GUEST_SAFE_KINDS.has(r.kind.toLowerCase()) && !chosen.has(r.id));
    }, [cfg.allowed_devices, resources]);

    const resourceById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);

    const addSearchEngine = (prefix: string, name: string, url: string) => {
        const cleanP = prefix
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, "");
        if (!cleanP || !name.trim() || !/^https?:\/\//i.test(url.trim())) {
            toast.err("Search engine requires prefix, name, and http(s):// URL containing %s");
            return;
        }
        setCfg((prev) => {
            const exists = prev.search_engines.some((e) => e.prefix === cleanP);
            const next = exists
                ? prev.search_engines.map((e) =>
                      e.prefix === cleanP ? { prefix: cleanP, name: name.trim(), url: url.trim() } : e,
                  )
                : [...prev.search_engines, { prefix: cleanP, name: name.trim(), url: url.trim() }];
            return { ...prev, search_engines: next, search_default_engine: cleanP };
        });
        setNewEnginePrefix("");
        setNewEngineName("");
        setNewEngineUrl("");
    };

    const addAllowedDevice = () => {
        const res = resourceById.get(selectedDeviceToAdd);
        if (!res) return;
        const isClimate =
            res.kind.toLowerCase().includes("thermostat") || res.kind.toLowerCase().includes("climate");
        const entry: GuestAllowedDevice = {
            resource_id: res.id,
            label: res.name,
            allow_power: !isClimate,
            allow_brightness: res.kind.toLowerCase().includes("light"),
            allow_climate: isClimate,
            min_temp_f: 65,
            max_temp_f: 75,
        };
        setCfg((prev) => ({
            ...prev,
            allowed_devices: [...prev.allowed_devices, entry],
        }));
        setSelectedDeviceToAdd("");
    };

    return (
        <div className="space-y-5">
            <Section
                title="Guest Landing Portal"
                subtitle="A sandboxed, zero-login hospitality page for visitors on your network — strictly isolated from cameras, locks, admin controls, and other rooms."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        {pinTooShort ? (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--status-warn)]">
                                <AlertCircle className="h-3.5 w-3.5" />
                                PIN needs 4+ characters to save
                            </span>
                        ) : saveStatus === "saving" || isDirty ? (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]">
                                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                Saving…
                            </span>
                        ) : saveStatus === "error" ? (
                            <button
                                type="button"
                                onClick={() => saveMut.mutate(cfg)}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--status-err)]/40 bg-[var(--status-err-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--status-err)] hover:opacity-90"
                                title={saveErrorMsg ?? "Retry saving"}
                            >
                                <AlertCircle className="h-3.5 w-3.5" />
                                Save failed · Retry
                            </button>
                        ) : (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--status-ok)]">
                                <Check className="h-3 w-3" />
                                Auto-saved · Live
                            </span>
                        )}
                        <a
                            href={shareUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            Preview /guest <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                    </div>
                }
            >
                <div className="grid gap-5 lg:grid-cols-3">
                    <div className="space-y-4 lg:col-span-2">
                        <div className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-4 py-3">
                            <div>
                                <div className="text-sm font-semibold text-[var(--text-primary)]">
                                    Enable Guest Portal
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                    When disabled, <code>/guest</code> shows an offline notice and rejects all
                                    guest requests.
                                </div>
                            </div>
                            <IosSwitch
                                checked={cfg.enabled}
                                onChange={(enabled) => setCfg((p) => ({ ...p, enabled }))}
                                ariaLabel="Enable Guest Portal"
                            />
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                            <div>
                                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                    Portal Title
                                </label>
                                <input
                                    value={cfg.title}
                                    onChange={(e) => setCfg((p) => ({ ...p, title: e.target.value }))}
                                    placeholder="Welcome Home"
                                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                    Theme Palette
                                </label>
                                <select
                                    value={cfg.theme_id}
                                    onChange={(e) => setCfg((p) => ({ ...p, theme_id: e.target.value }))}
                                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                                >
                                    {BUILTIN_THEMES.map((t) => (
                                        <option key={t.id} value={t.id}>
                                            {t.name} ({t.mode})
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className="sm:col-span-2">
                                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                    Welcome Message
                                </label>
                                <input
                                    value={cfg.subtitle}
                                    onChange={(e) => setCfg((p) => ({ ...p, subtitle: e.target.value }))}
                                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                                />
                            </div>
                            <div className="sm:col-span-2">
                                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                    Public Guest URL (optional — used for printable QR code)
                                </label>
                                <input
                                    value={cfg.public_url ?? ""}
                                    onChange={(e) => setCfg((p) => ({ ...p, public_url: e.target.value }))}
                                    placeholder="https://guest.yourdomain.com/guest"
                                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                                />
                            </div>
                        </div>

                        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                    <Shield className="h-4 w-4 text-[var(--accent)]" />
                                    Guest Access Control &amp; Network Isolation
                                </div>
                                <Badge tone={dedicatedGuestAddr ? "ok" : "neutral"}>
                                    {dedicatedGuestAddr
                                        ? `Isolated Port Active (${dedicatedGuestAddr})`
                                        : "Shared Port Only"}
                                </Badge>
                            </div>

                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                {(
                                    [
                                        {
                                            id: "open",
                                            label: "Open on Network",
                                            hint: "Zero prompt (best on Guest VLAN)",
                                        },
                                        {
                                            id: "pass",
                                            label: "QR Magic Pass",
                                            hint: "Secret ?pass= link & QR",
                                        },
                                        {
                                            id: "pin",
                                            label: "House PIN",
                                            hint: "Short nightstand PIN",
                                        },
                                    ] as const
                                ).map((mode) => (
                                    <button
                                        key={mode.id}
                                        type="button"
                                        onClick={() => setCfg((p) => ({ ...p, access_mode: mode.id }))}
                                        className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                                            cfg.access_mode === mode.id
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        <div className="text-xs font-semibold">{mode.label}</div>
                                        <div className="mt-0.5 text-[11px] opacity-80">{mode.hint}</div>
                                    </button>
                                ))}
                            </div>

                            {cfg.access_mode === "pin" && (
                                <div className="max-w-xs">
                                    <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                        Guest PIN (4–12 characters)
                                    </label>
                                    <input
                                        value={cfg.pin_code}
                                        onChange={(e) => setCfg((p) => ({ ...p, pin_code: e.target.value }))}
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-sm text-[var(--text-primary)]"
                                    />
                                </div>
                            )}

                            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-3">
                                <div className="flex items-center justify-between gap-3">
                                    <div>
                                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                                            UniFi External Captive Portal (Auto-Authorize)
                                        </div>
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            Replace UniFi&apos;s splash screen completely: point UniFi&apos;s
                                            External Portal Server at your Guest URL (Encrypted Redirect URL
                                            OFF) and Sentinel will authorize guest Wi-Fi via your local UniFi
                                            gateway automatically.
                                        </div>
                                    </div>
                                    <IosSwitch
                                        checked={cfg.captive_auto_authorize ?? true}
                                        onChange={(captive_auto_authorize) =>
                                            setCfg((p) => ({ ...p, captive_auto_authorize }))
                                        }
                                        ariaLabel="Auto-authorize UniFi Captive Portal guests"
                                    />
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                    <span className="text-[var(--text-secondary)]">
                                        Wi-Fi Session Duration:
                                    </span>
                                    <select
                                        value={cfg.captive_session_minutes ?? 1440}
                                        onChange={(e) =>
                                            setCfg((p) => ({
                                                ...p,
                                                captive_session_minutes: Number(e.target.value) || 1440,
                                            }))
                                        }
                                        className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                                    >
                                        <option value={240}>4 hours</option>
                                        <option value={720}>12 hours</option>
                                        <option value={1440}>24 hours</option>
                                        <option value={4320}>3 days</option>
                                        <option value={10080}>7 days</option>
                                    </select>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Live Guest Share QR Card */}
                    <div className="flex flex-col items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-4 text-center">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                            <QrCode className="h-4 w-4 text-[var(--accent)]" />
                            Guest Landing QR Code
                        </div>
                        {qrDataUrl && (
                            <div className="my-3 rounded-2xl bg-white p-2.5 shadow-sm">
                                <img src={qrDataUrl} alt="Guest Portal QR Code" className="h-40 w-40" />
                            </div>
                        )}
                        <div className="w-full space-y-2">
                            <div className="truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                                {shareUrl}
                            </div>
                            <div className="flex flex-wrap justify-center gap-1.5">
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                        void navigator.clipboard.writeText(shareUrl).then(() => {
                                            setCopiedUrl(true);
                                            toast.ok("Copied Guest Portal link");
                                            window.setTimeout(() => setCopiedUrl(false), 2000);
                                        });
                                    }}
                                >
                                    {copiedUrl ? (
                                        <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                    )}
                                    Copy Link
                                </Button>
                                {cfg.access_mode === "pass" && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={rotateMut.isPending}
                                        onClick={() => rotateMut.mutate()}
                                    >
                                        <RefreshCw className="h-3.5 w-3.5" />
                                        Rotate Pass
                                    </Button>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </Section>

            {/* Search Engine Configuration */}
            <Section
                title="Guest Search Engine (Network-Controlled)"
                subtitle="Route guest searches through your own self-hosted SearXNG / Whoogle instance or curated search engines."
                actions={
                    <IosSwitch
                        checked={cfg.search_enabled}
                        onChange={(search_enabled) => setCfg((p) => ({ ...p, search_enabled }))}
                        ariaLabel="Enable Guest Search Bar"
                    />
                }
            >
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                                setNewEnginePrefix("searx");
                                setNewEngineName("Home Search (SearXNG)");
                                setNewEngineUrl("http://searxng.local/search?q=%s");
                            }}
                        >
                            <Search className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Prefill Self-Hosted SearXNG
                        </Button>
                    </div>

                    <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25">
                        {cfg.search_engines.map((eng) => {
                            const isDefault = cfg.search_default_engine === eng.prefix;
                            return (
                                <div
                                    key={eng.prefix}
                                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                                >
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="font-semibold text-[var(--text-primary)]">
                                                {eng.name}
                                            </span>
                                            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px]">
                                                {eng.prefix}
                                            </code>
                                            {isDefault && <Badge tone="accent">Default</Badge>}
                                        </div>
                                        <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                            {eng.url}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        {!isDefault && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        search_default_engine: eng.prefix,
                                                    }))
                                                }
                                            >
                                                Set Default
                                            </Button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    search_engines: p.search_engines.filter(
                                                        (e) => e.prefix !== eng.prefix,
                                                    ),
                                                }))
                                            }
                                            className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <div className="grid gap-2 sm:grid-cols-12">
                        <input
                            value={newEnginePrefix}
                            onChange={(e) => setNewEnginePrefix(e.target.value)}
                            placeholder="Prefix (e.g. searx)"
                            className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs sm:col-span-2"
                        />
                        <input
                            value={newEngineName}
                            onChange={(e) => setNewEngineName(e.target.value)}
                            placeholder="Display name"
                            className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs sm:col-span-3"
                        />
                        <input
                            value={newEngineUrl}
                            onChange={(e) => setNewEngineUrl(e.target.value)}
                            placeholder="https://search.myhome.local/search?q=%s"
                            className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs sm:col-span-5"
                        />
                        <Button
                            size="sm"
                            variant="secondary"
                            className="sm:col-span-2"
                            onClick={() => addSearchEngine(newEnginePrefix, newEngineName, newEngineUrl)}
                        >
                            <Plus className="h-3.5 w-3.5" /> Add
                        </Button>
                    </div>
                </div>
            </Section>

            {/* Allowlisted Guest Devices */}
            <Section
                title="Allowlisted Room Controls (Default-Deny)"
                subtitle="Only devices explicitly added below are visible or controllable by guests. Thermostats are strictly clamped server-side to your min/max °F band."
            >
                <div className="space-y-3">
                    <div className="flex flex-wrap gap-2">
                        <select
                            value={selectedDeviceToAdd}
                            onChange={(e) => setSelectedDeviceToAdd(e.target.value)}
                            className="h-9 min-w-[220px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
                        >
                            <option value="">Select a light, switch, or thermostat to allow…</option>
                            {eligibleDevices.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} ({r.kind})
                                </option>
                            ))}
                        </select>
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={!selectedDeviceToAdd}
                            onClick={addAllowedDevice}
                        >
                            <Plus className="h-3.5 w-3.5" /> Allow Device
                        </Button>
                    </div>

                    {cfg.allowed_devices.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-muted)]">
                            No smart-home devices shared with guests yet (read-only info &amp; search portal).
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {cfg.allowed_devices.map((dev, idx) => {
                                const real = resourceById.get(dev.resource_id);
                                return (
                                    <div
                                        key={dev.resource_id}
                                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3 text-xs"
                                    >
                                        <div className="flex min-w-[180px] flex-1 items-center gap-2">
                                            {dev.allow_climate ? (
                                                <Thermometer className="h-4 w-4 text-[var(--accent)]" />
                                            ) : (
                                                <Lightbulb className="h-4 w-4 text-[var(--accent)]" />
                                            )}
                                            <input
                                                value={dev.label ?? real?.name ?? ""}
                                                onChange={(e) =>
                                                    setCfg((p) => ({
                                                        ...p,
                                                        allowed_devices: p.allowed_devices.map((d, i) =>
                                                            i === idx ? { ...d, label: e.target.value } : d,
                                                        ),
                                                    }))
                                                }
                                                className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)]"
                                            />
                                        </div>

                                        {dev.allow_climate ? (
                                            <div className="flex items-center gap-1.5 font-mono text-[11px]">
                                                <span>Min °F</span>
                                                <input
                                                    type="number"
                                                    value={dev.min_temp_f ?? 65}
                                                    onChange={(e) =>
                                                        setCfg((p) => ({
                                                            ...p,
                                                            allowed_devices: p.allowed_devices.map((d, i) =>
                                                                i === idx
                                                                    ? {
                                                                          ...d,
                                                                          min_temp_f: Number(e.target.value),
                                                                      }
                                                                    : d,
                                                            ),
                                                        }))
                                                    }
                                                    className="h-8 w-14 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-center"
                                                />
                                                <span>Max °F</span>
                                                <input
                                                    type="number"
                                                    value={dev.max_temp_f ?? 75}
                                                    onChange={(e) =>
                                                        setCfg((p) => ({
                                                            ...p,
                                                            allowed_devices: p.allowed_devices.map((d, i) =>
                                                                i === idx
                                                                    ? {
                                                                          ...d,
                                                                          max_temp_f: Number(e.target.value),
                                                                      }
                                                                    : d,
                                                            ),
                                                        }))
                                                    }
                                                    className="h-8 w-14 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-center"
                                                />
                                            </div>
                                        ) : (
                                            <div className="flex items-center gap-3">
                                                <label className="inline-flex items-center gap-1">
                                                    <input
                                                        type="checkbox"
                                                        checked={dev.allow_power}
                                                        onChange={(e) =>
                                                            setCfg((p) => ({
                                                                ...p,
                                                                allowed_devices: p.allowed_devices.map(
                                                                    (d, i) =>
                                                                        i === idx
                                                                            ? {
                                                                                  ...d,
                                                                                  allow_power:
                                                                                      e.target.checked,
                                                                              }
                                                                            : d,
                                                                ),
                                                            }))
                                                        }
                                                    />
                                                    Power
                                                </label>
                                                <label className="inline-flex items-center gap-1">
                                                    <input
                                                        type="checkbox"
                                                        checked={dev.allow_brightness}
                                                        onChange={(e) =>
                                                            setCfg((p) => ({
                                                                ...p,
                                                                allowed_devices: p.allowed_devices.map(
                                                                    (d, i) =>
                                                                        i === idx
                                                                            ? {
                                                                                  ...d,
                                                                                  allow_brightness:
                                                                                      e.target.checked,
                                                                              }
                                                                            : d,
                                                                ),
                                                            }))
                                                        }
                                                    />
                                                    Dimmer
                                                </label>
                                            </div>
                                        )}

                                        <button
                                            type="button"
                                            onClick={() =>
                                                setCfg((p) => ({
                                                    ...p,
                                                    allowed_devices: p.allowed_devices.filter(
                                                        (_, i) => i !== idx,
                                                    ),
                                                }))
                                            }
                                            className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </Section>

            {/* Curated Guest Links, House Notes & Wi-Fi Card */}
            <div className="grid gap-5 lg:grid-cols-2">
                <Section
                    title="Curated Links & Local Services"
                    subtitle="Share Plex/Jellyfin, neighborhood guides, or local apps with guests."
                >
                    <div className="space-y-3">
                        {cfg.links.map((link, idx) => (
                            <div
                                key={link.id}
                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3 py-2 text-xs"
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                        <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        <span className="truncate">{link.name}</span>
                                    </div>
                                    <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                        {link.url}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setCfg((p) => ({
                                            ...p,
                                            links: p.links.filter((_, i) => i !== idx),
                                        }))
                                    }
                                    className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        ))}
                        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-3">
                            <div className="grid gap-2 sm:grid-cols-2">
                                <input
                                    value={newLinkName}
                                    onChange={(e) => setNewLinkName(e.target.value)}
                                    placeholder="Link name (e.g. Movie Library)"
                                    className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                                />
                                <input
                                    value={newLinkCat}
                                    onChange={(e) => setNewLinkCat(e.target.value)}
                                    placeholder="Category"
                                    className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                                />
                            </div>
                            <input
                                value={newLinkUrl}
                                onChange={(e) => setNewLinkUrl(e.target.value)}
                                placeholder="https://media.home.local"
                                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs"
                            />
                            <div className="flex gap-2">
                                <input
                                    value={newLinkDesc}
                                    onChange={(e) => setNewLinkDesc(e.target.value)}
                                    placeholder="Short description (optional)"
                                    className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                                />
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                        if (!newLinkName.trim() || !/^https?:\/\//i.test(newLinkUrl.trim())) {
                                            toast.err("Enter a link name and valid http(s):// URL");
                                            return;
                                        }
                                        setCfg((p) => ({
                                            ...p,
                                            links: [
                                                ...p.links,
                                                {
                                                    id: `link-${Date.now().toString(36)}`,
                                                    name: newLinkName.trim(),
                                                    url: newLinkUrl.trim(),
                                                    description: newLinkDesc.trim(),
                                                    category: newLinkCat.trim() || "Quick Link",
                                                },
                                            ],
                                        }));
                                        setNewLinkName("");
                                        setNewLinkUrl("");
                                        setNewLinkDesc("");
                                    }}
                                >
                                    <Plus className="h-3.5 w-3.5" /> Add
                                </Button>
                            </div>
                        </div>
                    </div>
                </Section>

                <Section
                    title="House Guide & Guest Wi-Fi Card"
                    subtitle="Helpful cards shown on the landing page (TV, coffee, local food, Wi-Fi QR)."
                >
                    <div className="space-y-3">
                        <div className="grid gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3 sm:grid-cols-2">
                            <input
                                value={cfg.wifi_ssid}
                                onChange={(e) => setCfg((p) => ({ ...p, wifi_ssid: e.target.value }))}
                                placeholder="Guest Wi-Fi SSID (optional)"
                                className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                            />
                            <input
                                value={cfg.wifi_password}
                                onChange={(e) => setCfg((p) => ({ ...p, wifi_password: e.target.value }))}
                                placeholder="Guest Wi-Fi Password"
                                className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs"
                            />
                        </div>

                        {cfg.house_notes.map((note, idx) => (
                            <div
                                key={note.id}
                                className="flex items-start justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3 text-xs"
                            >
                                <div className="min-w-0">
                                    <div className="font-semibold text-[var(--text-primary)]">
                                        {note.title}
                                    </div>
                                    <p className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                                        {note.body}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setCfg((p) => ({
                                            ...p,
                                            house_notes: p.house_notes.filter((_, i) => i !== idx),
                                        }))
                                    }
                                    className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        ))}

                        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-3">
                            <div className="flex gap-2">
                                <input
                                    value={newNoteTitle}
                                    onChange={(e) => setNewNoteTitle(e.target.value)}
                                    placeholder="Note title (e.g. Local Coffee & Food)"
                                    className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                                />
                                <select
                                    value={newNoteIcon}
                                    onChange={(e) => setNewNoteIcon(e.target.value)}
                                    className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs"
                                >
                                    <option value="info">Info</option>
                                    <option value="tv">TV</option>
                                    <option value="coffee">Coffee</option>
                                    <option value="food">Food</option>
                                    <option value="local">Local</option>
                                    <option value="wifi">Wi-Fi</option>
                                    <option value="home">Home</option>
                                </select>
                            </div>
                            <div className="flex gap-2">
                                <textarea
                                    rows={2}
                                    value={newNoteBody}
                                    onChange={(e) => setNewNoteBody(e.target.value)}
                                    placeholder="Details for your guests…"
                                    className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-xs"
                                />
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    className="self-end"
                                    onClick={() => {
                                        if (!newNoteTitle.trim() || !newNoteBody.trim()) return;
                                        setCfg((p) => ({
                                            ...p,
                                            house_notes: [
                                                ...p.house_notes,
                                                {
                                                    id: `note-${Date.now().toString(36)}`,
                                                    title: newNoteTitle.trim(),
                                                    body: newNoteBody.trim(),
                                                    icon: newNoteIcon,
                                                },
                                            ],
                                        }));
                                        setNewNoteTitle("");
                                        setNewNoteBody("");
                                    }}
                                >
                                    <Plus className="h-3.5 w-3.5" /> Add
                                </Button>
                            </div>
                        </div>
                    </div>
                </Section>
            </div>

            <GuestPassesManager
                baseGuestUrl={
                    cfg.public_url?.trim() ? cfg.public_url.trim().replace(/\/$/, "") : `${origin}/guest`
                }
            />
        </div>
    );
}

export function GuestPortalAdminCard() {
    const { data, isLoading } = useQuery({
        queryKey: ["admin-guest-portal"],
        queryFn: api.getAdminGuestPortal,
    });
    const { data: resources = [] } = useQuery(sentinelQueries.resources());

    if (isLoading || !data) {
        return (
            <Section title="Guest Portal">
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                    Loading Guest Portal settings…
                </div>
            </Section>
        );
    }

    return (
        <GuestPortalEditorForm
            key={data.config.pass_token}
            initial={data.config}
            dedicatedGuestAddr={data.dedicated_guest_listen_addr}
            resources={resources}
        />
    );
}
