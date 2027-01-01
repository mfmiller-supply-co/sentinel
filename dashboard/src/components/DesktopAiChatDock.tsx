import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
    ArrowUp,
    ChevronDown,
    Compass,
    ExternalLink,
    History,
    Maximize2,
    Minimize2,
    Plus,
    Sparkles,
    Square,
    X,
} from "lucide-react";
import {
    api,
    type AiChatMessage,
    type AiToolTrace,
    type LoadedModuleBadge,
    type MemoryBankAssembledMeta,
} from "../api/client";
import { useAiDockStore } from "../store/aiDockStore";
import { useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";
import { AgentMarkdownMessage } from "./AgentMarkdownMessage";
import { AgentThoughtTimeline, SmoothStreamingReply, extractThinkingSummary } from "./AgentThoughtTimeline";
import { AssistantRichCards } from "./AssistantRichCards";
import { DesktopAiFooterBar, describePageAiContext, type PageAiContext } from "./DesktopAiFooterBar";

export { DesktopAiFooterBar, describePageAiContext, type PageAiContext };

interface TabStreamState {
    userText: string;
    startedAtMs: number;
    thinkingMs: number | null;
    status: string;
    thoughts: string[];
    activeTool: { tool: string; label: string } | null;
    loadedModules: LoadedModuleBadge[];
    memoryBankMeta: MemoryBankAssembledMeta | null;
    traces: AiToolTrace[];
    deltaText: string;
}

function dedupeMessages(list: AiChatMessage[]): AiChatMessage[] {
    const seen = new Map<string, AiChatMessage>();
    for (const msg of list) {
        seen.set(msg.id, msg);
    }
    return Array.from(seen.values());
}

function stripContextPrefix(content: string): string {
    return content.replace(/^\[Page context:[^\]]+\]\s*/i, "");
}

/**
 * Floating Persistent Desktop AI Chat Window anchored cleanly above the footer.
 * Persists across page navigation (auto-hidden when already on `/assistant`),
 * uses shared AgentThoughtTimeline + AgentMarkdownMessage + AssistantRichCards,
 * and deduplicates live user messages cleanly. Desktop only (`hidden md:flex`).
 */
