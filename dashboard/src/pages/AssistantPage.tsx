import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Bot,
    Brain,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Loader2,
    Menu,
    MessageSquarePlus,
    Mic,
    MicOff,
    Play,
    Send,
    Settings2,
    Sparkles,
    Square,
    Trash2,
    Wrench,
    X,
} from "lucide-react";
import { api, type AiChatMessage, type AiMemoryRecord, type AiToolTrace } from "../api/client";
import {
    MemoryManagerModal,
    ModelSettingsAndProfilesModal,
    PROVIDER_PRESETS,
} from "../components/AssistantMemoryAndProfiles";
import { Badge, Button } from "../components/ui";
import { toast } from "../store/toastStore";

const QUICK_PROMPTS = [
    { label: "Turn off bedroom lights", prompt: "Turn off my bedroom lights" },
    { label: "Turn off my lights", prompt: "Turn off my lights" },
    { label: "Front door today", prompt: "What happened at the front door in the last 24 hours?" },
    { label: "Energy & monthly bill", prompt: "How much are my rack PoE and HVAC costing this month?" },
    { label: "Search manuals", prompt: "Search my house manuals for air filter size or maintenance" },
    { label: "Unread RSS summary", prompt: "Summarize my top unread RSS stories" },
    {
        label: "Teach shorthand",
        prompt: "Remember that when I say my lights I mean bedroom lights, never porch lights",
    },
];

interface LiveStreamState {
    userText: string;
    status: string;
    activeTool: { tool: string; label: string } | null;
    completedTraces: AiToolTrace[];
    learnedMemories: AiMemoryRecord[];
    partialText: string;
}

type SpeechRecognitionCtor = new () => {
    lang: string;
    interimResults: boolean;
    continuous: boolean;
    onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
    onerror: (() => void) | null;
    onend: (() => void) | null;
    start: () => void;
    stop: () => void;
};

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
    if (typeof window === "undefined") return null;
    const w = window as unknown as {
        SpeechRecognition?: SpeechRecognitionCtor;
        webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function renderFormattedText(text: string) {
    const lines = text.split("\n");
    return (
        <div className="space-y-1.5 text-[14px] leading-relaxed text-[var(--text-primary)]">
            {lines.map((line, i) => {
                const trimmed = line.trim();
                if (!trimmed) return <div key={i} className="h-1" />;
                const isBullet = trimmed.startsWith("- ") || trimmed.startsWith("* ");
                const content = isBullet ? trimmed.slice(2) : line;
                const parts = content.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
                const rendered = parts.map((p, idx) => {
                    if (p.startsWith("**") && p.endsWith("**") && p.length > 4) {
                        return (
                            <strong key={idx} className="font-semibold text-[var(--text-primary)]">
                                {p.slice(2, -2)}
                            </strong>
                        );
                    }
                    if (p.startsWith("*") && p.endsWith("*") && p.length > 2) {
                        return (
                            <em key={idx} className="text-[var(--text-secondary)] italic">
                                {p.slice(1, -1)}
                            </em>
                        );
                    }
                    if (p.startsWith("`") && p.endsWith("`") && p.length > 2) {
                        return (
                            <code
                                key={idx}
                                className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--accent)]"
                            >
                                {p.slice(1, -1)}
                            </code>
                        );
                    }
                    return <span key={idx}>{p}</span>;
                });

                if (isBullet) {
                    return (
                        <div key={i} className="flex items-start gap-2 pl-1">
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
                            <div className="min-w-0 flex-1">{rendered}</div>
                        </div>
                    );
                }
                return <p key={i}>{rendered}</p>;
            })}
        </div>
    );
}

