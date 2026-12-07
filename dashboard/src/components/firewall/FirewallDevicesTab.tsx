import {
    Check,
    Clock,
    Copy,
    Globe,
    Lock,
    Plus,
    QrCode,
    ShieldAlert,
    ShieldCheck,
    ShieldOff,
    Smartphone,
    Trash2,
    Wifi,
    X,
} from "lucide-react";
import type {
    AccessMatrixSummary,
    AccessRequestRecord,
    CreatePolicyInput,
    DeviceEnrollmentRecord,
    LauncherApp,
    LinkedDeviceSummary,
    UserAccountSummary,
} from "../../api/client";
import { toast } from "../../store/toastStore";
import { Badge, Button, Section } from "../ui";
import { DeviceIcon } from "./firewallHelpers";

export interface FirewallDevicesTabProps {
    pendingRequests: AccessRequestRecord[];
    userMap: Map<string, UserAccountSummary>;
    isDecidingRequest: boolean;
    onDecideRequest: (vars: {
        id: string;
        approve: boolean;
        create_policy: boolean;
        scope_to_device: boolean;
    }) => void;
    devices: LinkedDeviceSummary[];
    onUpdateDeviceTrust: (vars: {
        deviceId: string;
        body: {
            trust_status?: "approved" | "pending" | "blocked";
            trust_expires_at?: string | null;
            lan_only?: boolean;
        };
    }) => void;
    enrollments: DeviceEnrollmentRecord[];
    origin: string;
    onShowQrEnroll: (enroll: DeviceEnrollmentRecord) => void;
    onRevokeEnroll: (id: string) => void;
    apps: LauncherApp[];
    matrix?: AccessMatrixSummary;
    onOpenNewPolicy: (preset?: Partial<CreatePolicyInput>) => void;
    onOpenNginxSnippet: (target: { id: string; name: string; url: string }) => void;
}

