import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowLeft,
    AudioLines,
    BookOpen,
    Bot,
    Brain,
    Camera,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Download,
    FileText,
    Lightbulb,
    ListChecks,
    Loader2,
    MessageSquare,
    MessageSquareText,
    Moon,
    Pencil,
    Pin,
    Play,
    Plus,
    Rss,
    Search,
    Settings2,
    ShieldAlert,
    ShieldCheck,
    Sparkles,
    SquarePen,
    Sun,
    Trash2,
    Volume2,
    VolumeX,
    Wrench,
    X,
    Zap,
    type LucideIcon,
} from "lucide-react";
import {
    api,
    type AiChatMessage,
    type AiChatSession,
    type AiMemoryRecord,
    type AiToolTrace,
    type LoadedModuleBadge,
} from "../api/client";
import {
    MemoryManagerModal,
    ModelSettingsAndProfilesModal,
    PROVIDER_PRESETS,
} from "../components/AssistantMemoryAndProfiles";
import {
    AgentThoughtTimeline,
    SmoothStreamingReply,
    extractThinkingSummary,
} from "../components/AgentThoughtTimeline";
import { AgentMarkdownMessage } from "../components/AgentMarkdownMessage";
import {
    AssistantComposer,
    type AttachedContextChip,
    type UploadedChatFileChip,
} from "../components/AssistantComposer";
import { AssistantMessageActionBar, FollowUpSuggestionPills } from "../components/AssistantMessageActions";
import {
    AssistantApprovalTray,
    collectPendingApprovals,
    extractToolErrorMessage,
    isRealToolError,
} from "../components/AssistantApprovalTray";
import { AssistantTriageDrawer } from "../components/AssistantTriageDrawer";
import { aiKnowledgeApi, type PromptShortcut } from "../api/aiKnowledgeApi";
import { AssistantRichCards } from "../components/AssistantRichCards";
import {
    ActiveTimersPillBar,
    AssistantLivePulseBar,
    LiveTaskPlanCard,
    RoutineSuggestionsStrip,
} from "../components/AssistantWidgetsExt";
import { AssistantUsageRing } from "../components/AssistantUsageRing";
import { Badge, Button, HapticTapButton } from "../components/ui";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { dismissMobileKeyboard } from "../hooks/useVisualViewportKeyboard";
import { updateMobilePrefs, useMobilePrefs } from "../pwa/mobilePreferences";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";

interface QuickPromptItem {
    title: string;
    subtitle: string;
    prompt: string;
    icon: LucideIcon;
    desktopOnly?: boolean;
}

const QUICK_PROMPTS: QuickPromptItem[] = [
    {
        title: "Bedroom lights",
        subtitle: "Turn off bedroom",
        prompt: "Turn off my bedroom lights",
        icon: Lightbulb,
    },
    {
        title: "My lights",
        subtitle: "Uses learned habit",
        prompt: "Turn off my lights",
        icon: Moon,
    },
    {
        title: "Front door",
        subtitle: "Last 24h activity",
        prompt: "What happened at the front door in the last 24 hours?",
        icon: Camera,
    },
    {
        title: "Energy bill",
        subtitle: "PoE & HVAC cost",
        prompt: "How much are my rack PoE and HVAC costing this month?",
        icon: Zap,
    },
    {
        title: "Audit Runbook",
        subtitle: "Cross-check vs live ops",
        prompt: "Check my Infrastructure Runbook against live Prometheus Telemetry and network state. Flag anything outdated and propose updates.",
        icon: BookOpen,
    },
    {
        title: "House manuals",
        subtitle: "Filters & service",
        prompt: "Search my house manuals for air filter size or maintenance",
        icon: BookOpen,
        desktopOnly: true,
    },
    {
        title: "RSS briefing",
        subtitle: "Top unread stories",
        prompt: "Summarize my top unread RSS stories",
        icon: Rss,
        desktopOnly: true,
    },
];

const TASK_QUICK_PROMPTS: QuickPromptItem[] = [
    {
        title: "List all sensors",
        subtitle: "Temps & owners",
        prompt: "List all sensors",
        icon: ListChecks,
    },
    {
        title: "Family & owners",
        subtitle: "Accounts & kids",
        prompt: "List family members and assigned devices",
        icon: Sparkles,
    },
    {
        title: "Chained check",
        subtitle: "Sensors + lights",
        prompt: "List all sensors and list all lights",
        icon: Lightbulb,
    },
    {
        title: "Bedtime audit",
        subtitle: "Lights & offline gear",
        prompt: "What lights are on and what is offline?",
        icon: Moon,
    },
];

