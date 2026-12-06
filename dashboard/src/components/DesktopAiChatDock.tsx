import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
    ArrowUp,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Compass,
    ExternalLink,
    History,
    Loader2,
    Maximize2,
    Minimize2,
    Plus,
    Sparkles,
    Square,
    Wrench,
    X,
} from "lucide-react";
import { api, type AiChatMessage, type AiToolTrace, type LoadedModuleBadge } from "../api/client";
import { useAiDockStore } from "../store/aiDockStore";
import { toast } from "../store/toastStore";
import { AssistantRichCards } from "./AssistantRichCards";
import { Badge } from "./ui";

export interface PageAiContext {
    label: string;
    summary: string;
    pinnedModules: string[];
    prompts: string[];
}

export function describePageAiContext(pathname: string): PageAiContext {
    if (pathname === "/" || pathname.startsWith("/workspace")) {
        return {
            label: "Home Workspace",
            summary: "Main household dashboard with widgets, weather, lights, and quick controls",
            pinnedModules: [],
            prompts: [
                "Give me a quick household status summary",
                "What lights are currently on?",
                "Any alerts or maintenance due this week?",
            ],
        };
    }
    if (pathname.startsWith("/lights")) {
        return {
            label: "Lights & Scenes",
            summary: "Smart lighting, Hue/LIFX/Matter rooms, dimmers, and scenes",
            pinnedModules: ["smart_home"],
            prompts: [
                "Which lights are currently on?",
                "Turn off all downstairs lights",
                "Set the living room to a warm evening scene",
            ],
        };
    }
    if (pathname.startsWith("/climate")) {
        return {
            label: "Climate & HVAC",
            summary: "Thermostats, room temperature sensors, humidity, and HVAC runtime",
            pinnedModules: ["smart_home"],
            prompts: [
                "Show temperatures across every room",
                "How much has the HVAC run today?",
                "Check humidity levels around the house",
            ],
        };
    }
    if (pathname.startsWith("/weather") || pathname.startsWith("/radar")) {
        return {
            label: pathname.startsWith("/radar") ? "Live Doppler Radar" : "Weather & Forecast",
            summary: "Local weather forecast, Doppler radar, air quality, and outdoor sensors",
            pinnedModules: [],
            prompts: [
                "Check outdoor sensors and home climate vs outside",
                "Remind me of any weather-sensitive maintenance",
                "Summarize today's home & comfort status",
            ],
        };
    }
    if (pathname.startsWith("/security")) {
        return {
            label: "Cameras & Security",
            summary: "UniFi Protect cameras, smart detections, door/window sensors, and locks",
            pinnedModules: ["security"],
            prompts: [
                "What happened at the front door in the last 24 hours?",
                "Are any doors, windows, or locks open?",
                "Summarize recent camera detections",
            ],
        };
    }
    if (pathname.startsWith("/network")) {
        return {
            label: "Network & UniFi",
            summary: "UniFi gateway, switches, PoE budget, Wi-Fi clients, and WAN health",
            pinnedModules: ["network"],
            prompts: [
                "How is network & WAN health right now?",
                "Which PoE ports or devices are drawing the most power?",
                "Are any critical network devices offline?",
            ],
        };
    }
    if (pathname.startsWith("/house")) {
        return {
            label: "House Operations",
            summary: "Home assets, appliances, electrical panels, manuals, and maintenance binder",
            pinnedModules: ["house"],
            prompts: [
                "What maintenance tasks are due soon?",
                "Search my house manuals for filter sizes",
                "Summarize key house assets and warranties",
            ],
        };
    }
    if (pathname.startsWith("/stats")) {
        return {
            label: "Energy & Stats",
            summary: "HVAC runtime, PoE energy draw, cost estimates, and home analytics",
            pinnedModules: [],
            prompts: [
                "How much are PoE and HVAC costing this month?",
                "Compare today's runtime to this week",
                "Find the biggest energy consumers",
            ],
        };
    }
    if (pathname.startsWith("/automations")) {
        return {
            label: "Automations",
            summary: "Household schedules, triggers, scenes, and automated routines",
            pinnedModules: ["smart_home"],
            prompts: [
                "List my active automations and recent runs",
                "Help me design a bedtime routine",
                "Are any automations failing?",
            ],
        };
    }
    if (pathname.startsWith("/reader")) {
        return {
            label: "News Reader",
            summary: "RSS feeds and unread household news briefings",
            pinnedModules: [],
            prompts: [
                "Summarize my top unread RSS stories",
                "Highlight any important tech or local headlines",
            ],
        };
    }
    const clean = pathname.replace(/^\//, "").split("/")[0] || "Sentinel";
    const label = clean.charAt(0).toUpperCase() + clean.slice(1);
    return {
        label,
        summary: `Sentinel ${label} view (${pathname})`,
        pinnedModules: [],
        prompts: [
            "Give me a household overview",
            "List all sensors and current states",
            "Check if anything needs attention",
        ],
    };
}

interface TabStreamState {
    userText: string;
    status: string;
    loadedModules: LoadedModuleBadge[];
    traces: AiToolTrace[];
    deltaText: string;
}

function renderDockMarkdown(text: string) {
    const paragraphs = text.split(/\n{2,}/);
    return (
        <div className="space-y-1.5 text-[12.5px] leading-relaxed break-words">
            {paragraphs.map((para, idx) => {
                const lines = para.split("\n");
                return (
                    <div key={idx} className="space-y-0.5">
                        {lines.map((line, lIdx) => {
                            const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
                            return (
                                <p key={lIdx} className="m-0">
                                    {parts.map((part, pIdx) => {
                                        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
                                            return (
                                                <strong
                                                    key={pIdx}
                                                    className="font-semibold text-[var(--text-primary)]"
                                                >
                                                    {part.slice(2, -2)}
                                                </strong>
                                            );
                                        }
                                        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
                                            return (
                                                <code
                                                    key={pIdx}
                                                    className="rounded bg-[var(--bg-canvas)]/80 px-1 py-0.5 font-mono text-[11px] text-[var(--accent)]"
                                                >
                                                    {part.slice(1, -1)}
                                                </code>
                                            );
                                        }
                                        return <span key={pIdx}>{part}</span>;
                                    })}
                                </p>
                            );
                        })}
                    </div>
                );
            })}
        </div>
    );
}