export function FirewallDevicesTab({
    pendingRequests,
    userMap,
    isDecidingRequest,
    onDecideRequest,
    devices,
    onUpdateDeviceTrust,
    enrollments,
    origin,
    onShowQrEnroll,
    onRevokeEnroll,
    apps,
    matrix,
    onOpenNewPolicy,
    onOpenNginxSnippet,
}: FirewallDevicesTabProps) {
    return (
        <div className="space-y-4">
            {pendingRequests.length > 0 && (
                <Section
                    title="Pending Approvals"
                    subtitle="Family devices and service access requests waiting for your 1-tap decision."
                    actions={<Badge tone="warn">{pendingRequests.length} pending</Badge>}
                >
                    <div className="space-y-2.5">
                        {pendingRequests.map((req) => {
                            const u = userMap.get(req.user_id);
                            return (
                                <div
                                    key={req.id}
                                    className="flex flex-col gap-3 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/25 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                                >
                                    <div className="min-w-0 space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <ShieldAlert className="h-4 w-4 text-[var(--accent)]" />
                                            <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                                                {req.request_type === "device_approval"
                                                    ? `Approve Device: ${req.device_name || "New Device"}`
                                                    : `Access Request: ${req.target_label || req.target_id || "Service"}`}
                                            </span>
                                            <Badge tone="info">
                                                {u?.display_name || u?.username || "Household Member"}
                                            </Badge>
                                        </div>
                                        {req.reason && (
                                            <p className="text-[12.5px] text-[var(--text-secondary)]">
                                                {req.reason}
                                            </p>
                                        )}
                                    </div>
                                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                                        {req.request_type !== "device_approval" && req.device_id && (
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                disabled={isDecidingRequest}
                                                onClick={() =>
                                                    onDecideRequest({
                                                        id: req.id,
                                                        approve: true,
                                                        create_policy: true,
                                                        scope_to_device: true,
                                                    })
                                                }
                                            >
                                                <Smartphone className="h-3.5 w-3.5" />
                                                Allow This Device
                                            </Button>
                                        )}
                                        <Button
                                            size="sm"
                                            variant="primary"
                                            disabled={isDecidingRequest}
                                            onClick={() =>
                                                onDecideRequest({
                                                    id: req.id,
                                                    approve: true,
                                                    create_policy: true,
                                                    scope_to_device: false,
                                                })
                                            }
                                        >
                                            <Check className="h-3.5 w-3.5" />
                                            Approve
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled={isDecidingRequest}
                                            onClick={() =>
                                                onDecideRequest({
                                                    id: req.id,
                                                    approve: false,
                                                    create_policy: false,
                                                    scope_to_device: false,
                                                })
                                            }
                                        >
                                            <X className="h-3.5 w-3.5" />
                                            Deny
                                        </Button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </Section>
            )}

            <Section
                title="Device Authorization & 1-Tap Pairing"
                subtitle="Control per-device trust, LAN-only locks, and QR code onboarding."
            >
                <div className="space-y-4">
                    <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/40">
                        {devices.length === 0 ? (
                            <div className="p-4 text-[13px] text-[var(--text-muted)]">
                                No linked devices yet. Tap &ldquo;Pair Device&rdquo; above to enroll a phone
                                or wall tablet.
                            </div>
                        ) : (
                            devices.map((dev) => {
                                const status = dev.trust_status ?? "approved";
                                return (
                                    <div
                                        key={dev.id}
                                        className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                                    >
                                        <div className="flex min-w-0 items-center gap-3">
                                            <span
                                                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                                                    status === "blocked"
                                                        ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                                        : status === "pending"
                                                          ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                          : "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                }`}
                                            >
                                                <DeviceIcon kind={dev.device_kind} />
                                            </span>
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                        {dev.device_name}
                                                    </span>
                                                    <Badge tone="neutral">{dev.user_label}</Badge>
                                                    <Badge
                                                        tone={
                                                            status === "approved"
                                                                ? "ok"
                                                                : status === "pending"
                                                                  ? "warn"
                                                                  : "err"
                                                        }
                                                    >
                                                        {status}
                                                    </Badge>
                                                    {dev.lan_only && <Badge tone="info">LAN Only</Badge>}
                                                </div>
                                                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
                                                    <span>
                                                        {dev.platform || dev.device_kind}
                                                        {dev.last_ip ? ` · ${dev.last_ip}` : ""}
                                                    </span>
                                                    {dev.trust_expires_at && (
                                                        <span className="inline-flex items-center gap-1 text-[var(--status-warn)]">
                                                            <Clock className="h-3 w-3" />
                                                            Expires{" "}
                                                            {new Date(
                                                                dev.trust_expires_at,
                                                            ).toLocaleDateString()}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    onUpdateDeviceTrust({
                                                        deviceId: dev.id,
                                                        body: { lan_only: !dev.lan_only },
                                                    })
                                                }
                                                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 text-[11.5px] font-semibold transition ${
                                                    dev.lan_only
                                                        ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                <Wifi className="h-3.5 w-3.5" />
                                                LAN Only
                                            </button>
                                            {status !== "approved" ? (
                                                <Button
                                                    size="sm"
                                                    variant="primary"
                                                    onClick={() =>
                                                        onUpdateDeviceTrust({
                                                            deviceId: dev.id,
                                                            body: { trust_status: "approved" },
                                                        })
                                                    }
                                                >
                                                    <ShieldCheck className="h-3.5 w-3.5" />
                                                    Approve
                                                </Button>
                                            ) : (
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    onClick={() =>
                                                        onUpdateDeviceTrust({
                                                            deviceId: dev.id,
                                                            body: { trust_status: "blocked" },
                                                        })
                                                    }
                                                >
                                                    <ShieldOff className="h-3.5 w-3.5" />
                                                    Block
                                                </Button>
                                            )}
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() =>
                                                    onOpenNewPolicy({
                                                        name: `Allow ${dev.device_name}`,
                                                        subject_type: "device",
                                                        subject_id: dev.id,
                                                        effect: "allow",
                                                        target_type: "service",
                                                        conditions: {
                                                            source_zone: "devices",
                                                            dest_zone: "services",
                                                            require_approved_device: true,
                                                        },
                                                    })
                                                }
                                            >
                                                <Plus className="h-3.5 w-3.5" />
                                                Add Rule
                                            </Button>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>

                    {enrollments.filter((e) => !e.revoked && e.uses_count < e.max_uses).length > 0 && (
                        <div className="space-y-2">
                            <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                Active Pairing Invites
                            </div>
                            <div className="grid gap-2 sm:grid-cols-2">
                                {enrollments
                                    .filter((e) => !e.revoked && e.uses_count < e.max_uses)
                                    .map((enr) => {
                                        const u = userMap.get(enr.target_user_id);
                                        const pairUrl = `${origin}/enroll?code=${encodeURIComponent(enr.code)}`;
                                        return (
                                            <div
                                                key={enr.id}
                                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3.5 py-2.5"
                                            >
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-2">
                                                        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                            {enr.label}
                                                        </span>
                                                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[var(--accent)]">
                                                            {enr.code}
                                                        </span>
                                                    </div>
                                                    <div className="text-[11px] text-[var(--text-muted)]">
                                                        For {u?.display_name || u?.username || "Member"} ·{" "}
                                                        {enr.auto_approve
                                                            ? "Auto-approve"
                                                            : "Requires approval"}
                                                    </div>
                                                </div>
                                                <div className="flex shrink-0 items-center gap-1">
                                                    <Button
                                                        size="sm"
                                                        variant="secondary"
                                                        onClick={() => onShowQrEnroll(enr)}
                                                    >
                                                        <QrCode className="h-3.5 w-3.5" />
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        onClick={() => {
                                                            void navigator.clipboard.writeText(pairUrl);
                                                            toast.ok("Pairing link copied");
                                                        }}
                                                    >
                                                        <Copy className="h-3.5 w-3.5" />
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        onClick={() => onRevokeEnroll(enr.id)}
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5 text-[var(--status-err)]" />
                                                    </Button>
                                                </div>
                                            </div>
                                        );
                                    })}
                            </div>
                        </div>
                    )}
                </div>
            </Section>

            <Section
                title="Service Gatekeeper & Forward-Auth SSO"
                subtitle="Gate self-hosted services behind Nginx using /api/v1/auth/forward-auth. Any service with an Allow rule becomes allowlist-only for non-admins."
            >
                {apps.length === 0 ? (
                    <div className="rounded-xl bg-[var(--bg-canvas)]/40 p-4 text-[13px] text-[var(--text-muted)]">
                        Add services in the App Launcher to manage allowlists and generate Nginx SSO snippets.
                    </div>
                ) : (
                    <div className="grid gap-2.5 sm:grid-cols-2">
                        {apps.map((app) => {
                            const mEntry = matrix?.services.find((s) => s.service_id === app.id);
                            const isAllowlisted = Boolean(mEntry?.has_allowlist);
                            return (
                                <div
                                    key={app.id}
                                    className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/45 p-3.5"
                                >
                                    <div className="space-y-1">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                {app.name}
                                            </span>
                                            <Badge tone={isAllowlisted ? "ok" : "neutral"}>
                                                {isAllowlisted ? "Allowlist Active" : "Household Default"}
                                            </Badge>
                                        </div>
                                        <div className="truncate font-mono text-[11.5px] text-[var(--text-muted)]">
                                            {app.url}
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() =>
                                                onOpenNewPolicy({
                                                    name: `Allow ${app.name}`,
                                                    effect: "allow",
                                                    subject_type: "device",
                                                    target_type: "service",
                                                    target_id: app.id,
                                                    actions: ["access"],
                                                    priority: 30,
                                                    conditions: {
                                                        source_zone: "devices",
                                                        dest_zone: "services",
                                                        require_approved_device: true,
                                                    },
                                                })
                                            }
                                        >
                                            <Lock className="h-3.5 w-3.5" />
                                            Authorize Device
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={() =>
                                                onOpenNginxSnippet({
                                                    id: app.id,
                                                    name: app.name,
                                                    url: app.url,
                                                })
                                            }
                                        >
                                            <Globe className="h-3.5 w-3.5" />
                                            Nginx SSO Config
                                        </Button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </Section>
        </div>
    );
}
