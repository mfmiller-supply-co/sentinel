import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Brain,
    Clock,
    Cpu,
    Download,
    FileText,
    FolderOpen,
    Home,
    Loader2,
    Moon,
    Pencil,
    Pin,
    Plus,
    Power,
    RefreshCw,
    Shield,
    Sparkles,
    Trash2,
    Upload,
    Zap,
} from "lucide-react";
import { api, type AiMemoryModule } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

const MODULE_ICONS: Record<string, typeof Brain> = {
    sparkles: Sparkles,
    home: Home,
    shield: Shield,
    moon: Moon,
    zap: Zap,
    "file-text": FileText,
    folder: FolderOpen,
    brain: Brain,
};

const ACTIVATION_OPTIONS = [
    { id: "always", label: "Always On", hint: "Every turn" },
    { id: "auto", label: "Topic Auto", hint: "On keywords" },
    { id: "schedule", label: "Schedule", hint: "By clock" },
    { id: "manual", label: "Manual", hint: "Pin / @slug" },
] as const;

const KIND_OPTIONS = [
    { id: "custom", label: "Custom Cartridge" },
    { id: "markdown_file", label: "Markdown Vault" },
] as const;

const TOKEN_BUDGET_MAX = 2400;

interface EditorDraft {
    id?: string;
    slug: string;
    name: string;
    description: string;
    icon: string;
    kind: string;
    activation_mode: string;
    keywordsText: string;
    schedule_window: string;
    source_path: string;
    content: string;
    enabled: boolean;
    priority: number;
}

function shortSlotName(m: AiMemoryModule): string {
    const first = m.name.split(/[\s,&/]+/).find((w) => w.length > 0);
    return (first ?? m.slug).slice(0, 9);
}

function draftFromModule(m?: AiMemoryModule): EditorDraft {
    if (!m) {
        return {
            slug: "",
            name: "",
            description: "",
            icon: "brain",
            kind: "custom",
            activation_mode: "auto",
            keywordsText: "",
            schedule_window: "21:00-06:00",
            source_path: "",
            content: "- ",
            enabled: true,
            priority: 60,
        };
    }
    return {
        id: m.id,
        slug: m.slug,
        name: m.name,
        description: m.description,
        icon: m.icon || "brain",
        kind: m.kind,
        activation_mode: m.activation_mode,
        keywordsText: m.trigger_keywords.join(", "),
        schedule_window: m.schedule_window ?? "21:00-06:00",
        source_path: m.source_path ?? "",
        content: m.content,
        enabled: m.enabled,
        priority: m.priority,
    };
}

