import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Check,
    Clock,
    Copy,
    Eye,
    EyeOff,
    Loader2,
    Maximize2,
    QrCode,
    RefreshCw,
    Share2,
    ShieldCheck,
    Smartphone,
    Timer,
    Wifi,
    WifiOff,
    X,
} from "lucide-react";
import QRCode from "qrcode";
import { api, sentinelQueries, type Resource } from "../api/client";
import { shellApi } from "../api/shellApi";
import { hapticTap, shareNativeOrCopy } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { hasCap } from "./LightControls";
import { Badge, Button, IosSwitch, ModalDialog, Section } from "./ui";

export interface UniFiWlanClient {
    name: string;
    hostname?: string | null;
    mac?: string | null;
    ip?: string | null;
    signal_dbm?: number | null;
    uptime_sec?: number | null;
    oui?: string | null;
}

export interface UniFiWlanInfo {
    id: string;
    name: string;
    enabled: boolean;
    is_guest: boolean;
    security: string;
    hide_ssid: boolean;
    wpa3_support: boolean;
    client_count: number;
    passphrase?: string;
    clients: UniFiWlanClient[];
}

interface GuestWifiSchedulePref {
    enabled?: boolean;
    resource_id?: string | null;
    wlan_id?: string | null;
    wlan_name?: string | null;
    expires_at_ms?: number | null;
    rotate_on_expire?: boolean;
}

