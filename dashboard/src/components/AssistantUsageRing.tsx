import { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    AlertTriangle,
    Brain,
    Cpu,
    Database,
    Layers,
    Loader2,
    MessageSquare,
    Minimize2,
    Sparkles,
    SquarePen,
    Wrench,
    X,
} from "lucide-react";
import type { AiChatMessage, AiConfigView } from "../api/client";
import { aiKnowledgeApi } from "../api/aiKnowledgeApi";
import { toast } from "../store/toastStore";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { dismissMobileKeyboard } from "../hooks/useVisualViewportKeyboard";
import { HapticTapButton } from "./ui";
import { TurnActivityGraph } from "./TurnActivityGraph";

export interface AssistantUsageRingProps {
    sessionId?: string | null;
    messages: AiChatMessage[];
    aiConfig?: AiConfigView | null;
    activeModelLabel: string;
    activeProvider?: string;
    activeModelId?: string;
    memoriesCount: number;
    pinnedModulesCount: number;
    onOpenBrain: () => void;
    onNewChat: () => void;
}

function estimateContextWindowTokens(provider?: string, modelId?: string): number {
    const p = (provider || "").toLowerCase();
    const m = (modelId || "").toLowerCase();
    if (p === "gemini" || m.includes("gemini")) return 1_000_000;
    if (p === "anthropic" || m.includes("claude")) return 200_000;
    if (p === "openai" || m.includes("gpt-4") || m.includes("o1") || m.includes("o3")) return 128_000;
    if (p === "ollama") return 32_768;
    return 32_000;
}

function formatCompactTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
    return String(n);
}