export function DesktopAiChatWindow({
    pathname,
    sidebarOffsetClass,
}: {
    pathname: string;
    sidebarOffsetClass: string;
}) {
    const navigate = useNavigate();
    const qc = useQueryClient();
    const {
        open,
        wide,
        includePageContext,
        tabs,
        activeTabId,
        closeChat,
        toggleWide,
        setIncludePageContext,
        openNewTab,
        openSessionInTab,
        bindTabSession,
        setTabStreaming,
    } = useAiDockStore();

    const activeTab = useMemo(() => tabs.find((t) => t.id === activeTabId) ?? tabs[0], [activeTabId, tabs]);
    const activeSessionId = activeTab?.sessionId ?? null;
    const pageCtx = useMemo(() => describePageAiContext(pathname), [pathname]);
    const spatialPageLabel = useAppContextStore((s) => s.pageLabel);
    const spatialEntity = useAppContextStore((s) => s.entity);
    const dockContextLabel = useMemo(() => {
        const baseLabel = spatialPageLabel || pageCtx.label;
        return spatialEntity ? `${baseLabel} · ${spatialEntity.label}` : baseLabel;
    }, [pageCtx.label, spatialEntity, spatialPageLabel]);
    const isOnAssistantPage = pathname.startsWith("/assistant");

    const [input, setInput] = useState("");
    const [historyOpen, setHistoryOpen] = useState(false);
    const [showJumpBottom, setShowJumpBottom] = useState(false);
    const [streamsByTab, setStreamsByTab] = useState<Record<string, TabStreamState>>({});
    const abortRefs = useRef<Record<string, AbortController>>({});
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const feedContentRef = useRef<HTMLDivElement | null>(null);
    const stickToBottomRef = useRef(true);
    const programmaticScrollUntilRef = useRef(0);
    const scrollEndRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);

    const { data: sessions = [] } = useQuery({
        queryKey: ["ai-chat-sessions"],
        queryFn: api.listAiChatSessions,
        enabled: open && !isOnAssistantPage,
        staleTime: 20_000,
    });

    const { data: messages = [], isLoading: messagesLoading } = useQuery({
        queryKey: ["ai-chat-messages", activeSessionId],
        queryFn: () => (activeSessionId ? api.listAiChatMessages(activeSessionId) : Promise.resolve([])),
        enabled: open && !isOnAssistantPage && Boolean(activeSessionId),
        staleTime: 5_000,
    });

    const activeStream = activeTab ? streamsByTab[activeTab.id] : undefined;

    const scrollTrigger = `${messages.length}:${activeStream?.traces.length ?? 0}:${activeStream?.thoughts.length ?? 0}`;

    useEffect(() => {
        if (!open || isOnAssistantPage || !scrollTrigger || !stickToBottomRef.current) return;
        programmaticScrollUntilRef.current = performance.now() + 700;
        scrollEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }, [open, isOnAssistantPage, scrollTrigger]);

    // Smoothly track bottom as thinking & streaming words grow height when user hasn't scrolled up
    useEffect(() => {
        if (!open || isOnAssistantPage || !activeStream) return;
        const container = scrollContainerRef.current;
        const content = feedContentRef.current;
        if (!container || !content || typeof ResizeObserver === "undefined") return;

        let rafId = 0;
        const glideToBottom = () => {
            if (!stickToBottomRef.current) return;
            const target = container.scrollHeight - container.clientHeight;
            const gap = target - container.scrollTop;
            if (gap <= 1) {
                programmaticScrollUntilRef.current = performance.now() + 140;
                container.scrollTop = target;
                return;
            }
            programmaticScrollUntilRef.current = performance.now() + 220;
            container.scrollTop += Math.max(2, gap * 0.28);
            rafId = window.requestAnimationFrame(glideToBottom);
        };

        if (stickToBottomRef.current) {
            rafId = window.requestAnimationFrame(glideToBottom);
        }

        const ro = new ResizeObserver(() => {
            if (!stickToBottomRef.current) return;
            window.cancelAnimationFrame(rafId);
            rafId = window.requestAnimationFrame(glideToBottom);
        });
        ro.observe(content);
        return () => {
            ro.disconnect();
            window.cancelAnimationFrame(rafId);
        };
    }, [open, isOnAssistantPage, activeStream]);

    useEffect(() => {
        if (!open || isOnAssistantPage || !activeTabId) return;
        const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
        return () => window.clearTimeout(timer);
    }, [open, isOnAssistantPage, activeTabId]);

    useEffect(() => {
        if (!open || isOnAssistantPage) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") closeChat();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, isOnAssistantPage, closeChat]);

    const handleStop = useCallback(
        (tabId: string) => {
            abortRefs.current[tabId]?.abort();
            delete abortRefs.current[tabId];
            setTabStreaming(tabId, false);
            setStreamsByTab((prev) => {
                const copy = { ...prev };
                delete copy[tabId];
                return copy;
            });
        },
        [setTabStreaming],
    );

    const handleSend = useCallback(
        async (rawText?: string) => {
            if (!activeTab) return;
            const text = (rawText ?? input).trim();
            if (!text || streamsByTab[activeTab.id]) return;

            const tabId = activeTab.id;
            setInput("");
            stickToBottomRef.current = true;
            programmaticScrollUntilRef.current = performance.now() + 900;
            setShowJumpBottom(false);
            if (inputRef.current) {
                inputRef.current.style.height = "auto";
            }
            setHistoryOpen(false);
            setTabStreaming(tabId, true);
            const startedAtMs = Date.now();
            setStreamsByTab((prev) => ({
                ...prev,
                [tabId]: {
                    userText: text,
                    startedAtMs,
                    thinkingMs: null,
                    status: "Thinking…",
                    thoughts: [],
                    activeTool: null,
                    loadedModules: [],
                    memoryBankMeta: null,
                    traces: [],
                    deltaText: "",
                },
            }));

            const controller = new AbortController();
            abortRefs.current[tabId] = controller;

            try {
                let sessionId = activeTab.sessionId;
                const shortTitle = text.length > 32 ? `${text.slice(0, 32)}…` : text;
                if (!sessionId) {
                    const created = await api.createAiChatSession(shortTitle);
                    sessionId = created.id;
                    await qc.cancelQueries({ queryKey: ["ai-chat-messages", sessionId] });
                    qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", sessionId], []);
                    bindTabSession(tabId, sessionId, created.title || shortTitle);
                    void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
                } else {
                    await qc.cancelQueries({ queryKey: ["ai-chat-messages", sessionId] });
                    if (activeTab.title === "New chat") {
                        bindTabSession(tabId, sessionId, shortTitle);
                    }
                }

                const appContext = includePageContext
                    ? useAppContextStore.getState().getDockPayload(pathname, pageCtx.label)
                    : null;

                let receivedDone = false;
                await api.streamAiChatMessage(
                    sessionId,
                    text,
                    null,
                    (ev) => {
                        if (ev.type === "done") {
                            receivedDone = true;
                            const res = ev.response;
                            qc.setQueryData<AiChatMessage[]>(
                                ["ai-chat-messages", res.session.id],
                                (prev = []) =>
                                    dedupeMessages([...prev, res.user_message, res.assistant_message]),
                            );
                            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
                            void qc.invalidateQueries({ queryKey: ["resources"] });
                            setStreamsByTab((prev) => {
                                const copy = { ...prev };
                                delete copy[tabId];
                                return copy;
                            });
                            return;
                        }
                        setStreamsByTab((prev) => {
                            const cur = prev[tabId];
                            if (!cur) return prev;
                            if (ev.type === "status") {
                                return { ...prev, [tabId]: { ...cur, status: ev.message } };
                            }
                            if (ev.type === "thinking") {
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        thinkingMs: ev.elapsed_ms,
                                        thoughts: ev.text.trim()
                                            ? [...cur.thoughts, ev.text.trim()]
                                            : cur.thoughts,
                                    },
                                };
                            }
                            if (ev.type === "modules_loaded") {
                                return { ...prev, [tabId]: { ...cur, loadedModules: ev.modules } };
                            }
                            if (ev.type === "memory_bank_assembled") {
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        memoryBankMeta: {
                                            memories_count: ev.memories_count,
                                            pointers_count: ev.pointers_count,
                                            source: ev.source,
                                            citations: ev.citations,
                                        },
                                    },
                                };
                            }
                            if (ev.type === "tool_start") {
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        status: ev.label || `Running ${ev.tool}…`,
                                        activeTool: { tool: ev.tool, label: ev.label || ev.tool },
                                    },
                                };
                            }
                            if (ev.type === "tool_done") {
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        activeTool: null,
                                        traces: [...cur.traces, ev.trace],
                                    },
                                };
                            }
                            if (ev.type === "delta") {
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        status: "",
                                        thinkingMs: cur.thinkingMs ?? Date.now() - cur.startedAtMs,
                                        deltaText: cur.deltaText + ev.text,
                                    },
                                };
                            }
                            if (ev.type === "error") {
                                toast.err(ev.message);
                            }
                            return prev;
                        });
                    },
                    controller.signal,
                    includePageContext && pageCtx.pinnedModules.length > 0
                        ? pageCtx.pinnedModules
                        : undefined,
                    false,
                    undefined,
                    appContext,
                );

                if (!receivedDone) {
                    await qc.invalidateQueries({ queryKey: ["ai-chat-messages", sessionId] });
                    void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
                }
            } catch (err) {
                if ((err as Error)?.name !== "AbortError") {
                    toast.err((err as Error)?.message || "Sentinel AI request failed");
                }
            } finally {
                delete abortRefs.current[tabId];
                setTabStreaming(tabId, false);
                setStreamsByTab((prev) => {
                    const copy = { ...prev };
                    delete copy[tabId];
                    return copy;
                });
            }
        },
        [
            activeTab,
            bindTabSession,
            includePageContext,
            input,
            pageCtx.label,
            pageCtx.pinnedModules,
            pathname,
            qc,
            setTabStreaming,
            streamsByTab,
        ],
    );

    if (!open || !activeTab || isOnAssistantPage) return null;

    // Prevent double-rendering the user's message if messages query already includes it
    const lastMessage = messages[messages.length - 1];
    const hideLiveUserBubble =
        Boolean(activeStream) &&
        lastMessage?.role === "user" &&
        stripContextPrefix(lastMessage.content).trim() === activeStream?.userText.trim();

    return (
        <section
            aria-label="Sentinel AI Chat"
            className={`sentinel-modal-in fixed bottom-[46px] z-[65] hidden flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-[0_20px_60px_rgba(0,0,0,0.45)] transition-[width] duration-200 md:flex ${sidebarOffsetClass} ${
                wide ? "w-[min(580px,calc(100vw-6rem))]" : "w-[min(450px,calc(100vw-6rem))]"
            } h-[min(640px,calc(100dvh-104px))] max-w-[calc(100vw-2rem)]`}
        >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Sparkles className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                        <div className="truncate text-[13px] font-bold leading-tight text-[var(--text-primary)]">
                            {activeTab.title}
                        </div>
                        <button
                            type="button"
                            onClick={() => setIncludePageContext(!includePageContext)}
                            title="Toggle sending current page context to Sentinel AI"
                            className={`mt-0.5 inline-flex cursor-pointer items-center gap-1 rounded-full text-[10.5px] font-medium transition ${
                                includePageContext
                                    ? "text-[var(--accent)]"
                                    : "text-[var(--text-muted)] line-through opacity-75"
                            }`}
                        >
                            <Compass className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">{dockContextLabel}</span>
                        </button>
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                    <button
                        type="button"
                        onClick={() => setHistoryOpen((v) => !v)}
                        title="Recent conversations"
                        aria-label="Recent conversations"
                        className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                            historyOpen
                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <History className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={() => openNewTab()}
                        title="New chat tab"
                        aria-label="New chat tab"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <Plus className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={toggleWide}
                        title={wide ? "Compact width" : "Expand width"}
                        aria-label={wide ? "Compact width" : "Expand width"}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                    </button>
                    <Link
                        to="/assistant"
                        onClick={closeChat}
                        title="Open full-page Assistant"
                        aria-label="Open full-page Assistant"
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                    <button
                        type="button"
                        onClick={closeChat}
                        title="Minimize to footer"
                        aria-label="Minimize chat window"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {/* Optional Recent Sessions Switcher */}
            {historyOpen && (
                <div className="max-h-48 shrink-0 overflow-y-auto border-b border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 p-2">
                    <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                        Recent Conversations
                    </div>
                    {sessions.length === 0 ? (
                        <p className="px-2 py-2 text-xs text-[var(--text-muted)]">
                            No previous conversations yet.
                        </p>
                    ) : (
                        <div className="space-y-0.5">
                            {sessions.slice(0, 10).map((s) => (
                                <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => {
                                        openSessionInTab(s.id, s.title || "Chat");
                                        setHistoryOpen(false);
                                    }}
                                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                                        activeSessionId === s.id
                                            ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span className="truncate">{s.title || "Untitled conversation"}</span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Message Feed */}
            <div className="relative flex min-h-0 flex-1 flex-col">
                <div
                    ref={scrollContainerRef}
                    onWheel={(e) => {
                        if (e.deltaY < 0) {
                            programmaticScrollUntilRef.current = 0;
                            stickToBottomRef.current = false;
                        }
                    }}
                    onScroll={(e) => {
                        const el = e.currentTarget;
                        const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                        const inProgrammaticScroll = performance.now() < programmaticScrollUntilRef.current;
                        if (distFromBottom < 56) {
                            stickToBottomRef.current = true;
                            setShowJumpBottom(false);
                        } else if (!inProgrammaticScroll) {
                            stickToBottomRef.current = distFromBottom < 80;
                            setShowJumpBottom((prev) => (prev ? distFromBottom > 40 : distFromBottom > 110));
                        }
                    }}
                    className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3.5"
                >
                    <div ref={feedContentRef} className="space-y-3.5">
                        {messagesLoading && messages.length === 0 ? (
                            <div className="space-y-2.5">
                                <div className="h-12 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/60" />
                                <div className="h-16 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/40" />
                            </div>
                        ) : messages.length === 0 && !activeStream ? (
                            <div className="flex h-full flex-col justify-between py-2">
                                <div className="space-y-1.5 pt-4 text-center">
                                    <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <Sparkles className="h-5 w-5" />
                                    </span>
                                    <h3 className="text-[14.5px] font-bold text-[var(--text-primary)]">
                                        Sentinel AI
                                    </h3>
                                    <p className="mx-auto max-w-[300px] text-[12px] leading-relaxed text-[var(--text-muted)]">
                                        Control devices, inspect live Telemetry, or reference and update your
                                        Infrastructure Runbook.
                                    </p>
                                </div>

                                <div className="space-y-1.5 pt-4">
                                    {pageCtx.prompts.map((prompt) => (
                                        <button
                                            key={prompt}
                                            type="button"
                                            onClick={() => void handleSend(prompt)}
                                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 px-3 py-2 text-left text-[12px] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        >
                                            <span className="truncate">{prompt}</span>
                                            <ArrowUp className="h-3.5 w-3.5 shrink-0 rotate-45 text-[var(--accent)]" />
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ) : (
                            <>
                                {messages.map((msg: AiChatMessage) => {
                                    const isUser = msg.role === "user";
                                    const displayContent = isUser
                                        ? stripContextPrefix(msg.content)
                                        : msg.content;
                                    if (isUser) {
                                        return (
                                            <div key={msg.id} className="flex justify-end">
                                                <div className="max-w-[86%] rounded-2xl rounded-br-md bg-[var(--accent)] px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--accent-fg)]">
                                                    {displayContent}
                                                </div>
                                            </div>
                                        );
                                    }
                                    const thinkingSummary = extractThinkingSummary(msg.tool_calls);
                                    return (
                                        <div key={msg.id} className="space-y-2">
                                            <AgentThoughtTimeline
                                                thoughts={thinkingSummary.thoughts}
                                                thinkingMs={thinkingSummary.thinkingMs}
                                                completedTraces={msg.tool_calls ?? []}
                                            />
                                            {displayContent && (
                                                <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 px-3.5 py-2.5 text-[var(--text-primary)]">
                                                    <AgentMarkdownMessage text={displayContent} compact />
                                                </div>
                                            )}
                                            {msg.tool_calls && msg.tool_calls.length > 0 && (
                                                <AssistantRichCards
                                                    traces={msg.tool_calls}
                                                    messageId={msg.id}
                                                    onOpenMemory={() => {
                                                        closeChat();
                                                        void navigate({ to: "/assistant" });
                                                    }}
                                                    onApproved={() =>
                                                        void qc.invalidateQueries({
                                                            queryKey: ["ai-chat-messages", activeSessionId],
                                                        })
                                                    }
                                                />
                                            )}
                                        </div>
                                    );
                                })}

                                {activeStream && (
                                    <div className="space-y-2.5">
                                        {!hideLiveUserBubble && (
                                            <div className="flex justify-end">
                                                <div className="max-w-[86%] rounded-2xl rounded-br-md bg-[var(--accent)] px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--accent-fg)]">
                                                    {activeStream.userText}
                                                </div>
                                            </div>
                                        )}
                                        <div className="space-y-2">
                                            <AgentThoughtTimeline
                                                isLive
                                                hasReplyStarted={activeStream.deltaText.length > 0}
                                                startedAtMs={activeStream.startedAtMs}
                                                thinkingMs={activeStream.thinkingMs}
                                                status={activeStream.status}
                                                thoughts={activeStream.thoughts}
                                                activeTool={activeStream.activeTool}
                                                completedTraces={activeStream.traces}
                                                memoryBankMeta={activeStream.memoryBankMeta}
                                            />
                                            {activeStream.deltaText && (
                                                <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 px-3.5 py-2.5 text-[var(--text-primary)]">
                                                    <SmoothStreamingReply
                                                        text={activeStream.deltaText}
                                                        render={(shown, isStreaming) => (
                                                            <AgentMarkdownMessage
                                                                text={shown}
                                                                compact
                                                                streaming={isStreaming}
                                                            />
                                                        )}
                                                    />
                                                </div>
                                            )}
                                            {activeStream.traces.length > 0 && (
                                                <AssistantRichCards
                                                    traces={activeStream.traces}
                                                    onOpenMemory={() => {
                                                        closeChat();
                                                        void navigate({ to: "/assistant" });
                                                    }}
                                                />
                                            )}
                                        </div>
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                    <div ref={scrollEndRef} />
                </div>

                {/* Bottom-Right Circular Chevron-Down Jump Bubble */}
                <div className="pointer-events-none absolute right-3.5 bottom-3 z-20">
                    <button
                        type="button"
                        aria-label="Scroll to bottom"
                        aria-hidden={!showJumpBottom}
                        tabIndex={showJumpBottom ? 0 : -1}
                        data-visible={showJumpBottom ? "true" : "false"}
                        onClick={() => {
                            stickToBottomRef.current = true;
                            programmaticScrollUntilRef.current = performance.now() + 750;
                            setShowJumpBottom(false);
                            scrollContainerRef.current?.scrollTo({
                                top: scrollContainerRef.current.scrollHeight,
                                behavior: "smooth",
                            });
                        }}
                        className="sentinel-jump-bubble relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-strong)]/70 bg-[var(--bg-surface-solid)]/95 text-[var(--text-primary)] shadow-[var(--shadow-md)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                    >
                        <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
                        {activeStream && (
                            <span
                                aria-hidden="true"
                                className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-surface-solid)]"
                            />
                        )}
                    </button>
                </div>
            </div>

            {/* Clean Single-Surface Composer */}
            <div className="shrink-0 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-surface-solid)] px-3 py-2.5">
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        void handleSend();
                    }}
                    className="flex items-end gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 py-1.5 pr-1.5 pl-3.5 transition-colors focus-within:border-[var(--accent)]/65"
                >
                    <textarea
                        ref={inputRef}
                        rows={1}
                        value={input}
                        onChange={(e) => {
                            setInput(e.target.value);
                            e.target.style.height = "auto";
                            e.target.style.height = `${Math.min(110, e.target.scrollHeight)}px`;
                        }}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void handleSend();
                            }
                        }}
                        placeholder={`Message Sentinel (${dockContextLabel})…`}
                        className="max-h-28 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-[13px] leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    {activeStream ? (
                        <button
                            type="button"
                            onClick={() => handleStop(activeTab.id)}
                            aria-label="Stop response"
                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-[var(--status-err-bg)] text-[var(--status-err)] transition active:scale-95"
                        >
                            <Square className="h-3.5 w-3.5 fill-current" />
                        </button>
                    ) : (
                        <button
                            type="submit"
                            disabled={!input.trim()}
                            aria-label="Send message"
                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:cursor-default disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)] disabled:opacity-55"
                        >
                            <ArrowUp className="h-4 w-4" strokeWidth={2.3} />
                        </button>
                    )}
                </form>
            </div>
        </section>
    );
}
