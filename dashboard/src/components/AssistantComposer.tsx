import { useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    Activity,
    AppWindow,
    ArrowUp,
    BookOpen,
    Brain,
    Camera,
    Database,
    FileText,
    Gauge,
    Home,
    ListChecks,
    Loader2,
    Mic,
    MicOff,
    Moon,
    Network,
    Paperclip,
    Pin,
    Plus,
    Server,
    Slash,
    Sparkles,
    Square,
    Terminal,
    X,
    type LucideIcon,
} from "lucide-react";
import { api } from "../api/client";
import { runbookApi } from "../api/runbookApi";
import { HapticTapButton, Kbd } from "./ui";

export interface AttachedContextChip {
    id: string;
    kind: "runbook" | "telemetry" | "module";
    label: string;
    slug?: string;
}

export interface UploadedChatFileChip {
    upload_id: string;
    filename: string;
    mime_type: string;
    kind: "image" | "pdf" | "text";
    byte_size: number;
    preview_url: string;
}

interface SlashCommandItem {
    command: string;
    label: string;
    description: string;
    prompt: string;
    icon: LucideIcon;
    autoSend?: boolean;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
    {
        command: "/audit-runbook",
        label: "Audit Runbook",
        description: "Cross-check Runbook against live Telemetry & propose updates",
        prompt: "Check my Infrastructure Runbook against live Prometheus Telemetry and network status. Flag anything outdated and propose updates.",
        icon: BookOpen,
        autoSend: true,
    },
    {
        command: "/telemetry",
        label: "Live Telemetry",
        description: "Host CPU/RAM, WAN throughput, Wi-Fi 7 APs, PoE & UPS",
        prompt: "Give me a live Prometheus Telemetry health report across compute hosts, WAN, Wi-Fi 7 APs, PoE draw, and UPS.",
        icon: Gauge,
        autoSend: true,
    },
    {
        command: "/diagnose",
        label: "5-Layer Infra Diagnosis",
        description: "Parallel sweep: Uptime, Telemetry, Loki errors, UniFi & Proxmox",
        prompt: "Run diagnose_infrastructure for a full 5-layer health score and root-cause check across Uptime, Prometheus Telemetry, Loki error logs, UniFi, and Proxmox.",
        icon: Activity,
        autoSend: true,
    },
    {
        command: "/proxmox",
        label: "Proxmox Cluster & VMs",
        description: "Inspect Proxmox nodes, VMs, LXCs, storage pools & backup tasks",
        prompt: "Check Proxmox VE cluster status, running VMs/LXCs, storage pools, and recent backup tasks.",
        icon: Server,
        autoSend: true,
    },
    {
        command: "/logs",
        label: "System Logs",
        description: "Inspect recent errors & warnings in centralized Loki logs",
        prompt: "Check centralized Loki system logs across my hosts over the last 60 minutes and summarize any errors or warnings.",
        icon: Terminal,
        autoSend: true,
    },
    {
        command: "/infra",
        label: "Infra Control Check",
        description: "Full infrastructure audit: Uptime, Telemetry, Logs & UniFi",
        prompt: "Run a full infrastructure check across native Uptime monitors, Prometheus Telemetry, UniFi switches/APs, and recent Loki errors, and flag anything that needs attention.",
        icon: Server,
        autoSend: true,
    },
    {
        command: "/cameras",
        label: "Camera Activity",
        description: "Recent UniFi Protect detections & known people/pets",
        prompt: "Summarize recent camera detections and who was spotted outside in the last 24 hours.",
        icon: Camera,
        autoSend: true,
    },
    {
        command: "/network",
        label: "Network & PoE",
        description: "UniFi gateway, switches, PoE ports, and clients",
        prompt: "Check live UniFi network status, WAN health, Wi-Fi clients, and active PoE ports.",
        icon: Network,
        autoSend: true,
    },
    {
        command: "/briefing",
        label: "Daily Briefing",
        description: "Full household & homelab status summary",
        prompt: "Compile my live Daily Home & Homelab Briefing across lights, climate, cameras, network, and maintenance.",
        icon: Sparkles,
        autoSend: true,
    },
    {
        command: "/apps",
        label: "Apps & Bookmarks",
        description: "List or add links on the Home Apps launcher",
        prompt: "List my saved Apps & Bookmarks on the Home launcher",
        icon: AppWindow,
        autoSend: true,
    },
    {
        command: "/backup",
        label: "Verify Backup",
        description: "Run Verified SQLite Backup Restore Drill",
        prompt: "Run a Verified SQLite Backup Restore Drill to confirm database backup integrity.",
        icon: Database,
        autoSend: true,
    },
    {
        command: "/homekit",
        label: "Apple HomeKit",
        description: "Check HAP-IP bridge status & published devices",
        prompt: "Check Apple HomeKit bridge status, paired controllers, and published accessories.",
        icon: Home,
        autoSend: true,
    },
    {
        command: "/routines",
        label: "Household Routines",
        description: "List or run saved multi-step home routines",
        prompt: "List my saved multi-step household routines so I can run or update one.",
        icon: ListChecks,
        autoSend: true,
    },
    {
        command: "/bedtime",
        label: "Bedtime Check",
        description: "Audit lights, thermostats, and Hatch sound machine",
        prompt: "Run a bedtime check across all lights, thermostats, offline devices, and the Hatch sound machine.",
        icon: Moon,
        autoSend: true,
    },
    {
        command: "/remember",
        label: "Remember Fact",
        description: "Teach Sentinel a permanent habit or preference",
        prompt: "Remember that ",
        icon: Brain,
        autoSend: false,
    },
];