export function AssistantUsageRing({
    sessionId,
    messages,
    aiConfig,
    activeModelLabel,
    activeProvider,
    activeModelId,
    memoriesCount,
    pinnedModulesCount,
    onOpenBrain,
    onNewChat,
}: AssistantUsageRingProps) {
    const qc = useQueryClient();
    const [open, setOpen] = useState(false);

    const compactMut = useMutation({
        mutationFn: () => {
            if (!sessionId) throw new Error("No active session");
            return aiKnowledgeApi.compactSession(sessionId);
        },
        onSuccess: (res) => {
            void qc.invalidateQueries({ queryKey: ["ai-usage-rates"] });
            toast.ok(
                res.compacted_messages > 0
                    ? `Compacted ${res.compacted_messages} turns (~${formatCompactTokens(res.estimated_tokens_saved)} tokens saved)`
                    : res.summary,
            );
        },
        onError: () => toast.err("Could not compact conversation context"),
    });

    const handleClose = useCallback(() => {
        setOpen(false);
    }, []);

    const sheetSwipe = useSwipeToDismiss({
        onDismiss: handleClose,
        enabled: open,
        enableDetents: true,
        initialDetent: "medium",
        mediumPeekRatio: 0.22,
        mobileOnly: true,
    });

    const { data: vectorStats } = useQuery({
        queryKey: ["ai-knowledge-stats"],
        queryFn: () => aiKnowledgeApi.getStats(),
        staleTime: 30_000,
        retry: false,
    });

    const { data: liveUsage } = useQuery({
        queryKey: ["ai-usage-rates", messages.length],
        queryFn: () => aiKnowledgeApi.getUsage(),
        staleTime: 10_000,
        refetchInterval: open ? 8_000 : false,
        retry: false,
    });

    const { data: personaData } = useQuery({
        queryKey: ["ai-actor-persona"],
        queryFn: () => aiKnowledgeApi.getPersona(),
        staleTime: 30_000,
        retry: false,
    });

    const personaMut = useMutation({
        mutationFn: (persona: "operator" | "household") => aiKnowledgeApi.setPersona(persona),
        onSuccess: (next) => {
            qc.setQueryData(["ai-actor-persona"], next);
            void qc.invalidateQueries({ queryKey: ["ai-prompt-preview"] });
        },
    });

    const { data: promptPreview } = useQuery({
        queryKey: ["ai-prompt-preview", "usage-ring"],
        queryFn: () => aiKnowledgeApi.getPromptPreview(),
        enabled: open,
        staleTime: 30_000,
        retry: false,
    });

    const metrics = useMemo(() => {
        const windowLimit = estimateContextWindowTokens(
            activeProvider ?? aiConfig?.provider,
            activeModelId ?? aiConfig?.chat_model,
        );
        // Conversation messages sent to LLM (latest 16 verbatim + rolling summary if >18)
        const recentWindow = messages.slice(-16);
        const historyTokens = recentWindow.reduce(
            (sum, m) => sum + Math.max(4, Math.ceil((m.content?.length ?? 0) / 4)),
            0,
        );
        const isCompacted = messages.length >= 18;
        const summaryTokens = isCompacted ? 220 : 0;

        // Prefer real server-reported prompt tokens from Gemini/LLM when available
        const systemTokens =
            promptPreview?.total_tokens ?? 2_100 + memoriesCount * 22 + pinnedModulesCount * 320;
        const toolSchemaTokens = 2_400;
        const estimatedUsed = systemTokens + toolSchemaTokens + historyTokens + summaryTokens;
        const usedTokens =
            liveUsage && liveUsage.last_prompt_tokens > 0
                ? Math.max(liveUsage.last_prompt_tokens, historyTokens + systemTokens)
                : estimatedUsed;
        const pct = Math.min(100, (usedTokens / windowLimit) * 100);

        // Session tool & timing stats
        let toolCalls = 0;
        let recallHits = 0;
        let totalThinkingMs = 0;
        let timedTurns = 0;

        const metaSkip = new Set([
            "memory_modules",
            "knowledge_recall",
            "guardrail_audit",
            "task_loop_summary",
            "thinking_summary",
        ]);

        for (const m of messages) {
            if (m.role !== "assistant" || !Array.isArray(m.tool_calls)) continue;
            for (const tr of m.tool_calls) {
                if (tr.tool === "thinking_summary") {
                    const ms =
                        typeof tr.result?.thinking_ms === "number"
                            ? tr.result.thinking_ms
                            : typeof tr.duration_ms === "number"
                              ? tr.duration_ms
                              : 0;
                    if (ms > 0) {
                        totalThinkingMs += ms;
                        timedTurns += 1;
                    }
                } else if (tr.tool === "knowledge_recall") {
                    if (typeof tr.result?.count === "number") {
                        recallHits += tr.result.count;
                    }
                } else if (!metaSkip.has(tr.tool)) {
                    toolCalls += 1;
                }
            }
        }

        const avgSecs = timedTurns > 0 ? totalThinkingMs / timedTurns / 1000 : null;
        return {
            windowLimit,
            usedTokens,
            systemTokens,
            toolSchemaTokens,
            historyTokens,
            summaryTokens,
            isCompacted,
            pct,
            toolCalls,
            recallHits,
            avgSecs,
            turnCount: messages.filter((m) => m.role === "user").length,
        };
    }, [
        messages,
        aiConfig,
        activeProvider,
        activeModelId,
        memoriesCount,
        pinnedModulesCount,
        promptPreview,
        liveUsage,
    ]);

    // SVG circular progress ring geometry (radius 8, circumference ~50.265)
    const radius = 8;
    const circumference = 2 * Math.PI * radius;
    // Keep a subtle visible arc (at least 4%) so the ring feels alive even on a brand-new chat
    const visualPct = Math.max(4, Math.min(100, metrics.pct));
    const dashOffset = circumference - (visualPct / 100) * circumference;

    const ringStroke =
        metrics.pct >= 85
            ? "stroke-[var(--status-err)]"
            : metrics.pct >= 65
              ? "stroke-[var(--status-warn)]"
              : "stroke-[var(--accent)]";

    const insightsContent = (closeAction: () => void) => (
        <div className="space-y-3">
            {/* Passkey-Aware Assistant Persona Switcher (Operator SRE vs Calm Household Mode) */}
            {personaData && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 px-2.5 py-2">
                    <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                            Assistant Persona
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-muted)]">
                            {personaData.persona === "household"
                                ? "Plain-English concierge (hides server internals)"
                                : "Full SRE & Home Architect diagnostics"}
                        </div>
                    </div>
                    <div className="inline-flex shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[10.5px]">
                        {(
                            [
                                { id: "operator", label: "Operator" },
                                { id: "household", label: "Household" },
                            ] as const
                        ).map((opt) => (
                            <HapticTapButton
                                key={opt.id}
                                hapticStyle="light"
                                disabled={personaMut.isPending}
                                onClick={() => personaMut.mutate(opt.id)}
                                className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold transition ${
                                    personaData.persona === opt.id
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.label}
                            </HapticTapButton>
                        ))}
                    </div>
                </div>
            )}

            {/* Context Window Bar */}
            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 p-2.5">
                <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        Context window
                    </span>
                    <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                        {formatCompactTokens(metrics.usedTokens)} / {formatCompactTokens(metrics.windowLimit)}
                        <span className="ml-1 text-[var(--text-muted)]">
                            ({metrics.pct < 1 ? "<1%" : `${metrics.pct.toFixed(1)}%`})
                        </span>
                    </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                    <div
                        className={`h-full rounded-full transition-all duration-300 ${
                            metrics.pct >= 85
                                ? "bg-[var(--status-err)]"
                                : metrics.pct >= 65
                                  ? "bg-[var(--status-warn)]"
                                  : "bg-[var(--accent)]"
                        }`}
                        style={{ width: `${Math.max(3, Math.min(100, metrics.pct))}%` }}
                    />
                </div>
                <div className="grid grid-cols-3 gap-1.5 pt-1 text-[10.5px]">
                    <div>
                        <div className="text-[var(--text-muted)]">Instructions</div>
                        <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            ~{formatCompactTokens(metrics.systemTokens)}
                        </div>
                    </div>
                    <div>
                        <div className="text-[var(--text-muted)]">Tools (64)</div>
                        <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            ~{formatCompactTokens(metrics.toolSchemaTokens)}
                        </div>
                    </div>
                    <div>
                        <div className="text-[var(--text-muted)]">Thread</div>
                        <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            ~{formatCompactTokens(metrics.historyTokens + metrics.summaryTokens)}
                        </div>
                    </div>
                </div>
            </div>

            {/* Interactive Turn Activity Graph (Speed / Tools / Tokens + Per-Turn Waterfall) */}
            <TurnActivityGraph messages={messages} />

            {/* Live Provider Rate Limits (Gemini RPM / TPM / RPD) */}
            {liveUsage && (
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                            <Activity className="h-3 w-3 text-[var(--accent)]" />
                            <span className="capitalize">{liveUsage.provider} API Rates</span>
                        </span>
                        {liveUsage.rate_limit_retries_today > 0 ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-[var(--status-warn)]">
                                <AlertTriangle className="h-3 w-3" />
                                {liveUsage.rate_limit_retries_today} retr
                                {liveUsage.rate_limit_retries_today === 1 ? "y" : "ies"}
                            </span>
                        ) : (
                            <span className="font-mono text-[10px] text-[var(--status-ok)]">Healthy</span>
                        )}
                    </div>

                    <div className="space-y-1.5">
                        {[
                            {
                                label: "RPM (60s)",
                                used: liveUsage.rpm_used,
                                limit: liveUsage.rpm_limit,
                                text: `${liveUsage.rpm_used} / ${liveUsage.rpm_limit}`,
                            },
                            {
                                label: "TPM (60s)",
                                used: liveUsage.tpm_used,
                                limit: liveUsage.tpm_limit,
                                text: `${formatCompactTokens(liveUsage.tpm_used)} / ${formatCompactTokens(liveUsage.tpm_limit)}`,
                            },
                            {
                                label: "Daily (RPD)",
                                used: liveUsage.rpd_used,
                                limit: liveUsage.rpd_limit,
                                text: `${liveUsage.rpd_used} / ${formatCompactTokens(liveUsage.rpd_limit)}`,
                            },
                        ].map((row) => {
                            const ratio = row.limit > 0 ? Math.min(100, (row.used / row.limit) * 100) : 0;
                            const barColor =
                                ratio >= 85
                                    ? "bg-[var(--status-err)]"
                                    : ratio >= 60
                                      ? "bg-[var(--status-warn)]"
                                      : "bg-[var(--accent)]";
                            return (
                                <div key={row.label} className="space-y-0.5">
                                    <div className="flex items-center justify-between text-[10.5px]">
                                        <span className="text-[var(--text-muted)]">{row.label}</span>
                                        <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                            {row.text}
                                        </span>
                                    </div>
                                    <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                        <div
                                            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                                            style={{
                                                width: `${row.used > 0 ? Math.max(4, ratio) : 0}%`,
                                            }}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-1.5 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                        <span>
                            Today: {formatCompactTokens(liveUsage.today_prompt_tokens)} in ·{" "}
                            {formatCompactTokens(liveUsage.today_output_tokens)} out
                        </span>
                        {liveUsage.today_cached_tokens > 0 && (
                            <span className="text-[var(--status-ok)]">
                                {formatCompactTokens(liveUsage.today_cached_tokens)} cached
                            </span>
                        )}
                    </div>
                </div>
            )}

            {/* Live Session & Knowledge Grid */}
            <div className="grid grid-cols-2 gap-1.5">
                <div className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)] px-2.5 py-2">
                    <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
                        <MessageSquare className="h-3 w-3 text-[var(--accent)]" />
                        <span>Turns</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[13px] font-bold tabular-nums text-[var(--text-primary)]">
                        {metrics.turnCount}
                        {metrics.isCompacted && (
                            <span className="ml-1 text-[10px] font-normal text-[var(--status-ok)]">
                                compacted
                            </span>
                        )}
                    </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)] px-2.5 py-2">
                    <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
                        <Wrench className="h-3 w-3 text-[var(--accent)]" />
                        <span>Actions</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[13px] font-bold tabular-nums text-[var(--text-primary)]">
                        {metrics.toolCalls}
                        {metrics.avgSecs !== null && (
                            <span className="ml-1.5 text-[10px] font-normal text-[var(--text-muted)]">
                                avg {metrics.avgSecs.toFixed(1)}s
                            </span>
                        )}
                    </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)] px-2.5 py-2">
                    <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
                        <Database className="h-3 w-3 text-[var(--accent)]" />
                        <span>Vector DB</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[13px] font-bold tabular-nums text-[var(--text-primary)]">
                        {vectorStats?.total_chunks ?? "—"}
                        {vectorStats?.embedding_dim ? (
                            <span className="ml-1 text-[10px] font-normal text-[var(--text-muted)]">
                                {vectorStats.embedding_dim}d
                            </span>
                        ) : null}
                    </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)] px-2.5 py-2">
                    <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
                        <Brain className="h-3 w-3 text-[var(--accent)]" />
                        <span>Memories</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[13px] font-bold tabular-nums text-[var(--text-primary)]">
                        {memoriesCount}
                        {metrics.recallHits > 0 && (
                            <span className="ml-1 text-[10px] font-normal text-[var(--text-muted)]">
                                · {metrics.recallHits} hit{metrics.recallHits === 1 ? "" : "s"}
                            </span>
                        )}
                    </div>
                </div>
            </div>

            {/* Caching & Prompt Layers Badge Strip */}
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2 py-0.5">
                    <Layers className="h-2.5 w-2.5 text-[var(--accent)]" />
                    <span>
                        Cache hits:{" "}
                        {(liveUsage?.semantic_cache_hits ?? 0) + (liveUsage?.embed_cache_hits ?? 0)}
                    </span>
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2 py-0.5">
                    <Cpu className="h-2.5 w-2.5 text-[var(--status-ok)]" />
                    <span>Adaptive Thinking</span>
                </span>
            </div>

            {/* Quick Actions */}
            <div className="space-y-1.5 border-t border-[var(--border-subtle)]/70 pt-2.5">
                {sessionId && messages.length >= 4 && (
                    <button
                        type="button"
                        disabled={compactMut.isPending}
                        onClick={() => compactMut.mutate()}
                        className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 text-[12px] font-semibold text-[var(--accent)] transition hover:border-[var(--accent)]/70 disabled:opacity-50 sm:h-8 sm:text-[11.5px]"
                    >
                        {compactMut.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <Minimize2 className="h-3.5 w-3.5" />
                        )}
                        <span>
                            {compactMut.isPending
                                ? "Compacting Context…"
                                : "Compact Older Turns Into Summary"}
                        </span>
                    </button>
                )}
                <div className="grid grid-cols-2 gap-1.5">
                    <button
                        type="button"
                        onClick={() => {
                            closeAction();
                            onOpenBrain();
                        }}
                        className="flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[12px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 sm:h-8 sm:text-[11.5px]"
                    >
                        <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Inspect Brain</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            closeAction();
                            onNewChat();
                        }}
                        className="flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[12px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 sm:h-8 sm:text-[11.5px]"
                    >
                        <SquarePen className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Fresh Thread</span>
                    </button>
                </div>
            </div>
        </div>
    );

    return (
        <div className="relative">
            <HapticTapButton
                hapticStyle="light"
                onClick={() => {
                    if (!open) dismissMobileKeyboard();
                    setOpen((v) => !v);
                }}
                ariaExpanded={open}
                ariaLabel={`Context usage ${metrics.pct < 1 ? "<1" : Math.round(metrics.pct)}% — tap for insights`}
                title={`Context usage: ${formatCompactTokens(metrics.usedTokens)} / ${formatCompactTokens(metrics.windowLimit)} tokens`}
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2 text-[11px] font-medium transition active:scale-95 ${
                    open
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
            >
                <svg className="h-[19px] w-[19px] -rotate-90" viewBox="0 0 20 20" aria-hidden="true">
                    <circle
                        cx="10"
                        cy="10"
                        r={radius}
                        fill="none"
                        strokeWidth="2.2"
                        className="stroke-[var(--border-strong)]/55"
                    />
                    <circle
                        cx="10"
                        cy="10"
                        r={radius}
                        fill="none"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeDasharray={circumference}
                        strokeDashoffset={dashOffset}
                        className={`${ringStroke} transition-[stroke-dashoffset] duration-300`}
                    />
                </svg>
                <span className="hidden font-mono text-[10.5px] tabular-nums sm:inline">
                    {metrics.pct < 1 ? "<1%" : `${Math.round(metrics.pct)}%`}
                </span>
            </HapticTapButton>

            {/* Desktop Popover (sm and above) */}
            {open && (
                <div className="hidden sm:block">
                    <div className="fixed inset-0 z-40" onClick={handleClose} />
                    <div className="sentinel-elevated-panel absolute right-0 bottom-full z-50 mb-2.5 max-h-[82dvh] w-[23.5rem] space-y-3 overflow-y-auto rounded-2xl border border-[var(--border-subtle)] p-3.5 shadow-2xl">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <Sparkles className="h-3.5 w-3.5" />
                                </span>
                                <div>
                                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        Activity &amp; Usage
                                    </div>
                                    <div className="font-mono text-[10px] text-[var(--text-muted)]">
                                        {activeModelLabel} · temp 0.0 tools
                                    </div>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={handleClose}
                                aria-label="Close usage insights"
                                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                        {insightsContent(handleClose)}
                    </div>
                </div>
            )}

            {/* Mobile Native Glass Bottom Sheet Drawer (swipe-to-dismiss, portal to body so never clipped) */}
            {open &&
                typeof document !== "undefined" &&
                createPortal(
                    <div
                        className="fixed inset-0 z-[95] sm:hidden"
                        role="dialog"
                        aria-modal="true"
                        aria-label="Context and Usage"
                    >
                        <div
                            ref={sheetSwipe.overlayRef}
                            className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                            onClick={sheetSwipe.dismissAnimated}
                            aria-hidden="true"
                        />
                        <div
                            ref={sheetSwipe.sheetRef}
                            className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-10 flex max-h-[86dvh] flex-col rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]"
                        >
                            {/* Native Drag Handle & Header */}
                            <div
                                ref={sheetSwipe.handleRef}
                                style={{ touchAction: "none" }}
                                className="shrink-0 cursor-grab select-none active:cursor-grabbing"
                            >
                                <div className="flex justify-center pt-3 pb-2" aria-hidden="true">
                                    <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                                </div>
                                <div className="flex items-center justify-between gap-2 px-4 pb-3">
                                    <div className="flex items-center gap-2.5">
                                        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                            <Sparkles className="h-4 w-4" />
                                        </span>
                                        <div>
                                            <div className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                                Activity &amp; Usage
                                            </div>
                                            <div className="font-mono text-[11px] text-[var(--text-muted)]">
                                                {activeModelLabel} · temp 0.0 tools
                                            </div>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={sheetSwipe.dismissAnimated}
                                        aria-label="Close usage drawer"
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>

                            {/* Scrollable Insights Body */}
                            <div
                                ref={sheetSwipe.bodyRef}
                                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2"
                            >
                                {insightsContent(sheetSwipe.dismissAnimated)}
                            </div>
                        </div>
                    </div>,
                    document.body,
                )}
        </div>
    );
}
