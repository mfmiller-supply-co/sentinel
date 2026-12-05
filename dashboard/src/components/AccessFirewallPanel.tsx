import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import {
    Activity,
    AlertTriangle,
    ArrowDown,
    ArrowRight,
    ArrowUp,
    BellRing,
    Bot,
    Check,
    CheckCircle2,
    Clock,
    Copy,
    Eye,
    Gauge,
    Globe,
    KeyRound,
    Laptop,
    Layers,
    Lock,
    Play,
    Plus,
    QrCode,
    Search,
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
    type FirewallFlowEntry,
    type PolicyDecision,
    type PolicyEffect,
    type PolicySubjectType,
    type PolicyTargetType,
} from "../api/client";
import { toast } from "../store/toastStore";
import { hapticTap } from "../pwa/nativeCapabilities";
import {
    AI_AGENT_SUBJECT_OPTIONS,
    AI_PROVIDER_FILTER_PILLS,
    AI_TOOL_CATALOG,
    DEST_ZONES,
    FIREWALL_BLUEPRINTS,
    SOURCE_ZONES,
    WEEKDAY_PILLS,
    classifyPolicyDestZone,
    classifyPolicySourceZone,
    defaultZonePosture,
    type DestZoneId,
    type SourceZoneId,
} from "./firewallCatalog";
import { FirewallApprovalsAndFlows } from "./FirewallApprovalsAndFlows";
import { Badge, Button, IosSwitch, ModalDialog, Section } from "./ui";

type FirewallTab = "matrix" | "policies" | "ai" | "flows" | "devices" | "simulator";

function DeviceIcon({ kind }: { kind: string }) {
    const k = kind.toLowerCase();
    if (k.includes("ipad") || k.includes("tablet")) return <Tablet className="h-4 w-4" />;
    if (k.includes("iphone") || k.includes("android") || k.includes("phone")) {
        return <Smartphone className="h-4 w-4" />;
    }
    return <Laptop className="h-4 w-4" />;
}

function effectLabel(effect: string): string {
    if (effect === "allow") return "ALLOW";
    if (effect === "require_approval") return "APPROVE";
    if (effect === "audit") return "AUDIT";
    return "BLOCK";
}

