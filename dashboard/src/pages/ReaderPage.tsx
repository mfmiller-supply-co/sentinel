import { useDeferredValue, useRef, useState } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
    ArrowLeft,
    Bookmark,
    CheckCheck,
    Download,
    ExternalLink,
    Plus,
    RefreshCw,
    Rss,
    Search,
    Trash2,
    Upload,
} from "lucide-react";
import { api, sentinelQueries, type FeedArticle } from "../api/client";
import { Badge, Button, EmptyState, ModalDialog, PageHeader } from "../components/ui";

type SmartFilter = "unread" | "all" | "saved";

export function ReaderPage() {
    const queryClient = useQueryClient();
    const [smartFilter, setSmartFilter] = useState<SmartFilter>("unread");
    const [selectedFeedId, setSelectedFeedId] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const deferredSearch = useDeferredValue(search);
    const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
    const [mobileReading, setMobileReading] = useState(false);
    const [addOpen, setAddOpen] = useState(false);
    const [opmlOpen, setOpmlOpen] = useState(false);
    const [feedUrl, setFeedUrl] = useState("");
    const [feedCategory, setFeedCategory] = useState("Tech");
    const [opmlXml, setOpmlXml] = useState("");
    const [notice, setNotice] = useState<string | null>(null);

    const listScrollRef = useRef<HTMLDivElement>(null);

    const { data: feeds = [] } = useQuery(sentinelQueries.feeds());
    const articleParams = {
        feed_id: selectedFeedId,
        unread_only: smartFilter === "unread",
        saved_only: smartFilter === "saved",
        q: deferredSearch.trim() || undefined,
        limit: 200,
    };
    const { data: articles = [], isLoading } = useQuery(sentinelQueries.feedArticles(articleParams));

    const selectedIndex = articles.findIndex((a) => a.id === selectedArticleId);
    const activeArticle: FeedArticle | null =
        (selectedIndex >= 0 ? articles[selectedIndex] : articles[0]) ?? null;

    const subscribeMut = useMutation({
        mutationFn: () =>
            api.subscribeFeed({
                url: feedUrl.trim(),
                category: feedCategory.trim() || null,
            }),
        onSuccess: (sub) => {
            setAddOpen(false);
            setFeedUrl("");
            setNotice(`Subscribed to ${sub.title}`);
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
            void queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
        },
        onError: (err) => setNotice(err instanceof Error ? err.message : "Failed to subscribe"),
    });

    const refreshAllMut = useMutation({
        mutationFn: api.refreshAllFeeds,
        onSuccess: (res) => {
            setNotice(`Refreshed feeds (${res.inserted} new articles)`);
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
            void queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
        },
    });

    const markAllReadMut = useMutation({
        mutationFn: () => api.markAllFeedsRead(selectedFeedId),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
            void queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
        },
    });

    const deleteFeedMut = useMutation({
        mutationFn: api.deleteFeed,
        onSuccess: () => {
            setSelectedFeedId(null);
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
            void queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
        },
    });

    const markArticleMut = useMutation({
        mutationFn: ({ id, patch }: { id: string; patch: { is_read?: boolean; is_saved?: boolean } }) =>
            api.markArticleState(id, patch),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
            void queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
        },
    });

    const importOpmlMut = useMutation({
        mutationFn: () => api.importOpml(opmlXml),
        onSuccess: (res) => {
            setOpmlOpen(false);
            setOpmlXml("");
            setNotice(`Imported ${res.imported_feeds} feeds from OPML.`);
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
        },
        onError: (err) => setNotice(err instanceof Error ? err.message : "OPML import failed"),
    });

    const selectArticle = (article: FeedArticle) => {
        setSelectedArticleId(article.id);
        setMobileReading(true);
        if (!article.is_read) {
            markArticleMut.mutate({ id: article.id, patch: { is_read: true } });
        }
    };

    // Keyboard-first RSS Reader navigation via @tanstack/react-hotkeys
    useHotkey(
        "J",
        () => {
            if (articles.length === 0) return;
            const nextIdx = Math.min(articles.length - 1, Math.max(0, selectedIndex + 1));
            const next = articles[nextIdx];
            if (next) selectArticle(next);
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "K",
        () => {
            if (articles.length === 0) return;
            const prevIdx = Math.max(0, (selectedIndex < 0 ? 1 : selectedIndex) - 1);
            const prev = articles[prevIdx];
            if (prev) selectArticle(prev);
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "M",
        () => {
            if (activeArticle) {
                markArticleMut.mutate({
                    id: activeArticle.id,
                    patch: { is_read: !activeArticle.is_read },
                });
            }
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "S",
        () => {
            if (activeArticle) {
                markArticleMut.mutate({
                    id: activeArticle.id,
                    patch: { is_saved: !activeArticle.is_saved },
                });
            }
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "O",
        () => {
            if (activeArticle?.url) {
                window.open(activeArticle.url, "_blank", "noopener,noreferrer");
            }
        },
        { ignoreInputs: true },
    );

    const virtualizer = useVirtualizer({
        count: articles.length,
        getScrollElement: () => listScrollRef.current,
        estimateSize: () => 82,
        overscan: 6,
    });

    const totalUnread = feeds.reduce((sum, f) => sum + f.unread_count, 0);

    return (
        <div className="mx-auto flex max-w-[1600px] flex-col gap-4">
            <PageHeader
                title="RSS & Atom Reader"
                description="Native Rust feed aggregator with SSRF-guarded sync, sanitized HTML reader, OPML portability, and keyboard navigation (J / K / M / S / O)."
                actions={
                    <>
                        <Button size="sm" onClick={() => setOpmlOpen(true)}>
                            <Upload className="h-3.5 w-3.5" /> Import OPML
                        </Button>
                        <a
                            href="/api/v1/feeds/opml"
                            download="sentinel-feeds.opml"
                            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            <Download className="h-3.5 w-3.5" /> Export OPML
                        </a>
                        <Button
                            size="sm"
                            disabled={refreshAllMut.isPending}
                            onClick={() => refreshAllMut.mutate()}
                        >
                            <RefreshCw
                                className={`h-3.5 w-3.5 ${refreshAllMut.isPending ? "animate-spin" : ""}`}
                            />
                            Refresh All
                        </Button>
                        <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>
                            <Plus className="h-3.5 w-3.5" /> Subscribe Feed
                        </Button>
                    </>
                }
            />

            {notice && (
                <div className="rounded-[var(--radius-sm)] bg-[var(--accent-soft)] px-3.5 py-2 text-xs text-[var(--accent)]">
                    {notice}
                </div>
            )}

            {/* Mobile filter & subscription strip */}
            {!mobileReading && (
                <div className="space-y-2 lg:hidden">
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
                        {(
                            [
                                { id: "unread", label: `Unread (${totalUnread})` },
                                { id: "all", label: "All" },
                                { id: "saved", label: "Saved" },
                            ] as Array<{ id: SmartFilter; label: string }>
                        ).map((f) => (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => {
                                    setSmartFilter(f.id);
                                    setSelectedFeedId(null);
                                }}
                                className={`min-h-[38px] shrink-0 cursor-pointer rounded-full px-3.5 text-[13.5px] font-medium transition-colors ${
                                    smartFilter === f.id && selectedFeedId === null
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                }`}
                            >
                                {f.label}
                            </button>
                        ))}
                        {feeds.map((feed) => (
                            <button
                                key={feed.id}
                                type="button"
                                onClick={() => {
                                    setSelectedFeedId(feed.id);
                                    setSmartFilter("all");
                                }}
                                className={`min-h-[38px] shrink-0 cursor-pointer rounded-full px-3.5 text-[13.5px] font-medium transition-colors ${
                                    selectedFeedId === feed.id
                                        ? "bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/40"
                                        : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                }`}
                            >
                                {feed.title}
                                {feed.unread_count > 0 ? ` (${feed.unread_count})` : ""}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <div className="grid min-h-[68dvh] gap-4 lg:grid-cols-12">
                {/* Feeds Sidebar (Desktop) */}
                <aside className="hidden flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 lg:col-span-3 lg:flex">
                    <div className="space-y-1 border-b border-[var(--border-subtle)] pb-2.5">
                        {(
                            [
                                { id: "unread", label: "Unread", count: totalUnread },
                                { id: "all", label: "All Articles", count: null },
                                { id: "saved", label: "Saved / Starred", count: null },
                            ] as Array<{ id: SmartFilter; label: string; count: number | null }>
                        ).map((f) => (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => {
                                    setSmartFilter(f.id);
                                    setSelectedFeedId(null);
                                }}
                                className={`flex w-full cursor-pointer items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs font-medium ${
                                    smartFilter === f.id && selectedFeedId === null
                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                }`}
                            >
                                <span>{f.label}</span>
                                {f.count !== null && <Badge>{f.count}</Badge>}
                            </button>
                        ))}
                    </div>

                    <div className="mt-3 mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Subscriptions ({feeds.length})
                    </div>
                    <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
                        {feeds.map((feed) => {
                            const active = selectedFeedId === feed.id;
                            return (
                                <div
                                    key={feed.id}
                                    className={`group flex items-center justify-between gap-1 rounded-[var(--radius-sm)] px-2 py-1.5 text-xs ${
                                        active
                                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                    }`}
                                >
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSelectedFeedId(feed.id);
                                            setSmartFilter("all");
                                        }}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                    >
                                        <Rss className="h-3.5 w-3.5 shrink-0" />
                                        <span className="truncate">{feed.title}</span>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-1">
                                        {feed.unread_count > 0 && <Badge>{feed.unread_count}</Badge>}
                                        <button
                                            type="button"
                                            onClick={() => deleteFeedMut.mutate(feed.id)}
                                            title="Unsubscribe"
                                            className="cursor-pointer rounded p-0.5 opacity-0 hover:text-[var(--status-err)] group-hover:opacity-100"
                                        >
                                            <Trash2 className="h-3 w-3" />
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                        {feeds.length === 0 && (
                            <p className="px-2 py-4 text-xs text-[var(--text-muted)]">
                                No feeds yet. Subscribe to any blog, news site, or RSS/Atom URL.
                            </p>
                        )}
                    </div>
                </aside>

                {/* Virtualized Article List */}
                <section
                    className={`flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:col-span-4 lg:flex ${
                        mobileReading ? "hidden" : "flex"
                    }`}
                >
                    <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] p-2.5">
                        <div className="relative min-w-0 flex-1">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)] sm:left-2.5 sm:h-3.5 sm:w-3.5" />
                            <input
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Search articles…"
                                className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pr-3 pl-9 text-[16px] text-[var(--text-primary)] sm:h-auto sm:py-1 sm:pr-2.5 sm:pl-8 sm:text-xs"
                            />
                        </div>
                        <Button
                            size="sm"
                            variant="ghost"
                            title="Mark all read"
                            onClick={() => markAllReadMut.mutate()}
                        >
                            <CheckCheck className="h-3.5 w-3.5" />
                        </Button>
                    </div>

                    <div ref={listScrollRef} className="max-h-[65dvh] min-h-[260px] flex-1 overflow-y-auto">
                        {isLoading ? (
                            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                                Loading articles…
                            </div>
                        ) : articles.length === 0 ? (
                            <EmptyState
                                title="All caught up"
                                description="No articles match your current filter."
                            />
                        ) : (
                            <div
                                style={{
                                    height: `${virtualizer.getTotalSize()}px`,
                                    position: "relative",
                                    width: "100%",
                                }}
                            >
                                {virtualizer.getVirtualItems().map((vRow) => {
                                    const art = articles[vRow.index];
                                    if (!art) return null;
                                    const isSelected = activeArticle?.id === art.id;
                                    return (
                                        <button
                                            key={art.id}
                                            type="button"
                                            onClick={() => selectArticle(art)}
                                            style={{
                                                position: "absolute",
                                                top: 0,
                                                left: 0,
                                                width: "100%",
                                                height: `${vRow.size}px`,
                                                transform: `translateY(${vRow.start}px)`,
                                            }}
                                            className={`flex cursor-pointer flex-col justify-center border-b border-[var(--border-subtle)] px-3.5 py-2 text-left transition-colors ${
                                                isSelected
                                                    ? "bg-[var(--accent-soft)]"
                                                    : "hover:bg-[var(--bg-hover)]"
                                            }`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <span
                                                    className={`line-clamp-2 text-xs leading-snug ${
                                                        art.is_read
                                                            ? "text-[var(--text-muted)]"
                                                            : "font-semibold text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    {art.title}
                                                </span>
                                                {art.is_saved && (
                                                    <Bookmark className="h-3.5 w-3.5 shrink-0 fill-[var(--accent)] text-[var(--accent)]" />
                                                )}
                                            </div>
                                            <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                                                <span className="truncate">{art.author ?? "Feed item"}</span>
                                                {art.published_at && (
                                                    <span className="shrink-0 font-mono">
                                                        {new Date(art.published_at).toLocaleDateString()}
                                                    </span>
                                                )}
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </section>

                {/* Sanitized Reading Pane */}
                <article
                    className={`flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:col-span-5 lg:flex ${
                        mobileReading ? "flex" : "hidden"
                    }`}
                >
                    {activeArticle ? (
                        <>
                            <div className="border-b border-[var(--border-subtle)] p-4">
                                <button
                                    type="button"
                                    onClick={() => setMobileReading(false)}
                                    className="mb-3 inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 text-[14px] font-medium text-[var(--accent)] lg:hidden"
                                >
                                    <ArrowLeft className="h-4 w-4" />
                                    Back to articles
                                </button>
                                <h2 className="text-[17px] font-semibold leading-snug text-[var(--text-primary)] sm:text-base">
                                    {activeArticle.title}
                                </h2>
                                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                                    <span>
                                        {activeArticle.author ? `${activeArticle.author} · ` : ""}
                                        {activeArticle.published_at
                                            ? new Date(activeArticle.published_at).toLocaleString()
                                            : ""}
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={() =>
                                                markArticleMut.mutate({
                                                    id: activeArticle.id,
                                                    patch: { is_read: !activeArticle.is_read },
                                                })
                                            }
                                        >
                                            {activeArticle.is_read ? "Mark Unread" : "Mark Read"}
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant={activeArticle.is_saved ? "primary" : "secondary"}
                                            onClick={() =>
                                                markArticleMut.mutate({
                                                    id: activeArticle.id,
                                                    patch: { is_saved: !activeArticle.is_saved },
                                                })
                                            }
                                        >
                                            <Bookmark className="h-3.5 w-3.5" />
                                            {activeArticle.is_saved ? "Saved" : "Save"}
                                        </Button>
                                        {activeArticle.url && (
                                            <a
                                                href={activeArticle.url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                                            >
                                                Original <ExternalLink className="h-3 w-3" />
                                            </a>
                                        )}
                                    </div>
                                </div>
                            </div>
                            <div className="sentinel-prose max-h-[60dvh] flex-1 overflow-y-auto p-5 text-[14px]">
                                {activeArticle.sanitized_html ? (
                                    <div
                                        dangerouslySetInnerHTML={{
                                            __html: activeArticle.sanitized_html,
                                        }}
                                    />
                                ) : (
                                    <p>{activeArticle.summary ?? "No article body provided."}</p>
                                )}
                            </div>
                        </>
                    ) : (
                        <div className="flex flex-1 items-center justify-center p-8 text-xs text-[var(--text-muted)]">
                            Select an article to read
                        </div>
                    )}
                </article>
            </div>

            {/* Subscribe Modal */}
            <ModalDialog
                open={addOpen}
                size="md"
                onOpenChange={setAddOpen}
                title="Subscribe to RSS / Atom Feed"
                description="Paste a direct feed URL or any website URL — Sentinel automatically discovers RSS/Atom links."
                footer={
                    <>
                        <Button onClick={() => setAddOpen(false)}>Cancel</Button>
                        <Button
                            variant="primary"
                            type="submit"
                            form="rss-subscribe-form"
                            disabled={subscribeMut.isPending}
                        >
                            {subscribeMut.isPending ? "Discovering…" : "Subscribe"}
                        </Button>
                    </>
                }
            >
                <form
                    id="rss-subscribe-form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        subscribeMut.mutate();
                    }}
                    className="space-y-3.5 text-xs"
                >
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Feed or Site URL *
                        </span>
                        <input
                            required
                            autoFocus
                            value={feedUrl}
                            onChange={(e) => setFeedUrl(e.target.value)}
                            placeholder="https://blog.rust-lang.org/feed.xml or https://lobste.rs"
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 font-mono text-[13px] text-[var(--text-primary)]"
                        />
                    </label>
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Category
                        </span>
                        <input
                            value={feedCategory}
                            onChange={(e) => setFeedCategory(e.target.value)}
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px] text-[var(--text-primary)]"
                        />
                    </label>
                </form>
            </ModalDialog>

            {/* OPML Import Modal */}
            <ModalDialog
                open={opmlOpen}
                size="lg"
                onOpenChange={setOpmlOpen}
                title="Import OPML Subscriptions"
                description="Upload or paste an OPML file from NetNewsWire, Feedly, Miniflux, or FreshRSS."
                footer={
                    <>
                        <Button onClick={() => setOpmlOpen(false)}>Cancel</Button>
                        <Button
                            variant="primary"
                            disabled={!opmlXml.trim() || importOpmlMut.isPending}
                            onClick={() => importOpmlMut.mutate()}
                        >
                            Import OPML
                        </Button>
                    </>
                }
            >
                <div className="space-y-3.5 text-xs">
                    <input
                        type="file"
                        accept=".opml,.xml"
                        onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (f) setOpmlXml(await f.text());
                        }}
                        className="block w-full text-xs text-[var(--text-secondary)]"
                    />
                    <textarea
                        rows={10}
                        value={opmlXml}
                        onChange={(e) => setOpmlXml(e.target.value)}
                        placeholder='<opml version="2.0"><body><outline text="Rust" xmlUrl="https://blog.rust-lang.org/feed.xml"/></body></opml>'
                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 font-mono text-xs"
                    />
                </div>
            </ModalDialog>
        </div>
    );
}