function CompactToolTraceChip({ trace, onApproved }: { trace: AiToolTrace; onApproved: () => void }) {
    const [open, setOpen] = useState(trace.status === "pending_approval");
    const [approvedResult, setApprovedResult] = useState<string | null>(null);

    const execMut = useMutation({
        mutationFn: () =>
            api.executeAgentAction(
                String(trace.result?.tool_name ?? trace.tool),
                (trace.result?.arguments as Record<string, unknown> | undefined) ?? trace.arguments ?? {},
            ),
        onSuccess: (res) => {
            if (res.error) {
                setApprovedResult(`Error: ${String(res.error)}`);
                toast.err(String(res.error));
            } else {
                setApprovedResult("Executed");
                toast.ok(`Executed ${trace.tool}`);
                onApproved();
            }
        },
        onError: () => toast.err("Action execution failed"),
    });

    const isPending = trace.status === "pending_approval" && !approvedResult;

    return (
        <div
            className={`rounded-xl border text-[11px] ${
                isPending
                    ? "border-amber-500/45 bg-amber-500/10"
                    : trace.status === "error"
                      ? "border-rose-500/35 bg-rose-500/8"
                      : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60"
            }`}
        >
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="flex min-h-[30px] w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1 text-left"
            >
                <span className="flex min-w-0 items-center gap-1.5">
                    {open ? (
                        <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    ) : (
                        <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <Wrench className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                    <span className="truncate font-mono font-semibold text-[var(--text-primary)]">
                        {trace.tool}
                    </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                    {approvedResult ? (
                        <Badge tone="ok">{approvedResult}</Badge>
                    ) : isPending ? (
                        <Badge tone="warn">Approve</Badge>
                    ) : trace.status === "error" ? (
                        <Badge tone="err">Error</Badge>
                    ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    )}
                </span>
            </button>

            {open && (
                <div className="space-y-1.5 border-t border-[var(--border-subtle)]/60 px-2.5 py-2">
                    {isPending && (
                        <button
                            type="button"
                            disabled={execMut.isPending}
                            onClick={() => execMut.mutate()}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-fg)] disabled:opacity-50"
                        >
                            {execMut.isPending ? "Running…" : "Approve & Run"}
                        </button>
                    )}
                    {trace.result !== undefined && (
                        <pre className="max-h-36 overflow-auto rounded-lg bg-[var(--bg-canvas)]/80 p-2 font-mono text-[10px] text-[var(--text-secondary)]">
                            {JSON.stringify(trace.result, null, 2)}
                        </pre>
                    )}
                </div>
            )}
        </div>
    );
}

