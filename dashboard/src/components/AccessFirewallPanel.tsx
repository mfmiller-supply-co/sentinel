import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import {
    AlertTriangle,
    ArrowDown,
    ArrowUp,
    Check,
    CheckCircle2,
    Clock,
    Copy,
    Globe,
    Laptop,
    Lock,
    Play,
    Plus,
    QrCode,
    Shield,
    ShieldAlert,
    ShieldCheck,
    ShieldOff,
    Smartphone,
    Sparkles,
    Tablet,
    Trash2,
    Wifi,
    X,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type AccessPolicyRecord,
    type CreatePolicyInput,
    type DeviceEnrollmentRecord,
    type PolicyDecision,
    type PolicyEffect,
    type PolicySubjectType,
    type PolicyTargetType,
} from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button, IosSwitch, ModalDialog, Section } from "./ui";

function DeviceIcon({ kind }: { kind: string }) {
    const k = kind.toLowerCase();
    if (k.includes("ipad") || k.includes("tablet")) return <Tablet className="h-4 w-4" />;
    if (k.includes("iphone") || k.includes("android") || k.includes("phone")) {
        return <Smartphone className="h-4 w-4" />;
    }
    return <Laptop className="h-4 w-4" />;
}

function deriveParentDomain(): string {
    if (typeof window === "undefined") return "home.example";
    const parts = window.location.hostname.split(".");
    if (parts.length >= 2 && !/^\d+$/.test(parts[parts.length - 1] ?? "")) {
        return parts.slice(-2).join(".");
    }
    return window.location.hostname || "home.example";
}

function buildNginxForwardAuthSnippet(serviceName: string, serviceUrl: string, serviceId: string): string {
    const parentDomain = deriveParentDomain();
    let host = `service.${parentDomain}`;
    try {
        host = new URL(serviceUrl).host || host;
    } catch {
        // keep default placeholder
    }
    const sentinelOrigin =
        typeof window !== "undefined" ? window.location.origin : `https://sentinel.${parentDomain}`;
    return `# ${serviceName} — Protected by Sentinel Layer-7 Policy Firewall & SSO
server {
    listen 443 ssl;
    http2 on;
    server_name ${host};

    # Internal Forward-Auth subrequest to Sentinel
    location = /_sentinel_auth {
        internal;
        proxy_pass http://127.0.0.1:8443/api/v1/auth/forward-auth?service=${serviceId};
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Cookie $http_cookie;
    }

    error_page 401 = @sentinel_login;
    error_page 403 = @sentinel_denied;

    location @sentinel_login {
        return 302 ${sentinelOrigin}/?redirect=$scheme://$http_host$request_uri;
    }

    location @sentinel_denied {
        return 302 ${sentinelOrigin}/access-denied?service=${encodeURIComponent(serviceName)}&service_id=${encodeURIComponent(serviceId)};
    }

    location / {
        auth_request /_sentinel_auth;
        auth_request_set $sentinel_user $upstream_http_x_sentinel_user;
        auth_request_set $sentinel_role $upstream_http_x_sentinel_role;
        proxy_set_header X-Sentinel-User $sentinel_user;
        proxy_set_header X-Sentinel-Role $sentinel_role;
        proxy_pass http://127.0.0.1:YOUR_SERVICE_PORT;
    }
}`;
}

