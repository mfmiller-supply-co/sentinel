import { useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    Archive,
    BookMarked,
    Brain,
    Check,
    CheckCircle2,
    Cpu,
    Database,
    Eye,
    KeyRound,
    Loader2,
    Moon,
    Network,
    Plus,
    RefreshCw,
    Sparkles,
    Star,
    Trash2,
} from "lucide-react";
import { api, type AiConfigView, type AiModelProfileView, type AiProviderTestResult } from "../api/client";
import { memoryBankApi, memoryBankKeys } from "../api/memoryBankApi";
import { toast } from "../store/toastStore";
import { AssistantKnowledgePanel } from "./AssistantKnowledgePanel";
import {
    MemoryBankActivePanel,
    MemoryBankArchivePanel,
    MemoryBankSleepDigestPanel,
} from "./MemoryBankPanels";
import { MemoryGraphInspector } from "./MemoryGraphInspector";
import { MemoryModulesPanel } from "./MemoryModulesPanel";
import { Badge, Button, IosSwitch, ModalDialog } from "./ui";

export const PROVIDER_PRESETS: Array<{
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
        subtitle: "Zero API keys · instant local tools & habits",
        defaultUrl: "",
        defaultChat: "sentinel-local-v2",
        defaultVision: "sentinel-local-heuristic",
        needsKey: false,
    },
    {
        id: "ollama",
        label: "Ollama (LAN)",
        subtitle: "Private local LLMs & Vision (Qwen, Llama, LLaVA)",
        defaultUrl: "http://127.0.0.1:11434",
        defaultChat: "qwen2.5:14b",
        defaultVision: "llava",
        needsKey: false,
    },
    {
        id: "openai",
        label: "OpenAI / Compat",
        subtitle: "OpenAI, vLLM, LM Studio, OpenRouter, llama.cpp",
        defaultUrl: "https://api.openai.com/v1",
        defaultChat: "gpt-4o-mini",
        defaultVision: "gpt-4o-mini",
        needsKey: true,
    },
    {
        id: "anthropic",
        label: "Claude",
        subtitle: "Anthropic Sonnet / Haiku / Opus + vision",
        defaultUrl: "https://api.anthropic.com",
        defaultChat: "claude-sonnet-4-20250514",
        defaultVision: "claude-sonnet-4-20250514",
        needsKey: true,
    },
    {
        id: "gemini",
        label: "Gemini",
        subtitle: "Google Gemini Flash / Pro multimodal + 768d embeddings",
        defaultUrl: "https://generativelanguage.googleapis.com/v1beta",
        defaultChat: "gemini-3.5-flash-lite",
        defaultVision: "gemini-3.5-flash-lite",
        needsKey: true,
    },
];

const MEMORY_CATEGORIES = [
    {
        id: "alias",
        label: "Shorthand",
        placeholder: 'e.g. When I say "my lights", I mean Bedroom lights—never toggle Porch.',
    },
    {
        id: "preference",
        label: "Preference",
        placeholder: "e.g. Keep the thermostat around 68° at night and warm dim lights after 9 PM.",
    },
    {
        id: "fact",
        label: "Home Fact",
        placeholder:
            "e.g. The silver Subaru in the driveway is our car; furnace uses 20x25x4 MERV 11 filters.",
    },
    {
        id: "rule",
        label: "Rule",
        placeholder: "e.g. Never turn off exterior or porch lights unless I explicitly name them.",
    },
] as const;

const MEMORY_STARTERS = [
    {
        label: "My lights = Bedroom",
        category: "alias",
        key: "alias:my_lights",
        text: 'When I say "my lights", I mean my Bedroom lights—never toggle Porch or exterior lights unless I ask.',
    },
    {
        label: "Never auto-toggle Porch",
        category: "rule",
        key: "rule:exterior_lights",
        text: "Never toggle Front Porch or driveway exterior lights unless I explicitly name them.",
    },
    {
        label: "Nighttime comfort",
        category: "preference",
        key: "pref:bedtime",
        text: "At bedtime I like bedroom lights dim warm (2700K) and the thermostat around 68°F.",
    },
] as const;

function deriveMemoryKey(category: string, text: string): string {
    const lower = text.toLowerCase();
    if (lower.includes("my lights") || lower.includes("the lights")) {
        return "alias:my_lights";
    }
    const slug = lower
        .replace(/[^a-z0-9\s]/g, " ")
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !["when", "that", "mean", "this", "with", "from"].includes(w))
        .slice(0, 3)
        .join("_");
    return `${category}:${slug || Date.now()}`;
}

