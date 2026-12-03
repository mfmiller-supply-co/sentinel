import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, Fingerprint, ShieldCheck, Smartphone, Wifi } from "lucide-react";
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
                        ) : (
                            <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] p-4 text-center">
                                <Clock className="h-8 w-8 text-[var(--status-warn)]" />
                                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Waiting for Admin Approval
                                </div>
                                <p className="text-[12.5px] text-[var(--text-secondary)]">
                                    Your pairing request was sent to the household admin. Once they tap
                                    Approve, this device unlocks automatically.
                                </p>
                            </div>
                        )}

                        {isPasskeySupported() && !passkeySaved && (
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

                        <Button
                            variant="primary"
                            className="w-full"
                            onClick={() => window.location.assign("/")}
                        >
                            Open Sentinel
                        </Button>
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
                                placeholder="e.g. Kels' iPhone"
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
