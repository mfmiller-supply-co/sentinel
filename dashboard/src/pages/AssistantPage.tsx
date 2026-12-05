import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    Bot,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Cpu,
    Eye,
    KeyRound,
    Loader2,
    Menu,
    MessageSquarePlus,
    Play,
    Send,
    Settings2,
    Sparkles,
    Trash2,
    Wrench,
    X,
} from "lucide-react";
import {
    api,
    type AiChatMessage,
    type AiConfigView,
    type AiProviderTestResult,
    type AiToolTrace,
} from "../api/client";
import { Badge, Button, IosSwitch, ModalDialog } from "../components/ui";
import { toast } from "../store/toastStore";

const STARTER_PROMPTS = [
    "What happened at the front door in the last 24 hours?",
    "How much are my rack PoE and HVAC costing this month?",
    "Give me a quick household status: climate, lights & offline devices",
    "Summarize my top unread RSS stories",
    "Which house maintenance tasks are overdue or coming up?",
    "List my unified scenes and adaptive lighting status",
];

const PROVIDER_META: Array<{
    id: AiConfigView["provider"];
    label: string;
    subtitle: string;
    defaultUrl: string;
    defaultChat: string;
    defaultVision: string;
    needsKey: boolean;
}> = [
    {
        id: "local",
        label: "Built-in Local",
        subtitle: "Zero API keys · instant deterministic household tools",
        defaultUrl: "",
        defaultChat: "sentinel-local-v1",
        defaultVision: "sentinel-local-heuristic",
        needsKey: false,
    },
    {
        id: "ollama",
        label: "Ollama (Local LAN)",
        subtitle: "Private self-hosted LLMs & Vision (Qwen, Llama, LLaVA)",
        defaultUrl: "http://127.0.0.1:11434",
        defaultChat: "qwen2.5:7b",
        defaultVision: "llava",
        needsKey: false,
    },
    {
        id: "openai",
        label: "OpenAI / Compatible",
        subtitle: "OpenAI, vLLM, LM Studio, OpenRouter, or llama.cpp",
        defaultUrl: "https://api.openai.com/v1",
        defaultChat: "gpt-4o-mini",
        defaultVision: "gpt-4o-mini",
        needsKey: true,
    },
    {
        id: "anthropic",
        label: "Anthropic Claude",
        subtitle: "Claude Sonnet / Haiku / Opus with native tool calling & vision",
        defaultUrl: "https://api.anthropic.com",
        defaultChat: "claude-sonnet-4-20250514",
        defaultVision: "claude-sonnet-4-20250514",
        needsKey: true,
    },
    {
        id: "gemini",
        label: "Google Gemini",
        subtitle: "Gemini 2.5 Flash / Pro multimodal vision & agentic tools",
        defaultUrl: "https://generativelanguage.googleapis.com/v1beta",
        defaultChat: "gemini-2.5-flash",
        defaultVision: "gemini-2.5-flash",
        needsKey: true,
    },
];

