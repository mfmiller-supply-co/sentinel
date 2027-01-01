import { memo, useMemo, useState } from "react";
import { Activity, AlertCircle, Check, ChevronRight, Clock, Copy, ShieldAlert, Wrench } from "lucide-react";
import type { AiChatMessage, AiToolTrace } from "../api/client";
import { extractToolErrorMessage, isPendingApprovalTrace, isRealToolError } from "./AssistantApprovalTray";
import { HapticTapButton } from "./ui";

const META_TOOLS = new Set([
    "memory_modules",
    "knowledge_recall",
    "guardrail_audit",
    "task_loop_summary",
    "thinking_summary",
]);

export interface TurnStepPoint {
    tool: string;
    label: string;
    durationMs: number;
    status: "ok" | "pending" | "error";
    summary: string | null;
    errorMessage: string | null;
    result?: Record<string, unknown> | null;
}

export interface TurnActivityPoint {
    turnNumber: number;
    messageId: string;
    promptSnippet: string;
    thinkingMs: number;
    toolMs: number;
    totalMs: number;
    estTokens: number;
    ragHits: number;
    steps: TurnStepPoint[];
    errorCount: number;
    pendingCount: number;
    verdict: string | null;
}

function prettyToolName(tool: string): string {
    return tool.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function formatMsShort(ms: number): string {
    if (ms >= 1000) {
        const secs = ms / 1000;
        return secs >= 10 ? `${Math.round(secs)}s` : `${secs.toFixed(1)}s`;
    }
    return `${Math.max(1, Math.round(ms))}ms`;
}

function stripPromptNoise(raw: string): string {
    return raw
        .replace(/^\[Page context:[^\]]+\]\s*/i, "")
        .replace(/\[\[upload:[a-z]+\|[^|\]]+\|[^\]]+\]\]\s*/g, "")
        .trim();
}

export function extractTurnSteps(traces: AiToolTrace[] | undefined): TurnStepPoint[] {
    if (!traces || traces.length === 0) return [];
    const steps: TurnStepPoint[] = [];
    for (const tr of traces) {
        if (META_TOOLS.has(tr.tool)) continue;
        const isErr = isRealToolError(tr);
        const isPending = isPendingApprovalTrace(tr);
        steps.push({
            tool: tr.tool,
            label: prettyToolName(tr.tool),
            durationMs: typeof tr.duration_ms === "number" ? tr.duration_ms : 0,
            status: isErr ? "error" : isPending ? "pending" : "ok",
            summary: typeof tr.summary === "string" && tr.summary.trim() ? tr.summary.trim() : null,
            errorMessage: isErr ? extractToolErrorMessage(tr) : null,
            result: tr.result && typeof tr.result === "object" ? tr.result : null,
        });
    }
    return steps;
}

export function buildTurnActivitySeries(messages: AiChatMessage[]): TurnActivityPoint[] {
    const out: TurnActivityPoint[] = [];
    let lastUserPrompt = "";
    let lastUserTokens = 0;

    for (const msg of messages) {
        if (msg.role === "user") {
            const clean = stripPromptNoise(msg.content ?? "");
            lastUserPrompt = clean;
            lastUserTokens = Math.max(4, Math.ceil(clean.length / 4));
            continue;
        }
        if (msg.role !== "assistant") continue;

        const traces = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        let thinkingMs = 0;
        let ragHits = 0;
        let verdict: string | null = null;

        for (const tr of traces) {
            if (tr.tool === "thinking_summary") {
                const ms =
                    typeof tr.result?.thinking_ms === "number"
                        ? tr.result.thinking_ms
                        : typeof tr.duration_ms === "number"
                          ? tr.duration_ms
                          : 0;
                if (ms > thinkingMs) thinkingMs = ms;
            } else if (tr.tool === "knowledge_recall") {
                if (typeof tr.result?.count === "number") ragHits += tr.result.count;
            } else if (tr.tool === "guardrail_audit") {
                if (typeof tr.result?.verdict === "string") verdict = tr.result.verdict;
            }
        }

        const steps = extractTurnSteps(traces);
        const toolMs = steps.reduce((sum, s) => sum + s.durationMs, 0);
        const totalMs = Math.max(thinkingMs, toolMs);
        const replyTokens = Math.max(4, Math.ceil((msg.content?.length ?? 0) / 4));
        const errorCount = steps.filter((s) => s.status === "error").length;
        const pendingCount = steps.filter((s) => s.status === "pending").length;

        out.push({
            turnNumber: out.length + 1,
            messageId: msg.id,
            promptSnippet: lastUserPrompt || "Assistant reply",
            thinkingMs,
            toolMs,
            totalMs,
            estTokens: lastUserTokens + replyTokens,
            ragHits,
            steps,
            errorCount,
            pendingCount,
            verdict,
        });
    }

    return out;
}