function ToolTraceChip({ trace, onApproved }: { trace: AiToolTrace; onApproved: () => void }) {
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
            className={`rounded-xl border text-[11.5px] ${
                isPending
                    ? "border-amber-500/45 bg-amber-500/10"
                    : trace.status === "error"
                      ? "border-rose-500/35 bg-rose-500/8"
                      : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75"
            }`}
        >
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="flex min-h-[34px] w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left"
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
                    {trace.duration_ms !== undefined && (
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            {trace.duration_ms}ms
                        </span>
                    )}
                    {approvedResult ? (
                        <Badge tone="ok">{approvedResult}</Badge>
                    ) : isPending ? (
                        <Badge tone="warn">Approve</Badge>
                    ) : trace.status === "error" ? (
                        <Badge tone="err">Error</Badge>
                    ) : trace.status === "warn" ? (
                        <Badge tone="warn">Fallback</Badge>
                    ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    )}
                </span>
            </button>

            {open && (
                <div className="space-y-2 border-t border-[var(--border-subtle)]/60 px-2.5 py-2">
                    {trace.summary && (
                        <p className="text-[11.5px] text-[var(--text-secondary)]">{trace.summary}</p>
                    )}
                    {isPending && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-2">
                            <span className="text-[12px] font-medium text-[var(--text-primary)]">
                                {String(trace.result?.summary ?? `Approve ${trace.tool}?`)}
                            </span>
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={execMut.isPending}
                                onClick={() => execMut.mutate()}
                            >
                                {execMut.isPending ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                    <Play className="h-3 w-3 fill-current" />
                                )}
                                <span>Approve &amp; Run</span>
                            </Button>
                        </div>
                    )}
                    {trace.result && (
                        <pre className="max-h-40 overflow-auto rounded-lg bg-[var(--bg-surface)] p-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                            {JSON.stringify(trace.result, null, 2)}
                        </pre>
                    )}
                </div>
            )}
        </div>
    );
}

