import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Baby,
    Check,
    Clock,
    Copy,
    ExternalLink,
    KeyRound,
    Lightbulb,
    Loader2,
    Lock,
    Minus,
    Moon,
    Phone,
    Plus,
    Power,
    QrCode,
    Radio,
    Search,
    ShieldAlert,
    ShieldCheck,
    Sparkles,
    Thermometer,
    Wifi,
    Zap,
} from "lucide-react";
import QRCode from "qrcode";
import {
    api,
    type GuestDeviceView,
    type GuestPortalPublicResponse,
    type GuestSearchEngine,
    type GuestSectionId,
} from "../api/client";
import { resolveGuestNoteIcon } from "../components/GuestPortalBuilder";
import { HatchControlPanel } from "../components/HatchControlPanel";
import { SentinelLogo } from "../components/SentinelLogo";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { BUILTIN_THEMES, DEFAULT_APPEARANCE, DEFAULT_THEME, applyThemeToDocument } from "../theme/themes";

const GUEST_PASS_STORAGE_KEY = "sentinel.guest.pass.v1";
const GUEST_PIN_STORAGE_KEY = "sentinel.guest.pin.v1";

interface UniFiCaptiveContext {
    mac: string;
    apMac?: string;
    ssid?: string;
    continueUrl?: string;
    alreadyAuthorized?: boolean;
    authorizedMins?: number;
}

const OS_CAPTIVE_PROBE_HOSTS = [
    "captive.apple.com",
    "netcts.cdn-apple.com",
    "connectivitycheck.gstatic.com",
    "clients3.google.com",
    "msftconnecttest.com",
    "msftncsi.com",
    "detectportal.firefox.com",
    "neverssl.com",
];

function isOsCaptiveProbeUrl(urlStr: string): boolean {
    try {
        const host = new URL(urlStr).hostname.toLowerCase();
        return OS_CAPTIVE_PROBE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
    } catch {
        return true;
    }
}

function readUniFiCaptiveContext(): UniFiCaptiveContext | null {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    const ssid = params.get("ssid")?.trim() || undefined;
    const rawUrl = params.get("url")?.trim() || "";
    const continueUrl =
        (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) && !isOsCaptiveProbeUrl(rawUrl)
            ? rawUrl
            : undefined;

    if (params.get("authorized") === "1") {
        const mins = Number(params.get("mins") ?? "1440");
        return {
            mac: "",
            ssid,
            continueUrl,
            alreadyAuthorized: true,
            authorizedMins: Number.isFinite(mins) && mins > 0 ? mins : 1440,
        };
    }

    const rawMac = (params.get("id") ?? params.get("mac") ?? "").trim();
    if (!/^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/.test(rawMac)) {
        return null;
    }
    const apMac = params.get("ap")?.trim() || undefined;
    return {
        mac: rawMac.replaceAll("-", ":").toLowerCase(),
        apMac: apMac && /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/.test(apMac) ? apMac : undefined,
        ssid,
        continueUrl,
    };
}