export function AccessFirewallPanel() {
    const qc = useQueryClient();

    const { data: policies = [] } = useQuery({
        queryKey: ["policies"],
        queryFn: api.listPolicies,
        staleTime: 15_000,
    });
    const { data: enrollments = [] } = useQuery({
        queryKey: ["enrollments"],
        queryFn: api.listEnrollments,
        staleTime: 15_000,
    });
    const { data: requests = [] } = useQuery({
        queryKey: ["access-requests"],
        queryFn: api.listAccessRequests,
        staleTime: 10_000,
    });
    const { data: matrix } = useQuery({
        queryKey: ["access-matrix"],
        queryFn: api.getAccessMatrix,
        staleTime: 15_000,
    });
    const { data: users = [] } = useQuery({
        queryKey: ["household-users"],
        queryFn: api.listUsers,
        staleTime: 30_000,
    });
    const { data: roles = [] } = useQuery({
        queryKey: ["roles"],
        queryFn: api.listRoles,
        staleTime: 30_000,
    });
    const { data: devices = [] } = useQuery({
        queryKey: ["linked-devices", "household"],
        queryFn: () => api.listLinkedDevices("household"),
        staleTime: 15_000,
    });
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: apps = [] } = useQuery(sentinelQueries.launcherApps(false));

    // Sub-views
    const [policyModalOpen, setPolicyModalOpen] = useState(false);
    const [editingPolicy, setEditingPolicy] = useState<AccessPolicyRecord | null>(null);
    const [enrollModalOpen, setEnrollModalOpen] = useState(false);
    const [activeQrEnroll, setActiveQrEnroll] = useState<DeviceEnrollmentRecord | null>(null);
    const [qrCache, setQrCache] = useState<{ code: string; url: string } | null>(null);
    const [nginxSnippetTarget, setNginxSnippetTarget] = useState<{
        id: string;
        name: string;
        url: string;
    } | null>(null);

    // Policy Form state
    const [pName, setPName] = useState("");
    const [pDesc, setPDesc] = useState("");
    const [pPriority, setPPriority] = useState("50");
    const [pEffect, setPEffect] = useState<PolicyEffect>("allow");
    const [pSubjectType, setPSubjectType] = useState<PolicySubjectType>("device");
    const [pSubjectId, setPSubjectId] = useState("");
    const [pTargetType, setPTargetType] = useState<PolicyTargetType>("service");
    const [pTargetId, setPTargetId] = useState("");
    const [pActions, setPActions] = useState<string[]>(["*"]);
    const [pLanOnly, setPLanOnly] = useState(false);
    const [pRequireApproved, setPRequireApproved] = useState(true);
    const [pCidrs, setPCidrs] = useState("");
    const [pTimeStart, setPTimeStart] = useState("");
    const [pTimeEnd, setPTimeEnd] = useState("");
    const [pExpiresDays, setPExpiresDays] = useState("");

    // Enrollment Form state
    const [eLabel, setELabel] = useState("");
    const [eUserId, setEUserId] = useState("");
    const [eAutoApprove, setEAutoApprove] = useState(false);
    const [eLanOnly, setELanOnly] = useState(false);
    const [eTrustDays, setETrustDays] = useState<string>("");
    const [eInviteHours, setEInviteHours] = useState("24");

    // Simulator state
    const [simUserId, setSimUserId] = useState("");
    const [simDeviceId, setSimDeviceId] = useState("");
    const [simTargetType, setSimTargetType] = useState<PolicyTargetType>("service");
    const [simTargetId, setSimTargetId] = useState("");
    const [simAction, setSimAction] = useState("access");
    const [simClientIp, setSimClientIp] = useState("192.168.1.40");
    const [simResult, setSimResult] = useState<PolicyDecision | null>(null);

    const origin = typeof window !== "undefined" ? window.location.origin : "https://sentinel.home.example";
    const parentDomain = deriveParentDomain();

    const qrDataUrl = activeQrEnroll && qrCache?.code === activeQrEnroll.code ? qrCache.url : "";

    useEffect(() => {
        if (!activeQrEnroll) return;
        let cancelled = false;
        const targetCode = activeQrEnroll.code;
        const url = `${origin}/enroll?code=${encodeURIComponent(targetCode)}`;
        void QRCode.toDataURL(url, { width: 240, margin: 2 })
            .then((dataUrl) => {
                if (!cancelled) {
                    setQrCache({ code: targetCode, url: dataUrl });
                }
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [activeQrEnroll, origin]);

    const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
    const roleMap = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles]);
    const deviceMap = useMemo(() => new Map(devices.map((d) => [d.id, d])), [devices]);
    const resourceMap = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);
    const appMap = useMemo(() => new Map(apps.map((a) => [a.id, a])), [apps]);

    const pendingRequests = useMemo(() => requests.filter((r) => r.status === "pending"), [requests]);

    const invalidateAll = () => {
        void qc.invalidateQueries({ queryKey: ["policies"] });
        void qc.invalidateQueries({ queryKey: ["enrollments"] });
        void qc.invalidateQueries({ queryKey: ["access-requests"] });
        void qc.invalidateQueries({ queryKey: ["access-matrix"] });
        void qc.invalidateQueries({ queryKey: ["linked-devices"] });
    };

    const createPolicyMut = useMutation({
        mutationFn: (body: CreatePolicyInput) => api.createPolicy(body),
        onSuccess: (created) => {
            invalidateAll();
            setPolicyModalOpen(false);
            toast.ok(`Policy "${created.name}" active`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save policy"),
    });

    const updatePolicyMut = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Parameters<typeof api.updatePolicy>[1] }) =>
            api.updatePolicy(id, body),
        onSuccess: () => {
            invalidateAll();
            setPolicyModalOpen(false);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not update policy"),
    });

    const deletePolicyMut = useMutation({
        mutationFn: (id: string) => api.deletePolicy(id),
        onSuccess: () => {
            invalidateAll();
            toast.ok("Policy removed");
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not delete policy"),
    });

    const createEnrollMut = useMutation({
        mutationFn: api.createEnrollment,
        onSuccess: (created) => {
            invalidateAll();
            setEnrollModalOpen(false);
            setActiveQrEnroll(created);
            toast.ok(`Pairing QR ready for "${created.label}"`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not create invite"),
    });

    const revokeEnrollMut = useMutation({
        mutationFn: (id: string) => api.revokeEnrollment(id),
        onSuccess: () => {
            invalidateAll();
            toast.ok("Invite revoked");
        },
    });

    const deviceTrustMut = useMutation({
        mutationFn: ({
            deviceId,
            body,
        }: {
            deviceId: string;
            body: Parameters<typeof api.updateDeviceTrust>[1];
        }) => api.updateDeviceTrust(deviceId, body),
        onSuccess: () => {
            invalidateAll();
            toast.ok("Device trust updated");
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Failed to update device trust"),
    });

    const decideRequestMut = useMutation({
        mutationFn: ({
            id,
            approve,
            create_policy,
            scope_to_device,
        }: {
            id: string;
            approve: boolean;
            create_policy: boolean;
            scope_to_device: boolean;
        }) => api.decideAccessRequest(id, { approve, create_policy, scope_to_device }),
        onSuccess: (_res, vars) => {
            invalidateAll();
            toast.ok(vars.approve ? "Access approved & applied live" : "Access request denied");
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Decision failed"),
    });

    const simulateMut = useMutation({
        mutationFn: api.evaluatePolicy,
        onSuccess: (res) => setSimResult(res),
        onError: (err) => toast.err(err instanceof Error ? err.message : "Simulation failed"),
    });

    const openNewPolicy = (preset?: Partial<CreatePolicyInput>) => {
        setEditingPolicy(null);
        setPName(preset?.name ?? "");
        setPDesc(preset?.description ?? "");
        setPPriority(String(preset?.priority ?? 50));
        setPEffect(preset?.effect ?? "allow");
        setPSubjectType(preset?.subject_type ?? "device");
        setPSubjectId(preset?.subject_id ?? "");
        setPTargetType(preset?.target_type ?? "service");
        setPTargetId(preset?.target_id ?? "");
        setPActions(preset?.actions ?? ["*"]);
        setPLanOnly(Boolean(preset?.conditions?.lan_only));
        setPRequireApproved(preset?.conditions?.require_approved_device ?? true);
        setPCidrs((preset?.conditions?.allowed_cidrs ?? []).join(", "));
        setPTimeStart(preset?.conditions?.time_window?.start_hhmm ?? "");
        setPTimeEnd(preset?.conditions?.time_window?.end_hhmm ?? "");
        setPExpiresDays("");
        setPolicyModalOpen(true);
    };

    const openEditPolicy = (pol: AccessPolicyRecord) => {
        setEditingPolicy(pol);
        setPName(pol.name);
        setPDesc(pol.description);
        setPPriority(String(pol.priority));
        setPEffect(pol.effect);
        setPSubjectType(pol.subject_type);
        setPSubjectId(pol.subject_id ?? "");
        setPTargetType(pol.target_type);
        setPTargetId(pol.target_id ?? "");
        setPActions(pol.actions.length > 0 ? pol.actions : ["*"]);
        setPLanOnly(Boolean(pol.conditions?.lan_only));
        setPRequireApproved(Boolean(pol.conditions?.require_approved_device));
        setPCidrs((pol.conditions?.allowed_cidrs ?? []).join(", "));
        setPTimeStart(pol.conditions?.time_window?.start_hhmm ?? "");
        setPTimeEnd(pol.conditions?.time_window?.end_hhmm ?? "");
        setPExpiresDays("");
        setPolicyModalOpen(true);
    };

    const handleSavePolicy = (e: React.FormEvent) => {
        e.preventDefault();
        const cidrs = pCidrs
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        const expiresAt =
            pExpiresDays.trim() && Number(pExpiresDays) > 0
                ? new Date(Date.now() + Number(pExpiresDays) * 86_400_000).toISOString()
                : (editingPolicy?.conditions?.expires_at ?? null);
        const conditions = {
            lan_only: pLanOnly,
            allowed_cidrs: cidrs,
            require_approved_device: pRequireApproved,
            time_window: pTimeStart && pTimeEnd ? { start_hhmm: pTimeStart, end_hhmm: pTimeEnd } : null,
            expires_at: expiresAt,
        };
        const payload: CreatePolicyInput = {
            name: pName.trim() || "Custom Policy",
            description: pDesc.trim(),
            enabled: editingPolicy ? editingPolicy.enabled : true,
            priority: Number(pPriority) || 100,
            effect: pEffect,
            subject_type: pSubjectType,
            subject_id: pSubjectType === "any" ? null : pSubjectId || null,
            target_type: pTargetType,
            target_id: pTargetType === "all" ? null : pTargetId || null,
            actions: pActions.length > 0 ? pActions : ["*"],
            conditions,
        };
        if (editingPolicy) {
            updatePolicyMut.mutate({ id: editingPolicy.id, body: payload });
        } else {
            createPolicyMut.mutate(payload);
        }
    };

    const describeSubject = (pol: AccessPolicyRecord): string => {
        if (pol.subject_type === "any") return "Any Device / Person";
        if (pol.subject_type === "user") {
            const u = pol.subject_id ? userMap.get(pol.subject_id) : undefined;
            return `Person: ${u?.display_name || u?.username || pol.subject_id || "?"}`;
        }
        if (pol.subject_type === "role") {
            const r = pol.subject_id ? roleMap.get(pol.subject_id) : undefined;
            return `Role: ${r?.name || pol.subject_id || "?"}`;
        }
        if (pol.subject_type === "device") {
            const d = pol.subject_id ? deviceMap.get(pol.subject_id) : undefined;
            return `Device: ${d?.device_name || pol.subject_id || "?"}`;
        }
        return pol.subject_type;
    };

    const describeTarget = (pol: AccessPolicyRecord): string => {
        if (pol.target_type === "all") return "Everything";
        if (pol.target_type === "service") {
            if (!pol.target_id || pol.target_id === "*") return "All Services";
            const app = appMap.get(pol.target_id);
            return `Service: ${app?.name || pol.target_id}`;
        }
        if (pol.target_type === "resource") {
            if (!pol.target_id || pol.target_id === "*") return "All Devices";
            const r = resourceMap.get(pol.target_id);
            return `Smart Device: ${r?.name || pol.target_id}`;
        }
        if (pol.target_type === "resource_kind") {
            return `Category: ${pol.target_id || "*"}`;
        }
        if (pol.target_type === "command") {
            return `Command: ${pol.target_id || "*"}`;
        }
        return `${pol.target_type}: ${pol.target_id || "*"}`;
    };

    const toggleActionChoice = (act: string) => {
        if (act === "*") {
            setPActions(["*"]);
            return;
        }
        setPActions((prev) => {
            const withoutWildcard = prev.filter((a) => a !== "*");
            if (withoutWildcard.includes(act)) {
                const next = withoutWildcard.filter((a) => a !== act);
                return next.length === 0 ? ["*"] : next;
            }
            return [...withoutWildcard, act];
        });
    };

    return (
        <div className="space-y-5">
            {/* Summary Metrics */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="sentinel-surface-card rounded-2xl p-3.5">
                    <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                        Active Rules
                    </div>
                    <div className="mt-1 font-mono text-2xl font-bold text-[var(--text-primary)]">
                        {matrix?.active_policies_count ?? policies.filter((p) => p.enabled).length}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">Layer-7 firewall</div>
                </div>
                <div className="sentinel-surface-card rounded-2xl p-3.5">
                    <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                        Pending Approvals
                    </div>
                    <div
                        className={`mt-1 font-mono text-2xl font-bold ${
                            pendingRequests.length > 0 ? "text-[var(--accent)]" : "text-[var(--text-primary)]"
                        }`}
                    >
                        {pendingRequests.length}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">Devices &amp; services</div>
                </div>
                <div className="sentinel-surface-card rounded-2xl p-3.5">
                    <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                        Authorized Devices
                    </div>
                    <div className="mt-1 font-mono text-2xl font-bold text-[var(--status-ok)]">
                        {devices.filter((d) => (d.trust_status ?? "approved") === "approved").length}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">of {devices.length} linked</div>
                </div>
                <div className="sentinel-surface-card rounded-2xl p-3.5">
                    <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                        Protected Services
                    </div>
                    <div className="mt-1 font-mono text-2xl font-bold text-[var(--text-primary)]">
                        {matrix?.services.filter((s) => s.has_allowlist).length ?? 0}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                        of {apps.length} launcher services
                    </div>
                </div>
            </div>

            {/* 1. Pending Approvals Queue */}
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
                                                disabled={decideRequestMut.isPending}
                                                onClick={() =>
                                                    decideRequestMut.mutate({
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
                                            disabled={decideRequestMut.isPending}
                                            onClick={() =>
                                                decideRequestMut.mutate({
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
                                            disabled={decideRequestMut.isPending}
                                            onClick={() =>
                                                decideRequestMut.mutate({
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

            {/* 2. 1-Tap Device Pairing (QR & Link) + Device Trust Firewall */}
            <Section
                title="Device Authorization & 1-Tap Pairing"
                subtitle="Pair your wife's phone, father-in-law's phone, or wall tablets with a QR code, and control per-device trust and LAN-only firewall locks."
                actions={
                    <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                            setELabel("");
                            setEUserId(users.find((u) => !u.is_current_user)?.id ?? users[0]?.id ?? "");
                            setEAutoApprove(false);
                            setELanOnly(false);
                            setETrustDays("");
                            setEInviteHours("24");
                            setEnrollModalOpen(true);
                        }}
                    >
                        <QrCode className="h-3.5 w-3.5" />
                        Pair New Device
                    </Button>
                }
            >
                <div className="space-y-4">
                    {/* Linked Devices with Firewall Trust Controls */}
                    <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/40">
                        {devices.length === 0 ? (
                            <div className="p-4 text-[13px] text-[var(--text-muted)]">
                                No linked devices yet. Tap &ldquo;Pair New Device&rdquo; to enroll a family
                                phone.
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
                                                    deviceTrustMut.mutate({
                                                        deviceId: dev.id,
                                                        body: { lan_only: !dev.lan_only },
                                                    })
                                                }
                                                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 text-[11.5px] font-semibold transition ${
                                                    dev.lan_only
                                                        ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                }`}
                                                title="Restrict this device to Home Wi-Fi / Tailscale only"
                                            >
                                                <Wifi className="h-3.5 w-3.5" />
                                                LAN Only
                                            </button>
                                            {status !== "approved" ? (
                                                <Button
                                                    size="sm"
                                                    variant="primary"
                                                    onClick={() =>
                                                        deviceTrustMut.mutate({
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
                                                        deviceTrustMut.mutate({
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
                                                    openNewPolicy({
                                                        name: `Allow ${dev.device_name}`,
                                                        subject_type: "device",
                                                        subject_id: dev.id,
                                                        effect: "allow",
                                                        target_type: "service",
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

                    {/* Active Pairing Invites */}
                    {enrollments.filter((e) => !e.revoked && e.uses_count < e.max_uses).length > 0 && (
                        <div className="space-y-2">
                            <div className="text-[11.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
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
                                                        {enr.lan_only ? " · LAN only" : ""}
                                                    </div>
                                                </div>
                                                <div className="flex shrink-0 items-center gap-1">
                                                    <Button
                                                        size="sm"
                                                        variant="secondary"
                                                        onClick={() => setActiveQrEnroll(enr)}
                                                        title="Show QR Code"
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
                                                        title="Copy Pairing Link"
                                                    >
                                                        <Copy className="h-3.5 w-3.5" />
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        onClick={() => revokeEnrollMut.mutate(enr.id)}
                                                        title="Revoke invite"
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

            {/* 3. Custom Layer-7 Firewall Policy Stack */}
            <Section
                title="Custom Access Policies (Firewall Layer)"
                subtitle="Evaluated top-to-bottom by priority (first match wins). Grant or deny specific people, roles, or individual phones access to cameras, lights, thermostats, commands, or self-hosted services."
                actions={
                    <Button size="sm" variant="primary" onClick={() => openNewPolicy()}>
                        <Plus className="h-3.5 w-3.5" />
                        New Policy Rule
                    </Button>
                }
            >
                <div className="space-y-3">
                    {/* Quick Starter Templates */}
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-muted)]">
                            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Quick templates:
                        </span>
                        <button
                            type="button"
                            onClick={() =>
                                openNewPolicy({
                                    name: "Allow Service for Specific Phone",
                                    priority: 20,
                                    effect: "allow",
                                    subject_type: "device",
                                    target_type: "service",
                                    actions: ["access"],
                                    conditions: { require_approved_device: true },
                                })
                            }
                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            + Phone → Service Allowlist
                        </button>
                        <button
                            type="button"
                            onClick={() =>
                                openNewPolicy({
                                    name: "Cameras View-Only (No Settings)",
                                    priority: 30,
                                    effect: "allow",
                                    subject_type: "device",
                                    target_type: "resource_kind",
                                    target_id: "camera",
                                    actions: ["view"],
                                })
                            }
                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            + Phone → Cameras View-Only
                        </button>
                        <button
                            type="button"
                            onClick={() =>
                                openNewPolicy({
                                    name: "Block Non-LAN Access to Services",
                                    priority: 10,
                                    effect: "deny",
                                    subject_type: "any",
                                    target_type: "service",
                                    target_id: "*",
                                    actions: ["access"],
                                    conditions: { lan_only: false },
                                    description: "Require explicit LAN-only allow rules above this rule.",
                                })
                            }
                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            + Default-Deny Services Layer
                        </button>
                    </div>

                    {policies.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-[var(--border-strong)]/60 bg-[var(--bg-canvas)]/35 p-6 text-center">
                            <Shield className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
                            <div className="mt-2 text-[14px] font-semibold text-[var(--text-primary)]">
                                No custom firewall policies yet
                            </div>
                            <p className="mx-auto mt-1 max-w-md text-[12.5px] text-[var(--text-muted)]">
                                Your existing household roles are active by default. Add custom rules to grant
                                or block individual phones (e.g., Wife&apos;s iPhone or FIL&apos;s iPhone) for
                                specific cameras, rooms, or self-hosted services.
                            </p>
                        </div>
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/40">
                            {policies.map((pol, idx) => (
                                <div
                                    key={pol.id}
                                    className={`flex flex-col gap-3 p-3.5 transition sm:flex-row sm:items-center sm:justify-between ${
                                        pol.enabled ? "" : "opacity-55"
                                    }`}
                                >
                                    <div className="min-w-0 space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[var(--text-muted)]">
                                                #{pol.priority}
                                            </span>
                                            <Badge tone={pol.effect === "allow" ? "ok" : "err"}>
                                                {pol.effect.toUpperCase()}
                                            </Badge>
                                            <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                                                {pol.name}
                                            </span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
                                            <span className="rounded-lg bg-[var(--bg-surface)] px-2 py-0.5">
                                                {describeSubject(pol)}
                                            </span>
                                            <span className="text-[var(--text-muted)]">→</span>
                                            <span className="rounded-lg bg-[var(--bg-surface)] px-2 py-0.5">
                                                {describeTarget(pol)}
                                            </span>
                                            <span className="rounded-lg bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                                {pol.actions.join(", ")}
                                            </span>
                                            {pol.conditions?.lan_only && (
                                                <Badge tone="info">LAN/Tailscale Only</Badge>
                                            )}
                                            {pol.conditions?.time_window && (
                                                <Badge tone="neutral">
                                                    {pol.conditions.time_window.start_hhmm}–
                                                    {pol.conditions.time_window.end_hhmm}
                                                </Badge>
                                            )}
                                            {pol.conditions?.expires_at && (
                                                <Badge tone="warn">
                                                    Until{" "}
                                                    {new Date(pol.conditions.expires_at).toLocaleDateString()}
                                                </Badge>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <IosSwitch
                                            size="sm"
                                            checked={pol.enabled}
                                            ariaLabel={`Toggle policy ${pol.name}`}
                                            onChange={(next) =>
                                                updatePolicyMut.mutate({
                                                    id: pol.id,
                                                    body: { enabled: next },
                                                })
                                            }
                                        />
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled={idx === 0}
                                            title="Higher priority"
                                            onClick={() =>
                                                updatePolicyMut.mutate({
                                                    id: pol.id,
                                                    body: { priority: Math.max(1, pol.priority - 10) },
                                                })
                                            }
                                        >
                                            <ArrowUp className="h-3.5 w-3.5" />
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled={idx === policies.length - 1}
                                            title="Lower priority"
                                            onClick={() =>
                                                updatePolicyMut.mutate({
                                                    id: pol.id,
                                                    body: { priority: pol.priority + 10 },
                                                })
                                            }
                                        >
                                            <ArrowDown className="h-3.5 w-3.5" />
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => openEditPolicy(pol)}
                                        >
                                            Edit
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => deletePolicyMut.mutate(pol.id)}
                                        >
                                            <Trash2 className="h-3.5 w-3.5 text-[var(--status-err)]" />
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </Section>

            {/* 4. Service Gatekeeper & Forward-Auth SSO */}
            <Section
                title="Service Gatekeeper & Forward-Auth SSO"
                subtitle="Gate any self-hosted service you add behind nginx with Sentinel's built-in Forward-Auth endpoint (/api/v1/auth/forward-auth). Once a service has an Allow policy, it automatically becomes allowlist-only for non-admins."
            >
                {apps.length === 0 ? (
                    <div className="rounded-xl bg-[var(--bg-canvas)]/40 p-4 text-[13px] text-[var(--text-muted)]">
                        Add services in the App Launcher to manage per-device access policies and generate
                        nginx Forward-Auth snippets here.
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
                                        {mEntry && (
                                            <div className="text-[11.5px] text-[var(--text-secondary)]">
                                                {mEntry.allowed_user_ids.length} member
                                                {mEntry.allowed_user_ids.length === 1 ? "" : "s"} ·{" "}
                                                {mEntry.allowed_device_ids.length} device
                                                {mEntry.allowed_device_ids.length === 1 ? "" : "s"} authorized
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() =>
                                                openNewPolicy({
                                                    name: `Allow ${app.name}`,
                                                    effect: "allow",
                                                    subject_type: "device",
                                                    target_type: "service",
                                                    target_id: app.id,
                                                    actions: ["access"],
                                                    priority: 30,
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
                                                setNginxSnippetTarget({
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

            {/* 5. Live Firewall Simulator ("Test Access") */}
            <Section
                title="Live Policy Simulator"
                subtitle="Test what any person or specific phone can do before handing over access."
            >
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                    <label className="space-y-1 text-[12px]">
                        <span className="font-medium text-[var(--text-muted)]">Person</span>
                        <select
                            value={simUserId}
                            onChange={(e) => setSimUserId(e.target.value)}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                        >
                            <option value="">Select person…</option>
                            {users.map((u) => (
                                <option key={u.id} value={u.id}>
                                    {u.display_name || u.username} ({u.role_name})
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="space-y-1 text-[12px]">
                        <span className="font-medium text-[var(--text-muted)]">Device (optional)</span>
                        <select
                            value={simDeviceId}
                            onChange={(e) => setSimDeviceId(e.target.value)}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                        >
                            <option value="">Any device</option>
                            {devices
                                .filter((d) => !simUserId || d.user_id === simUserId)
                                .map((d) => (
                                    <option key={d.id} value={d.id}>
                                        {d.device_name} ({d.trust_status ?? "approved"})
                                    </option>
                                ))}
                        </select>
                    </label>

                    <label className="space-y-1 text-[12px]">
                        <span className="font-medium text-[var(--text-muted)]">Target Type</span>
                        <select
                            value={simTargetType}
                            onChange={(e) => {
                                setSimTargetType(e.target.value as PolicyTargetType);
                                setSimTargetId("");
                            }}
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                        >
                            <option value="service">Service</option>
                            <option value="resource">Smart Device</option>
                            <option value="command">Command</option>
                        </select>
                    </label>

                    <label className="space-y-1 text-[12px]">
                        <span className="font-medium text-[var(--text-muted)]">Target</span>
                        {simTargetType === "service" ? (
                            <select
                                value={simTargetId}
                                onChange={(e) => setSimTargetId(e.target.value)}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                            >
                                <option value="">Any service</option>
                                {apps.map((a) => (
                                    <option key={a.id} value={a.id}>
                                        {a.name}
                                    </option>
                                ))}
                            </select>
                        ) : simTargetType === "resource" ? (
                            <select
                                value={simTargetId}
                                onChange={(e) => setSimTargetId(e.target.value)}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                            >
                                <option value="">Select resource…</option>
                                {resources.map((r) => (
                                    <option key={r.id} value={r.id}>
                                        {r.name} ({r.kind})
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <input
                                value={simTargetId}
                                onChange={(e) => setSimTargetId(e.target.value)}
                                placeholder="e.g. switch.set_state"
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                            />
                        )}
                    </label>

                    <label className="space-y-1 text-[12px]">
                        <span className="font-medium text-[var(--text-muted)]">Action &amp; IP</span>
                        <div className="flex gap-1.5">
                            <select
                                value={simAction}
                                onChange={(e) => setSimAction(e.target.value)}
                                className="h-9 w-24 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)]"
                            >
                                <option value="access">access</option>
                                <option value="view">view</option>
                                <option value="control">control</option>
                            </select>
                            <input
                                value={simClientIp}
                                onChange={(e) => setSimClientIp(e.target.value)}
                                placeholder="192.168.1.40"
                                className="h-9 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[12px] text-[var(--text-primary)]"
                            />
                        </div>
                    </label>

                    <div className="flex items-end">
                        <Button
                            variant="primary"
                            size="sm"
                            className="h-9 w-full"
                            disabled={!simUserId || simulateMut.isPending}
                            onClick={() =>
                                simulateMut.mutate({
                                    user_id: simUserId,
                                    device_id: simDeviceId || null,
                                    client_ip: simClientIp.trim() || null,
                                    target_type: simTargetType,
                                    target_id: simTargetId || null,
                                    action: simAction,
                                })
                            }
                        >
                            <Play className="h-3.5 w-3.5" />
                            Test Rule
                        </Button>
                    </div>
                </div>

                {simResult && (
                    <div
                        className={`mt-3 rounded-2xl border p-3.5 ${
                            simResult.allowed
                                ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)]/50"
                                : "border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/50"
                        }`}
                    >
                        <div className="flex flex-wrap items-center gap-2">
                            {simResult.allowed ? (
                                <CheckCircle2 className="h-4.5 w-4.5 text-[var(--status-ok)]" />
                            ) : (
                                <AlertTriangle className="h-4.5 w-4.5 text-[var(--status-err)]" />
                            )}
                            <span className="text-[14px] font-bold text-[var(--text-primary)]">
                                {simResult.allowed ? "ALLOWED" : "DENIED"}
                            </span>
                            {simResult.matched_policy_name && (
                                <Badge tone={simResult.allowed ? "ok" : "err"}>
                                    {simResult.matched_policy_name}
                                </Badge>
                            )}
                            <span className="text-[12.5px] text-[var(--text-secondary)]">
                                {simResult.reason}
                            </span>
                        </div>
                        {simResult.trace.length > 0 && (
                            <div className="mt-2 space-y-1 border-t border-[var(--border-subtle)]/50 pt-2 font-mono text-[11.5px] text-[var(--text-muted)]">
                                {simResult.trace.map((t) => (
                                    <div key={`${t.policy_id}-${t.reason}`}>
                                        #{t.priority} [{t.effect.toUpperCase()}] {t.policy_name}:{" "}
                                        {t.matched ? "MATCHED" : "skipped"} ({t.reason})
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </Section>

            {/* Policy Create / Edit Modal */}
            <ModalDialog
                open={policyModalOpen}
                onOpenChange={setPolicyModalOpen}
                title={editingPolicy ? "Edit Firewall Policy" : "New Firewall Policy"}
                description="Lower priority numbers run first. First matching Allow or Deny rule wins."
                size="lg"
            >
                <form onSubmit={handleSavePolicy} className="space-y-3.5">
                    <div className="grid gap-3 sm:grid-cols-3">
                        <label className="space-y-1 text-[12px] sm:col-span-2">
                            <span className="font-medium text-[var(--text-secondary)]">Policy Name</span>
                            <input
                                required
                                value={pName}
                                onChange={(e) => setPName(e.target.value)}
                                placeholder="e.g. FIL's iPhone — Front Cameras & Guest Room"
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                        <label className="space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Priority</span>
                            <input
                                type="number"
                                min={1}
                                max={9999}
                                value={pPriority}
                                onChange={(e) => setPPriority(e.target.value)}
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                        <label className="space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Effect</span>
                            <select
                                value={pEffect}
                                onChange={(e) => setPEffect(e.target.value as PolicyEffect)}
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
                            >
                                <option value="allow">ALLOW</option>
                                <option value="deny">DENY</option>
                            </select>
                        </label>

                        <label className="space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Who / Subject</span>
                            <select
                                value={pSubjectType}
                                onChange={(e) => {
                                    setPSubjectType(e.target.value as PolicySubjectType);
                                    setPSubjectId("");
                                }}
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                            >
                                <option value="device">Specific Device</option>
                                <option value="user">Specific Person</option>
                                <option value="role">Household Role</option>
                                <option value="any">Anyone (Non-Admin)</option>
                            </select>
                        </label>

                        {pSubjectType !== "any" && (
                            <label className="space-y-1 text-[12px]">
                                <span className="font-medium text-[var(--text-secondary)]">
                                    Match Subject
                                </span>
                                <select
                                    required
                                    value={pSubjectId}
                                    onChange={(e) => setPSubjectId(e.target.value)}
                                    className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                                >
                                    <option value="">Choose…</option>
                                    {pSubjectType === "device" &&
                                        devices.map((d) => (
                                            <option key={d.id} value={d.id}>
                                                {d.device_name} ({d.user_label})
                                            </option>
                                        ))}
                                    {pSubjectType === "user" &&
                                        users.map((u) => (
                                            <option key={u.id} value={u.id}>
                                                {u.display_name || u.username}
                                            </option>
                                        ))}
                                    {pSubjectType === "role" &&
                                        roles.map((r) => (
                                            <option key={r.id} value={r.id}>
                                                {r.name}
                                            </option>
                                        ))}
                                </select>
                            </label>
                        )}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Target Type</span>
                            <select
                                value={pTargetType}
                                onChange={(e) => {
                                    setPTargetType(e.target.value as PolicyTargetType);
                                    setPTargetId("");
                                }}
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                            >
                                <option value="service">Self-Hosted Service (Launcher / SSO)</option>
                                <option value="resource">Specific Smart Home Device</option>
                                <option value="resource_kind">
                                    Smart Home Category (Cameras/Lights/Climate)
                                </option>
                                <option value="command">Command Prefix (e.g. light.*)</option>
                                <option value="all">Everything</option>
                            </select>
                        </label>

                        {pTargetType !== "all" && (
                            <label className="space-y-1 text-[12px]">
                                <span className="font-medium text-[var(--text-secondary)]">Target</span>
                                {pTargetType === "service" ? (
                                    <select
                                        value={pTargetId}
                                        onChange={(e) => setPTargetId(e.target.value)}
                                        className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                                    >
                                        <option value="*">All Services (*)</option>
                                        {apps.map((a) => (
                                            <option key={a.id} value={a.id}>
                                                {a.name}
                                            </option>
                                        ))}
                                    </select>
                                ) : pTargetType === "resource" ? (
                                    <select
                                        value={pTargetId}
                                        onChange={(e) => setPTargetId(e.target.value)}
                                        className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                                    >
                                        <option value="*">All Smart Devices (*)</option>
                                        {resources.map((r) => (
                                            <option key={r.id} value={r.id}>
                                                {r.name} ({r.kind})
                                            </option>
                                        ))}
                                    </select>
                                ) : pTargetType === "resource_kind" ? (
                                    <select
                                        value={pTargetId}
                                        onChange={(e) => setPTargetId(e.target.value)}
                                        className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                                    >
                                        <option value="camera">Cameras</option>
                                        <option value="doorbell">Doorbells</option>
                                        <option value="light">Lights</option>
                                        <option value="light_group">Light Rooms</option>
                                        <option value="thermostat">Thermostats</option>
                                        <option value="appliance">Appliances</option>
                                        <option value="network_device">Network Devices</option>
                                    </select>
                                ) : (
                                    <input
                                        value={pTargetId}
                                        onChange={(e) => setPTargetId(e.target.value)}
                                        placeholder="e.g. light.* or switch.set_state"
                                        className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[13px] text-[var(--text-primary)]"
                                    />
                                )}
                            </label>
                        )}
                    </div>

                    <div className="space-y-1.5">
                        <div className="text-[12px] font-medium text-[var(--text-secondary)]">Actions</div>
                        <div className="flex flex-wrap gap-1.5">
                            {[
                                { id: "*", label: "All (*)" },
                                { id: "view", label: "View" },
                                { id: "control", label: "Control" },
                                { id: "access", label: "Service Access (SSO)" },
                            ].map((opt) => {
                                const active = pActions.includes(opt.id);
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => toggleActionChoice(opt.id)}
                                        className={`cursor-pointer rounded-full border px-3 py-1 text-[12px] font-semibold transition ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/40 p-3">
                        <div className="text-[11.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            Firewall Conditions (Optional)
                        </div>
                        <div className="flex flex-wrap items-center gap-4">
                            <label className="flex items-center gap-2 text-[12.5px] text-[var(--text-primary)]">
                                <IosSwitch
                                    size="sm"
                                    checked={pLanOnly}
                                    onChange={setPLanOnly}
                                    ariaLabel="LAN or Tailscale only"
                                />
                                Home Wi-Fi / Tailscale Only
                            </label>
                            <label className="flex items-center gap-2 text-[12.5px] text-[var(--text-primary)]">
                                <IosSwitch
                                    size="sm"
                                    checked={pRequireApproved}
                                    onChange={setPRequireApproved}
                                    ariaLabel="Require approved device"
                                />
                                Require Approved Device
                            </label>
                        </div>
                        <div className="grid gap-2.5 sm:grid-cols-3">
                            <label className="space-y-1 text-[11.5px]">
                                <span className="text-[var(--text-muted)]">Window Start (HH:MM)</span>
                                <input
                                    value={pTimeStart}
                                    onChange={(e) => setPTimeStart(e.target.value)}
                                    placeholder="07:00"
                                    className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px]"
                                />
                            </label>
                            <label className="space-y-1 text-[11.5px]">
                                <span className="text-[var(--text-muted)]">Window End (HH:MM)</span>
                                <input
                                    value={pTimeEnd}
                                    onChange={(e) => setPTimeEnd(e.target.value)}
                                    placeholder="23:00"
                                    className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px]"
                                />
                            </label>
                            <label className="space-y-1 text-[11.5px]">
                                <span className="text-[var(--text-muted)]">Auto-Expire (Days)</span>
                                <input
                                    type="number"
                                    min={1}
                                    value={pExpiresDays}
                                    onChange={(e) => setPExpiresDays(e.target.value)}
                                    placeholder="Permanent"
                                    className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px]"
                                />
                            </label>
                        </div>
                        <label className="block space-y-1 text-[11.5px]">
                            <span className="text-[var(--text-muted)]">
                                Allowed IPs / CIDRs (comma-separated, optional)
                            </span>
                            <input
                                value={pCidrs}
                                onChange={(e) => setPCidrs(e.target.value)}
                                placeholder="e.g. 192.168.1.0/24, 100.64.0.0/10"
                                className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px]"
                            />
                        </label>
                    </div>

                    <div className="flex justify-end gap-2 pt-1">
                        <Button type="button" variant="ghost" onClick={() => setPolicyModalOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            variant="primary"
                            disabled={createPolicyMut.isPending || updatePolicyMut.isPending}
                        >
                            {editingPolicy ? "Save Policy" : "Create Policy"}
                        </Button>
                    </div>
                </form>
            </ModalDialog>

            {/* 1-Tap Device Pairing Modal */}
            <ModalDialog
                open={enrollModalOpen}
                onOpenChange={setEnrollModalOpen}
                title="Pair Family Phone or Tablet"
                description="Generate a 1-tap QR code so a family member can connect without typing a password."
                size="md"
            >
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (!eUserId) return;
                        createEnrollMut.mutate({
                            label: eLabel.trim() || "Family Device",
                            target_user_id: eUserId,
                            auto_approve: eAutoApprove,
                            lan_only: eLanOnly,
                            invite_hours: Number(eInviteHours) || 24,
                            trust_days: eTrustDays.trim() ? Number(eTrustDays) : null,
                            max_uses: 1,
                        });
                    }}
                    className="space-y-3.5"
                >
                    <label className="block space-y-1 text-[12px]">
                        <span className="font-medium text-[var(--text-secondary)]">Device Label</span>
                        <input
                            required
                            value={eLabel}
                            onChange={(e) => setELabel(e.target.value)}
                            placeholder="e.g. Wife's iPhone or FIL's iPhone"
                            className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px]"
                        />
                    </label>
                    <label className="block space-y-1 text-[12px]">
                        <span className="font-medium text-[var(--text-secondary)]">
                            Assign to Household Member
                        </span>
                        <select
                            required
                            value={eUserId}
                            onChange={(e) => setEUserId(e.target.value)}
                            className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px]"
                        >
                            {users.map((u) => (
                                <option key={u.id} value={u.id}>
                                    {u.display_name || u.username} ({u.role_name})
                                </option>
                            ))}
                        </select>
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">
                                Trust Duration (days, blank = permanent)
                            </span>
                            <input
                                type="number"
                                min={1}
                                max={365}
                                value={eTrustDays}
                                onChange={(e) => setETrustDays(e.target.value)}
                                placeholder="Permanent"
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[13px]"
                            />
                        </label>
                        <label className="space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">
                                QR Link Valid (hours)
                            </span>
                            <input
                                type="number"
                                min={1}
                                max={720}
                                value={eInviteHours}
                                onChange={(e) => setEInviteHours(e.target.value)}
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[13px]"
                            />
                        </label>
                    </div>
                    <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/40 p-3">
                        <label className="flex items-center justify-between gap-2 text-[12.5px]">
                            <span>Auto-approve device immediately on scan</span>
                            <IosSwitch
                                size="sm"
                                checked={eAutoApprove}
                                onChange={setEAutoApprove}
                                ariaLabel="Auto-approve device"
                            />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[12.5px]">
                            <span>Restrict device to Home Wi-Fi / Tailscale only</span>
                            <IosSwitch
                                size="sm"
                                checked={eLanOnly}
                                onChange={setELanOnly}
                                ariaLabel="LAN only device"
                            />
                        </label>
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                        <Button type="button" variant="ghost" onClick={() => setEnrollModalOpen(false)}>
                            Cancel
                        </Button>
                        <Button type="submit" variant="primary" disabled={createEnrollMut.isPending}>
                            <QrCode className="h-3.5 w-3.5" />
                            Generate QR Code
                        </Button>
                    </div>
                </form>
            </ModalDialog>

            {/* Scannable Pairing QR Modal */}
            <ModalDialog
                open={activeQrEnroll !== null}
                onOpenChange={(open) => !open && setActiveQrEnroll(null)}
                title={activeQrEnroll ? `Pair ${activeQrEnroll.label}` : "Pair Device"}
                description="Scan with an iPhone or Android camera to connect directly to Sentinel."
                size="sm"
            >
                {activeQrEnroll && (
                    <div className="flex flex-col items-center gap-4 text-center">
                        {qrDataUrl && (
                            <div className="rounded-2xl bg-white p-3 shadow-md">
                                <img
                                    src={qrDataUrl}
                                    alt={`Pairing QR for ${activeQrEnroll.label}`}
                                    className="h-52 w-52"
                                />
                            </div>
                        )}
                        <div className="space-y-1">
                            <div className="font-mono text-2xl font-bold tracking-[0.2em] text-[var(--accent)]">
                                {activeQrEnroll.code}
                            </div>
                            <div className="text-[12px] text-[var(--text-muted)]">
                                {activeQrEnroll.auto_approve
                                    ? "Device will be authorized immediately upon scan."
                                    : "Device will appear in Pending Approvals for your 1-tap OK."}
                            </div>
                        </div>
                        <div className="flex w-full gap-2">
                            <Button
                                variant="secondary"
                                className="flex-1"
                                onClick={() => {
                                    const url = `${origin}/enroll?code=${encodeURIComponent(activeQrEnroll.code)}`;
                                    void navigator.clipboard.writeText(url);
                                    toast.ok("Pairing link copied");
                                }}
                            >
                                <Copy className="h-3.5 w-3.5" />
                                Copy Link
                            </Button>
                            <Button variant="primary" onClick={() => setActiveQrEnroll(null)}>
                                Done
                            </Button>
                        </div>
                    </div>
                )}
            </ModalDialog>

            {/* Nginx Forward-Auth SSO Config Modal */}
            <ModalDialog
                open={nginxSnippetTarget !== null}
                onOpenChange={(open) => !open && setNginxSnippetTarget(null)}
                title={
                    nginxSnippetTarget ? `Nginx Forward-Auth SSO · ${nginxSnippetTarget.name}` : "Nginx SSO"
                }
                description={`Drop this into your nginx vhost for any *.${parentDomain} service (set SENTINEL_COOKIE_DOMAIN=.${parentDomain} in Sentinel's systemd unit so sessions share across subdomains).`}
                size="lg"
            >
                {nginxSnippetTarget && (
                    <div className="space-y-3">
                        <pre className="max-h-[380px] overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] p-3.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
                            {buildNginxForwardAuthSnippet(
                                nginxSnippetTarget.name,
                                nginxSnippetTarget.url,
                                nginxSnippetTarget.id,
                            )}
                        </pre>
                        <div className="flex justify-end gap-2">
                            <Button
                                variant="primary"
                                onClick={() => {
                                    void navigator.clipboard.writeText(
                                        buildNginxForwardAuthSnippet(
                                            nginxSnippetTarget.name,
                                            nginxSnippetTarget.url,
                                            nginxSnippetTarget.id,
                                        ),
                                    );
                                    toast.ok("Nginx Forward-Auth config copied");
                                }}
                            >
                                <Copy className="h-3.5 w-3.5" />
                                Copy Nginx Snippet
                            </Button>
                        </div>
                    </div>
                )}
            </ModalDialog>
        </div>
    );
}
