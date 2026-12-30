import { useEffect, useRef, useState, type ReactNode } from "react";
import { Brain, Check, ChevronDown, ChevronRight, Loader2, ShieldAlert, Wrench } from "lucide-react";
import type { AiToolTrace } from "../api/client";

const META_TOOLS = new Set([
    "memory_modules",
    "knowledge_recall",
    "guardrail_audit",
    "task_loop_summary",
    "thinking_summary",
]);

function humanizeToolName(tool: string): string {
    return tool.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function extractThinkingSummary(traces?: AiToolTrace[] | null): {
    thoughts: string[];
    thinkingMs: number | null;
    model: string | null;
} {
    if (!traces || traces.length === 0) {
        return { thoughts: [], thinkingMs: null, model: null };
    }
    const rec = traces.find((t) => t.tool === "thinking_summary");
    if (!rec) {
        return { thoughts: [], thinkingMs: null, model: null };
    }
    const res = rec.result ?? {};
    const rawThoughts = Array.isArray(res.thoughts)
        ? res.thoughts.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
    const ms =
        typeof res.thinking_ms === "number"
            ? res.thinking_ms
            : typeof rec.duration_ms === "number"
              ? rec.duration_ms
              : null;
    const model = typeof res.model === "string" && res.model.trim() ? res.model.trim() : null;
    return { thoughts: rawThoughts, thinkingMs: ms, model };
}

function formatSeconds(ms: number): string {
    const secs = Math.max(0.1, ms / 1000);
    return secs < 10 ? `${secs.toFixed(1)}s` : `${Math.round(secs)}s`;
}

interface AgentThoughtTimelineProps {
    /** Live streaming mode while the turn is still in progress. */
    isLive?: boolean;
    /** Whether reply tokens have started streaming (collapses the live panel neatly). */
    hasReplyStarted?: boolean;
    startedAtMs?: number;
    thinkingMs?: number | null;
    status?: string;
    thoughts: string[];
    activeTool?: { tool: string; label: string } | null;
    completedTraces?: AiToolTrace[];
}

export function AgentThoughtTimeline({
    isLive = false,
    hasReplyStarted = false,
    startedAtMs,
    thinkingMs = null,
    status,
    thoughts,
    activeTool = null,
    completedTraces = [],
}: AgentThoughtTimelineProps) {
    const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());

    const isActivelyThinking = isLive && !hasReplyStarted;

    // Smooth live elapsed counter while thinking or running tools
    useEffect(() => {
        if (!isActivelyThinking || !startedAtMs) return;
        const id = window.setInterval(() => {
            setNowMs(Date.now());
        }, 100);
        return () => window.clearInterval(id);
    }, [isActivelyThinking, startedAtMs]);

    const stepTraces = completedTraces.filter((t) => !META_TOOLS.has(t.tool));
    const recallTrace = completedTraces.find((t) => t.tool === "knowledge_recall");
    const recalledCount = typeof recallTrace?.result?.count === "number" ? recallTrace.result.count : 0;
    const totalSteps = stepTraces.length + (activeTool ? 1 : 0);

    // Nothing meaningful to show on simple instant turns with no thoughts or steps
    if (!isLive && thoughts.length === 0 && stepTraces.length === 0 && !thinkingMs) {
        return null;
    }

    // Default open while actively thinking/running tools; smoothly auto-collapse once reply starts
    const expanded = userExpanded !== null ? userExpanded : isActivelyThinking;

    const effectiveMs =
        thinkingMs !== null ? thinkingMs : startedAtMs ? Math.max(100, nowMs - startedAtMs) : null;

    const headerLabel = isActivelyThinking
        ? activeTool
            ? activeTool.label
            : status?.replace(/…$/, "") || "Thinking"
        : effectiveMs !== null
          ? `Thought for ${formatSeconds(effectiveMs)}`
          : "Thought process";

    const suffixParts: string[] = [];
    if (totalSteps > 0) {
        suffixParts.push(`${totalSteps} ${totalSteps === 1 ? "step" : "steps"}`);
    }
    if (recalledCount > 0) {
        suffixParts.push(`${recalledCount} recalled`);
    }
    const stepCountSuffix = suffixParts.length > 0 ? ` · ${suffixParts.join(" · ")}` : "";

    return (
        <div className="space-y-1.5">
            <button
                type="button"
                onClick={() => setUserExpanded((prev) => (prev === null ? !expanded : !prev))}
                className={`group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                    isActivelyThinking
                        ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/45 text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)]/75 bg-[var(--bg-surface)]/75 text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
            >
                {isActivelyThinking ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" />
                ) : (
                    <Brain className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                )}
                <span className="truncate">
                    {headerLabel}
                    {isActivelyThinking && effectiveMs !== null
                        ? ` · ${formatSeconds(effectiveMs)}`
                        : stepCountSuffix}
                </span>
                {expanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                ) : (
                    <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                )}
            </button>

            {expanded && (
                <div className="ml-1.5 space-y-2 border-l-2 border-[var(--border-subtle)]/80 pl-3 pt-0.5 pb-1 text-[12px]">
                    {thoughts.length > 0 && (
                        <div className="space-y-1">
                            {thoughts.map((line, i) => (
                                <p
                                    key={`th-${i}`}
                                    className="leading-relaxed text-[var(--text-secondary)]/90 italic"
                                >
                                    {line}
                                </p>
                            ))}
                        </div>
                    )}

                    {(stepTraces.length > 0 || activeTool) && (
                        <div className="space-y-1.5">
                            {stepTraces.map((tr, i) => {
                                const isWarn = tr.status === "warn" || tr.status === "pending_approval";
                                const isErr = tr.status === "error";
                                const summary =
                                    typeof tr.summary === "string" && tr.summary.trim().length > 0
                                        ? tr.summary.trim()
                                        : null;
                                return (
                                    <div
                                        key={`st-${i}-${tr.tool}`}
                                        className="flex items-start gap-2 text-[11.5px] text-[var(--text-secondary)]"
                                    >
                                        {isErr || isWarn ? (
                                            <ShieldAlert
                                                className={`mt-0.5 h-3 w-3 shrink-0 ${
                                                    isErr
                                                        ? "text-[var(--status-err)]"
                                                        : "text-[var(--status-warn)]"
                                                }`}
                                            />
                                        ) : (
                                            <Check className="mt-0.5 h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                                        )}
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2">
                                                <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                                    {i + 1}.
                                                </span>
                                                <span className="truncate font-medium text-[var(--text-primary)]">
                                                    {humanizeToolName(tr.tool)}
                                                </span>
                                                {typeof tr.duration_ms === "number" && tr.duration_ms > 0 && (
                                                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                        {tr.duration_ms}ms
                                                    </span>
                                                )}
                                            </div>
                                            {summary && (
                                                <div className="mt-0.5 truncate pl-4 text-[11px] text-[var(--text-muted)]">
                                                    {summary}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}

                            {activeTool && (
                                <div className="flex items-center gap-2 text-[11.5px] font-medium text-[var(--accent)]">
                                    <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                                    <Wrench className="h-3 w-3 shrink-0 opacity-75" />
                                    <span className="truncate">{activeTool.label}…</span>
                                </div>
                            )}
                        </div>
                    )}

                    {isActivelyThinking &&
                        thoughts.length === 0 &&
                        stepTraces.length === 0 &&
                        !activeTool && (
                            <p className="text-[11.5px] text-[var(--text-muted)] italic">
                                {status || "Reviewing household state & planning next step…"}
                            </p>
                        )}
                </div>
            )}
        </div>
    );
}

/**
 * Smooths incoming SSE chunks onto a steady 60fps animation cadence so assistant replies
 * glide onto the screen naturally instead of jumping in jagged bursts.
 */
export function SmoothStreamingReply({
    text,
    render,
}: {
    text: string;
    render: (visibleText: string) => ReactNode;
}) {
    const [visibleLen, setVisibleLen] = useState(0);
    const targetRef = useRef(text);

    useEffect(() => {
        targetRef.current = text;
    }, [text]);

    useEffect(() => {
        let rafId = 0;
        let lastTime = performance.now();

        const tick = (now: number) => {
            const dt = Math.max(8, Math.min(60, now - lastTime));
            lastTime = now;
            setVisibleLen((prev) => {
                const target = targetRef.current.length;
                if (prev >= target) return target;
                const backlog = target - prev;
                // Calm, natural 60fps word glide (~110–210 chars/sec) matching backend conversational pacing
                const charsPerMs = backlog > 180 ? 0.28 : backlog > 70 ? 0.19 : 0.13;
                const step = Math.max(1, Math.round(dt * charsPerMs));
                return Math.min(target, prev + step);
            });
            rafId = window.requestAnimationFrame(tick);
        };

        rafId = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(rafId);
    }, []);

    const slice = text.slice(0, visibleLen);
    if (!slice) return null;

    return (
        <div className="relative">
            {render(slice)}
            <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse rounded-xs bg-[var(--accent)]/80"
            />
        </div>
    );
}