function readInitialGuestCreds(): { pass: string; pin: string } {
    if (typeof window === "undefined") return { pass: "", pin: "" };
    const params = new URLSearchParams(window.location.search);
    const urlPass = params.get("pass")?.trim() ?? "";
    const urlPin = params.get("pin")?.trim() ?? "";
    if (urlPass) {
        try {
            window.sessionStorage.setItem(GUEST_PASS_STORAGE_KEY, urlPass);
            // Strip pass secret from visible URL bar after caching in sessionStorage
            params.delete("pass");
            const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}`;
            window.history.replaceState({}, "", cleanUrl);
        } catch {
            // ignore storage errors
        }
    }
    if (urlPin) {
        try {
            window.sessionStorage.setItem(GUEST_PIN_STORAGE_KEY, urlPin);
        } catch {
            // ignore
        }
    }
    let storedPass = "";
    let storedPin = "";
    try {
        storedPass = window.sessionStorage.getItem(GUEST_PASS_STORAGE_KEY) ?? "";
        storedPin = window.sessionStorage.getItem(GUEST_PIN_STORAGE_KEY) ?? "";
    } catch {
        // ignore
    }
    return { pass: urlPass || storedPass, pin: urlPin || storedPin };
}

function escapeWifiField(val: string): string {
    return val.replace(/([\\;,:"])/g, "\\$1");
}

const DEFAULT_GUEST_SECTIONS: GuestSectionId[] = ["devices", "links", "notes", "wifi"];

function GuestWeatherBadge({
    loc,
}: {
    loc: { label: string; latitude: number; longitude: number; unit: "F" | "C" };
}) {
    const { data } = useLocalWeather(loc);
    if (!data) return null;
    const cond = describeWmoCode(data.current.weatherCode);
    const Icon = cond.Icon;
    return (
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)]">
            <Icon className="h-4 w-4 text-[var(--accent)]" />
            <span className="font-mono font-semibold tabular-nums">
                {data.current.temperature}°{loc.unit}
            </span>
            <span className="text-[var(--text-muted)]">· {cond.label}</span>
            <span className="hidden text-[var(--text-muted)] sm:inline">· {loc.label}</span>
        </div>
    );
}

function GuestWifiTile({ ssid, password, security }: { ssid: string; password: string; security: string }) {
    const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        const payload =
            security === "nopass" || !password
                ? `WIFI:T:nopass;S:${escapeWifiField(ssid)};;`
                : `WIFI:T:WPA;S:${escapeWifiField(ssid)};P:${escapeWifiField(password)};;`;
        let cancelled = false;
        void QRCode.toDataURL(payload, { width: 180, margin: 1 })
            .then((url) => {
                if (!cancelled) setQrDataUrl(url);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [ssid, password, security]);

    return (
        <div className="sentinel-surface-card flex flex-col justify-between gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-5 sm:flex-row sm:items-center">
            <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
                    <Wifi className="h-3.5 w-3.5" />
                    Guest Wi-Fi
                </div>
                <div className="text-lg font-semibold text-[var(--text-primary)]">{ssid}</div>
                {password && (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-xs text-[var(--text-primary)]">
                            {password}
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                void navigator.clipboard.writeText(password).then(() => {
                                    setCopied(true);
                                    window.setTimeout(() => setCopied(false), 2000);
                                });
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            {copied ? (
                                <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                            ) : (
                                <Copy className="h-3.5 w-3.5" />
                            )}
                            {copied ? "Copied" : "Copy"}
                        </button>
                    </div>
                )}
                <p className="text-xs text-[var(--text-muted)]">
                    Scan the QR code with another phone camera to join instantly.
                </p>
            </div>
            {qrDataUrl && (
                <div className="shrink-0 self-start rounded-xl bg-white p-2 shadow-sm sm:self-center">
                    <img src={qrDataUrl} alt={`Wi-Fi QR code for ${ssid}`} className="h-28 w-28" />
                </div>
            )}
        </div>
    );
}

function GuestDeviceCard({
    device,
    onCommand,
    busy,
}: {
    device: GuestDeviceView;
    onCommand: (resourceId: string, commandName: string, input: Record<string, unknown>) => void;
    busy: boolean;
}) {
    const isOn = Boolean(device.state.on);
    const brightness =
        typeof device.state.brightness === "number" ? Math.round(device.state.brightness) : isOn ? 100 : 0;
    const currentTempF =
        typeof device.state.temperature_f === "number"
            ? Math.round(device.state.temperature_f)
            : typeof device.state.temperature_c === "number"
              ? Math.round((device.state.temperature_c * 9) / 5 + 32)
              : null;
    const targetTempF =
        typeof device.state.target_temp_f === "number"
            ? Math.round(device.state.target_temp_f)
            : typeof device.state.heat_setpoint_f === "number"
              ? Math.round(device.state.heat_setpoint_f)
              : typeof device.state.target_temp_c === "number"
                ? Math.round((device.state.target_temp_c * 9) / 5 + 32)
                : 70;
    const hvacMode = typeof device.state.mode === "string" ? device.state.mode : "auto";

    const [localBrightness, setLocalBrightness] = useState(brightness);

    if (device.allow_climate) {
        const clampedDown = Math.max(device.min_temp_f, targetTempF - 1);
        const clampedUp = Math.min(device.max_temp_f, targetTempF + 1);
        return (
            <div className="sentinel-surface-card rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Thermometer className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                                {device.name}
                            </div>
                            <div className="text-xs text-[var(--text-muted)]">
                                {currentTempF !== null ? `Currently ${currentTempF}°F · ` : ""}
                                Range {Math.round(device.min_temp_f)}°–{Math.round(device.max_temp_f)}°F
                            </div>
                        </div>
                    </div>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-[11px] uppercase text-[var(--text-secondary)]">
                        {hvacMode}
                    </span>
                </div>

                <div className="mt-4 flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-2.5">
                    <button
                        type="button"
                        disabled={busy || targetTempF <= device.min_temp_f}
                        onClick={() =>
                            onCommand(device.id, "climate.set_target_temperature", {
                                target_temp_f: clampedDown,
                            })
                        }
                        aria-label="Decrease temperature"
                        className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    >
                        <Minus className="h-4 w-4" />
                    </button>
                    <div className="text-center">
                        <div className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                            {targetTempF}°F
                        </div>
                        <div className="text-[10.5px] text-[var(--text-muted)]">Target</div>
                    </div>
                    <button
                        type="button"
                        disabled={busy || targetTempF >= device.max_temp_f}
                        onClick={() =>
                            onCommand(device.id, "climate.set_target_temperature", {
                                target_temp_f: clampedUp,
                            })
                        }
                        aria-label="Increase temperature"
                        className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    >
                        <Plus className="h-4 w-4" />
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="sentinel-surface-card rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4">
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                    <span
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                            isOn
                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        <Lightbulb className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-[var(--text-primary)]">
                            {device.name}
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                            {isOn ? (device.allow_brightness ? `On · ${brightness}%` : "On") : "Off"}
                        </div>
                    </div>
                </div>
                {device.allow_power && (
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => onCommand(device.id, "switch.set_state", { on: !isOn })}
                        className={`inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition active:scale-95 disabled:opacity-50 ${
                            isOn
                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                    >
                        <Power className="h-3.5 w-3.5" />
                        {isOn ? "On" : "Off"}
                    </button>
                )}
            </div>

            {device.allow_brightness && (
                <div className="mt-3.5 flex items-center gap-3">
                    <input
                        type="range"
                        min={0}
                        max={100}
                        value={localBrightness}
                        onChange={(e) => setLocalBrightness(Number(e.target.value))}
                        onMouseUp={() =>
                            onCommand(device.id, "light.set_brightness", { brightness: localBrightness })
                        }
                        onTouchEnd={() =>
                            onCommand(device.id, "light.set_brightness", { brightness: localBrightness })
                        }
                        className="h-2 flex-1 cursor-pointer accent-[var(--accent)]"
                    />
                    <span className="w-10 text-right font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                        {localBrightness}%
                    </span>
                </div>
            )}
        </div>
    );
}

