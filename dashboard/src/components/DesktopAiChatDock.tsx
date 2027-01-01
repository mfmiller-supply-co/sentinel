import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowUp,
    Bot,
    Brain,
    Check,
    ChevronDown,
    Compass,
    Download,
    FileText,
    History,
    Maximize2,
    Minimize2,
    Plus,
    Search,
    Settings2,
    Sparkles,
    Trash2,
    X,
} from "lucide-react";
import { aiKnowledgeApi } from "../api/aiKnowledgeApi";
import {
    api,
    type AiChatMessage,
    type AiChatSession,
    type AiMemoryRecord,
    type AiToolTrace,
    type LoadedModuleBadge,
    type MemoryBankAssembledMeta,
} from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import {
    AI_PANE_DEFAULT_WIDTH,
    AI_PANE_MAX_WIDTH,
    AI_PANE_MIN_WIDTH,
    useAiDockStore,
} from "../store/aiDockStore";
import { useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";
import { AgentMarkdownMessage } from "./AgentMarkdownMessage";
import { AgentThoughtTimeline, SmoothStreamingReply } from "./AgentThoughtTimeline";
import { AssistantApprovalTray, collectPendingApprovals } from "./AssistantApprovalTray";
import {
    AssistantComposer,
    type AttachedContextChip,
    type ComposerFocusMode,
    type UploadedChatFileChip,
} from "./AssistantComposer";
import {
    MemoryManagerModal,
    ModelSettingsAndProfilesModal,
    PROVIDER_PRESETS,
} from "./AssistantMemoryAndProfiles";
import { AssistantReplyMessageRow, AssistantUserMessageRow } from "./AssistantMessageRow";
import { AssistantRichCards } from "./AssistantRichCards";
import { AssistantTriageDrawer } from "./AssistantTriageDrawer";
import { AssistantUsageRing } from "./AssistantUsageRing";
import { ActiveTimersPillBar, AssistantLivePulseBar, LiveTaskPlanCard } from "./AssistantWidgetsExt";
import { DesktopAiFooterBar, describePageAiContext, type PageAiContext } from "./DesktopAiFooterBar";
import { HapticTapButton } from "./ui";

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
    learnedMemories: AiMemoryRecord[];
    plan: { title: string; steps: Array<{ label: string; status: string }> } | null;
    traces: AiToolTrace[];
    deltaText: string;
    finishingResponse: {
        session: AiChatSession;
        user_message: AiChatMessage;
        assistant_message: AiChatMessage;
    } | null;
}

function dedupeMessages(list: AiChatMessage[]): AiChatMessage[] {
    const seen = new Map<string, AiChatMessage>();
    for (const msg of list) {
        seen.set(msg.id, msg);
    }
    return Array.from(seen.values());
}

function stripContextPrefix(content: string): string {
    return content.replace(/^(\[(?:Page context|Attached [^\]]+):[^\]]+\]\s*)+/i, "");
}

function formatShortModelLabel(provider: string | undefined, chatModel: string | undefined): string {
    if (!provider || provider === "local") return "Local";
    const model = (chatModel ?? "").trim();
    if (!model) {
        const meta = PROVIDER_PRESETS.find((p) => p.id === provider);
        return meta?.label ?? provider;
    }
    return model.replace(/-\d{8}$/, "");
}

function renderStreamingMarkdown(text: string, streaming = false) {
    return <AgentMarkdownMessage text={text} streaming={streaming} />;
}

/**
 * Core Desktop Sentinel AI Side Pane.
 * Docks full-height directly beside the active workspace on `xl+` (and overlays cleanly on
 * `md–lg`), persists multi-tab chats in sync with the bottom toolbar, supports drag-resize,
 * and delivers 100% feature parity (Brain / Living Memory Bank & Graph, Model Switcher,
 * Usage Ring, Operator Triage, Approval Tray, Slash Commands, Uploads, and Memoized Feed)
 * without forcing the user to leave the page they are working on.
 */
