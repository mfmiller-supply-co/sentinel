import { AlertTriangle, Bot, CheckCircle2, KeyRound, Play, ShieldAlert, Smartphone } from "lucide-react";
import type {
    AccessTokenSummary,
    LauncherApp,
    LinkedDeviceSummary,
    PolicyDecision,
    PolicyTargetType,
    Resource,
    UserAccountSummary,
} from "../../api/client";
import { AI_TOOL_CATALOG } from "../firewallCatalog";
import { Badge, Button, Section } from "../ui";
import { effectBadgeTone, effectLabel } from "./firewallHelpers";

export interface FirewallSimulatorTabProps {
    simActorMode: "human" | "ai_agent" | "api_token";
    onSelectActorMode: (mode: "human" | "ai_agent" | "api_token") => void;
    simUserId: string;
    onUserIdChange: (id: string) => void;
    simDeviceId: string;
    onDeviceIdChange: (id: string) => void;
    simAiProvider: string;
    onAiProviderChange: (provider: string) => void;
    simTokenId: string;
    onTokenIdChange: (id: string) => void;
    simTargetType: PolicyTargetType;
    onTargetTypeChange: (targetType: PolicyTargetType) => void;
    simTargetId: string;
    onTargetIdChange: (id: string) => void;
    simAction: string;
    onActionChange: (action: string) => void;
    simClientIp: string;
    onClientIpChange: (ip: string) => void;
    simResult: PolicyDecision | null;
    isSimulating: boolean;
    onRunSimulation: () => void;
    users: UserAccountSummary[];
    devices: LinkedDeviceSummary[];
    tokens: AccessTokenSummary[];
    apps: LauncherApp[];
    resources: Resource[];
}

export function FirewallSimulatorTab({
    simActorMode,
    onSelectActorMode,
    simUserId,
    onUserIdChange,
    simDeviceId,
    onDeviceIdChange,
    simAiProvider,
    onAiProviderChange,
    simTokenId,
    onTokenIdChange,
    simTargetType,
    onTargetTypeChange,
    simTargetId,
    onTargetIdChange,
    simAction,
    onActionChange,
    simClientIp,
    onClientIpChange,
    simResult,
    isSimulating,
    onRunSimulation,
    users,
    devices,
    tokens,
    apps,
    resources,
}: FirewallSimulatorTabProps) {
    return (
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
                                onClick={() => onSelectActorMode(m.id)}
                                className={`inline-flex min-h-[44px] sm:min-h-0 sm:h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition ${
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
                            <span className="font-medium text-[var(--text-muted)]">AI Provider / Agent</span>
                            <select
                                value={simAiProvider}
                                onChange={(e) => onAiProviderChange(e.target.value)}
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
                                onChange={(e) => onTokenIdChange(e.target.value)}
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
                                    onChange={(e) => onUserIdChange(e.target.value)}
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
                                    onChange={(e) => onDeviceIdChange(e.target.value)}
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
                                onTargetTypeChange(e.target.value as PolicyTargetType);
                                onTargetIdChange("");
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
                                onChange={(e) => onTargetIdChange(e.target.value)}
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
                                onChange={(e) => onTargetIdChange(e.target.value)}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)]"
                            >
                                <option value="read_only">Read-Only</option>
                                <option value="safe_reversible_mutation">Safe Reversible</option>
                                <option value="guarded_high_impact">Guarded High-Impact</option>
                            </select>
                        ) : simTargetType === "service" ? (
                            <select
                                value={simTargetId}
                                onChange={(e) => onTargetIdChange(e.target.value)}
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
                                onChange={(e) => onTargetIdChange(e.target.value)}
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
                                onChange={(e) => onTargetIdChange(e.target.value)}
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
                                onChange={(e) => onActionChange(e.target.value)}
                                className="h-9 w-24 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)]"
                            >
                                <option value="view">view</option>
                                <option value="control">control</option>
                                <option value="access">access</option>
                            </select>
                            <input
                                value={simClientIp}
                                onChange={(e) => onClientIpChange(e.target.value)}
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
                            onClick={() => onClientIpChange("192.168.1.40")}
                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono hover:border-[var(--accent)]"
                        >
                            LAN (192.168.1.40)
                        </button>
                        <button
                            type="button"
                            onClick={() => onClientIpChange("100.80.12.5")}
                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono hover:border-[var(--accent)]"
                        >
                            Tailscale (100.80.x)
                        </button>
                        <button
                            type="button"
                            onClick={() => onClientIpChange("8.8.8.8")}
                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono hover:border-[var(--status-err)]"
                        >
                            External WAN (8.8.8.8)
                        </button>
                    </div>

                    <Button
                        variant="primary"
                        size="sm"
                        disabled={(simActorMode === "human" && !simUserId) || isSimulating}
                        onClick={onRunSimulation}
                    >
                        <Play className="h-3.5 w-3.5" />
                        Trace Policy Decision
                    </Button>
                </div>

                {simResult && (
                    <div
                        className={`rounded-2xl border p-4 ${
                            simResult.requires_approval
                                ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]"
                                : simResult.allowed
                                  ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)]"
                                  : "border-[var(--status-err)]/45 bg-[var(--status-err-bg)]"
                        }`}
                    >
                        <div className="flex flex-wrap items-center gap-2">
                            {simResult.requires_approval ? (
                                <ShieldAlert className="h-5 w-5 text-[var(--status-warn)]" />
                            ) : simResult.allowed ? (
                                <CheckCircle2 className="h-5 w-5 text-[var(--status-ok)]" />
                            ) : (
                                <AlertTriangle className="h-5 w-5 text-[var(--status-err)]" />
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
                            {simResult.dry_run_matched && <Badge tone="neutral">Shadow Rule Hit</Badge>}
                        </div>
                        <p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">{simResult.reason}</p>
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
    );
}
