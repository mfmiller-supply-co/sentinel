import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    BookOpen,
    Brain,
    ChevronDown,
    ChevronRight,
    Database,
    ExternalLink,
    FileText,
    House,
    Layers,
    Loader2,
    MessageSquare,
    RefreshCw,
    Search,
    Server,
    Sparkles,
    Terminal,
} from "lucide-react";
import { aiKnowledgeApi, type VectorSearchHit } from "../api/aiKnowledgeApi";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

const SOURCE_META: Record<string, { label: string; icon: typeof BookOpen }> = {
    infra: { label: "Infrastructure", icon: Server },
    runbook: { label: "Runbook", icon: BookOpen },
    chat: { label: "Past Chats", icon: MessageSquare },
    memory: { label: "Memories", icon: Brain },
    module: { label: "Modules", icon: Sparkles },
    asset: { label: "House Assets", icon: House },
    manual: { label: "PDF Manuals", icon: FileText },
    uptime: { label: "Uptime", icon: Activity },
};

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
    if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(2)} MB`;
    return `${(bytes / 1024).toFixed(1)} KB`;
}

export function AssistantKnowledgePanel() {
    const qc = useQueryClient();
    const [searchInput, setSearchInput] = useState("");
    const [activeQuery, setActiveQuery] = useState("");
    const [sourceFilter, setSourceFilter] = useState<string>("");
    const [showPromptInspector, setShowPromptInspector] = useState(false);
    const [expandedSectionId, setExpandedSectionId] = useState<string | null>("identity_and_voice");

    const { data: stats, isLoading: statsLoading } = useQuery({
        queryKey: ["ai-knowledge-stats"],
        queryFn: () => aiKnowledgeApi.getStats(),
        staleTime: 10_000,
    });

    const { data: searchRes, isFetching: searching } = useQuery({
        queryKey: ["ai-knowledge-search", activeQuery, sourceFilter],
        queryFn: () =>
            aiKnowledgeApi.search(activeQuery, {
                limit: 8,
                sources: sourceFilter ? [sourceFilter] : undefined,
            }),
        enabled: activeQuery.trim().length > 0,
        staleTime: 15_000,
    });

    const { data: promptPreview, isFetching: promptLoading } = useQuery({
        queryKey: ["ai-prompt-preview", activeQuery],
        queryFn: () => aiKnowledgeApi.getPromptPreview(activeQuery || undefined),
        enabled: showPromptInspector,
        staleTime: 15_000,
    });

    const reindexMut = useMutation({
        mutationFn: (force: boolean) => aiKnowledgeApi.reindex(force),
        onSuccess: (rep) => {
            void qc.invalidateQueries({ queryKey: ["ai-knowledge-stats"] });
            void qc.invalidateQueries({ queryKey: ["ai-prompt-preview"] });
            if (activeQuery) {
                void qc.invalidateQueries({ queryKey: ["ai-knowledge-search"] });
            }
            toast.ok(
                `Indexed ${rep.stats.total_chunks} vectors (${rep.embedded_new_or_updated} updated · ${rep.duration_ms}ms)`,
            );
        },
        onError: () => toast.err("Vector reindex failed"),
    });

    const handleSearchSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        setActiveQuery(searchInput.trim());
    };

    const hits: VectorSearchHit[] = searchRes?.hits ?? [];
    const bySource = stats?.by_source ?? {};

    return (
        <div className="space-y-4">
            {/* Vector DB Overview Card */}
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <Database className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                                SQLite Hybrid Vector Store
                            </span>
                            {stats?.dominant_embedder && (
                                <Badge tone="neutral">
                                    {stats.dominant_embedder} · {stats.embedding_dim}d
                                </Badge>
                            )}
                        </div>
                        <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                            Auto-indexes Runbook sections, past chats, memories, house assets, PDF manuals
                            &amp; uptime with Cosine + BM25 Reciprocal Rank Fusion.
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={reindexMut.isPending}
                            onClick={() => reindexMut.mutate(false)}
                        >
                            {reindexMut.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                            )}
                            <span>Sync</span>
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={reindexMut.isPending}
                            onClick={() => reindexMut.mutate(true)}
                            title="Re-embed all chunks using the active model provider"
                        >
                            <span>Force Rebuild</span>
                        </Button>
                    </div>
                </div>

                {/* Metric Summary Row */}
                <div className="mt-3 grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2.5 py-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Vectors
                        </div>
                        <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-[var(--text-primary)]">
                            {statsLoading ? "…" : (stats?.total_chunks ?? 0)}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2.5 py-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Dimensions
                        </div>
                        <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-[var(--text-primary)]">
                            {statsLoading ? "…" : (stats?.embedding_dim ?? 0)}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2.5 py-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Index Size
                        </div>
                        <div className="mt-0.5 font-mono text-[15px] font-bold tabular-nums text-[var(--text-primary)]">
                            {statsLoading ? "…" : formatBytes(stats?.total_vector_bytes ?? 0)}
                        </div>
                    </div>
                </div>

                {/* Breakdown Pills by Source */}
                <div className="mt-3 flex flex-wrap gap-1.5">
                    {Object.entries(SOURCE_META).map(([key, meta]) => {
                        const Icon = meta.icon;
                        const count = bySource[key] ?? 0;
                        const selected = sourceFilter === key;
                        return (
                            <button
                                key={key}
                                type="button"
                                onClick={() => setSourceFilter(selected ? "" : key)}
                                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                                    selected
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]/50"
                                }`}
                            >
                                <Icon className="h-3 w-3" />
                                <span>{meta.label}</span>
                                <span className="font-mono text-[10px] tabular-nums opacity-80">{count}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Live Hybrid Semantic Search Tester */}
            <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Search className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Test Semantic Recall</span>
                    </span>
                    {sourceFilter && (
                        <button
                            type="button"
                            onClick={() => setSourceFilter("")}
                            className="cursor-pointer text-[11px] font-medium text-[var(--accent)] hover:underline"
                        >
                            Clear filter ({SOURCE_META[sourceFilter]?.label ?? sourceFilter})
                        </button>
                    )}
                </div>
                <form onSubmit={handleSearchSubmit} className="flex gap-2">
                    <input
                        type="text"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Ask anything: e.g. camera VLAN isolation, backup schedule, furnace filter…"
                        className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <Button size="sm" type="submit" disabled={!searchInput.trim() || searching}>
                        {searching ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <Search className="h-3.5 w-3.5" />
                        )}
                        <span>Search</span>
                    </Button>
                </form>

                {activeQuery && !searching && hits.length === 0 && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-[12px] text-[var(--text-muted)]">
                        No strong matches for “{activeQuery}”. Try running Sync first or broadening the query.
                    </div>
                )}

                {hits.length > 0 && (
                    <div className="space-y-2">
                        {hits.map((h) => {
                            const meta = SOURCE_META[h.source_kind] ?? {
                                label: h.source_kind,
                                icon: FileText,
                            };
                            const Icon = meta.icon;
                            return (
                                <div
                                    key={h.id}
                                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
                                >
                                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                                        <div className="flex min-w-0 items-center gap-1.5">
                                            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                                                <Icon className="h-2.5 w-2.5 text-[var(--accent)]" />
                                                {meta.label}
                                            </span>
                                            <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                                {h.title}
                                            </span>
                                            {h.section && (
                                                <span className="truncate text-[11px] text-[var(--text-muted)]">
                                                    › {h.section}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <span className="font-mono text-[10.5px] font-semibold tabular-nums text-[var(--status-ok)]">
                                                {h.relevance_pct}%
                                            </span>
                                            {h.route && (
                                                <Link
                                                    to={h.route}
                                                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                                                >
                                                    <span>Open</span>
                                                    <ExternalLink className="h-2.5 w-2.5" />
                                                </Link>
                                            )}
                                        </div>
                                    </div>
                                    <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                        {h.snippet}
                                    </p>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* Layered System Instruction Inspector */}
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55">
                <button
                    type="button"
                    onClick={() => setShowPromptInspector((v) => !v)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-3 text-left"
                >
                    <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Layers className="h-4 w-4 text-[var(--accent)]" />
                        <span>Layered System Instruction Inspector</span>
                    </span>
                    <span className="inline-flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                        {promptPreview && (
                            <span className="font-mono tabular-nums">
                                ~{promptPreview.total_tokens} tok · {promptPreview.sections.length} layers
                            </span>
                        )}
                        {showPromptInspector ? (
                            <ChevronDown className="h-4 w-4" />
                        ) : (
                            <ChevronRight className="h-4 w-4" />
                        )}
                    </span>
                </button>

                {showPromptInspector && (
                    <div className="space-y-2 border-t border-[var(--border-subtle)] p-3">
                        {promptLoading ? (
                            <div className="flex items-center gap-2 py-3 text-[12px] text-[var(--text-muted)]">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>Assembling live system instruction layers…</span>
                            </div>
                        ) : promptPreview ? (
                            <>
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                                    <span className="inline-flex items-center gap-1.5">
                                        <Terminal className="h-3.5 w-3.5" />
                                        Active runtime:{" "}
                                        <strong className="text-[var(--text-primary)]">
                                            {promptPreview.provider} / {promptPreview.model}
                                        </strong>
                                    </span>
                                    <span className="font-mono tabular-nums">
                                        Total ~{promptPreview.total_tokens} tokens
                                    </span>
                                </div>
                                <div className="space-y-1.5">
                                    {promptPreview.sections.map((sec) => {
                                        const isOpen = expandedSectionId === sec.id;
                                        return (
                                            <div
                                                key={sec.id}
                                                className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setExpandedSectionId(isOpen ? null : sec.id)
                                                    }
                                                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]/60"
                                                >
                                                    <span className="inline-flex items-center gap-1.5">
                                                        {isOpen ? (
                                                            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                                        ) : (
                                                            <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                                        )}
                                                        <span>{sec.label}</span>
                                                    </span>
                                                    <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                        ~{sec.token_estimate} tok
                                                    </span>
                                                </button>
                                                {isOpen && (
                                                    <pre className="max-h-60 overflow-auto border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                                                        {sec.content}
                                                    </pre>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </>
                        ) : null}
                    </div>
                )}
            </div>
        </div>
    );
}
