import { memo, useMemo, type ReactNode } from "react";
import { Brain, FileText, Pencil, Sparkles } from "lucide-react";
import type { AiChatMessage, AiToolTrace, LoadedModuleBadge } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { isRealToolError } from "./AssistantApprovalTray";
import { AgentMarkdownMessage } from "./AgentMarkdownMessage";
import { AgentThoughtTimeline, extractThinkingSummary } from "./AgentThoughtTimeline";
import { AssistantMessageActionBar, FollowUpSuggestionPills } from "./AssistantMessageActions";
import { AssistantRichCards } from "./AssistantRichCards";

function extractLoadedModules(traces: AiToolTrace[] | undefined): LoadedModuleBadge[] {
    if (!traces) return [];
    const entry = traces.find((t) => t.tool === "memory_modules");
    const raw = entry?.result?.modules;
    return Array.isArray(raw) ? (raw as LoadedModuleBadge[]) : [];
}

const LoadedModulesStrip = memo(function LoadedModulesStrip({
    modules,
    onOpenMemory,
}: {
    modules: LoadedModuleBadge[];
    onOpenMemory: () => void;
}) {
    if (!modules || modules.length === 0) return null;
    const totalTok = modules.reduce((acc, m) => acc + (m.token_estimate || 0), 0);
    return (
        <div className="flex flex-wrap items-center gap-1">
            {modules.map((m) => (
                <button
                    key={m.slug}
                    type="button"
                    onClick={onOpenMemory}
                    title={`Loaded via ${m.reason} (~${m.token_estimate} tokens)`}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--accent)]/25 bg-[var(--accent-soft)]/35 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)] transition hover:bg-[var(--accent-soft)]/65"
                >
                    <Brain className="h-2.5 w-2.5 shrink-0" />
                    <span>{m.name}</span>
                </button>
            ))}
            <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                ~{totalTok} tok
            </span>
        </div>
    );
});

export interface AssistantUserMessageRowProps {
    message: AiChatMessage;
    deferred: boolean;
    isHighlighted: boolean;
    isStreamingActive: boolean;
    isEditing: boolean;
    editingText: string;
    onStartEdit: (messageId: string, initialText: string) => void;
    onChangeEditingText: (next: string) => void;
    onCancelEdit: () => void;
    onSaveEdit: (messageId: string, nextText: string) => void;
}

export const AssistantUserMessageRow = memo(function AssistantUserMessageRow({
    message,
    deferred,
    isHighlighted,
    isStreamingActive,
    isEditing,
    editingText,
    onStartEdit,
    onChangeEditingText,
    onCancelEdit,
    onSaveEdit,
}: AssistantUserMessageRowProps) {
    const parsed = useMemo(() => {
        const cleanUserText = message.content
            .replace(/^(\[(?:Page context|Attached [^\]]+):[^\]]+\]\s*)+/i, "")
            .trim();
        const uploadBadges: Array<{ kind: string; id: string; name: string }> = [];
        const withoutUploads = (cleanUserText || message.content)
            .replace(
                /\[\[upload:([a-z]+)\|([^|\]]+)\|([^\]]+)\]\]\s*/g,
                (_m, kind: string, id: string, name: string) => {
                    uploadBadges.push({ kind, id, name });
                    return "";
                },
            )
            .trim();
        return {
            cleanUserText,
            uploadBadges,
            withoutUploads,
            editSeed: withoutUploads || cleanUserText || message.content,
        };
    }, [message.content]);

    const containmentClass =
        deferred && !isEditing && !isHighlighted ? "sentinel-chat-msg-deferred" : "sentinel-chat-msg-contain";

    return (
        <div
            data-message-id={message.id}
            className={`group flex items-end justify-end gap-1.5 rounded-2xl transition ${containmentClass} ${
                isHighlighted
                    ? "ring-2 ring-[var(--accent)]/60 ring-offset-2 ring-offset-[var(--bg-canvas)]"
                    : ""
            }`}
        >
            {!isEditing && !isStreamingActive && (
                <button
                    type="button"
                    title="Edit & re-run from here"
                    aria-label="Edit and re-run from here"
                    onClick={() => {
                        hapticTap("light");
                        onStartEdit(message.id, parsed.editSeed);
                    }}
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                >
                    <Pencil className="h-3.5 w-3.5" />
                </button>
            )}
            <div className="flex max-w-[85%] flex-col items-end gap-1.5 sm:max-w-[75%]">
                {parsed.uploadBadges.length > 0 && (
                    <div className="flex flex-wrap justify-end gap-1.5">
                        {parsed.uploadBadges.map((u) =>
                            u.kind === "image" ? (
                                <a
                                    key={u.id}
                                    href={`/api/v1/ai/chat/uploads/${encodeURIComponent(u.id)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="block overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs"
                                >
                                    <img
                                        src={`/api/v1/ai/chat/uploads/${encodeURIComponent(u.id)}`}
                                        alt={u.name}
                                        loading="lazy"
                                        decoding="async"
                                        className="max-h-44 max-w-[220px] object-cover"
                                    />
                                </a>
                            ) : (
                                <a
                                    key={u.id}
                                    href={`/api/v1/ai/chat/uploads/${encodeURIComponent(u.id)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] shadow-2xs transition hover:border-[var(--accent)]/60"
                                >
                                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span className="max-w-[180px] truncate">{u.name}</span>
                                </a>
                            ),
                        )}
                    </div>
                )}
                {isEditing ? (
                    <div className="w-full min-w-[240px] space-y-2 rounded-2xl border border-[var(--accent)]/50 bg-[var(--bg-surface)] p-2.5 shadow-sm sm:min-w-[340px]">
                        <textarea
                            rows={3}
                            value={editingText}
                            onChange={(e) => onChangeEditingText(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                                    e.preventDefault();
                                    onSaveEdit(message.id, editingText);
                                } else if (e.key === "Escape") {
                                    onCancelEdit();
                                }
                            }}
                            className="w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                            <button
                                type="button"
                                onClick={onCancelEdit}
                                className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-3 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={!editingText.trim()}
                                onClick={() => onSaveEdit(message.id, editingText)}
                                className="cursor-pointer rounded-full bg-[var(--accent)] px-3 py-1 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 disabled:opacity-50"
                            >
                                Save &amp; Re-run
                            </button>
                        </div>
                    </div>
                ) : (
                    parsed.withoutUploads && (
                        <div className="rounded-[20px] rounded-br-md bg-[var(--accent)] px-3.5 py-2.5 text-[15px] leading-[1.45] whitespace-pre-wrap text-[var(--accent-fg)] shadow-xs sm:px-4 sm:text-[14px]">
                            {parsed.withoutUploads}
                        </div>
                    )
                )}
            </div>
        </div>
    );
});

