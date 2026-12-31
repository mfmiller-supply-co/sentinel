import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    Bell,
    Check,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Cpu,
    Database,
    FileEdit,
    FileUp,
    Loader2,
    Server,
    ShieldCheck,
    Trash2,
    Wifi,
    Zap,
} from "lucide-react";
import { api, type AiChatMessage, type AiToolTrace } from "../api/client";
import { aiKnowledgeApi } from "../api/aiKnowledgeApi";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { HapticTapButton } from "./ui";

const META_TOOLS = new Set([
    "memory_modules",
    "knowledge_recall",
    "guardrail_audit",
    "task_loop_summary",
    "thinking_summary",
]);

/**
 * Returns true only when a tool trace represents a real failure (ignoring legacy stored traces
 * where an `Option<String>::None` serialized as `"error": null`).
 */
export function isRealToolError(trace: AiToolTrace): boolean {
    if (trace.status !== "error") return false;
    const res = trace.result;
    if (!res) return true;
    if (!("error" in res)) return true;
    const err = res.error;
    if (err === null || err === undefined || err === false) return false;
    if (typeof err === "string") return err.trim().length > 0;
    return true;
}

export function extractToolErrorMessage(trace: AiToolTrace): string {
    const err = trace.result?.error;
    if (typeof err === "string" && err.trim().length > 0) return err.trim();
    if (trace.summary && trace.summary.trim().length > 0) return trace.summary.trim();
    return "Tool execution returned an error.";
}

export function isPendingApprovalTrace(trace: AiToolTrace): boolean {
    if (META_TOOLS.has(trace.tool)) return false;
    return trace.status === "pending_approval" || trace.result?.pending_approval === true;
}

export interface PendingApprovalItem {
    messageId: string;
    traceIndex: number;
    trace: AiToolTrace;
}

/**
 * Finds the unapproved guarded actions for the most recent assistant message in the conversation
 * that still has pending approvals.
 */
export function collectPendingApprovals(messages: AiChatMessage[]): PendingApprovalItem[] {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const msg = messages[i];
        if (!msg || msg.role !== "assistant" || !msg.tool_calls?.length) continue;
        const pending: PendingApprovalItem[] = [];
        msg.tool_calls.forEach((trace, traceIndex) => {
            if (isPendingApprovalTrace(trace)) {
                pending.push({ messageId: msg.id, traceIndex, trace });
            }
        });
        if (pending.length > 0) return pending;
    }
    return [];
}

