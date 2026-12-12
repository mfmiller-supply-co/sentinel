import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { Activity, BellRing, Bot, Layers, Plus, QrCode, Shield, ShieldAlert, Smartphone } from "lucide-react";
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
import {
    classifyPolicyDestZone,
    classifyPolicySourceZone,
    type DestZoneId,
    type SourceZoneId,
} from "./firewallCatalog";
import { FirewallApprovalsAndFlows } from "./FirewallApprovalsAndFlows";
import { FirewallDevicesTab } from "./firewall/FirewallDevicesTab";
import {
    FirewallPolicyRow,
    deriveParentDomain,
    type FirewallTab,
    type PolicyLookupMaps,
} from "./firewall/firewallHelpers";
import { FirewallMatrixTab } from "./firewall/FirewallMatrixTab";
import { FirewallModals } from "./firewall/FirewallModals";
import { FirewallAiTab, FirewallPoliciesTab } from "./firewall/FirewallPoliciesAndAiTabs";
import { FirewallSimulatorTab } from "./firewall/FirewallSimulatorTab";
import { Badge, Button } from "./ui";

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

    const policyLookupMaps = useMemo<PolicyLookupMaps>(
        () => ({
            userMap,
            roleMap,
            roleNameMap,
            deviceMap,
            tokenMap,
            spaceMap,
            resourceMap,
            resourceKindMap,
            appMap,
            automationMap,
        }),
        [
            appMap,
            automationMap,
            deviceMap,
            resourceKindMap,
            resourceMap,
            roleMap,
            roleNameMap,
            spaceMap,
            tokenMap,
            userMap,
        ],
    );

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

    const handleSavePolicy = (e: FormEvent) => {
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

    const renderPolicyRow = (pol: AccessPolicyRecord, idx: number, total: number) => (
        <FirewallPolicyRow
            key={pol.id}
            pol={pol}
            idx={idx}
            total={total}
            maps={policyLookupMaps}
            onToggle={(id, enabled) => updatePolicyMut.mutate({ id, body: { enabled } })}
            onPriorityChange={(id, priority) => updatePolicyMut.mutate({ id, body: { priority } })}
            onDuplicate={duplicatePolicy}
            onEdit={openEditPolicy}
            onDelete={(id) => deletePolicyMut.mutate(id)}
        />
    );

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
                        <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-[var(--text-primary)]">
                            {activePoliciesCount}
                        </div>
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab("ai")}
                        className="cursor-pointer rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 p-2.5 text-left transition hover:border-[var(--accent)]/55"
                    >
                        <div className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            AI Policies
                        </div>
                        <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-[var(--accent)]">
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
                            className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${
                                pendingRequests.length + pendingActionApprovalsCount > 0
                                    ? "text-[var(--status-warn)]"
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
                        <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-[var(--status-ok)]">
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
                        <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-[var(--text-primary)]">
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
                                className={`inline-flex min-h-[44px] sm:min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[12.5px] font-semibold whitespace-nowrap transition ${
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
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] px-4 py-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--status-warn)]">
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
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-4 py-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--status-warn)]">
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
                <FirewallMatrixTab
                    zoneMatrix={zoneMatrix}
                    selectedPair={selectedPair}
                    onSelectPair={setSelectedPair}
                    mobileSourceZone={mobileSourceZone}
                    onMobileSourceZoneChange={setMobileSourceZone}
                    selectedPairPolicies={selectedPairPolicies}
                    onOpenNewPolicy={openNewPolicy}
                    renderPolicyRow={renderPolicyRow}
                />
            )}

            {/* ── TAB 2: FULL POLICY RULE TABLE ──────────────────────────────────── */}
            {activeTab === "policies" && (
                <FirewallPoliciesTab
                    policiesCount={policies.length}
                    filteredPolicies={filteredPolicies}
                    ruleSearch={ruleSearch}
                    onRuleSearchChange={setRuleSearch}
                    effectFilter={effectFilter}
                    onEffectFilterChange={setEffectFilter}
                    onOpenNewPolicy={openNewPolicy}
                    renderPolicyRow={renderPolicyRow}
                />
            )}

            {/* ── TAB 3: AI & AGENTS FIREWALL + BUILT-IN GUARDRAILS ──────────────── */}
            {activeTab === "ai" && (
                <FirewallAiTab
                    aiPolicies={aiPolicies}
                    onOpenNewPolicy={openNewPolicy}
                    renderPolicyRow={renderPolicyRow}
                />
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
                <FirewallDevicesTab
                    pendingRequests={pendingRequests}
                    userMap={userMap}
                    isDecidingRequest={decideRequestMut.isPending}
                    onDecideRequest={(vars) => decideRequestMut.mutate(vars)}
                    devices={devices}
                    onUpdateDeviceTrust={(vars) => deviceTrustMut.mutate(vars)}
                    enrollments={enrollments}
                    origin={origin}
                    onShowQrEnroll={setActiveQrEnroll}
                    onRevokeEnroll={(id) => revokeEnrollMut.mutate(id)}
                    apps={apps}
                    matrix={matrix}
                    onOpenNewPolicy={openNewPolicy}
                    onOpenNginxSnippet={setNginxSnippetTarget}
                />
            )}

            {/* ── TAB 5: UNIFI LIVE PACKET / RULE TRACER ─────────────────────────── */}
            {activeTab === "simulator" && (
                <FirewallSimulatorTab
                    simActorMode={simActorMode}
                    onSelectActorMode={(mode) => {
                        setSimActorMode(mode);
                        setSimResult(null);
                        if (mode === "ai_agent") {
                            setSimTargetType("ai_tool");
                            setSimTargetId("analyze_camera_live");
                            setSimAction("view");
                        } else if (mode === "human") {
                            setSimTargetType("service");
                            setSimTargetId(apps[0]?.id ?? "");
                            setSimAction("access");
                        }
                    }}
                    simUserId={simUserId}
                    onUserIdChange={setSimUserId}
                    simDeviceId={simDeviceId}
                    onDeviceIdChange={setSimDeviceId}
                    simAiProvider={simAiProvider}
                    onAiProviderChange={setSimAiProvider}
                    simTokenId={simTokenId}
                    onTokenIdChange={setSimTokenId}
                    simTargetType={simTargetType}
                    onTargetTypeChange={setSimTargetType}
                    simTargetId={simTargetId}
                    onTargetIdChange={setSimTargetId}
                    simAction={simAction}
                    onActionChange={setSimAction}
                    simClientIp={simClientIp}
                    onClientIpChange={setSimClientIp}
                    simResult={simResult}
                    isSimulating={simulateMut.isPending}
                    onRunSimulation={() =>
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
                    users={users}
                    devices={devices}
                    tokens={tokens}
                    apps={apps}
                    resources={resources}
                />
            )}

            <FirewallModals
                policyModal={{
                    open: policyModalOpen,
                    onOpenChange: setPolicyModalOpen,
                    editingPolicy,
                    onSubmit: handleSavePolicy,
                    isSaving: createPolicyMut.isPending || updatePolicyMut.isPending,
                    pName,
                    onNameChange: setPName,
                    pPriority,
                    onPriorityChange: setPPriority,
                    pEffect,
                    onEffectChange: setPEffect,
                    pSubjectType,
                    onSubjectTypeChange: setPSubjectType,
                    pSubjectId,
                    onSubjectIdChange: setPSubjectId,
                    pTargetType,
                    onTargetTypeChange: setPTargetType,
                    pTargetId,
                    onTargetIdChange: setPTargetId,
                    pActions,
                    onToggleActionChoice: toggleActionChoice,
                    pLanOnly,
                    onLanOnlyChange: setPLanOnly,
                    pRequireApproved,
                    onRequireApprovedChange: setPRequireApproved,
                    pLogMatches,
                    onLogMatchesChange: setPLogMatches,
                    pDryRun,
                    onDryRunChange: setPDryRun,
                    pBlockExterior,
                    onBlockExteriorChange: setPBlockExterior,
                    pAiProviders,
                    onToggleAiProvider: (providerId) =>
                        setPAiProviders((prev) =>
                            prev.includes(providerId)
                                ? prev.filter((x) => x !== providerId)
                                : [...prev, providerId],
                        ),
                    pTimeStart,
                    onTimeStartChange: setPTimeStart,
                    pTimeEnd,
                    onTimeEndChange: setPTimeEnd,
                    pMaxCallsHr,
                    onMaxCallsHrChange: setPMaxCallsHr,
                    pExpiresHours,
                    onExpiresHoursChange: setPExpiresHours,
                    pDays,
                    onToggleDay: (day) =>
                        setPDays((prev) =>
                            prev.includes(day)
                                ? prev.filter((x) => x !== day)
                                : [...prev, day].sort((a, b) => a - b),
                        ),
                    pCidrs,
                    onCidrsChange: setPCidrs,
                    tokens,
                    devices,
                    users,
                    roles,
                    apps,
                    resources,
                    spaces,
                    automations,
                }}
                enrollModal={{
                    open: enrollModalOpen,
                    onOpenChange: setEnrollModalOpen,
                    eLabel,
                    onLabelChange: setELabel,
                    eUserId,
                    onUserIdChange: setEUserId,
                    eTrustDays,
                    onTrustDaysChange: setETrustDays,
                    eInviteHours,
                    onInviteHoursChange: setEInviteHours,
                    eAutoApprove,
                    onAutoApproveChange: setEAutoApprove,
                    eLanOnly,
                    onLanOnlyChange: setELanOnly,
                    isCreating: createEnrollMut.isPending,
                    onSubmit: (e) => {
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
                    },
                    users,
                }}
                qrModal={{
                    activeQrEnroll,
                    onClose: () => setActiveQrEnroll(null),
                    qrDataUrl,
                    origin,
                }}
                nginxModal={{
                    nginxSnippetTarget,
                    onClose: () => setNginxSnippetTarget(null),
                    parentDomain,
                }}
            />
        </div>
    );
}
