import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Bell,
    BellOff,
    CheckCircle2,
    Database,
    Download,
    Fingerprint,
    KeyRound,
    Loader2,
    PlusSquare,
    Radio,
    RefreshCw,
    Share,
    ShieldCheck,
    Smartphone,
    Trash2,
    WifiOff,
} from "lucide-react";
import { api } from "../api/client";
import { hapticTap, isPasskeySupported, registerDevicePasskey } from "../pwa/nativeCapabilities";
import {
    getOfflineVaultSummary,
    saveOfflineAssets,
    saveOfflineCircuits,
    saveOfflineDocuments,
} from "../pwa/offlineVault";
import {
    applyPwaUpdate,
    checkForPwaUpdate,
    disableDoorbellAlerts,
    enableDoorbellAlerts,
    promptNativeInstall,
    sendTestDoorbellNotification,
    setDetectionAlertsEnabled,
    usePwa,
} from "../pwa/usePwa";
import { toast } from "../store/toastStore";
import { Badge, Button, IosSwitch, ModalDialog, Section } from "./ui";
import { BootLoadingScreen } from "./StateScreens";

export function PwaInstallSheet({
    open,
    onOpenChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const pwa = usePwa();
    const [installing, setInstalling] = useState(false);

    const handleNativeInstall = async () => {
        setInstalling(true);
        const outcome = await promptNativeInstall();
        setInstalling(false);
        if (outcome === "accepted") {
            onOpenChange(false);
        }
    };

    return (
        <ModalDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Install Sentinel App"
            description="Run Sentinel full-screen on your Home Screen or Dock with instant launch and no browser bars."
            size="md"
        >
            <div className="space-y-4">
                <div className="flex items-center gap-3.5 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/70 p-3.5">
                    <img
                        src="/apple-touch-icon.png"
                        alt="Sentinel app icon"
                        className="h-14 w-14 shrink-0 rounded-[14px] shadow-[var(--shadow-sm)]"
                    />
                    <div className="min-w-0">
                        <div className="text-[15px] font-semibold text-[var(--text-primary)]">Sentinel</div>
                        <div className="text-[12.5px] text-[var(--text-muted)]">
                            Smart Home · Cameras · Doorbell Intercom · House
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                            {pwa.isSecureContext ? (
                                <Badge tone="ok">HTTPS Ready</Badge>
                            ) : (
                                <Badge tone="warn">Open over HTTPS for full features</Badge>
                            )}
                            {pwa.swStatus === "active" || pwa.swStatus === "update-ready" ? (
                                <Badge tone="info">Offline Shell Active</Badge>
                            ) : null}
                        </div>
                    </div>
                </div>

                {pwa.isStandalone ? (
                    <div className="flex items-center gap-2.5 rounded-2xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] px-4 py-3 text-[13.5px] font-medium text-[var(--status-ok)]">
                        <CheckCircle2 className="h-5 w-5 shrink-0" />
                        <span>Sentinel is already installed and running as an app on this device.</span>
                    </div>
                ) : pwa.canNativeInstall ? (
                    <div className="space-y-3">
                        <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                            Install Sentinel directly to your device for full-screen controls, quick
                            shortcuts, and faster loading.
                        </p>
                        <Button
                            variant="primary"
                            size="md"
                            className="w-full"
                            onClick={() => void handleNativeInstall()}
                            disabled={installing}
                        >
                            <Download className="h-4 w-4" />
                            {installing ? "Opening installer…" : "Install Sentinel"}
                        </Button>
                    </div>
                ) : pwa.isIos ? (
                    <ol className="space-y-2.5 text-[13.5px] text-[var(--text-secondary)]">
                        <li className="flex items-start gap-3 rounded-2xl border border-[var(--border-subtle)]/60 bg-[var(--bg-subtle)]/50 p-3">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Share className="h-4 w-4" />
                            </span>
                            <div>
                                <div className="font-semibold text-[var(--text-primary)]">
                                    1. Tap Share in Safari
                                </div>
                                <div className="text-[12.5px] text-[var(--text-muted)]">
                                    Tap the square-with-arrow Share icon in Safari&apos;s toolbar.
                                </div>
                            </div>
                        </li>
                        <li className="flex items-start gap-3 rounded-2xl border border-[var(--border-subtle)]/60 bg-[var(--bg-subtle)]/50 p-3">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                                <PlusSquare className="h-4 w-4" />
                            </span>
                            <div>
                                <div className="font-semibold text-[var(--text-primary)]">
                                    2. Tap &ldquo;Add to Home Screen&rdquo;
                                </div>
                                <div className="text-[12.5px] text-[var(--text-muted)]">
                                    Scroll the Share sheet and choose Add to Home Screen, then tap Add.
                                </div>
                            </div>
                        </li>
                        <li className="flex items-start gap-3 rounded-2xl border border-[var(--border-subtle)]/60 bg-[var(--bg-subtle)]/50 p-3">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--status-ok-bg)] text-[var(--status-ok)]">
                                <Smartphone className="h-4 w-4" />
                            </span>
                            <div>
                                <div className="font-semibold text-[var(--text-primary)]">
                                    3. Launch from your Home Screen
                                </div>
                                <div className="text-[12.5px] text-[var(--text-muted)]">
                                    Opens full-screen like a native app, with live cameras and doorbell mic
                                    ready.
                                </div>
                            </div>
                        </li>
                    </ol>
                ) : (
                    <div className="space-y-2.5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                        <p>
                            <strong>On macOS Safari:</strong> Click <strong>File → Add to Dock…</strong> in
                            the menu bar to pin Sentinel as a standalone Mac app.
                        </p>
                        <p>
                            <strong>On Chrome, Edge, or Brave:</strong> Click the install icon in the address
                            bar (or open the browser menu → <strong>Install Sentinel</strong>).
                        </p>
                    </div>
                )}

                <div className="flex justify-end pt-1">
                    <Button variant="ghost" onClick={() => onOpenChange(false)}>
                        Done
                    </Button>
                </div>
            </div>
        </ModalDialog>
    );
}