function describeApprovalItem(trace: AiToolTrace): {
    title: string;
    subtitle: string;
    badge: string | null;
    ctaLabel: string;
    previewLabel: string | null;
    previewText: string | null;
    previewKind: "diff" | "rule" | "code";
} {
    const data = trace.result ?? {};
    const tool = typeof data.tool_name === "string" ? data.tool_name : trace.tool;

    if (tool === "propose_runbook_patch") {
        const slug = typeof data.slug === "string" && data.slug ? data.slug : "home";
        const title = typeof data.title === "string" && data.title ? data.title : slug;
        const rationale =
            typeof data.rationale === "string" && data.rationale.trim()
                ? data.rationale.trim()
                : typeof data.filename === "string"
                  ? data.filename
                  : `${slug}.md`;
        const diff =
            typeof data.unified_diff === "string" && data.unified_diff.trim() ? data.unified_diff : null;
        const added = typeof data.added_lines === "number" ? data.added_lines : 0;
        const removed = typeof data.removed_lines === "number" ? data.removed_lines : 0;
        return {
            title: `Patch “${title}”`,
            subtitle: rationale,
            badge: `+${added} / -${removed}`,
            ctaLabel: "Approve & Apply Patch",
            previewLabel: diff ? "View Unified Diff" : null,
            previewText: diff,
            previewKind: "diff",
        };
    }

    if (tool === "activate_automation_rule") {
        const def = (data.definition ?? {}) as Record<string, unknown>;
        const name = typeof def.name === "string" && def.name ? def.name : "Deterministic Rule";
        const desc =
            typeof def.description === "string" && def.description.trim()
                ? def.description.trim()
                : "Evaluates locally on Main Bus in <1 ms ($0 LLM)";
        return {
            title: `Activate “${name}”`,
            subtitle: desc,
            badge: "<1 ms · $0 LLM",
            ctaLabel: "Approve & Activate",
            previewLabel: "Preview Rule & Dry-Run",
            previewText: JSON.stringify(
                {
                    triggers: def.triggers ?? [],
                    conditions: def.conditions ?? [],
                    actions: def.actions ?? [],
                    policy: def.policy ?? {},
                    dry_run: data.dry_run ?? null,
                },
                null,
                2,
            ),
            previewKind: "rule",
        };
    }

    if (tool === "runbook_upsert") {
        const slug = typeof data.slug === "string" && data.slug ? data.slug : "home";
        const title = typeof data.title === "string" && data.title ? data.title : slug;
        const isUpdate = data.is_update === true;
        const category = typeof data.category === "string" && data.category ? data.category : null;
        const filename = typeof data.filename === "string" && data.filename ? data.filename : `${slug}.md`;
        const changeNote =
            typeof data.change_note === "string" && data.change_note.trim() ? data.change_note.trim() : "";
        const bodyPreview =
            typeof data.body_preview === "string" && data.body_preview.trim() ? data.body_preview : null;
        return {
            title: isUpdate ? `Update “${title}”` : `Create “${title}”`,
            subtitle: changeNote || filename,
            badge: category,
            ctaLabel: "Approve & Save",
            previewLabel: bodyPreview ? "Preview Markdown" : null,
            previewText: bodyPreview,
            previewKind: "code",
        };
    }

    const summary =
        (typeof data.summary === "string" && data.summary.trim()) ||
        (trace.summary && trace.summary.trim()) ||
        tool.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
    const args = (data.arguments as Record<string, unknown> | undefined) ?? trace.arguments;
    const hasArgs = Boolean(args && Object.keys(args).length > 0);
    const badge =
        typeof data.action === "string"
            ? data.action.replace(/_/g, " ")
            : typeof data.category === "string"
              ? data.category
              : null;

    return {
        title: summary,
        subtitle: tool.replace(/_/g, " "),
        badge,
        ctaLabel: "Approve & Run",
        previewLabel: hasArgs ? "Details" : null,
        previewText: hasArgs ? JSON.stringify(args, null, 2) : null,
        previewKind: "code",
    };
}

function UnifiedDiffPreview({ diff }: { diff: string }) {
    const lines = diff.split("\n");
    return (
        <div className="mt-1.5 max-h-48 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 p-2 font-mono text-[10.5px] leading-relaxed">
            {lines.map((line, i) => {
                const isAdd = line.startsWith("+") && !line.startsWith("+++");
                const isDel = line.startsWith("-") && !line.startsWith("---");
                const isHunk = line.startsWith("@@");
                const cls = isAdd
                    ? "bg-[var(--status-ok-bg)]/55 text-[var(--status-ok)]"
                    : isDel
                      ? "bg-[var(--status-err-bg)]/55 text-[var(--status-err)]"
                      : isHunk
                        ? "font-semibold text-[var(--accent)]"
                        : "text-[var(--text-secondary)]";
                return (
                    <div key={i} className={`whitespace-pre px-1.5 ${cls}`}>
                        {line || " "}
                    </div>
                );
            })}
        </div>
    );
}

