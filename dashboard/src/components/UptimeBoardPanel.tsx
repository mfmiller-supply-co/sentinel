import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    AlertTriangle,
    Bell,
    Check,
    CheckCircle2,
    Copy,
    ExternalLink,
    KeyRound,
    Loader2,
    Pause,
    Pencil,
    Play,
    Plus,
    RefreshCw,
    ShieldCheck,
    Trash2,
    X,
} from "lucide-react";
import {
    uptimeApi,
    type CreateUptimeMonitorRequest,
    type PublicStatusItem,
    type PublicStatusResponse,
    type UptimeAlertsConfig,
    type UptimeMonitorKind,
    type UptimeMonitorView,
    type UptimeSummaryResponse,
    type UptimeTickView,
} from "../api/uptimeApi";
import { toast } from "../store/toastStore";
import { Badge, Button, ModalDialog } from "./ui";

const MAX_TICKS = 60;

function formatRelativeTime(iso: string | null): string {
    if (!iso) return "Never";
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    const secs = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (secs < 10) return "just now";
    if (secs < 60) return `${secs}s ago`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

function statusDotClass(status: string): string {
    switch (status) {
        case "up":
            return "bg-[var(--status-ok)]";
        case "degraded":
            return "bg-[var(--status-warn)]";
        case "down":
            return "bg-[var(--status-err)]";
        default:
            return "bg-[var(--border-strong)]";
    }
}

function tickBarClass(status: string | null): string {
    switch (status) {
        case "up":
            return "bg-[var(--status-ok)]/85 hover:bg-[var(--status-ok)]";
        case "degraded":
            return "bg-[var(--status-warn)]/85 hover:bg-[var(--status-warn)]";
        case "down":
            return "bg-[var(--status-err)]/90 hover:bg-[var(--status-err)]";
        default:
            return "bg-[var(--border-subtle)]/65";
    }
}

function HeartbeatSparkline({ ticks }: { ticks: UptimeTickView[] }) {
    const [hovered, setHovered] = useState<UptimeTickView | null>(null);
    const padCount = Math.max(0, MAX_TICKS - ticks.length);
    const slots: Array<UptimeTickView | null> = [
        ...Array.from({ length: padCount }, () => null),
        ...ticks.slice(-MAX_TICKS),
    ];

    return (
        <div className="relative space-y-1">
            <div className="flex h-6 w-full items-stretch gap-[2px]" onMouseLeave={() => setHovered(null)}>
                {slots.map((tick, idx) => (
                    <div
                        key={idx}
                        onMouseEnter={() => setHovered(tick)}
                        title={
                            tick
                                ? `${new Date(tick.checked_at).toLocaleString()} · ${tick.status.toUpperCase()}${
                                      tick.latency_ms !== null ? ` · ${tick.latency_ms}ms` : ""
                                  }${tick.message ? ` · ${tick.message}` : ""}`
                                : "No sample yet"
                        }
                        className={`flex-1 rounded-[2px] transition-opacity ${tickBarClass(tick?.status ?? null)}`}
                    />
                ))}
            </div>
            {hovered && (
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                    <span>
                        {new Date(hovered.checked_at).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                            second: "2-digit",
                        })}{" "}
                        ·{" "}
                        <strong className="text-[var(--text-primary)]">{hovered.status.toUpperCase()}</strong>
                        {hovered.latency_ms !== null ? ` · ${hovered.latency_ms}ms` : ""}
                    </span>
                    {hovered.message && <span className="truncate">{hovered.message}</span>}
                </div>
            )}
        </div>
    );
}

interface MonitorEditorModalProps {
    open: boolean;
    initial: UptimeMonitorView | null;
    saving: boolean;
    onSave: (req: CreateUptimeMonitorRequest, editId: string | null) => void;
    onClose: () => void;
}

