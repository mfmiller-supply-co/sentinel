import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Send, ShieldAlert } from "lucide-react";
import { api } from "../api/client";
import { SentinelLogo } from "../components/SentinelLogo";
import { Button } from "../components/ui";

export function AccessDeniedPage() {
    const params =
        typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
    const serviceName = params.get("service") || "this service";
    const serviceId = params.get("service_id");
    const [note, setNote] = useState("");
    const [sent, setSent] = useState(false);

    const requestMut = useMutation({
        mutationFn: () =>
            api.createAccessRequest({
                request_type: "service_access",
                target_type: "service",
                target_id: serviceId || serviceName,
                target_label: serviceName,
                reason: note.trim() || `Requesting access to ${serviceName}`,
            }),
        onSuccess: () => setSent(true),
    });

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

                {sent ? (
                    <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] p-4">
                        <CheckCircle2 className="h-7 w-7 text-[var(--status-ok)]" />
                        <div className="text-[14px] font-semibold">Request Sent</div>
                        <p className="text-[12.5px] text-[var(--text-secondary)]">
                            The household admin can approve your device in 1 tap from Sentinel.
                        </p>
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
