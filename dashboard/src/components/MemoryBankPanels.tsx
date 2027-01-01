import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Archive,
    ArchiveRestore,
    BookMarked,
    Check,
    Copy,
    ExternalLink,
    Link2,
    Loader2,
    Moon,
    Pin,
    PinOff,
    RefreshCw,
    Search,
    Sparkles,
    X,
} from "lucide-react";
import { memoryBankApi, memoryBankKeys, type MemoryBankListParams } from "../api/memoryBankApi";
import type { MemoryKind, MemoryNoteSummary, TrustTier } from "../api/typesDomain";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { AgentMarkdownMessage } from "./AgentMarkdownMessage";
import { Badge, Button } from "./ui";

const STATUS_FILTERS: ReadonlyArray<{ id: "all_active" | "active" | "pinned"; label: string }> = [
    { id: "all_active", label: "All Active" },
    { id: "active", label: "Active" },
    { id: "pinned", label: "Pinned" },
];

const KIND_FILTERS: ReadonlyArray<{ id: "all" | MemoryKind; label: string }> = [
    { id: "all", label: "All" },
    { id: "fact", label: "Facts" },
    { id: "entity", label: "Entities" },
    { id: "procedure", label: "Procedures" },
    { id: "episode", label: "Episodes" },
    { id: "pointer", label: "Pointers" },
];

function kindBadgeTone(kind: MemoryKind): "accent" | "info" | "ok" | "warn" | "neutral" {
    switch (kind) {
        case "fact":
            return "accent";
        case "entity":
            return "info";
        case "procedure":
            return "ok";
        case "pointer":
            return "warn";
        case "episode":
        default:
            return "neutral";
    }
}

function trustBadgeTone(tier: TrustTier): "ok" | "info" | "warn" | "neutral" {
    switch (tier) {
        case "authoritative":
            return "ok";
        case "verified":
            return "info";
        case "agent_draft":
        case "unverified":
            return "warn";
        case "observed":
        default:
            return "neutral";
    }
}

function formatShortTimestamp(iso: string | null | undefined): string {
    if (!iso) return "—";
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    return new Date(ms).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}

function resolvePointerFallbackRoute(pointerUri: string | null | undefined): string | null {
    const trimmed = pointerUri?.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("pointer://house/asset/")) {
        const assetId = trimmed.slice("pointer://house/asset/".length).replace(/^\/+|\/+$/g, "");
        return assetId ? `/house/assets/${encodeURIComponent(assetId)}` : "/house";
    }
    if (trimmed.startsWith("pointer://telemetry/")) {
        return "/telemetry";
    }
    if (trimmed.startsWith("pointer://runbook/")) {
        const slug = trimmed.slice("pointer://runbook/".length).replace(/^\/+|\/+$/g, "");
        return slug ? `/runbook/${encodeURIComponent(slug)}` : "/runbook";
    }
    return null;
}