/**
 * Non-intrusive background update hairline + branded Sentinel full-screen splash
 * whenever a pre-cached PWA update is actively swapping in.
 */
export function PwaUpdateOverlay() {
    const pwa = usePwa();

    return (
        <>
            {pwa.isUpdating && !pwa.isApplyingUpdate && (
                <div
                    role="status"
                    aria-label="Downloading Sentinel update in background"
                    className="pointer-events-none fixed inset-x-0 top-0 z-[95] h-[2.5px] overflow-hidden bg-transparent"
                >
                    <div className="sentinel-progress-bar h-full w-1/2 rounded-full bg-[var(--accent)] opacity-90" />
                </div>
            )}

            {pwa.isApplyingUpdate && (
                <div className="sentinel-backdrop-in fixed inset-0 z-[100]">
                    <BootLoadingScreen status="Updating Sentinel…" />
                </div>
            )}
        </>
    );
}

export function PwaBanners() {
    const pwa = usePwa();

    if (pwa.isOnline && !pwa.updateReady) {
        return null;
    }

    return (
        <div className="shrink-0 space-y-1.5 px-4 pt-2 sm:px-6 lg:px-8">
            {!pwa.isOnline && (
                <div
                    role="status"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-3.5 py-2 text-[13px] text-[var(--status-warn)]"
                >
                    <span className="flex items-center gap-2 font-medium">
                        <WifiOff className="h-4 w-4 shrink-0" />
                        You&apos;re offline — check home Wi-Fi or Tailscale to reconnect.
                    </span>
                </div>
            )}

            {pwa.updateReady && (
                <div
                    role="status"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3.5 py-2 text-[13px] text-[var(--text-primary)]"
                >
                    <span className="flex items-center gap-2 font-medium">
                        <RefreshCw className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        Update ready in background — will apply on next launch or tap Update.
                    </span>
                    <Button variant="primary" size="sm" onClick={() => applyPwaUpdate()}>
                        Update Now
                    </Button>
                </div>
            )}
        </div>
    );
}