export function AssistantPage() {
    const qc = useQueryClient();
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
    const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
    const [modelMenuOpen, setModelMenuOpen] = useState(false);
    const [inputText, setInputText] = useState("");
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsKey, setSettingsKey] = useState(0);
    const [memoryOpen, setMemoryOpen] = useState(false);
    const [liveStream, setLiveStream] = useState<LiveStreamState | null>(null);
    const [isListening, setIsListening] = useState(false);

    const scrollBottomRef = useRef<HTMLDivElement | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);

    const speechSupported = Boolean(getSpeechRecognitionCtor());

    const { data: aiConfig } = useQuery({
        queryKey: ["ai-config"],
        queryFn: () => api.getAiConfig(),
        staleTime: 30_000,
    });

    const { data: profiles = [] } = useQuery({
        queryKey: ["ai-profiles"],
        queryFn: () => api.listAiProfiles(),
        staleTime: 30_000,
    });

    const { data: memories = [] } = useQuery({
        queryKey: ["ai-memories"],
        queryFn: () => api.listAiMemories(),
        staleTime: 30_000,
    });

    const { data: sessions = [] } = useQuery({
        queryKey: ["ai-chat-sessions"],
        queryFn: () => api.listAiChatSessions(),
        staleTime: 15_000,
    });

    const effectiveSessionId = activeSessionId ?? sessions[0]?.id ?? null;

    const { data: messages = [], isFetching: loadingMessages } = useQuery({
        queryKey: ["ai-chat-messages", effectiveSessionId],
        queryFn: () =>
            effectiveSessionId ? api.listAiChatMessages(effectiveSessionId) : Promise.resolve([]),
        enabled: Boolean(effectiveSessionId),
        staleTime: 10_000,
    });

    const createSessionMut = useMutation({
        mutationFn: () => api.createAiChatSession("New Chat"),
        onSuccess: (created) => {
            setActiveSessionId(created.id);
            setMobileDrawerOpen(false);
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
        },
    });

    const deleteSessionMut = useMutation({
        mutationFn: (id: string) => api.deleteAiChatSession(id),
        onSuccess: (_, deletedId) => {
            if (activeSessionId === deletedId) {
                setActiveSessionId(null);
            }
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
        },
    });

    useEffect(() => {
        if (messages.length > 0 || liveStream !== null) {
            scrollBottomRef.current?.scrollIntoView({ behavior: "smooth" });
        }
    }, [messages.length, liveStream]);

    const stopStreaming = useCallback(() => {
        abortRef.current?.abort();
        abortRef.current = null;
        setLiveStream(null);
    }, []);

    const handleSend = useCallback(
        async (overrideText?: string) => {
            const text = (overrideText ?? inputText).trim();
            if (!text || liveStream !== null) return;
            setInputText("");
            if (textareaRef.current) {
                textareaRef.current.style.height = "auto";
            }

            let sid = effectiveSessionId;
            try {
                if (!sid) {
                    const created = await api.createAiChatSession(text.slice(0, 50));
                    sid = created.id;
                    setActiveSessionId(sid);
                }
            } catch {
                toast.err("Could not create chat session");
                return;
            }

            const ctrl = new AbortController();
            abortRef.current = ctrl;
            setLiveStream({
                userText: text,
                status: "Connecting to Sentinel…",
                activeTool: null,
                completedTraces: [],
                learnedMemories: [],
                partialText: "",
            });

            try {
                await api.streamAiChatMessage(
                    sid,
                    text,
                    selectedProfileId,
                    (ev) => {
                        if (ev.type === "status") {
                            setLiveStream((prev) => (prev ? { ...prev, status: ev.message } : prev));
                        } else if (ev.type === "tool_start") {
                            setLiveStream((prev) =>
                                prev
                                    ? {
                                          ...prev,
                                          status: ev.label,
                                          activeTool: { tool: ev.tool, label: ev.label },
                                      }
                                    : prev,
                            );
                        } else if (ev.type === "tool_done") {
                            setLiveStream((prev) =>
                                prev
                                    ? {
                                          ...prev,
                                          activeTool: null,
                                          completedTraces: [...prev.completedTraces, ev.trace],
                                      }
                                    : prev,
                            );
                        } else if (ev.type === "memory_learned") {
                            setLiveStream((prev) =>
                                prev
                                    ? {
                                          ...prev,
                                          learnedMemories: [...prev.learnedMemories, ev.memory],
                                      }
                                    : prev,
                            );
                            void qc.invalidateQueries({ queryKey: ["ai-memories"] });
                        } else if (ev.type === "delta") {
                            setLiveStream((prev) =>
                                prev ? { ...prev, partialText: prev.partialText + ev.text } : prev,
                            );
                        } else if (ev.type === "done") {
                            const res = ev.response;
                            setActiveSessionId(res.session.id);
                            qc.setQueryData<AiChatMessage[]>(
                                ["ai-chat-messages", res.session.id],
                                (prev = []) => [...prev, res.user_message, res.assistant_message],
                            );
                            setLiveStream(null);
                            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
                            void qc.invalidateQueries({ queryKey: ["resources"] });
                            void qc.invalidateQueries({ queryKey: ["ai-memories"] });
                        } else if (ev.type === "error") {
                            toast.err(ev.message);
                            setLiveStream(null);
                        }
                    },
                    ctrl.signal,
                );
            } catch (err) {
                if (!ctrl.signal.aborted) {
                    toast.err(err instanceof Error ? err.message : "Assistant stream failed");
                }
                setLiveStream(null);
            } finally {
                abortRef.current = null;
            }
        },
        [effectiveSessionId, inputText, liveStream, qc, selectedProfileId],
    );

    const toggleVoiceInput = () => {
        if (isListening) {
            recognitionRef.current?.stop();
            setIsListening(false);
            return;
        }
        const Ctor = getSpeechRecognitionCtor();
        if (!Ctor) return;
        const rec = new Ctor();
        rec.lang = "en-US";
        rec.interimResults = false;
        rec.continuous = false;
        rec.onresult = (ev) => {
            const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
            if (transcript) {
                setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
            }
        };
        rec.onerror = () => setIsListening(false);
        rec.onend = () => setIsListening(false);
        recognitionRef.current = rec;
        setIsListening(true);
        try {
            rec.start();
        } catch {
            setIsListening(false);
        }
    };

    const activeProfile = selectedProfileId
        ? profiles.find((p) => p.id === selectedProfileId)
        : profiles.find((p) => p.is_default);
    const activeProviderMeta =
        PROVIDER_PRESETS.find((p) => p.id === (activeProfile?.provider ?? aiConfig?.provider ?? "local")) ??
        PROVIDER_PRESETS[0];
    const activeModelLabel =
        activeProfile?.name ?? `${activeProviderMeta?.label ?? "Local"} · ${aiConfig?.chat_model ?? "local"}`;

    const openSettings = () => {
        setSettingsKey((k) => k + 1);
        setSettingsOpen(true);
    };

    const renderSessionList = () => (
        <div className="flex h-full flex-col gap-2.5">
            <Button
                size="sm"
                variant="primary"
                disabled={createSessionMut.isPending}
                onClick={() => createSessionMut.mutate()}
                className="w-full justify-center"
            >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span>New Chat</span>
            </Button>

            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
                {sessions.length === 0 ? (
                    <div className="px-2 py-6 text-center text-[12px] text-[var(--text-muted)]">
                        Tell Sentinel to turn off lights, inspect cameras, check energy, or remember your
                        routines.
                    </div>
                ) : (
                    sessions.map((s) => {
                        const active = s.id === effectiveSessionId;
                        return (
                            <div
                                key={s.id}
                                className={`group flex min-h-[40px] items-center justify-between gap-1 rounded-xl px-2.5 py-1.5 text-[13px] transition ${
                                    active
                                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <button
                                    type="button"
                                    onClick={() => {
                                        setActiveSessionId(s.id);
                                        setMobileDrawerOpen(false);
                                    }}
                                    className="min-w-0 flex-1 cursor-pointer truncate text-left"
                                >
                                    {s.title}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => deleteSessionMut.mutate(s.id)}
                                    aria-label={`Delete chat ${s.title}`}
                                    className="shrink-0 cursor-pointer rounded p-1 text-[var(--text-muted)] opacity-70 transition sm:opacity-0 sm:group-hover:opacity-100 hover:text-rose-400"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        );
                    })
                )}
            </div>
        </div>
    );

    return (
        <div className="flex h-full min-h-0 w-full flex-col gap-2.5">
            {/* Ultra-Clean Mobile-First Header + Hot-Swappable Model Pill */}
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setMobileDrawerOpen(true)}
                        aria-label="Conversations"
                        className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] active:scale-95 lg:hidden"
                    >
                        <Menu className="h-4 w-4" />
                    </button>

                    {/* Swappable Model Profile Dropdown Pill */}
                    <div className="relative min-w-0">
                        <button
                            type="button"
                            onClick={() => setModelMenuOpen((v) => !v)}
                            className="inline-flex h-9 max-w-[210px] cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-semibold text-[var(--text-primary)] shadow-xs transition hover:border-[var(--accent)]/60 sm:max-w-[320px]"
                        >
                            <Bot className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <span className="truncate">{activeModelLabel}</span>
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        </button>

                        {modelMenuOpen && (
                            <>
                                <div className="fixed inset-0 z-40" onClick={() => setModelMenuOpen(false)} />
                                <div className="sentinel-elevated-panel absolute top-full left-0 z-50 mt-1.5 w-72 rounded-2xl border border-[var(--border-subtle)] p-1.5 shadow-2xl">
                                    <div className="px-2.5 py-1 text-[10.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                        Switch Model
                                    </div>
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
                                            Active Default ({aiConfig?.chat_model ?? "local"})
                                        </span>
                                        {selectedProfileId === null && <Check className="h-3.5 w-3.5" />}
                                    </button>
                                    {profiles.map((p) => (
                                        <button
                                            key={p.id}
                                            type="button"
                                            onClick={() => {
                                                setSelectedProfileId(p.id);
                                                setModelMenuOpen(false);
                                                toast.info(`Switched chat model to ${p.name}`);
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
                </div>

                {/* Right Compact Controls: Memory, New Chat, Settings */}
                <div className="flex shrink-0 items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => setMemoryOpen(true)}
                        title="View & teach Sentinel Memory and learned habits"
                        className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 active:scale-95"
                    >
                        <Brain className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span className="hidden sm:inline">Memory</span>
                        {memories.length > 0 && (
                            <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.2 font-mono text-[10.5px] font-bold text-[var(--accent)]">
                                {memories.length}
                            </span>
                        )}
                    </button>

                    <button
                        type="button"
                        onClick={() => createSessionMut.mutate()}
                        title="New Chat"
                        aria-label="New Chat"
                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95 lg:hidden"
                    >
                        <MessageSquarePlus className="h-4 w-4" />
                    </button>

                    <button
                        type="button"
                        onClick={openSettings}
                        title="Model & System Prompt Settings"
                        aria-label="Model & System Prompt Settings"
                        className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95 sm:px-3"
                    >
                        <Settings2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span className="hidden sm:inline">Models</span>
                    </button>
                </div>
            </div>

            {/* Main 2-Pane Chat Surface */}
            <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-12">
                {/* Desktop Sessions Rail */}
                <aside className="sentinel-surface-card hidden min-h-0 flex-col rounded-2xl border border-[var(--border-subtle)] p-3 lg:col-span-3 lg:flex">
                    {renderSessionList()}
                </aside>

                {/* Active Conversation Canvas */}
                <section className="sentinel-surface-card flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] lg:col-span-9">
                    <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-3.5 py-4 sm:px-5 sm:py-5">
                        {loadingMessages && messages.length === 0 && !liveStream ? (
                            <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                Loading conversation…
                            </div>
                        ) : messages.length === 0 && !liveStream ? (
                            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-4 py-4 text-center">
                                <div className="flex h-13 w-13 items-center justify-center rounded-3xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] shadow-lg">
                                    <Sparkles className="h-6 w-6" />
                                </div>
                                <div className="space-y-1 px-2">
                                    <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)] sm:text-xl">
                                        Control &amp; ask your whole home
                                    </h2>
                                    <p className="text-[12.5px] text-[var(--text-muted)] sm:text-[13px]">
                                        Type naturally—Sentinel learns your habits (like which lights{" "}
                                        <em>“my lights”</em> means), controls Hue/LIFX/Ecobee/Protect, and
                                        searches manuals, cameras &amp; RSS.
                                    </p>
                                </div>

                                <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                                    {QUICK_PROMPTS.slice(0, 6).map((item) => (
                                        <button
                                            key={item.label}
                                            type="button"
                                            onClick={() => void handleSend(item.prompt)}
                                            className="cursor-pointer rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-3.5 py-2.5 text-left transition hover:border-[var(--accent)]/60 active:scale-[0.99]"
                                        >
                                            <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                {item.label}
                                            </div>
                                            <div className="mt-0.5 line-clamp-1 text-[11.5px] text-[var(--text-muted)]">
                                                {item.prompt}
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ) : (
                            <>
                                {messages.map((m) => {
                                    const isUser = m.role === "user";
                                    return (
                                        <div
                                            key={m.id}
                                            className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                                        >
                                            <div
                                                className={`max-w-[92%] space-y-2 rounded-2xl px-3.5 py-2.5 sm:max-w-[82%] sm:px-4 sm:py-3 ${
                                                    isUser
                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                        : "border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                                                }`}
                                            >
                                                {isUser ? (
                                                    <p className="text-[14px] leading-relaxed whitespace-pre-wrap">
                                                        {m.content}
                                                    </p>
                                                ) : (
                                                    <>
                                                        {m.tool_calls && m.tool_calls.length > 0 && (
                                                            <div className="space-y-1.5 pb-1">
                                                                {m.tool_calls.map((tr, idx) => (
                                                                    <ToolTraceChip
                                                                        key={`${m.id}-tr-${idx}`}
                                                                        trace={tr}
                                                                        onApproved={() => {
                                                                            void qc.invalidateQueries({
                                                                                queryKey: ["resources"],
                                                                            });
                                                                        }}
                                                                    />
                                                                ))}
                                                            </div>
                                                        )}
                                                        {renderFormattedText(m.content)}
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}

                                {/* Real-Time Streaming Turn UI */}
                                {liveStream && (
                                    <>
                                        <div className="flex justify-end">
                                            <div className="max-w-[92%] rounded-2xl bg-[var(--accent)] px-3.5 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap text-[var(--accent-fg)] sm:max-w-[82%] sm:px-4 sm:py-3">
                                                {liveStream.userText}
                                            </div>
                                        </div>

                                        <div className="flex justify-start">
                                            <div className="max-w-[92%] space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 sm:max-w-[82%] sm:px-4 sm:py-3">
                                                {liveStream.completedTraces.map((tr, idx) => (
                                                    <ToolTraceChip
                                                        key={`live-tr-${idx}`}
                                                        trace={tr}
                                                        onApproved={() => undefined}
                                                    />
                                                ))}

                                                {liveStream.learnedMemories.map((mem) => (
                                                    <button
                                                        key={mem.id}
                                                        type="button"
                                                        onClick={() => setMemoryOpen(true)}
                                                        className="flex w-full cursor-pointer items-center gap-2 rounded-xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/45 px-2.5 py-1.5 text-left text-[11.5px] font-semibold text-[var(--accent)]"
                                                    >
                                                        <Brain className="h-3.5 w-3.5 shrink-0" />
                                                        <span className="truncate">
                                                            Remembered ({mem.memory_key}): {mem.content}
                                                        </span>
                                                    </button>
                                                ))}

                                                {liveStream.activeTool ? (
                                                    <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/30 px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                                                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                                                        <span>{liveStream.activeTool.label}…</span>
                                                    </div>
                                                ) : !liveStream.partialText ? (
                                                    <div className="inline-flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                                                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                                                        <span>{liveStream.status}</span>
                                                    </div>
                                                ) : null}

                                                {liveStream.partialText &&
                                                    renderFormattedText(liveStream.partialText)}
                                            </div>
                                        </div>
                                    </>
                                )}
                            </>
                        )}
                        <div ref={scrollBottomRef} />
                    </div>

                    {/* Touch-Friendly Mobile + Desktop Composer */}
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void handleSend();
                        }}
                        className="flex items-end gap-1.5 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/80 p-2.5 sm:gap-2 sm:p-3"
                    >
                        {speechSupported && (
                            <button
                                type="button"
                                onClick={toggleVoiceInput}
                                aria-label={isListening ? "Stop voice input" : "Voice input"}
                                className={`inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-2xl border transition active:scale-95 ${
                                    isListening
                                        ? "animate-pulse border-rose-500 bg-rose-500/20 text-rose-400"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                            </button>
                        )}

                        <textarea
                            ref={textareaRef}
                            rows={1}
                            value={inputText}
                            onChange={(e) => {
                                setInputText(e.target.value);
                                e.target.style.height = "auto";
                                e.target.style.height = `${Math.min(128, e.target.scrollHeight)}px`;
                            }}
                            onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    void handleSend();
                                }
                            }}
                            placeholder="Message Sentinel… (e.g. 'turn off my bedroom lights')"
                            className="max-h-32 min-h-[42px] flex-1 resize-none rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />

                        {liveStream ? (
                            <Button
                                type="button"
                                variant="secondary"
                                onClick={stopStreaming}
                                aria-label="Stop response"
                                className="h-[42px] shrink-0 rounded-2xl px-3.5"
                            >
                                <Square className="h-3.5 w-3.5 fill-current" />
                            </Button>
                        ) : (
                            <Button
                                type="submit"
                                variant="primary"
                                disabled={inputText.trim().length === 0}
                                aria-label="Send message"
                                className="h-[42px] shrink-0 rounded-2xl px-3.5 sm:px-4"
                            >
                                <Send className="h-4 w-4" />
                                <span className="hidden sm:inline">Send</span>
                            </Button>
                        )}
                    </form>
                </section>
            </div>

            {/* Mobile Session Drawer */}
            {mobileDrawerOpen && (
                <div className="fixed inset-0 z-[90] flex lg:hidden">
                    <div
                        className="fixed inset-0 bg-black/55 backdrop-blur-xs"
                        onClick={() => setMobileDrawerOpen(false)}
                    />
                    <div className="relative z-10 flex h-full w-76 max-w-[84vw] flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] p-4 pt-[max(1rem,env(safe-area-inset-top))] shadow-2xl">
                        <div className="mb-3 flex items-center justify-between">
                            <span className="text-sm font-bold">Conversations</span>
                            <button
                                type="button"
                                onClick={() => setMobileDrawerOpen(false)}
                                className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)]"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        {renderSessionList()}
                    </div>
                </div>
            )}

            {/* Adaptive Memory & Learned Habits Modal */}
            <MemoryManagerModal open={memoryOpen} onOpenChange={setMemoryOpen} />

            {/* Upgradeable Model Profiles & System Instructions Studio */}
            <ModelSettingsAndProfilesModal
                key={settingsKey}
                open={settingsOpen}
                onOpenChange={setSettingsOpen}
                aiConfig={aiConfig}
                profiles={profiles}
            />
        </div>
    );
}