/** Tactile Neural Core Backplane with roomy swipeable physical cartridge slots & LED token meter. */
function NeuralCoreBus({
    modules,
    pinnedSlugs,
    onToggleModule,
    totalTokens,
}: {
    modules: AiMemoryModule[];
    pinnedSlugs: string[];
    onToggleModule: (m: AiMemoryModule) => void;
    totalTokens: number;
}) {
    const activeCount = modules.filter((m) => m.enabled).length;
    const fillRatio = Math.min(1, totalTokens / TOKEN_BUDGET_MAX);
    const ledCount = 12;
    const litLeds = Math.max(activeCount > 0 ? 1 : 0, Math.round(fillRatio * ledCount));

    return (
        <div className="relative overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-terminal,var(--bg-canvas))] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
            {/* Subtle PCB dot matrix */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-[0.07]"
                style={{
                    backgroundImage: "radial-gradient(var(--accent) 1px, transparent 1px)",
                    backgroundSize: "14px 14px",
                }}
            />

            {/* Single-Line Chassis Header */}
            <div className="relative flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <div className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Cpu className="h-3.5 w-3.5" />
                        {activeCount > 0 && (
                            <span className="absolute -top-0.5 -right-0.5 h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
                        )}
                    </div>
                    <span className="truncate font-mono text-[11px] font-bold tracking-[0.08em] text-[var(--text-primary)] uppercase">
                        Neural Core Bus
                    </span>
                </div>
                <span className="shrink-0 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)]/70 px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--accent)]">
                    {activeCount}/{modules.length} SEATED
                </span>
            </div>

            {/* Glowing Horizontal Backplane Rail */}
            <div className="relative mt-3">
                <div
                    aria-hidden="true"
                    className="mx-2 mb-2.5 h-[2px] rounded-full bg-gradient-to-r from-transparent via-[var(--accent)]/60 to-transparent"
                />

                {/* Roomy Swipeable Cartridge Sockets on Mobile, Clean Grid on Desktop */}
                <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pt-1.5 pb-1 sm:mx-0 sm:grid sm:grid-cols-5 sm:overflow-visible sm:px-0">
                    {modules.map((m, idx) => {
                        const Icon = MODULE_ICONS[m.icon] ?? Brain;
                        const seated = m.enabled;
                        const pinned = pinnedSlugs.includes(m.slug);
                        return (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                    hapticTap();
                                    onToggleModule(m);
                                }}
                                title={`${seated ? "Eject" : "Seat"} ${m.name}`}
                                className={`group relative flex w-[76px] shrink-0 cursor-pointer flex-col items-center rounded-xl border px-2 py-2.5 text-center transition-all duration-200 sm:w-auto ${
                                    seated
                                        ? "-translate-y-1 border-[var(--accent)]/65 bg-[var(--accent-soft)]/45 shadow-[0_6px_18px_-6px_var(--accent-soft)]"
                                        : "translate-y-0.5 border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 opacity-60 hover:opacity-90"
                                }`}
                            >
                                {/* Vertical circuit trace connector stub */}
                                <span
                                    aria-hidden="true"
                                    className={`absolute -top-2.5 left-1/2 h-2.5 w-[2px] -translate-x-1/2 transition-colors ${
                                        seated ? "bg-[var(--accent)]" : "bg-[var(--border-subtle)]/60"
                                    }`}
                                />
                                {/* Gold contact pin edge */}
                                <div className="mb-1.5 flex items-center gap-[2px]">
                                    {[0, 1, 2, 3].map((pinIdx) => (
                                        <span
                                            key={pinIdx}
                                            className={`h-1 w-1.5 rounded-[1px] transition-colors ${
                                                seated ? "bg-[var(--accent)]" : "bg-[var(--border-strong)]/55"
                                            }`}
                                        />
                                    ))}
                                </div>
                                <Icon
                                    className={`h-4 w-4 transition-colors ${
                                        seated ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                                    }`}
                                />
                                <span className="mt-1.5 max-w-full truncate text-[11px] font-semibold leading-none text-[var(--text-primary)]">
                                    {shortSlotName(m)}
                                </span>
                                <span className="mt-1 font-mono text-[9px] text-[var(--text-muted)]">
                                    S{idx + 1}
                                </span>
                                {pinned && seated && (
                                    <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
                                )}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Segmented LED Token Budget Meter */}
            <div className="relative mt-2.5 flex items-center justify-between gap-3 border-t border-[var(--border-subtle)]/50 pt-2.5">
                <div className="flex flex-1 items-center gap-1" aria-label="Context token budget">
                    {Array.from({ length: ledCount }).map((_, i) => {
                        const lit = i < litLeds;
                        const warn = i >= 9;
                        return (
                            <span
                                key={i}
                                className={`h-1.5 flex-1 rounded-[2px] transition-all duration-300 ${
                                    lit
                                        ? warn
                                            ? "bg-amber-400"
                                            : "bg-[var(--accent)]"
                                        : "bg-[var(--border-subtle)]/45"
                                }`}
                            />
                        );
                    })}
                </div>
                <span className="shrink-0 font-mono text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                    {totalTokens} / {TOKEN_BUDGET_MAX} TOK
                </span>
            </div>
        </div>
    );
}

export function MemoryModulesPanel({
    pinnedSlugs = [],
    onTogglePin,
}: {
    pinnedSlugs?: string[];
    onTogglePin?: (slug: string) => void;
}) {
    const qc = useQueryClient();
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const [draft, setDraft] = useState<EditorDraft | null>(null);

    const { data: modules = [], isLoading } = useQuery({
        queryKey: ["ai-modules"],
        queryFn: () => api.listAiModules(),
        staleTime: 15_000,
    });

    const toggleMut = useMutation({
        mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.toggleAiModule(id, enabled),
        onSuccess: (updated) => {
            void qc.invalidateQueries({ queryKey: ["ai-modules"] });
            toast.info(
                updated.enabled ? `Seated cartridge: ${updated.name}` : `Ejected cartridge: ${updated.name}`,
            );
        },
        onError: () => toast.err("Could not update module"),
    });

    const syncOneMut = useMutation({
        mutationFn: (id: string) => api.syncAiModule(id),
        onSuccess: (updated) => {
            void qc.invalidateQueries({ queryKey: ["ai-modules"] });
            toast.ok(`Flashed ${updated.name} (~${updated.token_estimate} tok)`);
        },
        onError: (e) => toast.err(e instanceof Error ? e.message : "Sync failed"),
    });

    const syncAllMut = useMutation({
        mutationFn: () => api.syncAllAiModules(),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["ai-modules"] });
            toast.ok("Synced all live & vault cartridges");
        },
        onError: () => toast.err("Could not sync modules"),
    });

    const saveMut = useMutation({
        mutationFn: (d: EditorDraft) =>
            api.saveAiModule({
                id: d.id ?? null,
                slug: d.slug.trim() || null,
                name: d.name.trim(),
                description: d.description.trim(),
                icon: d.icon,
                kind: d.kind,
                activation_mode: d.activation_mode,
                trigger_keywords: d.keywordsText
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                schedule_window: d.activation_mode === "schedule" ? d.schedule_window.trim() : null,
                source_path: d.kind === "markdown_file" ? d.source_path.trim() : null,
                content: d.content,
                enabled: d.enabled,
                priority: d.priority,
            }),
        onSuccess: (saved) => {
            setDraft(null);
            void qc.invalidateQueries({ queryKey: ["ai-modules"] });
            toast.ok(`Flashed cartridge "${saved.name}"`);
        },
        onError: (e) => toast.err(e instanceof Error ? e.message : "Could not save module"),
    });

    const importMut = useMutation({
        mutationFn: ({ markdown, filename }: { markdown: string; filename: string }) =>
            api.importAiModuleMarkdown(markdown, filename),
        onSuccess: (saved) => {
            void qc.invalidateQueries({ queryKey: ["ai-modules"] });
            toast.ok(`Loaded cartridge "${saved.name}"`);
        },
        onError: (e) => toast.err(e instanceof Error ? e.message : "Import failed"),
    });

    const deleteMut = useMutation({
        mutationFn: (id: string) => api.deleteAiModule(id),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["ai-modules"] });
            toast.info("Removed cartridge");
        },
        onError: () => toast.err("Could not delete module"),
    });

    const handleExport = async (m: AiMemoryModule) => {
        try {
            const { filename, markdown } = await api.exportAiModuleMarkdown(m.id);
            const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            toast.ok(`Exported ${filename}`);
        } catch {
            toast.err("Export failed");
        }
    };

    const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        const text = await file.text();
        importMut.mutate({ markdown: text, filename: file.name });
    };

    const enabledModules = modules.filter((m) => m.enabled);
    const totalEnabledTokens = enabledModules.reduce((acc, m) => acc + (m.token_estimate || 0), 0);

    if (draft) {
        const isBuiltin = draft.kind === "builtin_live";
        return (
            <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
                        <Cpu className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        <span className="truncate">
                            {draft.id ? `Configure "${draft.name}"` : "Forge New Cartridge"}
                        </span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setDraft(null)}
                        className="inline-flex h-8 shrink-0 cursor-pointer items-center rounded-lg px-2.5 text-[12px] font-semibold text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        Back
                    </button>
                </div>

                {!isBuiltin && (
                    <div className="grid grid-cols-2 gap-2">
                        {KIND_OPTIONS.map((k) => (
                            <button
                                key={k.id}
                                type="button"
                                onClick={() => setDraft({ ...draft, kind: k.id })}
                                className={`h-10 cursor-pointer rounded-xl border px-3 text-[12.5px] font-semibold transition ${
                                    draft.kind === k.id
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-secondary)]"
                                }`}
                            >
                                {k.label}
                            </button>
                        ))}
                    </div>
                )}

                <div className="space-y-2.5">
                    <input
                        type="text"
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        placeholder="Cartridge name (e.g. Pet & Sitter Care)"
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-2.5 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-[13.5px]"
                    />
                    <input
                        type="text"
                        value={draft.description}
                        onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                        placeholder="Short description (optional)"
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-2.5 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-[13px]"
                    />
                </div>

                <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                        Auto-Engagement Mode
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {ACTIVATION_OPTIONS.map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => setDraft({ ...draft, activation_mode: opt.id })}
                                className={`cursor-pointer rounded-xl border px-3 py-2.5 text-left transition ${
                                    draft.activation_mode === opt.id
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-secondary)]"
                                }`}
                            >
                                <div className="text-[12.5px] font-semibold">{opt.label}</div>
                                <div className="text-[10.5px] opacity-80">{opt.hint}</div>
                            </button>
                        ))}
                    </div>
                </div>

                {(draft.activation_mode === "auto" || draft.activation_mode === "schedule") && (
                    <div className="grid gap-2.5 sm:grid-cols-2">
                        {draft.activation_mode === "schedule" && (
                            <div className="space-y-1">
                                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                    Active hours (24h, e.g. 21:00-06:00)
                                </div>
                                <input
                                    type="text"
                                    value={draft.schedule_window}
                                    onChange={(e) => setDraft({ ...draft, schedule_window: e.target.value })}
                                    placeholder="21:00-06:00"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-2.5 font-mono text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                        )}
                        <div
                            className={`space-y-1 ${draft.activation_mode === "auto" ? "sm:col-span-2" : ""}`}
                        >
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                Topic trigger keywords (comma-separated)
                            </div>
                            <input
                                type="text"
                                value={draft.keywordsText}
                                onChange={(e) => setDraft({ ...draft, keywordsText: e.target.value })}
                                placeholder="dog, walk, food, sitter, vet"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-2.5 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-[13px]"
                            />
                        </div>
                    </div>
                )}

                {draft.kind === "markdown_file" ? (
                    <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">
                            Server path to a `.md` file or folder of Markdown notes
                        </div>
                        <input
                            type="text"
                            value={draft.source_path}
                            onChange={(e) => setDraft({ ...draft, source_path: e.target.value })}
                            placeholder="/home/user/sentinel-notes"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-2.5 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>
                ) : (
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                            <span>
                                {isBuiltin
                                    ? "Live synced memory image (auto-compiled)"
                                    : "Cartridge payload (Markdown)"}
                            </span>
                            <span className="font-mono">
                                ~{Math.ceil(draft.content.trim().length / 4)} tok
                            </span>
                        </div>
                        <textarea
                            rows={7}
                            value={draft.content}
                            readOnly={isBuiltin}
                            onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                            placeholder="- List facts, instructions, or context Sentinel should apply when this cartridge seats."
                            className="w-full resize-none rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 py-3 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>
                )}

                <Button
                    variant="primary"
                    disabled={saveMut.isPending || draft.name.trim().length === 0}
                    onClick={() => saveMut.mutate(draft)}
                    className="w-full justify-center py-2.5"
                >
                    {saveMut.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                        <Sparkles className="h-4 w-4" />
                    )}
                    <span>{draft.id ? "Flash Cartridge" : "Forge & Seat Cartridge"}</span>
                </Button>
            </div>
        );
    }

    return (
        <div className="space-y-3.5">
            {/* Interactive Neural Core Bus Visual Backplane */}
            {!isLoading && modules.length > 0 && (
                <NeuralCoreBus
                    modules={modules}
                    pinnedSlugs={pinnedSlugs}
                    totalTokens={totalEnabledTokens}
                    onToggleModule={(m) => toggleMut.mutate({ id: m.id, enabled: !m.enabled })}
                />
            )}

            {/* Pixel-Aligned Uniform 3-Button Hardware Action Bar */}
            <div className="grid grid-cols-3 gap-2">
                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".md,.markdown,.txt"
                    onChange={(e) => void handleFileImport(e)}
                    className="hidden"
                />
                <button
                    type="button"
                    disabled={syncAllMut.isPending}
                    onClick={() => syncAllMut.mutate()}
                    className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                >
                    <RefreshCw
                        className={`h-3.5 w-3.5 shrink-0 ${syncAllMut.isPending ? "animate-spin" : ""}`}
                    />
                    <span className="truncate">Sync Live</span>
                </button>
                <button
                    type="button"
                    disabled={importMut.isPending}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                >
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Load .md</span>
                </button>
                <button
                    type="button"
                    onClick={() => setDraft(draftFromModule())}
                    className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-2 text-[12px] font-semibold text-[var(--accent-fg)] shadow-xs transition hover:brightness-105 active:scale-95"
                >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Forge</span>
                </button>
            </div>

            {/* Unified Natural-Scroll Cartridge List (zero nested letterbox scroll!) */}
            {isLoading ? (
                <div className="flex items-center justify-center py-10 text-xs text-[var(--text-muted)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Scanning neural core bay…
                </div>
            ) : (
                <div className="space-y-3">
                    {modules.map((m, idx) => {
                        const Icon = MODULE_ICONS[m.icon] ?? Brain;
                        const isPinned = pinnedSlugs.includes(m.slug);
                        const seated = m.enabled;
                        const modeLabel =
                            m.activation_mode === "always"
                                ? "Always"
                                : m.activation_mode === "schedule"
                                  ? (m.schedule_window ?? "Clock")
                                  : m.activation_mode === "manual"
                                    ? "Manual"
                                    : "Auto";

                        return (
                            <div
                                key={m.id}
                                className={`overflow-hidden rounded-2xl border transition-all duration-200 ${
                                    seated
                                        ? "border-[var(--accent)]/45 bg-[var(--bg-canvas)]/90 shadow-[0_6px_18px_-10px_var(--accent-soft)]"
                                        : "border-dashed border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/40 opacity-75"
                                }`}
                            >
                                {/* Clean Top Cartridge Bezel */}
                                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/50 bg-[var(--bg-surface)]/55 px-3.5 py-2">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <span
                                            className={`h-2 w-2 shrink-0 rounded-full transition-all ${
                                                seated
                                                    ? "bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                                                    : "bg-[var(--border-strong)]/60"
                                            }`}
                                        />
                                        <span className="font-mono text-[10.5px] font-bold tracking-wider text-[var(--text-muted)]">
                                            SLOT {String(idx + 1).padStart(2, "0")}
                                        </span>
                                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]/75 tabular-nums">
                                            · ~{m.token_estimate} tok
                                        </span>
                                    </div>

                                    <button
                                        type="button"
                                        disabled={toggleMut.isPending}
                                        onClick={() => {
                                            hapticTap();
                                            toggleMut.mutate({ id: m.id, enabled: !seated });
                                        }}
                                        className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 font-mono text-[10.5px] font-bold tracking-wider uppercase transition active:scale-95 ${
                                            seated
                                                ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        <Power className="h-3 w-3" />
                                        <span>{seated ? "Seated" : "Load"}</span>
                                    </button>
                                </div>

                                {/* Spacious Cartridge Body */}
                                <div className="space-y-3 p-3.5">
                                    <div className="flex items-start gap-3">
                                        <div
                                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                                                seated
                                                    ? "border-[var(--accent)]/35 bg-[var(--accent-soft)]/65 text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                            }`}
                                        >
                                            <Icon className="h-4.5 w-4.5" />
                                        </div>
                                        <div className="min-w-0 flex-1 space-y-1">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                    {m.name}
                                                </span>
                                                <Badge
                                                    tone={
                                                        m.activation_mode === "always"
                                                            ? "accent"
                                                            : m.activation_mode === "schedule"
                                                              ? "warn"
                                                              : m.activation_mode === "auto"
                                                                ? "info"
                                                                : "neutral"
                                                    }
                                                >
                                                    {m.activation_mode === "schedule" && (
                                                        <Clock className="mr-0.5 inline h-2.5 w-2.5" />
                                                    )}
                                                    {modeLabel}
                                                </Badge>
                                            </div>
                                            {m.description && (
                                                <p className="text-[12.5px] leading-snug text-[var(--text-secondary)]">
                                                    {m.description}
                                                </p>
                                            )}
                                            <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                @{m.slug}
                                                {m.kind === "builtin_live" ? " · live telemetry" : ""}
                                                {m.kind === "markdown_file" && m.source_path
                                                    ? ` · ${m.source_path}`
                                                    : ""}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Uniformly Aligned h-8 Footer Action Strip */}
                                    <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/45 pt-2.5">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            {onTogglePin && seated && m.activation_mode !== "always" && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap();
                                                        onTogglePin(m.slug);
                                                    }}
                                                    className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-semibold transition ${
                                                        isPinned
                                                            ? "border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                            : "border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    <Pin className="h-3 w-3" />
                                                    <span>{isPinned ? "Pinned" : "Pin"}</span>
                                                </button>
                                            )}
                                            {(m.kind === "builtin_live" || m.kind === "markdown_file") && (
                                                <button
                                                    type="button"
                                                    disabled={syncOneMut.isPending}
                                                    onClick={() => syncOneMut.mutate(m.id)}
                                                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                                >
                                                    <RefreshCw className="h-3 w-3" />
                                                    <span>Sync</span>
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => setDraft(draftFromModule(m))}
                                                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                            >
                                                <Pencil className="h-3 w-3" />
                                                <span>Edit</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleExport(m)}
                                                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                            >
                                                <Download className="h-3 w-3" />
                                                <span>.md</span>
                                            </button>
                                        </div>

                                        {m.kind !== "builtin_live" && (
                                            <button
                                                type="button"
                                                onClick={() => deleteMut.mutate(m.id)}
                                                aria-label={`Delete cartridge ${m.name}`}
                                                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 text-[var(--text-muted)] transition hover:border-rose-500/40 hover:text-rose-400"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
