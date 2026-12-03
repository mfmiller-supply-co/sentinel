import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, Fingerprint, ShieldAlert, ShieldCheck, Smartphone, Wifi } from "lucide-react";
import { api, setCsrfToken } from "../api/client";
import { SentinelLogo } from "../components/SentinelLogo";
import { Badge, Button } from "../components/ui";
import {
    detectFriendlyDeviceLabel,
    isPasskeySupported,
    registerDevicePasskey,
} from "../pwa/nativeCapabilities";

function detectKind(): string {
    const ua = navigator.userAgent || "";
    if (/iPad/i.test(ua)) return "ipad";
    if (/iPhone/i.test(ua)) return "iphone";
    if (/Android/i.test(ua)) return "android";
    return "desktop";
}

export function EnrollDevicePage() {
    const [code, setCode] = useState(() => {
        if (typeof window === "undefined") return "";
        return (new URLSearchParams(window.location.search).get("code") ?? "").trim().toUpperCase();
    });
    const [customDeviceName, setCustomDeviceName] = useState<string | null>(null);
    const [enrolled, setEnrolled] = useState<{
        deviceId: string;
        trustStatus: string;
    } | null>(null);
    const [passkeySaved, setPasskeySaved] = useState(false);
    const [passkeyErr, setPasskeyErr] = useState<string | null>(null);

    const lookupQuery = useQuery({
        queryKey: ["enroll-lookup", code],
        queryFn: () => api.lookupEnrollment(code),
        enabled: code.trim().length >= 4,
        retry: false,
    });

    const deviceName = customDeviceName ?? lookupQuery.data?.label ?? detectFriendlyDeviceLabel();

    const redeemMut = useMutation({
        mutationFn: () =>
            api.redeemEnrollment({
                code: code.trim().toUpperCase(),
                device_name: deviceName.trim() || undefined,
                device_kind: detectKind(),
                platform: navigator.platform || undefined,
            }),
        onSuccess: (res) => {
            setCsrfToken(res.session.csrf_token);
            try {
                window.localStorage.setItem("sentinel.device.id.v1", res.device_id);
            } catch {
                // ignore
            }
            setEnrolled({ deviceId: res.device_id, trustStatus: res.trust_status });
        },
    });

    // Realtime approval listener: connects to Sentinel's WebSocket while pending so the instant
    // an admin approves or declines this device, the screen unlocks live without a refresh.
    const enrolledDeviceId = enrolled?.deviceId ?? null;
    const isPendingApproval = enrolled?.trustStatus === "pending";

    useEffect(() => {
        if (!enrolledDeviceId || !isPendingApproval) return;
        let disposed = false;
        let ws: WebSocket | null = null;
        let reconnectTimer: number | null = null;

        const applyTrustStatus = (nextStatus: string) => {
            if (disposed || !nextStatus) return;
            setEnrolled((prev) => {
                if (!prev || prev.trustStatus === nextStatus) return prev;
                return { ...prev, trustStatus: nextStatus };
            });
        };

        const syncFromServer = () => {
            void api
                .getMyDeviceTrustStatus()
                .then((res) => {
                    if (res.trust_status && res.trust_status !== "pending") {
                        applyTrustStatus(res.trust_status);
                    }
                })
                .catch(() => {
                    // ignore transient network glitches while waiting
                });
        };

        const connectWs = () => {
            if (disposed) return;
            const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
            const socket = new WebSocket(`${proto}//${window.location.host}/api/v1/ws`);
            ws = socket;

            socket.onopen = () => {
                if (disposed || ws !== socket) return;
                socket.send(
                    JSON.stringify({
                        type: "subscribe",
                        subscription_id: "enroll-approval",
                        filter: {
                            event_types: ["security.device_trust_updated", "security.access_request_decided"],
                        },
                    }),
                );
                // Reconcile once right after connecting in case approval landed mid-handshake
                syncFromServer();
            };

            socket.onmessage = (ev) => {
                if (disposed) return;
                try {
                    const msg = JSON.parse(String(ev.data)) as {
                        type?: string;
                        event?: { event_type?: string; payload?: Record<string, unknown> };
                    };
                    if (msg.type !== "event" || !msg.event) return;
                    const payload = msg.event.payload ?? {};
                    const evDeviceId = typeof payload.device_id === "string" ? payload.device_id : undefined;
                    if (evDeviceId && evDeviceId !== enrolledDeviceId) return;

                    if (msg.event.event_type === "security.device_trust_updated") {
                        const nextStatus =
                            typeof payload.trust_status === "string" ? payload.trust_status : "";
                        if (nextStatus) applyTrustStatus(nextStatus);
                    } else if (msg.event.event_type === "security.access_request_decided") {
                        const trust =
                            typeof payload.trust_status === "string"
                                ? payload.trust_status
                                : payload.status === "approved"
                                  ? "approved"
                                  : payload.status === "denied"
                                    ? "blocked"
                                    : "";
                        if (trust) applyTrustStatus(trust);
                    }
                } catch {
                    // ignore malformed frames
                }
            };

            socket.onclose = () => {
                if (disposed || ws !== socket) return;
                ws = null;
                reconnectTimer = window.setTimeout(connectWs, 2000);
            };
        };

        connectWs();
        // iOS Safari fallback when switching apps / returning to tab
        const onVisible = () => {
            if (document.visibilityState === "visible") {
                syncFromServer();
            }
        };
        document.addEventListener("visibilitychange", onVisible);
        const pollTimer = window.setInterval(syncFromServer, 5000);

        return () => {
            disposed = true;
            document.removeEventListener("visibilitychange", onVisible);
            window.clearInterval(pollTimer);
            if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
            if (ws) {
                try {
                    ws.close();
                } catch {
                    // ignore
                }
            }
        };
    }, [enrolledDeviceId, isPendingApproval]);

    const handleRegisterPasskey = async () => {
        setPasskeyErr(null);
        try {
            await registerDevicePasskey();
            setPasskeySaved(true);
        } catch (err) {
            setPasskeyErr(err instanceof Error ? err.message : "Could not save passkey");
        }
    };

    const info = lookupQuery.data;

    return (
        <div className="flex min-h-[var(--app-height)] items-center justify-center bg-[var(--bg-canvas)] px-4 py-10 text-[var(--text-primary)]">
            <div className="sentinel-surface-card w-full max-w-md space-y-5 rounded-3xl p-6 shadow-xl">
                <div className="flex flex-col items-center text-center">
                    <SentinelLogo size={48} />
                    <h1 className="mt-3 text-[21px] font-semibold tracking-tight">Connect to Sentinel</h1>
                    <p className="mt-1 text-[13px] text-[var(--text-muted)]">
                        Authorize this device for your household smart home &amp; services.
                    </p>
                </div>

                {enrolled ? (
                    <div className="space-y-4">
                        {enrolled.trustStatus === "approved" ? (
                            <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] p-4 text-center">
                                <CheckCircle2 className="h-8 w-8 text-[var(--status-ok)]" />
                                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Device Connected &amp; Approved
                                </div>
                                <p className="text-[12.5px] text-[var(--text-secondary)]">
                                    You&apos;re signed in and authorized. Save Face ID / Touch ID for 1-tap
                                    login next time.
                                </p>
                            </div>
                        ) : enrolled.trustStatus === "blocked" ? (
                            <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] p-4 text-center">
                                <ShieldAlert className="h-8 w-8 text-[var(--status-err)]" />
                                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Device Access Declined
                                </div>
                                <p className="text-[12.5px] text-[var(--text-secondary)]">
                                    The household admin declined or blocked this device. Ask them to approve
                                    it in Settings → Access &amp; Firewall.
                                </p>
                            </div>
                        ) : (
                            <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] p-4 text-center">
                                <Clock className="h-8 w-8 text-[var(--status-warn)]" />
                                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Waiting for Admin Approval
                                </div>
                                <p className="text-[12.5px] text-[var(--text-secondary)]">
                                    Your pairing request was sent to the household admin. Once they tap
                                    Approve, this screen unlocks live automatically.
                                </p>
                                <span className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-canvas)]/70 px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--status-warn)]" />
                                    Listening live for approval…
                                </span>
                            </div>
                        )}

                        {enrolled.trustStatus !== "blocked" && isPasskeySupported() && !passkeySaved && (
                            <Button
                                variant="secondary"
                                className="w-full"
                                onClick={() => void handleRegisterPasskey()}
                            >
                                <Fingerprint className="h-4 w-4 text-[var(--accent)]" />
                                Enable Face ID / Touch ID Passkey
                            </Button>
                        )}
                        {passkeySaved && (
                            <div className="rounded-xl bg-[var(--status-ok-bg)] px-3 py-2 text-center text-[12.5px] font-medium text-[var(--status-ok)]">
                                Passkey saved on this device!
                            </div>
                        )}
                        {passkeyErr && (
                            <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-center text-[12px] text-[var(--status-err)]">
                                {passkeyErr}
                            </div>
                        )}

                        {enrolled.trustStatus === "approved" && (
                            <Button
                                variant="primary"
                                className="w-full"
                                onClick={() => window.location.assign("/")}
                            >
                                Open Sentinel
                            </Button>
                        )}
                        {enrolled.trustStatus === "pending" && (
                            <Button
                                variant="ghost"
                                className="w-full"
                                onClick={() => window.location.assign("/")}
                            >
                                Continue to Sentinel anyway
                            </Button>
                        )}
                    </div>
                ) : (
                    <div className="space-y-4">
                        <label className="block space-y-1.5 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Pairing Code</span>
                            <input
                                value={code}
                                onChange={(e) => setCode(e.target.value.toUpperCase())}
                                placeholder="e.g. 7K4M9P"
                                className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-center font-mono text-[18px] font-bold tracking-[0.2em] uppercase"
                            />
                        </label>

                        {lookupQuery.isError && code.length >= 4 && (
                            <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-center text-[12.5px] text-[var(--status-err)]">
                                Pairing code not found. Double-check the QR or ask the household admin for a
                                fresh link.
                            </div>
                        )}

                        {info && !info.valid && (
                            <div className="rounded-xl bg-[var(--status-warn-bg)] px-3 py-2 text-center text-[12.5px] text-[var(--status-warn)]">
                                {info.reason || "This invite is no longer valid."}
                            </div>
                        )}

                        {info && info.valid && (
                            <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/45 p-3.5">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                                        {info.label}
                                    </span>
                                    <Badge tone="info">{info.target_role_name}</Badge>
                                </div>
                                <div className="flex flex-wrap gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                                    <span className="inline-flex items-center gap-1">
                                        <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        Account: {info.target_user_label}
                                    </span>
                                    {info.lan_only && (
                                        <span className="inline-flex items-center gap-1">
                                            <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            Home Wi-Fi / Tailscale
                                        </span>
                                    )}
                                </div>
                            </div>
                        )}

                        <label className="block space-y-1.5 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Name This Device</span>
                            <input
                                value={deviceName}
                                onChange={(e) => setCustomDeviceName(e.target.value)}
                                placeholder="e.g. Partner iPhone"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13.5px]"
                            />
                        </label>

                        {redeemMut.isError && (
                            <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-center text-[12.5px] text-[var(--status-err)]">
                                {redeemMut.error instanceof Error
                                    ? redeemMut.error.message
                                    : "Could not pair device"}
                            </div>
                        )}

                        <Button
                            variant="primary"
                            className="w-full"
                            disabled={!info?.valid || redeemMut.isPending}
                            onClick={() => redeemMut.mutate()}
                        >
                            <Smartphone className="h-4 w-4" />
                            {redeemMut.isPending ? "Connecting…" : "Connect This Device"}
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
}