function effectBadgeTone(effect: string): "ok" | "err" | "warn" | "info" {
    if (effect === "allow") return "ok";
    if (effect === "require_approval") return "warn";
    if (effect === "audit") return "info";
    return "err";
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

function defaultPresetForZonePair(src: SourceZoneId, dst: DestZoneId): Partial<CreatePolicyInput> {
    const srcMeta = SOURCE_ZONES.find((z) => z.id === src);
    const dstMeta = DEST_ZONES.find((z) => z.id === dst);
    const subjectMap: Record<SourceZoneId, { type: PolicySubjectType; id: string }> = {
        household: { type: "zone", id: "household" },
        devices: { type: "device", id: "" },
        ai_agents: { type: "ai_agent", id: "*" },
        api_mcp: { type: "ai_agent", id: "mcp" },
        guests: { type: "zone", id: "guests" },
        external: { type: "zone", id: "external" },
    };
    const targetMap: Record<DestZoneId, { type: PolicyTargetType; id: string; actions: string[] }> = {
        smart_home: { type: "resource_kind", id: "light", actions: ["control"] },
        cameras: { type: "resource_kind", id: "camera", actions: ["view"] },
        climate: { type: "resource_kind", id: "thermostat", actions: ["control"] },
        services: { type: "service", id: "*", actions: ["access"] },
        ai_tools: { type: "ai_tool", id: "*", actions: ["*"] },
        system: { type: "ai_risk", id: "guarded_high_impact", actions: ["*"] },
    };
    const sub = subjectMap[src];
    const tgt = targetMap[dst];
    const defaultEffect: PolicyEffect =
        src === "external" || src === "guests"
            ? "deny"
            : src === "ai_agents" && (dst === "climate" || dst === "system" || dst === "cameras")
              ? "require_approval"
              : "allow";

    return {
        name: `${srcMeta?.shortLabel ?? src} → ${dstMeta?.shortLabel ?? dst}`,
        priority: 30,
        effect: defaultEffect,
        subject_type: sub.type,
        subject_id: sub.id || null,
        target_type: tgt.type,
        target_id: tgt.id || null,
        actions: tgt.actions,
        conditions: {
            source_zone: src,
            dest_zone: dst,
            lan_only: src === "devices" || src === "guests",
            require_approved_device: src === "devices",
            log_matches: src === "ai_agents" || src === "api_mcp" || defaultEffect !== "allow",
        },
    };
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
    const { data: actionApprovals = [] } = useQuery({
        queryKey: ["firewall-approvals"],
        queryFn: api.listActionApprovals,
        refetchInterval: 10_000,
    });
    const pendingActionApprovalsCount = useMemo(
        () => actionApprovals.filter((a) => a.status === "pending").length,
        [actionApprovals],
    );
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
    const { data: tokens = [] } = useQuery({
        queryKey: ["tokens"],
        queryFn: api.listTokens,
        staleTime: 30_000,
    });
    const { data: spaces = [] } = useQuery({
        queryKey: ["spaces"],
        queryFn: api.listSpaces,
        staleTime: 30_000,
    });
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: apps = [] } = useQuery(sentinelQueries.launcherApps(false));
    const { data: automations = [] } = useQuery(sentinelQueries.automations());

    // UniFi Console Navigation & Filters
    const [activeTab, setActiveTab] = useState<FirewallTab>(() => {
        if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("approval")) {
            return "flows";
        }
        return "matrix";
    });
    const [selectedPair, setSelectedPair] = useState<{ src: SourceZoneId; dst: DestZoneId } | null>(null);
    const [mobileSourceZone, setMobileSourceZone] = useState<SourceZoneId>("ai_agents");
    const [ruleSearch, setRuleSearch] = useState("");
    const [effectFilter, setEffectFilter] = useState<"all" | PolicyEffect | "ai">("all");

    // Modals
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

    // Policy Rule Builder State
    const [pName, setPName] = useState("");
    const [pDesc, setPDesc] = useState("");
    const [pPriority, setPPriority] = useState("50");
    const [pEffect, setPEffect] = useState<PolicyEffect>("allow");
    const [pSubjectType, setPSubjectType] = useState<PolicySubjectType>("ai_agent");
    const [pSubjectId, setPSubjectId] = useState("*");
    const [pTargetType, setPTargetType] = useState<PolicyTargetType>("ai_tool");
    const [pTargetId, setPTargetId] = useState("*");
    const [pActions, setPActions] = useState<string[]>(["*"]);
    const [pSourceZone, setPSourceZone] = useState<string>("");
    const [pDestZone, setPDestZone] = useState<string>("");
    const [pLanOnly, setPLanOnly] = useState(false);
    const [pRequireApproved, setPRequireApproved] = useState(false);
    const [pLogMatches, setPLogMatches] = useState(true);
    const [pDryRun, setPDryRun] = useState(false);
    const [pBlockExterior, setPBlockExterior] = useState(false);
    const [pMaxCallsHr, setPMaxCallsHr] = useState("");
    const [pAiProviders, setPAiProviders] = useState<string[]>([]);
    const [pCidrs, setPCidrs] = useState("");
    const [pTimeStart, setPTimeStart] = useState("");
    const [pTimeEnd, setPTimeEnd] = useState("");
    const [pDays, setPDays] = useState<number[]>([]);
    const [pExpiresHours, setPExpiresHours] = useState("");

    // Enrollment Form State
    const [eLabel, setELabel] = useState("");
    const [eUserId, setEUserId] = useState("");
    const [eAutoApprove, setEAutoApprove] = useState(false);
    const [eLanOnly, setELanOnly] = useState(false);
    const [eTrustDays, setETrustDays] = useState<string>("");
    const [eInviteHours, setEInviteHours] = useState("24");

    // Live Packet / Rule Simulator State
    const [simActorMode, setSimActorMode] = useState<"human" | "ai_agent" | "api_token">("ai_agent");
    const [simUserId, setSimUserId] = useState("");
    const [simDeviceId, setSimDeviceId] = useState("");
    const [simAiProvider, setSimAiProvider] = useState("openai");
    const [simTokenId, setSimTokenId] = useState("");
    const [simTargetType, setSimTargetType] = useState<PolicyTargetType>("ai_tool");
    const [simTargetId, setSimTargetId] = useState("analyze_camera_live");
    const [simAction, setSimAction] = useState("view");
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
                if (!cancelled) setQrCache({ code: targetCode, url: dataUrl });
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [activeQrEnroll, origin]);

    const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
    const roleMap = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles]);
    const roleNameMap = useMemo(() => new Map(roles.map((r) => [r.id, r.name])), [roles]);
    const deviceMap = useMemo(() => new Map(devices.map((d) => [d.id, d])), [devices]);
    const tokenMap = useMemo(() => new Map(tokens.map((t) => [t.id, t])), [tokens]);
    const spaceMap = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
    const resourceMap = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);
    const resourceKindMap = useMemo(
        () => new Map(resources.map((r) => [r.id, r.kind as string])),
        [resources],
    );
    const appMap = useMemo(() => new Map(apps.map((a) => [a.id, a])), [apps]);
    const automationMap = useMemo(() => new Map(automations.map((a) => [a.id, a])), [automations]);

    const pendingRequests = useMemo(() => requests.filter((r) => r.status === "pending"), [requests]);
    const activePoliciesCount = useMemo(() => policies.filter((p) => p.enabled).length, [policies]);
    const aiPolicies = useMemo(
        () =>
            policies.filter(
                (p) =>
                    p.subject_type === "ai_agent" ||
                    p.subject_type === "api_token" ||
                    p.target_type === "ai_tool" ||
                    p.target_type === "ai_risk" ||
                    p.conditions?.source_zone === "ai_agents" ||
                    p.conditions?.source_zone === "api_mcp",
            ),
        [policies],
    );

    // Build UniFi 6x6 Zone Matrix Map
    const zoneMatrix = useMemo(() => {
        const grid = new Map<string, AccessPolicyRecord[]>();
        for (const pol of policies) {
            const src = classifyPolicySourceZone(pol, roleNameMap);
            const dst = classifyPolicyDestZone(pol, resourceKindMap);
            const key = `${src}::${dst}`;
            const list = grid.get(key) ?? [];
            list.push(pol);
            grid.set(key, list);
        }
        return grid;
    }, [policies, resourceKindMap, roleNameMap]);

    const filteredPolicies = useMemo(() => {
        const q = ruleSearch.trim().toLowerCase();
        return policies.filter((pol) => {
            if (effectFilter === "ai") {
                const isAi =
                    pol.subject_type === "ai_agent" ||
                    pol.subject_type === "api_token" ||
                    pol.target_type === "ai_tool" ||
                    pol.target_type === "ai_risk";
                if (!isAi) return false;
            } else if (effectFilter !== "all" && pol.effect !== effectFilter) {
                return false;
            }
            if (!q) return true;
            return (
                pol.name.toLowerCase().includes(q) ||
                pol.description.toLowerCase().includes(q) ||
                pol.subject_type.toLowerCase().includes(q) ||
                (pol.subject_id ?? "").toLowerCase().includes(q) ||
                pol.target_type.toLowerCase().includes(q) ||
                (pol.target_id ?? "").toLowerCase().includes(q)
            );
        });
    }, [effectFilter, policies, ruleSearch]);

    const selectedPairPolicies = useMemo(() => {
        if (!selectedPair) return [];
        return zoneMatrix.get(`${selectedPair.src}::${selectedPair.dst}`) ?? [];
    }, [selectedPair, zoneMatrix]);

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
            toast.ok(`Firewall policy "${created.name}" active`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save policy"),
    });

    const updatePolicyMut = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Parameters<typeof api.updatePolicy>[1] }) =>
            api.updatePolicy(id, body),
        onSuccess: () => {
            invalidateAll();
            setPolicyModalOpen(false);
            toast.ok("Firewall policy updated");
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not update policy"),
    });

    const deletePolicyMut = useMutation({
        mutationFn: (id: string) => api.deletePolicy(id),
        onSuccess: () => {
            invalidateAll();
            toast.ok("Firewall policy deleted");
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
        setPPriority(String(preset?.priority ?? 30));
        setPEffect(preset?.effect ?? "allow");
        setPSubjectType(preset?.subject_type ?? "ai_agent");
        setPSubjectId(preset?.subject_id ?? (preset?.subject_type === "device" ? "" : "*"));
        setPTargetType(preset?.target_type ?? "ai_tool");
        setPTargetId(preset?.target_id ?? "*");
        setPActions(preset?.actions ?? ["*"]);
        setPSourceZone(preset?.conditions?.source_zone ?? "");
        setPDestZone(preset?.conditions?.dest_zone ?? "");
        setPLanOnly(Boolean(preset?.conditions?.lan_only));
        setPRequireApproved(Boolean(preset?.conditions?.require_approved_device));
        setPLogMatches(preset?.conditions?.log_matches ?? true);
        setPDryRun(Boolean(preset?.conditions?.dry_run));
        setPBlockExterior(Boolean(preset?.conditions?.block_exterior));
        setPMaxCallsHr(
            preset?.conditions?.max_calls_per_hour ? String(preset.conditions.max_calls_per_hour) : "",
        );
        setPAiProviders(preset?.conditions?.ai_providers ?? []);
        setPCidrs((preset?.conditions?.allowed_cidrs ?? []).join(", "));
        setPTimeStart(preset?.conditions?.time_window?.start_hhmm ?? "");
        setPTimeEnd(preset?.conditions?.time_window?.end_hhmm ?? "");
        setPDays(preset?.conditions?.time_window?.days ?? []);
        setPExpiresHours("");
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
        setPSourceZone(pol.conditions?.source_zone ?? "");
        setPDestZone(pol.conditions?.dest_zone ?? "");
        setPLanOnly(Boolean(pol.conditions?.lan_only));
        setPRequireApproved(Boolean(pol.conditions?.require_approved_device));
        setPLogMatches(Boolean(pol.conditions?.log_matches));
        setPDryRun(Boolean(pol.conditions?.dry_run));
        setPBlockExterior(Boolean(pol.conditions?.block_exterior));
        setPMaxCallsHr(pol.conditions?.max_calls_per_hour ? String(pol.conditions.max_calls_per_hour) : "");
        setPAiProviders(pol.conditions?.ai_providers ?? []);
        setPCidrs((pol.conditions?.allowed_cidrs ?? []).join(", "));
        setPTimeStart(pol.conditions?.time_window?.start_hhmm ?? "");
        setPTimeEnd(pol.conditions?.time_window?.end_hhmm ?? "");
        setPDays(pol.conditions?.time_window?.days ?? []);
        setPExpiresHours("");
        setPolicyModalOpen(true);
    };

    const duplicatePolicy = (pol: AccessPolicyRecord) => {
        openNewPolicy({
            name: `${pol.name} (Copy)`,
            description: pol.description,
            priority: pol.priority + 5,
            effect: pol.effect,
            subject_type: pol.subject_type,
            subject_id: pol.subject_id,
            target_type: pol.target_type,
            target_id: pol.target_id,
            actions: pol.actions,
            conditions: pol.conditions,
        });
    };

    const handleSavePolicy = (e: React.FormEvent) => {
        e.preventDefault();
        const cidrs = pCidrs
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        const expiresAt =
            pExpiresHours.trim() && Number(pExpiresHours) > 0
                ? new Date(Date.now() + Number(pExpiresHours) * 3_600_000).toISOString()
                : (editingPolicy?.conditions?.expires_at ?? null);
        const maxCalls = pMaxCallsHr.trim() ? Number(pMaxCallsHr) : null;
        const conditions = {
            lan_only: pLanOnly,
            allowed_cidrs: cidrs,
            require_approved_device: pRequireApproved,
            time_window:
                pTimeStart && pTimeEnd
                    ? {
                          start_hhmm: pTimeStart,
                          end_hhmm: pTimeEnd,
                          ...(pDays.length > 0 ? { days: pDays } : {}),
                      }
                    : null,
            expires_at: expiresAt,
            source_zone: pSourceZone || null,
            dest_zone: pDestZone || null,
            log_matches: pLogMatches,
            ai_providers: pAiProviders,
            max_calls_per_hour: maxCalls && maxCalls > 0 ? maxCalls : null,
            block_exterior: pBlockExterior,
            dry_run: pDryRun,
        };
        const payload: CreatePolicyInput = {
            name: pName.trim() || "Custom Firewall Rule",
            description: pDesc.trim(),
            enabled: editingPolicy ? editingPolicy.enabled : true,
            priority: Number(pPriority) || 50,
            effect: pEffect,
            subject_type: pSubjectType,
            subject_id: pSubjectType === "any" ? null : pSubjectId || "*",
            target_type: pTargetType,
            target_id: pTargetType === "all" ? null : pTargetId || "*",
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
        if (pol.subject_type === "any") return "Any Source";
        if (pol.subject_type === "ai_agent") {
            const opt = AI_AGENT_SUBJECT_OPTIONS.find((o) => o.id === (pol.subject_id || "*"));
            return opt ? `AI · ${opt.label}` : `AI · ${pol.subject_id || "All"}`;
        }
        if (pol.subject_type === "api_token") {
            if (!pol.subject_id || pol.subject_id === "*") return "Any API / MCP Token";
            const t = tokenMap.get(pol.subject_id);
            return `Token: ${t?.name || pol.subject_id}`;
        }
        if (pol.subject_type === "zone") {
            const z = SOURCE_ZONES.find((s) => s.id === pol.subject_id);
            return `Zone: ${z?.label || pol.subject_id || "*"}`;
        }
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
        if (pol.target_type === "ai_tool") {
            if (!pol.target_id || pol.target_id === "*") return "All AI Tools";
            return `AI Tool: ${pol.target_id}`;
        }
        if (pol.target_type === "ai_risk") {
            if (pol.target_id === "read_only") return "AI Risk: Read-Only";
            if (pol.target_id === "safe_reversible_mutation") return "AI Risk: Safe Mutations";
            if (pol.target_id === "guarded_high_impact") return "AI Risk: High-Impact";
            return `AI Risk: ${pol.target_id || "*"}`;
        }
        if (pol.target_type === "service") {
            if (!pol.target_id || pol.target_id === "*") return "All Services";
            const app = appMap.get(pol.target_id);
            return `Service: ${app?.name || pol.target_id}`;
        }
        if (pol.target_type === "resource") {
            if (!pol.target_id || pol.target_id === "*") return "All Devices";
            const r = resourceMap.get(pol.target_id);
            return `Device: ${r?.name || pol.target_id}`;
        }
        if (pol.target_type === "space") {
            if (!pol.target_id || pol.target_id === "*") return "All Rooms";
            const sp = spaceMap.get(pol.target_id);
            return `Room: ${sp?.name || pol.target_id}`;
        }
        if (pol.target_type === "automation") {
            if (!pol.target_id || pol.target_id === "*") return "All Automations";
            const au = automationMap.get(pol.target_id);
            return `Automation: ${au?.name || pol.target_id}`;
        }
        if (pol.target_type === "resource_kind") {
            return `Category: ${(pol.target_id || "*").replace(/_/g, " ")}`;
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

    const renderPolicyRow = (pol: AccessPolicyRecord, idx: number, total: number) => {
        const srcZone = SOURCE_ZONES.find((z) => z.id === classifyPolicySourceZone(pol, roleNameMap));
        const dstZone = DEST_ZONES.find((z) => z.id === classifyPolicyDestZone(pol, resourceKindMap));
        return (
            <div
                key={pol.id}
                className={`flex flex-col gap-3 p-3.5 transition lg:flex-row lg:items-center lg:justify-between ${
                    pol.enabled ? "" : "opacity-50"
                }`}
            >
                <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[var(--text-muted)]">
                            #{pol.priority}
                        </span>
                        <Badge tone={effectBadgeTone(pol.effect)}>{effectLabel(pol.effect)}</Badge>
                        {pol.conditions?.dry_run && <Badge tone="neutral">Shadow / Dry-Run</Badge>}
                        <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                            {pol.name}
                        </span>
                    </div>

                    {/* UniFi Source -> Destination Flow Strip */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 font-medium">
                            <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: srcZone?.dotColor ?? "#94a3b8" }}
                            />
                            <span className="truncate">{describeSubject(pol)}</span>
                        </span>
                        <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 font-medium">
                            <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: dstZone?.dotColor ?? "#94a3b8" }}
                            />
                            <span className="truncate">{describeTarget(pol)}</span>
                        </span>
                        <span className="rounded-lg bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                            {pol.actions.join(", ")}
                        </span>
                    </div>

                    {/* Condition Badges */}
                    {(pol.conditions?.lan_only ||
                        pol.conditions?.time_window ||
                        pol.conditions?.expires_at ||
                        pol.conditions?.max_calls_per_hour ||
                        pol.conditions?.log_matches ||
                        (pol.conditions?.ai_providers && pol.conditions.ai_providers.length > 0)) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                            {pol.conditions.lan_only && <Badge tone="info">LAN / Tailscale</Badge>}
                            {pol.conditions.time_window && (
                                <Badge tone="neutral">
                                    <Clock className="mr-1 inline h-2.5 w-2.5" />
                                    {pol.conditions.time_window.start_hhmm}–
                                    {pol.conditions.time_window.end_hhmm}
                                </Badge>
                            )}
                            {pol.conditions.max_calls_per_hour && (
                                <Badge tone="warn">
                                    <Gauge className="mr-1 inline h-2.5 w-2.5" />
                                    Max {pol.conditions.max_calls_per_hour}/hr
                                </Badge>
                            )}
                            {pol.conditions.ai_providers && pol.conditions.ai_providers.length > 0 && (
                                <Badge tone="info">AI: {pol.conditions.ai_providers.join(", ")}</Badge>
                            )}
                            {pol.conditions.log_matches && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                                    <Eye className="h-2.5 w-2.5" />
                                    Audit Log
                                </span>
                            )}
                            {pol.conditions.expires_at && (
                                <Badge tone="warn">
                                    Until {new Date(pol.conditions.expires_at).toLocaleDateString()}
                                </Badge>
                            )}
                        </div>
                    )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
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
                        disabled={idx >= total - 1}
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
                        variant="ghost"
                        title="Duplicate rule"
                        onClick={() => duplicatePolicy(pol)}
                    >
                        <Copy className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openEditPolicy(pol)}>
                        Edit
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        title="Delete rule"
                        onClick={() => deletePolicyMut.mutate(pol.id)}
                    >
                        <Trash2 className="h-3.5 w-3.5 text-[var(--status-err)]" />
                    </Button>
                </div>
            </div>
        );
    };

    return (
        <div className="space-y-4">
            {/* UniFi Firewall Command Header + KPI Strip */}
            <div className="sentinel-surface-card space-y-4 rounded-[22px] p-4 sm:p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Shield className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <h2 className="text-[17px] font-bold tracking-tight text-[var(--text-primary)]">
                                    Zone-Based Policy Firewall
                                </h2>
                                <Badge tone="ok">Layer-7 + AI Active</Badge>
                            </div>
                            <p className="text-[12px] text-[var(--text-muted)]">
                                UniFi-style zone matrix governing family devices, self-hosted SSO, API/MCP
                                tokens, and AI agents.
                            </p>
                        </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <Button
                            size="sm"
                            variant="secondary"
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
                            <span>Pair Device</span>
                        </Button>
                        <Button size="sm" variant="primary" onClick={() => openNewPolicy()}>
                            <Plus className="h-3.5 w-3.5" />
                            <span>Create Policy</span>
                        </Button>
                    </div>
                </div>

                {/* Compact KPI Strip */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    <button
                        type="button"
                        onClick={() => setActiveTab("policies")}
                        className="cursor-pointer rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 p-2.5 text-left transition hover:border-[var(--accent)]/55"
                    >
                        <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            Active Rules
                        </div>
                        <div className="mt-0.5 font-mono text-xl font-bold text-[var(--text-primary)]">
                            {activePoliciesCount}
                        </div>
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab("ai")}
                        className="cursor-pointer rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 p-2.5 text-left transition hover:border-violet-400/55"
                    >
                        <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            AI Policies
                        </div>
                        <div className="mt-0.5 font-mono text-xl font-bold text-violet-400">
                            {aiPolicies.filter((p) => p.enabled).length}
                        </div>
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab(pendingActionApprovalsCount > 0 ? "flows" : "devices")}
                        className="cursor-pointer rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 p-2.5 text-left transition hover:border-[var(--accent)]/55"
                    >
                        <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            Approvals
                        </div>
                        <div
                            className={`mt-0.5 font-mono text-xl font-bold ${
                                pendingRequests.length + pendingActionApprovalsCount > 0
                                    ? "text-amber-400"
                                    : "text-[var(--text-primary)]"
                            }`}
                        >
                            {pendingRequests.length + pendingActionApprovalsCount}
                        </div>
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab("devices")}
                        className="cursor-pointer rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 p-2.5 text-left transition hover:border-[var(--accent)]/55"
                    >
                        <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            Trusted Gear
                        </div>
                        <div className="mt-0.5 font-mono text-xl font-bold text-emerald-400">
                            {devices.filter((d) => (d.trust_status ?? "approved") === "approved").length}
                            <span className="ml-1 text-xs font-normal text-[var(--text-muted)]">
                                /{devices.length}
                            </span>
                        </div>
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab("devices")}
                        className="col-span-2 cursor-pointer rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 p-2.5 text-left transition hover:border-[var(--accent)]/55 sm:col-span-1"
                    >
                        <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            SSO Allowlists
                        </div>
                        <div className="mt-0.5 font-mono text-xl font-bold text-[var(--text-primary)]">
                            {matrix?.services.filter((s) => s.has_allowlist).length ?? 0}
                            <span className="ml-1 text-xs font-normal text-[var(--text-muted)]">
                                /{apps.length}
                            </span>
                        </div>
                    </button>
                </div>

                {/* Single-Row Scrollable UniFi Sub-Nav */}
                <div className="no-scrollbar flex gap-1 overflow-x-auto rounded-2xl bg-[var(--bg-subtle)] p-1">
                    {(
                        [
                            { id: "matrix", label: "Zone Matrix", icon: Layers },
                            { id: "policies", label: `Policies (${policies.length})`, icon: Shield },
                            { id: "ai", label: "AI & Agents", icon: Bot },
                            {
                                id: "flows",
                                label:
                                    pendingActionApprovalsCount > 0
                                        ? `Push Approvals (${pendingActionApprovalsCount})`
                                        : "Approvals & Flows",
                                icon: BellRing,
                            },
                            {
                                id: "devices",
                                label:
                                    pendingRequests.length > 0
                                        ? `Devices & SSO (${pendingRequests.length})`
                                        : "Devices & SSO",
                                icon: Smartphone,
                            },
                            { id: "simulator", label: "Packet Tracer", icon: Activity },
                        ] as const
                    ).map((t) => {
                        const Icon = t.icon;
                        const active = activeTab === t.id;
                        return (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setActiveTab(t.id)}
                                className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[12.5px] font-semibold whitespace-nowrap transition ${
                                    active
                                        ? "bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                        active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                                    }`}
                                />
                                <span>{t.label}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Always surface Pending Push Action Approvals banner at top if > 0 */}
            {pendingActionApprovalsCount > 0 && activeTab !== "flows" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/50 bg-amber-500/12 px-4 py-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-300">
                        <BellRing className="h-4 w-4 shrink-0" />
                        <span>
                            {pendingActionApprovalsCount} Lock-Screen Push Approval
                            {pendingActionApprovalsCount === 1 ? "" : "s"} waiting for 1-tap decision
                        </span>
                    </div>
                    <Button size="sm" variant="primary" onClick={() => setActiveTab("flows")}>
                        Approve / Deny
                    </Button>
                </div>
            )}

            {/* Always surface Pending Approvals banner at top if > 0 */}
            {pendingRequests.length > 0 && activeTab !== "devices" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-300">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        <span>
                            {pendingRequests.length} pending device/service approval
                            {pendingRequests.length === 1 ? "" : "s"} waiting
                        </span>
                    </div>
                    <Button size="sm" variant="primary" onClick={() => setActiveTab("devices")}>
                        Review Approvals
                    </Button>
                </div>
            )}

            {/* ── TAB 1: UNIFI INTERACTIVE ZONE MATRIX ───────────────────────────── */}
            {activeTab === "matrix" && (
                <div className="space-y-4">
                    <Section
                        title="Zone-Based Firewall Matrix"
                        subtitle="Tap any Source × Destination intersection to inspect active rules or create a targeted policy—just like UniFi Network."
                        actions={
                            selectedPair ? (
                                <Button size="sm" variant="ghost" onClick={() => setSelectedPair(null)}>
                                    Clear Selection
                                </Button>
                            ) : undefined
                        }
                    >
                        <div className="space-y-3">
                            {/* Legend */}
                            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-emerald-400" />
                                    Allow
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-amber-400" />
                                    Require Approval
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-sky-400" />
                                    Audit / Log
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-rose-400" />
                                    Block / Drop
                                </span>
                            </div>

                            {/* Mobile-Native Zone Picker + 2-Col Destination Cards (zero cramped horizontal grid) */}
                            <div className="space-y-3 md:hidden">
                                <div className="space-y-1.5">
                                    <div className="text-[10.5px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                        1. Source Zone (From)
                                    </div>
                                    <div className="no-scrollbar flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5">
                                        {SOURCE_ZONES.map((src) => {
                                            const active = mobileSourceZone === src.id;
                                            const srcRuleCount = DEST_ZONES.reduce(
                                                (sum, d) =>
                                                    sum + (zoneMatrix.get(`${src.id}::${d.id}`)?.length ?? 0),
                                                0,
                                            );
                                            return (
                                                <button
                                                    key={src.id}
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        setMobileSourceZone(src.id);
                                                    }}
                                                    className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition active:scale-95 ${
                                                        active
                                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]"
                                                    }`}
                                                >
                                                    <span
                                                        className="h-2 w-2 rounded-full"
                                                        style={{ backgroundColor: src.dotColor }}
                                                    />
                                                    <span>{src.shortLabel}</span>
                                                    {srcRuleCount > 0 && (
                                                        <span className="rounded-full bg-[var(--bg-surface)] px-1.5 font-mono text-[10px] text-[var(--text-primary)]">
                                                            {srcRuleCount}
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>

                                <div className="space-y-1.5">
                                    <div className="text-[10.5px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                        2. Destination Zone (Tap to inspect or add rule)
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {DEST_ZONES.map((dst) => {
                                            const cellRules =
                                                zoneMatrix.get(`${mobileSourceZone}::${dst.id}`) ?? [];
                                            const enabledRules = cellRules.filter((r) => r.enabled);
                                            const isSelected =
                                                selectedPair?.src === mobileSourceZone &&
                                                selectedPair?.dst === dst.id;
                                            const def = defaultZonePosture(mobileSourceZone, dst.id);
                                            const hasDeny = enabledRules.some(
                                                (r) => r.effect === "deny" && !r.conditions?.dry_run,
                                            );
                                            const hasApprove = enabledRules.some(
                                                (r) => r.effect === "require_approval",
                                            );
                                            const hasAudit = enabledRules.some((r) => r.effect === "audit");
                                            const hasAllow = enabledRules.some((r) => r.effect === "allow");
                                            let badgeLabel = def.label;
                                            let toneCls =
                                                "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]";
                                            if (enabledRules.length > 0) {
                                                if (hasDeny && (hasAllow || hasApprove)) {
                                                    badgeLabel = "Mixed";
                                                    toneCls =
                                                        "border-amber-500/45 bg-amber-500/12 text-amber-300";
                                                } else if (hasDeny) {
                                                    badgeLabel = "Block";
                                                    toneCls =
                                                        "border-rose-500/45 bg-rose-500/12 text-rose-300";
                                                } else if (hasApprove) {
                                                    badgeLabel = "Approve";
                                                    toneCls =
                                                        "border-amber-500/45 bg-amber-500/12 text-amber-300";
                                                } else if (hasAudit) {
                                                    badgeLabel = "Audit";
                                                    toneCls = "border-sky-500/45 bg-sky-500/12 text-sky-300";
                                                } else {
                                                    badgeLabel = "Allow";
                                                    toneCls =
                                                        "border-emerald-500/45 bg-emerald-500/12 text-emerald-300";
                                                }
                                            }
                                            return (
                                                <button
                                                    key={dst.id}
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        setSelectedPair({
                                                            src: mobileSourceZone,
                                                            dst: dst.id,
                                                        });
                                                    }}
                                                    className={`flex flex-col gap-1 rounded-2xl border p-3 text-left transition active:scale-[0.98] ${toneCls} ${
                                                        isSelected
                                                            ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-surface)]"
                                                            : ""
                                                    }`}
                                                >
                                                    <div className="flex items-center justify-between gap-1">
                                                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] font-bold text-[var(--text-primary)]">
                                                            <span
                                                                className="h-2 w-2 shrink-0 rounded-full"
                                                                style={{ backgroundColor: dst.dotColor }}
                                                            />
                                                            <span className="truncate">{dst.shortLabel}</span>
                                                        </span>
                                                        <span className="font-mono text-[10.5px] font-bold">
                                                            {cellRules.length > 0
                                                                ? `${cellRules.length}r`
                                                                : "—"}
                                                        </span>
                                                    </div>
                                                    <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                                        {dst.subtitle}
                                                    </div>
                                                    <div className="mt-0.5 text-[11px] font-semibold">
                                                        {badgeLabel}
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>

                            {/* Horizontally scrollable 6x6 UniFi Matrix (Tablet & Desktop) */}
                            <div className="hidden overflow-x-auto pb-1 md:block">
                                <div className="min-w-[680px]">
                                    {/* Column Headers (Destination Zones) */}
                                    <div className="mb-1.5 grid grid-cols-[150px_repeat(6,minmax(84px,1fr))] gap-1.5">
                                        <div className="flex items-end px-2 pb-1 text-[10px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                            Source ↓ / Dest →
                                        </div>
                                        {DEST_ZONES.map((dst) => (
                                            <div
                                                key={dst.id}
                                                className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/80 px-2 py-2 text-center"
                                            >
                                                <div className="flex items-center justify-center gap-1.5">
                                                    <span
                                                        className="h-2 w-2 shrink-0 rounded-full"
                                                        style={{ backgroundColor: dst.dotColor }}
                                                    />
                                                    <span className="truncate text-[11.5px] font-bold text-[var(--text-primary)]">
                                                        {dst.shortLabel}
                                                    </span>
                                                </div>
                                                <div className="mt-0.5 truncate text-[9.5px] text-[var(--text-muted)]">
                                                    {dst.subtitle}
                                                </div>
                                            </div>
                                        ))}
                                    </div>

                                    {/* Rows (Source Zones) */}
                                    <div className="space-y-1.5">
                                        {SOURCE_ZONES.map((src) => (
                                            <div
                                                key={src.id}
                                                className="grid grid-cols-[150px_repeat(6,minmax(84px,1fr))] gap-1.5"
                                            >
                                                {/* Sticky Source Zone Label */}
                                                <div className="flex flex-col justify-center rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/85 px-2.5 py-2">
                                                    <div className="flex items-center gap-1.5">
                                                        <span
                                                            className="h-2 w-2 shrink-0 rounded-full"
                                                            style={{ backgroundColor: src.dotColor }}
                                                        />
                                                        <span className="truncate text-[12px] font-bold text-[var(--text-primary)]">
                                                            {src.shortLabel}
                                                        </span>
                                                    </div>
                                                    <div className="mt-0.5 truncate text-[9.5px] text-[var(--text-muted)]">
                                                        {src.subtitle}
                                                    </div>
                                                </div>

                                                {/* Matrix Cells */}
                                                {DEST_ZONES.map((dst) => {
                                                    const cellRules =
                                                        zoneMatrix.get(`${src.id}::${dst.id}`) ?? [];
                                                    const enabledRules = cellRules.filter((r) => r.enabled);
                                                    const isSelected =
                                                        selectedPair?.src === src.id &&
                                                        selectedPair?.dst === dst.id;
                                                    const def = defaultZonePosture(src.id, dst.id);

                                                    const hasDeny = enabledRules.some(
                                                        (r) => r.effect === "deny" && !r.conditions?.dry_run,
                                                    );
                                                    const hasApprove = enabledRules.some(
                                                        (r) => r.effect === "require_approval",
                                                    );
                                                    const hasAudit = enabledRules.some(
                                                        (r) => r.effect === "audit",
                                                    );
                                                    const hasAllow = enabledRules.some(
                                                        (r) => r.effect === "allow",
                                                    );

                                                    let cellToneClass =
                                                        "border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/45 text-[var(--text-muted)] hover:border-[var(--border-strong)]";
                                                    let cellLabel = def.label;
                                                    let dotCls =
                                                        def.tone === "ok"
                                                            ? "bg-emerald-400/70"
                                                            : def.tone === "warn"
                                                              ? "bg-amber-400/70"
                                                              : def.tone === "err"
                                                                ? "bg-rose-400/70"
                                                                : "bg-slate-400/60";

                                                    if (enabledRules.length > 0) {
                                                        if (hasDeny && (hasAllow || hasApprove)) {
                                                            cellToneClass =
                                                                "border-amber-500/45 bg-amber-500/12 text-amber-300";
                                                            cellLabel = "Mixed";
                                                            dotCls = "bg-amber-400";
                                                        } else if (hasDeny) {
                                                            cellToneClass =
                                                                "border-rose-500/45 bg-rose-500/12 text-rose-300";
                                                            cellLabel = "Block";
                                                            dotCls = "bg-rose-400";
                                                        } else if (hasApprove) {
                                                            cellToneClass =
                                                                "border-amber-500/45 bg-amber-500/12 text-amber-300";
                                                            cellLabel = "Approve";
                                                            dotCls = "bg-amber-400";
                                                        } else if (hasAudit) {
                                                            cellToneClass =
                                                                "border-sky-500/45 bg-sky-500/12 text-sky-300";
                                                            cellLabel = "Audit";
                                                            dotCls = "bg-sky-400";
                                                        } else {
                                                            cellToneClass =
                                                                "border-emerald-500/45 bg-emerald-500/12 text-emerald-300";
                                                            cellLabel = "Allow";
                                                            dotCls = "bg-emerald-400";
                                                        }
                                                    }

                                                    return (
                                                        <button
                                                            key={dst.id}
                                                            type="button"
                                                            onClick={() =>
                                                                setSelectedPair(
                                                                    isSelected
                                                                        ? null
                                                                        : { src: src.id, dst: dst.id },
                                                                )
                                                            }
                                                            className={`flex min-h-[56px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border px-1.5 py-2 text-center transition active:scale-[0.97] ${cellToneClass} ${
                                                                isSelected
                                                                    ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-surface)]"
                                                                    : ""
                                                            }`}
                                                        >
                                                            <div className="flex items-center gap-1">
                                                                <span
                                                                    className={`h-1.5 w-1.5 rounded-full ${dotCls}`}
                                                                />
                                                                <span className="text-[11px] font-bold">
                                                                    {cellLabel}
                                                                </span>
                                                            </div>
                                                            <span className="font-mono text-[9.5px] opacity-80">
                                                                {cellRules.length > 0
                                                                    ? `${cellRules.length} ${cellRules.length === 1 ? "rule" : "rules"}`
                                                                    : "Default"}
                                                            </span>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </Section>

                    {/* Selected Zone Pair Inspector */}
                    {selectedPair && (
                        <Section
                            title={`${SOURCE_ZONES.find((z) => z.id === selectedPair.src)?.label ?? selectedPair.src} → ${DEST_ZONES.find((z) => z.id === selectedPair.dst)?.label ?? selectedPair.dst}`}
                            subtitle="Custom rules evaluated in priority order for this zone pair."
                            actions={
                                <Button
                                    size="sm"
                                    variant="primary"
                                    onClick={() =>
                                        openNewPolicy(
                                            defaultPresetForZonePair(selectedPair.src, selectedPair.dst),
                                        )
                                    }
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                    Add Rule Here
                                </Button>
                            }
                        >
                            {selectedPairPolicies.length === 0 ? (
                                <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-center">
                                    <p className="text-[12.5px] text-[var(--text-muted)]">
                                        No custom rules in this zone pair yet—falling back to default{" "}
                                        <strong className="text-[var(--text-primary)]">
                                            {defaultZonePosture(selectedPair.src, selectedPair.dst).label}
                                        </strong>{" "}
                                        posture.
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() =>
                                            openNewPolicy(
                                                defaultPresetForZonePair(selectedPair.src, selectedPair.dst),
                                            )
                                        }
                                    >
                                        <Plus className="h-3.5 w-3.5" />
                                        Create First Rule for This Zone Pair
                                    </Button>
                                </div>
                            ) : (
                                <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45">
                                    {selectedPairPolicies.map((pol, i) =>
                                        renderPolicyRow(pol, i, selectedPairPolicies.length),
                                    )}
                                </div>
                            )}
                        </Section>
                    )}

                    {/* Quick Future-Ready Blueprints */}
                    <Section
                        title="Firewall Blueprints"
                        subtitle="1-click templates for AI privacy, approval gates, overnight curfews, family devices, and Nginx SSO."
                    >
                        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                            {FIREWALL_BLUEPRINTS.map((bp) => (
                                <button
                                    key={bp.id}
                                    type="button"
                                    onClick={() => openNewPolicy(bp.preset)}
                                    className="group flex cursor-pointer flex-col justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 p-3.5 text-left transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface)] active:scale-[0.98]"
                                >
                                    <div className="space-y-1">
                                        <div className="flex items-center justify-between gap-2">
                                            <Badge
                                                tone={
                                                    bp.category === "ai"
                                                        ? "info"
                                                        : bp.category === "services"
                                                          ? "ok"
                                                          : "neutral"
                                                }
                                            >
                                                {bp.badge}
                                            </Badge>
                                            <Plus className="h-3.5 w-3.5 text-[var(--text-muted)] transition group-hover:text-[var(--accent)]" />
                                        </div>
                                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                            {bp.title}
                                        </div>
                                        <p className="text-[11.5px] leading-snug text-[var(--text-muted)]">
                                            {bp.subtitle}
                                        </p>
                                    </div>
                                </button>
                            ))}
                        </div>
                    </Section>
                </div>
            )}

            {/* ── TAB 2: FULL POLICY RULE TABLE ──────────────────────────────────── */}
            {activeTab === "policies" && (
                <Section
                    title="Policy Rule Stack"
                    subtitle="Evaluated top-to-bottom by priority (lower number runs first). First non-shadow match wins."
                    actions={
                        <Button size="sm" variant="primary" onClick={() => openNewPolicy()}>
                            <Plus className="h-3.5 w-3.5" />
                            Create Policy
                        </Button>
                    }
                >
                    <div className="space-y-3">
                        {/* Search + Effect Filter Bar */}
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <div className="relative flex-1">
                                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    type="search"
                                    value={ruleSearch}
                                    onChange={(e) => setRuleSearch(e.target.value)}
                                    placeholder="Filter rules by name, AI tool, device, zone…"
                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-3 pl-9 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                            <div className="no-scrollbar flex gap-1 overflow-x-auto">
                                {(
                                    [
                                        { id: "all", label: "All" },
                                        { id: "ai", label: "AI & MCP" },
                                        { id: "allow", label: "Allow" },
                                        { id: "deny", label: "Block" },
                                        { id: "require_approval", label: "Approve" },
                                        { id: "audit", label: "Audit" },
                                    ] as const
                                ).map((f) => (
                                    <button
                                        key={f.id}
                                        type="button"
                                        onClick={() => setEffectFilter(f.id)}
                                        className={`h-8 shrink-0 cursor-pointer rounded-full border px-3 text-[11.5px] font-semibold transition ${
                                            effectFilter === f.id
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {f.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {filteredPolicies.length === 0 ? (
                            <div className="rounded-2xl border border-dashed border-[var(--border-strong)]/60 bg-[var(--bg-canvas)]/35 p-6 text-center">
                                <Shield className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
                                <div className="mt-2 text-[14px] font-semibold text-[var(--text-primary)]">
                                    {policies.length === 0
                                        ? "No custom firewall policies yet"
                                        : "No policies match your filter"}
                                </div>
                                <p className="mx-auto mt-1 max-w-md text-[12.5px] text-[var(--text-muted)]">
                                    Add custom rules to lock down AI agents, require 1-tap approvals, restrict
                                    cameras to LAN, or gate self-hosted services.
                                </p>
                            </div>
                        ) : (
                            <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45">
                                {filteredPolicies.map((pol, idx) =>
                                    renderPolicyRow(pol, idx, filteredPolicies.length),
                                )}
                            </div>
                        )}
                    </div>
                </Section>
            )}

            {/* ── TAB 3: AI & AGENTS FIREWALL + BUILT-IN GUARDRAILS ──────────────── */}
            {activeTab === "ai" && (
                <div className="space-y-4">
                    <Section
                        title="Always-On Deterministic AI Guardrails"
                        subtitle="Hard-enforced in Rust before every AI tool execution—no LLM prompt can bypass these boundaries."
                    >
                        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                            {[
                                {
                                    title: "46-Tool Strict Allowlist",
                                    detail: "Hallucinated or unknown tool names are rejected deterministically.",
                                    badge: "Enforced",
                                },
                                {
                                    title: "Physical HVAC Bounds",
                                    detail: "Thermostat targets hard-clamped between 52°F and 85°F.",
                                    badge: "52°–85°F",
                                },
                                {
                                    title: "Exterior Light Lock",
                                    detail: "Porch/driveway/floodlights never toggle unless explicitly named.",
                                    badge: "Protected",
                                },
                                {
                                    title: "Grounding Audit & Caps",
                                    detail: "Catches phantom claims & caps mutations (6 chat / 10 task mode).",
                                    badge: "Verified",
                                },
                            ].map((g) => (
                                <div
                                    key={g.title}
                                    className="rounded-2xl border border-emerald-500/25 bg-emerald-500/6 p-3.5"
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <ShieldCheck className="h-4 w-4 text-emerald-400" />
                                        <Badge tone="ok">{g.badge}</Badge>
                                    </div>
                                    <div className="mt-2 text-[13px] font-semibold text-[var(--text-primary)]">
                                        {g.title}
                                    </div>
                                    <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-muted)]">
                                        {g.detail}
                                    </p>
                                </div>
                            ))}
                        </div>
                    </Section>

                    <Section
                        title="Custom AI & MCP Firewall Rules"
                        subtitle="Layer your own UniFi-style allow, block, approval, schedule, and rate-limit policies over Local AI, Ollama, OpenAI, Claude, Gemini, and MCP agents."
                        actions={
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() =>
                                    openNewPolicy({
                                        name: "AI Agent Policy",
                                        effect: "require_approval",
                                        subject_type: "ai_agent",
                                        subject_id: "*",
                                        target_type: "ai_tool",
                                        target_id: "*",
                                        conditions: {
                                            source_zone: "ai_agents",
                                            dest_zone: "ai_tools",
                                            log_matches: true,
                                        },
                                    })
                                }
                            >
                                <Bot className="h-3.5 w-3.5" />
                                New AI Rule
                            </Button>
                        }
                    >
                        <div className="space-y-3">
                            {aiPolicies.length === 0 ? (
                                <div className="rounded-2xl border border-dashed border-violet-500/35 bg-violet-500/6 p-5 text-center">
                                    <Bot className="mx-auto h-6 w-6 text-violet-400" />
                                    <div className="mt-1.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                                        No custom AI firewall rules yet
                                    </div>
                                    <p className="mx-auto mt-1 max-w-md text-[12px] text-[var(--text-muted)]">
                                        Pick a blueprint below to block Cloud LLMs from cameras, require
                                        approval for thermostat changes, or rate-limit external MCP agents.
                                    </p>
                                </div>
                            ) : (
                                <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45">
                                    {aiPolicies.map((pol, idx) =>
                                        renderPolicyRow(pol, idx, aiPolicies.length),
                                    )}
                                </div>
                            )}

                            <div className="grid gap-2.5 pt-1 sm:grid-cols-2 lg:grid-cols-3">
                                {FIREWALL_BLUEPRINTS.filter((b) => b.category === "ai").map((bp) => (
                                    <button
                                        key={bp.id}
                                        type="button"
                                        onClick={() => openNewPolicy(bp.preset)}
                                        className="flex cursor-pointer flex-col justify-between gap-1.5 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 p-3 text-left transition hover:border-violet-400/60"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-300">
                                                <Sparkles className="h-3 w-3" />
                                                {bp.badge}
                                            </span>
                                            <Plus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                        </div>
                                        <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                            {bp.title}
                                        </div>
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            {bp.subtitle}
                                        </div>
                                    </button>
                                ))}
                            </div>
                        </div>
                    </Section>
                </div>
            )}

            {/* ── TAB 3.5: LOCK-SCREEN PUSH APPROVALS & LIVE FIREWALL FLOWS ───────── */}
            {activeTab === "flows" && (
                <FirewallApprovalsAndFlows
                    onCreateRuleFromFlow={(flow: FirewallFlowEntry, effect: "deny" | "require_approval") => {
                        const isAi = flow.source_zone === "ai_agents" || flow.target_type === "ai_tool";
                        const targetType: PolicyTargetType =
                            flow.target_type === "ai_tool" ||
                            flow.target_type === "resource" ||
                            flow.target_type === "resource_kind" ||
                            flow.target_type === "service" ||
                            flow.target_type === "command" ||
                            flow.target_type === "ai_risk"
                                ? flow.target_type
                                : "ai_tool";
                        const subjectType: PolicySubjectType = isAi
                            ? "ai_agent"
                            : flow.source_zone === "api_mcp"
                              ? "api_token"
                              : "zone";
                        createPolicyMut.mutate({
                            name: `${effect === "deny" ? "Block" : "Require Approval"}: ${flow.subject} → ${flow.target_id || flow.target_type}`,
                            description: `Created from Live Firewall Flow (${flow.action})`,
                            enabled: true,
                            priority: 20,
                            effect,
                            subject_type: subjectType,
                            subject_id: isAi ? "*" : flow.source_zone || "*",
                            target_type: targetType,
                            target_id: flow.target_id || "*",
                            actions: flow.action ? [flow.action] : ["*"],
                            conditions: {
                                log_matches: true,
                            },
                        });
                    }}
                />
            )}

            {/* ── TAB 4: DEVICES, APPROVALS & NGINX SSO GATEKEEPER ───────────────── */}
            {activeTab === "devices" && (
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

                    <Section
                        title="Device Authorization & 1-Tap Pairing"
                        subtitle="Control per-device trust, LAN-only locks, and QR code onboarding."
                    >
                        <div className="space-y-4">
                            <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/40">
                                {devices.length === 0 ? (
                                    <div className="p-4 text-[13px] text-[var(--text-muted)]">
                                        No linked devices yet. Tap &ldquo;Pair Device&rdquo; above to enroll a
                                        phone or wall tablet.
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
                                                            {dev.lan_only && (
                                                                <Badge tone="info">LAN Only</Badge>
                                                            )}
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

                            {enrollments.filter((e) => !e.revoked && e.uses_count < e.max_uses).length >
                                0 && (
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
                                                                For{" "}
                                                                {u?.display_name || u?.username || "Member"} ·{" "}
                                                                {enr.auto_approve
                                                                    ? "Auto-approve"
                                                                    : "Requires approval"}
                                                            </div>
                                                        </div>
                                                        <div className="flex shrink-0 items-center gap-1">
                                                            <Button
                                                                size="sm"
                                                                variant="secondary"
                                                                onClick={() => setActiveQrEnroll(enr)}
                                                            >
                                                                <QrCode className="h-3.5 w-3.5" />
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                onClick={() => {
                                                                    void navigator.clipboard.writeText(
                                                                        pairUrl,
                                                                    );
                                                                    toast.ok("Pairing link copied");
                                                                }}
                                                            >
                                                                <Copy className="h-3.5 w-3.5" />
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                onClick={() => revokeEnrollMut.mutate(enr.id)}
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
                                Add services in the App Launcher to manage allowlists and generate Nginx SSO
                                snippets.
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
                                                        {isAllowlisted
                                                            ? "Allowlist Active"
                                                            : "Household Default"}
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
                                                        openNewPolicy({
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
                </div>
            )}

            {/* ── TAB 5: UNIFI LIVE PACKET / RULE TRACER ─────────────────────────── */}
            {activeTab === "simulator" && (
                <Section
                    title="Live Policy & AI Packet Tracer"
                    subtitle="Simulate any human, linked phone, AI model (Local / Ollama / Claude / GPT / Gemini / MCP), or API token through your firewall stack."
                >
                    <div className="space-y-4">
                        {/* Actor Type Selector */}
                        <div className="inline-flex flex-wrap gap-1 rounded-xl bg-[var(--bg-subtle)] p-1">
                            {(
                                [
                                    { id: "ai_agent", label: "AI Agent / LLM", icon: Bot },
                                    { id: "human", label: "Person / Device", icon: Smartphone },
                                    { id: "api_token", label: "API / MCP Token", icon: KeyRound },
                                ] as const
                            ).map((m) => {
                                const Icon = m.icon;
                                return (
                                    <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => {
                                            setSimActorMode(m.id);
                                            setSimResult(null);
                                            if (m.id === "ai_agent") {
                                                setSimTargetType("ai_tool");
                                                setSimTargetId("analyze_camera_live");
                                                setSimAction("view");
                                            } else if (m.id === "human") {
                                                setSimTargetType("service");
                                                setSimTargetId(apps[0]?.id ?? "");
                                                setSimAction("access");
                                            }
                                        }}
                                        className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition ${
                                            simActorMode === m.id
                                                ? "bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs"
                                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Icon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        <span>{m.label}</span>
                                    </button>
                                );
                            })}
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                            {simActorMode === "ai_agent" ? (
                                <label className="space-y-1 text-[12px]">
                                    <span className="font-medium text-[var(--text-muted)]">
                                        AI Provider / Agent
                                    </span>
                                    <select
                                        value={simAiProvider}
                                        onChange={(e) => setSimAiProvider(e.target.value)}
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                                    >
                                        <option value="local">Sentinel Local Deterministic</option>
                                        <option value="ollama">Local Ollama</option>
                                        <option value="openai">OpenAI (Cloud LLM)</option>
                                        <option value="anthropic">Anthropic Claude (Cloud LLM)</option>
                                        <option value="gemini">Google Gemini (Cloud LLM)</option>
                                        <option value="mcp">External MCP Agent</option>
                                    </select>
                                </label>
                            ) : simActorMode === "api_token" ? (
                                <label className="space-y-1 text-[12px]">
                                    <span className="font-medium text-[var(--text-muted)]">API Token</span>
                                    <select
                                        value={simTokenId}
                                        onChange={(e) => setSimTokenId(e.target.value)}
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                                    >
                                        <option value="">Any Token (*)</option>
                                        {tokens.map((t) => (
                                            <option key={t.id} value={t.id}>
                                                {t.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            ) : (
                                <>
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
                                        <span className="font-medium text-[var(--text-muted)]">Device</span>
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
                                </>
                            )}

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
                                    <option value="ai_tool">AI Tool</option>
                                    <option value="ai_risk">AI Risk Tier</option>
                                    <option value="service">Self-Hosted Service</option>
                                    <option value="resource">Smart Device</option>
                                    <option value="resource_kind">Device Category</option>
                                    <option value="command">Hardware Command</option>
                                </select>
                            </label>

                            <label className="space-y-1 text-[12px]">
                                <span className="font-medium text-[var(--text-muted)]">Target</span>
                                {simTargetType === "ai_tool" ? (
                                    <select
                                        value={simTargetId}
                                        onChange={(e) => setSimTargetId(e.target.value)}
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                                    >
                                        {AI_TOOL_CATALOG.filter((t) => t.tier !== "wildcard").map((t) => (
                                            <option key={t.id} value={t.id}>
                                                {t.label}
                                            </option>
                                        ))}
                                    </select>
                                ) : simTargetType === "ai_risk" ? (
                                    <select
                                        value={simTargetId}
                                        onChange={(e) => setSimTargetId(e.target.value)}
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                                    >
                                        <option value="read_only">Read-Only</option>
                                        <option value="safe_reversible_mutation">Safe Reversible</option>
                                        <option value="guarded_high_impact">Guarded High-Impact</option>
                                    </select>
                                ) : simTargetType === "service" ? (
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
                                        <option value="">Select device…</option>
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
                                        placeholder="camera, thermostat, light.*"
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12.5px] text-[var(--text-primary)]"
                                    />
                                )}
                            </label>

                            <label className="space-y-1 text-[12px]">
                                <span className="font-medium text-[var(--text-muted)]">Action &amp; IP</span>
                                <div className="flex gap-1.5">
                                    <select
                                        value={simAction}
                                        onChange={(e) => setSimAction(e.target.value)}
                                        className="h-9 w-24 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)]"
                                    >
                                        <option value="view">view</option>
                                        <option value="control">control</option>
                                        <option value="access">access</option>
                                    </select>
                                    <input
                                        value={simClientIp}
                                        onChange={(e) => setSimClientIp(e.target.value)}
                                        placeholder="192.168.1.40"
                                        className="h-9 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11.5px] text-[var(--text-primary)]"
                                    />
                                </div>
                            </label>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                <span>Quick IP:</span>
                                <button
                                    type="button"
                                    onClick={() => setSimClientIp("192.168.1.40")}
                                    className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono hover:border-[var(--accent)]"
                                >
                                    LAN (192.168.1.40)
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSimClientIp("100.80.12.5")}
                                    className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono hover:border-[var(--accent)]"
                                >
                                    Tailscale (100.80.x)
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSimClientIp("8.8.8.8")}
                                    className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono hover:border-rose-400"
                                >
                                    External WAN (8.8.8.8)
                                </button>
                            </div>

                            <Button
                                variant="primary"
                                size="sm"
                                disabled={(simActorMode === "human" && !simUserId) || simulateMut.isPending}
                                onClick={() =>
                                    simulateMut.mutate({
                                        user_id: simActorMode === "human" ? simUserId : null,
                                        device_id: simActorMode === "human" ? simDeviceId || null : null,
                                        client_ip: simClientIp.trim() || null,
                                        target_type: simTargetType,
                                        target_id: simTargetId || null,
                                        action: simAction,
                                        subject_type: simActorMode === "human" ? null : simActorMode,
                                        ai_provider: simActorMode === "ai_agent" ? simAiProvider : null,
                                        token_id: simActorMode === "api_token" ? simTokenId || null : null,
                                    })
                                }
                            >
                                <Play className="h-3.5 w-3.5" />
                                Trace Policy Decision
                            </Button>
                        </div>

                        {simResult && (
                            <div
                                className={`rounded-2xl border p-4 ${
                                    simResult.requires_approval
                                        ? "border-amber-500/45 bg-amber-500/10"
                                        : simResult.allowed
                                          ? "border-emerald-500/40 bg-emerald-500/10"
                                          : "border-rose-500/45 bg-rose-500/10"
                                }`}
                            >
                                <div className="flex flex-wrap items-center gap-2">
                                    {simResult.requires_approval ? (
                                        <ShieldAlert className="h-5 w-5 text-amber-400" />
                                    ) : simResult.allowed ? (
                                        <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                                    ) : (
                                        <AlertTriangle className="h-5 w-5 text-rose-400" />
                                    )}
                                    <span className="text-[15px] font-bold text-[var(--text-primary)]">
                                        {simResult.requires_approval
                                            ? "APPROVAL REQUIRED"
                                            : simResult.effect === "audit"
                                              ? "ALLOWED (AUDITED)"
                                              : simResult.allowed
                                                ? "ALLOWED"
                                                : "BLOCKED"}
                                    </span>
                                    {simResult.matched_policy_name && (
                                        <Badge tone={effectBadgeTone(simResult.effect)}>
                                            {simResult.matched_policy_name}
                                        </Badge>
                                    )}
                                    {simResult.dry_run_matched && (
                                        <Badge tone="neutral">Shadow Rule Hit</Badge>
                                    )}
                                </div>
                                <p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">
                                    {simResult.reason}
                                </p>
                                {simResult.trace.length > 0 && (
                                    <div className="mt-3 space-y-1 border-t border-[var(--border-subtle)]/50 pt-2.5 font-mono text-[11px] text-[var(--text-muted)]">
                                        {simResult.trace.map((t, i) => (
                                            <div key={`${t.policy_id}-${i}`}>
                                                #{t.priority} [{effectLabel(t.effect)}] {t.policy_name}:{" "}
                                                {t.matched ? "MATCHED" : "skipped"} ({t.reason})
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </Section>
            )}

            {/* ── PRO UNIFI RULE BUILDER MODAL ───────────────────────────────────── */}
            <ModalDialog
                open={policyModalOpen}
                onOpenChange={setPolicyModalOpen}
                title={editingPolicy ? "Edit Firewall Policy" : "Create Firewall Policy"}
                description="Rules run top-to-bottom by priority. Supports humans, linked devices, AI models, MCP/API tokens, schedules, and rate limits."
                size="lg"
                mobileFullscreen
            >
                <form onSubmit={handleSavePolicy} className="space-y-4">
                    {/* 4-Way UniFi Action Selector */}
                    <div className="space-y-1.5">
                        <div className="text-[11.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            Action
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {(
                                [
                                    {
                                        id: "allow",
                                        label: "Allow",
                                        sub: "Permit traffic",
                                        activeCls: "border-emerald-500/70 bg-emerald-500/15 text-emerald-300",
                                    },
                                    {
                                        id: "deny",
                                        label: "Block",
                                        sub: "Drop & reject",
                                        activeCls: "border-rose-500/70 bg-rose-500/15 text-rose-300",
                                    },
                                    {
                                        id: "require_approval",
                                        label: "Approve",
                                        sub: "Require 1-tap OK",
                                        activeCls: "border-amber-500/70 bg-amber-500/15 text-amber-300",
                                    },
                                    {
                                        id: "audit",
                                        label: "Audit",
                                        sub: "Allow + Log event",
                                        activeCls: "border-sky-500/70 bg-sky-500/15 text-sky-300",
                                    },
                                ] as const
                            ).map((act) => (
                                <button
                                    key={act.id}
                                    type="button"
                                    onClick={() => setPEffect(act.id)}
                                    className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                                        pEffect === act.id
                                            ? act.activeCls
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                                    }`}
                                >
                                    <div className="text-[12.5px] font-bold">{act.label}</div>
                                    <div className="text-[10.5px] opacity-80">{act.sub}</div>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Name & Priority */}
                    <div className="grid gap-3 sm:grid-cols-3">
                        <label className="space-y-1 text-[12px] sm:col-span-2">
                            <span className="font-medium text-[var(--text-secondary)]">Rule Name</span>
                            <input
                                required
                                value={pName}
                                onChange={(e) => setPName(e.target.value)}
                                placeholder="e.g. Block Cloud LLMs from Cameras"
                                className="h-9.5 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                        <label className="space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">
                                Priority (1 = first)
                            </span>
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

                    {/* Source & Destination Match Cards */}
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 p-3">
                            <div className="text-[11px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                Source (Who / What)
                            </div>
                            <select
                                value={pSubjectType}
                                onChange={(e) => {
                                    const next = e.target.value as PolicySubjectType;
                                    setPSubjectType(next);
                                    setPSubjectId(
                                        next === "ai_agent" || next === "api_token"
                                            ? "*"
                                            : next === "zone"
                                              ? "ai_agents"
                                              : "",
                                    );
                                }}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                            >
                                <option value="ai_agent">AI Agent / LLM Model</option>
                                <option value="api_token">API / MCP Token</option>
                                <option value="zone">Trust Zone</option>
                                <option value="device">Specific Linked Device</option>
                                <option value="user">Specific Person</option>
                                <option value="role">Household Role</option>
                                <option value="any">Any Source (Non-Admin)</option>
                            </select>

                            {pSubjectType !== "any" && (
                                <select
                                    required={
                                        pSubjectType === "device" ||
                                        pSubjectType === "user" ||
                                        pSubjectType === "role"
                                    }
                                    value={pSubjectId}
                                    onChange={(e) => setPSubjectId(e.target.value)}
                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                                >
                                    {pSubjectType === "ai_agent" &&
                                        AI_AGENT_SUBJECT_OPTIONS.map((o) => (
                                            <option key={o.id} value={o.id}>
                                                {o.label}
                                            </option>
                                        ))}
                                    {pSubjectType === "api_token" && (
                                        <>
                                            <option value="*">All API / MCP Tokens (*)</option>
                                            {tokens.map((t) => (
                                                <option key={t.id} value={t.id}>
                                                    {t.name} ({t.agent_type})
                                                </option>
                                            ))}
                                        </>
                                    )}
                                    {pSubjectType === "zone" &&
                                        SOURCE_ZONES.map((z) => (
                                            <option key={z.id} value={z.id}>
                                                {z.label} — {z.subtitle}
                                            </option>
                                        ))}
                                    {pSubjectType === "device" && (
                                        <>
                                            <option value="">Choose device…</option>
                                            {devices.map((d) => (
                                                <option key={d.id} value={d.id}>
                                                    {d.device_name} ({d.user_label})
                                                </option>
                                            ))}
                                        </>
                                    )}
                                    {pSubjectType === "user" && (
                                        <>
                                            <option value="">Choose person…</option>
                                            {users.map((u) => (
                                                <option key={u.id} value={u.id}>
                                                    {u.display_name || u.username}
                                                </option>
                                            ))}
                                        </>
                                    )}
                                    {pSubjectType === "role" && (
                                        <>
                                            <option value="">Choose role…</option>
                                            {roles.map((r) => (
                                                <option key={r.id} value={r.id}>
                                                    {r.name}
                                                </option>
                                            ))}
                                        </>
                                    )}
                                </select>
                            )}
                        </div>

                        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 p-3">
                            <div className="text-[11px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                Destination (Target)
                            </div>
                            <select
                                value={pTargetType}
                                onChange={(e) => {
                                    const next = e.target.value as PolicyTargetType;
                                    setPTargetType(next);
                                    setPTargetId(
                                        next === "ai_risk"
                                            ? "guarded_high_impact"
                                            : next === "resource_kind"
                                              ? "camera"
                                              : "*",
                                    );
                                }}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                            >
                                <option value="ai_tool">AI Tool (Exact or Wildcard)</option>
                                <option value="ai_risk">AI Risk Tier</option>
                                <option value="service">Self-Hosted Service (SSO)</option>
                                <option value="resource">Specific Smart Device</option>
                                <option value="resource_kind">Device Category</option>
                                <option value="space">Room / Space Zone</option>
                                <option value="command">Hardware Command Prefix</option>
                                <option value="automation">Automation Rule</option>
                                <option value="all">Everything (*)</option>
                            </select>

                            {pTargetType !== "all" && (
                                <>
                                    {pTargetType === "ai_tool" ? (
                                        <select
                                            value={pTargetId}
                                            onChange={(e) => setPTargetId(e.target.value)}
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                                        >
                                            {AI_TOOL_CATALOG.map((t) => (
                                                <option key={t.id} value={t.id}>
                                                    {t.label}
                                                </option>
                                            ))}
                                        </select>
                                    ) : pTargetType === "ai_risk" ? (
                                        <select
                                            value={pTargetId}
                                            onChange={(e) => setPTargetId(e.target.value)}
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                                        >
                                            <option value="guarded_high_impact">
                                                Guarded High-Impact (Automations / Push / Passes)
                                            </option>
                                            <option value="safe_reversible_mutation">
                                                Safe Reversible Mutations (Lights / Climate / Hatch)
                                            </option>
                                            <option value="read_only">Read-Only Observations</option>
                                            <option value="*">All Risk Tiers (*)</option>
                                        </select>
                                    ) : pTargetType === "service" ? (
                                        <select
                                            value={pTargetId}
                                            onChange={(e) => setPTargetId(e.target.value)}
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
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
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                                        >
                                            <option value="*">All Smart Devices (*)</option>
                                            {resources.map((r) => (
                                                <option key={r.id} value={r.id}>
                                                    {r.name} ({r.kind})
                                                </option>
                                            ))}
                                        </select>
                                    ) : pTargetType === "space" ? (
                                        <select
                                            value={pTargetId}
                                            onChange={(e) => setPTargetId(e.target.value)}
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                                        >
                                            <option value="*">All Rooms / Spaces (*)</option>
                                            {spaces.map((s) => (
                                                <option key={s.id} value={s.id}>
                                                    {s.name} ({s.kind})
                                                </option>
                                            ))}
                                        </select>
                                    ) : pTargetType === "automation" ? (
                                        <select
                                            value={pTargetId}
                                            onChange={(e) => setPTargetId(e.target.value)}
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                                        >
                                            <option value="*">All Automations (*)</option>
                                            {automations.map((a) => (
                                                <option key={a.id} value={a.id}>
                                                    {a.name}
                                                </option>
                                            ))}
                                        </select>
                                    ) : pTargetType === "resource_kind" ? (
                                        <select
                                            value={pTargetId}
                                            onChange={(e) => setPTargetId(e.target.value)}
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
                                        >
                                            <option value="camera">Cameras</option>
                                            <option value="doorbell">Doorbells</option>
                                            <option value="light">Lights</option>
                                            <option value="light_group">Light Rooms</option>
                                            <option value="thermostat">Thermostats</option>
                                            <option value="sensor">Room Sensors</option>
                                            <option value="appliance">Appliances &amp; Hatch</option>
                                            <option value="outlet">Plugs &amp; Outlets</option>
                                            <option value="network_device">Network Devices</option>
                                        </select>
                                    ) : (
                                        <input
                                            value={pTargetId}
                                            onChange={(e) => setPTargetId(e.target.value)}
                                            placeholder="e.g. light.* or climate.set_target_temperature"
                                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12.5px] text-[var(--text-primary)]"
                                        />
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                    {/* Actions Pills */}
                    <div className="space-y-1.5">
                        <div className="text-[11.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            Allowed / Matched Actions
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {[
                                { id: "*", label: "All (*)" },
                                { id: "view", label: "View / Read" },
                                { id: "control", label: "Control / Mutate" },
                                { id: "access", label: "SSO Service Access" },
                            ].map((opt) => {
                                const active = pActions.includes(opt.id);
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => toggleActionChoice(opt.id)}
                                        className={`cursor-pointer rounded-full border px-3 py-1 text-[11.5px] font-semibold transition ${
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

                    {/* Advanced Firewall Conditions */}
                    <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/35 p-3.5">
                        <div className="text-[11px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                            Conditions, Schedule, AI Scope &amp; Logging
                        </div>

                        <div className="grid gap-2.5 sm:grid-cols-2">
                            <label className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2 text-[12px]">
                                <span>Home Wi-Fi / Tailscale Only</span>
                                <IosSwitch
                                    size="sm"
                                    checked={pLanOnly}
                                    onChange={setPLanOnly}
                                    ariaLabel="LAN only"
                                />
                            </label>
                            <label className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2 text-[12px]">
                                <span>Require Approved Device</span>
                                <IosSwitch
                                    size="sm"
                                    checked={pRequireApproved}
                                    onChange={setPRequireApproved}
                                    ariaLabel="Require approved device"
                                />
                            </label>
                            <label className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2 text-[12px]">
                                <span>Audit Log on Match</span>
                                <IosSwitch
                                    size="sm"
                                    checked={pLogMatches}
                                    onChange={setPLogMatches}
                                    ariaLabel="Log rule matches"
                                />
                            </label>
                            <label className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2 text-[12px]">
                                <span>Dry-Run / Shadow Mode</span>
                                <IosSwitch
                                    size="sm"
                                    checked={pDryRun}
                                    onChange={setPDryRun}
                                    ariaLabel="Dry run monitor mode"
                                />
                            </label>
                            <label className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)]/70 px-3 py-2 text-[12px] sm:col-span-2">
                                <span>Protect Exterior / Porch Lights</span>
                                <IosSwitch
                                    size="sm"
                                    checked={pBlockExterior}
                                    onChange={setPBlockExterior}
                                    ariaLabel="Protect exterior lights"
                                />
                            </label>
                        </div>

                        {/* Optional AI Provider Scoping */}
                        {(pSubjectType === "ai_agent" || pSubjectType === "zone") && (
                            <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                    Restrict to Specific AI Providers (optional)
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {AI_PROVIDER_FILTER_PILLS.map((prov) => {
                                        const active = pAiProviders.includes(prov.id);
                                        return (
                                            <button
                                                key={prov.id}
                                                type="button"
                                                onClick={() =>
                                                    setPAiProviders((prev) =>
                                                        prev.includes(prov.id)
                                                            ? prev.filter((x) => x !== prov.id)
                                                            : [...prev, prov.id],
                                                    )
                                                }
                                                className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                                                    active
                                                        ? "border-violet-400 bg-violet-500/20 text-violet-300"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {prov.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Schedule + Rate Limit + TTL */}
                        <div className="grid gap-2.5 sm:grid-cols-4">
                            <label className="space-y-1 text-[11px]">
                                <span className="text-[var(--text-muted)]">Schedule Start</span>
                                <input
                                    value={pTimeStart}
                                    onChange={(e) => setPTimeStart(e.target.value)}
                                    placeholder="22:00"
                                    className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px]"
                                />
                            </label>
                            <label className="space-y-1 text-[11px]">
                                <span className="text-[var(--text-muted)]">Schedule End</span>
                                <input
                                    value={pTimeEnd}
                                    onChange={(e) => setPTimeEnd(e.target.value)}
                                    placeholder="06:00"
                                    className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px]"
                                />
                            </label>
                            <label className="space-y-1 text-[11px]">
                                <span className="text-[var(--text-muted)]">Rate Limit / Hr</span>
                                <input
                                    type="number"
                                    min={1}
                                    max={5000}
                                    value={pMaxCallsHr}
                                    onChange={(e) => setPMaxCallsHr(e.target.value)}
                                    placeholder="Unlimited"
                                    className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[12px]"
                                />
                            </label>
                            <label className="space-y-1 text-[11px]">
                                <span className="text-[var(--text-muted)]">Auto-Expire</span>
                                <select
                                    value={pExpiresHours}
                                    onChange={(e) => setPExpiresHours(e.target.value)}
                                    className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[12px]"
                                >
                                    <option value="">Permanent</option>
                                    <option value="1">1 Hour</option>
                                    <option value="24">24 Hours</option>
                                    <option value="168">7 Days</option>
                                    <option value="720">30 Days</option>
                                </select>
                            </label>
                        </div>

                        {/* Day-of-Week Selector */}
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="mr-1 text-[11px] text-[var(--text-muted)]">Days:</span>
                            {WEEKDAY_PILLS.map((d) => {
                                const selected = pDays.includes(d.day);
                                return (
                                    <button
                                        key={d.day}
                                        type="button"
                                        onClick={() =>
                                            setPDays((prev) =>
                                                prev.includes(d.day)
                                                    ? prev.filter((x) => x !== d.day)
                                                    : [...prev, d.day].sort((a, b) => a - b),
                                            )
                                        }
                                        className={`h-7 w-8 cursor-pointer rounded-lg border text-[11px] font-semibold transition ${
                                            selected
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                                        }`}
                                    >
                                        {d.short}
                                    </button>
                                );
                            })}
                        </div>

                        <label className="block space-y-1 text-[11px]">
                            <span className="text-[var(--text-muted)]">
                                Allowed Source IPs / CIDRs (optional)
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
                            placeholder="e.g. Kelsie's iPhone or Wall iPad"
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
                                Trust Duration (days)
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
                description={`Drop this into your nginx vhost for any *.${parentDomain} service.`}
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
                                Copy Config
                            </Button>
                        </div>
                    </div>
                )}
            </ModalDialog>
        </div>
    );
}