function ApprovalIcon({ tool, action }: { tool: string; action?: unknown }) {
    const cls = "h-4 w-4";
    if (tool === "runbook_upsert") return <FileEdit className={cls} />;
    if (tool === "runbook_delete") return <Trash2 className={cls} />;
    if (tool === "save_upload_to_runbook" || tool === "save_upload_to_house_registry") {
        return <FileUp className={cls} />;
    }
    if (tool === "run_system_backup") return <Database className={cls} />;
    if (tool === "power_cycle_poe_port") return <Zap className={cls} />;
    if (tool === "control_unifi_infrastructure") {
        return action === "toggle_wifi_ssid" ? <Wifi className={cls} /> : <Server className={cls} />;
    }
    if (tool === "control_proxmox_workload") return <Cpu className={cls} />;
    if (tool === "manage_uptime_monitor") return <Activity className={cls} />;
    if (tool === "send_household_push") return <Bell className={cls} />;
    return <ShieldCheck className={cls} />;
}

interface AssistantApprovalTrayProps {
    items: PendingApprovalItem[];
    minimized: boolean;
    onSetMinimized: (next: boolean) => void;
    onApproved: () => void;
}

/**
 * Clean, chat-attached approval sheet rising directly off the top of the composer.
 * Handles single and multi-action guarded approvals in one place with DB persistence and haptics.
 */