function formatCountdown(expiresAtMs: number, nowMs: number): string {
    const remainingSec = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
    if (remainingSec < 60) return "<1m";
    const days = Math.floor(remainingSec / 86400);
    const hours = Math.floor((remainingSec % 86400) / 3600);
    const mins = Math.floor((remainingSec % 3600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
}

function formatUptimeShort(sec?: number | null): string {
    if (!sec || sec < 60) return "just joined";
    const hours = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
}

function computePresetExpiryMs(preset: "2h" | "4h" | "tonight" | "weekend"): number {
    const now = Date.now();
    if (preset === "2h") return now + 2 * 3_600_000;
    if (preset === "4h") return now + 4 * 3_600_000;
    if (preset === "weekend") return now + 48 * 3_600_000;
    const tonight = new Date();
    tonight.setHours(23, 30, 0, 0);
    if (tonight.getTime() - now < 30 * 60_000) {
        return now + 4 * 3_600_000;
    }
    return tonight.getTime();
}

const FRIENDLY_WORDS = [
    "Cedar",
    "Harbor",
    "Maple",
    "Summit",
    "Meadow",
    "River",
    "Lantern",
    "Pine",
    "Pebble",
    "Breeze",
    "Willow",
    "Canyon",
    "Cove",
    "Birch",
    "Meadow",
    "Beacon",
];

function generateFriendlyPassphrase(): string {
    const pick = () => FRIENDLY_WORDS[Math.floor(Math.random() * FRIENDLY_WORDS.length)] ?? "Cedar";
    const w1 = pick();
    let w2 = pick();
    if (w2 === w1) w2 = "Harbor";
    const num = Math.floor(1000 + Math.random() * 9000);
    return `${w1}-${w2}-${num}`;
}

function escapeWifiField(raw: string): string {
    return raw.replace(/([\\;,:"])/g, "\\$1");
}

export function buildWifiQrPayload({
    ssid,
    passphrase,
    security,
    hidden,
}: {
    ssid: string;
    passphrase: string;
    security: string;
    hidden?: boolean;
}): string {
    const secLower = security.toLowerCase();
    const authType = secLower === "open" || !passphrase ? "nopass" : secLower.includes("wep") ? "WEP" : "WPA";
    const parts = [`T:${authType}`, `S:${escapeWifiField(ssid)}`];
    if (authType !== "nopass") {
        parts.push(`P:${escapeWifiField(passphrase)}`);
    }
    if (hidden) {
        parts.push("H:true");
    }
    return `WIFI:${parts.join(";")};;`;
}

export function WifiQrSvg({ value, sizeClass = "h-48 w-48" }: { value: string; sizeClass?: string }) {
    const qr = useMemo(() => {
        const model = QRCode.create(value || "WIFI:T:nopass;S:Guest;;", {
            errorCorrectionLevel: "M",
        });
        const size = model.modules.size;
        const data = model.modules.data;
        const parts: string[] = [];
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (data[y * size + x]) {
                    parts.push(`M${x},${y}h1v1h-1z`);
                }
            }
        }
        return { size, path: parts.join("") };
    }, [value]);

    return (
        <div className="inline-flex items-center justify-center rounded-2xl bg-white p-3.5 shadow-[0_8px_28px_rgba(0,0,0,0.28)] ring-1 ring-black/10">
            <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                className={sizeClass}
                shapeRendering="crispEdges"
                role="img"
                aria-label="Wi-Fi QR code"
            >
                <rect width={qr.size} height={qr.size} fill="#ffffff" />
                <path d={qr.path} fill="#111111" />
            </svg>
        </div>
    );
}

function findGuestWifiGateway(resources: Resource[]): Resource | null {
    const netDevices = resources.filter(
        (r) =>
            (r.kind as string) === "network_device" ||
            hasCap(r, "guest_wifi") ||
            hasCap(r, "network_gateway"),
    );
    return (
        netDevices.find(
            (d) =>
                hasCap(d, "guest_wifi") &&
                d.capabilities.some(
                    (c) =>
                        Array.isArray(c.supported_commands) &&
                        c.supported_commands.includes("network.get_guest_wifi"),
                ),
        ) ??
        netDevices.find((d) => {
            const st = (d.state ?? {}) as Record<string, unknown>;
            return hasCap(d, "guest_wifi") && Array.isArray(st.wlans);
        }) ??
        netDevices.find((d) => {
            const st = (d.state ?? {}) as Record<string, unknown>;
            return hasCap(d, "network_gateway") && (Array.isArray(st.wlans) || hasCap(d, "guest_wifi"));
        }) ??
        netDevices.find((d) => {
            const st = (d.state ?? {}) as Record<string, unknown>;
            return Array.isArray(st.wlans);
        }) ??
        null
    );
}

function parseWlansFromOutput(output: unknown): { guestWlanId: string | null; wlans: UniFiWlanInfo[] } {
    if (!output || typeof output !== "object") {
        return { guestWlanId: null, wlans: [] };
    }
    const obj = output as Record<string, unknown>;
    const guestWlanId = typeof obj.guest_wlan_id === "string" ? obj.guest_wlan_id : null;
    const raw = Array.isArray(obj.wlans) ? obj.wlans : [];
    const wlans: UniFiWlanInfo[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const w = item as Record<string, unknown>;
        if (typeof w.id !== "string" || typeof w.name !== "string") continue;
        const rawClients = Array.isArray(w.clients) ? w.clients : [];
        const clients: UniFiWlanClient[] = [];
        for (const c of rawClients) {
            if (!c || typeof c !== "object") continue;
            const cr = c as Record<string, unknown>;
            if (typeof cr.name !== "string") continue;
            clients.push({
                name: cr.name,
                hostname: typeof cr.hostname === "string" ? cr.hostname : null,
                mac: typeof cr.mac === "string" ? cr.mac : null,
                ip: typeof cr.ip === "string" ? cr.ip : null,
                signal_dbm: typeof cr.signal_dbm === "number" ? cr.signal_dbm : null,
                uptime_sec: typeof cr.uptime_sec === "number" ? cr.uptime_sec : null,
                oui: typeof cr.oui === "string" ? cr.oui : null,
            });
        }
        wlans.push({
            id: w.id,
            name: w.name,
            enabled: w.enabled !== false,
            is_guest: w.is_guest === true,
            security: typeof w.security === "string" ? w.security : "wpapsk",
            hide_ssid: w.hide_ssid === true,
            wpa3_support: w.wpa3_support === true,
            client_count: typeof w.client_count === "number" ? w.client_count : 0,
            passphrase: typeof w.passphrase === "string" ? w.passphrase : undefined,
            clients,
        });
    }
    return { guestWlanId, wlans };
}

function useGuestWifiData(enabled = true) {
    const { data: authStatus, isLoading: authLoading } = useQuery({
        queryKey: ["auth-status"],
        queryFn: shellApi.authStatus,
        staleTime: 60_000,
    });
    const isDemoMode = Boolean(authStatus?.demo_mode);

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const gateway = useMemo(() => findGuestWifiGateway(resources), [resources]);
    const supportsGuestWifiCmd = useMemo(
        () =>
            Boolean(
                gateway?.capabilities?.some(
                    (c) =>
                        Array.isArray(c.supported_commands) &&
                        c.supported_commands.includes("network.get_guest_wifi"),
                ) ||
                (gateway && hasCap(gateway, "guest_wifi")),
            ),
        [gateway],
    );
    const canQueryLiveWlans = Boolean(gateway?.id) && authStatus?.demo_mode === false && supportsGuestWifiCmd;
    const seededWlans = useMemo(
        () => (gateway ? parseWlansFromOutput(gateway.state) : { guestWlanId: null, wlans: [] }),
        [gateway],
    );

    const wlanQuery = useQuery({
        queryKey: ["guest-wifi", gateway?.id],
        enabled: enabled && canQueryLiveWlans,
        staleTime: 60_000,
        retry: false,
        queryFn: async () => {
            if (!gateway) return { guestWlanId: null, wlans: [] as UniFiWlanInfo[] };
            const exec = await api.executeCommand({
                command_name: "network.get_guest_wifi",
                resource_id: gateway.id,
                input: {},
            });
            return parseWlansFromOutput(exec.output);
        },
    });

    const scheduleQuery = useQuery({
        queryKey: ["preference", "guest_wifi_schedule"],
        queryFn: () => api.getPreference("guest_wifi_schedule") as Promise<GuestWifiSchedulePref | null>,
        enabled: enabled && canQueryLiveWlans,
        staleTime: 15_000,
        refetchInterval: enabled && canQueryLiveWlans ? 30_000 : false,
    });

    const resolvedWlans = wlanQuery.data?.wlans ?? seededWlans.wlans;
    const resolvedGuestId = wlanQuery.data?.guestWlanId ?? seededWlans.guestWlanId;

    return {
        gateway,
        isDemoMode,
        canQueryLiveWlans,
        wlans: resolvedWlans,
        defaultGuestId: resolvedGuestId,
        schedule: scheduleQuery.data ?? null,
        isLoading: authLoading || (canQueryLiveWlans ? wlanQuery.isLoading : false),
        isFetching: wlanQuery.isFetching,
        isError: canQueryLiveWlans ? wlanQuery.isError : false,
        error: wlanQuery.error,
        refetch: wlanQuery.refetch,
        refetchSchedule: scheduleQuery.refetch,
    };
}

export function GuestWifiPassModal({
    open,
    onOpenChange,
    initialWlanId,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initialWlanId?: string | null;
}) {
    const qc = useQueryClient();
    const {
        gateway,
        isDemoMode,
        canQueryLiveWlans,
        wlans,
        defaultGuestId,
        schedule,
        isLoading,
        isFetching,
        refetch,
        refetchSchedule,
    } = useGuestWifiData(open);
    const [selectedId, setSelectedId] = useState<string | null>(initialWlanId ?? null);
    const [showPass, setShowPass] = useState(false);
    const [copied, setCopied] = useState(false);
    const [editingPass, setEditingPass] = useState(false);
    const [customPass, setCustomPass] = useState("");
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [manualRefreshing, setManualRefreshing] = useState(false);
    const [refreshedAt, setRefreshedAt] = useState(false);

    const handleRefreshGuests = async () => {
        if (manualRefreshing || isFetching) return;
        hapticTap();
        setManualRefreshing(true);
        setRefreshedAt(false);
        const started = Date.now();
        try {
            await Promise.all([refetch(), qc.invalidateQueries({ queryKey: ["resources"] })]);
        } finally {
            const elapsed = Date.now() - started;
            if (elapsed < 450) {
                await new Promise((r) => window.setTimeout(r, 450 - elapsed));
            }
            setManualRefreshing(false);
            setRefreshedAt(true);
            window.setTimeout(() => setRefreshedAt(false), 1800);
        }
    };

    useEffect(() => {
        if (!open) return;
        const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
        return () => window.clearInterval(id);
    }, [open]);

    const activeWlan = useMemo(() => {
        if (wlans.length === 0) return null;
        return (
            wlans.find((w) => w.id === selectedId) ??
            wlans.find((w) => w.id === initialWlanId) ??
            wlans.find((w) => w.id === defaultGuestId) ??
            wlans.find((w) => w.is_guest) ??
            wlans[0] ??
            null
        );
    }, [wlans, selectedId, initialWlanId, defaultGuestId]);

    const activeTimerMs =
        schedule?.enabled &&
        schedule.wlan_id === activeWlan?.id &&
        typeof schedule.expires_at_ms === "number" &&
        schedule.expires_at_ms > nowMs
            ? schedule.expires_at_ms
            : null;
    const rotateOnExpire = Boolean(schedule?.rotate_on_expire);

    const scheduleMut = useMutation({
        mutationFn: async ({
            preset,
            nextRotate,
        }: {
            preset: "2h" | "4h" | "tonight" | "weekend" | "always" | "keep";
            nextRotate?: boolean;
        }) => {
            if (!gateway || !activeWlan) throw new Error("No Wi-Fi network selected");
            const rotateFlag = nextRotate ?? rotateOnExpire;

            if (preset === "always") {
                if (!activeWlan.enabled) {
                    await api.executeCommand({
                        command_name: "network.set_wlan_enabled",
                        resource_id: gateway.id,
                        input: { wlan_id: activeWlan.id, enabled: true },
                    });
                }
                const nextPref: GuestWifiSchedulePref = {
                    enabled: false,
                    resource_id: gateway.id,
                    wlan_id: activeWlan.id,
                    wlan_name: activeWlan.name,
                    expires_at_ms: null,
                    rotate_on_expire: rotateFlag,
                };
                await api.putPreference("guest_wifi_schedule", nextPref);
                return { label: `${activeWlan.name} set to Always On`, nextPref };
            }

            if (preset === "keep") {
                const nextPref: GuestWifiSchedulePref = {
                    enabled: Boolean(activeTimerMs),
                    resource_id: gateway.id,
                    wlan_id: activeWlan.id,
                    wlan_name: activeWlan.name,
                    expires_at_ms: activeTimerMs,
                    rotate_on_expire: rotateFlag,
                };
                await api.putPreference("guest_wifi_schedule", nextPref);
                return {
                    label: rotateFlag
                        ? "Will auto-rotate password when timer ends"
                        : "Password will stay the same on expiry",
                    nextPref,
                };
            }

            const expiresAtMs = computePresetExpiryMs(preset);
            if (!activeWlan.enabled) {
                await api.executeCommand({
                    command_name: "network.set_wlan_enabled",
                    resource_id: gateway.id,
                    input: { wlan_id: activeWlan.id, enabled: true },
                });
            }
            const nextPref: GuestWifiSchedulePref = {
                enabled: true,
                resource_id: gateway.id,
                wlan_id: activeWlan.id,
                wlan_name: activeWlan.name,
                expires_at_ms: expiresAtMs,
                rotate_on_expire: rotateFlag,
            };
            await api.putPreference("guest_wifi_schedule", nextPref);
            const untilText = new Date(expiresAtMs).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
            });
            return {
                label: `${activeWlan.name} on — auto-off at ${untilText}`,
                nextPref,
            };
        },
        onSuccess: ({ label, nextPref }) => {
            qc.setQueryData(["preference", "guest_wifi_schedule"], nextPref);
            setNowMs(Date.now());
            toast.ok(label);
            void refetch();
            void refetchSchedule();
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(
                err instanceof Error ? err.message : `Could not update ${activeWlan?.name ?? "Wi-Fi"} timer`,
            );
        },
    });

    const toggleMut = useMutation({
        mutationFn: async (nextEnabled: boolean) => {
            if (!gateway || !activeWlan) throw new Error("No Wi-Fi network selected");
            return api.executeCommand({
                command_name: "network.set_wlan_enabled",
                resource_id: gateway.id,
                input: { wlan_id: activeWlan.id, enabled: nextEnabled },
            });
        },
        onSuccess: (_res, nextEnabled) => {
            toast.ok(`${activeWlan?.name ?? "Wi-Fi"} turned ${nextEnabled ? "on" : "off"}`);
            void refetch();
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not toggle Wi-Fi");
        },
    });

    const rotateMut = useMutation({
        mutationFn: async (nextPass: string) => {
            if (!gateway || !activeWlan) throw new Error("No Wi-Fi network selected");
            return api.executeCommand({
                command_name: "network.set_wlan_passphrase",
                resource_id: gateway.id,
                input: { wlan_id: activeWlan.id, passphrase: nextPass },
            });
        },
        onSuccess: () => {
            setEditingPass(false);
            setCustomPass("");
            setShowPass(true);
            toast.ok(`${activeWlan?.name ?? "Wi-Fi"} password updated — QR code refreshed!`);
            void refetch();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not update Wi-Fi password");
        },
    });

    const unauthMut = useMutation({
        mutationFn: async ({ mac, name }: { mac: string; name: string }) => {
            if (!gateway) throw new Error("No network gateway connected");
            await api.executeCommand({
                command_name: "network.unauthorize_guest",
                resource_id: gateway.id,
                input: { mac },
            });
            return name;
        },
        onSuccess: (name) => {
            toast.ok(`Unauthorized ${name} — they will see the Guest Portal on reconnect`);
            void refetch();
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not unauthorize guest");
        },
    });

    const qrValue = activeWlan
        ? buildWifiQrPayload({
              ssid: activeWlan.name,
              passphrase: activeWlan.passphrase ?? "",
              security: activeWlan.security,
              hidden: activeWlan.hide_ssid,
          })
        : "";

    const handleCopy = async () => {
        if (!activeWlan?.passphrase) return;
        try {
            await navigator.clipboard.writeText(activeWlan.passphrase);
            setCopied(true);
            toast.ok("Wi-Fi password copied");
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            toast.err("Could not copy to clipboard");
        }
    };

    const handleShare = async () => {
        if (!activeWlan) return;
        hapticTap();
        const text = activeWlan.passphrase
            ? `Wi-Fi Network: ${activeWlan.name}\nPassword: ${activeWlan.passphrase}`
            : `Wi-Fi Network: ${activeWlan.name} (Open)`;
        const outcome = await shareNativeOrCopy({
            title: `${activeWlan.name} Wi-Fi`,
            text,
        });
        if (outcome === "copied") {
            toast.ok("Wi-Fi name & password copied");
        }
    };

    const handleSaveCustomPass = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = customPass.trim();
        if (trimmed.length < 8 || trimmed.length > 63) {
            toast.err("Password must be 8–63 characters");
            return;
        }
        rotateMut.mutate(trimmed);
    };

    return (
        <ModalDialog
            open={open}
            onOpenChange={onOpenChange}
            title={
                activeWlan
                    ? activeWlan.is_guest
                        ? `${activeWlan.name} · Guest Wi-Fi`
                        : `${activeWlan.name} · Wi-Fi`
                    : "Wi-Fi"
            }
            description={
                activeWlan
                    ? `Point any iPhone or Android camera at the QR code to join ${activeWlan.name} automatically.`
                    : "Point any iPhone or Android camera at the QR code to join automatically."
            }
            size="md"
        >
            {isLoading ? (
                <div className="flex flex-col items-center justify-center gap-3 py-12 text-[var(--text-muted)]">
                    <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
                    <span className="text-[13.5px]">Loading Wi-Fi networks…</span>
                </div>
            ) : !activeWlan ? (
                <div className="space-y-3 py-6 text-center text-[13.5px] text-[var(--text-muted)]">
                    <WifiOff className="mx-auto h-8 w-8 opacity-60" />
                    <p>
                        {isDemoMode || !canQueryLiveWlans
                            ? "Live Wi-Fi QR and WLAN management are disabled in read-only Demo Mode."
                            : "No Wi-Fi networks found. Make sure your network gateway is synced."}
                    </p>
                </div>
            ) : (
                <div className="space-y-4">
                    {wlans.length > 1 && (
                        <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
                            {wlans.map((w) => {
                                const isActive = w.id === activeWlan.id;
                                return (
                                    <button
                                        key={w.id}
                                        type="button"
                                        onClick={() => {
                                            setSelectedId(w.id);
                                            setEditingPass(false);
                                        }}
                                        className={`inline-flex min-h-[34px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12.5px] font-semibold transition active:scale-95 ${
                                            isActive
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Wifi className="h-3.5 w-3.5" />
                                        <span>{w.name}</span>
                                        {w.is_guest && (
                                            <span
                                                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                                                    isActive
                                                        ? "bg-black/20 text-[var(--accent-fg)]"
                                                        : "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                }`}
                                            >
                                                Guest
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    {/* High-contrast scannable QR card */}
                    <div className="flex flex-col items-center rounded-3xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/55 px-5 py-6 text-center">
                        <div className="mb-3 flex flex-wrap items-center justify-center gap-2">
                            <span className="text-[18px] font-bold tracking-tight text-[var(--text-primary)]">
                                {activeWlan.name}
                            </span>
                            <Badge tone={activeWlan.enabled ? "ok" : "warn"}>
                                {activeWlan.enabled ? "Active" : "Paused"}
                            </Badge>
                            {activeWlan.client_count > 0 && (
                                <Badge tone="info">{activeWlan.client_count} connected</Badge>
                            )}
                            {activeTimerMs && (
                                <Badge tone="accent">
                                    <Clock className="mr-1 inline h-3 w-3" />
                                    Auto-off in {formatCountdown(activeTimerMs, nowMs)}
                                </Badge>
                            )}
                        </div>

                        {activeWlan.enabled ? (
                            <WifiQrSvg value={qrValue} sizeClass="h-56 w-56 sm:h-60 sm:w-60" />
                        ) : (
                            <div className="flex h-56 w-56 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 px-4 text-center">
                                <WifiOff className="h-8 w-8 text-[var(--text-muted)]" />
                                <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                    {activeWlan.name} is paused
                                </div>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    disabled={toggleMut.isPending}
                                    onClick={() => toggleMut.mutate(true)}
                                >
                                    Turn On {activeWlan.name}
                                </Button>
                            </div>
                        )}

                        <p className="mt-3 text-[12.5px] text-[var(--text-muted)]">
                            {activeWlan.is_guest
                                ? `Open your guest's Camera app and point it at the code to join ${activeWlan.name} — no typing.`
                                : `Point any iPhone or Android Camera app at the code to join ${activeWlan.name} — no typing.`}
                        </p>
                    </div>

                    {/* Timed Access Presets */}
                    <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/40 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                                <Timer className="h-4 w-4 text-[var(--accent)]" />
                                <span>
                                    {activeWlan.is_guest
                                        ? "Timed Guest Pass"
                                        : `Timed Access · ${activeWlan.name}`}
                                </span>
                            </div>
                            {activeTimerMs && (
                                <button
                                    type="button"
                                    disabled={scheduleMut.isPending}
                                    onClick={() => scheduleMut.mutate({ preset: "always" })}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent)] transition hover:opacity-85"
                                >
                                    <span>
                                        Ends{" "}
                                        {new Date(activeTimerMs).toLocaleTimeString([], {
                                            hour: "numeric",
                                            minute: "2-digit",
                                        })}
                                    </span>
                                    <X className="h-3 w-3" />
                                </button>
                            )}
                        </div>
                        <div className="grid grid-cols-5 gap-1.5">
                            {(
                                [
                                    ["2h", "2 hrs"],
                                    ["4h", "4 hrs"],
                                    ["tonight", "Tonight"],
                                    ["weekend", "48 hrs"],
                                    ["always", "Always"],
                                ] as const
                            ).map(([preset, label]) => (
                                <button
                                    key={preset}
                                    type="button"
                                    disabled={scheduleMut.isPending}
                                    onClick={() => scheduleMut.mutate({ preset })}
                                    className={`min-h-[36px] cursor-pointer rounded-xl border px-1.5 text-[12px] font-semibold transition active:scale-95 ${
                                        preset === "always" && activeWlan.enabled && !activeTimerMs
                                            ? "sentinel-nav-pill-active border-transparent"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                        {activeWlan.security.toLowerCase() !== "open" && (
                            <div className="flex items-center justify-between gap-2 pt-0.5 text-[12px] text-[var(--text-muted)]">
                                <span>Auto-rotate password when timer expires</span>
                                <IosSwitch
                                    size="sm"
                                    checked={rotateOnExpire}
                                    disabled={scheduleMut.isPending}
                                    onChange={(next) =>
                                        scheduleMut.mutate({ preset: "keep", nextRotate: next })
                                    }
                                    ariaLabel={`Auto-rotate ${activeWlan.name} password on expiry`}
                                />
                            </div>
                        )}
                    </div>

                    {/* Live Connected Guests List */}
                    <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/40 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                                <Smartphone className="h-4 w-4 text-[var(--accent)]" />
                                <span>Connected Devices ({activeWlan.clients.length})</span>
                            </div>
                            <button
                                type="button"
                                disabled={manualRefreshing || isFetching}
                                onClick={() => void handleRefreshGuests()}
                                aria-label="Refresh connected guests"
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-65"
                            >
                                {manualRefreshing || isFetching ? (
                                    <>
                                        <RefreshCw className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                        <span>Refreshing…</span>
                                    </>
                                ) : refreshedAt ? (
                                    <>
                                        <Check className="h-3 w-3 text-[var(--status-ok)]" />
                                        <span className="text-[var(--status-ok)]">Updated</span>
                                    </>
                                ) : (
                                    <>
                                        <RefreshCw className="h-3 w-3" />
                                        <span>Refresh</span>
                                    </>
                                )}
                            </button>
                        </div>
                        {activeWlan.clients.length === 0 ? (
                            <p className="text-[12px] text-[var(--text-muted)]">
                                No devices connected to {activeWlan.name} right now.
                            </p>
                        ) : (
                            <div className="max-h-40 divide-y divide-[var(--border-subtle)]/60 overflow-y-auto">
                                {activeWlan.clients.map((c) => (
                                    <div
                                        key={c.mac ?? c.name}
                                        className="flex items-center justify-between gap-2 py-2 text-[12.5px]"
                                    >
                                        <div className="min-w-0">
                                            <div className="truncate font-medium text-[var(--text-primary)]">
                                                {c.name}
                                            </div>
                                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                                {[c.oui, c.ip, formatUptimeShort(c.uptime_sec)]
                                                    .filter(Boolean)
                                                    .join(" · ")}
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-2">
                                            {typeof c.signal_dbm === "number" && (
                                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                    {c.signal_dbm} dBm
                                                </span>
                                            )}
                                            {activeWlan.is_guest && c.mac && (
                                                <button
                                                    type="button"
                                                    disabled={unauthMut.isPending}
                                                    onClick={() =>
                                                        unauthMut.mutate({
                                                            mac: c.mac as string,
                                                            name: c.name,
                                                        })
                                                    }
                                                    className="inline-flex h-6 cursor-pointer items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[10.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--status-warn)] hover:text-[var(--status-warn)] disabled:opacity-50"
                                                    title="Revoke Hotspot authorization so this guest re-opens the Guest Portal"
                                                >
                                                    Unauthorize
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Password + Controls */}
                    <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/40 p-3.5">
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                    Broadcast {activeWlan.name}
                                </div>
                                <div className="text-[12px] text-[var(--text-muted)]">
                                    {activeWlan.is_guest
                                        ? `Turn ${activeWlan.name} on when visitors arrive and off anytime.`
                                        : `Turn ${activeWlan.name} broadcast on or off anytime.`}
                                </div>
                            </div>
                            <IosSwitch
                                checked={activeWlan.enabled}
                                disabled={toggleMut.isPending}
                                onChange={(next) => toggleMut.mutate(next)}
                                ariaLabel={`Toggle ${activeWlan.name}`}
                            />
                        </div>

                        {activeWlan.security.toLowerCase() !== "open" && (
                            <div className="border-t border-[var(--border-subtle)]/60 pt-3">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="text-[11.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                                            Password
                                        </div>
                                        <div className="truncate font-mono text-[14.5px] font-semibold text-[var(--text-primary)]">
                                            {showPass
                                                ? activeWlan.passphrase || "—"
                                                : "•".repeat(
                                                      Math.min(
                                                          16,
                                                          Math.max(8, (activeWlan.passphrase ?? "").length),
                                                      ),
                                                  )}
                                        </div>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => setShowPass((v) => !v)}
                                            aria-label={showPass ? "Hide password" : "Reveal password"}
                                        >
                                            {showPass ? (
                                                <EyeOff className="h-4 w-4" />
                                            ) : (
                                                <Eye className="h-4 w-4" />
                                            )}
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => void handleCopy()}
                                            disabled={!activeWlan.passphrase}
                                        >
                                            {copied ? (
                                                <Check className="h-3.5 w-3.5" />
                                            ) : (
                                                <Copy className="h-3.5 w-3.5" />
                                            )}
                                            {copied ? "Copied" : "Copy"}
                                        </Button>
                                    </div>
                                </div>

                                {editingPass ? (
                                    <form
                                        onSubmit={handleSaveCustomPass}
                                        className="mt-3 flex flex-wrap items-center gap-2"
                                    >
                                        <input
                                            type="text"
                                            value={customPass}
                                            onChange={(e) => setCustomPass(e.target.value)}
                                            placeholder="New password (8–63 chars)"
                                            minLength={8}
                                            maxLength={63}
                                            className="min-w-[180px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13.5px] text-[var(--text-primary)]"
                                        />
                                        <Button
                                            type="submit"
                                            variant="primary"
                                            size="sm"
                                            disabled={rotateMut.isPending}
                                        >
                                            Save
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => setEditingPass(false)}
                                        >
                                            Cancel
                                        </Button>
                                    </form>
                                ) : (
                                    <div className="mt-3 flex flex-wrap items-center gap-2">
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={rotateMut.isPending}
                                            onClick={() => rotateMut.mutate(generateFriendlyPassphrase())}
                                        >
                                            <RefreshCw
                                                className={`h-3.5 w-3.5 ${rotateMut.isPending ? "animate-spin" : ""}`}
                                            />
                                            New Guest Password
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => {
                                                setCustomPass(activeWlan.passphrase ?? "");
                                                setEditingPass(true);
                                            }}
                                        >
                                            Custom Password
                                        </Button>
                                        <Button variant="ghost" size="sm" onClick={() => void handleShare()}>
                                            <Share2 className="h-3.5 w-3.5" />
                                            Share
                                        </Button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </ModalDialog>
    );
}

export function GuestWifiCard() {
    const qc = useQueryClient();
    const { gateway, isDemoMode, canQueryLiveWlans, wlans, defaultGuestId, isLoading, isError, refetch } =
        useGuestWifiData(true);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [passOpen, setPassOpen] = useState(false);

    const activeWlan = useMemo(() => {
        if (wlans.length === 0) return null;
        return (
            wlans.find((w) => w.id === selectedId) ??
            wlans.find((w) => w.id === defaultGuestId) ??
            wlans.find((w) => w.is_guest) ??
            wlans[0] ??
            null
        );
    }, [wlans, selectedId, defaultGuestId]);

    const toggleMut = useMutation({
        mutationFn: async (nextEnabled: boolean) => {
            if (!gateway || !activeWlan) throw new Error("No Wi-Fi network selected");
            return api.executeCommand({
                command_name: "network.set_wlan_enabled",
                resource_id: gateway.id,
                input: { wlan_id: activeWlan.id, enabled: nextEnabled },
            });
        },
        onSuccess: (_res, nextEnabled) => {
            toast.ok(`${activeWlan?.name ?? "Wi-Fi"} turned ${nextEnabled ? "on" : "off"}`);
            void refetch();
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not toggle Wi-Fi");
        },
    });

    if (!gateway) return null;

    const qrValue = activeWlan
        ? buildWifiQrPayload({
              ssid: activeWlan.name,
              passphrase: activeWlan.passphrase ?? "",
              security: activeWlan.security,
              hidden: activeWlan.hide_ssid,
          })
        : "";

    return (
        <>
            <Section
                title={
                    activeWlan
                        ? activeWlan.is_guest
                            ? "Guest Wi-Fi Access"
                            : `${activeWlan.name} Wi-Fi`
                        : "Wi-Fi Access"
                }
                subtitle={
                    activeWlan
                        ? `Scan a QR code to join ${activeWlan.name} in one tap, or switch networks.`
                        : "Scan a QR code to join your Wi-Fi in one tap."
                }
                actions={
                    activeWlan ? (
                        <Button variant="primary" size="sm" onClick={() => setPassOpen(true)}>
                            <Maximize2 className="h-3.5 w-3.5" />
                            {activeWlan.is_guest ? "Show Guest Pass" : "Show Wi-Fi Pass"}
                        </Button>
                    ) : null
                }
            >
                {isLoading ? (
                    <div className="flex items-center gap-2.5 py-4 text-[13px] text-[var(--text-muted)]">
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                        <span>Loading Wi-Fi networks from {gateway.name}…</span>
                    </div>
                ) : !canQueryLiveWlans && !activeWlan ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 py-2 text-[13px] text-[var(--text-muted)]">
                        <span>
                            {isDemoMode
                                ? "Live Guest Wi-Fi QR and WLAN controls are unavailable in read-only Demo Mode."
                                : "Guest Wi-Fi management is unavailable on this gateway."}
                        </span>
                        <Badge tone="neutral">{isDemoMode ? "Demo Mode" : "Unavailable"}</Badge>
                    </div>
                ) : isError || !activeWlan ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 py-2 text-[13px] text-[var(--text-muted)]">
                        <span>Could not read Wi-Fi networks right now.</span>
                        <Button variant="secondary" size="sm" onClick={() => void refetch()}>
                            <RefreshCw className="h-3.5 w-3.5" />
                            Retry
                        </Button>
                    </div>
                ) : (
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                        <button
                            type="button"
                            onClick={() => setPassOpen(true)}
                            aria-label={`Open full-screen ${activeWlan.name} QR code`}
                            className="mx-auto shrink-0 cursor-pointer transition-transform active:scale-95 hover:scale-[1.02] sm:mx-0"
                        >
                            {activeWlan.enabled ? (
                                <WifiQrSvg value={qrValue} sizeClass="h-36 w-36" />
                            ) : (
                                <div className="flex h-40 w-40 flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/60 text-center">
                                    <WifiOff className="h-7 w-7 text-[var(--text-muted)]" />
                                    <span className="text-[12px] font-medium text-[var(--text-muted)]">
                                        Wi-Fi Paused
                                    </span>
                                </div>
                            )}
                        </button>

                        <div className="min-w-0 flex-1 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="truncate text-[16px] font-semibold text-[var(--text-primary)]">
                                            {activeWlan.name}
                                        </span>
                                        {activeWlan.is_guest && <Badge tone="info">Guest Network</Badge>}
                                        <Badge tone={activeWlan.enabled ? "ok" : "warn"}>
                                            {activeWlan.enabled ? "Active" : "Off"}
                                        </Badge>
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                                        <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                        <span>
                                            {activeWlan.client_count === 1
                                                ? activeWlan.is_guest
                                                    ? "1 guest connected"
                                                    : "1 device connected"
                                                : activeWlan.is_guest
                                                  ? `${activeWlan.client_count} guests connected`
                                                  : `${activeWlan.client_count} devices connected`}
                                        </span>
                                    </div>
                                </div>
                                <IosSwitch
                                    checked={activeWlan.enabled}
                                    disabled={toggleMut.isPending}
                                    onChange={(next) => toggleMut.mutate(next)}
                                    ariaLabel={`Toggle ${activeWlan.name}`}
                                />
                            </div>

                            {wlans.length > 1 && (
                                <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
                                    {wlans.map((w) => (
                                        <button
                                            key={w.id}
                                            type="button"
                                            onClick={() => setSelectedId(w.id)}
                                            className={`inline-flex min-h-[30px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition ${
                                                w.id === activeWlan.id
                                                    ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <QrCode className="h-3 w-3" />
                                            {w.name}
                                        </button>
                                    ))}
                                </div>
                            )}

                            <div className="flex flex-wrap gap-2">
                                <Button variant="secondary" size="sm" onClick={() => setPassOpen(true)}>
                                    <QrCode className="h-3.5 w-3.5" />
                                    Enlarge QR &amp; Manage Password
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                        hapticTap();
                                        const text = activeWlan.passphrase
                                            ? `Wi-Fi Network: ${activeWlan.name}\nPassword: ${activeWlan.passphrase}`
                                            : `Wi-Fi Network: ${activeWlan.name} (Open)`;
                                        void shareNativeOrCopy({
                                            title: `${activeWlan.name} Wi-Fi`,
                                            text,
                                        }).then((outcome) => {
                                            if (outcome === "copied") {
                                                toast.ok("Wi-Fi name & password copied");
                                            }
                                        });
                                    }}
                                >
                                    <Share2 className="h-3.5 w-3.5" />
                                    Share
                                </Button>
                            </div>
                        </div>
                    </div>
                )}
            </Section>

            <GuestWifiPassModal
                open={passOpen}
                onOpenChange={setPassOpen}
                initialWlanId={activeWlan?.id ?? null}
            />
        </>
    );
}
