import type { ReactNode } from "react";
import { Bot, Plus, Search, Shield, ShieldCheck, Sparkles } from "lucide-react";
import type { AccessPolicyRecord, CreatePolicyInput, PolicyEffect } from "../../api/client";
import { FIREWALL_BLUEPRINTS } from "../firewallCatalog";
import { Badge, Button, Section } from "../ui";

export interface FirewallPoliciesTabProps {
    policiesCount: number;
    filteredPolicies: AccessPolicyRecord[];
    ruleSearch: string;
    onRuleSearchChange: (value: string) => void;
    effectFilter: "all" | PolicyEffect | "ai";
    onEffectFilterChange: (value: "all" | PolicyEffect | "ai") => void;
    onOpenNewPolicy: (preset?: Partial<CreatePolicyInput>) => void;
    renderPolicyRow: (pol: AccessPolicyRecord, idx: number, total: number) => ReactNode;
}

export function FirewallPoliciesTab({
    policiesCount,
    filteredPolicies,
    ruleSearch,
    onRuleSearchChange,
    effectFilter,
    onEffectFilterChange,
    onOpenNewPolicy,
    renderPolicyRow,
}: FirewallPoliciesTabProps) {
    return (
        <Section
            title="Policy Rule Stack"
            subtitle="Evaluated top-to-bottom by priority (lower number runs first). First non-shadow match wins."
            actions={
                <Button size="sm" variant="primary" onClick={() => onOpenNewPolicy()}>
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
                            onChange={(e) => onRuleSearchChange(e.target.value)}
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
                                onClick={() => onEffectFilterChange(f.id)}
                                className={`min-h-[44px] sm:min-h-0 sm:h-8 shrink-0 cursor-pointer rounded-full border px-3 text-[11.5px] font-semibold transition ${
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
                            {policiesCount === 0
                                ? "No custom firewall policies yet"
                                : "No policies match your filter"}
                        </div>
                        <p className="mx-auto mt-1 max-w-md text-[12.5px] text-[var(--text-muted)]">
                            Add custom rules to lock down AI agents, require 1-tap approvals, restrict cameras
                            to LAN, or gate self-hosted services.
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
    );
}

export interface FirewallAiTabProps {
    aiPolicies: AccessPolicyRecord[];
    onOpenNewPolicy: (preset?: Partial<CreatePolicyInput>) => void;
    renderPolicyRow: (pol: AccessPolicyRecord, idx: number, total: number) => ReactNode;
}

export function FirewallAiTab({ aiPolicies, onOpenNewPolicy, renderPolicyRow }: FirewallAiTabProps) {
    return (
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
                            className="rounded-2xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)]/50 p-3.5"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <ShieldCheck className="h-4 w-4 text-[var(--status-ok)]" />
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
                            onOpenNewPolicy({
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
                        <div className="rounded-2xl border border-dashed border-[var(--accent)]/35 bg-[var(--accent-soft)]/35 p-5 text-center">
                            <Bot className="mx-auto h-6 w-6 text-[var(--accent)]" />
                            <div className="mt-1.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                                No custom AI firewall rules yet
                            </div>
                            <p className="mx-auto mt-1 max-w-md text-[12px] text-[var(--text-muted)]">
                                Pick a blueprint below to block Cloud LLMs from cameras, require approval for
                                thermostat changes, or rate-limit external MCP agents.
                            </p>
                        </div>
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45">
                            {aiPolicies.map((pol, idx) => renderPolicyRow(pol, idx, aiPolicies.length))}
                        </div>
                    )}

                    <div className="grid gap-2.5 pt-1 sm:grid-cols-2 lg:grid-cols-3">
                        {FIREWALL_BLUEPRINTS.filter((b) => b.category === "ai").map((bp) => (
                            <button
                                key={bp.id}
                                type="button"
                                onClick={() => onOpenNewPolicy(bp.preset)}
                                className="flex cursor-pointer flex-col justify-between gap-1.5 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 p-3 text-left transition hover:border-[var(--accent)]/60"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)]">
                                        <Sparkles className="h-3 w-3" />
                                        {bp.badge}
                                    </span>
                                    <Plus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                </div>
                                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                    {bp.title}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">{bp.subtitle}</div>
                            </button>
                        ))}
                    </div>
                </div>
            </Section>
        </div>
    );
}