function ActiveNoteCard({
    note,
    onTogglePin,
    pinPending,
}: {
    note: MemoryNoteSummary;
    onTogglePin: (note: MemoryNoteSummary) => void;
    pinPending: boolean;
}) {
    const [detailOpen, setDetailOpen] = useState(false);
    const [copiedPointer, setCopiedPointer] = useState(false);

    const { data: detail, isFetching: detailLoading } = useQuery({
        queryKey: memoryBankKeys.memory(note.id),
        queryFn: () => memoryBankApi.getMemory(note.id),
        enabled: detailOpen,
        staleTime: 15_000,
    });

    const saliencePct = Math.round(Math.max(0, Math.min(1, note.salience)) * 100);
    const isPinned = note.pinned || note.status === "pinned";
    const pointerRoute =
        detail?.resolved_pointer?.resolved_route ?? resolvePointerFallbackRoute(note.pointer_uri);

    const handleCopyPointer = () => {
        if (!note.pointer_uri || typeof navigator === "undefined" || !navigator.clipboard) return;
        void navigator.clipboard.writeText(note.pointer_uri).then(() => {
            setCopiedPointer(true);
            toast.ok("Copied smart pointer URI");
            window.setTimeout(() => setCopiedPointer(false), 1500);
        });
    };

    return (
        <article
            data-testid={`memory-bank-note-${note.id}`}
            className="min-w-0 space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5"
        >
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={kindBadgeTone(note.kind)}>{note.kind}</Badge>
                        <Badge tone={trustBadgeTone(note.trust_tier)}>{note.trust_tier}</Badge>
                        {isPinned && <Badge tone="accent">Pinned</Badge>}
                        {note.authoritative && <Badge tone="ok">Authoritative</Badge>}
                    </div>
                    <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {note.title}
                    </h3>
                </div>

                <button
                    type="button"
                    disabled={pinPending}
                    onClick={() => onTogglePin(note)}
                    aria-label={isPinned ? `Unpin ${note.title}` : `Pin ${note.title}`}
                    className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-xl border px-2.5 text-[11.5px] font-semibold transition active:scale-95 disabled:opacity-50 ${
                        isPinned
                            ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
                    }`}
                >
                    {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                    <span>{isPinned ? "Unpin" : "Pin"}</span>
                </button>
            </div>

            {note.pointer_uri && (
                <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl border border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)]/45 px-2.5 py-1.5 text-[11.5px]">
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[var(--text-primary)]">
                        <Link2
                            className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]"
                            aria-hidden="true"
                        />
                        <span className="truncate">{note.pointer_uri}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                        <button
                            type="button"
                            onClick={handleCopyPointer}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            {copiedPointer ? (
                                <Check className="h-3 w-3 text-[var(--status-ok)]" />
                            ) : (
                                <Copy className="h-3 w-3" />
                            )}
                            <span>{copiedPointer ? "Copied" : "Copy"}</span>
                        </button>
                        {pointerRoute && (
                            <Link
                                to={pointerRoute}
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent)]"
                            >
                                <span>Open</span>
                                <ExternalLink className="h-2.5 w-2.5" />
                            </Link>
                        )}
                    </div>
                </div>
            )}

            <p className="line-clamp-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                {note.body_preview || "No body preview available."}
            </p>

            {/* Salience bar + metadata */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-[var(--text-muted)]">
                <div className="flex min-w-[140px] flex-1 items-center gap-2">
                    <span className="shrink-0 font-medium">Salience</span>
                    <div className="h-1.5 max-w-[120px] flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                        <div
                            className="h-full rounded-full bg-[var(--accent)] transition-all"
                            style={{ width: `${saliencePct}%` }}
                        />
                    </div>
                    <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        {saliencePct}%
                    </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums">
                    <span>{note.access_count} recalls</span>
                    <span className="max-w-[180px] truncate">{note.rel_path}</span>
                </div>
            </div>

            {note.tags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                    {note.tags.slice(0, 6).map((tag) => (
                        <span
                            key={tag}
                            className="rounded-md border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]"
                        >
                            #{tag}
                        </span>
                    ))}
                </div>
            )}

            <details
                open={detailOpen}
                onToggle={(e) => setDetailOpen(e.currentTarget.open)}
                className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 px-2.5 py-1.5 text-[11.5px]"
            >
                <summary className="cursor-pointer font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                    {detailOpen ? "Hide note detail" : "Inspect full note & links"}
                </summary>
                <div className="mt-2 space-y-2 border-t border-[var(--border-subtle)]/60 pt-2">
                    {detailLoading ? (
                        <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Loading note…</span>
                        </div>
                    ) : detail ? (
                        <>
                            <div className="whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--text-primary)]">
                                {detail.body}
                            </div>
                            {detail.resolved_pointer?.resolved_summary && (
                                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                                    <span className="font-semibold text-[var(--accent)]">Resolved: </span>
                                    {detail.resolved_pointer.resolved_summary}
                                </div>
                            )}
                            {detail.links.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                    {detail.links.map((lk, idx) => (
                                        <span
                                            key={`${lk.target}-${idx}`}
                                            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                                        >
                                            {lk.rel ?? "mentions"} → {lk.target}
                                        </span>
                                    ))}
                                </div>
                            )}
                        </>
                    ) : null}
                </div>
            </details>
        </article>
    );
}

export function MemoryBankActivePanel() {
    const qc = useQueryClient();
    const [statusFilter, setStatusFilter] = useState<"all_active" | "active" | "pinned">("all_active");
    const [kindFilter, setKindFilter] = useState<"all" | MemoryKind>("all");
    const [searchDraft, setSearchDraft] = useState("");
    const [searchQuery, setSearchQuery] = useState("");

    const activeParams: MemoryBankListParams = {
        status: "active",
        kind: kindFilter,
        q: searchQuery || undefined,
        limit: 80,
    };
    const pinnedParams: MemoryBankListParams = {
        status: "pinned",
        kind: kindFilter,
        q: searchQuery || undefined,
        limit: 80,
    };

    const { data: health } = useQuery({
        queryKey: memoryBankKeys.health(),
        queryFn: () => memoryBankApi.getHealth(),
        staleTime: 10_000,
    });

    const activeQuery = useQuery({
        queryKey: memoryBankKeys.memories(activeParams),
        queryFn: () => memoryBankApi.listMemories(activeParams),
        enabled: statusFilter === "all_active" || statusFilter === "active",
        staleTime: 10_000,
    });

    const pinnedQuery = useQuery({
        queryKey: memoryBankKeys.memories(pinnedParams),
        queryFn: () => memoryBankApi.listMemories(pinnedParams),
        enabled: statusFilter === "all_active" || statusFilter === "pinned",
        staleTime: 10_000,
    });

    const pinMut = useMutation({
        mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => memoryBankApi.pinMemory(id, pinned),
        onSuccess: (updated) => {
            hapticTap("light");
            void qc.invalidateQueries({ queryKey: memoryBankKeys.all });
            toast.ok(updated.pinned ? `Pinned "${updated.title}"` : `Unpinned "${updated.title}"`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not update pin"),
    });

    const mergedById = new Map<string, MemoryNoteSummary>();
    if (statusFilter !== "active") {
        for (const n of pinnedQuery.data?.memories ?? []) {
            if (n.status === "active" || n.status === "pinned") {
                mergedById.set(n.id, n);
            }
        }
    }
    if (statusFilter !== "pinned") {
        for (const n of activeQuery.data?.memories ?? []) {
            if (n.status === "active" || n.status === "pinned") {
                if (!mergedById.has(n.id)) {
                    mergedById.set(n.id, n);
                }
            }
        }
    }
    const notes = Array.from(mergedById.values())
        .filter((n) => (statusFilter === "all_active" ? true : n.status === statusFilter))
        .sort((a, b) => {
            const aPinned = a.pinned || a.status === "pinned" ? 1 : 0;
            const bPinned = b.pinned || b.status === "pinned" ? 1 : 0;
            if (bPinned !== aPinned) return bPinned - aPinned;
            if (b.salience !== a.salience) return b.salience - a.salience;
            return a.title.localeCompare(b.title);
        });

    const isLoading =
        (statusFilter !== "pinned" && activeQuery.isLoading) ||
        (statusFilter !== "active" && pinnedQuery.isLoading);

    return (
        <div className="space-y-3.5" data-testid="memory-bank-active-panel">
            {/* Compact Status Summary */}
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <BookMarked className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                        <span>Active Notes &amp; Smart Pointers</span>
                    </span>
                    {health && <Badge tone={health.fallback_active ? "warn" : "info"}>{health.mode}</Badge>}
                </div>
                <div className="mt-2.5 grid grid-cols-4 gap-1.5 text-center">
                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2 py-1.5">
                        <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                            Active
                        </div>
                        <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                            {health?.active_count ?? notes.length}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2 py-1.5">
                        <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                            Pinned
                        </div>
                        <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--accent)]">
                            {health?.pinned_count ?? 0}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2 py-1.5">
                        <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                            Archived
                        </div>
                        <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--text-secondary)]">
                            {health?.archived_count ?? 0}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2 py-1.5">
                        <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                            Edges
                        </div>
                        <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                            {health?.edge_count ?? 0}
                        </div>
                    </div>
                </div>
            </div>

            {/* Status & Kind Filter Pills & Search */}
            <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                    {STATUS_FILTERS.map((sf) => {
                        const active = statusFilter === sf.id;
                        return (
                            <button
                                key={sf.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setStatusFilter(sf.id)}
                                className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                                    active
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {sf.label}
                            </button>
                        );
                    })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                    {KIND_FILTERS.map((f) => {
                        const active = kindFilter === f.id;
                        return (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => setKindFilter(f.id)}
                                className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                                    active
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {f.label}
                            </button>
                        );
                    })}
                </div>

                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        setSearchQuery(searchDraft.trim());
                    }}
                    className="flex min-w-0 gap-2"
                >
                    <div className="relative min-w-0 flex-1">
                        <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                            type="search"
                            value={searchDraft}
                            onChange={(e) => {
                                setSearchDraft(e.target.value);
                                if (!e.target.value.trim()) setSearchQuery("");
                            }}
                            placeholder="Filter memory bank notes, tags, or pointer://…"
                            aria-label="Search memory bank notes"
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-8 pl-8.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        {searchDraft && (
                            <button
                                type="button"
                                aria-label="Clear memory search"
                                onClick={() => {
                                    setSearchDraft("");
                                    setSearchQuery("");
                                }}
                                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                    <Button size="sm" type="submit" variant="secondary">
                        Filter
                    </Button>
                </form>
            </div>

            {isLoading ? (
                <div className="flex items-center justify-center py-8 text-xs text-[var(--text-muted)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Loading Living Memory Bank…
                </div>
            ) : notes.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                    No active notes match the current filter.
                </div>
            ) : (
                <div className="space-y-2.5">
                    {notes.map((note) => (
                        <ActiveNoteCard
                            key={note.id}
                            note={note}
                            pinPending={pinMut.isPending}
                            onTogglePin={(n) =>
                                pinMut.mutate({ id: n.id, pinned: !(n.pinned || n.status === "pinned") })
                            }
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

export function MemoryBankArchivePanel() {
    const qc = useQueryClient();

    const { data: archiveRes, isLoading } = useQuery({
        queryKey: memoryBankKeys.archive(),
        queryFn: () => memoryBankApi.listArchive(),
        staleTime: 10_000,
    });

    const restoreMut = useMutation({
        mutationFn: (id: string) => memoryBankApi.restoreMemory(id, false),
        onSuccess: (restored) => {
            hapticTap("medium");
            void qc.invalidateQueries({ queryKey: memoryBankKeys.all });
            toast.ok(`Restored "${restored.title}" to active retrieval`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not restore note"),
    });

    const pinForeverMut = useMutation({
        mutationFn: (id: string) => memoryBankApi.pinMemory(id, true),
        onSuccess: (pinned) => {
            hapticTap("medium");
            void qc.invalidateQueries({ queryKey: memoryBankKeys.all });
            toast.ok(`Pinned "${pinned.title}" forever`);
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not pin note"),
    });

    const items = archiveRes?.items ?? [];

    return (
        <div className="space-y-3.5" data-testid="memory-bank-archive-panel">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Archive className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                        <span>Review Archive</span>
                    </span>
                    <Badge tone="neutral" className="tabular-nums">
                        {items.length} archived
                    </Badge>
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                    Archived notes are never deleted — they are moved to{" "}
                    <code className="font-mono">archive/YYYY-MM/</code> and excluded from Librarian recall
                    unless restored or pinned.
                </p>
            </div>

            {isLoading ? (
                <div className="flex items-center justify-center py-8 text-xs text-[var(--text-muted)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Loading archived notes…
                </div>
            ) : items.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                    Archive is empty. Notes decayed or superseded during nightly sleep cycles appear here for
                    review.
                </div>
            ) : (
                <div className="space-y-2.5">
                    {items.map((item) => (
                        <article
                            key={item.id}
                            data-testid={`archive-item-${item.id}`}
                            className="min-w-0 space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5"
                        >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <Badge tone={kindBadgeTone(item.kind)}>{item.kind}</Badge>
                                        <Badge tone="warn">{item.archive_reason || "archived"}</Badge>
                                    </div>
                                    <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                        {item.title}
                                    </h3>
                                </div>
                                <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                    {Math.round(item.salience * 100)}% salience
                                </span>
                            </div>

                            <p className="line-clamp-3 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                                {item.body_preview || "No body preview."}
                            </p>

                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                <span>Archived {formatShortTimestamp(item.archived_at)}</span>
                                <span className="max-w-[220px] truncate">{item.rel_path}</span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)]/50 pt-2.5">
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={restoreMut.isPending || pinForeverMut.isPending}
                                    onClick={() => restoreMut.mutate(item.id)}
                                >
                                    <ArchiveRestore className="h-3.5 w-3.5" />
                                    <span>Restore to Active</span>
                                </Button>
                                <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={restoreMut.isPending || pinForeverMut.isPending}
                                    onClick={() => pinForeverMut.mutate(item.id)}
                                >
                                    <Pin className="h-3.5 w-3.5" />
                                    <span>Pin Forever</span>
                                </Button>
                            </div>
                        </article>
                    ))}
                </div>
            )}
        </div>
    );
}

export function MemoryBankSleepDigestPanel() {
    const qc = useQueryClient();

    const { data: runsRes, isLoading } = useQuery({
        queryKey: memoryBankKeys.sleepCycles(),
        queryFn: () => memoryBankApi.listSleepCycles(14),
        staleTime: 10_000,
    });

    const sleepMut = useMutation({
        mutationFn: () => memoryBankApi.runSleepCycle(false),
        onSuccess: (report) => {
            hapticTap("medium");
            void qc.invalidateQueries({ queryKey: memoryBankKeys.all });
            toast.ok(
                `Sleep cycle complete: ${report.strengthened_count} strengthened · ${report.archived_count} archived`,
            );
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Sleep cycle failed"),
    });

    const reindexMut = useMutation({
        mutationFn: () => memoryBankApi.reindex(false),
        onSuccess: (rep) => {
            hapticTap("light");
            void qc.invalidateQueries({ queryKey: memoryBankKeys.all });
            toast.ok(
                `Reindexed ${rep.scanned_files} Markdown files (${rep.updated} updated, ${rep.inserted} added)`,
            );
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Reindex failed"),
    });

    const runs = runsRes?.runs ?? [];
    const latestRun = runs[0] ?? null;

    return (
        <div className="space-y-3.5" data-testid="memory-bank-sleep-panel">
            {/* Sleep Cycle Action Header */}
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                            <Moon className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                            <span>Nightly Sleep Digest</span>
                        </div>
                        <p className="text-[11.5px] text-[var(--text-muted)]">
                            Consolidates co-recall edges, applies adaptive salience decay, and safely archives
                            stale notes at 03:15 AM.
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={reindexMut.isPending || sleepMut.isPending}
                            onClick={() => reindexMut.mutate()}
                        >
                            {reindexMut.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                            )}
                            <span>Reindex</span>
                        </Button>
                        <Button
                            size="sm"
                            variant="primary"
                            disabled={sleepMut.isPending || reindexMut.isPending}
                            onClick={() => sleepMut.mutate()}
                        >
                            {sleepMut.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <Sparkles className="h-3.5 w-3.5" />
                            )}
                            <span>Run Sleep Cycle Now</span>
                        </Button>
                    </div>
                </div>

                {latestRun && (
                    <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                        <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-1.5">
                            <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                                Reviewed
                            </div>
                            <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                                {latestRun.reviewed_count}
                            </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-1.5">
                            <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                                Strengthened
                            </div>
                            <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--status-ok)]">
                                {latestRun.strengthened_count}
                            </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-1.5">
                            <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                                Decayed
                            </div>
                            <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--text-secondary)]">
                                {latestRun.decayed_count}
                            </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-1.5">
                            <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                                Archived
                            </div>
                            <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--status-warn)]">
                                {latestRun.archived_count}
                            </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-2.5 py-1.5">
                            <div className="text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                                Edges
                            </div>
                            <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--accent)]">
                                {latestRun.edges_reinforced}
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {isLoading ? (
                <div className="flex items-center justify-center py-8 text-xs text-[var(--text-muted)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Loading sleep-cycle digests…
                </div>
            ) : runs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                    No sleep-cycle digests recorded yet. Tap <strong>Run Sleep Cycle Now</strong> to generate
                    today&apos;s digest.
                </div>
            ) : (
                <div className="space-y-2.5">
                    {runs.map((run, idx) => (
                        <details
                            key={run.id}
                            open={idx === 0}
                            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3"
                        >
                            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                                <span className="inline-flex items-center gap-2">
                                    <span className="font-mono tabular-nums">{run.run_date}</span>
                                    <Badge tone={run.trigger_source === "manual" ? "accent" : "info"}>
                                        {run.trigger_source}
                                    </Badge>
                                </span>
                                <span className="font-mono text-[11px] font-normal tabular-nums text-[var(--text-muted)]">
                                    +{run.strengthened_count} strong · {run.archived_count} archived ·{" "}
                                    {run.digest_rel_path}
                                </span>
                            </summary>
                            <div className="mt-3 border-t border-[var(--border-subtle)]/60 pt-3">
                                <AgentMarkdownMessage text={run.summary_markdown} compact />
                            </div>
                        </details>
                    ))}
                </div>
            )}
        </div>
    );
}
