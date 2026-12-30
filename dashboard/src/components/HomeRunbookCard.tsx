import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, BookOpen, ChevronRight, FileText, Search, Sparkles } from "lucide-react";
import { runbookApi } from "../api/runbookApi";
import { getCategoryColorVar } from "./RunbookTags";

export interface HomeRunbookCardProps {
    onAuditWithAi?: (prompt: string) => void;
}

function formatShortDate(iso: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
    if (!m) return iso;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/**
 * Clean Infrastructure Runbook bento widget for Home.
 * Surfaces live NAS-backed Markdown docs, instant search filter, direct 1-click page links,
 * and a 1-click "Audit with AI" trigger to cross-check docs against live telemetry/network state.
 */
export function HomeRunbookCard({ onAuditWithAi }: HomeRunbookCardProps) {
    const [query, setQuery] = useState("");

    const { data, isLoading } = useQuery({
        queryKey: ["runbook-pages", "home-widget"],
        queryFn: () => runbookApi.listPages(),
        staleTime: 60_000,
        retry: false,
    });

    const pages = useMemo(() => data?.pages ?? [], [data?.pages]);

    const visiblePages = useMemo(() => {
        const q = query.trim().toLowerCase();
        const filtered = q
            ? pages.filter(
                  (p) =>
                      p.title.toLowerCase().includes(q) ||
                      p.category.toLowerCase().includes(q) ||
                      p.summary.toLowerCase().includes(q) ||
                      p.tags.some((t) => t.toLowerCase().includes(q)),
              )
            : [...pages].sort((a, b) => {
                  if (a.is_home && !b.is_home) return -1;
                  if (!a.is_home && b.is_home) return 1;
                  const cmp = b.updated.localeCompare(a.updated);
                  if (cmp !== 0) return cmp;
                  return a.order - b.order;
              });
        return filtered.slice(0, 6);
    }, [pages, query]);

    if (isLoading && !data) {
        return null;
    }

    if (data && !data.available) {
        return (
            <section className="sentinel-surface-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--status-warn)]/35 px-4 py-3">
                <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)]">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-warn)]" />
                    <span className="font-semibold text-[var(--text-primary)]">Infrastructure Runbook</span>
                    <span className="text-[var(--text-muted)]">· NAS folder temporarily unreachable</span>
                </div>
                <Link
                    to="/runbook"
                    className="text-[12px] font-semibold text-[var(--accent)] hover:underline"
                >
                    Open Runbook →
                </Link>
            </section>
        );
    }

    if (pages.length === 0) {
        return null;
    }

    return (
        <section
            aria-label="Infrastructure Runbook"
            className="sentinel-surface-card space-y-3 rounded-2xl p-4"
        >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex min-w-0 items-center gap-2">
                    <Link
                        to="/runbook"
                        className="inline-flex items-center gap-2 text-[12.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                    >
                        <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Infrastructure Runbook</span>
                    </Link>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--text-muted)]">
                        {pages.length} docs
                    </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex items-center">
                        <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <input
                            type="search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Filter docs…"
                            aria-label="Filter Runbook docs"
                            className="h-7 w-36 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 pr-2.5 pl-8 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition focus:w-48 focus:border-[var(--accent)]/60 focus:outline-none"
                        />
                    </div>

                    {onAuditWithAi && (
                        <button
                            type="button"
                            onClick={() =>
                                onAuditWithAi(
                                    "Audit my Infrastructure Runbook against live Prometheus Telemetry and network status. Flag any outdated numbers, IPs, or configs and propose updates for any outdated pages.",
                                )
                            }
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)]/60 px-2.5 text-[11.5px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] active:scale-95"
                        >
                            <Sparkles className="h-3 w-3" />
                            <span>Audit with AI</span>
                        </button>
                    )}

                    <Link
                        to="/runbook"
                        className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-[var(--accent)] hover:underline"
                    >
                        <span>Open</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                    </Link>
                </div>
            </div>

            {visiblePages.length === 0 ? (
                <p className="py-2 text-[12px] text-[var(--text-muted)]">No Runbook pages match “{query}”.</p>
            ) : (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2.5">
                    {visiblePages.map((p) => {
                        const catColor = getCategoryColorVar(p.category);
                        return (
                            <Link
                                key={p.slug}
                                to="/runbook/$slug"
                                params={{ slug: p.slug }}
                                className="group flex min-w-0 flex-col justify-between gap-1.5 rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-canvas)]/55 px-3 py-2.5 transition hover:border-[var(--accent)]/55 hover:bg-[var(--bg-canvas)]"
                            >
                                <div className="space-y-1">
                                    <div className="flex items-center justify-between gap-2">
                                        <span
                                            className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.06em]"
                                            style={{ color: catColor }}
                                        >
                                            <FileText className="h-2.5 w-2.5 shrink-0" />
                                            <span className="truncate">{p.category}</span>
                                        </span>
                                        {p.updated && (
                                            <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                                {formatShortDate(p.updated)}
                                            </span>
                                        )}
                                    </div>
                                    <div className="truncate text-[13px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                        {p.title}
                                    </div>
                                    {p.summary && (
                                        <p className="line-clamp-2 text-[11.5px] leading-snug text-[var(--text-muted)]">
                                            {p.summary}
                                        </p>
                                    )}
                                </div>
                            </Link>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
