import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    Brain,
    Check,
    CheckCircle2,
    Cpu,
    Eye,
    KeyRound,
    Loader2,
    Plus,
    RefreshCw,
    Sparkles,
    Star,
    Trash2,
} from "lucide-react";
import { api, type AiConfigView, type AiModelProfileView, type AiProviderTestResult } from "../api/client";
import { toast } from "../store/toastStore";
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
        subtitle: "Google Gemini 2.5 Flash / Pro multimodal",
        defaultUrl: "https://generativelanguage.googleapis.com/v1beta",
        defaultChat: "gemini-2.5-flash",
        defaultVision: "gemini-2.5-flash",
        needsKey: true,
    },
];

export function MemoryManagerModal({
    open,
    onOpenChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const qc = useQueryClient();
    const [category, setCategory] = useState("alias");
    const [memoryKey, setMemoryKey] = useState("alias:my_lights");
    const [content, setContent] = useState("");
    const [householdWide, setHouseholdWide] = useState(false);

    const { data: memories = [] } = useQuery({
        queryKey: ["ai-memories"],
        queryFn: () => api.listAiMemories(),
        enabled: open,
        staleTime: 10_000,
    });

    const saveMut = useMutation({
        mutationFn: () =>
            api.saveAiMemory({
                category,
                memory_key: memoryKey.trim() || `${category}:${Date.now()}`,
                content: content.trim(),
                household_wide: householdWide,
            }),
        onSuccess: () => {
            setContent("");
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
                    ? `Analyzed command history & updated ${res.learned_count} habit${res.learned_count === 1 ? "" : "s"}`
                    : "Command history analyzed (toggle lights/thermostats to build habits)",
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

    return (
        <ModalDialog
            open={open}
            size="lg"
            onOpenChange={onOpenChange}
            title="Sentinel Memory & Learned Habits"
            description="Sentinel automatically learns which rooms and lights you control from your command history—and remembers explicit shorthands you teach it."
            footer={
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={learnMut.isPending}
                        onClick={() => learnMut.mutate()}
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${learnMut.isPending ? "animate-spin" : ""}`} />
                        <span>Analyze Habits Now</span>
                    </Button>
                    <Button variant="primary" onClick={() => onOpenChange(false)}>
                        Done
                    </Button>
                </div>
            }
        >
            <div className="space-y-4 text-[12.5px]">
                {/* Teach Sentinel Form */}
                <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-3.5">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Teach Sentinel a Shorthand, Rule or Fact</span>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                        <select
                            value={category}
                            onChange={(e) => {
                                const c = e.target.value;
                                setCategory(c);
                                if (c === "alias") setMemoryKey("alias:my_lights");
                                else if (c === "preference") setMemoryKey("pref:bedtime");
                                else if (c === "fact") setMemoryKey("fact:family_car");
                                else setMemoryKey("rule:custom");
                            }}
                            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[12px] text-[var(--text-primary)]"
                        >
                            <option value="alias">Shorthand / Alias</option>
                            <option value="preference">Preference</option>
                            <option value="fact">Household Fact</option>
                            <option value="rule">Standing Rule</option>
                        </select>
                        <input
                            type="text"
                            value={memoryKey}
                            onChange={(e) => setMemoryKey(e.target.value)}
                            placeholder="alias:my_lights"
                            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 font-mono text-[12px] text-[var(--text-primary)] sm:col-span-2"
                        />
                    </div>
                    <textarea
                        rows={2}
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                        placeholder='e.g. When I say "turn off my lights", I mean Bedroom lights—never toggle Porch or exterior lights unless I ask.'
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                            <input
                                type="checkbox"
                                checked={householdWide}
                                onChange={(e) => setHouseholdWide(e.target.checked)}
                                className="accent-[var(--accent)]"
                            />
                            <span>Apply to whole household</span>
                        </label>
                        <Button
                            size="sm"
                            variant="primary"
                            disabled={saveMut.isPending || content.trim().length < 3}
                            onClick={() => saveMut.mutate()}
                        >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Save Memory</span>
                        </Button>
                    </div>
                </div>

                {/* Memory List */}
                <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                        <span>Active Memories &amp; Learned Habits ({memories.length})</span>
                        <span>Explicit rules always override learned habits</span>
                    </div>

                    {memories.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-6 text-center text-[12px] text-[var(--text-muted)]">
                            <Brain className="mx-auto mb-2 h-6 w-6 opacity-50" />
                            No memories yet. Tap <strong>Analyze Habits Now</strong> or tell Sentinel in chat:
                            <em> “Remember that my lights means bedroom.”</em>
                        </div>
                    ) : (
                        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                            {memories.map((m) => (
                                <div
                                    key={m.id}
                                    className="flex items-start justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3"
                                >
                                    <div className="min-w-0 space-y-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <Badge
                                                tone={
                                                    m.source === "explicit"
                                                        ? "accent"
                                                        : m.source === "learned_habit"
                                                          ? "info"
                                                          : "neutral"
                                                }
                                            >
                                                {m.source === "learned_habit"
                                                    ? `Learned (${m.evidence_count}x)`
                                                    : m.category}
                                            </Badge>
                                            <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                                                {m.memory_key}
                                            </span>
                                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                                {Math.round(m.confidence * 100)}%
                                            </span>
                                        </div>
                                        <p className="text-[12px] leading-snug text-[var(--text-secondary)]">
                                            {m.content}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => deleteMut.mutate(m.id)}
                                        aria-label={`Delete memory ${m.memory_key}`}
                                        className="shrink-0 cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-rose-400"
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            ))}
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
            onOpenChange={onOpenChange}
            title="AI Engine, Swappable Models & System Instructions"
            description="Upgrade models anytime, keep multiple saved provider profiles (Ollama, Claude, OpenAI, Gemini), and customize Sentinel's system prompt."
            footer={
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={testMut.isPending || saveConfigMut.isPending}
                        onClick={() => testMut.mutate()}
                    >
                        {testMut.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <Cpu className="h-3.5 w-3.5" />
                        )}
                        <span>Test &amp; Detect Models</span>
                    </Button>
                    <div className="flex gap-2">
                        <Button variant="ghost" onClick={() => onOpenChange(false)}>
                            Close
                        </Button>
                        <Button
                            variant="primary"
                            disabled={saveConfigMut.isPending}
                            onClick={() =>
                                saveConfigMut.mutate(undefined, {
                                    onSuccess: () => onOpenChange(false),
                                })
                            }
                        >
                            <Check className="h-3.5 w-3.5" />
                            <span>Save Active Engine</span>
                        </Button>
                    </div>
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