function renderFormattedText(text: string) {
    const lines = text.split("\n");
    return (
        <div className="space-y-1.5 text-[13.5px] leading-relaxed text-[var(--text-primary)]">
            {lines.map((line, i) => {
                const trimmed = line.trim();
                if (!trimmed) return <div key={i} className="h-1" />;
                const isBullet = trimmed.startsWith("- ") || trimmed.startsWith("* ");
                const content = isBullet ? trimmed.slice(2) : line;
                const parts = content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
                const rendered = parts.map((p, idx) => {
                    if (p.startsWith("**") && p.endsWith("**")) {
                        return (
                            <strong key={idx} className="font-semibold text-[var(--text-primary)]">
                                {p.slice(2, -2)}
                            </strong>
                        );
                    }
                    if (p.startsWith("`") && p.endsWith("`")) {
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
                setApprovedResult("Executed successfully");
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
                      : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70"
            }`}
        >
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left"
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
                        <Badge tone="warn">Needs Approval</Badge>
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
    const [inputText, setInputText] = useState("");
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const scrollBottomRef = useRef<HTMLDivElement | null>(null);

    const { data: aiConfig } = useQuery({
        queryKey: ["ai-config"],
        queryFn: () => api.getAiConfig(),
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

    const sendMut = useMutation({
        mutationFn: async (text: string) => {
            let sid = effectiveSessionId;
            if (!sid) {
                const created = await api.createAiChatSession(text.slice(0, 50));
                sid = created.id;
                setActiveSessionId(sid);
            }
            return api.sendAiChatMessage(sid, text);
        },
        onSuccess: (res) => {
            setActiveSessionId(res.session.id);
            qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", res.session.id], (prev = []) => [
                ...prev,
                res.user_message,
                res.assistant_message,
            ]);
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Assistant request failed");
        },
    });

    useEffect(() => {
        if (messages.length > 0 || sendMut.isPending) {
            scrollBottomRef.current?.scrollIntoView({ behavior: "smooth" });
        }
    }, [messages.length, sendMut.isPending]);

    const handleSend = (overrideText?: string) => {
        const text = (overrideText ?? inputText).trim();
        if (!text || sendMut.isPending) return;
        setInputText("");
        sendMut.mutate(text);
    };

    // ── Settings Modal State ─────────────────────────────────────────────────
    const [draftProvider, setDraftProvider] = useState<AiConfigView["provider"]>("local");
    const [draftBaseUrl, setDraftBaseUrl] = useState("");
    const [draftChatModel, setDraftChatModel] = useState("");
    const [draftVisionModel, setDraftVisionModel] = useState("");
    const [draftApiKey, setDraftApiKey] = useState("");
    const [draftAutoCaption, setDraftAutoCaption] = useState(true);
    const [draftCooldown, setDraftCooldown] = useState(25);
    const [draftSafeAuto, setDraftSafeAuto] = useState(true);
    const [draftInstructions, setDraftInstructions] = useState("");
    const [testResult, setTestResult] = useState<AiProviderTestResult | null>(null);

    const openSettingsModal = () => {
        const c = aiConfig;
        setDraftProvider(c?.provider ?? "local");
        setDraftBaseUrl(c?.base_url ?? "");
        setDraftChatModel(c?.chat_model ?? "");
        setDraftVisionModel(c?.vision_model ?? "");
        setDraftApiKey("");
        setDraftAutoCaption(c?.auto_caption_cameras ?? true);
        setDraftCooldown(c?.caption_cooldown_secs ?? 25);
        setDraftSafeAuto(c?.allow_safe_auto_actions ?? true);
        setDraftInstructions(c?.custom_instructions ?? "");
        setTestResult(null);
        setSettingsOpen(true);
    };

    const selectProviderPreset = (id: AiConfigView["provider"]) => {
        const meta = PROVIDER_META.find((p) => p.id === id);
        setDraftProvider(id);
        if (meta) {
            setDraftBaseUrl(meta.defaultUrl);
            setDraftChatModel(meta.defaultChat);
            setDraftVisionModel(meta.defaultVision);
        }
        setTestResult(null);
    };

    const saveConfigMut = useMutation({
        mutationFn: () =>
            api.updateAiConfig({
                provider: draftProvider,
                base_url: draftBaseUrl,
                chat_model: draftChatModel,
                vision_model: draftVisionModel,
                api_key: draftApiKey.trim().length > 0 ? draftApiKey.trim() : undefined,
                auto_caption_cameras: draftAutoCaption,
                caption_cooldown_secs: draftCooldown,
                allow_safe_auto_actions: draftSafeAuto,
                custom_instructions: draftInstructions,
            }),
        onSuccess: (saved) => {
            qc.setQueryData(["ai-config"], saved);
            toast.ok(`AI Engine updated (${saved.provider} · ${saved.chat_model})`);
        },
        onError: () => toast.err("Could not save AI settings"),
    });

    const testMut = useMutation({
        mutationFn: async () => {
            await saveConfigMut.mutateAsync();
            return api.testAiProvider();
        },
        onSuccess: (res) => {
            setTestResult(res);
            if (res.ok) toast.ok(res.message);
            else toast.err(res.message);
        },
        onError: () => toast.err("Connectivity test failed"),
    });

    const activeProviderMeta =
        PROVIDER_META.find((p) => p.id === (aiConfig?.provider ?? "local")) ?? PROVIDER_META[0];

    const renderSessionList = () => (
        <div className="flex h-full flex-col gap-2">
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
                        Start asking Sentinel about your home, cameras, lights, energy, or feeds.
                    </div>
                ) : (
                    sessions.map((s) => {
                        const active = s.id === effectiveSessionId;
                        return (
                            <div
                                key={s.id}
                                className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-2 text-[12.5px] transition ${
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
                                    className="shrink-0 cursor-pointer rounded p-1 text-[var(--text-muted)] opacity-0 transition group-hover:opacity-100 hover:text-rose-400"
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
        <div className="flex h-[calc(var(--app-height)-7.5rem)] min-h-[540px] w-full flex-col gap-3">
            {/* Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => setMobileDrawerOpen(true)}
                        aria-label="Chat history"
                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] lg:hidden"
                    >
                        <Menu className="h-4 w-4" />
                    </button>
                    <div className="flex h-9 w-9 items-center justify-center rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Bot className="h-4.5 w-4.5" />
                    </div>
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-lg font-extrabold tracking-tight sm:text-xl">
                                Sentinel Assistant
                            </h1>
                            <Badge tone={aiConfig?.provider === "local" ? "neutral" : "ok"}>
                                {activeProviderMeta?.label ?? "Local"} · {aiConfig?.chat_model ?? "local"}
                            </Badge>
                        </div>
                        <p className="hidden text-xs text-[var(--text-muted)] sm:block">
                            Full agentic home control, AI camera vision search, energy insights &amp; RSS
                            intelligence
                        </p>
                    </div>
                </div>

                <Button size="sm" variant="secondary" onClick={openSettingsModal}>
                    <Settings2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Model &amp; Vision Settings</span>
                </Button>
            </div>

            {/* Main 2-Pane Chat Surface */}
            <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-12">
                {/* Desktop Sessions Rail */}
                <aside className="sentinel-surface-card hidden min-h-0 flex-col rounded-2xl border border-[var(--border-subtle)] p-3 lg:col-span-3 lg:flex">
                    {renderSessionList()}
                </aside>

                {/* Active Conversation Canvas */}
                <section className="sentinel-surface-card flex min-h-0 flex-col rounded-2xl border border-[var(--border-subtle)] lg:col-span-9">
                    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
                        {loadingMessages && messages.length === 0 ? (
                            <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                Loading conversation…
                            </div>
                        ) : messages.length === 0 ? (
                            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-5 py-6 text-center">
                                <div className="flex h-14 w-14 items-center justify-center rounded-3xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] shadow-lg">
                                    <Sparkles className="h-7 w-7" />
                                </div>
                                <div className="space-y-1">
                                    <h2 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
                                        Ask anything about your home
                                    </h2>
                                    <p className="text-[13px] text-[var(--text-muted)]">
                                        Sentinel inspects live cameras, Hue &amp; LIFX lighting, Ecobee
                                        climate, Rack PoE energy, House Registry, and your RSS feeds — and can
                                        take safe actions for you.
                                    </p>
                                </div>
                                <div className="grid w-full gap-2 sm:grid-cols-2">
                                    {STARTER_PROMPTS.map((p) => (
                                        <button
                                            key={p}
                                            type="button"
                                            onClick={() => handleSend(p)}
                                            className="cursor-pointer rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-3.5 py-2.5 text-left text-[12.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                                        >
                                            {p}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ) : (
                            messages.map((m) => {
                                const isUser = m.role === "user";
                                return (
                                    <div
                                        key={m.id}
                                        className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                                    >
                                        <div
                                            className={`max-w-[92%] space-y-2 rounded-2xl px-4 py-3 sm:max-w-[82%] ${
                                                isUser
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                                            }`}
                                        >
                                            {isUser ? (
                                                <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap">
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
                            })
                        )}

                        {sendMut.isPending && (
                            <div className="flex justify-start">
                                <div className="inline-flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-[12.5px] text-[var(--text-muted)]">
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                                    <span>Checking live household state &amp; tools…</span>
                                </div>
                            </div>
                        )}
                        <div ref={scrollBottomRef} />
                    </div>

                    {/* Composer */}
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            handleSend();
                        }}
                        className="flex items-end gap-2 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 p-3"
                    >
                        <textarea
                            rows={1}
                            value={inputText}
                            onChange={(e) => setInputText(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    handleSend();
                                }
                            }}
                            placeholder="Ask Sentinel about cameras, lights, climate, energy, house registry, or RSS…"
                            className="max-h-32 min-h-[42px] flex-1 resize-none rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <Button
                            type="submit"
                            variant="primary"
                            disabled={sendMut.isPending || inputText.trim().length === 0}
                            className="h-[42px] shrink-0 rounded-2xl px-4"
                        >
                            {sendMut.isPending ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <Send className="h-4 w-4" />
                            )}
                            <span className="hidden sm:inline">Send</span>
                        </Button>
                    </form>
                </section>
            </div>

            {/* Mobile Session Drawer */}
            {mobileDrawerOpen && (
                <div className="fixed inset-0 z-50 flex lg:hidden">
                    <div
                        className="fixed inset-0 bg-black/55 backdrop-blur-xs"
                        onClick={() => setMobileDrawerOpen(false)}
                    />
                    <div className="relative z-10 flex h-full w-72 max-w-[82vw] flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] p-4 shadow-2xl">
                        <div className="mb-3 flex items-center justify-between">
                            <span className="text-sm font-bold">Conversations</span>
                            <button
                                type="button"
                                onClick={() => setMobileDrawerOpen(false)}
                                className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)]"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        {renderSessionList()}
                    </div>
                </div>
            )}

            {/* Upgradeable AI Provider, Vision & Memory Settings Modal */}
            <ModalDialog
                open={settingsOpen}
                size="lg"
                onOpenChange={setSettingsOpen}
                title="AI Engine, Vision & Memory Settings"
                description="Swap or upgrade your local Ollama, OpenAI-compatible, Claude, or Gemini chat & vision models anytime. API keys are encrypted at rest with ChaCha20-Poly1305."
                footer={
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <Button
                            variant="secondary"
                            disabled={testMut.isPending || saveConfigMut.isPending}
                            onClick={() => testMut.mutate()}
                        >
                            {testMut.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <Cpu className="h-3.5 w-3.5" />
                            )}
                            <span>Save &amp; Test Connection</span>
                        </Button>
                        <div className="flex gap-2">
                            <Button variant="ghost" onClick={() => setSettingsOpen(false)}>
                                Close
                            </Button>
                            <Button
                                variant="primary"
                                disabled={saveConfigMut.isPending}
                                onClick={() =>
                                    saveConfigMut.mutate(undefined, {
                                        onSuccess: () => setSettingsOpen(false),
                                    })
                                }
                            >
                                <Check className="h-3.5 w-3.5" />
                                <span>Save Settings</span>
                            </Button>
                        </div>
                    </div>
                }
            >
                <div className="space-y-4 text-[12.5px]">
                    {/* Provider Picker Cards */}
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {PROVIDER_META.map((p) => {
                            const active = draftProvider === p.id;
                            return (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => selectProviderPreset(p.id)}
                                    className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]"
                                    }`}
                                >
                                    <div className="font-semibold text-[var(--text-primary)]">{p.label}</div>
                                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                        {p.subtitle}
                                    </div>
                                </button>
                            );
                        })}
                    </div>

                    {draftProvider !== "local" && (
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="space-y-1 sm:col-span-2">
                                <span className="font-semibold text-[var(--text-secondary)]">Base URL</span>
                                <input
                                    type="url"
                                    value={draftBaseUrl}
                                    onChange={(e) => setDraftBaseUrl(e.target.value)}
                                    placeholder="http://192.168.x.x:11434"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)]"
                                />
                            </label>

                            <label className="space-y-1">
                                <span className="font-semibold text-[var(--text-secondary)]">
                                    Chat &amp; Agent Model
                                </span>
                                <input
                                    type="text"
                                    value={draftChatModel}
                                    onChange={(e) => setDraftChatModel(e.target.value)}
                                    placeholder="e.g. qwen2.5:14b or gpt-4o-mini"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)]"
                                />
                            </label>

                            <label className="space-y-1">
                                <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
                                    <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>Camera Vision Model</span>
                                </span>
                                <input
                                    type="text"
                                    value={draftVisionModel}
                                    onChange={(e) => setDraftVisionModel(e.target.value)}
                                    placeholder="e.g. llava, qwen2.5vl:7b, gemini-2.5-flash"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)]"
                                />
                            </label>

                            <label className="space-y-1 sm:col-span-2">
                                <span className="flex items-center gap-1.5 font-semibold text-[var(--text-secondary)]">
                                    <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>
                                        API Key{" "}
                                        {aiConfig?.has_api_key && (
                                            <span className="font-normal text-emerald-400">
                                                (encrypted key saved — leave blank to keep)
                                            </span>
                                        )}
                                    </span>
                                </span>
                                <input
                                    type="password"
                                    value={draftApiKey}
                                    onChange={(e) => setDraftApiKey(e.target.value)}
                                    placeholder={
                                        draftProvider === "ollama"
                                            ? "Not required for local Ollama"
                                            : "Paste API key…"
                                    }
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)]"
                                />
                            </label>
                        </div>
                    )}

                    {/* Test Result & One-Click Detected Model Chips */}
                    {testResult && (
                        <div
                            className={`rounded-xl border p-3 text-[12px] ${
                                testResult.ok
                                    ? "border-emerald-500/35 bg-emerald-500/10"
                                    : "border-rose-500/40 bg-rose-500/10"
                            }`}
                        >
                            <div className="flex items-center gap-2 font-semibold">
                                {testResult.ok ? (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                                ) : (
                                    <AlertTriangle className="h-4 w-4 text-rose-400" />
                                )}
                                <span>{testResult.message}</span>
                                <span className="ml-auto font-mono text-[11px] opacity-75">
                                    {testResult.latency_ms}ms
                                </span>
                            </div>
                            {testResult.available_models.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {testResult.available_models.slice(0, 12).map((m) => (
                                        <button
                                            key={m}
                                            type="button"
                                            onClick={() => {
                                                setDraftChatModel(m);
                                                if (/vl|vision|llava|gpt-4o|claude|gemini/i.test(m)) {
                                                    setDraftVisionModel(m);
                                                }
                                            }}
                                            className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                        >
                                            {m}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Vision Captioning & Safety Toggles */}
                    <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5">
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <div className="font-semibold text-[var(--text-primary)]">
                                    Auto-Caption Camera Smart Detections
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    Automatically describe doorbell rings &amp; smart detections in the
                                    background ({draftCooldown}s cooldown per camera).
                                </div>
                            </div>
                            <IosSwitch
                                checked={draftAutoCaption}
                                onChange={setDraftAutoCaption}
                                ariaLabel="Auto-caption camera events"
                            />
                        </div>
                        <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)]/60 pt-3">
                            <div>
                                <div className="font-semibold text-[var(--text-primary)]">
                                    Allow Safe Auto-Actions in Chat
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    When off, every light, scene, thermostat, or snooze command requires
                                    clicking Approve &amp; Run.
                                </div>
                            </div>
                            <IosSwitch
                                checked={draftSafeAuto}
                                onChange={setDraftSafeAuto}
                                ariaLabel="Allow safe auto-actions"
                            />
                        </div>
                    </div>

                    {/* Household Memory / Custom Instructions */}
                    <label className="block space-y-1">
                        <span className="font-semibold text-[var(--text-secondary)]">
                            Household Memory &amp; Custom Instructions
                        </span>
                        <textarea
                            rows={3}
                            value={draftInstructions}
                            onChange={(e) => setDraftInstructions(e.target.value)}
                            placeholder="Teach Sentinel about your home (e.g. 'Silver SUV is our family car; packages go by the side gate; keep bedroom lights warm after 9pm')…"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                        />
                    </label>
                </div>
            </ModalDialog>
        </div>
    );
}