export interface AssistantReplyMessageRowProps {
    message: AiChatMessage;
    deferred: boolean;
    isFresh: boolean;
    isHighlighted: boolean;
    isLatestAssistant: boolean;
    isStreamingActive: boolean;
    canFork: boolean;
    prevUserContent: string | null;
    onOpenMemory: () => void;
    onRefreshSession: () => void;
    onTogglePin: (messageId: string, nextPinned: boolean) => void;
    onFork: (messageId: string) => void;
    onRegenerate: (prompt: string) => void;
    onSaveToRunbook: () => void;
    onFollowUp: (prompt: string) => void;
    renderIssueSummary?: (traces: AiToolTrace[], messageId: string) => ReactNode;
}

export const AssistantReplyMessageRow = memo(function AssistantReplyMessageRow({
    message,
    deferred,
    isFresh,
    isHighlighted,
    isLatestAssistant,
    isStreamingActive,
    canFork,
    prevUserContent,
    onOpenMemory,
    onRefreshSession,
    onTogglePin,
    onFork,
    onRegenerate,
    onSaveToRunbook,
    onFollowUp,
    renderIssueSummary,
}: AssistantReplyMessageRowProps) {
    const traces = message.tool_calls;
    const loadedMods = useMemo(() => extractLoadedModules(traces), [traces]);
    const thinkingSummary = useMemo(() => extractThinkingSummary(traces), [traces]);
    const hasActionableIssue = useMemo(() => (traces ?? []).some((t) => isRealToolError(t)), [traces]);

    const containmentClass =
        deferred && !isHighlighted ? "sentinel-chat-msg-deferred" : "sentinel-chat-msg-contain";

    return (
        <div
            data-message-id={message.id}
            className={`flex flex-col gap-1.5 rounded-2xl transition sm:flex-row sm:items-start sm:gap-3 ${containmentClass} ${
                isFresh ? "sentinel-msg-enter" : ""
            } ${
                isHighlighted
                    ? "ring-2 ring-[var(--accent)]/60 ring-offset-2 ring-offset-[var(--bg-canvas)]"
                    : ""
            }`}
        >
            {/* Desktop left avatar */}
            <div className="mt-0.5 hidden h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)] sm:flex">
                <Sparkles className="h-3.5 w-3.5" />
            </div>
            {/* Mobile compact inline header (zero wasted horizontal gutter) */}
            <div className="flex items-center gap-2 sm:hidden">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Sparkles className="h-3 w-3" />
                </span>
                <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Sentinel</span>
            </div>
            <div className="min-w-0 flex-1 space-y-2.5 sm:rounded-2xl sm:border sm:border-[var(--border-subtle)]/70 sm:bg-[var(--bg-canvas)]/55 sm:px-4 sm:py-3">
                <AgentThoughtTimeline
                    thoughts={thinkingSummary.thoughts}
                    thinkingMs={thinkingSummary.thinkingMs}
                    completedTraces={traces ?? []}
                    model={thinkingSummary.model}
                    routedTier={thinkingSummary.routedTier}
                />
                <div className="text-[15px] leading-[1.6] sm:text-[14px]">
                    <AgentMarkdownMessage text={message.content} />
                </div>
                {traces && traces.length > 0 && (
                    <>
                        <AssistantRichCards
                            traces={traces}
                            messageId={message.id}
                            dockedApprovals
                            onOpenMemory={onOpenMemory}
                            onApproved={onRefreshSession}
                        />
                        {hasActionableIssue && renderIssueSummary?.(traces, message.id)}
                    </>
                )}
                <div className="hidden sm:block">
                    <LoadedModulesStrip modules={loadedMods} onOpenMemory={onOpenMemory} />
                </div>
                <AssistantMessageActionBar
                    content={message.content}
                    pinned={Boolean(message.pinned)}
                    onTogglePin={() => onTogglePin(message.id, !message.pinned)}
                    onFork={canFork && !isStreamingActive ? () => onFork(message.id) : undefined}
                    onRegenerate={
                        prevUserContent && !isStreamingActive
                            ? () => onRegenerate(prevUserContent)
                            : undefined
                    }
                    onSaveToRunbook={!isStreamingActive ? onSaveToRunbook : undefined}
                />
                {isLatestAssistant && <FollowUpSuggestionPills traces={traces} onSelect={onFollowUp} />}
            </div>
        </div>
    );
});