/**
 * Compact proportional tool latency waterfall used both inside the Turn Activity Inspector
 * and inside an expanded `Thought for Xs >` bubble.
 */
export const TurnWaterfallList = memo(function TurnWaterfallList({
    steps,
    compact = false,
}: {
    steps: TurnStepPoint[];
    compact?: boolean;
}) {
    const [openIndex, setOpenIndex] = useState<number | null>(null);
    const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

    if (steps.length === 0) return null;
    const maxStepMs = Math.max(1, ...steps.map((s) => s.durationMs));

    const handleCopyPayload = (idx: number, step: TurnStepPoint) => {
        if (typeof navigator === "undefined" || !navigator.clipboard) return;
        const payload = JSON.stringify(
            {
                tool: step.tool,
                status: step.status,
                duration_ms: step.durationMs,
                summary: step.summary,
                error: step.errorMessage,
                result: step.result ?? null,
            },
            null,
            2,
        );
        void navigator.clipboard.writeText(payload).then(() => {
            setCopiedIndex(idx);
            window.setTimeout(() => setCopiedIndex((cur) => (cur === idx ? null : cur)), 1500);
        });
    };

    return (
        <div className="space-y-1.5">
            {steps.map((step, i) => {
                const widthPct =
                    step.durationMs > 0 ? Math.max(8, Math.round((step.durationMs / maxStepMs) * 100)) : 8;
                const barTone =
                    step.status === "error"
                        ? "bg-[var(--status-err)]"
                        : step.status === "pending"
                          ? "bg-[var(--status-warn)]"
                          : "bg-[var(--status-ok)]";
                const inspectable = Boolean(step.result || step.errorMessage || step.summary);
                const isOpen = openIndex === i;

                return (
                    <div key={`${step.tool}-${i}`} className="space-y-1">
                        <button
                            type="button"
                            disabled={!inspectable}
                            onClick={() => inspectable && setOpenIndex((cur) => (cur === i ? null : i))}
                            aria-expanded={inspectable ? isOpen : undefined}
                            className={`flex w-full items-center justify-between gap-2 text-left text-[11.5px] ${
                                inspectable
                                    ? "cursor-pointer hover:text-[var(--text-primary)]"
                                    : "cursor-default"
                            }`}
                        >
                            <span className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
                                {step.status === "error" ? (
                                    <AlertCircle className="h-3 w-3 shrink-0 text-[var(--status-err)]" />
                                ) : step.status === "pending" ? (
                                    <ShieldAlert className="h-3 w-3 shrink-0 text-[var(--status-warn)]" />
                                ) : (
                                    <Check className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                                )}
                                <span className="truncate font-medium text-[var(--text-primary)]">
                                    {step.label}
                                </span>
                                {inspectable && (
                                    <ChevronRight
                                        className={`h-3 w-3 shrink-0 text-[var(--text-muted)]/70 transition-transform duration-150 ${
                                            isOpen ? "rotate-90" : ""
                                        }`}
                                    />
                                )}
                            </span>
                            {step.durationMs > 0 && (
                                <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                    {formatMsShort(step.durationMs)}
                                </span>
                            )}
                        </button>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                            <div
                                className={`h-full rounded-full ${barTone} transition-all duration-300`}
                                style={{ width: `${widthPct}%` }}
                            />
                        </div>
                        {step.errorMessage ? (
                            <p className="text-[11px] leading-snug text-[var(--status-err)]">
                                {step.errorMessage}
                            </p>
                        ) : !compact && step.summary && !isOpen ? (
                            <p className="line-clamp-1 text-[10.5px] text-[var(--text-muted)]">
                                {step.summary}
                            </p>
                        ) : null}
                        {inspectable && isOpen && (
                            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/80 p-2 text-[11px]">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                        {step.tool}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => handleCopyPayload(i, step)}
                                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    >
                                        {copiedIndex === i ? (
                                            <>
                                                <Check className="h-2.5 w-2.5 text-[var(--status-ok)]" />
                                                <span className="text-[var(--status-ok)]">Copied</span>
                                            </>
                                        ) : (
                                            <>
                                                <Copy className="h-2.5 w-2.5" />
                                                <span>Copy JSON</span>
                                            </>
                                        )}
                                    </button>
                                </div>
                                {step.summary && (
                                    <p className="leading-snug text-[var(--text-secondary)]">
                                        {step.summary}
                                    </p>
                                )}
                                {step.result && (
                                    <pre className="max-h-36 overflow-auto rounded-lg bg-[var(--bg-terminal)] px-2 py-1.5 font-mono text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                                        {JSON.stringify(step.result, null, 2).slice(0, 1400)}
                                    </pre>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
});

type ActivityMetric = "latency" | "tools" | "tokens";

export function TurnActivityGraph({ messages }: { messages: AiChatMessage[] }) {
    const turns = useMemo(() => buildTurnActivitySeries(messages), [messages]);
    const [metric, setMetric] = useState<ActivityMetric>("latency");
    const [selectedTurnNum, setSelectedTurnNum] = useState<number | null>(null);

    if (turns.length === 0) {
        return (
            <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 p-3 text-center text-[11.5px] text-[var(--text-muted)]">
                Send a message to see live turn latency, tool execution, and token activity.
            </div>
        );
    }

    const activeTurn = turns.find((t) => t.turnNumber === selectedTurnNum) ?? turns[turns.length - 1]!;

    const valueOf = (t: TurnActivityPoint): number => {
        if (metric === "latency") return Math.max(t.totalMs, 1);
        if (metric === "tools") return t.steps.length;
        return t.estTokens;
    };

    const maxVal = Math.max(1, ...turns.map(valueOf));
    const maxLabel =
        metric === "latency"
            ? formatMsShort(maxVal)
            : metric === "tools"
              ? `${maxVal}`
              : `${maxVal >= 1000 ? `${(maxVal / 1000).toFixed(1)}k` : maxVal}`;

    const totalErrors = turns.reduce((acc, t) => acc + t.errorCount, 0);

    return (
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 p-2.5">
            {/* Header + Metric Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                    <Activity className="h-3 w-3 text-[var(--accent)]" />
                    <span>Turn Activity</span>
                    <span className="font-mono text-[10px] font-normal text-[var(--text-muted)]">
                        ({turns.length})
                    </span>
                </span>
                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[10px]">
                    {(
                        [
                            { id: "latency", label: "Speed" },
                            { id: "tools", label: "Tools" },
                            { id: "tokens", label: "Tokens" },
                        ] as const
                    ).map((tab) => (
                        <HapticTapButton
                            key={tab.id}
                            hapticStyle="light"
                            onClick={() => setMetric(tab.id)}
                            className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold transition ${
                                metric === tab.id
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {tab.label}
                        </HapticTapButton>
                    ))}
                </div>
            </div>

            {/* Interactive Bar Chart */}
            <div className="relative pt-1">
                <div className="pointer-events-none absolute inset-x-0 top-1 flex justify-between border-t border-dashed border-[var(--border-subtle)]/65 text-[9px] font-mono tabular-nums text-[var(--text-muted)]">
                    <span>{maxLabel}</span>
                    {totalErrors > 0 && (
                        <span className="text-[var(--status-err)]">
                            {totalErrors} {totalErrors === 1 ? "error" : "errors"}
                        </span>
                    )}
                </div>
                <div className="no-scrollbar flex h-[96px] items-end gap-1.5 overflow-x-auto pt-4 pb-0.5">
                    {turns.map((turn) => {
                        const raw = valueOf(turn);
                        const heightPct = raw > 0 ? Math.max(12, Math.round((raw / maxVal) * 100)) : 8;
                        const isSelected = turn.turnNumber === activeTurn.turnNumber;

                        // In Latency mode, visualize Tool portion vs Model Thinking portion inside the bar
                        const toolRatio =
                            metric === "latency" && turn.totalMs > 0
                                ? Math.min(100, Math.round((turn.toolMs / turn.totalMs) * 100))
                                : 0;

                        const barColor =
                            turn.errorCount > 0
                                ? "bg-[var(--status-err)]"
                                : turn.pendingCount > 0
                                  ? "bg-[var(--status-warn)]"
                                  : isSelected
                                    ? "bg-[var(--accent)]"
                                    : "bg-[var(--accent)]/55 hover:bg-[var(--accent)]/80";

                        return (
                            <HapticTapButton
                                key={turn.messageId}
                                scrollSafe
                                hapticStyle="light"
                                onClick={() => setSelectedTurnNum(turn.turnNumber)}
                                ariaLabel={`Inspect turn ${turn.turnNumber}`}
                                className={`group flex min-w-[26px] flex-1 cursor-pointer flex-col items-center gap-1 rounded-lg px-0.5 py-0.5 transition ${
                                    isSelected ? "bg-[var(--accent-soft)]/45" : ""
                                }`}
                            >
                                <div className="flex h-[58px] w-full max-w-[24px] items-end justify-center">
                                    <div
                                        className={`relative flex w-full flex-col justify-end overflow-hidden rounded-t-md transition-all duration-200 ${barColor}`}
                                        style={{ height: `${heightPct}%` }}
                                    >
                                        {metric === "latency" && toolRatio > 0 && turn.errorCount === 0 && (
                                            <div
                                                className="w-full bg-[var(--status-ok)]"
                                                style={{ height: `${Math.max(12, toolRatio)}%` }}
                                            />
                                        )}
                                    </div>
                                </div>
                                <span
                                    className={`font-mono text-[9.5px] tabular-nums ${
                                        isSelected
                                            ? "font-bold text-[var(--accent)]"
                                            : "text-[var(--text-muted)]"
                                    }`}
                                >
                                    T{turn.turnNumber}
                                </span>
                            </HapticTapButton>
                        );
                    })}
                </div>
                {metric === "latency" && (
                    <div className="mt-1 flex items-center gap-3 text-[9.5px] text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1">
                            <span className="h-2 w-2 rounded-xs bg-[var(--accent)]" />
                            Thinking
                        </span>
                        <span className="inline-flex items-center gap-1">
                            <span className="h-2 w-2 rounded-xs bg-[var(--status-ok)]" />
                            Tools
                        </span>
                        {totalErrors > 0 && (
                            <span className="inline-flex items-center gap-1">
                                <span className="h-2 w-2 rounded-xs bg-[var(--status-err)]" />
                                Error
                            </span>
                        )}
                    </div>
                )}
            </div>

            {/* Selected Turn Inspector */}
            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)] p-2.5">
                <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent)]">
                                T{activeTurn.turnNumber}
                            </span>
                            <span className="truncate">{activeTurn.promptSnippet}</span>
                        </div>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1">
                        <Clock className="h-2.5 w-2.5 text-[var(--accent)]" />
                        {activeTurn.totalMs > 0 ? formatMsShort(activeTurn.totalMs) : "instant"}
                    </span>
                    <span className="inline-flex items-center gap-1">
                        <Wrench className="h-2.5 w-2.5 text-[var(--accent)]" />
                        {activeTurn.steps.length} {activeTurn.steps.length === 1 ? "tool" : "tools"}
                    </span>
                    <span>~{activeTurn.estTokens} tok</span>
                    {activeTurn.ragHits > 0 && (
                        <span className="text-[var(--status-ok)]">{activeTurn.ragHits} RAG hits</span>
                    )}
                </div>
                {activeTurn.steps.length > 0 ? (
                    <div className="border-t border-[var(--border-subtle)]/60 pt-2">
                        <TurnWaterfallList steps={activeTurn.steps} />
                    </div>
                ) : (
                    <p className="border-t border-[var(--border-subtle)]/60 pt-1.5 text-[11px] text-[var(--text-muted)]">
                        Direct response — no tool calls needed.
                    </p>
                )}
            </div>
        </div>
    );
}