interface LiveStreamState {
    sessionId: string | null;
    userText: string;
    status: string;
    startedAtMs: number;
    thinkingMs: number | null;
    thoughts: string[];
    loadedModules: LoadedModuleBadge[];
    activeTool: { tool: string; label: string } | null;
    plan?: { title: string; steps: Array<{ label: string; status: string }> } | null;
    completedTraces: AiToolTrace[];
    learnedMemories: AiMemoryRecord[];
    partialText: string;
    finishingResponse: {
        session: AiChatSession;
        user_message: AiChatMessage;
        assistant_message: AiChatMessage;
    } | null;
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

function formatShortModelLabel(provider: string | undefined, chatModel: string | undefined): string {
    if (!provider || provider === "local") return "Local";
    const model = (chatModel ?? "").trim();
    if (!model) {
        const meta = PROVIDER_PRESETS.find((p) => p.id === provider);
        return meta?.label ?? provider;
    }
    // Trim dated suffixes like -20250514 for a crisp pill label
    return model.replace(/-\d{8}$/, "");
}

function dedupeMessages(list: AiChatMessage[]): AiChatMessage[] {
    const seen = new Map<string, AiChatMessage>();
    for (const msg of list) {
        seen.set(msg.id, msg);
    }
    return Array.from(seen.values());
}

function renderFormattedText(text: string, streaming = false) {
    return <AgentMarkdownMessage text={text} streaming={streaming} />;
}

function ToolTraceChip({
    trace,
    messageId,
    traceIndex,
    onApproved,
}: {
    trace: AiToolTrace;
    messageId?: string;
    traceIndex?: number;
    onApproved: () => void;
}) {
    const [open, setOpen] = useState(false);
    const [showRaw, setShowRaw] = useState(false);
    const [approvedResult, setApprovedResult] = useState<string | null>(null);

    const execMut = useMutation({
        mutationFn: () =>
            api.executeAgentAction(
                String(trace.result?.tool_name ?? trace.tool),
                (trace.result?.arguments as Record<string, unknown> | undefined) ?? trace.arguments ?? {},
                { messageId, traceIndex },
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
    const isErr = isRealToolError(trace);
    // Rich interactive cards / docked approval tray already handle guarded approvals — avoid duplicate buttons.
    const handledByRichCard = isPending && Boolean(trace.result);

    return (
        <div
            className={`rounded-xl border text-[11.5px] ${
                isPending
                    ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/35"
                    : isErr
                      ? "border-[var(--status-err)]/35 bg-[var(--status-err-bg)]/35"
                      : "border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80"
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
                        <Badge tone="warn">Pending</Badge>
                    ) : isErr ? (
                        <Badge tone="err">Error</Badge>
                    ) : trace.status === "warn" ? (
                        <Badge tone="warn">Fallback</Badge>
                    ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                    )}
                </span>
            </button>

            {open && (
                <div className="space-y-2 border-t border-[var(--border-subtle)]/60 px-2.5 py-2">
                    {isErr ? (
                        <p className="text-[12px] leading-snug font-medium text-[var(--status-err)]">
                            {extractToolErrorMessage(trace)}
                        </p>
                    ) : trace.summary ? (
                        <p className="text-[11.5px] text-[var(--text-secondary)]">{trace.summary}</p>
                    ) : null}
                    {isPending && !handledByRichCard && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg-canvas)]/80 px-2.5 py-2">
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
                        <div>
                            <button
                                type="button"
                                onClick={() => setShowRaw((v) => !v)}
                                className="cursor-pointer text-[10.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                {showRaw ? "Hide raw output" : "Show raw output"}
                            </button>
                            {showRaw && (
                                <pre className="mt-1 max-h-40 overflow-auto rounded-lg bg-[var(--bg-canvas)]/80 p-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                                    {JSON.stringify(trace.result, null, 2)}
                                </pre>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

function extractLoadedModules(traces: AiToolTrace[] | undefined): LoadedModuleBadge[] {
    if (!traces) return [];
    const entry = traces.find((t) => t.tool === "memory_modules");
    const raw = entry?.result?.modules;
    return Array.isArray(raw) ? (raw as LoadedModuleBadge[]) : [];
}

function LoadedModulesStrip({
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
            <span className="font-mono text-[10px] text-[var(--text-muted)]">~{totalTok} tok</span>
        </div>
    );
}

function ToolTraceSummary({
    traces,
    messageId,
    onApproved,
}: {
    traces: AiToolTrace[];
    messageId?: string;
    onApproved: () => void;
}) {
    const guardrailAudit = traces.find((t) => t.tool === "guardrail_audit");
    const actionEntries = traces
        .map((trace, traceIndex) => ({ trace, traceIndex }))
        .filter(({ trace: t }) => isRealToolError(t));
    const actionTraces = actionEntries.map((e) => e.trace);
    const [expanded, setExpanded] = useState(false);

    const verdict =
        typeof guardrailAudit?.result?.verdict === "string" ? guardrailAudit.result.verdict : null;
    const mutatingCount =
        typeof guardrailAudit?.result?.mutating_succeeded === "number"
            ? guardrailAudit.result.mutating_succeeded
            : 0;
    const showGuardrailBadge =
        verdict === "verified_action" ||
        verdict === "verified_read" ||
        verdict === "approval_required" ||
        verdict === "unverified_claim_caught";

    if (actionTraces.length === 0 && !showGuardrailBadge) return null;
    const totalMs = actionTraces.reduce((acc, t) => acc + (t.duration_ms ?? 0), 0);

    return (
        <div className="space-y-1.5 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
                {actionTraces.length > 0 && (
                    <button
                        type="button"
                        onClick={() => setExpanded((v) => !v)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--status-err)]/35 bg-[var(--status-err-bg)]/45 px-2.5 py-1 text-[11px] font-medium text-[var(--status-err)] transition hover:border-[var(--status-err)]/60"
                    >
                        <ShieldAlert className="h-3 w-3" />
                        <span>
                            {actionTraces.length} {actionTraces.length === 1 ? "tool issue" : "tool issues"}
                            {totalMs > 0 ? ` · ${totalMs}ms` : ""}
                        </span>
                        {expanded ? (
                            <ChevronDown className="h-3 w-3" />
                        ) : (
                            <ChevronRight className="h-3 w-3" />
                        )}
                    </button>
                )}
                {verdict === "verified_action" && (
                    <span
                        title="Sentinel verified that every device or state change completed deterministically."
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-ok)]"
                    >
                        <ShieldCheck className="h-3 w-3" />
                        <span>{mutatingCount > 1 ? `Verified · ${mutatingCount} changes` : "Verified"}</span>
                    </span>
                )}
                {verdict === "verified_read" && (
                    <span
                        title="Grounded in live Sentinel telemetry."
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/65 px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]"
                    >
                        <ShieldCheck className="h-3 w-3 text-[var(--status-ok)]" />
                        <span>Grounded</span>
                    </span>
                )}
                {verdict === "approval_required" && (
                    <span
                        title="Guarded action paused until you tap Approve & Run."
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-warn)]"
                    >
                        <ShieldAlert className="h-3 w-3" />
                        <span>Approval Required</span>
                    </span>
                )}
                {verdict === "unverified_claim_caught" && (
                    <span
                        title="Sentinel guardrail caught a claimed action with zero executed commands."
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-err)]"
                    >
                        <ShieldAlert className="h-3 w-3" />
                        <span>Guardrail Notice</span>
                    </span>
                )}
            </div>
            {expanded && actionEntries.length > 0 && (
                <div className="space-y-1.5">
                    {actionEntries.map(({ trace: tr, traceIndex }) => (
                        <ToolTraceChip
                            key={`tr-${traceIndex}`}
                            trace={tr}
                            messageId={messageId}
                            traceIndex={traceIndex}
                            onApproved={onApproved}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

function formatSessionRelativeTime(iso: string): string {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (diffSec < 60) return "Now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
    const dt = new Date(ms);
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startYesterday = startToday - 86_400_000;
    if (ms >= startToday) {
        return dt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    if (ms >= startYesterday) {
        return "Yesterday";
    }
    return dt.toLocaleDateString([], { month: "short", day: "numeric" });
}

function groupChatSessions(list: AiChatSession[]): Array<{ label: string; items: AiChatSession[] }> {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startYesterday = startToday - 86_400_000;
    const startWeek = startToday - 7 * 86_400_000;
    const today: AiChatSession[] = [];
    const yesterday: AiChatSession[] = [];
    const week: AiChatSession[] = [];
    const earlier: AiChatSession[] = [];
    for (const s of list) {
        const ms = Date.parse(s.updated_at || s.created_at);
        if (!Number.isFinite(ms) || ms >= startToday) {
            today.push(s);
        } else if (ms >= startYesterday) {
            yesterday.push(s);
        } else if (ms >= startWeek) {
            week.push(s);
        } else {
            earlier.push(s);
        }
    }
    return [
        { label: "Today", items: today },
        { label: "Yesterday", items: yesterday },
        { label: "Previous 7 Days", items: week },
        { label: "Earlier", items: earlier },
    ].filter((g) => g.items.length > 0);
}

async function maybeOptimizeImageForChat(file: File): Promise<File> {
    if (
        typeof window === "undefined" ||
        !file.type.startsWith("image/") ||
        file.type === "image/gif" ||
        file.size <= 3_500_000
    ) {
        return file;
    }
    try {
        const bitmap = await createImageBitmap(file);
        const maxSide = 2048;
        const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
            bitmap.close();
            return file;
        }
        ctx.drawImage(bitmap, 0, 0, w, h);
        bitmap.close();
        const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), "image/jpeg", 0.86),
        );
        if (!blob || blob.size >= file.size) return file;
        const nextName = file.name.replace(/\.[^.]+$/, ".jpg");
        return new File([blob], nextName, { type: "image/jpeg" });
    } catch {
        return file;
    }
}

export function AssistantPage() {
    const qc = useQueryClient();
    const mobilePrefs = useMobilePrefs();
    const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
        if (typeof window === "undefined") return null;
        return new URLSearchParams(window.location.search).get("session");
    });
    const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
    const [modelMenuOpen, setModelMenuOpen] = useState(false);
    const [inputText, setInputText] = useState("");
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [sessionSearch, setSessionSearch] = useState("");
    const [sessionTab, setSessionTab] = useState<"all" | "pinned">("all");
    const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
    const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
    const [editingMessageText, setEditingMessageText] = useState("");
    const [handsFreeVoice, setHandsFreeVoice] = useState(false);
    const [isSpeakingReply, setIsSpeakingReply] = useState(false);
    const [briefingRunning, setBriefingRunning] = useState(false);
    const [focusMode, setFocusMode] = useState<"sre" | "home" | "concise" | null>(null);
    const [micLevels, setMicLevels] = useState<number[]>([0.2, 0.3, 0.4, 0.5, 0.4, 0.3, 0.2]);
    const [addingShortcut, setAddingShortcut] = useState(false);
    const [newShortcutLabel, setNewShortcutLabel] = useState("");
    const [newShortcutPrompt, setNewShortcutPrompt] = useState("");
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameDraft, setRenameDraft] = useState("");
    const [attachedContext, setAttachedContext] = useState<AttachedContextChip[]>([]);
    const [uploadedFiles, setUploadedFiles] = useState<UploadedChatFileChip[]>([]);
    const [isUploadingFile, setIsUploadingFile] = useState(false);
    const [showJumpBottom, setShowJumpBottom] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsKey, setSettingsKey] = useState(0);
    const [memoryOpen, setMemoryOpen] = useState(false);
    const [pinnedModules, setPinnedModules] = useState<string[]>([]);
    const [taskMode, setTaskMode] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;
        return new URLSearchParams(window.location.search).get("task") === "1";
    });
    const [liveStream, setLiveStream] = useState<LiveStreamState | null>(null);
    const [freshMessageIds, setFreshMessageIds] = useState<Set<string>>(() => new Set());
    const [dismissedApprovalKey, setDismissedApprovalKey] = useState<string | null>(null);
    const [isListening, setIsListening] = useState(false);
    const [isTranscribing, setIsTranscribing] = useState(false);
    const [recordingSecs, setRecordingSecs] = useState(0);

    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const feedContentRef = useRef<HTMLDivElement | null>(null);
    const scrollBottomRef = useRef<HTMLDivElement | null>(null);
    const positionedSessionRef = useRef<string | null>(null);
    const stickToBottomRef = useRef(true);
    const programmaticScrollUntilRef = useRef(0);
    const prevMsgCountRef = useRef(0);
    const finishTimerRef = useRef<number | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const sendingRef = useRef(false);
    const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const audioChunksRef = useRef<Blob[]>([]);
    const recTimerRef = useRef<number | null>(null);
    const holdStartRef = useRef<number>(0);
    const holdAutoSendRef = useRef<boolean>(false);
    const handsFreeRef = useRef<boolean>(false);
    const startVoiceRef = useRef<((autoSend: boolean) => Promise<void>) | null>(null);
    const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
    const audioCtxRef = useRef<AudioContext | null>(null);
    const waveformRafRef = useRef<number | null>(null);
    const chatSwipeRef = useRef<{ startX: number; startY: number } | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);

    const mediaRecordSupported =
        typeof navigator !== "undefined" &&
        typeof navigator.mediaDevices?.getUserMedia === "function" &&
        typeof MediaRecorder !== "undefined";
    const speechSupported = mediaRecordSupported || Boolean(getSpeechRecognitionCtor());

    const { data: actorPersona } = useQuery({
        queryKey: ["ai-actor-persona"],
        queryFn: () => aiKnowledgeApi.getPersona(),
        staleTime: 30_000,
        retry: false,
    });
    const isHouseholdPersona = actorPersona?.persona === "household";

    const trimmedSearch = sessionSearch.trim();
    const { data: chatSearchData } = useQuery({
        queryKey: ["ai-chat-search", trimmedSearch],
        queryFn: () => aiKnowledgeApi.searchChatMessages(trimmedSearch, 18),
        enabled: trimmedSearch.length >= 2,
        staleTime: 15_000,
    });
    const { data: pinnedMessagesData } = useQuery({
        queryKey: ["ai-chat-pinned"],
        queryFn: () => aiKnowledgeApi.listPinnedMessages(),
        staleTime: 20_000,
    });
    const { data: briefingSchedule } = useQuery({
        queryKey: ["ai-briefing-schedule"],
        queryFn: () => aiKnowledgeApi.getBriefingSchedule(),
        staleTime: 60_000,
        retry: false,
    });
    const { data: shortcutsData } = useQuery({
        queryKey: ["ai-prompt-shortcuts"],
        queryFn: () => aiKnowledgeApi.listPromptShortcuts(),
        staleTime: 60_000,
        retry: false,
    });
    const savedShortcuts = shortcutsData?.shortcuts ?? [];

    const saveShortcutsMut = useMutation({
        mutationFn: (shortcuts: PromptShortcut[]) => aiKnowledgeApi.savePromptShortcuts(shortcuts),
        onSuccess: (res) => {
            qc.setQueryData(["ai-prompt-shortcuts"], res);
            setAddingShortcut(false);
            setNewShortcutLabel("");
            setNewShortcutPrompt("");
            toast.ok("Updated saved prompt shortcuts");
        },
        onError: () => toast.err("Could not save prompt shortcuts"),
    });

    const forkFromMut = useMutation({
        mutationFn: ({ sessionId, messageId }: { sessionId: string; messageId: string }) =>
            aiKnowledgeApi.forkSessionFrom(sessionId, messageId),
        onSuccess: (forked) => {
            hapticTap("medium");
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
            setActiveSessionId(forked.id);
            toast.ok(`Forked chat: ${forked.title}`);
        },
        onError: () => toast.err("Could not fork conversation"),
    });

    const togglePinMut = useMutation({
        mutationFn: ({ messageId, pinned }: { messageId: string; pinned: boolean }) =>
            aiKnowledgeApi.setMessagePinned(messageId, pinned),
        onSuccess: (_res, vars) => {
            hapticTap("light");
            qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", effectiveSessionId], (prev = []) =>
                prev.map((m) => (m.id === vars.messageId ? { ...m, pinned: vars.pinned } : m)),
            );
            void qc.invalidateQueries({ queryKey: ["ai-chat-pinned"] });
            toast.ok(vars.pinned ? "Pinned message" : "Unpinned message");
        },
        onError: () => toast.err("Could not update pin"),
    });

    const toggleBriefingMut = useMutation({
        mutationFn: (enabled: boolean) =>
            aiKnowledgeApi.updateBriefingSchedule({
                enabled,
                morning_time: briefingSchedule?.morning_time ?? "07:00",
                evening_enabled: briefingSchedule?.evening_enabled ?? false,
                evening_time: briefingSchedule?.evening_time ?? "21:00",
                send_push: briefingSchedule?.send_push ?? true,
            }),
        onSuccess: (cfg) => {
            hapticTap("light");
            qc.setQueryData(["ai-briefing-schedule"], cfg);
            toast.ok(
                cfg.enabled
                    ? `Daily Briefing scheduled for ${cfg.morning_time}`
                    : "Daily Briefing schedule paused",
            );
        },
        onError: () => toast.err("Could not update Daily Briefing schedule"),
    });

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

    const { data: rawMessages, isFetching: loadingMessages } = useQuery({
        queryKey: ["ai-chat-messages", effectiveSessionId],
        queryFn: () =>
            effectiveSessionId ? api.listAiChatMessages(effectiveSessionId) : Promise.resolve([]),
        enabled: Boolean(effectiveSessionId) && liveStream === null,
        staleTime: 15_000,
        refetchOnWindowFocus: false,
    });

    const messages = useMemo(() => dedupeMessages(rawMessages ?? []), [rawMessages]);

    const createSessionMut = useMutation({
        mutationFn: () => api.createAiChatSession("New Chat"),
        onSuccess: (created) => {
            qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", created.id], []);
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

    const renameSessionMut = useMutation({
        mutationFn: ({ id, title }: { id: string; title: string }) => api.renameAiChatSession(id, title),
        onSuccess: () => {
            setRenamingId(null);
            setRenameDraft("");
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
        },
        onError: () => toast.err("Could not rename chat"),
    });

    const pendingApprovals = useMemo(() => collectPendingApprovals(messages), [messages]);
    const approvalBatchKey = pendingApprovals.map((p) => `${p.messageId}:${p.traceIndex}`).join(",");
    const approvalTrayMinimized = Boolean(approvalBatchKey) && dismissedApprovalKey === approvalBatchKey;

    const handleExportMarkdown = useCallback(() => {
        if (messages.length === 0) return;
        const activeTitle =
            sessions.find((s) => s.id === effectiveSessionId)?.title ?? "Sentinel AI Conversation";
        const md = [
            `# ${activeTitle}`,
            "",
            ...messages.map((m) => {
                const who = m.role === "user" ? "## You" : "## Sentinel AI";
                return `${who}\n\n${m.content.trim()}\n`;
            }),
        ].join("\n");
        const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${
            activeTitle
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .slice(0, 48) || "sentinel-chat"
        }.md`;
        a.click();
        URL.revokeObjectURL(url);
        toast.ok("Exported conversation as Markdown");
    }, [effectiveSessionId, messages, sessions]);

    const isStreamingActive = liveStream !== null;

    const smoothScrollToBottom = useCallback(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        stickToBottomRef.current = true;
        programmaticScrollUntilRef.current = performance.now() + 750;
        setShowJumpBottom(false);
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }, []);

    useLayoutEffect(() => {
        const el = scrollContainerRef.current;
        if (!el) return;

        // Opening a conversation or switching sessions: position cleanly at the latest message
        // BEFORE paint (instant, no jarring rapid scroll through the entire history).
        if (effectiveSessionId && positionedSessionRef.current !== effectiveSessionId) {
            if (messages.length > 0) {
                programmaticScrollUntilRef.current = performance.now() + 250;
                el.scrollTop = el.scrollHeight;
                positionedSessionRef.current = effectiveSessionId;
                stickToBottomRef.current = true;
                prevMsgCountRef.current = messages.length;
            } else if (!loadingMessages) {
                positionedSessionRef.current = effectiveSessionId;
                stickToBottomRef.current = true;
                prevMsgCountRef.current = 0;
            }
            return;
        }

        const grew = messages.length > prevMsgCountRef.current;
        prevMsgCountRef.current = messages.length;

        if (isStreamingActive) {
            // Immediately reveal the user bubble + thinking bubble when a new turn starts
            if (stickToBottomRef.current) {
                programmaticScrollUntilRef.current = performance.now() + 750;
                el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            }
        } else if (grew && stickToBottomRef.current) {
            programmaticScrollUntilRef.current = performance.now() + 650;
            el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
        }
    }, [effectiveSessionId, loadingMessages, messages.length, isStreamingActive]);

    // Continuous 60/120fps damped scroll-follow while thinking & streaming words grow the feed height
    useEffect(() => {
        if (!isStreamingActive) return;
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

        // Trigger immediately on stream start (plus next frame after layout/keyboard settle)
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
    }, [isStreamingActive]);

    const commitFinishedStream = useCallback(
        (res: { session: AiChatSession; user_message: AiChatMessage; assistant_message: AiChatMessage }) => {
            if (finishTimerRef.current !== null) {
                window.clearTimeout(finishTimerRef.current);
                finishTimerRef.current = null;
            }
            setActiveSessionId(res.session.id);
            qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", res.session.id], (prev = []) =>
                dedupeMessages([...prev, res.user_message, res.assistant_message]),
            );
            setLiveStream(null);
            hapticTap("success");
            const shouldSpeak = mobilePrefs.voiceReadbackEnabled || handsFreeRef.current;
            if (
                shouldSpeak &&
                typeof window !== "undefined" &&
                res.assistant_message.content.trim().length > 0
            ) {
                const reListenIfHandsFree = () => {
                    setIsSpeakingReply(false);
                    if (handsFreeRef.current && startVoiceRef.current) {
                        window.setTimeout(() => {
                            if (handsFreeRef.current && startVoiceRef.current) {
                                void startVoiceRef.current(true);
                            }
                        }, 350);
                    }
                };
                const rawReply = res.assistant_message.content;
                void (async () => {
                    setIsSpeakingReply(true);
                    const neuralBlob = await aiKnowledgeApi.synthesizeSpeechBlob(rawReply, selectedProfileId);
                    if (neuralBlob) {
                        if (ttsAudioRef.current) {
                            ttsAudioRef.current.pause();
                        }
                        const url = URL.createObjectURL(neuralBlob);
                        const audio = new Audio(url);
                        ttsAudioRef.current = audio;
                        audio.onended = () => {
                            URL.revokeObjectURL(url);
                            ttsAudioRef.current = null;
                            reListenIfHandsFree();
                        };
                        audio.onerror = () => {
                            URL.revokeObjectURL(url);
                            ttsAudioRef.current = null;
                            reListenIfHandsFree();
                        };
                        try {
                            await audio.play();
                            return;
                        } catch {
                            URL.revokeObjectURL(url);
                            ttsAudioRef.current = null;
                        }
                    }
                    if ("speechSynthesis" in window) {
                        try {
                            window.speechSynthesis.cancel();
                            const plain = rawReply
                                .replace(/```[\s\S]*?```/g, "")
                                .replace(/[#*_`]/g, "")
                                .replace(/\s+/g, " ")
                                .trim()
                                .slice(0, 420);
                            if (plain) {
                                const utter = new SpeechSynthesisUtterance(plain);
                                utter.rate = 1.05;
                                utter.onend = reListenIfHandsFree;
                                utter.onerror = () => setIsSpeakingReply(false);
                                window.speechSynthesis.speak(utter);
                                return;
                            }
                        } catch {
                            // ignore speech synthesis restrictions
                        }
                    }
                    reListenIfHandsFree();
                })();
            } else if (handsFreeRef.current && startVoiceRef.current) {
                window.setTimeout(() => {
                    if (handsFreeRef.current && startVoiceRef.current) {
                        void startVoiceRef.current(true);
                    }
                }, 450);
            }
            void qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
            void qc.invalidateQueries({ queryKey: ["ai-timers-active"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["household-members"] });
            void qc.invalidateQueries({ queryKey: ["ai-memories"] });
        },
        [mobilePrefs.voiceReadbackEnabled, qc, selectedProfileId],
    );

    const stopStreaming = useCallback(() => {
        if (finishTimerRef.current !== null) {
            window.clearTimeout(finishTimerRef.current);
            finishTimerRef.current = null;
        }
        abortRef.current?.abort();
        abortRef.current = null;
        sendingRef.current = false;
        setLiveStream(null);
    }, []);

    const togglePinModule = useCallback((slug: string) => {
        setPinnedModules((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));
    }, []);

    const handleUploadFiles = useCallback(async (rawFiles: FileList | File[]) => {
        const list = Array.from(rawFiles).slice(0, 4);
        if (list.length === 0) return;
        setIsUploadingFile(true);
        try {
            for (const f of list) {
                const optimized = await maybeOptimizeImageForChat(f);
                const uploaded = await api.uploadAiChatFile(optimized);
                setUploadedFiles((prev) =>
                    prev.some((x) => x.upload_id === uploaded.upload_id) ? prev : [...prev, uploaded],
                );
            }
            hapticTap("light");
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not upload file");
        } finally {
            setIsUploadingFile(false);
        }
    }, []);

    const handleSend = useCallback(
        async (overrideText?: string) => {
            if (sendingRef.current) return;
            const text = (overrideText ?? inputText).trim();
            const pendingUploads = overrideText ? [] : uploadedFiles;
            if (!text && pendingUploads.length === 0) return;

            // Lock synchronously BEFORE any await so rapid taps or Enter+Submit can never send twice
            sendingRef.current = true;
            stickToBottomRef.current = true;
            programmaticScrollUntilRef.current = performance.now() + 900;
            setShowJumpBottom(false);

            const ctxLines = attachedContext.map((chip) => {
                if (chip.kind === "runbook" && chip.slug) {
                    return `[Attached Runbook Page: "${chip.label}" (slug: "${chip.slug}") — read it with runbook_read before answering]`;
                }
                if (chip.kind === "telemetry") {
                    return `[Attached Live Context: Query live Prometheus Telemetry via telemetry_summary]`;
                }
                return `[Attached Context: ${chip.label}]`;
            });
            const focusPrefix =
                focusMode && !/^@(?:sre|home|concise|deep)\s+/i.test(text) ? `@${focusMode} ` : "";
            const focusedText = `${focusPrefix}${text}`;
            const outboundText =
                ctxLines.length > 0 ? `${ctxLines.join("\n")}\n\n${focusedText}` : focusedText;
            const attachmentIds = pendingUploads.map((u) => u.upload_id);
            const displayUserText =
                pendingUploads.length > 0
                    ? `${pendingUploads
                          .map((u) => `[[upload:${u.kind}|${u.upload_id}|${u.filename}]]`)
                          .join(
                              "\n",
                          )}\n${text || `Analyze ${pendingUploads.length} uploaded file${pendingUploads.length === 1 ? "" : "s"}`}`
                    : text;

            setInputText("");
            setAttachedContext([]);
            setUploadedFiles([]);
            if (textareaRef.current) {
                textareaRef.current.style.height = "auto";
            }

            const ctrl = new AbortController();
            abortRef.current = ctrl;
            setLiveStream({
                sessionId: effectiveSessionId,
                userText: displayUserText,
                status: "Thinking…",
                startedAtMs: Date.now(),
                thinkingMs: null,
                thoughts: [],
                loadedModules: [],
                activeTool: null,
                completedTraces: [],
                learnedMemories: [],
                partialText: "",
                finishingResponse: null,
            });

            let sid = effectiveSessionId;
            try {
                if (!sid) {
                    const seedTitle = text || pendingUploads[0]?.filename || "New Chat";
                    const created = await api.createAiChatSession(seedTitle.slice(0, 50));
                    sid = created.id;
                    // Seed empty cache & cancel any background fetch so switching to the new session never races with stream completion
                    await qc.cancelQueries({ queryKey: ["ai-chat-messages", sid] });
                    qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", sid], []);
                    setActiveSessionId(sid);
                    setLiveStream((prev) => (prev ? { ...prev, sessionId: sid } : prev));
                } else {
                    await qc.cancelQueries({ queryKey: ["ai-chat-messages", sid] });
                }

                await api.streamAiChatMessage(
                    sid,
                    outboundText,
                    selectedProfileId,
                    (ev) => {
                        if (ev.type === "status") {
                            setLiveStream((prev) => (prev ? { ...prev, status: ev.message } : prev));
                        } else if (ev.type === "thinking") {
                            setLiveStream((prev) =>
                                prev
                                    ? {
                                          ...prev,
                                          thoughts: [...prev.thoughts, ev.text],
                                      }
                                    : prev,
                            );
                        } else if (ev.type === "plan") {
                            setLiveStream((prev) =>
                                prev
                                    ? {
                                          ...prev,
                                          plan: { title: ev.title, steps: ev.steps },
                                      }
                                    : prev,
                            );
                        } else if (ev.type === "modules_loaded") {
                            setLiveStream((prev) => (prev ? { ...prev, loadedModules: ev.modules } : prev));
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
                                prev
                                    ? {
                                          ...prev,
                                          thinkingMs:
                                              prev.thinkingMs ?? Math.max(150, Date.now() - prev.startedAtMs),
                                          partialText: prev.partialText + ev.text,
                                      }
                                    : prev,
                            );
                        } else if (ev.type === "done") {
                            const res = ev.response;
                            const finalReply = res.assistant_message.content;
                            if (finalReply.trim().length > 0) {
                                // Let SmoothStreamingReply glide cleanly through its final words before swapping
                                setLiveStream((prev) =>
                                    prev
                                        ? {
                                              ...prev,
                                              partialText: finalReply,
                                              completedTraces:
                                                  res.assistant_message.tool_calls ?? prev.completedTraces,
                                              finishingResponse: res,
                                          }
                                        : prev,
                                );
                                if (finishTimerRef.current !== null) {
                                    window.clearTimeout(finishTimerRef.current);
                                }
                                finishTimerRef.current = window.setTimeout(() => {
                                    commitFinishedStream(res);
                                }, 550);
                            } else {
                                setFreshMessageIds((prev) => {
                                    const next = new Set(prev);
                                    next.add(res.assistant_message.id);
                                    return next;
                                });
                                commitFinishedStream(res);
                            }
                        } else if (ev.type === "error") {
                            toast.err(ev.message);
                            setLiveStream(null);
                            hapticTap("error");
                        }
                    },
                    ctrl.signal,
                    pinnedModules,
                    taskMode,
                    attachmentIds,
                );
            } catch (err) {
                if (!ctrl.signal.aborted) {
                    toast.err(err instanceof Error ? err.message : "Assistant stream failed");
                }
                setLiveStream(null);
            } finally {
                abortRef.current = null;
                sendingRef.current = false;
            }
        },
        [
            attachedContext,
            commitFinishedStream,
            effectiveSessionId,
            focusMode,
            inputText,
            pinnedModules,
            qc,
            selectedProfileId,
            taskMode,
            uploadedFiles,
        ],
    );

    const stopRecTimer = useCallback(() => {
        if (recTimerRef.current !== null) {
            window.clearInterval(recTimerRef.current);
            recTimerRef.current = null;
        }
        setRecordingSecs(0);
    }, []);

    const startBrowserSpeechFallback = useCallback(
        (autoSend: boolean) => {
            const Ctor = getSpeechRecognitionCtor();
            if (!Ctor) {
                toast.info(
                    "Configure an OpenAI or Gemini profile in Models for server-side voice transcription on iOS PWA.",
                );
                return;
            }
            const rec = new Ctor();
            rec.lang = "en-US";
            rec.interimResults = false;
            rec.continuous = false;
            rec.onresult = (ev) => {
                const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
                if (transcript) {
                    hapticTap("success");
                    if (autoSend) {
                        void handleSend(transcript);
                    } else {
                        setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
                    }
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
        },
        [handleSend],
    );

    const stopVoiceRecording = useCallback(() => {
        stopRecTimer();
        if (recognitionRef.current) {
            try {
                recognitionRef.current.stop();
            } catch {
                // ignore
            }
            recognitionRef.current = null;
        }
        const mr = mediaRecorderRef.current;
        if (mr && mr.state !== "inactive") {
            try {
                mr.stop();
            } catch {
                // ignore
            }
        }
        setIsListening(false);
    }, [stopRecTimer]);

    const startVoiceRecording = useCallback(
        async (autoSendOnStop: boolean) => {
            if (isListening || isTranscribing) return;
            holdAutoSendRef.current = autoSendOnStop;
            hapticTap("medium");

            if (!mediaRecordSupported) {
                startBrowserSpeechFallback(autoSendOnStop);
                return;
            }

            try {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                mediaStreamRef.current = stream;
                // Attach live Web Audio AnalyserNode for real-time mic waveform bars
                try {
                    const AudioCtx =
                        window.AudioContext ||
                        (window as unknown as { webkitAudioContext?: typeof AudioContext })
                            .webkitAudioContext;
                    if (AudioCtx) {
                        const ctx = new AudioCtx();
                        audioCtxRef.current = ctx;
                        const src = ctx.createMediaStreamSource(stream);
                        const analyser = ctx.createAnalyser();
                        analyser.fftSize = 64;
                        src.connect(analyser);
                        const bins = new Uint8Array(analyser.frequencyBinCount);
                        const pump = () => {
                            if (!mediaStreamRef.current) return;
                            analyser.getByteFrequencyData(bins);
                            const nextLevels = [1, 3, 5, 7, 9, 12, 15].map((b) =>
                                Math.max(0.18, Math.min(1, (bins[b] ?? 0) / 160)),
                            );
                            setMicLevels(nextLevels);
                            waveformRafRef.current = window.requestAnimationFrame(pump);
                        };
                        waveformRafRef.current = window.requestAnimationFrame(pump);
                    }
                } catch {
                    // ignore Web Audio analyser errors on restricted devices
                }
                const mimeType = MediaRecorder.isTypeSupported("audio/mp4")
                    ? "audio/mp4"
                    : MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
                      ? "audio/webm;codecs=opus"
                      : MediaRecorder.isTypeSupported("audio/webm")
                        ? "audio/webm"
                        : "";
                const recorder = mimeType
                    ? new MediaRecorder(stream, { mimeType })
                    : new MediaRecorder(stream);
                audioChunksRef.current = [];
                recorder.ondataavailable = (ev) => {
                    if (ev.data && ev.data.size > 0) {
                        audioChunksRef.current.push(ev.data);
                    }
                };
                recorder.onstop = () => {
                    stopRecTimer();
                    if (waveformRafRef.current !== null) {
                        window.cancelAnimationFrame(waveformRafRef.current);
                        waveformRafRef.current = null;
                    }
                    if (audioCtxRef.current) {
                        void audioCtxRef.current.close().catch(() => {});
                        audioCtxRef.current = null;
                    }
                    for (const track of stream.getTracks()) {
                        track.stop();
                    }
                    mediaStreamRef.current = null;
                    mediaRecorderRef.current = null;
                    setIsListening(false);

                    const actualMime = recorder.mimeType || mimeType || "audio/mp4";
                    const blob = new Blob(audioChunksRef.current, { type: actualMime });
                    audioChunksRef.current = [];
                    if (blob.size < 256) return;

                    setIsTranscribing(true);
                    const reader = new FileReader();
                    reader.onloadend = () => {
                        const dataUrl = typeof reader.result === "string" ? reader.result : "";
                        void api
                            .transcribeAudio({
                                audio_base64: dataUrl,
                                mime_type: actualMime,
                                profile_id: selectedProfileId,
                            })
                            .then((res) => {
                                if (res.ok && res.text.trim().length > 0) {
                                    hapticTap("success");
                                    const spoken = res.text.trim();
                                    if (holdAutoSendRef.current) {
                                        void handleSend(spoken);
                                    } else {
                                        setInputText((prev) => (prev ? `${prev} ${spoken}` : spoken));
                                    }
                                } else if (res.provider === "none") {
                                    if (getSpeechRecognitionCtor()) {
                                        toast.info("Using on-device speech recognition…");
                                        startBrowserSpeechFallback(holdAutoSendRef.current);
                                    } else {
                                        toast.info(
                                            res.message ||
                                                "Add an OpenAI or Gemini profile in Models to enable iOS voice transcription.",
                                        );
                                    }
                                } else {
                                    toast.err(res.message || "Could not transcribe voice recording.");
                                }
                            })
                            .catch((err) => {
                                toast.err(
                                    err instanceof Error ? err.message : "Voice transcription request failed",
                                );
                            })
                            .finally(() => {
                                setIsTranscribing(false);
                            });
                    };
                    reader.readAsDataURL(blob);
                };

                mediaRecorderRef.current = recorder;
                recorder.start();
                setIsListening(true);
                setRecordingSecs(0);
                recTimerRef.current = window.setInterval(() => {
                    setRecordingSecs((s) => s + 1);
                }, 1000);
            } catch {
                // Microphone denied or unavailable: fallback to browser SpeechRecognition if present
                startBrowserSpeechFallback(autoSendOnStop);
            }
        },
        [
            handleSend,
            isListening,
            isTranscribing,
            mediaRecordSupported,
            selectedProfileId,
            startBrowserSpeechFallback,
            stopRecTimer,
        ],
    );

    const toggleVoiceInput = () => {
        if (isListening) {
            stopVoiceRecording();
            return;
        }
        void startVoiceRecording(true);
    };

    useEffect(() => {
        handsFreeRef.current = handsFreeVoice;
    }, [handsFreeVoice]);

    useEffect(() => {
        startVoiceRef.current = startVoiceRecording;
    }, [startVoiceRecording]);

    const stopHandsFreeVoice = useCallback(() => {
        handsFreeRef.current = false;
        setHandsFreeVoice(false);
        setIsSpeakingReply(false);
        stopVoiceRecording();
        if (ttsAudioRef.current) {
            ttsAudioRef.current.pause();
            ttsAudioRef.current = null;
        }
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
    }, [stopVoiceRecording]);

    const toggleHandsFreeVoice = useCallback(() => {
        if (handsFreeRef.current) {
            hapticTap("light");
            stopHandsFreeVoice();
            return;
        }
        hapticTap("medium");
        handsFreeRef.current = true;
        setHandsFreeVoice(true);
        void startVoiceRecording(true);
    }, [startVoiceRecording, stopHandsFreeVoice]);

    const handleRunBriefingNow = useCallback(async () => {
        if (briefingRunning) return;
        setBriefingRunning(true);
        try {
            hapticTap("medium");
            const res = await aiKnowledgeApi.runBriefingNow("morning", false);
            await qc.invalidateQueries({ queryKey: ["ai-chat-sessions"] });
            setActiveSessionId(res.session_id);
            await qc.invalidateQueries({ queryKey: ["ai-chat-messages", res.session_id] });
            toast.ok(`Opened ${res.session_title}`);
        } catch {
            toast.err("Could not generate Daily Briefing");
        } finally {
            setBriefingRunning(false);
        }
    }, [briefingRunning, qc]);

    const handleSaveEditAndRerun = useCallback(
        async (messageId: string, updatedText: string) => {
            const clean = updatedText.trim();
            if (!clean || !effectiveSessionId) return;
            try {
                hapticTap("medium");
                await aiKnowledgeApi.truncateSessionFrom(effectiveSessionId, messageId);
                qc.setQueryData<AiChatMessage[]>(["ai-chat-messages", effectiveSessionId], (prev = []) => {
                    const cutIdx = prev.findIndex((m) => m.id === messageId);
                    return cutIdx >= 0 ? prev.slice(0, cutIdx) : prev;
                });
                setEditingMessageId(null);
                setEditingMessageText("");
                void handleSend(clean);
            } catch {
                toast.err("Could not re-run from edited message");
            }
        },
        [effectiveSessionId, handleSend, qc],
    );

    // Smoothly scroll to and highlight a searched/pinned message after switching sessions
    useEffect(() => {
        if (!highlightMessageId || messages.length === 0) return;
        const found = messages.some((m) => m.id === highlightMessageId);
        if (!found) return;
        const el = document.querySelector(`[data-message-id="${highlightMessageId}"]`);
        if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        const timer = window.setTimeout(() => setHighlightMessageId(null), 2400);
        return () => window.clearTimeout(timer);
    }, [highlightMessageId, messages]);

    // Clean up audio streams and pending finish timer on unmount
    useEffect(() => {
        return () => {
            stopRecTimer();
            if (finishTimerRef.current !== null) {
                window.clearTimeout(finishTimerRef.current);
                finishTimerRef.current = null;
            }
            mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
        };
    }, [stopRecTimer]);

    // Auto-start voice listening when navigated with /assistant?voice=1 (e.g. dock long-press)
    useEffect(() => {
        if (typeof window === "undefined") return;
        const params = new URLSearchParams(window.location.search);
        if (params.get("voice") !== "1") return;
        params.delete("voice");
        const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}`;
        window.history.replaceState({}, "", nextUrl);
        const timer = window.setTimeout(() => {
            void startVoiceRecording(true);
        }, 250);
        return () => window.clearTimeout(timer);
    }, [startVoiceRecording]);

    const isAutoModel = selectedProfileId === "auto";
    const activeProfile =
        selectedProfileId && !isAutoModel
            ? profiles.find((p) => p.id === selectedProfileId)
            : profiles.find((p) => p.is_default);
    const activeModelLabel = isAutoModel
        ? "Auto · Smart"
        : (activeProfile?.name ?? formatShortModelLabel(aiConfig?.provider, aiConfig?.chat_model));

    const closeMobileDrawer = useCallback(() => {
        setMobileDrawerOpen(false);
        setConfirmDeleteId(null);
        setSessionSearch("");
    }, []);

    const drawerSwipe = useSwipeToDismiss({
        onDismiss: closeMobileDrawer,
        enabled: mobileDrawerOpen,
        enableDetents: true,
        initialDetent: "medium",
        mediumPeekRatio: 0.16,
        mobileOnly: false,
    });

    const filteredSessionGroups = useMemo(() => {
        const q = sessionSearch.trim().toLowerCase();
        const filtered = q ? sessions.filter((s) => s.title.toLowerCase().includes(q)) : sessions;
        return groupChatSessions(filtered);
    }, [sessionSearch, sessions]);

    const openSettings = () => {
        setSettingsKey((k) => k + 1);
        setSettingsOpen(true);
    };

    const renderSessionList = (variant: "desktop" | "sheet" = "desktop") => (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5">
            {variant === "desktop" && (
                <Button
                    size="sm"
                    variant="primary"
                    disabled={createSessionMut.isPending}
                    onClick={() => {
                        hapticTap("light");
                        createSessionMut.mutate();
                    }}
                    className="w-full justify-center rounded-xl"
                >
                    <SquarePen className="h-3.5 w-3.5" />
                    <span>New Chat</span>
                </Button>
            )}

            <div className="flex shrink-0 items-center gap-1 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 p-0.5 text-[11.5px]">
                <button
                    type="button"
                    onClick={() => {
                        hapticTap("light");
                        setSessionTab("all");
                    }}
                    className={`flex-1 cursor-pointer rounded-lg py-1 font-semibold transition ${
                        sessionTab === "all"
                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    Chats
                </button>
                <button
                    type="button"
                    onClick={() => {
                        hapticTap("light");
                        setSessionTab("pinned");
                    }}
                    className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg py-1 font-semibold transition ${
                        sessionTab === "pinned"
                            ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-2xs"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    <Pin className="h-3 w-3" />
                    <span>Pinned</span>
                    {(pinnedMessagesData?.count ?? 0) > 0 && (
                        <span className="font-mono text-[10px] tabular-nums opacity-80">
                            {pinnedMessagesData?.count}
                        </span>
                    )}
                </button>
            </div>

            {sessionTab === "all" && (
                <div className="relative shrink-0">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                        type="search"
                        value={sessionSearch}
                        onChange={(e) => setSessionSearch(e.target.value)}
                        placeholder="Search chats & messages…"
                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 pr-8 pl-8.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 focus:outline-none"
                    />
                    {sessionSearch && (
                        <button
                            type="button"
                            onClick={() => setSessionSearch("")}
                            aria-label="Clear search"
                            className="absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3 w-3" />
                        </button>
                    )}
                </div>
            )}

            <div
                ref={variant === "sheet" ? drawerSwipe.bodyRef : undefined}
                className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pr-0.5"
            >
                {sessionTab === "pinned" ? (
                    (pinnedMessagesData?.hits?.length ?? 0) === 0 ? (
                        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center">
                            <Pin className="h-5 w-5 text-[var(--text-muted)]" />
                            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                No pinned messages yet
                            </div>
                            <p className="max-w-[220px] text-[12px] leading-relaxed text-[var(--text-muted)]">
                                Tap Pin on any Sentinel answer to keep playbooks, codes, or summaries one tap
                                away.
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-1.5">
                            {(pinnedMessagesData?.hits ?? []).map((hit) => (
                                <button
                                    key={hit.message_id}
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setActiveSessionId(hit.session_id);
                                        setHighlightMessageId(hit.message_id);
                                        if (variant === "sheet") {
                                            drawerSwipe.dismissAnimated();
                                        }
                                    }}
                                    className="w-full cursor-pointer rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 p-2.5 text-left transition hover:border-[var(--accent)]/45 hover:bg-[var(--bg-hover)]/75"
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="truncate text-[11.5px] font-semibold text-[var(--accent)]">
                                            {hit.session_title}
                                        </span>
                                        <Pin className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                    </div>
                                    <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-[var(--text-secondary)]">
                                        {hit.snippet}
                                    </p>
                                </button>
                            ))}
                        </div>
                    )
                ) : sessions.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center">
                        <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Sparkles className="h-5 w-5" />
                        </div>
                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                            No conversations yet
                        </div>
                        <p className="max-w-[220px] text-[12px] leading-relaxed text-[var(--text-muted)]">
                            Control lights, inspect cameras, or teach Sentinel your household routines.
                        </p>
                    </div>
                ) : filteredSessionGroups.length === 0 && (chatSearchData?.hits?.length ?? 0) === 0 ? (
                    <div className="px-3 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        No chats or messages matching “{sessionSearch.trim()}”
                    </div>
                ) : (
                    <>
                        {trimmedSearch.length >= 2 && (chatSearchData?.hits?.length ?? 0) > 0 && (
                            <div className="space-y-1.5 pb-1">
                                <div className="px-2.5 pt-1 text-[10.5px] font-bold tracking-wider text-[var(--accent)] uppercase">
                                    Matching Messages ({chatSearchData?.hits.length})
                                </div>
                                {(chatSearchData?.hits ?? []).slice(0, 8).map((hit) => (
                                    <button
                                        key={`hit-${hit.message_id}`}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setActiveSessionId(hit.session_id);
                                            setHighlightMessageId(hit.message_id);
                                            if (variant === "sheet") {
                                                drawerSwipe.dismissAnimated();
                                            }
                                        }}
                                        className="w-full cursor-pointer rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 p-2.5 text-left transition hover:border-[var(--accent)]/45 hover:bg-[var(--bg-hover)]/75"
                                    >
                                        <div className="flex items-center justify-between gap-2 text-[11px]">
                                            <span className="truncate font-semibold text-[var(--text-primary)]">
                                                {hit.session_title}
                                            </span>
                                            <span className="shrink-0 capitalize text-[var(--text-muted)]">
                                                {hit.role}
                                            </span>
                                        </div>
                                        <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-[var(--text-secondary)]">
                                            {hit.snippet}
                                        </p>
                                    </button>
                                ))}
                            </div>
                        )}
                        {filteredSessionGroups.map((group) => (
                            <div key={group.label} className="space-y-1">
                                <div className="px-2.5 pt-1 text-[10.5px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                    {group.label}
                                </div>
                                {group.items.map((s) => {
                                    const active = s.id === effectiveSessionId;
                                    const confirming = confirmDeleteId === s.id;
                                    const relTime = formatSessionRelativeTime(s.updated_at || s.created_at);
                                    return (
                                        <div
                                            key={s.id}
                                            className={`group flex min-h-[46px] items-center gap-2.5 rounded-2xl border px-2.5 py-2 transition ${
                                                active
                                                    ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/70 shadow-xs"
                                                    : "border-transparent hover:border-[var(--border-subtle)]/70 hover:bg-[var(--bg-hover)]/75"
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    setConfirmDeleteId(null);
                                                    setActiveSessionId(s.id);
                                                    if (variant === "sheet") {
                                                        drawerSwipe.dismissAnimated();
                                                    }
                                                }}
                                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                            >
                                                <span
                                                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition ${
                                                        active
                                                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    <MessageSquare className="h-3.5 w-3.5" />
                                                </span>
                                                <div className="min-w-0 flex-1">
                                                    {renamingId === s.id ? (
                                                        <form
                                                            onSubmit={(e) => {
                                                                e.preventDefault();
                                                                const clean = renameDraft.trim();
                                                                if (clean) {
                                                                    renameSessionMut.mutate({
                                                                        id: s.id,
                                                                        title: clean,
                                                                    });
                                                                } else {
                                                                    setRenamingId(null);
                                                                }
                                                            }}
                                                            onClick={(e) => e.stopPropagation()}
                                                        >
                                                            <input
                                                                type="text"
                                                                autoFocus
                                                                value={renameDraft}
                                                                onChange={(e) =>
                                                                    setRenameDraft(e.target.value)
                                                                }
                                                                onBlur={() => setRenamingId(null)}
                                                                onKeyDown={(e) => {
                                                                    if (e.key === "Escape")
                                                                        setRenamingId(null);
                                                                }}
                                                                className="h-7 w-full rounded-lg border border-[var(--accent)] bg-[var(--bg-canvas)] px-2 text-[12.5px] font-medium text-[var(--text-primary)] focus:outline-none"
                                                            />
                                                        </form>
                                                    ) : (
                                                        <>
                                                            <div
                                                                onDoubleClick={(e) => {
                                                                    e.stopPropagation();
                                                                    setRenamingId(s.id);
                                                                    setRenameDraft(s.title);
                                                                }}
                                                                className={`truncate text-[13.5px] leading-snug ${
                                                                    active
                                                                        ? "font-semibold text-[var(--text-primary)]"
                                                                        : "font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]"
                                                                }`}
                                                            >
                                                                {s.title}
                                                            </div>
                                                            {relTime && (
                                                                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                                                    <span>{relTime}</span>
                                                                    {active && (
                                                                        <span className="font-semibold text-[var(--accent)]">
                                                                            · Active
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </>
                                                    )}
                                                </div>
                                            </button>

                                            {confirming ? (
                                                <div className="flex shrink-0 items-center gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            hapticTap("medium");
                                                            setConfirmDeleteId(null);
                                                            deleteSessionMut.mutate(s.id);
                                                        }}
                                                        className="cursor-pointer rounded-full bg-[var(--status-err)] px-2.5 py-1 text-[11px] font-bold text-white transition active:scale-95"
                                                    >
                                                        Delete
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setConfirmDeleteId(null)}
                                                        aria-label="Cancel delete"
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                    >
                                                        <X className="h-3.5 w-3.5" />
                                                    </button>
                                                </div>
                                            ) : (
                                                <div className="flex shrink-0 items-center gap-0.5">
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setRenamingId(s.id);
                                                            setRenameDraft(s.title);
                                                        }}
                                                        aria-label={`Rename chat ${s.title}`}
                                                        title="Rename chat"
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)]/75 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:opacity-0 sm:group-hover:opacity-100"
                                                    >
                                                        <Pencil className="h-3.5 w-3.5" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            hapticTap("light");
                                                            setConfirmDeleteId(s.id);
                                                        }}
                                                        aria-label={`Delete chat ${s.title}`}
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)]/75 transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)] sm:opacity-0 sm:group-hover:opacity-100"
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                    </>
                )}
            </div>
        </div>
    );

    const activeSessionTitle = useMemo(() => {
        const current = sessions.find((s) => s.id === effectiveSessionId);
        return current?.title?.trim() || "Sentinel";
    }, [effectiveSessionId, sessions]);

    const toggleSpokenReplies = useCallback(() => {
        hapticTap("light");
        const next = !mobilePrefs.voiceReadbackEnabled;
        updateMobilePrefs({ voiceReadbackEnabled: next });
        if (!next && typeof window !== "undefined" && "speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
        toast.info(next ? "Spoken AI voice replies enabled" : "Spoken AI voice replies muted");
    }, [mobilePrefs.voiceReadbackEnabled]);

    const canSend =
        (inputText.trim().length > 0 || uploadedFiles.length > 0) && liveStream === null && !isUploadingFile;

    return (
        <div className="flex h-full min-h-0 w-full flex-col bg-[var(--bg-canvas)] lg:gap-3 lg:p-3">
            {/* Minimal, Calm Top Bar — Model, Brain & Agent Controls Live Inside the Chat Pane */}
            <header className="safe-pt-header relative z-20 shrink-0 border-b border-[var(--border-subtle)]/35 bg-[var(--bg-canvas)] lg:border-0 lg:bg-transparent lg:pt-0">
                <div className="flex h-11 items-center justify-between gap-2 px-3 lg:h-auto lg:px-1">
                    {/* Left: Back to Home + Mobile Chats Drawer + Active Chat Title */}
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                        <Link
                            to="/"
                            aria-label="Back to Sentinel Home"
                            title="Back to Sentinel Home"
                            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/90 px-2 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] active:scale-95 sm:h-9 sm:px-3"
                        >
                            <ArrowLeft className="h-4 w-4 shrink-0" />
                            <span className="hidden sm:inline">Home</span>
                        </Link>

                        <HapticTapButton
                            hapticStyle="light"
                            onClick={() => {
                                dismissMobileKeyboard();
                                setConfirmDeleteId(null);
                                setMobileDrawerOpen(true);
                            }}
                            ariaLabel="Chat history"
                            title="Chat history"
                            className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/90 text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] active:scale-95 lg:hidden"
                        >
                            <MessageSquareText className="h-[15px] w-[15px]" />
                            {sessions.length > 1 && (
                                <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[9px] font-bold text-[var(--accent-fg)] shadow-xs">
                                    {sessions.length > 9 ? "9+" : sessions.length}
                                </span>
                            )}
                        </HapticTapButton>

                        <h1 className="min-w-0 truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-[14px]">
                            {activeSessionTitle}
                        </h1>
                    </div>

                    {/* Right: Minimal New Chat trigger on mobile (Desktop has New Chat in the left rail) */}
                    <div className="flex shrink-0 items-center gap-1">
                        <HapticTapButton
                            hapticStyle="medium"
                            onClick={() => createSessionMut.mutate()}
                            title="New Chat"
                            ariaLabel="New Chat"
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 lg:hidden"
                        >
                            <SquarePen className="h-[17px] w-[17px]" />
                        </HapticTapButton>
                    </div>
                </div>
            </header>

            {/* Main Chat Layout: Frameless Edge-to-Edge on Mobile, 2-Pane Elevated on Desktop */}
            <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-12 lg:gap-3">
                {/* Desktop Sessions Rail */}
                <aside className="sentinel-surface-card hidden min-h-0 flex-col rounded-2xl border border-[var(--border-subtle)] p-3 lg:col-span-3 lg:flex">
                    {renderSessionList()}
                </aside>

                {/* Active Conversation Canvas */}
                <section className="relative flex min-h-0 flex-1 flex-col overflow-hidden lg:col-span-9 lg:rounded-2xl lg:border lg:border-[var(--border-subtle)] lg:bg-[var(--bg-surface)] lg:shadow-[var(--shadow-sm)]">
                    <ActiveTimersPillBar />
                    <AssistantLivePulseBar onInvestigate={(prompt) => void handleSend(prompt)} />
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
                                const inProgrammaticScroll =
                                    performance.now() < programmaticScrollUntilRef.current;
                                if (distFromBottom < 64) {
                                    stickToBottomRef.current = true;
                                    setShowJumpBottom(false);
                                } else if (!inProgrammaticScroll) {
                                    stickToBottomRef.current = distFromBottom < 90;
                                    setShowJumpBottom((prev) =>
                                        prev ? distFromBottom > 44 : distFromBottom > 120,
                                    );
                                }
                            }}
                            onTouchStart={(e) => {
                                if (e.touches.length === 1 && e.touches[0]) {
                                    chatSwipeRef.current = {
                                        startX: e.touches[0].clientX,
                                        startY: e.touches[0].clientY,
                                    };
                                }
                            }}
                            onTouchMove={(e) => {
                                const s = chatSwipeRef.current;
                                if (!s || e.touches.length !== 1 || !e.touches[0]) return;
                                const dx = Math.abs(e.touches[0].clientX - s.startX);
                                const dy = e.touches[0].clientY - s.startY;
                                // User dragging downward scrolls upward through chat history — immediately pause auto-follow
                                if (dy > 14 && dy > dx) {
                                    programmaticScrollUntilRef.current = 0;
                                    stickToBottomRef.current = false;
                                }
                                // Do not interfere with horizontal swipes (e.g. wide markdown tables)
                                if (dx > 16 && dx >= Math.abs(dy)) {
                                    chatSwipeRef.current = null;
                                    return;
                                }
                                // iMessage-style vertical swipe-down dismisses mobile keyboard effortlessly
                                if (dy > 42 && dy > dx * 1.4) {
                                    chatSwipeRef.current = null;
                                    dismissMobileKeyboard();
                                }
                            }}
                            onTouchEnd={() => {
                                chatSwipeRef.current = null;
                            }}
                            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 sm:py-5"
                        >
                            {loadingMessages && messages.length === 0 && !liveStream ? (
                                <div className="flex min-h-full items-center justify-center text-xs text-[var(--text-muted)]">
                                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                    Loading conversation…
                                </div>
                            ) : messages.length === 0 && !liveStream ? (
                                <div className="flex min-h-full flex-col">
                                    <div className="mx-auto my-auto flex w-full max-w-xl flex-col items-center gap-4 py-4 text-center sm:gap-5">
                                        <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)] shadow-md sm:h-12 sm:w-12">
                                            <Sparkles className="h-5 w-5 sm:h-6 sm:w-6" />
                                        </div>
                                        <div className="space-y-1 px-2">
                                            <h2 className="text-[19px] font-bold tracking-tight text-[var(--text-primary)] sm:text-2xl">
                                                {taskMode ? "Deterministic Task Mode" : "How can I help?"}
                                            </h2>
                                            <p className="mx-auto max-w-md text-[13px] leading-snug text-[var(--text-muted)]">
                                                {taskMode
                                                    ? "Chain multi-step commands like adding family members, assigning rooms, checking sensors, or controlling sound machines—every step runs deterministically."
                                                    : "Control lights, climate & cameras—Sentinel learns your habits automatically."}
                                            </p>
                                        </div>

                                        <div className="grid w-full grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-2.5">
                                            {(taskMode ? TASK_QUICK_PROMPTS : QUICK_PROMPTS).map((item) => {
                                                const Icon = item.icon;
                                                return (
                                                    <HapticTapButton
                                                        key={item.title}
                                                        scrollSafe
                                                        hapticStyle="light"
                                                        onClick={() => void handleSend(item.prompt)}
                                                        className={`group flex cursor-pointer flex-col items-start gap-1.5 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/85 p-3 text-left transition hover:border-[var(--accent)]/55 hover:bg-[var(--bg-surface)] active:scale-[0.98] ${
                                                            item.desktopOnly ? "hidden sm:flex" : "flex"
                                                        }`}
                                                    >
                                                        <Icon className="h-4 w-4 text-[var(--accent)]" />
                                                        <div className="min-w-0">
                                                            <div className="truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">
                                                                {item.title}
                                                            </div>
                                                            <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                                                                {item.subtitle}
                                                            </div>
                                                        </div>
                                                    </HapticTapButton>
                                                );
                                            })}
                                        </div>

                                        {/* Saved Custom Prompt Shortcuts + Inline Add */}
                                        <div className="w-full space-y-2 text-left">
                                            <div className="flex items-center justify-between gap-2 px-1">
                                                <span className="text-[10.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                                    Saved Prompt Shortcuts
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => setAddingShortcut((v) => !v)}
                                                    className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]/50"
                                                >
                                                    <Plus className="h-3 w-3" />
                                                    <span>{addingShortcut ? "Cancel" : "Add"}</span>
                                                </button>
                                            </div>
                                            {addingShortcut && (
                                                <form
                                                    onSubmit={(e) => {
                                                        e.preventDefault();
                                                        if (
                                                            !newShortcutLabel.trim() ||
                                                            !newShortcutPrompt.trim()
                                                        ) {
                                                            return;
                                                        }
                                                        saveShortcutsMut.mutate([
                                                            ...savedShortcuts,
                                                            {
                                                                id: `sc-${Date.now()}`,
                                                                label: newShortcutLabel.trim(),
                                                                prompt: newShortcutPrompt.trim(),
                                                                focus: focusMode,
                                                            },
                                                        ]);
                                                    }}
                                                    className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
                                                >
                                                    <input
                                                        type="text"
                                                        value={newShortcutLabel}
                                                        onChange={(e) => setNewShortcutLabel(e.target.value)}
                                                        placeholder="Shortcut title (e.g. Nightly Infra Sweep)"
                                                        className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                                    />
                                                    <input
                                                        type="text"
                                                        value={newShortcutPrompt}
                                                        onChange={(e) => setNewShortcutPrompt(e.target.value)}
                                                        placeholder="Prompt to send…"
                                                        className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                                    />
                                                    <div className="flex justify-end">
                                                        <button
                                                            type="submit"
                                                            disabled={saveShortcutsMut.isPending}
                                                            className="cursor-pointer rounded-full bg-[var(--accent)] px-3 py-1 text-[11.5px] font-semibold text-[var(--accent-fg)] disabled:opacity-50"
                                                        >
                                                            Save Shortcut
                                                        </button>
                                                    </div>
                                                </form>
                                            )}
                                            <div className="flex flex-wrap gap-1.5">
                                                {savedShortcuts.map((sc) => (
                                                    <div
                                                        key={sc.id}
                                                        className="group inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-3 pr-1.5 py-1 text-[12px] transition hover:border-[var(--accent)]/55"
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                hapticTap("light");
                                                                const pref = sc.focus ? `@${sc.focus} ` : "";
                                                                void handleSend(`${pref}${sc.prompt}`);
                                                            }}
                                                            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 font-medium text-[var(--text-primary)]"
                                                        >
                                                            {sc.focus && (
                                                                <span className="font-mono text-[10px] font-semibold text-[var(--accent)]">
                                                                    @{sc.focus}
                                                                </span>
                                                            )}
                                                            <span className="truncate">{sc.label}</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            aria-label={`Remove shortcut ${sc.label}`}
                                                            onClick={() =>
                                                                saveShortcutsMut.mutate(
                                                                    savedShortcuts.filter(
                                                                        (x) => x.id !== sc.id,
                                                                    ),
                                                                )
                                                            }
                                                            className="flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                                                        >
                                                            <X className="h-2.5 w-2.5" />
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        {/* Proactive $0 Pattern-Detected Routine Suggestions */}
                                        <div className="w-full">
                                            <RoutineSuggestionsStrip />
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div
                                    ref={feedContentRef}
                                    className="mx-auto flex w-full max-w-3xl flex-col gap-5 pb-3"
                                >
                                    {messages.map((m, msgIdx) => {
                                        const isUser = m.role === "user";
                                        if (isUser) {
                                            const cleanUserText = m.content
                                                .replace(
                                                    /^(\[(?:Page context|Attached [^\]]+):[^\]]+\]\s*)+/i,
                                                    "",
                                                )
                                                .trim();
                                            const uploadBadges: Array<{
                                                kind: string;
                                                id: string;
                                                name: string;
                                            }> = [];
                                            const withoutUploads = (cleanUserText || m.content)
                                                .replace(
                                                    /\[\[upload:([a-z]+)\|([^|\]]+)\|([^\]]+)\]\]\s*/g,
                                                    (_m, kind: string, id: string, name: string) => {
                                                        uploadBadges.push({ kind, id, name });
                                                        return "";
                                                    },
                                                )
                                                .trim();
                                            const isEditingThis = editingMessageId === m.id;
                                            const isHighlighted = highlightMessageId === m.id;
                                            return (
                                                <div
                                                    key={m.id}
                                                    data-message-id={m.id}
                                                    className={`group flex items-end justify-end gap-1.5 rounded-2xl transition ${
                                                        isHighlighted
                                                            ? "ring-2 ring-[var(--accent)]/60 ring-offset-2 ring-offset-[var(--bg-canvas)]"
                                                            : ""
                                                    }`}
                                                >
                                                    {!isEditingThis && !liveStream && (
                                                        <button
                                                            type="button"
                                                            title="Edit & re-run from here"
                                                            aria-label="Edit and re-run from here"
                                                            onClick={() => {
                                                                hapticTap("light");
                                                                setEditingMessageId(m.id);
                                                                setEditingMessageText(
                                                                    withoutUploads ||
                                                                        cleanUserText ||
                                                                        m.content,
                                                                );
                                                            }}
                                                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                                                        >
                                                            <Pencil className="h-3.5 w-3.5" />
                                                        </button>
                                                    )}
                                                    <div className="flex max-w-[85%] flex-col items-end gap-1.5 sm:max-w-[75%]">
                                                        {uploadBadges.length > 0 && (
                                                            <div className="flex flex-wrap justify-end gap-1.5">
                                                                {uploadBadges.map((u) =>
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
                                                                            <span className="max-w-[180px] truncate">
                                                                                {u.name}
                                                                            </span>
                                                                        </a>
                                                                    ),
                                                                )}
                                                            </div>
                                                        )}
                                                        {isEditingThis ? (
                                                            <div className="w-full min-w-[240px] space-y-2 rounded-2xl border border-[var(--accent)]/50 bg-[var(--bg-surface)] p-2.5 shadow-sm sm:min-w-[340px]">
                                                                <textarea
                                                                    rows={3}
                                                                    value={editingMessageText}
                                                                    onChange={(e) =>
                                                                        setEditingMessageText(e.target.value)
                                                                    }
                                                                    onKeyDown={(e) => {
                                                                        if (
                                                                            e.key === "Enter" &&
                                                                            (e.metaKey || e.ctrlKey)
                                                                        ) {
                                                                            e.preventDefault();
                                                                            void handleSaveEditAndRerun(
                                                                                m.id,
                                                                                editingMessageText,
                                                                            );
                                                                        } else if (e.key === "Escape") {
                                                                            setEditingMessageId(null);
                                                                        }
                                                                    }}
                                                                    className="w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                                                />
                                                                <div className="flex items-center justify-end gap-1.5">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() =>
                                                                            setEditingMessageId(null)
                                                                        }
                                                                        className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-3 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                                    >
                                                                        Cancel
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        disabled={!editingMessageText.trim()}
                                                                        onClick={() =>
                                                                            void handleSaveEditAndRerun(
                                                                                m.id,
                                                                                editingMessageText,
                                                                            )
                                                                        }
                                                                        className="cursor-pointer rounded-full bg-[var(--accent)] px-3 py-1 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 disabled:opacity-50"
                                                                    >
                                                                        Save &amp; Re-run
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            withoutUploads && (
                                                                <div className="rounded-[20px] rounded-br-md bg-[var(--accent)] px-3.5 py-2.5 text-[15px] leading-[1.45] whitespace-pre-wrap text-[var(--accent-fg)] shadow-xs sm:px-4 sm:text-[14px]">
                                                                    {withoutUploads}
                                                                </div>
                                                            )
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        }
                                        const loadedMods = extractLoadedModules(m.tool_calls);
                                        const thinkingSummary = extractThinkingSummary(m.tool_calls);
                                        const prevUserMsg = [...messages.slice(0, msgIdx)]
                                            .reverse()
                                            .find((pm) => pm.role === "user");
                                        const isLatestAssistant =
                                            msgIdx === messages.length - 1 && !liveStream;
                                        const hasActionableIssue = (m.tool_calls ?? []).some((t) =>
                                            isRealToolError(t),
                                        );
                                        const isFresh = freshMessageIds.has(m.id);
                                        const isHighlighted = highlightMessageId === m.id;
                                        return (
                                            <div
                                                key={m.id}
                                                data-message-id={m.id}
                                                className={`flex flex-col gap-1.5 rounded-2xl transition sm:flex-row sm:items-start sm:gap-3 ${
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
                                                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                                                        Sentinel
                                                    </span>
                                                </div>
                                                <div className="min-w-0 flex-1 space-y-2.5 sm:rounded-2xl sm:border sm:border-[var(--border-subtle)]/70 sm:bg-[var(--bg-canvas)]/55 sm:px-4 sm:py-3">
                                                    <AgentThoughtTimeline
                                                        thoughts={thinkingSummary.thoughts}
                                                        thinkingMs={thinkingSummary.thinkingMs}
                                                        completedTraces={m.tool_calls ?? []}
                                                        model={thinkingSummary.model}
                                                        routedTier={thinkingSummary.routedTier}
                                                    />
                                                    <div className="text-[15px] leading-[1.6] sm:text-[14px]">
                                                        {renderFormattedText(m.content)}
                                                    </div>
                                                    {m.tool_calls && m.tool_calls.length > 0 && (
                                                        <>
                                                            <AssistantRichCards
                                                                traces={m.tool_calls}
                                                                messageId={m.id}
                                                                dockedApprovals
                                                                onOpenMemory={() => setMemoryOpen(true)}
                                                                onApproved={() => {
                                                                    void qc.invalidateQueries({
                                                                        queryKey: [
                                                                            "ai-chat-messages",
                                                                            effectiveSessionId,
                                                                        ],
                                                                    });
                                                                    void qc.invalidateQueries({
                                                                        queryKey: ["resources"],
                                                                    });
                                                                }}
                                                            />
                                                            {hasActionableIssue && (
                                                                <ToolTraceSummary
                                                                    traces={m.tool_calls}
                                                                    messageId={m.id}
                                                                    onApproved={() => {
                                                                        void qc.invalidateQueries({
                                                                            queryKey: [
                                                                                "ai-chat-messages",
                                                                                effectiveSessionId,
                                                                            ],
                                                                        });
                                                                        void qc.invalidateQueries({
                                                                            queryKey: ["resources"],
                                                                        });
                                                                    }}
                                                                />
                                                            )}
                                                        </>
                                                    )}
                                                    <div className="hidden sm:block">
                                                        <LoadedModulesStrip
                                                            modules={loadedMods}
                                                            onOpenMemory={() => setMemoryOpen(true)}
                                                        />
                                                    </div>
                                                    <AssistantMessageActionBar
                                                        content={m.content}
                                                        pinned={Boolean(m.pinned)}
                                                        onTogglePin={() =>
                                                            togglePinMut.mutate({
                                                                messageId: m.id,
                                                                pinned: !m.pinned,
                                                            })
                                                        }
                                                        onFork={
                                                            effectiveSessionId && !liveStream
                                                                ? () =>
                                                                      forkFromMut.mutate({
                                                                          sessionId: effectiveSessionId,
                                                                          messageId: m.id,
                                                                      })
                                                                : undefined
                                                        }
                                                        onRegenerate={
                                                            prevUserMsg && !liveStream
                                                                ? () => void handleSend(prevUserMsg.content)
                                                                : undefined
                                                        }
                                                        onSaveToRunbook={
                                                            !liveStream
                                                                ? () =>
                                                                      void handleSend(
                                                                          "Based on our last answer, check the relevant Infrastructure Runbook page and propose a clean update using runbook_upsert so our docs stay up to date.",
                                                                      )
                                                                : undefined
                                                        }
                                                    />
                                                    {isLatestAssistant && (
                                                        <FollowUpSuggestionPills
                                                            traces={m.tool_calls}
                                                            onSelect={(prompt) => void handleSend(prompt)}
                                                        />
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}

                                    {/* Real-Time Streaming Turn UI */}
                                    {liveStream && (
                                        <>
                                            {!(
                                                messages[messages.length - 1]?.role === "user" &&
                                                messages[messages.length - 1]?.content
                                                    .replace(/^\[Page context:[^\]]+\]\s*/i, "")
                                                    .trim() === liveStream.userText.trim()
                                            ) &&
                                                (() => {
                                                    const liveUploads: Array<{
                                                        kind: string;
                                                        id: string;
                                                        name: string;
                                                    }> = [];
                                                    const liveCaption = liveStream.userText
                                                        .replace(
                                                            /\[\[upload:([a-z]+)\|([^|\]]+)\|([^\]]+)\]\]\s*/g,
                                                            (_m, kind: string, id: string, name: string) => {
                                                                liveUploads.push({ kind, id, name });
                                                                return "";
                                                            },
                                                        )
                                                        .trim();
                                                    return (
                                                        <div className="sentinel-msg-enter flex justify-end">
                                                            <div className="flex max-w-[85%] flex-col items-end gap-1.5 sm:max-w-[75%]">
                                                                {liveUploads.length > 0 && (
                                                                    <div className="flex flex-wrap justify-end gap-1.5">
                                                                        {liveUploads.map((u) =>
                                                                            u.kind === "image" ? (
                                                                                <img
                                                                                    key={u.id}
                                                                                    src={`/api/v1/ai/chat/uploads/${encodeURIComponent(u.id)}`}
                                                                                    alt={u.name}
                                                                                    className="max-h-44 max-w-[220px] rounded-2xl border border-[var(--border-subtle)] object-cover shadow-xs"
                                                                                />
                                                                            ) : (
                                                                                <span
                                                                                    key={u.id}
                                                                                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)]"
                                                                                >
                                                                                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                                                    <span className="max-w-[180px] truncate">
                                                                                        {u.name}
                                                                                    </span>
                                                                                </span>
                                                                            ),
                                                                        )}
                                                                    </div>
                                                                )}
                                                                {liveCaption && (
                                                                    <div className="rounded-[20px] rounded-br-md bg-[var(--accent)] px-3.5 py-2.5 text-[15px] leading-[1.45] whitespace-pre-wrap text-[var(--accent-fg)] shadow-xs sm:px-4 sm:text-[14px]">
                                                                        {liveCaption}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })()}

                                            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3">
                                                <div className="mt-0.5 hidden h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)] sm:flex">
                                                    <Sparkles className="h-3.5 w-3.5 animate-pulse" />
                                                </div>
                                                <div className="flex items-center gap-2 sm:hidden">
                                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                                                        <Sparkles className="h-3 w-3 animate-pulse" />
                                                    </span>
                                                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                                                        Sentinel
                                                    </span>
                                                </div>
                                                <div
                                                    className={
                                                        liveStream.partialText
                                                            ? "min-w-0 flex-1 space-y-2.5 sm:rounded-2xl sm:border sm:border-[var(--border-subtle)]/70 sm:bg-[var(--bg-canvas)]/55 sm:px-4 sm:py-3"
                                                            : "min-w-0 flex-1 space-y-2.5"
                                                    }
                                                >
                                                    <AgentThoughtTimeline
                                                        isLive
                                                        hasReplyStarted={liveStream.partialText.length > 0}
                                                        startedAtMs={liveStream.startedAtMs}
                                                        thinkingMs={liveStream.thinkingMs}
                                                        status={liveStream.status}
                                                        thoughts={liveStream.thoughts}
                                                        activeTool={liveStream.activeTool}
                                                        completedTraces={liveStream.completedTraces}
                                                    />

                                                    {liveStream.plan && liveStream.plan.steps.length > 0 && (
                                                        <LiveTaskPlanCard
                                                            title={liveStream.plan.title}
                                                            steps={liveStream.plan.steps}
                                                        />
                                                    )}

                                                    {liveStream.partialText && (
                                                        <div className="text-[15px] leading-[1.6] sm:text-[14px]">
                                                            <SmoothStreamingReply
                                                                text={liveStream.partialText}
                                                                isDone={liveStream.finishingResponse !== null}
                                                                onCatchUp={() => {
                                                                    if (liveStream.finishingResponse) {
                                                                        commitFinishedStream(
                                                                            liveStream.finishingResponse,
                                                                        );
                                                                    }
                                                                }}
                                                                render={renderFormattedText}
                                                            />
                                                        </div>
                                                    )}

                                                    {liveStream.completedTraces.length > 0 && (
                                                        <AssistantRichCards
                                                            traces={liveStream.completedTraces}
                                                            dockedApprovals
                                                            onOpenMemory={() => setMemoryOpen(true)}
                                                        />
                                                    )}

                                                    {liveStream.learnedMemories.map((mem) => (
                                                        <button
                                                            key={mem.id}
                                                            type="button"
                                                            onClick={() => setMemoryOpen(true)}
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
                                        </>
                                    )}
                                </div>
                            )}
                            <div ref={scrollBottomRef} />
                        </div>

                        {/* Floating Bottom-Right Chevron-Down Bubble (smooth compositor show/hide) */}
                        <div className="pointer-events-none absolute right-4 bottom-3 z-20 sm:right-6 sm:bottom-4">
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
                                className="sentinel-jump-bubble relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-[var(--border-strong)]/75 bg-[var(--bg-surface-solid)]/95 text-[var(--text-primary)] shadow-[var(--shadow-md)] hover:border-[var(--accent)]/65 hover:text-[var(--accent)]"
                            >
                                <ChevronDown className="h-4.5 w-4.5" strokeWidth={2.2} />
                                {liveStream && (
                                    <span
                                        aria-hidden="true"
                                        className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-surface-solid)]"
                                    />
                                )}
                            </button>
                        </div>
                    </div>

                    {/* Hands-Free Voice Conversation Loop Banner with Live Mic Waveform */}
                    {handsFreeVoice && (
                        <div className="mx-auto w-full max-w-3xl px-3 pb-1.5 sm:px-6">
                            <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/70 px-3.5 py-2 text-[12px]">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    {isListening ? (
                                        <span className="flex h-5 items-center gap-0.5" aria-hidden="true">
                                            {micLevels.map((lvl, idx) => (
                                                <span
                                                    key={idx}
                                                    className="w-1 rounded-full bg-[var(--accent)] transition-[height] duration-75"
                                                    style={{
                                                        height: `${Math.round(4 + lvl * 14)}px`,
                                                    }}
                                                />
                                            ))}
                                        </span>
                                    ) : (
                                        <AudioLines className="h-4 w-4 shrink-0 animate-pulse text-[var(--accent)]" />
                                    )}
                                    <span className="truncate font-semibold text-[var(--text-primary)]">
                                        Hands-Free Voice ·{" "}
                                        {isListening
                                            ? "Listening…"
                                            : isTranscribing
                                              ? "Transcribing…"
                                              : liveStream
                                                ? "Thinking…"
                                                : isSpeakingReply
                                                  ? "Speaking…"
                                                  : "Ready"}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    onClick={stopHandsFreeVoice}
                                    className="shrink-0 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] active:scale-95"
                                >
                                    Stop
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Docked Action Approval Tray rising directly off the chat bar */}
                    {!liveStream && pendingApprovals.length > 0 && (
                        <AssistantApprovalTray
                            items={pendingApprovals}
                            minimized={approvalTrayMinimized}
                            onSetMinimized={(next) => setDismissedApprovalKey(next ? approvalBatchKey : null)}
                            onApproved={() => {
                                setDismissedApprovalKey(null);
                                void qc.invalidateQueries({
                                    queryKey: ["ai-chat-messages", effectiveSessionId],
                                });
                            }}
                        />
                    )}

                    {/* Flagship Agentic Composer (Slash Commands + Live Context Picker + Voice) */}
                    <AssistantComposer
                        inputText={inputText}
                        onChangeInput={setInputText}
                        textareaRef={textareaRef}
                        canSend={canSend}
                        isStreaming={Boolean(liveStream)}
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
                        onRemoveContext={(id) =>
                            setAttachedContext((prev) => prev.filter((c) => c.id !== id))
                        }
                        speechSupported={speechSupported}
                        isListening={isListening}
                        isTranscribing={isTranscribing}
                        recordingSecs={recordingSecs}
                        onVoicePointerDown={(e) => {
                            if (e.pointerType !== "touch" || isListening) return;
                            holdStartRef.current = Date.now();
                        }}
                        onVoicePointerUp={(e) => {
                            if (e.pointerType !== "touch") return;
                            const heldMs = Date.now() - holdStartRef.current;
                            if (isListening && heldMs > 380) {
                                stopVoiceRecording();
                            }
                        }}
                        onToggleVoice={toggleVoiceInput}
                        onStopVoice={stopVoiceRecording}
                        onStopStream={stopStreaming}
                        onSubmit={(override) => void handleSend(override)}
                        uploadedFiles={uploadedFiles}
                        isUploadingFile={isUploadingFile}
                        onUploadFiles={(files) => void handleUploadFiles(files)}
                        onRemoveUpload={(id) =>
                            setUploadedFiles((prev) => prev.filter((u) => u.upload_id !== id))
                        }
                        focusMode={focusMode}
                        onCycleFocusMode={() => {
                            hapticTap("light");
                            setFocusMode((cur) =>
                                cur === null
                                    ? "sre"
                                    : cur === "sre"
                                      ? "home"
                                      : cur === "home"
                                        ? "concise"
                                        : null,
                            );
                        }}
                        usageSlot={
                            <AssistantUsageRing
                                sessionId={effectiveSessionId}
                                messages={messages}
                                aiConfig={aiConfig}
                                activeModelLabel={activeModelLabel}
                                activeProvider={activeProfile?.provider ?? aiConfig?.provider}
                                activeModelId={activeProfile?.chat_model ?? aiConfig?.chat_model}
                                memoriesCount={memories.length}
                                pinnedModulesCount={pinnedModules.length}
                                onOpenBrain={() => setMemoryOpen(true)}
                                onNewChat={() => createSessionMut.mutate()}
                            />
                        }
                        paneControlsSlot={
                            <>
                                {/* Model Switcher (opens upward cleanly inside the chat pane) */}
                                <div className="relative min-w-0 max-w-[60%] sm:max-w-xs">
                                    <HapticTapButton
                                        hapticStyle="light"
                                        onClick={() => setModelMenuOpen((v) => !v)}
                                        ariaExpanded={modelMenuOpen}
                                        ariaLabel="Switch AI model"
                                        className="inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.98]"
                                    >
                                        <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                        <span className="truncate">{activeModelLabel}</span>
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
                                            <div className="sentinel-elevated-panel sentinel-popover-in absolute bottom-full left-0 z-50 mb-2 w-[min(18rem,calc(100vw-2.5rem))] rounded-2xl border border-[var(--border-subtle)] p-1.5 shadow-2xl">
                                                <div className="px-2.5 py-1 text-[10.5px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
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
                                                            Fast for home ops · Deep for SRE & diffs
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
                                                <div className="mt-1 space-y-0.5 border-t border-[var(--border-subtle)]/70 pt-1">
                                                    {speechSupported && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setModelMenuOpen(false);
                                                                toggleHandsFreeVoice();
                                                            }}
                                                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                        >
                                                            <span className="inline-flex items-center gap-2">
                                                                <AudioLines className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                                <span>Hands-Free Voice</span>
                                                            </span>
                                                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                                {handsFreeVoice ? "LIVE" : "OFF"}
                                                            </span>
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            toggleSpokenReplies();
                                                            setModelMenuOpen(false);
                                                        }}
                                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                    >
                                                        <span className="inline-flex items-center gap-2">
                                                            {mobilePrefs.voiceReadbackEnabled ? (
                                                                <Volume2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                            ) : (
                                                                <VolumeX className="h-3.5 w-3.5" />
                                                            )}
                                                            <span>Spoken Replies</span>
                                                        </span>
                                                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                            {mobilePrefs.voiceReadbackEnabled ? "ON" : "OFF"}
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={toggleBriefingMut.isPending}
                                                        onClick={() => {
                                                            toggleBriefingMut.mutate(
                                                                !briefingSchedule?.enabled,
                                                            );
                                                            setModelMenuOpen(false);
                                                        }}
                                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                    >
                                                        <span className="inline-flex items-center gap-2">
                                                            <Sun className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                            <span>
                                                                Daily Briefing (
                                                                {briefingSchedule?.morning_time ?? "07:00"})
                                                            </span>
                                                        </span>
                                                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                            {briefingSchedule?.enabled ? "ON" : "OFF"}
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={briefingRunning}
                                                        onClick={() => {
                                                            setModelMenuOpen(false);
                                                            void handleRunBriefingNow();
                                                        }}
                                                        className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                                    >
                                                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                        <span>
                                                            {briefingRunning
                                                                ? "Generating Briefing…"
                                                                : "Generate Briefing Now"}
                                                        </span>
                                                    </button>
                                                    {messages.length > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setModelMenuOpen(false);
                                                                handleExportMarkdown();
                                                            }}
                                                            className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                        >
                                                            <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                            <span>Export Markdown</span>
                                                        </button>
                                                    )}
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

                                {/* Right Cluster inside Chat Pane: Triage Review + Brain + Voice + Model Settings */}
                                <div className="flex shrink-0 items-center gap-1">
                                    <AssistantTriageDrawer
                                        hiddenInHouseholdMode={isHouseholdPersona}
                                        onInvestigateInChat={(prompt) => void handleSend(prompt)}
                                    />

                                    <HapticTapButton
                                        hapticStyle="light"
                                        onClick={() => setMemoryOpen(true)}
                                        title="Neural Core, Vector DB & Memory"
                                        ariaLabel="Neural Core, Vector DB and Memory"
                                        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <Brain className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        <span className="hidden sm:inline">Brain</span>
                                        {memories.length > 0 && (
                                            <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums text-[var(--accent)]">
                                                {memories.length}
                                            </span>
                                        )}
                                    </HapticTapButton>

                                    <button
                                        type="button"
                                        onClick={toggleSpokenReplies}
                                        title={
                                            mobilePrefs.voiceReadbackEnabled
                                                ? "Spoken replies ON (click to mute)"
                                                : "Spoken replies OFF (click to speak answers aloud)"
                                        }
                                        aria-label="Toggle spoken AI replies"
                                        aria-pressed={mobilePrefs.voiceReadbackEnabled}
                                        className={`hidden h-7 w-7 cursor-pointer items-center justify-center rounded-full transition active:scale-95 sm:inline-flex ${
                                            mobilePrefs.voiceReadbackEnabled
                                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {mobilePrefs.voiceReadbackEnabled ? (
                                            <Volume2 className="h-3.5 w-3.5" />
                                        ) : (
                                            <VolumeX className="h-3.5 w-3.5" />
                                        )}
                                    </button>

                                    <button
                                        type="button"
                                        onClick={openSettings}
                                        title="Model & Prompt Settings"
                                        aria-label="Model & Prompt Settings"
                                        className="hidden h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 sm:inline-flex"
                                    >
                                        <Settings2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </>
                        }
                    />
                </section>
            </div>

            {/* Native iOS Glass Bottom Sheet for Conversations (120fps swipe-to-dismiss) */}
            {mobileDrawerOpen && (
                <div
                    className="fixed inset-0 z-[90] lg:hidden"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Conversations"
                >
                    <div
                        ref={drawerSwipe.overlayRef}
                        className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                        onClick={drawerSwipe.dismissAnimated}
                        aria-hidden="true"
                    />
                    <div
                        ref={drawerSwipe.sheetRef}
                        className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-10 flex max-h-[90dvh] flex-col rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]"
                    >
                        {/* Drag Handle + Sleek Sheet Header */}
                        <div
                            ref={drawerSwipe.handleRef}
                            style={{ touchAction: "none" }}
                            className="shrink-0 cursor-grab select-none active:cursor-grabbing"
                        >
                            <div className="flex justify-center pt-3 pb-2" aria-hidden="true">
                                <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                            </div>
                            <div className="flex items-center justify-between gap-2 px-4 pb-3">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="text-[16px] font-bold tracking-tight text-[var(--text-primary)]">
                                        Chats
                                    </span>
                                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-muted)]">
                                        {sessions.length}
                                    </span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        disabled={createSessionMut.isPending}
                                        onClick={() => {
                                            hapticTap("light");
                                            createSessionMut.mutate();
                                        }}
                                        className="sentinel-btn sentinel-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold text-[var(--accent-fg)] active:scale-95 disabled:opacity-50"
                                    >
                                        <SquarePen className="h-3.5 w-3.5" />
                                        <span>New Chat</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={drawerSwipe.dismissAnimated}
                                        aria-label="Close conversations"
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Search + Time-Grouped Conversations */}
                        <div className="flex min-h-0 flex-1 flex-col px-4">{renderSessionList("sheet")}</div>

                        {/* Quick Assistant Tools Footer */}
                        <div className="mt-3 grid shrink-0 grid-cols-2 gap-2 border-t border-[var(--border-subtle)]/60 px-4 pt-3">
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    closeMobileDrawer();
                                    setMemoryOpen(true);
                                }}
                                className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/75 px-3 py-2.5 text-left transition hover:border-[var(--accent)]/50 active:scale-[0.98]"
                            >
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <Brain className="h-4 w-4" />
                                </span>
                                <div className="min-w-0">
                                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        Memory
                                    </div>
                                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                                        {memories.length} learned
                                    </div>
                                </div>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    closeMobileDrawer();
                                    openSettings();
                                }}
                                className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/75 px-3 py-2.5 text-left transition hover:border-[var(--accent)]/50 active:scale-[0.98]"
                            >
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--accent)]">
                                    <Settings2 className="h-4 w-4" />
                                </span>
                                <div className="min-w-0">
                                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        Models
                                    </div>
                                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                                        {activeModelLabel}
                                    </div>
                                </div>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Adaptive Memory, Brain Modules & Learned Habits Modal */}
            <MemoryManagerModal
                open={memoryOpen}
                onOpenChange={setMemoryOpen}
                pinnedSlugs={pinnedModules}
                onTogglePin={togglePinModule}
            />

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