/**
 * Linear-style Fixed Desktop Footer Bar connected to the Sidebar via a seamless
 * rounded inner radius. Houses persistent multi-tab Sentinel AI sessions and live
 * current-page context awareness. Desktop only (`hidden md:flex`).
 */
export function DesktopAiFooterBar({
    pathname,
    shortcutLabel,
    isAssistantRoute,
    connectedToSidebar = false,
    isRightSidebar = false,
    updateReady = false,
    onApplyUpdate,
}: {
    pathname: string;
    shortcutLabel: string;
    isAssistantRoute: boolean;
    connectedToSidebar?: boolean;
    isRightSidebar?: boolean;
    updateReady?: boolean;
    onApplyUpdate?: () => void;
}) {
    const { open, tabs, activeTabId, streamingTabIds, toggleChat, selectTab, openNewTab, closeTab } =
        useAiDockStore();
    const pageCtx = useMemo(() => describePageAiContext(pathname), [pathname]);

    return (
        <footer
            aria-label="Desktop AI Chat & Context Footer"
            className={`relative hidden h-[38px] shrink-0 items-center justify-between gap-2 bg-[var(--bg-surface)]/92 px-3 text-[11.5px] text-[var(--text-secondary)] backdrop-blur-xl select-none md:flex ${
                connectedToSidebar ? "" : "border-t border-[var(--border-subtle)]/80"
            }`}
        >
            {/* Top border starts cleanly at 16px to join the concave SVG inner radius seamlessly */}
            {connectedToSidebar && (
                <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute top-0 h-px bg-[var(--border-subtle)]/80 ${
                        isRightSidebar ? "right-[16px] left-0" : "right-0 left-[16px]"
                    }`}
                />
            )}
            {/* Left: Sentinel AI Toggle + Linear-style Persistent Chat Tabs */}
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
                <button
                    type="button"
                    onClick={toggleChat}
                    title={`Toggle Sentinel AI Chat (${shortcutLabel})`}
                    className={`inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 font-semibold transition ${
                        open
                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 text-[var(--text-primary)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)]"
                    }`}
                >
                    <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                    <span>Sentinel AI</span>
                </button>

                <span
                    className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]/75"
                    aria-hidden="true"
                />

                {/* Persistent Multi-Tab Chat Strip */}
                {tabs.map((tab) => {
                    const isActive = open && activeTabId === tab.id;
                    const isStreaming = Boolean(streamingTabIds[tab.id]);
                    return (
                        <div
                            key={tab.id}
                            className={`group flex h-[26px] max-w-[175px] shrink-0 items-center gap-1 rounded-lg border pl-2 pr-1 transition ${
                                isActive
                                    ? "border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
                                    : "border-transparent bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)]/75 hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <button
                                type="button"
                                onClick={() => {
                                    if (isActive) {
                                        toggleChat();
                                    } else {
                                        selectTab(tab.id);
                                    }
                                }}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                            >
                                <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                        isStreaming
                                            ? "animate-pulse bg-[var(--accent)]"
                                            : isActive
                                              ? "bg-[var(--status-ok)]"
                                              : "bg-[var(--border-strong)]"
                                    }`}
                                />
                                <span className="truncate font-medium">{tab.title}</span>
                            </button>
                            {tabs.length > 1 && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        closeTab(tab.id);
                                    }}
                                    aria-label={`Close ${tab.title}`}
                                    className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded opacity-0 transition hover:bg-[var(--bg-subtle)] group-hover:opacity-100"
                                >
                                    <X className="h-2.5 w-2.5" />
                                </button>
                            )}
                        </div>
                    );
                })}

                <button
                    type="button"
                    onClick={() => openNewTab()}
                    title="New AI chat tab"
                    aria-label="New AI chat tab"
                    className="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    <Plus className="h-3.5 w-3.5" />
                </button>
            </div>

            {/* Right: Subtle Update Indicator + Live Page Context Indicator + Full Page Shortcut */}
            <div className="flex shrink-0 items-center gap-2">
                {updateReady && onApplyUpdate && (
                    <button
                        type="button"
                        onClick={onApplyUpdate}
                        title="A new Sentinel update is ready — click to reload"
                        className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/80 px-2.5 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                    >
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                        <span>Update ready</span>
                    </button>
                )}

                <button
                    type="button"
                    onClick={toggleChat}
                    title={`Sentinel AI draws context from ${pageCtx.label}`}
                    className="inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-2.5 text-[11px] text-[var(--text-muted)] transition hover:border-[var(--accent)]/45 hover:text-[var(--text-primary)]"
                >
                    <Compass className="h-3 w-3 text-[var(--accent)]" />
                    <span className="max-w-[140px] truncate">{pageCtx.label}</span>
                </button>

                {!isAssistantRoute && (
                    <Link
                        to="/assistant"
                        title="Open full-page AI studio"
                        className="inline-flex h-[24px] items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <ExternalLink className="h-3 w-3" />
                        <span className="hidden lg:inline">Full page</span>
                    </Link>
                )}

                <span className="hidden font-mono text-[10px] text-[var(--text-muted)]/80 xl:inline">
                    {shortcutLabel}
                </span>
            </div>
        </footer>
    );
}

/**
 * Floating Persistent Desktop AI Chat Window anchored cleanly above the Linear-style
 * footer. Persists across every page navigation and automatically injects current-page
 * context into Sentinel AI turns. Desktop only (`hidden md:flex`).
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

    const [input, setInput] = useState("");
    const [historyOpen, setHistoryOpen] = useState(false);
    const [streamsByTab, setStreamsByTab] = useState<Record<string, TabStreamState>>({});
    const abortRefs = useRef<Record<string, AbortController>>({});
    const scrollEndRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);

    const { data: sessions = [] } = useQuery({
        queryKey: ["ai-chat-sessions"],
        queryFn: api.listAiChatSessions,
        enabled: open,
        staleTime: 20_000,
    });

    const { data: messages = [], isLoading: messagesLoading } = useQuery({
        queryKey: ["ai-chat-messages", activeSessionId],
        queryFn: () => (activeSessionId ? api.listAiChatMessages(activeSessionId) : Promise.resolve([])),
        enabled: open && Boolean(activeSessionId),
        staleTime: 5_000,
    });

    const activeStream = activeTab ? streamsByTab[activeTab.id] : undefined;

    const scrollTrigger = `${messages.length}:${activeStream?.traces.length ?? 0}:${activeStream?.deltaText.length ?? 0}`;

    // Auto-scroll to newest message / streaming chunk
    useEffect(() => {
        if (!open || !scrollTrigger) return;
        scrollEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }, [open, scrollTrigger]);

    // Focus input when opening chat window or switching tabs
    useEffect(() => {
        if (!open || !activeTabId) return;
        const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
        return () => window.clearTimeout(timer);
    }, [open, activeTabId]);

    // Close on Escape when focus is inside the chat window
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") closeChat();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, closeChat]);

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
            setHistoryOpen(false);
            setTabStreaming(tabId, true);
            setStreamsByTab((prev) => ({
                ...prev,
                [tabId]: {
                    userText: text,
                    status: "Thinking…",
                    loadedModules: [],
                    traces: [],
                    deltaText: "",
                },
            }));

            const controller = new AbortController();
            abortRefs.current[tabId] = controller;

            try {
                let sessionId = activeTab.sessionId;
                const shortTitle = text.length > 28 ? `${text.slice(0, 28)}…` : text;
                if (!sessionId) {
                    const created = await api.createAiChatSession(shortTitle);
                    sessionId = created.id;
                    bindTabSession(tabId, sessionId, created.title || shortTitle);
                    void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
                } else if (activeTab.title === "New chat") {
                    bindTabSession(tabId, sessionId, shortTitle);
                }

                const payloadMessage = includePageContext
                    ? `[Page context: User is currently viewing "${pageCtx.label}" (${pathname}) — ${pageCtx.summary}]\n\n${text}`
                    : text;

                await api.streamAiChatMessage(
                    sessionId,
                    payloadMessage,
                    null,
                    (ev) => {
                        setStreamsByTab((prev) => {
                            const cur = prev[tabId];
                            if (!cur) return prev;
                            if (ev.type === "status") {
                                return { ...prev, [tabId]: { ...cur, status: ev.message } };
                            }
                            if (ev.type === "modules_loaded") {
                                return { ...prev, [tabId]: { ...cur, loadedModules: ev.modules } };
                            }
                            if (ev.type === "tool_start") {
                                return {
                                    ...prev,
                                    [tabId]: { ...cur, status: ev.label || `Running ${ev.tool}…` },
                                };
                            }
                            if (ev.type === "tool_done") {
                                return {
                                    ...prev,
                                    [tabId]: { ...cur, traces: [...cur.traces, ev.trace] },
                                };
                            }
                            if (ev.type === "delta") {
                                return {
                                    ...prev,
                                    [tabId]: { ...cur, status: "", deltaText: cur.deltaText + ev.text },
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
                );

                await qc.invalidateQueries({ queryKey: ["ai-chat-messages", sessionId] });
                void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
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
            pageCtx.summary,
            pathname,
            qc,
            setTabStreaming,
            streamsByTab,
        ],
    );

    if (!open || !activeTab) return null;

    const stripContextPrefix = (content: string) => content.replace(/^\[Page context:[^\]]+\]\s*/i, "");

    return (
        <section
            aria-label="Sentinel AI Persistent Chat Window"
            className={`sentinel-modal-in fixed bottom-[46px] z-[65] hidden flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 bg-[var(--bg-surface)]/96 text-[var(--text-primary)] shadow-[0_20px_60px_rgba(0,0,0,0.52)] backdrop-blur-2xl transition-[width] duration-200 md:flex ${sidebarOffsetClass} ${
                wide ? "w-[min(560px,calc(100vw-6rem))]" : "w-[min(430px,calc(100vw-6rem))]"
            } max-w-[calc(100vw-2rem)] h-[min(620px,calc(100dvh-104px))]`}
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
                            <span className="truncate">Context: {pageCtx.label}</span>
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
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3.5 py-3">
                {messagesLoading && messages.length === 0 ? (
                    <div className="space-y-2.5">
                        <div className="h-12 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/60" />
                        <div className="h-16 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/40" />
                    </div>
                ) : messages.length === 0 && !activeStream ? (
                    <div className="flex h-full flex-col justify-between py-2">
                        <div className="space-y-1.5 text-center pt-4">
                            <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Sparkles className="h-5 w-5" />
                            </span>
                            <h3 className="text-sm font-bold text-[var(--text-primary)]">
                                Ask about {pageCtx.label}
                            </h3>
                            <p className="mx-auto max-w-[280px] text-[11.5px] text-[var(--text-muted)]">
                                This chat stays open while you switch pages and automatically draws context
                                from what you&apos;re viewing.
                            </p>
                        </div>

                        <div className="space-y-1.5 pt-4">
                            <div className="px-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                Suggested for {pageCtx.label}
                            </div>
                            {pageCtx.prompts.map((prompt) => (
                                <button
                                    key={prompt}
                                    type="button"
                                    onClick={() => void handleSend(prompt)}
                                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/55 px-3 py-2 text-left text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
                            const displayContent = isUser ? stripContextPrefix(msg.content) : msg.content;
                            return (
                                <div
                                    key={msg.id}
                                    className={`flex flex-col gap-1.5 ${isUser ? "items-end" : "items-start"}`}
                                >
                                    {!isUser && msg.tool_calls && msg.tool_calls.length > 0 && (
                                        <div className="w-full space-y-1">
                                            {msg.tool_calls.map((tr, i) => (
                                                <CompactToolTraceChip
                                                    key={`${msg.id}-tr-${i}`}
                                                    trace={tr}
                                                    onApproved={() =>
                                                        void qc.invalidateQueries({
                                                            queryKey: ["ai-chat-messages", activeSessionId],
                                                        })
                                                    }
                                                />
                                            ))}
                                            <AssistantRichCards
                                                traces={msg.tool_calls}
                                                onOpenMemory={() => {
                                                    closeChat();
                                                    void navigate({ to: "/assistant" });
                                                }}
                                            />
                                        </div>
                                    )}
                                    {displayContent && (
                                        <div
                                            className={`max-w-[90%] rounded-2xl px-3 py-2 ${
                                                isUser
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/70 text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {isUser ? (
                                                <p className="m-0 whitespace-pre-wrap text-[12.5px] leading-relaxed">
                                                    {displayContent}
                                                </p>
                                            ) : (
                                                renderDockMarkdown(displayContent)
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        {activeStream && (
                            <div className="space-y-2.5">
                                <div className="flex justify-end">
                                    <div className="max-w-[90%] rounded-2xl bg-[var(--accent)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--accent-fg)]">
                                        {activeStream.userText}
                                    </div>
                                </div>
                                <div className="space-y-1.5">
                                    {activeStream.traces.length > 0 && (
                                        <div className="space-y-1">
                                            {activeStream.traces.map((tr, idx) => (
                                                <CompactToolTraceChip
                                                    key={`live-tr-${idx}`}
                                                    trace={tr}
                                                    onApproved={() => undefined}
                                                />
                                            ))}
                                            <AssistantRichCards
                                                traces={activeStream.traces}
                                                onOpenMemory={() => {
                                                    closeChat();
                                                    void navigate({ to: "/assistant" });
                                                }}
                                            />
                                        </div>
                                    )}
                                    {activeStream.deltaText ? (
                                        <div className="max-w-[92%] rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/70 px-3 py-2 text-[var(--text-primary)]">
                                            {renderDockMarkdown(activeStream.deltaText)}
                                        </div>
                                    ) : (
                                        <div className="inline-flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/60 px-3 py-2 text-xs text-[var(--text-muted)]">
                                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                                            <span>{activeStream.status || "Thinking…"}</span>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </>
                )}
                <div ref={scrollEndRef} />
            </div>

            {/* Composer */}
            <div className="shrink-0 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 p-2.5">
                <div className="flex items-end gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 focus-within:border-[var(--accent)]/60">
                    <textarea
                        ref={inputRef}
                        rows={1}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void handleSend();
                            }
                        }}
                        placeholder={`Ask Sentinel about ${pageCtx.label}…`}
                        className="max-h-28 min-h-[24px] flex-1 resize-none bg-transparent text-[12.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                    />
                    {activeStream ? (
                        <button
                            type="button"
                            onClick={() => handleStop(activeTab.id)}
                            aria-label="Stop response"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--status-err)] text-white"
                        >
                            <Square className="h-3 w-3 fill-current" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            disabled={!input.trim()}
                            onClick={() => void handleSend()}
                            aria-label="Send message"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            <ArrowUp className="h-4 w-4" />
                        </button>
                    )}
                </div>
            </div>
        </section>
    );
}