export interface AssistantComposerProps {
    inputText: string;
    onChangeInput: (val: string) => void;
    textareaRef: RefObject<HTMLTextAreaElement | null>;
    canSend: boolean;
    isStreaming: boolean;
    taskMode: boolean;
    onToggleTaskMode: () => void;
    pinnedModules: string[];
    onTogglePinModule: (slug: string) => void;
    attachedContext: AttachedContextChip[];
    onAddContext: (chip: AttachedContextChip) => void;
    onRemoveContext: (id: string) => void;
    speechSupported: boolean;
    isListening: boolean;
    isTranscribing: boolean;
    recordingSecs: number;
    onVoicePointerDown: (e: React.PointerEvent<HTMLElement>) => void;
    onVoicePointerUp: (e: React.PointerEvent<HTMLElement>) => void;
    onToggleVoice: () => void;
    onStopVoice: () => void;
    onStopStream: () => void;
    onSubmit: (overrideText?: string) => void;
    uploadedFiles?: UploadedChatFileChip[];
    isUploadingFile?: boolean;
    onUploadFiles?: (files: FileList | File[]) => void;
    onRemoveUpload?: (uploadId: string) => void;
    usageSlot?: ReactNode;
    /** Quiet agent control strip (model picker, Brain, Triage, voice/export) integrated inside the chat pane. */
    paneControlsSlot?: ReactNode;
    focusMode?: "sre" | "home" | "concise" | null;
    onCycleFocusMode?: () => void;
}

