import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Clock, Send, ShieldAlert, XCircle } from "lucide-react";
import { api } from "../api/client";
import { SentinelLogo } from "../components/SentinelLogo";
import { Button } from "../components/ui";

export function AccessDeniedPage() {
    const params =
        typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
    const serviceName = params.get("service") || "this service";
    const serviceId = params.get("service_id");
    const returnUrl = params.get("return") || params.get("rd");
    const [note, setNote] = useState("");
    const [requestState, setRequestState] = useState<{
        id: string;
        status: "pending" | "approved" | "denied";
    } | null>(null);

    const requestMut = useMutation({
        mutationFn: () =>
            api.createAccessRequest({
                request_type: "service_access",
                target_type: "service",
                target_id: serviceId || serviceName,
                target_label: serviceName,
                reason: note.trim() || `Requesting access to ${serviceName}`,
            }),
        onSuccess: (created) => setRequestState({ id: created.id, status: "pending" }),
    });

    const pendingRequestId = requestState?.status === "pending" ? requestState.id : null;

    useEffect(() => {
        if (!pendingRequestId) return;
        let disposed = false;
        let ws: WebSocket | null = null;
        let reconnectTimer: number | null = null;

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
                        subscription_id: "access-request-live",
                        filter: {
                            event_types: ["security.access_request_decided", "security.device_trust_updated"],
                        },
                    }),
                );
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
                    if (
                        msg.event.event_type === "security.access_request_decided" &&
                        payload.request_id === pendingRequestId
                    ) {
                        const st = payload.status === "approved" ? "approved" : "denied";
                        setRequestState({ id: pendingRequestId, status: st });
                    }
                } catch {
                    // ignore malformed frames
                }
            };

            socket.onclose = () => {
                if (disposed || ws !== socket) return;
                ws = null;
                reconnectTimer = window.setTimeout(connectWs, 2500);
            };
        };

        connectWs();
        return () => {
            disposed = true;
            if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
            if (ws) {
                try {
                    ws.close();
                } catch {
                    // ignore
                }
            }
        };
    }, [pendingRequestId]);

    const safeReturnUrl =
        returnUrl && (returnUrl.startsWith("https://") || returnUrl.startsWith("http://")) ? returnUrl : null;

    return (
        <div className="flex min-h-[var(--app-height)] items-center justify-center bg-[var(--bg-canvas)] px-4 py-10 text-[var(--text-primary)]">
            <div className="sentinel-surface-card w-full max-w-md space-y-5 rounded-3xl p-6 text-center shadow-xl">
                <div className="flex flex-col items-center">
                    <SentinelLogo size={44} />
                    <div className="mt-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--status-warn-bg)] text-[var(--status-warn)]">
                        <ShieldAlert className="h-6 w-6" />
                    </div>
                    <h1 className="mt-3 text-[20px] font-semibold tracking-tight">Access Restricted</h1>
                    <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">
                        Your device isn&apos;t currently authorized to open{" "}
                        <strong className="text-[var(--text-primary)]">{serviceName}</strong>.
                    </p>
                </div>

                {requestState?.status === "approved" ? (
                    <div className="space-y-3">
                        <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] p-4">
                            <CheckCircle2 className="h-7 w-7 text-[var(--status-ok)]" />
                            <div className="text-[14px] font-semibold">Access Approved!</div>
                            <p className="text-[12.5px] text-[var(--text-secondary)]">
                                The household admin just unlocked {serviceName} for this device.
                            </p>
                        </div>
                        {safeReturnUrl && (
                            <Button
                                variant="primary"
                                className="w-full"
                                onClick={() => window.location.assign(safeReturnUrl)}
                            >
                                Open {serviceName}
                            </Button>
                        )}
                    </div>
                ) : requestState?.status === "denied" ? (
                    <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] p-4">
                        <XCircle className="h-7 w-7 text-[var(--status-err)]" />
                        <div className="text-[14px] font-semibold">Request Declined</div>
                        <p className="text-[12.5px] text-[var(--text-secondary)]">
                            The household admin declined access to {serviceName}.
                        </p>
                    </div>
                ) : requestState?.status === "pending" ? (
                    <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] p-4">
                        <Clock className="h-7 w-7 text-[var(--status-warn)]" />
                        <div className="text-[14px] font-semibold">Waiting for Approval</div>
                        <p className="text-[12.5px] text-[var(--text-secondary)]">
                            The household admin can approve your device in 1 tap from Sentinel. This page will
                            update live as soon as they respond.
                        </p>
                        <span className="mt-0.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-canvas)]/70 px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-warn)]">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--status-warn)]" />
                            Listening live…
                        </span>
                    </div>
                ) : (
                    <div className="space-y-3 text-left">
                        <input
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="Optional note (e.g. 'Trying to open Photos')"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px]"
                        />
                        {requestMut.isError && (
                            <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-[12px] text-[var(--status-err)]">
                                {requestMut.error instanceof Error
                                    ? requestMut.error.message
                                    : "Sign in to Sentinel first to request access."}
                            </div>
                        )}
                        <Button
                            variant="primary"
                            className="w-full"
                            disabled={requestMut.isPending}
                            onClick={() => requestMut.mutate()}
                        >
                            <Send className="h-4 w-4" />
                            {requestMut.isPending ? "Sending Request…" : "Request Access from Admin"}
                        </Button>
                    </div>
                )}

                <Button variant="ghost" className="w-full" onClick={() => window.location.assign("/")}>
                    Back to Sentinel Home
                </Button>
            </div>
        </div>
    );
}