function MonitorEditorModal({ open, initial, saving, onSave, onClose }: MonitorEditorModalProps) {
    const [name, setName] = useState(initial?.name ?? "");
    const [groupName, setGroupName] = useState(initial?.group_name ?? "Network & Internet");
    const [kind, setKind] = useState<UptimeMonitorKind>((initial?.kind as UptimeMonitorKind) || "https");
    const [target, setTarget] = useState(initial?.target ?? "");
    const [sniHost, setSniHost] = useState(initial?.sni_host ?? "");
    const [intervalSecs, setIntervalSecs] = useState(String(initial?.interval_secs ?? 60));
    const [retries, setRetries] = useState(String(initial?.retries ?? 2));
    const [timeoutMs, setTimeoutMs] = useState(String(initial?.timeout_ms ?? 5000));
    const [ignoreTls, setIgnoreTls] = useState(initial?.ignore_tls ?? false);
    const [tlsWarnDays, setTlsWarnDays] = useState(
        initial?.check_tls_expiry_days != null ? String(initial.check_tls_expiry_days) : "",
    );
    const [ttlSecs, setTtlSecs] = useState(
        initial?.heartbeat_ttl_secs != null ? String(initial.heartbeat_ttl_secs) : "90000",
    );

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim()) {
            toast.err("Monitor name is required");
            return;
        }
        if (kind !== "push" && !target.trim()) {
            toast.err("Target host or URL is required");
            return;
        }
        onSave(
            {
                name: name.trim(),
                group_name: groupName.trim() || "General",
                kind,
                target: kind === "push" ? "" : target.trim(),
                sni_host: sniHost.trim() || null,
                interval_secs: Number(intervalSecs) || 60,
                retries: Number(retries) || 2,
                timeout_ms: Number(timeoutMs) || 5000,
                ignore_tls: ignoreTls,
                check_tls_expiry_days: tlsWarnDays.trim() ? Number(tlsWarnDays) : null,
                heartbeat_ttl_secs: kind === "push" ? Number(ttlSecs) || 90000 : null,
                enabled: initial?.enabled ?? true,
                sort_order: initial?.sort_order ?? 0,
            },
            initial?.id ?? null,
        );
    };

    return (
        <ModalDialog
            open={open}
            onOpenChange={(v) => {
                if (!v) onClose();
            }}
            title={initial ? `Edit Monitor · ${initial.name}` : "Add Uptime Monitor"}
            size="md"
        >
            <form onSubmit={handleSubmit} className="space-y-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="space-y-1">
                        <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Monitor Name
                        </span>
                        <input
                            type="text"
                            required
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="Gateway Router"
                            className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </label>
                    <label className="space-y-1">
                        <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Group
                        </span>
                        <input
                            type="text"
                            value={groupName}
                            onChange={(e) => setGroupName(e.target.value)}
                            placeholder="Network & Internet"
                            className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="space-y-1">
                        <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Probe Kind
                        </span>
                        <select
                            value={kind}
                            onChange={(e) => setKind(e.target.value as UptimeMonitorKind)}
                            className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                            <option value="https">HTTPS</option>
                            <option value="http">HTTP</option>
                            <option value="icmp">ICMP Ping</option>
                            <option value="tcp">TCP Port</option>
                            <option value="push">Push Heartbeat</option>
                        </select>
                    </label>

                    {kind !== "push" ? (
                        <label className="space-y-1 sm:col-span-2">
                            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Target (
                                {kind === "tcp" ? "host:port" : kind === "icmp" ? "IP or host" : "URL"})
                            </span>
                            <input
                                type="text"
                                required
                                value={target}
                                onChange={(e) => setTarget(e.target.value)}
                                placeholder={
                                    kind === "tcp"
                                        ? "10.0.0.10:25565"
                                        : kind === "icmp"
                                          ? "1.1.1.1"
                                          : "https://host.local:8006"
                                }
                                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </label>
                    ) : (
                        <label className="space-y-1 sm:col-span-2">
                            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Heartbeat TTL (seconds — 90000 = 25h)
                            </span>
                            <input
                                type="number"
                                min={60}
                                value={ttlSecs}
                                onChange={(e) => setTtlSecs(e.target.value)}
                                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </label>
                    )}
                </div>

                {kind === "https" && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="space-y-1">
                            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Optional SNI Hostname
                            </span>
                            <input
                                type="text"
                                value={sniHost}
                                onChange={(e) => setSniHost(e.target.value)}
                                placeholder="service.example.com"
                                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </label>
                        <label className="space-y-1">
                            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                TLS Cert Expiry Alert (Days)
                            </span>
                            <input
                                type="number"
                                min={1}
                                max={365}
                                value={tlsWarnDays}
                                onChange={(e) => setTlsWarnDays(e.target.value)}
                                placeholder="21"
                                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </label>
                    </div>
                )}

                <div className="grid grid-cols-3 gap-2.5">
                    <label className="space-y-1">
                        <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Interval (s)
                        </span>
                        <input
                            type="number"
                            min={15}
                            value={intervalSecs}
                            onChange={(e) => setIntervalSecs(e.target.value)}
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px] text-[var(--text-primary)]"
                        />
                    </label>
                    <label className="space-y-1">
                        <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Retries
                        </span>
                        <input
                            type="number"
                            min={0}
                            max={10}
                            value={retries}
                            onChange={(e) => setRetries(e.target.value)}
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px] text-[var(--text-primary)]"
                        />
                    </label>
                    <label className="space-y-1">
                        <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Timeout (ms)
                        </span>
                        <input
                            type="number"
                            min={500}
                            max={30000}
                            value={timeoutMs}
                            onChange={(e) => setTimeoutMs(e.target.value)}
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px] text-[var(--text-primary)]"
                        />
                    </label>
                </div>

                {kind === "https" && (
                    <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--text-secondary)]">
                        <input
                            type="checkbox"
                            checked={ignoreTls}
                            onChange={(e) => setIgnoreTls(e.target.checked)}
                            className="h-4 w-4 rounded border-[var(--border-subtle)] accent-[var(--accent)]"
                        />
                        <span>Ignore self-signed TLS certificate errors (e.g. Proxmox / NAS)</span>
                    </label>
                )}

                <div className="flex justify-end gap-2 pt-2">
                    <Button size="sm" variant="ghost" type="button" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button size="sm" variant="primary" type="submit" disabled={saving}>
                        {saving ? "Saving…" : initial ? "Save Changes" : "Create Monitor"}
                    </Button>
                </div>
            </form>
        </ModalDialog>
    );
}

function AlertsConfigModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const qc = useQueryClient();
    const { data } = useQuery({
        queryKey: ["uptime-alerts"],
        queryFn: uptimeApi.getAlerts,
        enabled: open,
    });
    const [webhookUrl, setWebhookUrl] = useState(data?.webhook_url ?? "");
    const [notifyDown, setNotifyDown] = useState(data?.notify_down ?? true);
    const [notifyRecovered, setNotifyRecovered] = useState(data?.notify_recovered ?? true);
    const [notifyCert, setNotifyCert] = useState(data?.notify_cert_expiring ?? true);

    const saveMut = useMutation({
        mutationFn: (cfg: UptimeAlertsConfig) => uptimeApi.saveAlerts(cfg),
        onSuccess: () => {
            toast.ok("Uptime alert settings saved");
            void qc.invalidateQueries({ queryKey: ["uptime-alerts"] });
            onClose();
        },
        onError: () => toast.err("Could not save alert settings"),
    });

    return (
        <ModalDialog
            open={open}
            onOpenChange={(v) => {
                if (!v) onClose();
            }}
            title="Uptime Alerts & Webhook"
            size="sm"
        >
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    saveMut.mutate({
                        webhook_url: webhookUrl.trim() || null,
                        notify_down: notifyDown,
                        notify_recovered: notifyRecovered,
                        notify_cert_expiring: notifyCert,
                    });
                }}
                className="space-y-3"
            >
                <p className="text-[12px] text-[var(--text-muted)]">
                    Sentinel automatically emits internal events & push notifications on confirmed state
                    transitions. Optionally mirror alerts to a Discord or webhook URL:
                </p>
                <label className="block space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Discord / Webhook URL (Optional)
                    </span>
                    <input
                        type="url"
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        placeholder="https://discord.com/api/webhooks/…"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
                <div className="space-y-1.5 text-[12.5px] text-[var(--text-secondary)]">
                    <label className="flex cursor-pointer items-center gap-2">
                        <input
                            type="checkbox"
                            checked={notifyDown}
                            onChange={(e) => setNotifyDown(e.target.checked)}
                            className="accent-[var(--accent)]"
                        />
                        <span>Alert when monitor goes DOWN</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                        <input
                            type="checkbox"
                            checked={notifyRecovered}
                            onChange={(e) => setNotifyRecovered(e.target.checked)}
                            className="accent-[var(--accent)]"
                        />
                        <span>Alert when monitor RECOVERS</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                        <input
                            type="checkbox"
                            checked={notifyCert}
                            onChange={(e) => setNotifyCert(e.target.checked)}
                            className="accent-[var(--accent)]"
                        />
                        <span>Alert when TLS certificate nears expiry</span>
                    </label>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                    <Button size="sm" variant="ghost" type="button" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button size="sm" variant="primary" type="submit" disabled={saveMut.isPending}>
                        {saveMut.isPending ? "Saving…" : "Save Alerts"}
                    </Button>
                </div>
            </form>
        </ModalDialog>
    );
}