export function GuestPortalPage() {
    const queryClient = useQueryClient();
    const [creds, setCreds] = useState<{ pass: string; pin: string }>(() => readInitialGuestCreds());
    const [captiveCtx] = useState<UniFiCaptiveContext | null>(() => readUniFiCaptiveContext());
    const [captiveAuthorizedMins, setCaptiveAuthorizedMins] = useState<number | null>(
        () => captiveCtx?.authorizedMins ?? null,
    );
    const [captiveActivating, setCaptiveActivating] = useState(false);
    const [captiveError, setCaptiveError] = useState<string | null>(null);
    const autoAuthAttemptedRef = useRef(Boolean(captiveCtx?.alreadyAuthorized));
    const [pinInput, setPinInput] = useState("");
    const [passInput, setPassInput] = useState("");
    const [searchQuery, setSearchQuery] = useState("");
    const [selectedEnginePrefix, setSelectedEnginePrefix] = useState<string | null>(null);
    const [clock, setClock] = useState(() =>
        new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
    );
    const [commandNotice, setCommandNotice] = useState<string | null>(null);

    useEffect(() => {
        const id = window.setInterval(() => {
            setClock(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
        }, 15_000);
        return () => window.clearInterval(id);
    }, []);

    // Dissolve the initial launch splash smoothly
    useEffect(() => {
        const splash = document.getElementById("sentinel-splash");
        if (!splash) return;
        const timer = window.setTimeout(() => {
            splash.dataset.state = "hidden";
            window.setTimeout(() => splash.remove(), 320);
        }, 120);
        return () => window.clearTimeout(timer);
    }, []);

    const {
        data: portal,
        isLoading,
        isError,
        error,
    } = useQuery<GuestPortalPublicResponse>({
        queryKey: ["guest-portal", creds.pass, creds.pin],
        queryFn: () =>
            api.getGuestPortal({
                pass: creds.pass || undefined,
                pin: creds.pin || undefined,
            }),
        refetchInterval: 15_000,
        retry: false,
    });

    // Apply the admin-configured Guest Portal theme
    useEffect(() => {
        const themeId = portal?.theme_id ?? "gruvbox-dark-medium";
        const theme = BUILTIN_THEMES.find((t) => t.id === themeId) ?? DEFAULT_THEME;
        applyThemeToDocument(theme, {
            ...DEFAULT_APPEARANCE,
            theme_id: theme.id,
            background_pattern: "dot-matrix",
        });
    }, [portal?.theme_id]);

    // Live realtime propagation (theme, config, notes, links, and allowlisted device state)
    useEffect(() => {
        if (typeof window === "undefined" || typeof EventSource === "undefined") return;
        let disposed = false;
        let es: EventSource | null = null;
        let retryTimer: number | null = null;

        const refreshPortal = () => {
            if (!disposed) {
                void queryClient.invalidateQueries({ queryKey: ["guest-portal"] });
            }
        };

        const connect = () => {
            if (disposed) return;
            const stream = new EventSource("/api/v1/guest/events");
            es = stream;
            stream.addEventListener("portal_updated", refreshPortal);
            stream.addEventListener("device_updated", refreshPortal);
            stream.onerror = () => {
                if (disposed || es !== stream) return;
                stream.close();
                es = null;
                retryTimer = window.setTimeout(connect, 3000);
            };
        };

        connect();
        const onVisible = () => {
            if (document.visibilityState === "visible") {
                refreshPortal();
            }
        };
        document.addEventListener("visibilitychange", onVisible);

        return () => {
            disposed = true;
            document.removeEventListener("visibilitychange", onVisible);
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            if (es) es.close();
        };
    }, [queryClient]);

    const cmdMut = useMutation({
        mutationFn: api.executeGuestCommand,
        onSuccess: () => {
            setCommandNotice("Updated!");
            window.setTimeout(() => setCommandNotice(null), 1800);
            void queryClient.invalidateQueries({ queryKey: ["guest-portal"] });
        },
        onError: (err) => {
            setCommandNotice(err instanceof Error ? err.message : "Could not update device");
            window.setTimeout(() => setCommandNotice(null), 3500);
        },
    });

    const captiveMut = useMutation({
        mutationFn: api.authorizeGuestWifi,
        onSuccess: (res) => {
            setCaptiveError(null);
            setCaptiveAuthorizedMins(res.minutes);
            // Trigger a real top-level navigation after UniFi applies the MAC allow rule (~900ms)
            // so iOS CNA / Android CaptivePortalLogin immediately re-probes captive.apple.com and
            // switches "Cancel" -> "Done" + activates Wi-Fi in the background without any user click!
            if (captiveCtx && !captiveCtx.alreadyAuthorized) {
                setCaptiveActivating(true);
                const next = new URLSearchParams();
                next.set("authorized", "1");
                next.set("mins", String(res.minutes));
                if (captiveCtx.ssid) next.set("ssid", captiveCtx.ssid);
                if (captiveCtx.continueUrl) next.set("url", captiveCtx.continueUrl);
                window.setTimeout(() => {
                    window.location.replace(`/guest?${next.toString()}`);
                }, 900);
            }
        },
        onError: (err) => {
            setCaptiveActivating(false);
            setCaptiveError(err instanceof Error ? err.message : "Could not authorize Wi-Fi access");
        },
    });

    const triggerCaptiveAuthorize = () => {
        if (!captiveCtx || !captiveCtx.mac || captiveMut.isPending) return;
        setCaptiveError(null);
        captiveMut.mutate({
            mac: captiveCtx.mac,
            ap_mac: captiveCtx.apMac,
            pass: creds.pass || undefined,
            pin: creds.pin || undefined,
        });
    };

    // When UniFi redirects a guest straight into Sentinel (/guest/s/<site>/?id=<mac>),
    // automatically authorize their Wi-Fi session once the Guest Portal is unlocked.
    const autoAuthorizeEnabled = portal?.captive?.auto_authorize ?? true;
    const isPortalUnlocked = Boolean(portal?.enabled && portal?.unlocked);
    const mutateCaptive = captiveMut.mutate;
    useEffect(() => {
        if (!captiveCtx || !captiveCtx.mac || captiveCtx.alreadyAuthorized) return;
        if (!isPortalUnlocked || !autoAuthorizeEnabled) return;
        if (autoAuthAttemptedRef.current) return;
        autoAuthAttemptedRef.current = true;
        mutateCaptive({
            mac: captiveCtx.mac,
            ap_mac: captiveCtx.apMac,
            pass: creds.pass || undefined,
            pin: creds.pin || undefined,
        });
    }, [autoAuthorizeEnabled, captiveCtx, creds.pass, creds.pin, isPortalUnlocked, mutateCaptive]);

    const engines: GuestSearchEngine[] = useMemo(
        () => portal?.search?.engines ?? [],
        [portal?.search?.engines],
    );
    const activeEngine = useMemo(() => {
        const wanted = selectedEnginePrefix ?? portal?.search?.default_engine ?? engines[0]?.prefix;
        return engines.find((e) => e.prefix === wanted) ?? engines[0] ?? null;
    }, [engines, portal?.search?.default_engine, selectedEnginePrefix]);

    const handleSearchSubmit = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = searchQuery.trim();
        if (!trimmed || !activeEngine) return;
        const target = activeEngine.url.includes("%s")
            ? activeEngine.url.replaceAll("%s", encodeURIComponent(trimmed))
            : `${activeEngine.url}${encodeURIComponent(trimmed)}`;
        if (captiveCtx) {
            window.location.assign(target);
            return;
        }
        const opened = window.open(target, "_blank", "noopener,noreferrer");
        if (!opened) {
            window.location.assign(target);
        }
    };

    const handleUnlock = (e: FormEvent) => {
        e.preventDefault();
        if (portal?.access_mode === "pin") {
            const clean = pinInput.trim();
            if (!clean) return;
            try {
                window.sessionStorage.setItem(GUEST_PIN_STORAGE_KEY, clean);
            } catch {
                // ignore
            }
            setCreds((prev) => ({ ...prev, pin: clean }));
        } else {
            const clean = passInput.trim();
            if (!clean) return;
            try {
                window.sessionStorage.setItem(GUEST_PASS_STORAGE_KEY, clean);
            } catch {
                // ignore
            }
            setCreds((prev) => ({ ...prev, pass: clean }));
        }
    };

    if (isLoading) {
        return (
            <div className="flex min-h-[var(--app-height)] items-center justify-center p-6">
                <div className="flex items-center gap-2.5 text-sm text-[var(--text-secondary)]">
                    <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
                    Loading Guest Portal…
                </div>
            </div>
        );
    }

    if (isError || !portal) {
        return (
            <div className="flex min-h-[var(--app-height)] items-center justify-center p-6">
                <div className="sentinel-surface-card max-w-md rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-7 text-center">
                    <SentinelLogo size={52} />
                    <h1 className="mt-4 text-xl font-semibold text-[var(--text-primary)]">
                        Guest Portal Unavailable
                    </h1>
                    <p className="mt-2 text-sm text-[var(--text-muted)]">
                        {error instanceof Error ? error.message : "Unable to reach the household portal."}
                    </p>
                </div>
            </div>
        );
    }

    if (!portal.enabled) {
        return (
            <div className="flex min-h-[var(--app-height)] items-center justify-center p-6">
                <div className="sentinel-surface-card max-w-md rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-7 text-center">
                    <SentinelLogo size={52} />
                    <h1 className="mt-4 text-xl font-semibold text-[var(--text-primary)]">
                        Guest Portal Is Off
                    </h1>
                    <p className="mt-2 text-sm text-[var(--text-muted)]">
                        Ask your host to enable the Guest Portal in Sentinel Settings.
                    </p>
                </div>
            </div>
        );
    }

    if (!portal.unlocked) {
        const isPin = portal.access_mode === "pin";
        return (
            <div className="flex min-h-[var(--app-height)] items-center justify-center p-5">
                <div className="sentinel-surface-card w-full max-w-md rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-7 shadow-[var(--shadow-md)]">
                    <div className="flex flex-col items-center text-center">
                        <SentinelLogo size={56} />
                        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                            {portal.title}
                        </h1>
                        <p className="mt-1 text-sm text-[var(--text-muted)]">{portal.subtitle}</p>
                    </div>

                    <form onSubmit={handleUnlock} className="mt-6 space-y-4">
                        <div>
                            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                                {isPin ? (
                                    <>
                                        <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        Enter House Guest PIN
                                    </>
                                ) : (
                                    <>
                                        <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        Scan Guest QR Code or Enter Pass Code
                                    </>
                                )}
                            </label>
                            <input
                                type={isPin ? "password" : "text"}
                                inputMode={isPin ? "numeric" : "text"}
                                autoComplete="off"
                                value={isPin ? pinInput : passInput}
                                onChange={(e) =>
                                    isPin ? setPinInput(e.target.value) : setPassInput(e.target.value)
                                }
                                placeholder={isPin ? "4–8 digit PIN" : "Guest pass code"}
                                className="h-12 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 font-mono text-base text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>

                        {portal.pass_expired ? (
                            <div className="rounded-xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-3.5 py-2.5 text-xs text-[var(--status-warn)]">
                                {portal.expired_pass_label
                                    ? `The "${portal.expired_pass_label}" pass has expired or been revoked.`
                                    : "This guest pass has expired or been revoked."}{" "}
                                Ask your host for a fresh pass.
                            </div>
                        ) : (
                            portal.invalid_credential && (
                                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3.5 py-2.5 text-xs text-[var(--status-err)]">
                                    That {isPin ? "PIN" : "pass code"} didn&apos;t match — please try again.
                                </div>
                            )
                        )}

                        <button
                            type="submit"
                            className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-fg)] transition hover:bg-[var(--accent-hover)] active:scale-[0.98]"
                        >
                            <Lock className="h-4 w-4" />
                            Unlock Guest Portal
                        </button>
                    </form>
                </div>
            </div>
        );
    }

    const devices = portal.devices ?? [];
    const links = portal.links ?? [];
    const notes = portal.house_notes ?? [];
    const isSitterPass = portal.active_pass?.pass_type === "sitter";
    const sitter = portal.babysitter ?? null;
    const hatchDevices = devices.filter((d) => d.is_hatch || d.allow_hatch);
    const sensorDevices = devices.filter(
        (d) => !d.is_hatch && !d.allow_hatch && (d.kind === "sensor" || d.read_only),
    );
    const standardDevices = devices.filter(
        (d) => !d.is_hatch && !d.allow_hatch && d.kind !== "sensor" && !d.read_only,
    );
    const formatBedtime = (hhmm?: string) => {
        if (!hhmm || !hhmm.includes(":")) return hhmm ?? "";
        const [hRaw, mRaw] = hhmm.split(":");
        const h = Number(hRaw);
        const m = Number(mRaw);
        if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
        const suffix = h >= 12 ? "PM" : "AM";
        const h12 = h % 12 || 12;
        return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
    };
    const hiddenSections = new Set<GuestSectionId>(portal.hidden_sections ?? []);
    const sectionOrder: GuestSectionId[] = [];
    for (const s of portal.section_order ?? DEFAULT_GUEST_SECTIONS) {
        if (DEFAULT_GUEST_SECTIONS.includes(s) && !sectionOrder.includes(s)) {
            sectionOrder.push(s);
        }
    }
    for (const s of DEFAULT_GUEST_SECTIONS) {
        if (!sectionOrder.includes(s)) sectionOrder.push(s);
    }
    const showClock = portal.show_clock ?? true;
    const heroBadge = portal.hero_badge?.trim() || "Guest Access";
    const footerText =
        portal.footer_text !== undefined
            ? portal.footer_text
            : "Hosted privately on this home network · Powered by Sentinel";

    return (
        <div className="safe-pt safe-pb min-h-[var(--app-height)] overflow-y-auto px-3.5 sm:px-6 lg:px-8">
            <div
                className={`mx-auto max-w-4xl space-y-5 pb-12 sm:space-y-6 ${
                    captiveCtx ? "pt-4" : "pt-6 sm:pt-10"
                }`}
            >
                {/* Welcome Hero */}
                <header className="sentinel-surface-card rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/94 p-5 shadow-[var(--shadow-sm)] sm:rounded-3xl sm:p-7">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                            <SentinelLogo size={40} />
                            <div className="min-w-0">
                                <div className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                    <Sparkles className="h-3 w-3" />
                                    {portal.active_pass
                                        ? `${portal.active_pass.label} · ${portal.active_pass.pass_type}`
                                        : captiveCtx?.ssid || heroBadge}
                                </div>
                                <h1 className="truncate text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-3xl">
                                    {portal.title}
                                </h1>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                            {showClock && (
                                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-1 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)]">
                                    {clock}
                                </span>
                            )}
                            {portal.weather_location && <GuestWeatherBadge loc={portal.weather_location} />}
                        </div>
                    </div>

                    {portal.subtitle && (
                        <p className="mt-2.5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                            {portal.subtitle}
                        </p>
                    )}

                    {/* Compact Native UniFi External Captive Portal Status Strip */}
                    {captiveCtx && (
                        <div
                            className={`mt-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2.5 ${
                                captiveAuthorizedMins !== null
                                    ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/55"
                                    : "border-[var(--accent)]/40 bg-[var(--accent-soft)]/50"
                            }`}
                        >
                            <div className="flex min-w-0 items-center gap-2.5">
                                <div
                                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                                        captiveAuthorizedMins !== null
                                            ? "bg-[var(--status-ok)] text-[var(--accent-fg)]"
                                            : "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    }`}
                                >
                                    {captiveMut.isPending || captiveActivating ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : captiveAuthorizedMins !== null ? (
                                        <Check className="h-3.5 w-3.5" />
                                    ) : (
                                        <Wifi className="h-3.5 w-3.5" />
                                    )}
                                </div>
                                <div className="min-w-0">
                                    <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                        {captiveMut.isPending || captiveActivating
                                            ? `Activating ${captiveCtx.ssid || "Guest Wi-Fi"}…`
                                            : captiveAuthorizedMins !== null
                                              ? `Wi-Fi Connected · ${
                                                    captiveAuthorizedMins >= 60
                                                        ? `${Math.round(captiveAuthorizedMins / 60)}h`
                                                        : `${captiveAuthorizedMins}m`
                                                } pass`
                                              : `Connect to ${captiveCtx.ssid || "Guest Wi-Fi"}`}
                                    </div>
                                    {captiveError && (
                                        <div className="text-[11px] text-[var(--status-err)]">
                                            {captiveError}
                                        </div>
                                    )}
                                </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                                {captiveAuthorizedMins === null ? (
                                    <button
                                        type="button"
                                        disabled={captiveMut.isPending}
                                        onClick={triggerCaptiveAuthorize}
                                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] transition hover:bg-[var(--accent-hover)] disabled:opacity-60"
                                    >
                                        <Wifi className="h-3.5 w-3.5" />
                                        {captiveMut.isPending ? "Authorizing…" : "Connect"}
                                    </button>
                                ) : captiveCtx.continueUrl ? (
                                    <a
                                        href={captiveCtx.continueUrl}
                                        className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                    >
                                        Continue
                                        <ExternalLink className="h-3 w-3" />
                                    </a>
                                ) : (
                                    <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                        Ready to browse
                                    </span>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Network-Controlled Search Engine */}
                    {portal.search?.enabled && engines.length > 0 && (
                        <form onSubmit={handleSearchSubmit} className="mt-4 space-y-2">
                            <div className="flex items-center gap-1.5 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-1 shadow-xs focus-within:border-[var(--accent)]">
                                <Search className="ml-2.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                <input
                                    type="search"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder={`Search ${activeEngine?.name ?? "Web"}…`}
                                    className="h-10 min-w-0 flex-1 bg-transparent px-1 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                                />
                                <button
                                    type="submit"
                                    className="h-9 shrink-0 cursor-pointer rounded-xl bg-[var(--accent)] px-3.5 text-xs font-semibold text-[var(--accent-fg)] transition hover:bg-[var(--accent-hover)]"
                                >
                                    Go
                                </button>
                            </div>
                            {engines.length > 1 && (
                                <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5">
                                    {engines.map((eng) => {
                                        const isSelected = activeEngine?.prefix === eng.prefix;
                                        return (
                                            <button
                                                key={eng.prefix}
                                                type="button"
                                                onClick={() => setSelectedEnginePrefix(eng.prefix)}
                                                className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition ${
                                                    isSelected
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {eng.name}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </form>
                    )}
                </header>

                {/* Dedicated Babysitter Mode Dashboard (Hatch Rest + Nursery Temp + Emergency Contacts · Zero Cameras) */}
                {(isSitterPass || hatchDevices.length > 0 || sensorDevices.length > 0) && (
                    <section className="space-y-4">
                        {isSitterPass && sitter && (
                            <div className="sentinel-surface-card space-y-4 rounded-[24px] border border-[var(--accent)]/35 bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sm)]">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="flex items-center gap-3">
                                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]">
                                            <Baby className="h-5 w-5" />
                                        </div>
                                        <div>
                                            <div className="inline-flex items-center gap-1.5 text-[10.5px] font-bold tracking-wider text-[var(--accent)] uppercase">
                                                <ShieldCheck className="h-3 w-3" />
                                                Babysitter Mode · Scoped Access
                                            </div>
                                            <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
                                                {sitter.child_name
                                                    ? `${sitter.child_name}'s Evening Guide`
                                                    : "Evening Care & Nursery Guide"}
                                            </h2>
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {sitter.bedtime_hhmm && (
                                            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1 text-xs font-semibold text-[var(--accent)]">
                                                <Moon className="h-3.5 w-3.5" />
                                                Bedtime {formatBedtime(sitter.bedtime_hhmm)}
                                            </span>
                                        )}
                                        {portal.active_pass?.expires_at && (
                                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
                                                <Clock className="h-3 w-3" />
                                                Until{" "}
                                                {new Date(portal.active_pass.expires_at).toLocaleTimeString(
                                                    [],
                                                    {
                                                        hour: "numeric",
                                                        minute: "2-digit",
                                                    },
                                                )}
                                            </span>
                                        )}
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    {sitter.bedtime_routine && (
                                        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5">
                                            <div className="flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                                <Moon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                Bedtime Routine
                                            </div>
                                            <p className="mt-1.5 whitespace-pre-line text-[13px] leading-relaxed text-[var(--text-primary)]">
                                                {sitter.bedtime_routine}
                                            </p>
                                        </div>
                                    )}
                                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5">
                                        <div className="flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                            <Radio className="h-3.5 w-3.5 text-[var(--status-info)]" />
                                            Dedicated Baby Monitor
                                        </div>
                                        <p className="mt-1.5 whitespace-pre-line text-[13px] leading-relaxed text-[var(--text-primary)]">
                                            {sitter.monitor_notes ||
                                                "No Wi-Fi cameras in the nursery — use the dedicated handheld baby monitor."}
                                        </p>
                                    </div>
                                </div>

                                {(sitter.allergies_notes || sitter.house_address) && (
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                        {sitter.allergies_notes && (
                                            <div className="rounded-2xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] p-3 text-xs text-[var(--text-primary)]">
                                                <span className="font-bold text-[var(--status-warn)]">
                                                    Notes / Allergies:{" "}
                                                </span>
                                                <span className="whitespace-pre-line">
                                                    {sitter.allergies_notes}
                                                </span>
                                            </div>
                                        )}
                                        {sitter.house_address && (
                                            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-3 text-xs text-[var(--text-primary)]">
                                                <span className="font-bold text-[var(--text-muted)]">
                                                    House Address (for 911):{" "}
                                                </span>
                                                <span>{sitter.house_address}</span>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {sitter.emergency_contacts && sitter.emergency_contacts.length > 0 && (
                                    <div className="space-y-2">
                                        <div className="text-[11px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                            1-Tap Emergency Contacts
                                        </div>
                                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                            {sitter.emergency_contacts.map((c, idx) => (
                                                <a
                                                    key={`${c.name}-${idx}`}
                                                    href={`tel:${c.phone.replace(/[^\d+*#]/g, "")}`}
                                                    className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] px-3.5 py-2.5 no-underline transition hover:brightness-105 active:scale-[0.98]"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="truncate text-[13.5px] font-bold text-[var(--text-primary)]">
                                                            {c.name}
                                                        </div>
                                                        <div className="truncate text-[11.5px] text-[var(--text-secondary)]">
                                                            {c.role ? `${c.role} · ` : ""}
                                                            {c.phone}
                                                        </div>
                                                    </div>
                                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--status-ok)] text-[var(--accent-fg)] shadow-xs">
                                                        <Phone className="h-4 w-4" />
                                                    </span>
                                                </a>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Live Read-Only Nursery Room Sensors */}
                        {sensorDevices.length > 0 && (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                {sensorDevices.map((sensor) => {
                                    const tempF =
                                        typeof sensor.state.temperature_f === "number"
                                            ? sensor.state.temperature_f
                                            : typeof sensor.state.current_temp_f === "number"
                                              ? sensor.state.current_temp_f
                                              : typeof sensor.state.temperature_c === "number"
                                                ? Math.round((sensor.state.temperature_c * 9) / 5 + 32)
                                                : null;
                                    const humidity =
                                        typeof sensor.state.humidity === "number"
                                            ? Math.round(sensor.state.humidity)
                                            : typeof sensor.state.humidity_pct === "number"
                                              ? Math.round(sensor.state.humidity_pct)
                                              : null;
                                    const comfortLabel =
                                        tempF !== null
                                            ? tempF < 67
                                                ? "Cool"
                                                : tempF > 73
                                                  ? "Warm"
                                                  : "Ideal Sleep Temp"
                                            : "Live Sensor";
                                    return (
                                        <div
                                            key={sensor.id}
                                            className="sentinel-surface-card flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4"
                                        >
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                                                    <Thermometer className="h-3.5 w-3.5 text-[var(--status-info)]" />
                                                    <span>{sensor.name}</span>
                                                </div>
                                                <div className="mt-1 flex items-baseline gap-2">
                                                    <span className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
                                                        {tempF !== null ? `${Math.round(tempF)}°F` : "—"}
                                                    </span>
                                                    {humidity !== null && (
                                                        <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                                                            {humidity}% RH
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                            <span className="rounded-full border border-[var(--status-info)]/35 bg-[var(--status-info-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--status-info)]">
                                                {comfortLabel}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* Full Hatch Rest Sleep Machine Control Panel */}
                        {hatchDevices.map((hatch) => (
                            <div
                                key={hatch.id}
                                className="sentinel-surface-card rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4 sm:p-5"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <Moon className="h-4 w-4 text-[var(--accent)]" />
                                        <h3 className="text-[15px] font-bold text-[var(--text-primary)]">
                                            {hatch.name}
                                        </h3>
                                    </div>
                                    {commandNotice && (
                                        <span className="text-xs font-medium text-[var(--accent)]">
                                            {commandNotice}
                                        </span>
                                    )}
                                </div>
                                <HatchControlPanel
                                    state={hatch.state}
                                    busy={cmdMut.isPending}
                                    onCommand={(commandName, input) =>
                                        cmdMut.mutate({
                                            resource_id: hatch.id,
                                            command_name: commandName,
                                            input,
                                            pass: creds.pass || undefined,
                                            pin: creds.pin || undefined,
                                        })
                                    }
                                />
                            </div>
                        ))}
                    </section>
                )}

                {/* Admin-Ordered Portal Sections */}
                {sectionOrder.map((sec) => {
                    if (hiddenSections.has(sec)) return null;

                    if (sec === "devices" && standardDevices.length > 0) {
                        return (
                            <section key="devices" className="space-y-3">
                                <div className="flex items-center justify-between">
                                    <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        {isSitterPass ? "Approved Room Lights & Controls" : "Room Controls"}
                                    </h2>
                                    {commandNotice && (
                                        <span className="text-xs font-medium text-[var(--accent)]">
                                            {commandNotice}
                                        </span>
                                    )}
                                </div>
                                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                                    {standardDevices.map((dev) => (
                                        <GuestDeviceCard
                                            key={dev.id}
                                            device={dev}
                                            busy={cmdMut.isPending}
                                            onCommand={(resourceId, commandName, input) =>
                                                cmdMut.mutate({
                                                    resource_id: resourceId,
                                                    command_name: commandName,
                                                    input,
                                                    pass: creds.pass || undefined,
                                                    pin: creds.pin || undefined,
                                                })
                                            }
                                        />
                                    ))}
                                </div>
                            </section>
                        );
                    }

                    if (sec === "links" && links.length > 0) {
                        return (
                            <section key="links" className="space-y-3">
                                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Services &amp; Quick Links
                                </h2>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                    {links.map((link) => (
                                        <a
                                            key={link.id}
                                            href={link.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="sentinel-surface-card group flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4 no-underline transition hover:border-[var(--accent)]/60"
                                        >
                                            <div>
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="truncate text-sm font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                        {link.name}
                                                    </span>
                                                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                                                </div>
                                                {link.description && (
                                                    <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                                                        {link.description}
                                                    </p>
                                                )}
                                            </div>
                                            {link.category && (
                                                <span className="mt-3 self-start rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                                                    {link.category}
                                                </span>
                                            )}
                                        </a>
                                    ))}
                                </div>
                            </section>
                        );
                    }

                    if (sec === "notes" && notes.length > 0) {
                        return (
                            <section key="notes" className="space-y-3">
                                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    House Guide
                                </h2>
                                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                                    {notes.map((note) => {
                                        const Icon = resolveGuestNoteIcon(note.icon);
                                        return (
                                            <div
                                                key={note.id}
                                                className={`sentinel-surface-card rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4 ${
                                                    note.span === "full" ? "sm:col-span-2" : ""
                                                }`}
                                            >
                                                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                                                    <Icon className="h-4 w-4 text-[var(--accent)]" />
                                                    <span>{note.title}</span>
                                                </div>
                                                <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-[var(--text-secondary)]">
                                                    {note.body}
                                                </p>
                                            </div>
                                        );
                                    })}
                                </div>
                            </section>
                        );
                    }

                    if (sec === "wifi" && portal.wifi) {
                        return (
                            <GuestWifiTile
                                key="wifi"
                                ssid={portal.wifi.ssid}
                                password={portal.wifi.password}
                                security={portal.wifi.security}
                            />
                        );
                    }

                    return null;
                })}

                {/* Safe Read-Only House Binder Cheat Sheet (when enabled on Sitter/Contractor/Guest Pass) */}
                {portal.house_binder && (
                    <section className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Emergency Shutoffs &amp; Breaker Reference
                            </h2>
                            {portal.active_pass?.expires_at && (
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                    Valid until{" "}
                                    {new Date(portal.active_pass.expires_at).toLocaleString([], {
                                        month: "short",
                                        day: "numeric",
                                        hour: "numeric",
                                        minute: "2-digit",
                                    })}
                                </span>
                            )}
                        </div>
                        {portal.house_binder.emergency_shutoffs.length > 0 && (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                {portal.house_binder.emergency_shutoffs.map((item) => (
                                    <div
                                        key={item.id}
                                        className="sentinel-surface-card rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4"
                                    >
                                        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                                            <ShieldAlert className="h-4 w-4 text-[var(--accent)]" />
                                            <span>{item.name}</span>
                                        </div>
                                        {item.location && (
                                            <div className="mt-1 text-xs font-medium text-[var(--text-secondary)]">
                                                Location: {item.location}
                                            </div>
                                        )}
                                        {item.purpose && (
                                            <p className="mt-1 text-xs text-[var(--text-muted)]">
                                                {item.purpose}
                                            </p>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                        {portal.house_binder.breakers.length > 0 && (
                            <div className="sentinel-surface-card rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4">
                                <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                    <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Electrical Breaker Labels
                                </div>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                    {portal.house_binder.breakers.slice(0, 18).map((b) => (
                                        <div
                                            key={b.id}
                                            className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 px-3 py-2 text-xs"
                                        >
                                            <div className="font-semibold text-[var(--text-primary)]">
                                                {b.label}
                                            </div>
                                            <div className="font-mono text-[11px] text-[var(--text-muted)]">
                                                Slot {b.positions.length > 0 ? b.positions.join("/") : "—"}
                                                {b.amperes ? ` · ${b.amperes}A` : ""}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </section>
                )}

                {footerText.trim() && (
                    <footer className="pt-2 text-center text-[11px] text-[var(--text-muted)]">
                        {footerText}
                    </footer>
                )}
            </div>
        </div>
    );
}