export function DesktopAiChatWindow({ pathname }: { pathname: string; sidebarOffsetClass?: string }) {
    const qc = useQueryClient();
    const {
        open,
        wide,
        paneWidth,
        includePageContext,
        tabs,
        activeTabId,
        closeChat,
        toggleWide,
        setPaneWidth,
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

    // Composer & workspace state
    const [input, setInput] = useState("");
    const [taskMode, setTaskMode] = useState(false);
    const [focusMode, setFocusMode] = useState<ComposerFocusMode>(null);
    const [pinnedModules, setPinnedModules] = useState<string[]>([]);
    const [attachedContext, setAttachedContext] = useState<AttachedContextChip[]>([]);
    const [uploadedFiles, setUploadedFiles] = useState<UploadedChatFileChip[]>([]);
    const [isUploadingFile, setIsUploadingFile] = useState(false);
    const [selectedProfileId, setSelectedProfileId] = useState<string | null>("auto");
    const [modelMenuOpen, setModelMenuOpen] = useState(false);
    const [memoryOpen, setMemoryOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsKey, setSettingsKey] = useState(0);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [historySearch, setHistorySearch] = useState("");
    const [showJumpBottom, setShowJumpBottom] = useState(false);
    const [dismissedApprovalKey, setDismissedApprovalKey] = useState<string | null>(null);
    const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
    const [editingMessageText, setEditingMessageText] = useState("");
    const [freshMessageIds, setFreshMessageIds] = useState<Set<string>>(() => new Set());
    const [isResizing, setIsResizing] = useState(false);
    const [streamsByTab, setStreamsByTab] = useState<Record<string, TabStreamState>>({});

    const abortRefs = useRef<Record<string, AbortController>>({});
    const finishTimersRef = useRef<Record<string, number>>({});
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const feedContentRef = useRef<HTMLDivElement | null>(null);
    const stickToBottomRef = useRef(true);
    const showJumpBottomRef = useRef(false);
    const scrollRafRef = useRef<number | null>(null);
    const programmaticScrollUntilRef = useRef(0);
    const positionedSessionRef = useRef<string | null>(null);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    const paneRef = useRef<HTMLElement | null>(null);

    const enabled = open && !isOnAssistantPage;

    const { data: aiConfig } = useQuery({
        queryKey: ["ai-config"],
        queryFn: () => api.getAiConfig(),
        enabled,
        staleTime: 60_000,
    });

    const { data: profiles = [] } = useQuery({
        queryKey: ["ai-profiles"],
        queryFn: () => api.listAiProfiles(),
        enabled,
        staleTime: 30_000,
    });

    const { data: memories = [] } = useQuery({
        queryKey: ["ai-memories"],
        queryFn: () => api.listAiMemories(),
        enabled,
        staleTime: 30_000,
    });

    const { data: actorPersona } = useQuery({
        queryKey: ["ai-actor-persona"],
        queryFn: () => aiKnowledgeApi.getPersona(),
        enabled,
        staleTime: 30_000,
        retry: false,
    });
    const isHouseholdPersona = actorPersona?.persona === "household";

    const { data: sessions = [] } = useQuery({
        queryKey: ["ai-chat-sessions"],
        queryFn: api.listAiChatSessions,
        enabled,
        staleTime: 20_000,
    });

    const activeStream = activeTab ? streamsByTab[activeTab.id] : undefined;
    const isStreamingActive = Boolean(activeStream);

    const { data: rawMessages = [], isLoading: messagesLoading } = useQuery({
        queryKey: ["ai-chat-messages", activeSessionId],
        queryFn: () => (activeSessionId ? api.listAiChatMessages(activeSessionId) : Promise.resolve([])),
        enabled: enabled && Boolean(activeSessionId) && !isStreamingActive,
        staleTime: 10_000,
        refetchOnWindowFocus: false,
    });

    const messages = useMemo(() => dedupeMessages(rawMessages), [rawMessages]);

    const activeProfile = useMemo(
        () =>
            selectedProfileId && selectedProfileId !== "auto"
                ? (profiles.find((p) => p.id === selectedProfileId) ?? null)
                : null,
        [profiles, selectedProfileId],
    );

    const activeModelLabel = useMemo(() => {
        if (selectedProfileId === "auto") return "Auto";
        if (activeProfile) return activeProfile.name;
        return formatShortModelLabel(aiConfig?.provider, aiConfig?.chat_model);
    }, [selectedProfileId, activeProfile, aiConfig]);

    const pendingApprovals = useMemo(() => collectPendingApprovals(messages), [messages]);
    const approvalBatchKey = pendingApprovals.map((p) => `${p.messageId}:${p.traceIndex}`).join(",");
    const approvalTrayMinimized = Boolean(approvalBatchKey) && dismissedApprovalKey === approvalBatchKey;

    // Precompute previous user prompt per assistant message in O(N)
    const prevUserContentById = useMemo(() => {
        const map = new Map<string, string>();
        let lastUser: string | null = null;
        for (const msg of messages) {
            if (msg.role === "user") {
                lastUser = msg.content;
            } else if (lastUser !== null) {
                map.set(msg.id, lastUser);
            }
        }
        return map;
    }, [messages]);

    const filteredSessions = useMemo(() => {
        const q = historySearch.trim().toLowerCase();
        if (!q) return sessions.slice(0, 20);
        return sessions.filter((s) => (s.title || "").toLowerCase().includes(q)).slice(0, 20);
    }, [historySearch, sessions]);

    // Mutations for Pin, Fork, Delete Session
    const togglePinMut = useMutation({
        mutationFn: ({ messageId, pinned }: { messageId: string; pinned: boolean }) =>
            aiKnowledgeApi.setMessagePinned(messageId, pinned),
        onSuccess: (_res, vars) => {
            toast.ok(vars.pinned ? "Message pinned" : "Message unpinned");
            void qc.invalidateQueries({ queryKey: ["ai-chat-messages", activeSessionId] });
            void qc.invalidateQueries({ queryKey: ["ai-chat-pinned"] });
        },
        onError: () => toast.err("Could not update pin"),
    });

    const forkFromMut = useMutation({
        mutationFn: ({ sessionId, messageId }: { sessionId: string; messageId: string }) =>
            aiKnowledgeApi.forkSessionFrom(sessionId, messageId),
        onSuccess: (created) => {
            openSessionInTab(created.id, created.title || "Forked chat");
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
            toast.ok("Forked into a new tab");
        },
        onError: () => toast.err("Could not fork conversation"),
    });

    const deleteSessionMut = useMutation({
        mutationFn: (id: string) => api.deleteAiChatSession(id),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
        },
    });

    // Clean up rAF handles on unmount
    useEffect(() => {
        const timers = finishTimersRef.current;
        return () => {
            if (scrollRafRef.current !== null) {
                window.cancelAnimationFrame(scrollRafRef.current);
                scrollRafRef.current = null;
            }
            for (const tid of Object.values(timers)) {
                window.clearTimeout(tid);
            }
        };
    }, []);

    // Instant bottom positioning when opening or switching sessions
    useEffect(() => {
        if (!enabled) return;
        const el = scrollContainerRef.current;
        if (!el) return;
        const key = activeSessionId ?? activeTabId;
        if (positionedSessionRef.current !== key) {
            if (messages.length > 0 || !messagesLoading) {
                programmaticScrollUntilRef.current = performance.now() + 250;
                el.scrollTop = el.scrollHeight;
                positionedSessionRef.current = key;
                stickToBottomRef.current = true;
                if (showJumpBottomRef.current) {
                    showJumpBottomRef.current = false;
                    setShowJumpBottom(false);
                }
            }
        }
    }, [enabled, activeSessionId, activeTabId, messages.length, messagesLoading]);

    // Frame-rate-independent damped scroll-follow while streaming
    useEffect(() => {
        if (!enabled || !isStreamingActive) return;
        const container = scrollContainerRef.current;
        const content = feedContentRef.current;
        if (!container || !content || typeof ResizeObserver === "undefined") return;

        let rafId = 0;
        let lastFrameAt = performance.now();
        const glideToBottom = (now: number) => {
            if (!stickToBottomRef.current) return;
            const dtSecs = Math.min(0.05, Math.max(0.004, (now - lastFrameAt) / 1000));
            lastFrameAt = now;
            const target = container.scrollHeight - container.clientHeight;
            const gap = target - container.scrollTop;
            if (gap <= 1) {
                programmaticScrollUntilRef.current = performance.now() + 140;
                container.scrollTop = target;
                return;
            }
            programmaticScrollUntilRef.current = performance.now() + 220;
            const step = Math.max(1.5, gap * (1 - Math.exp(-15 * dtSecs)));
            container.scrollTop += Math.min(gap, step);
            rafId = window.requestAnimationFrame(glideToBottom);
        };

        if (stickToBottomRef.current) {
            lastFrameAt = performance.now();
            rafId = window.requestAnimationFrame(glideToBottom);
        }

        const ro = new ResizeObserver(() => {
            if (!stickToBottomRef.current) return;
            window.cancelAnimationFrame(rafId);
            lastFrameAt = performance.now();
            rafId = window.requestAnimationFrame(glideToBottom);
        });
        ro.observe(content);
        return () => {
            ro.disconnect();
            window.cancelAnimationFrame(rafId);
        };
    }, [enabled, isStreamingActive]);

    // Focus composer when opening or switching tabs
    useEffect(() => {
        if (!enabled || !activeTabId) return;
        const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
        return () => window.clearTimeout(timer);
    }, [enabled, activeTabId]);

    // Escape closes pane unless a modal is open
    useEffect(() => {
        if (!enabled || memoryOpen || settingsOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                if (modelMenuOpen) {
                    setModelMenuOpen(false);
                } else if (historyOpen) {
                    setHistoryOpen(false);
                } else {
                    closeChat();
                }
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [enabled, memoryOpen, settingsOpen, modelMenuOpen, historyOpen, closeChat]);

    // Drag-to-resize handler on the left hairline edge
    const handleResizePointerDown = useCallback(
        (e: React.PointerEvent<HTMLDivElement>) => {
            e.preventDefault();
            const startX = e.clientX;
            const startWidth = paneWidth;
            setIsResizing(true);
            document.body.style.cursor = "col-resize";
            document.body.style.userSelect = "none";

            const shellEl = paneRef.current?.closest<HTMLElement>('[data-skin-slot="shell"]');

            const onMove = (ev: PointerEvent) => {
                const delta = startX - ev.clientX;
                const clamped = Math.max(
                    AI_PANE_MIN_WIDTH,
                    Math.min(AI_PANE_MAX_WIDTH, Math.round(startWidth + delta)),
                );
                if (paneRef.current) {
                    paneRef.current.style.width = `${clamped}px`;
                }
                if (shellEl) {
                    shellEl.style.setProperty("--ai-pane-offset", `${clamped}px`);
                }
            };

            const onUp = (ev: PointerEvent) => {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
                document.body.style.cursor = "";
                document.body.style.userSelect = "";
                setIsResizing(false);
                const finalWidth = Math.max(
                    AI_PANE_MIN_WIDTH,
                    Math.min(AI_PANE_MAX_WIDTH, Math.round(startWidth + (startX - ev.clientX))),
                );
                setPaneWidth(finalWidth);
            };

            window.addEventListener("pointermove", onMove);
            window.addEventListener("pointerup", onUp);
        },
        [paneWidth, setPaneWidth],
    );

    const smoothScrollToBottom = useCallback(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        stickToBottomRef.current = true;
        programmaticScrollUntilRef.current = performance.now() + 750;
        if (showJumpBottomRef.current) {
            showJumpBottomRef.current = false;
            setShowJumpBottom(false);
        }
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }, []);

    const handleFeedScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        const el = e.currentTarget;
        if (scrollRafRef.current !== null) return;
        scrollRafRef.current = window.requestAnimationFrame(() => {
            scrollRafRef.current = null;
            const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            const inProgrammaticScroll = performance.now() < programmaticScrollUntilRef.current;
            if (distFromBottom < 56) {
                stickToBottomRef.current = true;
                if (showJumpBottomRef.current) {
                    showJumpBottomRef.current = false;
                    setShowJumpBottom(false);
                }
            } else if (!inProgrammaticScroll) {
                stickToBottomRef.current = distFromBottom < 80;
                const nextShow = showJumpBottomRef.current ? distFromBottom > 40 : distFromBottom > 110;
                if (nextShow !== showJumpBottomRef.current) {
                    showJumpBottomRef.current = nextShow;
                    setShowJumpBottom(nextShow);
                }
            }
        });
    }, []);

    const commitFinishedTabStream = useCallback(
        (
            tabId: string,
            res: { session: AiChatSession; user_message: AiChatMessage; assistant_message: AiChatMessage },
        ) => {
            if (finishTimersRef.current[tabId] !== undefined) {
                window.clearTimeout(finishTimersRef.current[tabId]);
                delete finishTimersRef.current[tabId];
            }
            qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", res.session.id], (prev = []) =>
                dedupeMessages([...prev, res.user_message, res.assistant_message]),
            );
            setFreshMessageIds((prev) => {
                const next = new Set(prev);
                next.add(res.assistant_message.id);
                return next;
            });
            setStreamsByTab((prev) => {
                const copy = { ...prev };
                delete copy[tabId];
                return copy;
            });
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["ai-memories"] });
            void qc.invalidateQueries({ queryKey: ["ai-memory-bank-health"] });
        },
        [qc],
    );

    const handleStop = useCallback(
        (tabId: string) => {
            abortRefs.current[tabId]?.abort();
            delete abortRefs.current[tabId];
            if (finishTimersRef.current[tabId] !== undefined) {
                window.clearTimeout(finishTimersRef.current[tabId]);
                delete finishTimersRef.current[tabId];
            }
            setTabStreaming(tabId, false);
            setStreamsByTab((prev) => {
                const copy = { ...prev };
                delete copy[tabId];
                return copy;
            });
        },
        [setTabStreaming],
    );

    const handleUploadFiles = useCallback(async (rawFiles: FileList | File[]) => {
        const list = Array.from(rawFiles);
        if (list.length === 0) return;
        setIsUploadingFile(true);
        try {
            for (const f of list.slice(0, 4)) {
                const uploaded = await api.uploadAiChatFile(f);
                setUploadedFiles((prev) => [...prev, uploaded]);
            }
        } catch (err) {
            toast.err((err as Error)?.message || "Could not upload file");
        } finally {
            setIsUploadingFile(false);
        }
    }, []);

    const handleSend = useCallback(
        async (rawText?: string) => {
            if (!activeTab) return;
            const baseText = (rawText ?? input).trim();
            if ((!baseText && uploadedFiles.length === 0) || streamsByTab[activeTab.id]) return;

            const tabId = activeTab.id;
            const uploadTokens = uploadedFiles
                .map((u) => `[[upload:${u.kind}|${u.upload_id}|${u.filename}]]`)
                .join(" ");
            const contextPrefix = attachedContext
                .map((c) => `[Attached ${c.kind}: ${c.label}${c.slug ? ` (${c.slug})` : ""}]`)
                .join(" ");
            const focusPrefix =
                focusMode === "sre"
                    ? "[Focus: SRE & Infrastructure Diagnostics] "
                    : focusMode === "home"
                      ? "[Focus: Household & Smart Home Control] "
                      : focusMode === "concise"
                        ? "[Focus: Concise direct answer] "
                        : "";
            const composedText = [contextPrefix, uploadTokens, `${focusPrefix}${baseText}`]
                .filter((part) => part.trim().length > 0)
                .join(" ")
                .trim();
            const displayText = [uploadTokens, baseText].filter(Boolean).join(" ").trim() || baseText;

            setInput("");
            setUploadedFiles([]);
            setAttachedContext([]);
            setHistoryOpen(false);
            setModelMenuOpen(false);
            stickToBottomRef.current = true;
            programmaticScrollUntilRef.current = performance.now() + 900;
            if (showJumpBottomRef.current) {
                showJumpBottomRef.current = false;
                setShowJumpBottom(false);
            }
            if (inputRef.current) {
                inputRef.current.style.height = "";
            }

            setTabStreaming(tabId, true);
            const startedAtMs = Date.now();
            setStreamsByTab((prev) => ({
                ...prev,
                [tabId]: {
                    userText: displayText,
                    startedAtMs,
                    thinkingMs: null,
                    status: "Thinking…",
                    thoughts: [],
                    activeTool: null,
                    loadedModules: [],
                    memoryBankMeta: null,
                    learnedMemories: [],
                    plan: null,
                    traces: [],
                    deltaText: "",
                    finishingResponse: null,
                },
            }));

            const controller = new AbortController();
            abortRefs.current[tabId] = controller;

            try {
                let sessionId = activeTab.sessionId;
                const cleanTitleSource = baseText || uploadedFiles[0]?.filename || "New chat";
                const shortTitle =
                    cleanTitleSource.length > 32 ? `${cleanTitleSource.slice(0, 32)}…` : cleanTitleSource;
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
                const mergedPinned = Array.from(
                    new Set([...pinnedModules, ...(includePageContext ? pageCtx.pinnedModules : [])]),
                );

                let receivedDone = false;
                await api.streamAiChatMessage(
                    sessionId,
                    composedText,
                    selectedProfileId,
                    (ev) => {
                        if (ev.type === "done") {
                            receivedDone = true;
                            const res = ev.response;
                            setStreamsByTab((prev) => {
                                const cur = prev[tabId];
                                if (!cur) return prev;
                                const finalText = res.assistant_message.content || cur.deltaText;
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        status: "",
                                        activeTool: null,
                                        deltaText: finalText,
                                        traces: res.assistant_message.tool_calls ?? cur.traces,
                                        finishingResponse: res,
                                    },
                                };
                            });
                            // Fallback safety commit in case reply text is empty or SmoothStreamingReply already caught up
                            finishTimersRef.current[tabId] = window.setTimeout(() => {
                                commitFinishedTabStream(tabId, res);
                            }, 1600);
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
                            if (ev.type === "memory_learned") {
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        learnedMemories: [...cur.learnedMemories, ev.memory],
                                    },
                                };
                            }
                            if (ev.type === "plan") {
                                return {
                                    ...prev,
                                    [tabId]: {
                                        ...cur,
                                        plan: { title: ev.title, steps: ev.steps },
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
                    mergedPinned.length > 0 ? mergedPinned : undefined,
                    taskMode,
                    undefined,
                    appContext,
                );

                if (!receivedDone) {
                    await qc.invalidateQueries({ queryKey: ["ai-chat-messages", sessionId] });
                    void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
                    setStreamsByTab((prev) => {
                        const copy = { ...prev };
                        delete copy[tabId];
                        return copy;
                    });
                }
            } catch (err) {
                if ((err as Error)?.name !== "AbortError") {
                    toast.err((err as Error)?.message || "Sentinel AI request failed");
                }
                setStreamsByTab((prev) => {
                    const copy = { ...prev };
                    delete copy[tabId];
                    return copy;
                });
            } finally {
                delete abortRefs.current[tabId];
                setTabStreaming(tabId, false);
            }
        },
        [
            activeTab,
            attachedContext,
            bindTabSession,
            commitFinishedTabStream,
            focusMode,
            includePageContext,
            input,
            pageCtx.label,
            pageCtx.pinnedModules,
            pathname,
            pinnedModules,
            qc,
            selectedProfileId,
            setTabStreaming,
            streamsByTab,
            taskMode,
            uploadedFiles,
        ],
    );

    const handleSaveEditAndRerun = useCallback(
        async (messageId: string, nextText: string) => {
            if (!activeSessionId || !nextText.trim()) return;
            try {
                await aiKnowledgeApi.truncateSessionFrom(activeSessionId, messageId);
                setEditingMessageId(null);
                setEditingMessageText("");
                await qc.invalidateQueries({ queryKey: ["ai-chat-messages", activeSessionId] });
                void handleSend(nextText.trim());
            } catch {
                toast.err("Could not edit and re-run message");
            }
        },
        [activeSessionId, handleSend, qc],
    );

    const handleExportMarkdown = useCallback(() => {
        if (messages.length === 0) return;
        const title = activeTab?.title || "Sentinel AI Conversation";
        const md = [
            `# ${title}`,
            "",
            ...messages.map((m) =>
                m.role === "user"
                    ? `## You\n\n${stripContextPrefix(m.content).trim()}\n`
                    : `## Sentinel\n\n${m.content.trim()}\n`,
            ),
        ].join("\n");
        const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "sentinel-chat"}.md`;
        a.click();
        URL.revokeObjectURL(url);
        toast.ok("Exported chat to Markdown");
    }, [activeTab?.title, messages]);

    const togglePinModule = useCallback((slug: string) => {
        setPinnedModules((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));
    }, []);

    const openSettings = useCallback(() => {
        setSettingsKey((k) => k + 1);
        setSettingsOpen(true);
    }, []);

    // Stable callbacks for memoized message rows
    const handleOpenMemory = useCallback(() => setMemoryOpen(true), []);
    const handleRefreshSession = useCallback(() => {
        void qc.invalidateQueries({ queryKey: ["ai-chat-messages", activeSessionId] });
        void qc.invalidateQueries({ queryKey: ["resources"] });
    }, [qc, activeSessionId]);
    const handleStartEdit = useCallback((id: string, seed: string) => {
        setEditingMessageId(id);
        setEditingMessageText(seed);
    }, []);
    const handleCancelEdit = useCallback(() => setEditingMessageId(null), []);
    const handleSaveEdit = useCallback(
        (id: string, nextText: string) => {
            void handleSaveEditAndRerun(id, nextText);
        },
        [handleSaveEditAndRerun],
    );
    const handleTogglePin = useCallback(
        (messageId: string, pinned: boolean) => {
            togglePinMut.mutate({ messageId, pinned });
        },
        [togglePinMut],
    );
    const handleFork = useCallback(
        (messageId: string) => {
            if (!activeSessionId) return;
            forkFromMut.mutate({ sessionId: activeSessionId, messageId });
        },
        [activeSessionId, forkFromMut],
    );
    const handleRegenerate = useCallback(
        (prompt: string) => {
            void handleSend(prompt);
        },
        [handleSend],
    );
    const handleSaveToRunbook = useCallback(() => {
        void handleSend(
            "Based on our last answer, check the relevant Infrastructure Runbook page and propose a clean update using runbook_upsert so our docs stay up to date.",
        );
    }, [handleSend]);

    const canSend =
        (input.trim().length > 0 || uploadedFiles.length > 0) && !isStreamingActive && !isUploadingFile;

    if (!open || !activeTab || isOnAssistantPage) {
        return (
            <>
                <MemoryManagerModal
                    open={memoryOpen}
                    onOpenChange={setMemoryOpen}
                    pinnedSlugs={pinnedModules}
                    onTogglePin={togglePinModule}
                />
                <ModelSettingsAndProfilesModal
                    key={settingsKey}
                    open={settingsOpen}
                    onOpenChange={setSettingsOpen}
                    aiConfig={aiConfig}
                    profiles={profiles}
                />
            </>
        );
    }

    const lastMessage = messages[messages.length - 1];
    const hideLiveUserBubble =
        Boolean(activeStream) &&
        lastMessage?.role === "user" &&
        stripContextPrefix(lastMessage.content).trim() === activeStream?.userText.trim();

    return (
        <>
            <aside
                ref={paneRef}
                aria-label="Sentinel AI Side Pane"
                data-testid="desktop-ai-side-pane"
                style={{ width: `${paneWidth}px` }}
                className={`sentinel-pane-in absolute inset-y-0 right-0 z-40 hidden max-w-[calc(100vw-4rem)] flex-col border-l border-[var(--border-subtle)]/90 bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-[-16px_0_48px_rgba(0,0,0,0.32)] md:flex xl:static xl:z-20 xl:h-full xl:shrink-0 xl:shadow-none ${
                    isResizing ? "" : "transition-[width] duration-150"
                }`}
            >
                {/* Drag-to-resize hairline handle on the left border */}
                <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize Sentinel AI pane"
                    title="Drag to resize · Double-click to reset width"
                    onPointerDown={handleResizePointerDown}
                    onDoubleClick={() => setPaneWidth(AI_PANE_DEFAULT_WIDTH)}
                    className="group absolute inset-y-0 -left-1.5 z-30 w-3 cursor-col-resize"
                >
                    <span
                        aria-hidden="true"
                        className="mx-auto block h-full w-0.5 bg-transparent transition-colors group-hover:bg-[var(--accent)]/60"
                    />
                </div>

                {/* Calm, Crisp Side-Pane Header */}
                <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Sparkles className="h-3.5 w-3.5" />
                        </span>
                        <div className="min-w-0">
                            <div className="truncate text-[13px] font-bold leading-tight text-[var(--text-primary)]">
                                {activeTab.title}
                            </div>
                            <button
                                type="button"
                                onClick={() => setIncludePageContext(!includePageContext)}
                                title={
                                    includePageContext
                                        ? `Sharing live context from ${dockContextLabel} — click to pause`
                                        : "Page context paused — click to include live page context"
                                }
                                className={`mt-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full text-[10.5px] font-medium transition ${
                                    includePageContext
                                        ? "text-[var(--accent)] hover:brightness-110"
                                        : "text-[var(--text-muted)] line-through opacity-75 hover:opacity-100"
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
                            aria-expanded={historyOpen}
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
                            title={wide ? "Standard width" : "Wide pane"}
                            aria-label={wide ? "Standard width" : "Wide pane"}
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            {wide ? (
                                <Minimize2 className="h-3.5 w-3.5" />
                            ) : (
                                <Maximize2 className="h-3.5 w-3.5" />
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={closeChat}
                            title="Hide Sentinel AI pane"
                            aria-label="Hide Sentinel AI pane"
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </header>

                {/* Searchable Recent Conversations Switcher */}
                {historyOpen && (
                    <div className="max-h-60 shrink-0 space-y-2 overflow-y-auto border-b border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-2.5">
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                type="text"
                                value={historySearch}
                                onChange={(e) => setHistorySearch(e.target.value)}
                                placeholder="Filter recent chats…"
                                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-2.5 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                        {filteredSessions.length === 0 ? (
                            <p className="px-2 py-2 text-center text-xs text-[var(--text-muted)]">
                                {historySearch.trim()
                                    ? "No matching chats."
                                    : "No previous conversations yet."}
                            </p>
                        ) : (
                            <div className="space-y-0.5">
                                {filteredSessions.map((s) => (
                                    <div
                                        key={s.id}
                                        className={`group flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
                                            activeSessionId === s.id
                                                ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => {
                                                openSessionInTab(s.id, s.title || "Chat");
                                                setHistoryOpen(false);
                                            }}
                                            className="min-w-0 flex-1 cursor-pointer truncate text-left"
                                        >
                                            {s.title || "Untitled conversation"}
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={`Delete ${s.title || "conversation"}`}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                deleteSessionMut.mutate(s.id);
                                            }}
                                            className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)] group-hover:opacity-100"
                                        >
                                            <Trash2 className="h-3 w-3" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* Active Timers & Live Event Pulse */}
                <ActiveTimersPillBar />
                <AssistantLivePulseBar onInvestigate={handleRegenerate} />

                {/* Memoized, Smooth-Scrolling Message Feed */}
                <div className="relative flex min-h-0 flex-1 flex-col">
                    <div
                        ref={scrollContainerRef}
                        onWheel={(e) => {
                            if (e.deltaY < 0) {
                                programmaticScrollUntilRef.current = 0;
                                stickToBottomRef.current = false;
                            }
                        }}
                        onScroll={handleFeedScroll}
                        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3.5"
                    >
                        <div ref={feedContentRef} className="space-y-4 pb-2">
                            {messagesLoading && messages.length === 0 ? (
                                <div className="space-y-2.5">
                                    <div className="h-12 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/60" />
                                    <div className="h-16 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/40" />
                                </div>
                            ) : messages.length === 0 && !activeStream ? (
                                <div className="flex flex-col justify-between gap-5 py-4">
                                    <div className="space-y-1.5 pt-2 text-center">
                                        <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]">
                                            <Sparkles className="h-5 w-5" />
                                        </span>
                                        <h3 className="text-[14.5px] font-bold tracking-tight text-[var(--text-primary)]">
                                            Sentinel AI
                                        </h3>
                                        <p className="mx-auto max-w-[300px] text-[12px] leading-relaxed text-[var(--text-muted)]">
                                            Control devices, inspect live Telemetry &amp; Loki logs, query
                                            your Living Memory Bank, or update your Runbook right beside{" "}
                                            <span className="font-medium text-[var(--text-secondary)]">
                                                {dockContextLabel}
                                            </span>
                                            .
                                        </p>
                                    </div>

                                    <div className="space-y-1.5">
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
                                    {messages.map((m, msgIdx) => {
                                        const deferred = msgIdx < messages.length - 4;
                                        if (m.role === "user") {
                                            const isEditingThis = editingMessageId === m.id;
                                            return (
                                                <AssistantUserMessageRow
                                                    key={m.id}
                                                    message={m}
                                                    deferred={deferred}
                                                    isHighlighted={false}
                                                    isStreamingActive={isStreamingActive}
                                                    isEditing={isEditingThis}
                                                    editingText={isEditingThis ? editingMessageText : ""}
                                                    onStartEdit={handleStartEdit}
                                                    onChangeEditingText={setEditingMessageText}
                                                    onCancelEdit={handleCancelEdit}
                                                    onSaveEdit={handleSaveEdit}
                                                />
                                            );
                                        }
                                        return (
                                            <AssistantReplyMessageRow
                                                key={m.id}
                                                message={m}
                                                deferred={deferred}
                                                isFresh={freshMessageIds.has(m.id)}
                                                isHighlighted={false}
                                                isLatestAssistant={
                                                    msgIdx === messages.length - 1 && !isStreamingActive
                                                }
                                                isStreamingActive={isStreamingActive}
                                                canFork={Boolean(activeSessionId)}
                                                prevUserContent={prevUserContentById.get(m.id) ?? null}
                                                onOpenMemory={handleOpenMemory}
                                                onRefreshSession={handleRefreshSession}
                                                onTogglePin={handleTogglePin}
                                                onFork={handleFork}
                                                onRegenerate={handleRegenerate}
                                                onSaveToRunbook={handleSaveToRunbook}
                                                onFollowUp={handleRegenerate}
                                            />
                                        );
                                    })}

                                    {/* Real-Time Streaming Turn */}
                                    {activeStream && (
                                        <div className="space-y-3">
                                            {!hideLiveUserBubble && (
                                                <div className="sentinel-msg-enter flex justify-end">
                                                    <div className="max-w-[85%] rounded-[20px] rounded-br-md bg-[var(--accent)] px-3.5 py-2 text-[13.5px] leading-[1.45] whitespace-pre-wrap text-[var(--accent-fg)] shadow-xs">
                                                        {activeStream.userText.replace(
                                                            /\[\[upload:([a-z]+)\|([^|\]]+)\|([^\]]+)\]\]\s*/g,
                                                            "",
                                                        ) || (
                                                            <span className="inline-flex items-center gap-1.5">
                                                                <FileText className="h-3.5 w-3.5" />
                                                                Attached file
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            )}

                                            <div className="space-y-2.5">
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

                                                {activeStream.plan && activeStream.plan.steps.length > 0 && (
                                                    <LiveTaskPlanCard
                                                        title={activeStream.plan.title}
                                                        steps={activeStream.plan.steps}
                                                    />
                                                )}

                                                {activeStream.deltaText && (
                                                    <div className="rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-3.5 py-3">
                                                        <SmoothStreamingReply
                                                            text={activeStream.deltaText}
                                                            isDone={activeStream.finishingResponse !== null}
                                                            onCatchUp={() => {
                                                                if (activeStream.finishingResponse) {
                                                                    commitFinishedTabStream(
                                                                        activeTab.id,
                                                                        activeStream.finishingResponse,
                                                                    );
                                                                }
                                                            }}
                                                            render={renderStreamingMarkdown}
                                                        />
                                                    </div>
                                                )}

                                                {activeStream.traces.length > 0 && (
                                                    <AssistantRichCards
                                                        traces={activeStream.traces}
                                                        dockedApprovals
                                                        onOpenMemory={handleOpenMemory}
                                                    />
                                                )}

                                                {activeStream.learnedMemories.map((mem) => (
                                                    <button
                                                        key={mem.id}
                                                        type="button"
                                                        onClick={handleOpenMemory}
                                                        className="flex w-full cursor-pointer items-center gap-2 rounded-xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/45 px-2.5 py-1.5 text-left text-[11.5px] font-semibold text-[var(--accent)]"
                                                    >
                                                        <Brain className="h-3.5 w-3.5 shrink-0" />
                                                        <span className="truncate">
                                                            Remembered: {mem.content}
                                                        </span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                    {/* Floating Bottom-Right Jump-to-Latest Chevron */}
                    <div className="pointer-events-none absolute right-3.5 bottom-3 z-20">
                        <button
                            type="button"
                            aria-label="Jump to latest messages"
                            aria-hidden={!showJumpBottom}
                            tabIndex={showJumpBottom ? 0 : -1}
                            data-visible={showJumpBottom ? "true" : "false"}
                            onClick={() => {
                                hapticTap("light");
                                smoothScrollToBottom();
                            }}
                            className="sentinel-jump-bubble relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-strong)]/75 bg-[var(--bg-surface-solid)]/95 text-[var(--text-primary)] shadow-[var(--shadow-md)] hover:border-[var(--accent)]/65 hover:text-[var(--accent)]"
                        >
                            <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
                            {activeStream && (
                                <span
                                    aria-hidden="true"
                                    className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-surface-solid)]"
                                />
                            )}
                        </button>
                    </div>
                </div>

                {/* Docked Action Approval Tray rising directly off the composer */}
                {!isStreamingActive && pendingApprovals.length > 0 && (
                    <AssistantApprovalTray
                        items={pendingApprovals}
                        minimized={approvalTrayMinimized}
                        onSetMinimized={(next) => setDismissedApprovalKey(next ? approvalBatchKey : null)}
                        onApproved={() => {
                            setDismissedApprovalKey(null);
                            handleRefreshSession();
                        }}
                    />
                )}

                {/* Flagship Agentic Composer + Integrated Pane Controls Strip */}
                <AssistantComposer
                    inputText={input}
                    onChangeInput={setInput}
                    textareaRef={inputRef}
                    canSend={canSend}
                    isStreaming={isStreamingActive}
                    taskMode={taskMode}
                    onToggleTaskMode={() => {
                        hapticTap("light");
                        setTaskMode((v) => !v);
                    }}
                    pinnedModules={pinnedModules}
                    onTogglePinModule={togglePinModule}
                    attachedContext={attachedContext}
                    onAddContext={(chip) =>
                        setAttachedContext((prev) =>
                            prev.some((c) => c.id === chip.id) ? prev : [...prev, chip],
                        )
                    }
                    onRemoveContext={(id) => setAttachedContext((prev) => prev.filter((c) => c.id !== id))}
                    speechSupported={false}
                    isListening={false}
                    isTranscribing={false}
                    recordingSecs={0}
                    onVoicePointerDown={() => {}}
                    onVoicePointerUp={() => {}}
                    onToggleVoice={() => {}}
                    onStopVoice={() => {}}
                    onStopStream={() => handleStop(activeTab.id)}
                    onSubmit={(override) => void handleSend(override)}
                    uploadedFiles={uploadedFiles}
                    isUploadingFile={isUploadingFile}
                    onUploadFiles={(files) => void handleUploadFiles(files)}
                    onRemoveUpload={(id) =>
                        setUploadedFiles((prev) => prev.filter((u) => u.upload_id !== id))
                    }
                    focusMode={focusMode}
                    onSetFocusMode={(mode) => {
                        hapticTap("light");
                        setFocusMode(mode);
                    }}
                    usageSlot={
                        <AssistantUsageRing
                            sessionId={activeSessionId}
                            messages={messages}
                            aiConfig={aiConfig}
                            activeModelLabel={activeModelLabel}
                            activeProvider={activeProfile?.provider ?? aiConfig?.provider}
                            activeModelId={activeProfile?.chat_model ?? aiConfig?.chat_model}
                            memoriesCount={memories.length}
                            pinnedModulesCount={pinnedModules.length}
                            onOpenBrain={handleOpenMemory}
                            onNewChat={() => openNewTab()}
                        />
                    }
                    paneControlsSlot={
                        <>
                            {/* Model Switcher */}
                            <div className="relative min-w-0 max-w-full">
                                <HapticTapButton
                                    hapticStyle="light"
                                    onClick={() => setModelMenuOpen((v) => !v)}
                                    ariaExpanded={modelMenuOpen}
                                    ariaLabel="Switch AI model"
                                    className="inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.98]"
                                >
                                    <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span className="max-w-[130px] truncate">{activeModelLabel}</span>
                                    <ChevronDown
                                        className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${
                                            modelMenuOpen ? "rotate-180" : ""
                                        }`}
                                    />
                                </HapticTapButton>

                                {modelMenuOpen && (
                                    <>
                                        <div
                                            className="fixed inset-0 z-40"
                                            onClick={() => setModelMenuOpen(false)}
                                        />
                                        <div className="sentinel-elevated-panel sentinel-popover-in absolute bottom-full left-0 z-50 mb-2 w-72 rounded-2xl border border-[var(--border-subtle)] p-1.5 shadow-2xl">
                                            <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                Switch Model
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSelectedProfileId("auto");
                                                    setModelMenuOpen(false);
                                                    toast.info("Smart Auto Routing enabled");
                                                }}
                                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition ${
                                                    selectedProfileId === "auto"
                                                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                }`}
                                            >
                                                <div className="min-w-0">
                                                    <div className="truncate">Auto (Smart Routing)</div>
                                                    <div className="truncate text-[10px] text-[var(--text-muted)]">
                                                        Fast for home ops · Deep for SRE &amp; diffs
                                                    </div>
                                                </div>
                                                {selectedProfileId === "auto" && (
                                                    <Check className="h-3.5 w-3.5 shrink-0" />
                                                )}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSelectedProfileId(null);
                                                    setModelMenuOpen(false);
                                                }}
                                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition ${
                                                    selectedProfileId === null
                                                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                }`}
                                            >
                                                <span className="truncate">
                                                    Active Default (
                                                    {formatShortModelLabel(
                                                        aiConfig?.provider,
                                                        aiConfig?.chat_model,
                                                    )}
                                                    )
                                                </span>
                                                {selectedProfileId === null && (
                                                    <Check className="h-3.5 w-3.5 shrink-0" />
                                                )}
                                            </button>
                                            {profiles.map((p) => (
                                                <button
                                                    key={p.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedProfileId(p.id);
                                                        setModelMenuOpen(false);
                                                        toast.info(`Switched model to ${p.name}`);
                                                    }}
                                                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition ${
                                                        selectedProfileId === p.id
                                                            ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                                    }`}
                                                >
                                                    <div className="min-w-0">
                                                        <div className="truncate">{p.name}</div>
                                                        <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                                                            {p.provider} · {p.chat_model}
                                                        </div>
                                                    </div>
                                                    {selectedProfileId === p.id && (
                                                        <Check className="h-3.5 w-3.5 shrink-0" />
                                                    )}
                                                </button>
                                            ))}
                                            <div className="mt-1 border-t border-[var(--border-subtle)]/70 pt-1">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setModelMenuOpen(false);
                                                        openSettings();
                                                    }}
                                                    className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-[12px] font-semibold text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                                                >
                                                    <Settings2 className="h-3.5 w-3.5" />
                                                    <span>Configure / Upgrade Models…</span>
                                                </button>
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>

                            {/* Right Controls: Operator Triage, Living Memory Brain, Export, Settings */}
                            <div className="flex min-w-0 items-center gap-1">
                                <AssistantTriageDrawer
                                    hiddenInHouseholdMode={isHouseholdPersona}
                                    onInvestigateInChat={handleRegenerate}
                                />

                                <HapticTapButton
                                    hapticStyle="light"
                                    onClick={handleOpenMemory}
                                    title="Living Memory Bank, Graph & Vector DB"
                                    ariaLabel="Living Memory Bank, Graph and Vector DB"
                                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <Brain className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>Brain</span>
                                </HapticTapButton>

                                {messages.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={handleExportMarkdown}
                                        title="Export conversation as Markdown"
                                        aria-label="Export conversation as Markdown"
                                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <Download className="h-3.5 w-3.5" />
                                    </button>
                                )}

                                <button
                                    type="button"
                                    onClick={openSettings}
                                    title="Model & Prompt Settings"
                                    aria-label="Model & Prompt Settings"
                                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <Settings2 className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </>
                    }
                />
            </aside>

            {/* Living Memory Bank, Graph & Vector DB Modal */}
            <MemoryManagerModal
                open={memoryOpen}
                onOpenChange={setMemoryOpen}
                pinnedSlugs={pinnedModules}
                onTogglePin={togglePinModule}
            />

            {/* Model Profiles & Prompt Settings Modal */}
            <ModelSettingsAndProfilesModal
                key={settingsKey}
                open={settingsOpen}
                onOpenChange={setSettingsOpen}
                aiConfig={aiConfig}
                profiles={profiles}
            />
        </>
    );
}