export function AssistantApprovalTray({
    items,
    minimized,
    onSetMinimized,
    onApproved,
}: AssistantApprovalTrayProps) {
    const qc = useQueryClient();
    const [runningKey, setRunningKey] = useState<string | null>(null);
    const [expandedPreview, setExpandedPreview] = useState<string | null>(null);

    if (items.length === 0) return null;

    const isBatch = items.length > 1;
    const isBusy = runningKey !== null;

    const invalidateAfterApprove = (nextSlug?: string) => {
        void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
        if (nextSlug) {
            void qc.invalidateQueries({ queryKey: ["runbook-page", nextSlug] });
        }
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
        void qc.invalidateQueries({ queryKey: ["ai-knowledge-stats"] });
        onApproved();
    };

    const executeOne = async (item: PendingApprovalItem) => {
        const key = `${item.messageId}:${item.traceIndex}`;
        const data = item.trace.result ?? {};
        const pendingActionId =
            typeof data.pending_action_id === "string" && data.pending_action_id
                ? data.pending_action_id
                : null;
        const toolName = typeof data.tool_name === "string" ? data.tool_name : item.trace.tool;
        const args = (data.arguments as Record<string, unknown> | undefined) ?? item.trace.arguments ?? {};

        setRunningKey(key);
        try {
            const res = pendingActionId
                ? await aiKnowledgeApi.approvePendingAction(pendingActionId)
                : await api.executeAgentAction(toolName, args, {
                      messageId: item.messageId,
                      traceIndex: item.traceIndex,
                  });
            if (res.error) {
                hapticTap("error");
                toast.err(String(res.error));
                if (res.status === "expired" || res.status === "denied" || res.status === "approved") {
                    invalidateAfterApprove();
                }
                return;
            }
            hapticTap("success");
            const desc = describeApprovalItem(item.trace);
            toast.ok(
                typeof res.summary === "string" && res.summary.trim()
                    ? res.summary.trim()
                    : `Completed: ${desc.title}`,
            );
            invalidateAfterApprove(typeof res.slug === "string" ? res.slug : undefined);
        } catch (err) {
            hapticTap("error");
            toast.err(err instanceof Error ? err.message : "Could not complete approved action");
        } finally {
            setRunningKey(null);
        }
    };

    const denyAll = async () => {
        if (isBusy) return;
        const persistedIds = items
            .map((item) => item.trace.result?.pending_action_id)
            .filter((id): id is string => typeof id === "string" && id.length > 0);
        if (persistedIds.length === 0) {
            onSetMinimized(true);
            return;
        }
        setRunningKey("deny");
        try {
            for (const id of persistedIds) {
                await aiKnowledgeApi.denyPendingAction(id, "Denied from approval tray");
            }
            hapticTap("light");
            toast.ok(persistedIds.length === 1 ? "Action denied" : `Denied ${persistedIds.length} actions`);
            invalidateAfterApprove();
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not deny action");
        } finally {
            setRunningKey(null);
        }
    };

    const executeAll = async () => {
        if (isBusy) return;
        setRunningKey("all");
        let okCount = 0;
        let lastSlug: string | undefined;
        try {
            for (const item of items) {
                const data = item.trace.result ?? {};
                const pendingActionId =
                    typeof data.pending_action_id === "string" && data.pending_action_id
                        ? data.pending_action_id
                        : null;
                const toolName = typeof data.tool_name === "string" ? data.tool_name : item.trace.tool;
                const args =
                    (data.arguments as Record<string, unknown> | undefined) ?? item.trace.arguments ?? {};
                const res = pendingActionId
                    ? await aiKnowledgeApi.approvePendingAction(pendingActionId)
                    : await api.executeAgentAction(toolName, args, {
                          messageId: item.messageId,
                          traceIndex: item.traceIndex,
                      });
                if (!res.error) {
                    okCount += 1;
                    if (typeof res.slug === "string") lastSlug = res.slug;
                } else {
                    toast.err(String(res.error));
                }
            }
            if (okCount > 0) {
                hapticTap("success");
                toast.ok(
                    items.length === 1
                        ? "Action completed"
                        : `Completed ${okCount}/${items.length} approved actions`,
                );
                invalidateAfterApprove(lastSlug);
            }
        } catch (err) {
            hapticTap("error");
            toast.err(err instanceof Error ? err.message : "Batch approval failed");
        } finally {
            setRunningKey(null);
        }
    };

    if (minimized) {
        const firstDesc = describeApprovalItem(items[0]!.trace);
        return (
            <div className="sentinel-popover-in mx-3 mb-1.5 flex justify-center sm:mx-4">
                <HapticTapButton
                    hapticStyle="light"
                    onClick={() => onSetMinimized(false)}
                    className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full border border-[var(--accent)]/45 bg-[var(--bg-surface)] px-3.5 py-1.5 text-[12px] font-semibold text-[var(--text-primary)] shadow-[var(--shadow-sm)] transition hover:border-[var(--accent)] active:scale-[0.98]"
                >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
                    <span className="truncate">
                        {isBatch
                            ? `${items.length} actions awaiting approval`
                            : `Approval ready · ${firstDesc.title}`}
                    </span>
                    <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                </HapticTapButton>
            </div>
        );
    }

    const singleItem = items.length === 1 ? items[0]! : null;
    const singleDesc = singleItem ? describeApprovalItem(singleItem.trace) : null;

    return (
        <div className="sentinel-popover-in mx-3 mb-2 sm:mx-4">
            <div className="mx-auto max-w-3xl overflow-hidden rounded-2xl border border-[var(--accent)]/45 bg-[var(--bg-surface)] shadow-[var(--shadow-md)]">
                {/* Quiet top bar */}
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 px-3.5 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
                            <ShieldCheck className="h-3.5 w-3.5" />
                        </span>
                        <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                            {isBatch ? `${items.length} actions need approval` : "Confirm action"}
                        </span>
                    </div>
                    <HapticTapButton
                        hapticStyle="light"
                        onClick={() => onSetMinimized(true)}
                        ariaLabel="Minimize approval tray"
                        className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                    >
                        <ChevronDown className="h-3.5 w-3.5" />
                    </HapticTapButton>
                </div>

                {/* Pending action rows */}
                <div className="max-h-56 divide-y divide-[var(--border-subtle)]/60 overflow-y-auto overscroll-contain">
                    {items.map((item) => {
                        const key = `${item.messageId}:${item.traceIndex}`;
                        const desc = describeApprovalItem(item.trace);
                        const data = item.trace.result ?? {};
                        const tool = typeof data.tool_name === "string" ? data.tool_name : item.trace.tool;
                        const isPreviewOpen = expandedPreview === key;
                        const rowBusy = runningKey === key || runningKey === "all";

                        return (
                            <div key={key} className="space-y-2 px-3.5 py-2.5">
                                <div className="flex items-start justify-between gap-2.5">
                                    <div className="flex min-w-0 items-start gap-2.5">
                                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                            <ApprovalIcon tool={tool} action={data.action} />
                                        </span>
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="text-[13px] font-semibold leading-snug text-[var(--text-primary)]">
                                                    {desc.title}
                                                </span>
                                                {desc.badge && (
                                                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                                                        {desc.badge}
                                                    </span>
                                                )}
                                            </div>
                                            {desc.subtitle && (
                                                <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-[var(--text-secondary)]">
                                                    {desc.subtitle}
                                                </p>
                                            )}
                                        </div>
                                    </div>

                                    {isBatch && (
                                        <HapticTapButton
                                            scrollSafe
                                            hapticStyle="medium"
                                            disabled={isBusy}
                                            onClick={() => void executeOne(item)}
                                            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)]/50 px-2.5 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)] disabled:opacity-50"
                                        >
                                            {rowBusy ? (
                                                <Loader2 className="h-3 w-3 animate-spin" />
                                            ) : (
                                                <Check className="h-3 w-3" />
                                            )}
                                            <span>Run</span>
                                        </HapticTapButton>
                                    )}
                                </div>

                                {desc.previewLabel && desc.previewText && (
                                    <div>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setExpandedPreview((prev) => (prev === key ? null : key))
                                            }
                                            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                                        >
                                            <ChevronRight
                                                className={`h-3 w-3 transition-transform duration-200 ${
                                                    isPreviewOpen ? "rotate-90" : ""
                                                }`}
                                            />
                                            <span>{isPreviewOpen ? "Hide preview" : desc.previewLabel}</span>
                                        </button>
                                        <div
                                            className="sentinel-collapse"
                                            data-open={isPreviewOpen ? "true" : "false"}
                                            aria-hidden={!isPreviewOpen}
                                        >
                                            <div className="sentinel-collapse-inner">
                                                {desc.previewKind === "diff" ? (
                                                    <UnifiedDiffPreview diff={desc.previewText} />
                                                ) : (
                                                    <pre className="mt-1.5 max-h-44 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/85 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                                                        {desc.previewText}
                                                    </pre>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>

                {/* Bottom thumb-friendly action bar */}
                <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45 px-3.5 py-2">
                    <div className="flex items-center gap-1">
                        <HapticTapButton
                            hapticStyle="light"
                            disabled={isBusy}
                            onClick={() => void denyAll()}
                            className="inline-flex h-8 cursor-pointer items-center rounded-xl px-2.5 text-[12px] font-medium text-[var(--status-err)] transition hover:bg-[var(--status-err-bg)]/45 disabled:opacity-50"
                        >
                            {runningKey === "deny" ? "Denying…" : "Deny"}
                        </HapticTapButton>
                        <HapticTapButton
                            hapticStyle="light"
                            disabled={isBusy}
                            onClick={() => onSetMinimized(true)}
                            className="inline-flex h-8 cursor-pointer items-center rounded-xl px-2 text-[12px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        >
                            Later
                        </HapticTapButton>
                    </div>
                    <HapticTapButton
                        hapticStyle="medium"
                        disabled={isBusy}
                        onClick={() => {
                            if (singleItem) {
                                void executeOne(singleItem);
                            } else {
                                void executeAll();
                            }
                        }}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-[12px] font-semibold text-[var(--accent-fg)] shadow-xs transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                    >
                        {isBusy ? (
                            <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>{isBatch ? "Running…" : "Working…"}</span>
                            </>
                        ) : (
                            <>
                                <Check className="h-3.5 w-3.5" />
                                <span>
                                    {isBatch
                                        ? `Approve All (${items.length})`
                                        : (singleDesc?.ctaLabel ?? "Approve & Run")}
                                </span>
                            </>
                        )}
                    </HapticTapButton>
                </div>
            </div>
        </div>
    );
}