const CAMERA_ALERT_RULES_KEY = "camera_alert_rules";

interface CameraAlertRules {
    person: boolean;
    package: boolean;
    vehicle: boolean;
    animal: boolean;
    motion: boolean;
    audio: boolean;
    cooldown_secs: number;
    muted_camera_ids: string[];
}

const DEFAULT_CAMERA_ALERT_RULES: CameraAlertRules = {
    person: true,
    package: true,
    vehicle: false,
    animal: false,
    motion: false,
    audio: false,
    cooldown_secs: 90,
    muted_camera_ids: [],
};

function parseCameraAlertRules(raw: Record<string, unknown> | undefined): CameraAlertRules {
    if (!raw || typeof raw !== "object") return DEFAULT_CAMERA_ALERT_RULES;
    const muted = Array.isArray(raw.muted_camera_ids)
        ? raw.muted_camera_ids.filter((v): v is string => typeof v === "string")
        : [];
    const cd =
        typeof raw.cooldown_secs === "number" && Number.isFinite(raw.cooldown_secs)
            ? raw.cooldown_secs
            : DEFAULT_CAMERA_ALERT_RULES.cooldown_secs;
    return {
        person: typeof raw.person === "boolean" ? raw.person : DEFAULT_CAMERA_ALERT_RULES.person,
        package: typeof raw.package === "boolean" ? raw.package : DEFAULT_CAMERA_ALERT_RULES.package,
        vehicle: typeof raw.vehicle === "boolean" ? raw.vehicle : DEFAULT_CAMERA_ALERT_RULES.vehicle,
        animal: typeof raw.animal === "boolean" ? raw.animal : DEFAULT_CAMERA_ALERT_RULES.animal,
        motion: typeof raw.motion === "boolean" ? raw.motion : DEFAULT_CAMERA_ALERT_RULES.motion,
        audio: typeof raw.audio === "boolean" ? raw.audio : DEFAULT_CAMERA_ALERT_RULES.audio,
        cooldown_secs: cd,
        muted_camera_ids: muted,
    };
}