export function AssistantComposer({
    inputText,
    onChangeInput,
    textareaRef,
    canSend,
    isStreaming,
    taskMode,
    onToggleTaskMode,
    pinnedModules,
    onTogglePinModule,
    attachedContext,
    onAddContext,
    onRemoveContext,
    speechSupported,
    isListening,
    isTranscribing,
    recordingSecs,
    onVoicePointerDown,
    onVoicePointerUp,
    onToggleVoice,
    onStopVoice,
    onStopStream,
    onSubmit,
    uploadedFiles = [],
    isUploadingFile = false,
    onUploadFiles,
    onRemoveUpload,
    usageSlot,
    paneControlsSlot,
    focusMode = null,
    onCycleFocusMode,
}: AssistantComposerProps) {
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [slashMenuForced, setSlashMenuForced] = useState(false);
    const [highlightIdx, setHighlightIdx] = useState(0);
    const [contextFilter, setContextFilter] = useState("");
    const [dragOver, setDragOver] = useState(false);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const { data: runbookData } = useQuery({
        queryKey: ["runbook-pages", "composer-picker"],
        queryFn: () => runbookApi.listPages(),
        enabled: contextMenuOpen,
        staleTime: 60_000,
        retry: false,
    });

    const { data: memoryModules = [] } = useQuery({
        queryKey: ["ai-modules", "composer-picker"],
        queryFn: api.listAiModules,
        enabled: contextMenuOpen,
        staleTime: 60_000,
        retry: false,
    });

    const isSlashTyping = inputText.startsWith("/") && !inputText.includes(" ");
    const showSlashMenu = slashMenuForced || isSlashTyping;

    const matchingCommands = useMemo(() => {
        if (!isSlashTyping) return SLASH_COMMANDS;
        const q = inputText.trim().toLowerCase();
        return SLASH_COMMANDS.filter(
            (c) =>
                c.command.toLowerCase().includes(q) ||
                c.label.toLowerCase().includes(q) ||
                c.description.toLowerCase().includes(q),
        );
    }, [inputText, isSlashTyping]);

    const filteredRunbookPages = useMemo(() => {
        const pages = runbookData?.pages ?? [];
        const q = contextFilter.trim().toLowerCase();
        if (!q) return pages.slice(0, 8);
        return pages
            .filter(
                (p) =>
                    p.title.toLowerCase().includes(q) ||
                    p.category.toLowerCase().includes(q) ||
                    p.slug.toLowerCase().includes(q),
            )
            .slice(0, 8);
    }, [runbookData?.pages, contextFilter]);

    const selectSlashCommand = (item: SlashCommandItem) => {
        setSlashMenuForced(false);
        setHighlightIdx(0);
        if (item.autoSend) {
            onSubmit(item.prompt);
        } else {
            onChangeInput(item.prompt);
            window.setTimeout(() => textareaRef.current?.focus(), 20);
        }
    };

    const hasAttachments = pinnedModules.length > 0 || attachedContext.length > 0;

    return (
        <div
            ref={containerRef}
            className="sentinel-chat-composer-pad relative shrink-0 px-3 pt-1.5 sm:px-5 sm:pb-4"
        >
            {/* Slash Command Palette — floating above composer so chat layout never shifts */}
            {showSlashMenu && matchingCommands.length > 0 && (
                <div className="sentinel-popover-in absolute inset-x-3 bottom-full z-30 mx-auto mb-2 max-w-3xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] p-1.5 shadow-[var(--shadow-lg)] sm:inset-x-5">
                    <div className="flex items-center justify-between px-2.5 py-1">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Agent Commands
                        </span>
                        <button
                            type="button"
                            onClick={() => setSlashMenuForced(false)}
                            className="cursor-pointer text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                            Close
                        </button>
                    </div>
                    <div className="grid max-h-[40dvh] grid-cols-1 gap-0.5 overflow-y-auto sm:max-h-60 sm:grid-cols-2">
                        {matchingCommands.map((item, idx) => {
                            const Icon = item.icon;
                            const active = idx === highlightIdx % matchingCommands.length;
                            return (
                                <button
                                    key={item.command}
                                    type="button"
                                    onClick={() => selectSlashCommand(item)}
                                    onMouseEnter={() => setHighlightIdx(idx)}
                                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                                        active
                                            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                    }`}
                                >
                                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-1.5">
                                            <span className="font-mono text-[12px] font-semibold text-[var(--text-primary)]">
                                                {item.command}
                                            </span>
                                            <span className="truncate text-[11px] text-[var(--text-muted)]">
                                                {item.label}
                                            </span>
                                        </div>
                                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                                            {item.description}
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Context Attachment Picker (Runbook pages, Live Telemetry, Memory Modules) */}
            {contextMenuOpen && (
                <div className="sentinel-popover-in absolute inset-x-3 bottom-full z-30 mx-auto mb-2 max-h-[46dvh] max-w-3xl space-y-2 overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] p-3 shadow-[var(--shadow-lg)] sm:inset-x-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Attach Live Context
                        </span>
                        <div className="flex items-center gap-2">
                            <input
                                type="search"
                                value={contextFilter}
                                onChange={(e) => setContextFilter(e.target.value)}
                                placeholder="Filter Runbook…"
                                className="h-7 w-36 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:w-44"
                            />
                            <button
                                type="button"
                                onClick={() => setContextMenuOpen(false)}
                                aria-label="Close context picker"
                                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                        <button
                            type="button"
                            onClick={() => {
                                onAddContext({
                                    id: "telemetry:live",
                                    kind: "telemetry",
                                    label: "Live Prometheus Telemetry",
                                });
                                setContextMenuOpen(false);
                            }}
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)]/50 px-2.5 text-[11.5px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]"
                        >
                            <Activity className="h-3 w-3" />
                            <span>+ Live Telemetry</span>
                        </button>
                        {memoryModules.slice(0, 6).map((m) => (
                            <button
                                key={m.slug}
                                type="button"
                                onClick={() => {
                                    onTogglePinModule(m.slug);
                                    setContextMenuOpen(false);
                                }}
                                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
                            >
                                <Brain className="h-3 w-3 text-[var(--accent)]" />
                                <span>@{m.slug}</span>
                            </button>
                        ))}
                    </div>

                    {filteredRunbookPages.length > 0 && (
                        <div className="space-y-1 border-t border-[var(--border-subtle)]/70 pt-2">
                            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Infrastructure Runbook Pages
                            </div>
                            <div className="grid max-h-40 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
                                {filteredRunbookPages.map((p) => (
                                    <button
                                        key={p.slug}
                                        type="button"
                                        onClick={() => {
                                            onAddContext({
                                                id: `runbook:${p.slug}`,
                                                kind: "runbook",
                                                label: p.title,
                                                slug: p.slug,
                                            });
                                            setContextMenuOpen(false);
                                        }}
                                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-2.5 py-1.5 text-left text-[11.5px] transition hover:border-[var(--accent)]/55 hover:text-[var(--accent)]"
                                    >
                                        <span className="inline-flex min-w-0 items-center gap-1.5">
                                            <BookOpen className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                            <span className="truncate font-medium text-[var(--text-primary)]">
                                                {p.title}
                                            </span>
                                        </span>
                                        <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                                            {p.category}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Voice Recording Banner */}
            {(isListening || isTranscribing) && (
                <div className="mx-auto mb-1.5 flex w-full max-w-3xl items-center justify-between gap-2 rounded-2xl border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] px-3.5 py-2 text-[12px] font-semibold text-[var(--status-err)]">
                    <span className="inline-flex items-center gap-2">
                        {isTranscribing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                        ) : (
                            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--status-err)]" />
                        )}
                        <span>
                            {isTranscribing
                                ? "Transcribing voice command…"
                                : `Listening · 0:${String(recordingSecs).padStart(2, "0")} · Tap Send when done`}
                        </span>
                    </span>
                    {isListening && (
                        <button
                            type="button"
                            onClick={onStopVoice}
                            className="cursor-pointer rounded-full bg-[var(--status-err)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--accent-fg)]"
                        >
                            Send
                        </button>
                    )}
                </div>
            )}

            {/* Main Unified Composer Pill (div instead of form so iOS skips prev/next form-accessory navigation) */}
            <div
                onDragOver={(e) => {
                    if (!onUploadFiles) return;
                    e.preventDefault();
                    setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                    if (!onUploadFiles) return;
                    e.preventDefault();
                    setDragOver(false);
                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        onUploadFiles(e.dataTransfer.files);
                    }
                }}
                className={`mx-auto w-full max-w-3xl rounded-[24px] border bg-[var(--bg-surface)] shadow-[var(--shadow-sm)] transition-colors focus-within:border-[var(--accent)]/65 ${
                    dragOver
                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/20"
                        : taskMode
                          ? "border-[var(--accent)]/55"
                          : "border-[var(--border-subtle)]"
                }`}
            >
                {onUploadFiles && (
                    <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept="image/*,.pdf,.md,.txt,.json,.yaml,.yml,.toml,.log,.csv"
                        className="hidden"
                        onChange={(e) => {
                            if (e.target.files && e.target.files.length > 0) {
                                onUploadFiles(e.target.files);
                                e.target.value = "";
                            }
                        }}
                    />
                )}

                {/* Uploaded Photos / PDFs / Files Strip */}
                {(uploadedFiles.length > 0 || isUploadingFile) && (
                    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)]/60 px-3 pt-2.5 pb-2">
                        {uploadedFiles.map((f) => (
                            <div
                                key={f.upload_id}
                                className="group relative flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 py-1 pr-2 pl-1.5 shadow-2xs"
                            >
                                {f.kind === "image" ? (
                                    <img
                                        src={f.preview_url}
                                        alt={f.filename}
                                        className="h-9 w-9 shrink-0 rounded-lg object-cover"
                                    />
                                ) : (
                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <FileText className="h-4 w-4" />
                                    </span>
                                )}
                                <div className="min-w-0 max-w-[145px]">
                                    <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                        {f.filename}
                                    </div>
                                    <div className="font-mono text-[10px] uppercase tabular-nums text-[var(--text-muted)]">
                                        {f.kind} ·{" "}
                                        {f.byte_size >= 1_048_576
                                            ? `${(f.byte_size / 1_048_576).toFixed(1)}MB`
                                            : `${Math.max(1, Math.round(f.byte_size / 1024))}KB`}
                                    </div>
                                </div>
                                {onRemoveUpload && (
                                    <button
                                        type="button"
                                        onClick={() => onRemoveUpload(f.upload_id)}
                                        aria-label={`Remove ${f.filename}`}
                                        className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <X className="h-3 w-3" />
                                    </button>
                                )}
                            </div>
                        ))}
                        {isUploadingFile && (
                            <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-2 text-[11.5px] text-[var(--text-muted)]">
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                                <span>Uploading…</span>
                            </span>
                        )}
                    </div>
                )}

                {/* Attached Context Chips */}
                {hasAttachments && (
                    <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)]/60 px-3 pt-2 pb-1.5">
                        {attachedContext.map((chip) => (
                            <span
                                key={chip.id}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)]/50 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]"
                            >
                                {chip.kind === "runbook" ? (
                                    <BookOpen className="h-3 w-3 shrink-0" />
                                ) : (
                                    <Activity className="h-3 w-3 shrink-0" />
                                )}
                                <span className="max-w-[180px] truncate">{chip.label}</span>
                                <button
                                    type="button"
                                    onClick={() => onRemoveContext(chip.id)}
                                    aria-label={`Remove ${chip.label}`}
                                    className="cursor-pointer opacity-75 hover:opacity-100"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </span>
                        ))}
                        {pinnedModules.map((slug) => (
                            <button
                                key={slug}
                                type="button"
                                onClick={() => onTogglePinModule(slug)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)]/50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]"
                            >
                                <Pin className="h-2.5 w-2.5" />
                                <span>@{slug}</span>
                                <X className="h-3 w-3 opacity-75" />
                            </button>
                        ))}
                    </div>
                )}

                <div className="px-3.5 pt-2.5 pb-1">
                    <textarea
                        ref={textareaRef}
                        rows={1}
                        value={inputText}
                        enterKeyHint="send"
                        onChange={(e) => {
                            const val = e.target.value;
                            onChangeInput(val);
                            if (val.startsWith("/")) {
                                setHighlightIdx(0);
                            }
                            e.target.style.height = "auto";
                            e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`;
                        }}
                        onKeyDown={(e) => {
                            if (showSlashMenu && matchingCommands.length > 0) {
                                if (e.key === "ArrowDown") {
                                    e.preventDefault();
                                    setHighlightIdx((i) => (i + 1) % matchingCommands.length);
                                    return;
                                }
                                if (e.key === "ArrowUp") {
                                    e.preventDefault();
                                    setHighlightIdx(
                                        (i) => (i - 1 + matchingCommands.length) % matchingCommands.length,
                                    );
                                    return;
                                }
                                if (e.key === "Escape") {
                                    e.preventDefault();
                                    setSlashMenuForced(false);
                                    return;
                                }
                                if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    const chosen = matchingCommands[highlightIdx % matchingCommands.length];
                                    if (chosen) selectSlashCommand(chosen);
                                    return;
                                }
                            }
                            if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                onSubmit();
                            }
                        }}
                        onPaste={(e) => {
                            if (!onUploadFiles) return;
                            const items = Array.from(e.clipboardData?.files ?? []);
                            if (items.length > 0) {
                                e.preventDefault();
                                onUploadFiles(items);
                            }
                        }}
                        placeholder={
                            uploadedFiles.length > 0
                                ? "Add a note (e.g. “add this manual to the House Registry”)…"
                                : taskMode
                                  ? "Describe a multi-step task…"
                                  : "Message Sentinel…"
                        }
                        className="sentinel-bare-input max-h-36 min-h-[26px] w-full resize-none border-0 bg-transparent text-[16px] leading-[1.45] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none sm:max-h-40 sm:text-[14px]"
                    />
                </div>

                {/* Bottom Action Toolbar */}
                <div className="flex items-center justify-between gap-2 px-2.5 pt-0.5 pb-2">
                    <div className="flex items-center gap-0.5 sm:gap-1">
                        {onUploadFiles && (
                            <HapticTapButton
                                hapticStyle="light"
                                disabled={isUploadingFile}
                                onClick={() => fileInputRef.current?.click()}
                                title="Upload photo, PDF manual, or file (Camera / Photo Library / Files)"
                                ariaLabel="Upload photo or PDF"
                                className="inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-50"
                            >
                                <Paperclip className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                <span className="hidden sm:inline">Upload</span>
                            </HapticTapButton>
                        )}

                        <HapticTapButton
                            hapticStyle="light"
                            onClick={() => {
                                setSlashMenuForced(false);
                                setContextMenuOpen((v) => !v);
                            }}
                            title="Attach Runbook page, Telemetry, or Memory module"
                            ariaLabel="Attach context"
                            className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition active:scale-95 ${
                                contextMenuOpen
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            <span className="hidden sm:inline">Context</span>
                        </HapticTapButton>

                        <HapticTapButton
                            hapticStyle="light"
                            onClick={() => {
                                setContextMenuOpen(false);
                                setSlashMenuForced((v) => !v);
                            }}
                            title="Browse Agent Slash Commands (/)"
                            ariaLabel="Slash commands"
                            className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition active:scale-95 ${
                                showSlashMenu
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Slash className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                            <span className="hidden sm:inline">Commands</span>
                        </HapticTapButton>

                        <HapticTapButton
                            hapticStyle="medium"
                            onClick={onToggleTaskMode}
                            title="Autonomous multi-step Task Mode"
                            ariaLabel="Toggle Task Mode"
                            className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-semibold transition active:scale-95 ${
                                taskMode
                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <ListChecks className="h-3.5 w-3.5" />
                            <span>Task</span>
                        </HapticTapButton>

                        {onCycleFocusMode && (
                            <HapticTapButton
                                hapticStyle="light"
                                onClick={onCycleFocusMode}
                                title="Cycle turn focus: Default → @sre → @home → @concise"
                                ariaLabel="Cycle turn focus mode"
                                className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2.5 font-mono text-[11px] font-semibold transition active:scale-95 ${
                                    focusMode
                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <span>{focusMode ? `@${focusMode}` : "@focus"}</span>
                            </HapticTapButton>
                        )}
                    </div>

                    <div className="flex items-center gap-1">
                        {usageSlot}

                        {!paneControlsSlot && (
                            <span className="hidden items-center gap-1 text-[11px] text-[var(--text-muted)] md:inline-flex">
                                <Kbd size="xs">↵</Kbd>
                                <span>send</span>
                            </span>
                        )}

                        {speechSupported && (
                            <HapticTapButton
                                hapticStyle="medium"
                                disabled={isTranscribing}
                                onPointerDown={onVoicePointerDown}
                                onPointerUp={onVoicePointerUp}
                                onClick={onToggleVoice}
                                title="Voice input"
                                ariaLabel={isListening ? "Stop voice input" : "Voice input"}
                                className={`inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition active:scale-95 disabled:opacity-50 ${
                                    isListening
                                        ? "animate-pulse bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {isTranscribing ? (
                                    <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                                ) : isListening ? (
                                    <MicOff className="h-4 w-4" />
                                ) : (
                                    <Mic className="h-4 w-4" />
                                )}
                            </HapticTapButton>
                        )}

                        {isStreaming ? (
                            <HapticTapButton
                                hapticStyle="medium"
                                onClick={onStopStream}
                                ariaLabel="Stop response"
                                className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--status-err-bg)] text-[var(--status-err)] transition active:scale-95"
                            >
                                <Square className="h-3.5 w-3.5 fill-current" />
                            </HapticTapButton>
                        ) : (
                            <HapticTapButton
                                hapticStyle="medium"
                                disabled={!canSend}
                                onClick={() => onSubmit()}
                                ariaLabel="Send message"
                                className={`inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition active:scale-95 ${
                                    canSend
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs hover:brightness-110"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)] opacity-55"
                                }`}
                            >
                                <ArrowUp className="h-4 w-4" strokeWidth={2.4} />
                            </HapticTapButton>
                        )}
                    </div>
                </div>

                {/* Integrated Chat Pane Controls Strip (Model, Brain, Triage, Voice, Export) */}
                {paneControlsSlot && (
                    <div className="flex items-center justify-between gap-2 rounded-b-[23px] border-t border-[var(--border-subtle)]/45 bg-[var(--bg-canvas)]/35 px-3 py-1.5">
                        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                            {paneControlsSlot}
                        </div>
                        <span className="hidden shrink-0 items-center gap-1 pl-1 text-[10.5px] text-[var(--text-muted)] md:inline-flex">
                            <Kbd size="xs">↵</Kbd>
                            <span>send</span>
                        </span>
                    </div>
                )}
            </div>
        </div>
    );
}
