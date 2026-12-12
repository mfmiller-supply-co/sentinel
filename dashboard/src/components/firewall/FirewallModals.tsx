import type { FormEvent } from "react";
import { Copy, QrCode } from "lucide-react";
import type {
    AccessPolicyRecord,
    AccessTokenSummary,
    AutomationDefinition,
    DeviceEnrollmentRecord,
    LauncherApp,
    LinkedDeviceSummary,
    PolicyEffect,
    PolicySubjectType,
    PolicyTargetType,
    Resource,
    RoleSummary,
    Space,
    UserAccountSummary,
} from "../../api/client";
import { toast } from "../../store/toastStore";
import {
    AI_AGENT_SUBJECT_OPTIONS,
    AI_PROVIDER_FILTER_PILLS,
    AI_TOOL_CATALOG,
    SOURCE_ZONES,
    WEEKDAY_PILLS,
} from "../firewallCatalog";
import { Button, IosSwitch, ModalDialog } from "../ui";
import { buildNginxForwardAuthSnippet } from "./firewallHelpers";

export interface PolicyModalProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    editingPolicy: AccessPolicyRecord | null;
    onSubmit: (e: FormEvent) => void;
    isSaving: boolean;
    pName: string;
    onNameChange: (v: string) => void;
    pPriority: string;
    onPriorityChange: (v: string) => void;
    pEffect: PolicyEffect;
    onEffectChange: (v: PolicyEffect) => void;
    pSubjectType: PolicySubjectType;
    onSubjectTypeChange: (v: PolicySubjectType) => void;
    pSubjectId: string;
    onSubjectIdChange: (v: string) => void;
    pTargetType: PolicyTargetType;
    onTargetTypeChange: (v: PolicyTargetType) => void;
    pTargetId: string;
    onTargetIdChange: (v: string) => void;
    pActions: string[];
    onToggleActionChoice: (act: string) => void;
    pLanOnly: boolean;
    onLanOnlyChange: (v: boolean) => void;
    pRequireApproved: boolean;
    onRequireApprovedChange: (v: boolean) => void;
    pLogMatches: boolean;
    onLogMatchesChange: (v: boolean) => void;
    pDryRun: boolean;
    onDryRunChange: (v: boolean) => void;
    pBlockExterior: boolean;
    onBlockExteriorChange: (v: boolean) => void;
    pAiProviders: string[];
    onToggleAiProvider: (providerId: string) => void;
    pTimeStart: string;
    onTimeStartChange: (v: string) => void;
    pTimeEnd: string;
    onTimeEndChange: (v: string) => void;
    pMaxCallsHr: string;
    onMaxCallsHrChange: (v: string) => void;
    pExpiresHours: string;
    onExpiresHoursChange: (v: string) => void;
    pDays: number[];
    onToggleDay: (day: number) => void;
    pCidrs: string;
    onCidrsChange: (v: string) => void;
    tokens: AccessTokenSummary[];
    devices: LinkedDeviceSummary[];
    users: UserAccountSummary[];
    roles: RoleSummary[];
    apps: LauncherApp[];
    resources: Resource[];
    spaces: Space[];
    automations: AutomationDefinition[];
}

export interface EnrollModalProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    eLabel: string;
    onLabelChange: (v: string) => void;
    eUserId: string;
    onUserIdChange: (v: string) => void;
    eTrustDays: string;
    onTrustDaysChange: (v: string) => void;
    eInviteHours: string;
    onInviteHoursChange: (v: string) => void;
    eAutoApprove: boolean;
    onAutoApproveChange: (v: boolean) => void;
    eLanOnly: boolean;
    onLanOnlyChange: (v: boolean) => void;
    isCreating: boolean;
    onSubmit: (e: FormEvent) => void;
    users: UserAccountSummary[];
}

export interface QrModalProps {
    activeQrEnroll: DeviceEnrollmentRecord | null;
    onClose: () => void;
    qrDataUrl: string;
    origin: string;
}

export interface NginxModalProps {
    nginxSnippetTarget: { id: string; name: string; url: string } | null;
    onClose: () => void;
    parentDomain: string;
}

export interface FirewallModalsProps {
    policyModal: PolicyModalProps;
    enrollModal: EnrollModalProps;
    qrModal: QrModalProps;
    nginxModal: NginxModalProps;
}

export function FirewallModals({ policyModal, enrollModal, qrModal, nginxModal }: FirewallModalsProps) {
    const {
        open: policyModalOpen,
        onOpenChange: setPolicyModalOpen,
        editingPolicy,
        onSubmit: handleSavePolicy,
        isSaving,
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
        onToggleActionChoice,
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
        onToggleAiProvider,
        pTimeStart,
        onTimeStartChange: setPTimeStart,
        pTimeEnd,
        onTimeEndChange: setPTimeEnd,
        pMaxCallsHr,
        onMaxCallsHrChange: setPMaxCallsHr,
        pExpiresHours,
        onExpiresHoursChange: setPExpiresHours,
        pDays,
        onToggleDay,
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
    } = policyModal;

    const {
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
        isCreating: isCreatingEnroll,
        onSubmit: handleCreateEnroll,
        users: enrollUsers,
    } = enrollModal;

    const { activeQrEnroll, onClose: onCloseQr, qrDataUrl, origin } = qrModal;
    const { nginxSnippetTarget, onClose: onCloseNginx, parentDomain } = nginxModal;

    return (
        <>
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
                                        activeCls:
                                            "border-[var(--status-ok)]/70 bg-[var(--status-ok-bg)] text-[var(--status-ok)]",
                                    },
                                    {
                                        id: "deny",
                                        label: "Block",
                                        sub: "Drop & reject",
                                        activeCls:
                                            "border-[var(--status-err)]/70 bg-[var(--status-err-bg)] text-[var(--status-err)]",
                                    },
                                    {
                                        id: "require_approval",
                                        label: "Approve",
                                        sub: "Require 1-tap OK",
                                        activeCls:
                                            "border-[var(--status-warn)]/70 bg-[var(--status-warn-bg)] text-[var(--status-warn)]",
                                    },
                                    {
                                        id: "audit",
                                        label: "Audit",
                                        sub: "Allow + Log event",
                                        activeCls:
                                            "border-[var(--status-info)]/70 bg-[var(--status-info-bg)] text-[var(--status-info)]",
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
                                        onClick={() => onToggleActionChoice(opt.id)}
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
                                                onClick={() => onToggleAiProvider(prov.id)}
                                                className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                                                    active
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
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
                                        onClick={() => onToggleDay(d.day)}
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
                        <Button type="submit" variant="primary" disabled={isSaving}>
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
                <form onSubmit={handleCreateEnroll} className="space-y-3.5">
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
                            {enrollUsers.map((u) => (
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
                        <Button type="submit" variant="primary" disabled={isCreatingEnroll}>
                            <QrCode className="h-3.5 w-3.5" />
                            Generate QR Code
                        </Button>
                    </div>
                </form>
            </ModalDialog>

            {/* Scannable Pairing QR Modal */}
            <ModalDialog
                open={activeQrEnroll !== null}
                onOpenChange={(open) => !open && onCloseQr()}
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
                            <Button variant="primary" onClick={onCloseQr}>
                                Done
                            </Button>
                        </div>
                    </div>
                )}
            </ModalDialog>

            {/* Nginx Forward-Auth SSO Config Modal */}
            <ModalDialog
                open={nginxSnippetTarget !== null}
                onOpenChange={(open) => !open && onCloseNginx()}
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
        </>
    );
}