function formatMemoryKeyLabel(key: string): string {
    const clean = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
    return clean.replace(/[_-]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

type BrainDrawerTab =
    | "bank-active"
    | "bank-archive"
    | "bank-sleep"
    | "bank-graph"
    | "vector"
    | "modules"
    | "list"
    | "add";

export function MemoryManagerModal({
    open,
    onOpenChange,
    pinnedSlugs,
    onTogglePin,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pinnedSlugs?: string[];
    onTogglePin?: (slug: string) => void;
}) {
    const qc = useQueryClient();
    const tabIdPrefix = useId();
    const tabListRef = useRef<HTMLDivElement | null>(null);
    const [view, setView] = useState<BrainDrawerTab>("bank-active");
    const [category, setCategory] = useState<string>("alias");
    const [customKey, setCustomKey] = useState("");
    const [showAdvancedKey, setShowAdvancedKey] = useState(false);
    const [content, setContent] = useState("");
    const [householdWide, setHouseholdWide] = useState(false);

    const { data: memories = [] } = useQuery({
        queryKey: ["ai-memories"],
        queryFn: () => api.listAiMemories(),
        enabled: open,
        staleTime: 10_000,
    });

    const { data: bankHealth } = useQuery({
        queryKey: memoryBankKeys.health(),
        queryFn: () => memoryBankApi.getHealth(),
        enabled: open,
        staleTime: 10_000,
    });

    const saveMut = useMutation({
        mutationFn: () => {
            const trimmed = content.trim();
            const resolvedKey = customKey.trim() || deriveMemoryKey(category, trimmed);
            return api.saveAiMemory({
                category,
                memory_key: resolvedKey,
                content: trimmed,
                household_wide: householdWide,
            });
        },
        onSuccess: () => {
            setContent("");
            setCustomKey("");
            setShowAdvancedKey(false);
            setView("list");
            void qc.invalidateQueries({ queryKey: ["ai-memories"] });
            toast.ok("Saved to Sentinel Memory");
        },
        onError: () => toast.err("Could not save memory"),
    });

    const learnMut = useMutation({
        mutationFn: () => api.learnAiHabitsNow(),
        onSuccess: (res) => {
            void qc.invalidateQueries({ queryKey: ["ai-memories"] });
            toast.ok(
                res.learned_count > 0
                    ? `Analyzed history & updated ${res.learned_count} habit${res.learned_count === 1 ? "" : "s"}`
                    : "Command history analyzed — toggle lights or thermostats to build habits",
            );
        },
        onError: () => toast.err("Habit analysis failed"),
    });

    const deleteMut = useMutation({
        mutationFn: (id: string) => api.deleteAiMemory(id),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["ai-memories"] });
            toast.info("Removed memory");
        },
    });

    const explicitMemories = memories.filter((m) => m.source !== "learned_habit");
    const learnedHabits = memories.filter((m) => m.source === "learned_habit");
    const activeCatMeta = MEMORY_CATEGORIES.find((c) => c.id === category) ?? MEMORY_CATEGORIES[0];

    const drawerTabs: Array<{
        id: BrainDrawerTab;
        label: string;
        icon: typeof Database;
        count?: number;
    }> = [
        {
            id: "bank-active",
            label: "Active Bank",
            icon: BookMarked,
            count: bankHealth ? bankHealth.active_count + bankHealth.pinned_count : undefined,
        },
        {
            id: "bank-archive",
            label: "Review Archive",
            icon: Archive,
            count: bankHealth?.archived_count,
        },
        {
            id: "bank-sleep",
            label: "Sleep Digest",
            icon: Moon,
        },
        {
            id: "bank-graph",
            label: "Memory Graph",
            icon: Network,
        },
        { id: "vector", label: "Vector DB", icon: Database },
        { id: "modules", label: "Modules", icon: Sparkles },
        { id: "list", label: "Facts", icon: Brain, count: memories.length },
        { id: "add", label: "Teach", icon: Plus },
    ];

    const selectTab = (nextId: BrainDrawerTab, btn?: HTMLButtonElement | null) => {
        setView(nextId);
        if (btn && typeof btn.scrollIntoView === "function") {
            btn.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
    };

    const handleTabListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const idx = drawerTabs.findIndex((t) => t.id === view);
        if (idx < 0) return;
        let nextIdx = idx;
        if (e.key === "ArrowRight") nextIdx = (idx + 1) % drawerTabs.length;
        else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + drawerTabs.length) % drawerTabs.length;
        else if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = drawerTabs.length - 1;
        else return;
        e.preventDefault();
        const nextTab = drawerTabs[nextIdx];
        if (!nextTab) return;
        const btn = tabListRef.current?.querySelector<HTMLButtonElement>(
            `#${CSS.escape(`${tabIdPrefix}-tab-${nextTab.id}`)}`,
        );
        btn?.focus();
        selectTab(nextTab.id, btn);
    };

    return (
        <ModalDialog
            open={open}
            size="lg"
            mobileFullscreen
            onOpenChange={onOpenChange}
            title="Neural Core & Memory"
        >
            <div className="min-w-0 space-y-4">
                {/* Single-row Horizontally Scrollable Tablist (zero wrap & zero 375px overflow) */}
                <div
                    ref={tabListRef}
                    role="tablist"
                    aria-label="Brain and Memory Bank views"
                    onKeyDown={handleTabListKeyDown}
                    className="no-scrollbar flex min-w-0 max-w-full items-center gap-1 overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1"
                >
                    {drawerTabs.map((t) => {
                        const Icon = t.icon;
                        const selected = view === t.id;
                        return (
                            <button
                                key={t.id}
                                id={`${tabIdPrefix}-tab-${t.id}`}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                tabIndex={selected ? 0 : -1}
                                data-testid={`brain-tab-${t.id}`}
                                onClick={(e) => selectTab(t.id, e.currentTarget)}
                                className={`relative flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[12px] font-semibold transition ${
                                    selected
                                        ? "border-b-2 border-[var(--accent)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon
                                    className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                                    aria-hidden="true"
                                />
                                <span className="whitespace-nowrap">{t.label}</span>
                                {t.count !== undefined && (
                                    <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                                        {t.count}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>

                <div role="tabpanel" aria-labelledby={`${tabIdPrefix}-tab-${view}`} className="min-w-0">
                    {view === "bank-active" ? (
                        <MemoryBankActivePanel />
                    ) : view === "bank-archive" ? (
                        <MemoryBankArchivePanel />
                    ) : view === "bank-sleep" ? (
                        <MemoryBankSleepDigestPanel />
                    ) : view === "bank-graph" ? (
                        <MemoryGraphInspector />
                    ) : view === "vector" ? (
                        <AssistantKnowledgePanel />
                    ) : view === "modules" ? (
                        <MemoryModulesPanel pinnedSlugs={pinnedSlugs} onTogglePin={onTogglePin} />
                    ) : view === "add" ? (
                        <div className="space-y-4">
                            {/* Category Pills */}
                            <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                    Type
                                </div>
                                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                    {MEMORY_CATEGORIES.map((c) => {
                                        const active = category === c.id;
                                        return (
                                            <button
                                                key={c.id}
                                                type="button"
                                                onClick={() => setCategory(c.id)}
                                                className={`h-9 cursor-pointer rounded-xl border px-3 text-[12.5px] font-semibold transition ${
                                                    active
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {c.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Natural-Language Instruction Input */}
                            <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                    What should Sentinel remember?
                                </div>
                                <textarea
                                    rows={3}
                                    value={content}
                                    onChange={(e) => setContent(e.target.value)}
                                    placeholder={activeCatMeta.placeholder}
                                    className="w-full resize-none rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-3 text-[16px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-[13.5px]"
                                />
                            </div>

                            {/* One-Tap Quick Examples */}
                            <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                    Quick templates
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {MEMORY_STARTERS.map((st) => (
                                        <button
                                            key={st.label}
                                            type="button"
                                            onClick={() => {
                                                setCategory(st.category);
                                                setCustomKey(st.key);
                                                setContent(st.text);
                                            }}
                                            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                                        >
                                            <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                                            <span>{st.label}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Household Toggle + Optional Custom Key */}
                            <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 px-3.5 py-3">
                                <div className="flex items-center justify-between gap-3">
                                    <div className="min-w-0">
                                        <div className="text-[13px] font-medium text-[var(--text-primary)]">
                                            Apply to whole household
                                        </div>
                                        <div className="text-[11.5px] text-[var(--text-muted)]">
                                            Shared across everyone instead of just your account
                                        </div>
                                    </div>
                                    <IosSwitch
                                        checked={householdWide}
                                        onChange={setHouseholdWide}
                                        ariaLabel="Apply memory to whole household"
                                    />
                                </div>

                                <div className="border-t border-[var(--border-subtle)]/50 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowAdvancedKey((v) => !v)}
                                        className="cursor-pointer text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    >
                                        {showAdvancedKey ? "Hide custom key" : "Advanced: set custom key"}
                                    </button>
                                    {showAdvancedKey && (
                                        <input
                                            type="text"
                                            value={customKey}
                                            onChange={(e) => setCustomKey(e.target.value)}
                                            placeholder="Auto-generated (e.g. alias:my_lights)"
                                            className="mt-2 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                        />
                                    )}
                                </div>
                            </div>

                            <Button
                                variant="primary"
                                disabled={saveMut.isPending || content.trim().length < 3}
                                onClick={() => saveMut.mutate()}
                                className="w-full justify-center py-2.5"
                            >
                                {saveMut.isPending ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                    <Plus className="h-4 w-4" />
                                )}
                                <span>Save to Memory</span>
                            </Button>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 px-3.5 py-2.5">
                                <div className="min-w-0">
                                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        Behavioral Habit Scanner
                                    </div>
                                    <div className="text-[11.5px] text-[var(--text-muted)]">
                                        Learn room shorthands from your manual toggles
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    disabled={learnMut.isPending}
                                    onClick={() => learnMut.mutate()}
                                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]/60 active:scale-95"
                                >
                                    <RefreshCw
                                        className={`h-3.5 w-3.5 text-[var(--accent)] ${learnMut.isPending ? "animate-spin" : ""}`}
                                    />
                                    <span>Scan</span>
                                </button>
                            </div>

                            {memories.length === 0 ? (
                                <div className="space-y-3 rounded-2xl border border-dashed border-[var(--border-subtle)] px-5 py-8 text-center">
                                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <Brain className="h-5 w-5" />
                                    </div>
                                    <div className="space-y-1">
                                        <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            No facts or habits yet
                                        </div>
                                        <p className="mx-auto max-w-sm text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                                            Tap <strong>Scan</strong> above or switch to{" "}
                                            <strong>Teach</strong> to add a shorthand like{" "}
                                            <em>“my lights means bedroom”</em>.
                                        </p>
                                    </div>
                                    <div className="pt-1">
                                        <Button size="sm" variant="primary" onClick={() => setView("add")}>
                                            <Plus className="h-3.5 w-3.5" />
                                            <span>Teach Sentinel</span>
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <div className="space-y-4">
                                    {explicitMemories.length > 0 && (
                                        <div className="space-y-2">
                                            <div className="flex items-center justify-between px-0.5 text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                                <span>Your Rules &amp; Shorthands</span>
                                                <span>Always prioritized</span>
                                            </div>
                                            <div className="space-y-2">
                                                {explicitMemories.map((m) => (
                                                    <div
                                                        key={m.id}
                                                        className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5"
                                                    >
                                                        <div className="min-w-0 space-y-1.5">
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                <Badge tone="accent">{m.category}</Badge>
                                                                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                                    {formatMemoryKeyLabel(m.memory_key)}
                                                                </span>
                                                            </div>
                                                            <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                                                                {m.content}
                                                            </p>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() => deleteMut.mutate(m.id)}
                                                            aria-label={`Delete memory ${m.memory_key}`}
                                                            className="shrink-0 cursor-pointer rounded-xl p-2 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-rose-400"
                                                        >
                                                            <Trash2 className="h-4 w-4" />
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {learnedHabits.length > 0 && (
                                        <div className="space-y-2">
                                            <div className="flex items-center justify-between px-0.5 text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                                <span>Learned Automatically</span>
                                                <span>From your activity</span>
                                            </div>
                                            <div className="space-y-2">
                                                {learnedHabits.map((m) => (
                                                    <div
                                                        key={m.id}
                                                        className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 p-3.5"
                                                    >
                                                        <div className="min-w-0 space-y-1.5">
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                <Badge tone="info">
                                                                    Observed {m.evidence_count}×
                                                                </Badge>
                                                                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                                    {formatMemoryKeyLabel(m.memory_key)}
                                                                </span>
                                                                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                                    {Math.round(m.confidence * 100)}%
                                                                </span>
                                                            </div>
                                                            <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                                                                {m.content}
                                                            </p>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() => deleteMut.mutate(m.id)}
                                                            aria-label={`Delete habit ${m.memory_key}`}
                                                            className="shrink-0 cursor-pointer rounded-xl p-2 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-rose-400"
                                                        >
                                                            <Trash2 className="h-4 w-4" />
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </ModalDialog>
    );
}

export function ModelSettingsAndProfilesModal({
    open,
    onOpenChange,
    aiConfig,
    profiles,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    aiConfig: AiConfigView | undefined;
    profiles: AiModelProfileView[];
}) {
    const qc = useQueryClient();
    const [tab, setTab] = useState<"active" | "profiles">("active");

    // Active engine state (keyed from parent when opened so no useEffect setState!)
    const [provider, setProvider] = useState<AiConfigView["provider"]>(aiConfig?.provider ?? "local");
    const [baseUrl, setBaseUrl] = useState(aiConfig?.base_url ?? "");
    const [chatModel, setChatModel] = useState(aiConfig?.chat_model ?? "");
    const [visionModel, setVisionModel] = useState(aiConfig?.vision_model ?? "");
    const [apiKey, setApiKey] = useState("");
    const [autoCaption, setAutoCaption] = useState(aiConfig?.auto_caption_cameras ?? true);
    const [cooldown] = useState(aiConfig?.caption_cooldown_secs ?? 25);
    const [safeAuto, setSafeAuto] = useState(aiConfig?.allow_safe_auto_actions ?? true);
    const [temperature, setTemperature] = useState(aiConfig?.temperature ?? 0.2);
    const [maxRounds, setMaxRounds] = useState(aiConfig?.max_tool_rounds ?? 8);
    const [instructions, setInstructions] = useState(aiConfig?.custom_instructions ?? "");
    const [profileName, setProfileName] = useState("");
    const [testResult, setTestResult] = useState<AiProviderTestResult | null>(null);

    const selectPreset = (id: AiConfigView["provider"]) => {
        const meta = PROVIDER_PRESETS.find((p) => p.id === id);
        setProvider(id);
        if (meta) {
            setBaseUrl(meta.defaultUrl);
            setChatModel(meta.defaultChat);
            setVisionModel(meta.defaultVision);
        }
        setTestResult(null);
    };

    const saveConfigMut = useMutation({
        mutationFn: () =>
            api.updateAiConfig({
                provider,
                base_url: baseUrl,
                chat_model: chatModel,
                vision_model: visionModel,
                api_key: apiKey.trim().length > 0 ? apiKey.trim() : undefined,
                auto_caption_cameras: autoCaption,
                caption_cooldown_secs: cooldown,
                allow_safe_auto_actions: safeAuto,
                custom_instructions: instructions,
                temperature,
                max_tool_rounds: maxRounds,
            }),
        onSuccess: (saved) => {
            qc.setQueryData(["ai-config"], saved);
            toast.ok(`AI Engine saved (${saved.provider} · ${saved.chat_model})`);
        },
        onError: () => toast.err("Could not save AI settings"),
    });

    const saveAsProfileMut = useMutation({
        mutationFn: () =>
            api.saveAiProfile({
                name:
                    profileName.trim() ||
                    `${PROVIDER_PRESETS.find((p) => p.id === provider)?.label ?? provider} (${chatModel || "default"})`,
                provider,
                base_url: baseUrl,
                chat_model: chatModel,
                vision_model: visionModel,
                api_key: apiKey.trim().length > 0 ? apiKey.trim() : undefined,
                system_prompt: instructions,
                temperature,
                max_tool_rounds: maxRounds,
                is_default: true,
            }),
        onSuccess: (saved) => {
            setProfileName("");
            void qc.invalidateQueries({ queryKey: ["ai-profiles"] });
            void qc.invalidateQueries({ queryKey: ["ai-config"] });
            toast.ok(`Saved & activated profile "${saved.name}"`);
        },
        onError: () => toast.err("Could not save model profile"),
    });

    const setDefaultProfMut = useMutation({
        mutationFn: (id: string) => api.setDefaultAiProfile(id),
        onSuccess: (p) => {
            void qc.invalidateQueries({ queryKey: ["ai-profiles"] });
            void qc.invalidateQueries({ queryKey: ["ai-config"] });
            toast.ok(`Switched default model to "${p.name}"`);
        },
    });

    const deleteProfMut = useMutation({
        mutationFn: (id: string) => api.deleteAiProfile(id),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["ai-profiles"] });
            toast.info("Profile deleted");
        },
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

    return (
        <ModalDialog
            open={open}
            size="lg"
            mobileFullscreen
            onOpenChange={onOpenChange}
            title="Models & Instructions"
            footer={
                <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:items-center sm:justify-between">
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={testMut.isPending || saveConfigMut.isPending}
                        onClick={() => testMut.mutate()}
                        className="justify-center"
                    >
                        {testMut.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <Cpu className="h-3.5 w-3.5" />
                        )}
                        <span>Test Models</span>
                    </Button>
                    <Button
                        size="sm"
                        variant="primary"
                        disabled={saveConfigMut.isPending}
                        onClick={() =>
                            saveConfigMut.mutate(undefined, {
                                onSuccess: () => onOpenChange(false),
                            })
                        }
                        className="justify-center"
                    >
                        <Check className="h-3.5 w-3.5" />
                        <span>Save Engine</span>
                    </Button>
                </div>
            }
        >
            <div className="space-y-4 text-[12.5px]">
                {/* Sub-tabs */}
                <div className="flex gap-1.5 rounded-xl bg-[var(--bg-subtle)] p-1">
                    <button
                        type="button"
                        onClick={() => setTab("active")}
                        className={`flex-1 cursor-pointer rounded-lg py-1.5 text-[12px] font-semibold transition ${
                            tab === "active"
                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                                : "text-[var(--text-muted)]"
                        }`}
                    >
                        Engine &amp; System Prompt
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab("profiles")}
                        className={`flex-1 cursor-pointer rounded-lg py-1.5 text-[12px] font-semibold transition ${
                            tab === "profiles"
                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                                : "text-[var(--text-muted)]"
                        }`}
                    >
                        Saved Profiles ({profiles.length})
                    </button>
                </div>

                {tab === "profiles" ? (
                    <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3">
                            <input
                                type="text"
                                value={profileName}
                                onChange={(e) => setProfileName(e.target.value)}
                                placeholder="Profile label (e.g. Local Qwen 14B, Claude Sonnet)…"
                                className="min-w-[180px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12.5px] text-[var(--text-primary)]"
                            />
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={saveAsProfileMut.isPending}
                                onClick={() => saveAsProfileMut.mutate()}
                            >
                                <Plus className="h-3.5 w-3.5" />
                                <span>Save Current As Profile</span>
                            </Button>
                        </div>

                        {profiles.length === 0 ? (
                            <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-6 text-center text-[12px] text-[var(--text-muted)]">
                                No saved model profiles yet. Configure a provider on the first tab, then save
                                it here so you can hot-swap models right from the chat bar.
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {profiles.map((p) => (
                                    <div
                                        key={p.id}
                                        className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 ${
                                            p.is_default
                                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/35"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70"
                                        }`}
                                    >
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span className="font-semibold text-[var(--text-primary)]">
                                                    {p.name}
                                                </span>
                                                {p.is_default && <Badge tone="ok">Default</Badge>}
                                                <Badge tone="neutral">{p.provider}</Badge>
                                            </div>
                                            <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                                                Chat: {p.chat_model || "default"} · Vision:{" "}
                                                {p.vision_model || "default"} · Temp {p.temperature} ·{" "}
                                                {p.max_tool_rounds} rounds
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            {!p.is_default && (
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    onClick={() => setDefaultProfMut.mutate(p.id)}
                                                >
                                                    <Star className="h-3 w-3" />
                                                    <span>Use Default</span>
                                                </Button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => deleteProfMut.mutate(p.id)}
                                                aria-label={`Delete profile ${p.name}`}
                                                className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:text-rose-400"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                ) : (
                    <>
                        {/* Provider Picker */}
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                            {PROVIDER_PRESETS.map((p) => {
                                const active = provider === p.id;
                                return (
                                    <button
                                        key={p.id}
                                        type="button"
                                        onClick={() => selectPreset(p.id)}
                                        className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]"
                                        }`}
                                    >
                                        <div className="font-semibold text-[var(--text-primary)]">
                                            {p.label}
                                        </div>
                                        <div className="mt-0.5 text-[10.5px] leading-tight text-[var(--text-muted)]">
                                            {p.subtitle}
                                        </div>
                                    </button>
                                );
                            })}
                        </div>

                        {provider !== "local" && (
                            <div className="grid gap-3 sm:grid-cols-2">
                                <label className="space-y-1 sm:col-span-2">
                                    <span className="font-semibold text-[var(--text-secondary)]">
                                        Base URL
                                    </span>
                                    <input
                                        type="url"
                                        value={baseUrl}
                                        onChange={(e) => setBaseUrl(e.target.value)}
                                        placeholder="http://192.168.x.x:11434"
                                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)]"
                                    />
                                </label>
                                <label className="space-y-1">
                                    <span className="font-semibold text-[var(--text-secondary)]">
                                        Chat &amp; Tool-Calling Model
                                    </span>
                                    <input
                                        type="text"
                                        value={chatModel}
                                        onChange={(e) => setChatModel(e.target.value)}
                                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)]"
                                    />
                                </label>
                                <label className="space-y-1">
                                    <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
                                        <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        <span>Camera Vision Model</span>
                                    </span>
                                    <input
                                        type="text"
                                        value={visionModel}
                                        onChange={(e) => setVisionModel(e.target.value)}
                                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)]"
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
                                        value={apiKey}
                                        onChange={(e) => setApiKey(e.target.value)}
                                        placeholder={
                                            provider === "ollama"
                                                ? "Not required for local Ollama"
                                                : "Paste API key…"
                                        }
                                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)]"
                                    />
                                </label>
                            </div>
                        )}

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
                                        {testResult.available_models.slice(0, 14).map((m) => (
                                            <button
                                                key={m}
                                                type="button"
                                                onClick={() => {
                                                    setChatModel(m);
                                                    if (/vl|vision|llava|gpt-4o|claude|gemini/i.test(m)) {
                                                        setVisionModel(m);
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

                        {/* Agent Tuning & Safety */}
                        <div className="grid gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5 sm:grid-cols-2">
                            <label className="space-y-1">
                                <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                                    Temperature ({temperature.toFixed(1)})
                                </span>
                                <input
                                    type="range"
                                    min={0}
                                    max={1.2}
                                    step={0.1}
                                    value={temperature}
                                    onChange={(e) => setTemperature(Number(e.target.value))}
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>
                            <label className="space-y-1">
                                <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                                    Max Agent Tool Rounds ({maxRounds})
                                </span>
                                <input
                                    type="range"
                                    min={2}
                                    max={12}
                                    step={1}
                                    value={maxRounds}
                                    onChange={(e) => setMaxRounds(Number(e.target.value))}
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>
                            <div className="flex items-center justify-between gap-2 sm:col-span-2">
                                <div>
                                    <div className="font-semibold text-[var(--text-primary)]">
                                        Auto-Caption Camera Events
                                    </div>
                                    <div className="text-[11px] text-[var(--text-muted)]">
                                        Background vision descriptions on smart detections &amp; rings.
                                    </div>
                                </div>
                                <IosSwitch
                                    checked={autoCaption}
                                    onChange={setAutoCaption}
                                    ariaLabel="Auto-caption camera events"
                                />
                            </div>
                            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5 sm:col-span-2">
                                <div>
                                    <div className="font-semibold text-[var(--text-primary)]">
                                        Direct Safe Actions (No Confirmation Friction)
                                    </div>
                                    <div className="text-[11px] text-[var(--text-muted)]">
                                        Execute lights, scenes, thermostats &amp; snoozes immediately; turn
                                        off to require 1-tap approval.
                                    </div>
                                </div>
                                <IosSwitch
                                    checked={safeAuto}
                                    onChange={setSafeAuto}
                                    ariaLabel="Allow safe auto-actions"
                                />
                            </div>
                        </div>

                        {/* System Instructions */}
                        <label className="block space-y-1">
                            <span className="font-semibold text-[var(--text-secondary)]">
                                Custom System Instructions
                            </span>
                            <textarea
                                rows={3}
                                value={instructions}
                                onChange={(e) => setInstructions(e.target.value)}
                                placeholder="Customize Sentinel's personality, defaults, or household rules (e.g. 'Keep replies ultra-brief; never turn off the porch light unless I explicitly say porch; prefer 2400K warm white after 8 PM')…"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                            />
                        </label>
                    </>
                )}
            </div>
        </ModalDialog>
    );
}