export function PushAlertsPanel({ onStatusNote }: { onStatusNote?: (note: string) => void } = {}) {
    const qc = useQueryClient();
    const pwa = usePwa();
    const [pushBusy, setPushBusy] = useState(false);
    const [testingPush, setTestingPush] = useState(false);
    const [inlineNote, setInlineNote] = useState<string | null>(null);

    const rulesQuery = useQuery({
        queryKey: ["preference", CAMERA_ALERT_RULES_KEY],
        queryFn: () => api.getPreference(CAMERA_ALERT_RULES_KEY),
        staleTime: 30_000,
    });
    const resourcesQuery = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
        staleTime: 60_000,
    });

    const rules = useMemo(() => parseCameraAlertRules(rulesQuery.data), [rulesQuery.data]);
    const cameras = useMemo(
        () => (resourcesQuery.data ?? []).filter((r) => r.kind === "camera" || r.kind === "doorbell"),
        [resourcesQuery.data],
    );

    const saveRulesMut = useMutation({
        mutationFn: (next: CameraAlertRules) => api.putPreference(CAMERA_ALERT_RULES_KEY, next),
        onSuccess: (_res, next) => {
            qc.setQueryData(["preference", CAMERA_ALERT_RULES_KEY], next);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save alert rules");
        },
    });

    const updateRules = (patch: Partial<CameraAlertRules>) => {
        hapticTap();
        const next: CameraAlertRules = { ...rules, ...patch };
        saveRulesMut.mutate(next);
    };

    const toggleMutedCamera = (camId: string) => {
        const exists = rules.muted_camera_ids.includes(camId);
        const muted_camera_ids = exists
            ? rules.muted_camera_ids.filter((id) => id !== camId)
            : [...rules.muted_camera_ids, camId];
        updateRules({ muted_camera_ids });
    };

    const reportNote = (msg: string) => {
        if (onStatusNote) {
            onStatusNote(msg);
        } else {
            setInlineNote(msg);
        }
    };

    const handleToggleDoorbellAlerts = async (next: boolean) => {
        hapticTap();
        setPushBusy(true);
        try {
            if (!next) {
                await disableDoorbellAlerts();
                await qc.invalidateQueries({ queryKey: ["my-push-subscriptions"] });
                reportNote("Doorbell push alerts turned off on this device.");
                return;
            }
            const result = await enableDoorbellAlerts();
            await qc.invalidateQueries({ queryKey: ["my-push-subscriptions"] });
            if (result === "granted") {
                reportNote(
                    pwa.pushSupported
                        ? "Background Web Push enabled for Doorbell Rings — alerts will arrive even when Sentinel is closed."
                        : "Doorbell alerts enabled on this device.",
                );
                await sendTestDoorbellNotification();
            } else if (result === "denied") {
                reportNote(
                    "Notifications are blocked by your browser settings. Allow notifications for Sentinel and try again.",
                );
            } else {
                reportNote(
                    pwa.isIos && !pwa.isStandalone
                        ? "On iPhone and iPad, install Sentinel to your Home Screen first to enable lock-screen push alerts."
                        : "Browser notifications aren't available in this context.",
                );
            }
        } finally {
            setPushBusy(false);
        }
    };

    const handleToggleDetectionAlerts = async (next: boolean) => {
        hapticTap();
        setPushBusy(true);
        try {
            const result = await setDetectionAlertsEnabled(next);
            await qc.invalidateQueries({ queryKey: ["my-push-subscriptions"] });
            if (!next) {
                reportNote("Person & Package push alerts turned off on this device.");
            } else if (result === "granted") {
                reportNote("Person & Package background push alerts enabled on this device.");
            } else if (result === "denied") {
                reportNote("Allow notifications for Sentinel in your device settings first.");
            } else {
                reportNote(
                    pwa.isIos && !pwa.isStandalone
                        ? "Add Sentinel to your Home Screen on iOS to receive background push notifications."
                        : "Push notifications are not available in this browser context.",
                );
            }
        } finally {
            setPushBusy(false);
        }
    };

    const handleSendTestPush = async () => {
        hapticTap();
        setTestingPush(true);
        try {
            const report = await sendTestDoorbellNotification();
            if (report) {
                toast.ok(
                    `Sent background Web Push (${report.delivered}/${report.attempted} device${report.attempted === 1 ? "" : "s"})`,
                );
            } else {
                toast.ok("Sent local test notification");
            }
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Test push failed");
        } finally {
            setTestingPush(false);
        }
    };

    const alertsGranted = pwa.notificationPermission === "granted";

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-3.5">
            <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Bell className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                        <div className="text-[14px] font-medium text-[var(--text-primary)]">
                            Doorbell Ring Push Alerts
                        </div>
                        <div className="text-[12px] text-[var(--text-muted)]">
                            Lock-screen push notification &amp; app badge even when Sentinel is closed.
                        </div>
                    </div>
                </div>
                <IosSwitch
                    checked={pwa.doorbellAlertsEnabled && alertsGranted}
                    disabled={pushBusy}
                    onChange={(next) => void handleToggleDoorbellAlerts(next)}
                    ariaLabel="Enable doorbell ring push alerts"
                />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)]/60 pt-2.5">
                <div className="min-w-0 pl-12">
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                        Camera Detection Alerts
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                        Defaults to Person &amp; Package with smart cooldown so routine motion won&apos;t spam
                        you.
                    </div>
                </div>
                <IosSwitch
                    size="sm"
                    checked={pwa.detectionAlertsEnabled && alertsGranted}
                    disabled={pushBusy}
                    onChange={(next) => void handleToggleDetectionAlerts(next)}
                    ariaLabel="Enable camera detection push alerts"
                />
            </div>

            {pwa.detectionAlertsEnabled && alertsGranted && (
                <div className="space-y-3 border-t border-[var(--border-subtle)]/50 pt-3 pl-12">
                    <div className="space-y-1.5">
                        <div className="text-[11.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                            Alert On
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {(
                                [
                                    { key: "person", label: "Person" },
                                    { key: "package", label: "Package" },
                                    { key: "vehicle", label: "Vehicle" },
                                    { key: "animal", label: "Animal" },
                                    { key: "motion", label: "Motion" },
                                    { key: "audio", label: "Audio" },
                                ] as const
                            ).map((item) => {
                                const active = rules[item.key];
                                return (
                                    <button
                                        key={item.key}
                                        type="button"
                                        disabled={saveRulesMut.isPending}
                                        onClick={() => updateRules({ [item.key]: !active })}
                                        className={`cursor-pointer rounded-full border px-3 py-1 text-[12px] font-semibold transition active:scale-95 ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {item.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className="space-y-1.5">
                        <div className="text-[11.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                            Per-Camera Cooldown
                        </div>
                        <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5 text-[11.5px]">
                            {(
                                [
                                    { secs: 30, label: "30s" },
                                    { secs: 90, label: "90s" },
                                    { secs: 180, label: "3m" },
                                    { secs: 300, label: "5m" },
                                ] as const
                            ).map((opt) => (
                                <button
                                    key={opt.secs}
                                    type="button"
                                    disabled={saveRulesMut.isPending}
                                    onClick={() => updateRules({ cooldown_secs: opt.secs })}
                                    className={`cursor-pointer rounded-full px-2.5 py-1 font-mono font-semibold transition ${
                                        rules.cooldown_secs === opt.secs
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {cameras.length > 0 && (
                        <div className="space-y-1.5">
                            <div className="text-[11.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                                Active Cameras
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {cameras.map((cam) => {
                                    const muted = rules.muted_camera_ids.includes(cam.id);
                                    return (
                                        <button
                                            key={cam.id}
                                            type="button"
                                            disabled={saveRulesMut.isPending}
                                            onClick={() => toggleMutedCamera(cam.id)}
                                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition active:scale-95 ${
                                                muted
                                                    ? "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-muted)] line-through opacity-70 hover:opacity-100"
                                                    : "border-[var(--border-strong)]/70 bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)]/60"
                                            }`}
                                        >
                                            {muted ? (
                                                <BellOff className="h-3 w-3 text-[var(--text-muted)]" />
                                            ) : (
                                                <Bell className="h-3 w-3 text-[var(--accent)]" />
                                            )}
                                            <span>{cam.name}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {(pwa.doorbellAlertsEnabled || pwa.detectionAlertsEnabled) && alertsGranted && (
                <div className="flex flex-wrap items-center gap-2 pt-1 pl-12">
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={testingPush}
                        onClick={() => void handleSendTestPush()}
                    >
                        {testingPush ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <Bell className="h-3.5 w-3.5" />
                        )}
                        Send Test Push
                    </Button>
                </div>
            )}

            {!onStatusNote && inlineNote && (
                <div className="rounded-xl bg-[var(--bg-canvas)]/60 px-3 py-2 text-[12px] text-[var(--text-secondary)]">
                    {inlineNote}
                </div>
            )}
        </div>
    );
}

export function PasskeyManagementPanel() {
    const qc = useQueryClient();
    const [passkeyBusy, setPasskeyBusy] = useState(false);
    const [deletingPasskeyId, setDeletingPasskeyId] = useState<string | null>(null);

    const passkeysQuery = useQuery({
        queryKey: ["my-passkeys"],
        queryFn: api.listPasskeys,
        staleTime: 30_000,
    });
    const policyQuery = useQuery({
        queryKey: ["my-passkey-policy"],
        queryFn: api.getPasskeyPolicy,
        staleTime: 30_000,
    });
    const [policyBusy, setPolicyBusy] = useState(false);

    const passkeys = passkeysQuery.data ?? [];
    const passkeyOnly = Boolean(policyQuery.data?.passkey_only);
    const passkeySupported = isPasskeySupported();

    const handleTogglePasskeyOnly = async () => {
        hapticTap();
        const next = !passkeyOnly;
        setPolicyBusy(true);
        try {
            await api.setPasskeyPolicy(next);
            await qc.invalidateQueries({ queryKey: ["my-passkey-policy"] });
            toast.ok(
                next
                    ? "Passkey-Only enabled — password sign-in is now disabled for your account."
                    : "Passkey-Only disabled — password sign-in re-enabled.",
            );
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not update passkey policy");
        } finally {
            setPolicyBusy(false);
        }
    };

    const handleAddPasskey = async () => {
        hapticTap();
        setPasskeyBusy(true);
        try {
            const created = await registerDevicePasskey();
            await qc.invalidateQueries({ queryKey: ["my-passkeys"] });
            await qc.invalidateQueries({ queryKey: ["auth-status"] });
            toast.ok(`Saved passkey "${created.label}" — you can now sign in with Face ID / Touch ID!`);
        } catch (err) {
            if (err instanceof DOMException && err.name === "NotAllowedError") {
                toast.info("Passkey setup cancelled");
            } else {
                toast.err(err instanceof Error ? err.message : "Could not register passkey");
            }
        } finally {
            setPasskeyBusy(false);
        }
    };

    const handleDeletePasskey = async (credentialId: string, label: string) => {
        if (!window.confirm(`Remove passkey "${label}"?`)) return;
        setDeletingPasskeyId(credentialId);
        try {
            await api.deletePasskey(credentialId);
            await qc.invalidateQueries({ queryKey: ["my-passkeys"] });
            await qc.invalidateQueries({ queryKey: ["my-passkey-policy"] });
            await qc.invalidateQueries({ queryKey: ["auth-status"] });
            toast.ok(`Removed passkey "${label}"`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not remove passkey");
        } finally {
            setDeletingPasskeyId(null);
        }
    };

    return (
        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Fingerprint className="h-4.5 w-4.5" />
                    </span>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-medium text-[var(--text-primary)]">
                                Face ID / Touch ID Passkeys
                            </span>
                            {passkeys.length > 0 && <Badge tone="ok">{passkeys.length} saved</Badge>}
                        </div>
                        <div className="text-[12px] text-[var(--text-muted)]">
                            1-tap biometric sign-in stored locally on your household server.
                        </div>
                    </div>
                </div>
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={!passkeySupported || passkeyBusy}
                    onClick={() => void handleAddPasskey()}
                >
                    {passkeyBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                        <KeyRound className="h-3.5 w-3.5" />
                    )}
                    {passkeyBusy ? "Confirming…" : "Add Passkey"}
                </Button>
            </div>

            {!passkeySupported ? (
                <div className="pl-12 text-[12px] text-[var(--text-muted)]">
                    Open Sentinel over HTTPS in Safari, Chrome, or Edge to register Face ID / Touch ID.
                </div>
            ) : passkeys.length > 0 ? (
                <div className="divide-y divide-[var(--border-subtle)]/60 rounded-xl border border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/45">
                    {passkeys.map((pk) => (
                        <div
                            key={pk.credential_id}
                            className="flex items-center justify-between gap-2 px-3 py-2 text-[12.5px]"
                        >
                            <div className="min-w-0">
                                <div className="truncate font-medium text-[var(--text-primary)]">
                                    {pk.label}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    Added {new Date(pk.created_at).toLocaleDateString()}
                                    {pk.last_used_at
                                        ? ` · Last used ${new Date(pk.last_used_at).toLocaleDateString()}`
                                        : ""}
                                </div>
                            </div>
                            <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Remove passkey ${pk.label}`}
                                disabled={deletingPasskeyId === pk.credential_id}
                                onClick={() => void handleDeletePasskey(pk.credential_id, pk.label)}
                                className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                            >
                                {deletingPasskeyId === pk.credential_id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                )}
                            </Button>
                        </div>
                    ))}
                </div>
            ) : null}

            {/* Passkey-Only Hardening Toggle */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-3 py-2.5">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            Passkey-Only Sign-In
                        </span>
                        {passkeyOnly && <Badge tone="ok">Password disabled</Badge>}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {passkeys.length > 0
                            ? "Block password logins for your account and require Face ID / Touch ID. Auto-resets if you remove your last passkey."
                            : "Save at least one passkey above to enable passwordless-only protection."}
                    </p>
                </div>
                <button
                    type="button"
                    role="switch"
                    aria-checked={passkeyOnly}
                    aria-label="Require passkey-only sign-in"
                    disabled={policyBusy || (!passkeyOnly && passkeys.length === 0)}
                    onClick={() => void handleTogglePasskeyOnly()}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        passkeyOnly
                            ? "border-[var(--accent)] bg-[var(--accent)]"
                            : "border-[var(--border-strong)] bg-[var(--bg-subtle)]"
                    }`}
                >
                    <span
                        className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-sm transition-transform ${
                            passkeyOnly ? "translate-x-[21px]" : "translate-x-[2px]"
                        }`}
                    />
                </button>
            </div>
        </div>
    );
}

export function PwaAppCard() {
    const qc = useQueryClient();
    const pwa = usePwa();
    const [installSheetOpen, setInstallSheetOpen] = useState(false);
    const [statusNote, setStatusNote] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);
    const [syncingVault, setSyncingVault] = useState(false);

    const pushSubsQuery = useQuery({
        queryKey: ["my-push-subscriptions"],
        queryFn: api.listPushSubscriptions,
        staleTime: 30_000,
    });

    const vaultQuery = useQuery({
        queryKey: ["offline-vault-summary"],
        queryFn: getOfflineVaultSummary,
        staleTime: 10_000,
    });

    const pushSubs = pushSubsQuery.data ?? [];
    const vault = vaultQuery.data;

    const handleInstallClick = async () => {
        if (pwa.canNativeInstall) {
            const outcome = await promptNativeInstall();
            if (outcome === "accepted") {
                setStatusNote("Sentinel installed! You can launch it from your Home Screen or Dock.");
            }
            return;
        }
        setInstallSheetOpen(true);
    };

    const handleSyncOfflineVault = async () => {
        hapticTap();
        setSyncingVault(true);
        try {
            const [circuits, assets, docs] = await Promise.all([
                api.houseListCircuits(null),
                api.houseListAssets(null),
                api.houseListDocuments(),
            ]);
            await Promise.all([
                saveOfflineCircuits(circuits),
                saveOfflineAssets(assets),
                saveOfflineDocuments(docs),
            ]);
            await qc.invalidateQueries({ queryKey: ["offline-vault-summary"] });
            toast.ok(
                `Offline vault synced (${circuits.length} circuits · ${assets.length} assets · ${docs.length} manuals)`,
            );
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not sync offline vault");
        } finally {
            setSyncingVault(false);
        }
    };

    const handleCheckUpdate = async () => {
        setChecking(true);
        const res = await checkForPwaUpdate();
        setChecking(false);
        if (res === "update-found") {
            setStatusNote("New version downloaded — tap Refresh to update.");
        } else if (res === "up-to-date") {
            setStatusNote("You're on the latest version of Sentinel.");
        } else {
            setStatusNote("Offline app shell only runs in production HTTPS builds.");
        }
    };

    return (
        <Section
            title="App, Push Notifications & Face ID"
            subtitle="Native Home Screen app shell, lock-screen Web Push alerts, biometric passkeys, and offline breaker vault."
            actions={
                pwa.isStandalone ? (
                    <Badge tone="ok">Installed App</Badge>
                ) : (
                    <Button variant="primary" size="sm" onClick={() => void handleInstallClick()}>
                        <Download className="h-3.5 w-3.5" />
                        Install App
                    </Button>
                )
            }
        >
            <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3 py-1 text-[var(--text-secondary)]">
                        <Smartphone className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {pwa.isStandalone ? "Standalone Mode" : "Browser Tab"}
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3 py-1 text-[var(--text-secondary)]">
                        <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                        {pwa.isSecureContext ? "HTTPS Secure" : "HTTP Local"}
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3 py-1 text-[var(--text-secondary)]">
                        <RefreshCw className="h-3.5 w-3.5 text-[var(--status-info)]" />
                        {pwa.swStatus === "active"
                            ? "App Shell Ready"
                            : pwa.swStatus === "update-ready"
                              ? "Update Ready"
                              : pwa.swStatus === "registering"
                                ? "Activating Shell…"
                                : "Standard Mode"}
                    </span>
                    {pwa.pushSubscribed && (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--status-ok-bg)] px-3 py-1 font-medium text-[var(--status-ok)]">
                            <Radio className="h-3.5 w-3.5" />
                            Background Push Active ({pushSubs.length} device{pushSubs.length === 1 ? "" : "s"}
                            )
                        </span>
                    )}
                </div>

                <PushAlertsPanel onStatusNote={setStatusNote} />
                <PasskeyManagementPanel />

                {/* Offline Breaker & Manuals Vault */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--status-info-bg)] text-[var(--status-info)]">
                            <Database className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                            <div className="text-[14px] font-medium text-[var(--text-primary)]">
                                Offline Breaker &amp; Manuals Vault
                            </div>
                            <div className="text-[12px] text-[var(--text-muted)]">
                                {vault && vault.lastSyncedAt
                                    ? `${vault.circuitsCount} breakers · ${vault.assetsCount} assets · ${vault.pinnedManualIds.length} pinned PDF${vault.pinnedManualIds.length === 1 ? "" : "s"} · Synced ${new Date(vault.lastSyncedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                                    : "Caches electrical panel schedules & pinned PDF manuals on this device for power outages."}
                            </div>
                        </div>
                    </div>
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={syncingVault || !pwa.isOnline}
                        onClick={() => void handleSyncOfflineVault()}
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${syncingVault ? "animate-spin" : ""}`} />
                        {syncingVault ? "Syncing…" : "Sync Now"}
                    </Button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {!pwa.isStandalone && (
                        <Button variant="secondary" size="sm" onClick={() => void handleInstallClick()}>
                            <Download className="h-3.5 w-3.5" />
                            {pwa.canNativeInstall ? "Install on This Device" : "How to Install"}
                        </Button>
                    )}
                    {pwa.updateReady ? (
                        <Button variant="primary" size="sm" onClick={() => applyPwaUpdate()}>
                            <RefreshCw className="h-3.5 w-3.5" />
                            Refresh to Update
                        </Button>
                    ) : (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleCheckUpdate()}
                            disabled={checking}
                        >
                            <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
                            {checking ? "Checking…" : "Check for Updates"}
                        </Button>
                    )}
                </div>

                {statusNote && (
                    <div className="rounded-xl bg-[var(--bg-subtle)]/75 px-3 py-2 text-[12.5px] text-[var(--text-secondary)]">
                        {statusNote}
                    </div>
                )}
            </div>

            <PwaInstallSheet open={installSheetOpen} onOpenChange={setInstallSheetOpen} />
        </Section>
    );
}