export function UptimeBoardPanel({
    editable = false,
    publicData,
    onRefreshPublic,
    isRefreshingPublic = false,
}: {
    editable?: boolean;
    publicData?: PublicStatusResponse | null;
    onRefreshPublic?: () => void;
    isRefreshingPublic?: boolean;
}) {
    const qc = useQueryClient();
    const [editorOpen, setEditorOpen] = useState(false);
    const [editingMonitor, setEditingMonitor] = useState<UptimeMonitorView | null>(null);
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [testingId, setTestingId] = useState<string | null>(null);
    const [revealedToken, setRevealedToken] = useState<{ name: string; token: string } | null>(null);
    const [copiedToken, setCopiedToken] = useState(false);

    const summaryQuery = useQuery({
        queryKey: ["uptime-summary"],
        queryFn: uptimeApi.getSummary,
        enabled: editable,
        refetchInterval: 30_000,
        staleTime: 10_000,
    });

    const saveMut = useMutation({
        mutationFn: async ({ req, editId }: { req: CreateUptimeMonitorRequest; editId: string | null }) => {
            if (editId) {
                await uptimeApi.updateMonitor(editId, req);
                return null;
            }
            return uptimeApi.createMonitor(req);
        },
        onSuccess: (created) => {
            setEditorOpen(false);
            setEditingMonitor(null);
            toast.ok("Uptime monitor saved");
            if (created?.push_token) {
                setRevealedToken({ name: created.monitor.name, token: created.push_token });
            }
            void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save monitor"),
    });

    const toggleMut = useMutation({
        mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
            uptimeApi.updateMonitor(id, { enabled }),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
        },
        onError: () => toast.err("Could not update monitor"),
    });

    const deleteMut = useMutation({
        mutationFn: (id: string) => uptimeApi.deleteMonitor(id),
        onSuccess: () => {
            toast.ok("Monitor deleted");
            void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
        },
        onError: () => toast.err("Could not delete monitor"),
    });

    const rotateMut = useMutation({
        mutationFn: ({ id }: { id: string; name: string }) => uptimeApi.rotatePushToken(id),
        onSuccess: (res, vars) => {
            setRevealedToken({ name: vars.name, token: res.push_token });
            toast.ok("Rotated push heartbeat token");
            void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
        },
        onError: () => toast.err("Could not rotate push token"),
    });

    const handleTestNow = async (id: string) => {
        setTestingId(id);
        try {
            const res = await uptimeApi.testMonitor(id);
            toast.ok(
                `${res.name}: ${res.status.toUpperCase()}${res.latency_ms !== null ? ` (${res.latency_ms}ms)` : ""}`,
            );
            void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
        } catch {
            toast.err("Probe failed");
        } finally {
            setTestingId(null);
        }
    };

    const data: UptimeSummaryResponse | PublicStatusResponse | null = editable
        ? (summaryQuery.data ?? null)
        : (publicData ?? null);

    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const pushUrl = revealedToken
        ? `${origin}/api/v1/uptime/push/${revealedToken.token}?status=up&msg=OK`
        : "";

    const overall = data?.overall_status ?? "pending";
    const bannerClass =
        overall === "down"
            ? "border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/55 text-[var(--status-err)]"
            : overall === "degraded"
              ? "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/55 text-[var(--status-warn)]"
              : "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/45 text-[var(--status-ok)]";

    const overallText =
        overall === "down"
            ? `${data?.down ?? 0} Service${(data?.down ?? 0) === 1 ? "" : "s"} Down`
            : overall === "degraded"
              ? `${data?.degraded ?? 0} Service${(data?.degraded ?? 0) === 1 ? "" : "s"} Degraded`
              : overall === "operational"
                ? "All Systems Operational"
                : data && data.total === 0
                  ? "No Monitors Configured Yet"
                  : "Awaiting First Probe…";

    return (
        <div className="space-y-4">
            {/* Overall Health Header Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
                <div className="flex flex-wrap items-center gap-3">
                    <span
                        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[12.5px] font-semibold ${bannerClass}`}
                    >
                        {overall === "down" || overall === "degraded" ? (
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>{overallText}</span>
                    </span>
                    {data && data.total > 0 && (
                        <span className="font-mono text-[11.5px] tabular-nums text-[var(--text-muted)]">
                            {data.up}/{data.total} up · Last check {formatRelativeTime(data.last_checked_at)}
                        </span>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={editable ? summaryQuery.isFetching : isRefreshingPublic}
                        onClick={() => {
                            if (editable) {
                                void summaryQuery.refetch();
                            } else {
                                onRefreshPublic?.();
                            }
                        }}
                    >
                        <RefreshCw
                            className={`h-3.5 w-3.5 ${
                                (editable ? summaryQuery.isFetching : isRefreshingPublic)
                                    ? "animate-spin"
                                    : ""
                            }`}
                        />
                        <span>Refresh</span>
                    </Button>

                    {editable && (
                        <>
                            <a
                                href="/status"
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                            >
                                <span>/status</span>
                                <ExternalLink className="h-3 w-3" />
                            </a>
                            <Button size="sm" variant="ghost" onClick={() => setAlertsOpen(true)}>
                                <Bell className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Alerts</span>
                            </Button>
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setEditingMonitor(null);
                                    setEditorOpen(true);
                                }}
                            >
                                <Plus className="h-3.5 w-3.5" />
                                <span>Add Monitor</span>
                            </Button>
                        </>
                    )}
                </div>
            </div>

            {/* One-Time Push Token Copy Banner */}
            {revealedToken && (
                <div className="space-y-2 rounded-2xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/35 p-4">
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
                            <span>Push Heartbeat URL · {revealedToken.name}</span>
                        </span>
                        <button
                            type="button"
                            onClick={() => setRevealedToken(null)}
                            aria-label="Dismiss push token"
                            className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                    <p className="text-[12px] text-[var(--text-secondary)]">
                        Save this URL now — only its SHA-256 hash is stored in SQLite.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                        <code className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[11.5px] text-[var(--text-primary)]">
                            {pushUrl}
                        </code>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                                void navigator.clipboard.writeText(pushUrl).then(() => {
                                    setCopiedToken(true);
                                    toast.ok("Copied Push Heartbeat URL");
                                    window.setTimeout(() => setCopiedToken(false), 1800);
                                });
                            }}
                        >
                            {copiedToken ? (
                                <Check className="h-3.5 w-3.5" />
                            ) : (
                                <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>{copiedToken ? "Copied" : "Copy URL"}</span>
                        </Button>
                    </div>
                </div>
            )}

            {/* Grouped Hairline Bento Cards */}
            {editable && summaryQuery.isLoading && !data ? (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {[0, 1].map((i) => (
                        <div key={i} className="sentinel-surface-card space-y-3 rounded-2xl p-4">
                            <div className="sentinel-shimmer h-4 w-36 rounded" />
                            <div className="sentinel-shimmer h-14 w-full rounded-xl" />
                            <div className="sentinel-shimmer h-14 w-full rounded-xl" />
                        </div>
                    ))}
                </div>
            ) : !data || data.groups.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] py-10 text-center text-[13px] text-[var(--text-muted)]">
                    No uptime monitors configured yet.
                </div>
            ) : (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                    {data.groups.map((group) => (
                        <section
                            key={group.group_name}
                            className="sentinel-surface-card min-w-0 space-y-3 rounded-2xl p-4"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 pb-2.5">
                                <span className="inline-flex items-center gap-2 text-[13px] font-bold tracking-tight text-[var(--text-primary)]">
                                    <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>{group.group_name}</span>
                                </span>
                                <Badge tone={group.down > 0 ? "err" : group.degraded > 0 ? "warn" : "ok"}>
                                    {group.up}/{group.total} UP
                                </Badge>
                            </div>

                            <div className="divide-y divide-[var(--border-subtle)]/55">
                                {group.monitors.map((rawMon) => {
                                    const fullMon = editable ? (rawMon as UptimeMonitorView) : null;
                                    const pubMon = !editable ? (rawMon as PublicStatusItem) : null;
                                    const monKey = fullMon?.id ?? pubMon?.slug ?? rawMon.name;
                                    const tlsDays = rawMon.tls_days_remaining;
                                    const tlsWarn =
                                        tlsDays !== null && tlsDays <= (fullMon?.check_tls_expiry_days ?? 21);

                                    return (
                                        <div key={monKey} className="space-y-2 py-3 first:pt-0.5 last:pb-0">
                                            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
                                                <div className="min-w-0 flex-1 basis-[180px]">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span
                                                            className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(rawMon.status)}`}
                                                        />
                                                        <span className="break-words text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                            {rawMon.name}
                                                        </span>
                                                        <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            {rawMon.kind}
                                                        </span>
                                                        {tlsDays !== null && (
                                                            <span
                                                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                                                                    tlsWarn
                                                                        ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                                        : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                                }`}
                                                            >
                                                                <ShieldCheck className="h-2.5 w-2.5" />
                                                                TLS {tlsDays}d
                                                            </span>
                                                        )}
                                                    </div>
                                                    {fullMon && (fullMon.target || fullMon.message) && (
                                                        <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                            {fullMon.target || "Push dead-man's switch"}
                                                            {fullMon.message ? ` · ${fullMon.message}` : ""}
                                                        </div>
                                                    )}
                                                </div>

                                                <div className="flex shrink-0 flex-wrap items-center gap-2.5 font-mono text-[11px] tabular-nums">
                                                    {rawMon.latency_ms !== null && (
                                                        <span className="text-[var(--text-primary)]">
                                                            {rawMon.latency_ms}ms
                                                        </span>
                                                    )}
                                                    {rawMon.uptime_24h_pct !== null && (
                                                        <span
                                                            className="text-[var(--text-muted)]"
                                                            title="24h uptime"
                                                        >
                                                            24h {rawMon.uptime_24h_pct.toFixed(1)}%
                                                        </span>
                                                    )}
                                                    {rawMon.uptime_30d_pct !== null && (
                                                        <span
                                                            className="hidden text-[var(--text-muted)] sm:inline"
                                                            title="30d uptime"
                                                        >
                                                            30d {rawMon.uptime_30d_pct.toFixed(1)}%
                                                        </span>
                                                    )}

                                                    {fullMon && (
                                                        <div className="flex items-center gap-0.5 pl-1">
                                                            {fullMon.kind !== "push" && (
                                                                <button
                                                                    type="button"
                                                                    disabled={testingId === fullMon.id}
                                                                    onClick={() =>
                                                                        void handleTestNow(fullMon.id)
                                                                    }
                                                                    title="Run probe now"
                                                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                                                >
                                                                    {testingId === fullMon.id ? (
                                                                        <Loader2 className="h-3 w-3 animate-spin" />
                                                                    ) : (
                                                                        <Play className="h-3 w-3" />
                                                                    )}
                                                                </button>
                                                            )}
                                                            {fullMon.kind === "push" && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        rotateMut.mutate({
                                                                            id: fullMon.id,
                                                                            name: fullMon.name,
                                                                        })
                                                                    }
                                                                    title="Rotate & show Push Heartbeat URL"
                                                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                                                >
                                                                    <KeyRound className="h-3 w-3" />
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    toggleMut.mutate({
                                                                        id: fullMon.id,
                                                                        enabled: !fullMon.enabled,
                                                                    })
                                                                }
                                                                title={
                                                                    fullMon.enabled
                                                                        ? "Pause monitor"
                                                                        : "Resume monitor"
                                                                }
                                                                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                            >
                                                                {fullMon.enabled ? (
                                                                    <Pause className="h-3 w-3" />
                                                                ) : (
                                                                    <Play className="h-3 w-3" />
                                                                )}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setEditingMonitor(fullMon);
                                                                    setEditorOpen(true);
                                                                }}
                                                                title="Edit monitor"
                                                                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                            >
                                                                <Pencil className="h-3 w-3" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    if (
                                                                        window.confirm(
                                                                            `Delete uptime monitor "${fullMon.name}"?`,
                                                                        )
                                                                    ) {
                                                                        deleteMut.mutate(fullMon.id);
                                                                    }
                                                                }}
                                                                title="Delete monitor"
                                                                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                                            >
                                                                <Trash2 className="h-3 w-3" />
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            <HeartbeatSparkline ticks={rawMon.ticks as UptimeTickView[]} />
                                        </div>
                                    );
                                })}
                            </div>
                        </section>
                    ))}
                </div>
            )}

            {editable && editorOpen && (
                <MonitorEditorModal
                    key={editingMonitor?.id ?? "new"}
                    open={editorOpen}
                    initial={editingMonitor}
                    saving={saveMut.isPending}
                    onSave={(req, editId) => saveMut.mutate({ req, editId })}
                    onClose={() => {
                        setEditorOpen(false);
                        setEditingMonitor(null);
                    }}
                />
            )}

            {editable && alertsOpen && (
                <AlertsConfigModal open={alertsOpen} onClose={() => setAlertsOpen(false)} />
            )}
        </div>
    );
}
