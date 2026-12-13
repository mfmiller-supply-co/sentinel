import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    ArrowLeft,
    Bookmark,
    BookmarkPlus,
    BookOpen,
    Check,
    CheckCheck,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Clock,
    Download,
    ExternalLink,
    FileText,
    Filter,
    Folder,
    Inbox,
    Loader2,
    Maximize2,
    Minimize2,
    Plus,
    RefreshCw,
    Rss,
    Search,
    Share2,
    Sparkles,
    Trash2,
    Type,
    Upload,
    WifiOff,
    X,
} from "lucide-react";
import { api, sentinelQueries, type FeedArticle, type FeedSubscription } from "../api/client";
import {
    ArticleNotesAndOfflinePanel,
    UrlClipperModal,
    loadOfflineArticles,
    removeOfflineArticle,
    saveOfflineArticle,
} from "../components/ReaderExtras";
import { VirtualList } from "../components/VirtualList";
import { Badge, Button, EmptyState, Kbd, ModalDialog } from "../components/ui";
import { toast } from "../store/toastStore";

type SmartFilter = "unread" | "today" | "saved" | "offline" | "all";
type ReaderFontFamily = "sans" | "serif" | "mono";
type ReaderFontSize = "sm" | "md" | "lg" | "xl";

interface ReaderPrefs {
    font: ReaderFontFamily;
    size: ReaderFontSize;
}

const READER_PREFS_KEY = "sentinel.reader.prefs.v1";

const STARTER_FEEDS: Array<{ title: string; url: string; category: string }> = [
    { title: "Hacker News", url: "https://hnrss.org/frontpage", category: "Tech" },
    { title: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index", category: "Tech" },
    { title: "The Verge", url: "https://www.theverge.com/rss/index.xml", category: "Tech" },
    { title: "Daring Fireball", url: "https://daringfireball.net/feeds/main", category: "Apple" },
    { title: "Lobsters", url: "https://lobste.rs/rss", category: "Tech" },
    { title: "selfh.st", url: "https://selfh.st/rss/", category: "Homelab" },
    { title: "Rust Blog", url: "https://blog.rust-lang.org/feed.xml", category: "Engineering" },
    { title: "Home Assistant", url: "https://www.home-assistant.io/atom.xml", category: "Smart Home" },
];

const FONT_SIZE_CLASS: Record<ReaderFontSize, string> = {
    sm: "text-[15px]",
    md: "text-[16.5px] sm:text-[17px]",
    lg: "text-[18.5px] sm:text-[19px]",
    xl: "text-[20.5px] sm:text-[21px]",
};

const FONT_FAMILY_STYLE: Record<ReaderFontFamily, string> = {
    sans: "var(--font-sans, system-ui, -apple-system, sans-serif)",
    serif: "'Iowan Old Style', 'Charter', 'Georgia', 'Times New Roman', serif",
    mono: "var(--font-mono, ui-monospace, SFMono-Regular, monospace)",
};

function loadReaderPrefs(): ReaderPrefs {
    if (typeof window === "undefined") return { font: "sans", size: "md" };
    try {
        const raw = window.localStorage.getItem(READER_PREFS_KEY);
        if (!raw) return { font: "sans", size: "md" };
        const parsed = JSON.parse(raw) as Partial<ReaderPrefs>;
        return {
            font: parsed.font === "serif" || parsed.font === "mono" ? parsed.font : "sans",
            size: parsed.size === "sm" || parsed.size === "lg" || parsed.size === "xl" ? parsed.size : "md",
        };
    } catch {
        return { font: "sans", size: "md" };
    }
}

function saveReaderPrefs(prefs: ReaderPrefs) {
    try {
        window.localStorage.setItem(READER_PREFS_KEY, JSON.stringify(prefs));
    } catch {
        // ignore storage errors
    }
}

function extractFirstImage(html: string | null | undefined): string | null {
    if (!html) return null;
    const match = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    return match?.[1] ?? null;
}

function estimateReadMinutes(article: FeedArticle): number {
    const raw = (article.sanitized_html ?? article.summary ?? "").replace(/<[^>]+>/g, " ");
    const words = raw.trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 220));
}

function isShortSnippet(article: FeedArticle): boolean {
    const textLen = (article.sanitized_html ?? article.summary ?? "").replace(/<[^>]+>/g, " ").trim().length;
    return Boolean(article.url) && textLen < 420;
}

function formatRelativeTime(iso: string | null | undefined, nowMs: number): string {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 60) return "now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
    if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
    const days = Math.floor(diffSec / 86_400);
    if (days === 1) return "1d";
    if (days < 7) return `${days}d`;
    return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

function domainFromUrl(url: string | null | undefined): string {
    if (!url) return "";
    try {
        return new URL(url).hostname.replace(/^www\./, "");
    } catch {
        return "";
    }
}

function FeedMonogram({ title }: { title: string }) {
    const letter = (title.trim()[0] ?? "R").toUpperCase();
    return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] font-mono text-[10.5px] font-bold text-[var(--accent)]">
            {letter}
        </span>
    );
}

export function ReaderPage() {
    const queryClient = useQueryClient();
    const [smartFilter, setSmartFilter] = useState<SmartFilter>("unread");
    const [selectedFeedId, setSelectedFeedId] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const deferredSearch = useDeferredValue(search);

    // Keep the currently open article stable even when Unread filter refreshes in the background!
    const [activeArticle, setActiveArticle] = useState<FeedArticle | null>(null);
    const [mobileReaderOpen, setMobileReaderOpen] = useState(false);
    const [mobileFeedsOpen, setMobileFeedsOpen] = useState(false);
    const [zenMode, setZenMode] = useState(false);

    // Reader typography & progress
    const [prefs, setPrefs] = useState<ReaderPrefs>(loadReaderPrefs);
    const [typoOpen, setTypoOpen] = useState(false);
    const [readProgress, setReadProgress] = useState(0);

    // Subscriptions modals & categories
    const [addOpen, setAddOpen] = useState(false);
    const [clipOpen, setClipOpen] = useState(false);
    const [opmlOpen, setOpmlOpen] = useState(false);
    const [offlineArticles, setOfflineArticles] = useState<FeedArticle[]>(loadOfflineArticles);
    const offlineIdSet = useMemo(() => new Set(offlineArticles.map((a) => a.id)), [offlineArticles]);
    const handledClipUrlRef = useRef<string | null>(null);
    const [feedUrl, setFeedUrl] = useState("");
    const [feedCategory, setFeedCategory] = useState("Tech");
    const [opmlXml, setOpmlXml] = useState("");
    const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
    const [nowMs, setNowMs] = useState(() => Date.now());

    // Mobile swipe navigation state inside full-screen reader
    const [swipeOffsetX, setSwipeOffsetX] = useState(0);
    const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

    const searchInputRef = useRef<HTMLInputElement | null>(null);
    const articleListScrollRef = useRef<HTMLDivElement | null>(null);
    const desktopArticleScrollRef = useRef<HTMLDivElement | null>(null);
    const mobileArticleScrollRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
        return () => window.clearInterval(id);
    }, []);

    const updatePrefs = (patch: Partial<ReaderPrefs>) => {
        setPrefs((prev) => {
            const next = { ...prev, ...patch };
            saveReaderPrefs(next);
            return next;
        });
    };

    const { data: feeds = [] } = useQuery(sentinelQueries.feeds());

    const articleParams = useMemo(
        () => ({
            feed_id: selectedFeedId,
            unread_only: smartFilter === "unread" && selectedFeedId === null,
            saved_only: smartFilter === "saved" && selectedFeedId === null,
            q: deferredSearch.trim() || undefined,
            limit: 250,
        }),
        [selectedFeedId, smartFilter, deferredSearch],
    );

    const { data: rawArticles = [], isLoading } = useQuery(sentinelQueries.feedArticles(articleParams));

    // Apply "Today" or "Offline" smart filter client-side cleanly
    const articles = useMemo(() => {
        if (smartFilter === "offline" && selectedFeedId === null) {
            const q = deferredSearch.trim().toLowerCase();
            if (!q) return offlineArticles;
            return offlineArticles.filter(
                (a) => a.title.toLowerCase().includes(q) || (a.summary ?? "").toLowerCase().includes(q),
            );
        }
        if (smartFilter === "today" && selectedFeedId === null) {
            const cutoff = nowMs - 86_400_000;
            return rawArticles.filter((a) => {
                const ts = Date.parse(a.published_at ?? a.created_at);
                return Number.isFinite(ts) && ts >= cutoff;
            });
        }
        return rawArticles;
    }, [rawArticles, offlineArticles, smartFilter, selectedFeedId, deferredSearch, nowMs]);

    // Effective article shown in desktop reading pane
    const displayedArticle: FeedArticle | null = activeArticle ?? articles[0] ?? null;

    const currentIndex = useMemo(() => {
        if (!displayedArticle) return -1;
        return articles.findIndex((a) => a.id === displayedArticle.id);
    }, [articles, displayedArticle]);

    const feedMap = useMemo(() => new Map(feeds.map((f) => [f.id, f])), [feeds]);

    const groupedFeeds = useMemo(() => {
        const groups = new Map<string, FeedSubscription[]>();
        for (const f of feeds) {
            const cat = f.category?.trim() || "Subscriptions";
            const list = groups.get(cat) ?? [];
            list.push(f);
            groups.set(cat, list);
        }
        return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
    }, [feeds]);

    const totalUnread = useMemo(() => feeds.reduce((sum, f) => sum + (f.unread_count || 0), 0), [feeds]);

    const invalidateFeeds = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ["feeds"] });
        void queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
    }, [queryClient]);

    // Auto-clip when arriving via Browser Bookmarklet / Share Sheet (?clip_url=...)
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const clipUrl = params.get("clip_url")?.trim();
        if (!clipUrl || !clipUrl.startsWith("http") || handledClipUrlRef.current === clipUrl) {
            return;
        }
        handledClipUrlRef.current = clipUrl;
        const clipTitle = params.get("clip_title")?.trim() || undefined;
        window.history.replaceState({}, "", "/reader");
        void api
            .clipUrlToReader({ url: clipUrl, title: clipTitle })
            .then((art) => {
                setSelectedFeedId(null);
                setSmartFilter("saved");
                setActiveArticle(art);
                invalidateFeeds();
                toast.ok(`Clipped "${art.title}" to Reading List`);
            })
            .catch(() => {
                toast.err("Could not clip URL from bookmarklet");
            });
    }, [invalidateFeeds]);

    const toggleOfflineArticle = useCallback(
        (article: FeedArticle) => {
            if (offlineIdSet.has(article.id)) {
                setOfflineArticles(removeOfflineArticle(article.id));
                toast.info("Removed from offline cache");
            } else {
                setOfflineArticles(saveOfflineArticle(article));
                toast.ok("Saved for offline reading");
            }
        },
        [offlineIdSet],
    );

    const subscribeMut = useMutation({
        mutationFn: (override?: { url: string; category: string }) =>
            api.subscribeFeed({
                url: (override?.url ?? feedUrl).trim(),
                category: (override?.category ?? feedCategory).trim() || null,
            }),
        onSuccess: (sub) => {
            setAddOpen(false);
            setFeedUrl("");
            toast.ok(`Subscribed to ${sub.title}`);
            invalidateFeeds();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Failed to subscribe"),
    });

    const refreshAllMut = useMutation({
        mutationFn: api.refreshAllFeeds,
        onSuccess: (res) => {
            toast.ok(
                res.inserted > 0
                    ? `Fetched ${res.inserted} new ${res.inserted === 1 ? "article" : "articles"}`
                    : "All feeds are up to date",
            );
            invalidateFeeds();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Refresh failed"),
    });

    const refreshOneMut = useMutation({
        mutationFn: api.refreshFeed,
        onSuccess: (res) => {
            toast.ok(res.inserted > 0 ? `${res.inserted} new articles` : "Feed up to date");
            invalidateFeeds();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Feed refresh failed"),
    });

    const markAllReadMut = useMutation({
        mutationFn: () => api.markAllFeedsRead(selectedFeedId),
        onSuccess: (res) => {
            toast.ok(res.marked_read > 0 ? `Marked ${res.marked_read} read` : "All caught up");
            invalidateFeeds();
        },
    });

    const deleteFeedMut = useMutation({
        mutationFn: api.deleteFeed,
        onSuccess: () => {
            setSelectedFeedId(null);
            toast.ok("Unsubscribed");
            invalidateFeeds();
        },
    });

    const markArticleMut = useMutation({
        mutationFn: ({ id, patch }: { id: string; patch: { is_read?: boolean; is_saved?: boolean } }) =>
            api.markArticleState(id, patch),
        onSuccess: (_, vars) => {
            setActiveArticle((prev) =>
                prev && prev.id === vars.id
                    ? {
                          ...prev,
                          is_read: vars.patch.is_read ?? prev.is_read,
                          is_saved: vars.patch.is_saved ?? prev.is_saved,
                      }
                    : prev,
            );
            invalidateFeeds();
        },
    });

    const fetchFullMut = useMutation({
        mutationFn: api.fetchFullArticle,
        onSuccess: (updated) => {
            setActiveArticle(updated);
            toast.ok("Loaded full article in Reader Mode");
            invalidateFeeds();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not extract full article"),
    });

    const importOpmlMut = useMutation({
        mutationFn: () => api.importOpml(opmlXml),
        onSuccess: (res) => {
            setOpmlOpen(false);
            setOpmlXml("");
            toast.ok(`Imported ${res.imported_feeds} feeds from OPML`);
            invalidateFeeds();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "OPML import failed"),
    });

    const openArticle = useCallback(
        (article: FeedArticle, openMobileSheet = true) => {
            setActiveArticle(article.is_read ? article : { ...article, is_read: true });
            setReadProgress(0);
            setTypoOpen(false);
            if (openMobileSheet) {
                setMobileReaderOpen(true);
            }
            if (desktopArticleScrollRef.current) {
                desktopArticleScrollRef.current.scrollTop = 0;
            }
            if (mobileArticleScrollRef.current) {
                mobileArticleScrollRef.current.scrollTop = 0;
            }
            if (!article.is_read) {
                markArticleMut.mutate({ id: article.id, patch: { is_read: true } });
            }
        },
        [markArticleMut],
    );

    const goNextArticle = useCallback(() => {
        if (articles.length === 0) return;
        const nextIdx = currentIndex < 0 ? 0 : Math.min(articles.length - 1, currentIndex + 1);
        const next = articles[nextIdx];
        if (next && next.id !== displayedArticle?.id) {
            openArticle(next, mobileReaderOpen);
        }
    }, [articles, currentIndex, displayedArticle?.id, openArticle, mobileReaderOpen]);

    const goPrevArticle = useCallback(() => {
        if (articles.length === 0) return;
        const prevIdx = Math.max(0, (currentIndex < 0 ? 1 : currentIndex) - 1);
        const prev = articles[prevIdx];
        if (prev && prev.id !== displayedArticle?.id) {
            openArticle(prev, mobileReaderOpen);
        }
    }, [articles, currentIndex, displayedArticle?.id, openArticle, mobileReaderOpen]);

    // Keyboard shortcuts (NetNewsWire / Reeder style)
    useHotkey("J", goNextArticle, { ignoreInputs: true });
    useHotkey("K", goPrevArticle, { ignoreInputs: true });
    useHotkey(
        "M",
        () => {
            if (displayedArticle) {
                markArticleMut.mutate({
                    id: displayedArticle.id,
                    patch: { is_read: !displayedArticle.is_read },
                });
            }
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "S",
        () => {
            if (displayedArticle) {
                markArticleMut.mutate({
                    id: displayedArticle.id,
                    patch: { is_saved: !displayedArticle.is_saved },
                });
            }
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "F",
        () => {
            if (displayedArticle?.url && !fetchFullMut.isPending) {
                fetchFullMut.mutate(displayedArticle.id);
            }
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "O",
        () => {
            if (displayedArticle?.url) {
                window.open(displayedArticle.url, "_blank", "noopener,noreferrer");
            }
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "R",
        () => {
            if (!refreshAllMut.isPending) refreshAllMut.mutate();
        },
        { ignoreInputs: true },
    );
    useHotkey(
        "/",
        (e) => {
            e.preventDefault();
            searchInputRef.current?.focus();
        },
        { ignoreInputs: true },
    );

    const handleArticleScroll = (el: HTMLDivElement) => {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll <= 0) {
            setReadProgress(0);
            return;
        }
        setReadProgress(Math.min(100, Math.max(0, Math.round((el.scrollTop / maxScroll) * 100))));
    };

    const handleShareArticle = async (article: FeedArticle) => {
        if (!article.url) return;
        if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
            try {
                await navigator.share({ title: article.title, url: article.url });
                return;
            } catch {
                // fallback to clipboard
            }
        }
        try {
            await navigator.clipboard.writeText(article.url);
            toast.ok("Article link copied");
        } catch {
            window.open(article.url, "_blank", "noopener,noreferrer");
        }
    };

    // Mobile Reader touch swipe between Next / Previous articles
    const handleMobileTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
        const t = e.touches[0];
        if (!t) return;
        swipeStartRef.current = { x: t.clientX, y: t.clientY };
        setSwipeOffsetX(0);
    };

    const handleMobileTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
        const start = swipeStartRef.current;
        const t = e.touches[0];
        if (!start || !t) return;
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            setSwipeOffsetX(Math.max(-110, Math.min(110, dx)));
        }
    };

    const handleMobileTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
        const start = swipeStartRef.current;
        swipeStartRef.current = null;
        const t = e.changedTouches[0];
        setSwipeOffsetX(0);
        if (!start || !t) return;
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        if (Math.abs(dx) >= 56 && Math.abs(dx) > Math.abs(dy) * 1.35) {
            if (dx < 0) goNextArticle();
            else goPrevArticle();
        }
    };

    const activeFeed = selectedFeedId ? (feedMap.get(selectedFeedId) ?? null) : null;
    const currentViewTitle = activeFeed
        ? activeFeed.title
        : smartFilter === "unread"
          ? "Unread"
          : smartFilter === "today"
            ? "Today"
            : smartFilter === "saved"
              ? "Saved"
              : smartFilter === "offline"
                ? "Offline Reading"
                : "All Articles";

    const renderTypographyMenu = () => (
        <div className="sentinel-elevated-panel absolute top-full right-0 z-40 mt-2 w-64 rounded-2xl p-3.5 shadow-2xl">
            <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Typeface
            </div>
            <div className="grid grid-cols-3 gap-1.5">
                {(
                    [
                        { id: "sans", label: "Sans" },
                        { id: "serif", label: "Serif" },
                        { id: "mono", label: "Mono" },
                    ] as Array<{ id: ReaderFontFamily; label: string }>
                ).map((opt) => (
                    <button
                        key={opt.id}
                        type="button"
                        onClick={() => updatePrefs({ font: opt.id })}
                        style={{ fontFamily: FONT_FAMILY_STYLE[opt.id] }}
                        className={`h-9 cursor-pointer rounded-xl border text-xs font-semibold transition ${
                            prefs.font === opt.id
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {opt.label}
                    </button>
                ))}
            </div>

            <div className="mt-3.5 mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Text Size
            </div>
            <div className="grid grid-cols-4 gap-1.5">
                {(
                    [
                        { id: "sm", label: "S" },
                        { id: "md", label: "M" },
                        { id: "lg", label: "L" },
                        { id: "xl", label: "XL" },
                    ] as Array<{ id: ReaderFontSize; label: string }>
                ).map((opt) => (
                    <button
                        key={opt.id}
                        type="button"
                        onClick={() => updatePrefs({ size: opt.id })}
                        className={`h-9 cursor-pointer rounded-xl border text-xs font-bold transition ${
                            prefs.size === opt.id
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {opt.label}
                    </button>
                ))}
            </div>
        </div>
    );

    const renderArticleBody = (article: FeedArticle, isMobileView: boolean) => {
        const readMins = estimateReadMinutes(article);
        const feedName = article.feed_title || domainFromUrl(article.url) || "Feed";
        const snippetLikely = isShortSnippet(article);

        return (
            <div className={`mx-auto w-full max-w-[68ch] ${isMobileView ? "px-5 pt-5 pb-28" : "px-7 py-7"}`}>
                {/* Article Meta Header */}
                <div className="space-y-3 border-b border-[var(--border-subtle)]/75 pb-5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                        <FeedMonogram title={feedName} />
                        <span className="font-semibold text-[var(--accent)]">{feedName}</span>
                        {article.published_at && (
                            <>
                                <span>·</span>
                                <span className="font-mono text-[11.5px]">
                                    {new Date(article.published_at).toLocaleDateString([], {
                                        month: "short",
                                        day: "numeric",
                                        year: "numeric",
                                    })}{" "}
                                    {new Date(article.published_at).toLocaleTimeString([], {
                                        hour: "numeric",
                                        minute: "2-digit",
                                    })}
                                </span>
                            </>
                        )}
                        <span>·</span>
                        <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                            <Clock className="h-3 w-3" />
                            {readMins} min
                        </span>
                    </div>

                    <h2
                        style={{ fontFamily: FONT_FAMILY_STYLE[prefs.font] }}
                        className="text-[22px] font-extrabold leading-[1.24] tracking-tight text-[var(--text-primary)] sm:text-[28px]"
                    >
                        {article.title}
                    </h2>

                    {article.author && (
                        <div className="text-xs font-medium text-[var(--text-secondary)]">
                            By {article.author}
                        </div>
                    )}

                    {/* Helpful 1-tap Reader Mode callout when RSS feed only included a teaser */}
                    {snippetLikely && article.url && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 px-3.5 py-2.5 text-xs">
                            <span className="text-[var(--text-secondary)]">
                                This feed only sent a short preview.
                            </span>
                            <button
                                type="button"
                                disabled={fetchFullMut.isPending}
                                onClick={() => fetchFullMut.mutate(article.id)}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1 text-[11.5px] font-bold text-[var(--accent-fg)] transition active:scale-95 disabled:opacity-60"
                            >
                                {fetchFullMut.isPending ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <FileText className="h-3.5 w-3.5" />
                                )}
                                Load Full Article
                            </button>
                        </div>
                    )}
                </div>

                {/* Editorial Body */}
                <div
                    style={{ fontFamily: FONT_FAMILY_STYLE[prefs.font] }}
                    className={`sentinel-prose pt-5 ${FONT_SIZE_CLASS[prefs.size]}`}
                >
                    {article.sanitized_html ? (
                        <div
                            dangerouslySetInnerHTML={{
                                __html: article.sanitized_html,
                            }}
                        />
                    ) : (
                        <p>{article.summary ?? "No article body provided by this feed."}</p>
                    )}
                </div>

                {/* Personal Notes, Highlights & Offline Cache Controls */}
                <ArticleNotesAndOfflinePanel
                    key={article.id}
                    article={article}
                    isOffline={offlineIdSet.has(article.id)}
                    onToggleOffline={toggleOfflineArticle}
                />

                {/* Footer Link to Original */}
                {article.url && (
                    <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)]/75 pt-5">
                        <a
                            href={article.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                            <span>Read on {domainFromUrl(article.url) || "original site"}</span>
                            <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                disabled={fetchFullMut.isPending}
                                onClick={() => fetchFullMut.mutate(article.id)}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            >
                                {fetchFullMut.isPending ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <FileText className="h-3.5 w-3.5" />
                                )}
                                Reader Mode
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleShareArticle(article)}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            >
                                <Share2 className="h-3.5 w-3.5" />
                                Share
                            </button>
                        </div>
                    </div>
                )}
            </div>
        );
    };

    const renderFeedsList = (onPicked?: () => void) => (
        <div className="flex h-full min-h-0 flex-col">
            {/* Smart Views */}
            <div className="space-y-0.5 border-b border-[var(--border-subtle)]/75 pb-3">
                {(
                    [
                        { id: "unread", label: "Unread", icon: Inbox, count: totalUnread },
                        { id: "today", label: "Today", icon: Sparkles, count: null },
                        { id: "saved", label: "Saved", icon: Bookmark, count: null },
                        {
                            id: "offline",
                            label: "Offline",
                            icon: WifiOff,
                            count: offlineArticles.length > 0 ? offlineArticles.length : null,
                        },
                        { id: "all", label: "All Articles", icon: BookOpen, count: null },
                    ] as const
                ).map((f) => {
                    const Icon = f.icon;
                    const active = smartFilter === f.id && selectedFeedId === null;
                    return (
                        <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                                setSmartFilter(f.id);
                                setSelectedFeedId(null);
                                onPicked?.();
                            }}
                            className={`flex min-h-[38px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[13px] transition ${
                                active
                                    ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                    : "font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <span className="flex items-center gap-2.5">
                                <Icon className="h-4 w-4 shrink-0" />
                                <span>{f.label}</span>
                            </span>
                            {f.count !== null && f.count > 0 && (
                                <span className="rounded-full bg-[var(--accent)]/18 px-2 py-0.5 font-mono text-[10.5px] font-bold text-[var(--accent)]">
                                    {f.count > 999 ? "999+" : f.count}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>

            {/* Category Folders & Feeds */}
            <div className="mt-3 mb-1.5 flex items-center justify-between px-2">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Feeds ({feeds.length})
                </span>
                <button
                    type="button"
                    onClick={() => {
                        onPicked?.();
                        setAddOpen(true);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                    <Plus className="h-3 w-3" /> Add
                </button>
            </div>

            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
                {groupedFeeds.map(([cat, catFeeds]) => {
                    const isCollapsed = Boolean(collapsedCategories[cat]);
                    const catUnread = catFeeds.reduce((sum, f) => sum + (f.unread_count || 0), 0);
                    return (
                        <div key={cat} className="space-y-0.5">
                            {groupedFeeds.length > 1 && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        setCollapsedCategories((prev) => ({
                                            ...prev,
                                            [cat]: !prev[cat],
                                        }))
                                    }
                                    className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                >
                                    <span className="flex items-center gap-1.5 truncate">
                                        {isCollapsed ? (
                                            <ChevronRight className="h-3 w-3 shrink-0" />
                                        ) : (
                                            <ChevronDown className="h-3 w-3 shrink-0" />
                                        )}
                                        <Folder className="h-3 w-3 shrink-0" />
                                        <span className="truncate">{cat}</span>
                                    </span>
                                    {catUnread > 0 && (
                                        <span className="font-mono text-[10px]">{catUnread}</span>
                                    )}
                                </button>
                            )}
                            {!isCollapsed &&
                                catFeeds.map((feed) => {
                                    const active = selectedFeedId === feed.id;
                                    return (
                                        <div
                                            key={feed.id}
                                            className={`group flex min-h-[36px] items-center justify-between gap-1 rounded-xl px-2 py-1 text-[12.5px] transition ${
                                                active
                                                    ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSelectedFeedId(feed.id);
                                                    setSmartFilter("all");
                                                    onPicked?.();
                                                }}
                                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                            >
                                                <FeedMonogram title={feed.title} />
                                                <span className="truncate">{feed.title}</span>
                                                {feed.last_error && (
                                                    <span
                                                        title={feed.last_error}
                                                        className="shrink-0 text-[var(--status-warn)]"
                                                    >
                                                        <AlertTriangle className="h-3 w-3" />
                                                    </span>
                                                )}
                                            </button>
                                            <div className="flex shrink-0 items-center gap-1">
                                                {feed.unread_count > 0 && (
                                                    <span className="font-mono text-[10.5px] font-semibold text-[var(--text-muted)]">
                                                        {feed.unread_count}
                                                    </span>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => refreshOneMut.mutate(feed.id)}
                                                    title="Refresh feed"
                                                    className="hidden cursor-pointer rounded p-1 text-[var(--text-muted)] hover:text-[var(--accent)] group-hover:inline-flex"
                                                >
                                                    <RefreshCw className="h-3 w-3" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => deleteFeedMut.mutate(feed.id)}
                                                    title="Unsubscribe"
                                                    className="hidden cursor-pointer rounded p-1 text-[var(--text-muted)] hover:text-[var(--status-err)] group-hover:inline-flex"
                                                >
                                                    <Trash2 className="h-3 w-3" />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                        </div>
                    );
                })}

                {feeds.length === 0 && (
                    <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-3 text-center text-xs text-[var(--text-muted)]">
                        No subscriptions yet. Click <strong>Add</strong> to subscribe or pick from starter
                        feeds.
                    </div>
                )}
            </div>

            {/* OPML Footer Actions */}
            <div className="mt-3 flex items-center gap-1.5 border-t border-[var(--border-subtle)]/75 pt-2.5">
                <button
                    type="button"
                    onClick={() => {
                        onPicked?.();
                        setOpmlOpen(true);
                    }}
                    className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                    <Upload className="h-3 w-3" /> Import
                </button>
                <a
                    href="/api/v1/feeds/opml"
                    download="sentinel-feeds.opml"
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                    <Download className="h-3 w-3" /> Export
                </a>
            </div>
        </div>
    );

    return (
        <div className="flex w-full flex-col gap-3 pb-4">
            {/* Compact Top Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Rss className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <h1 className="hidden truncate text-lg font-extrabold tracking-tight md:block sm:text-xl">
                                {currentViewTitle}
                            </h1>
                            {totalUnread > 0 && <Badge tone="info">{totalUnread} unread</Badge>}
                        </div>
                        <p className="hidden items-center gap-1.5 text-xs text-[var(--text-muted)] md:flex">
                            <span>Press</span>
                            <Kbd size="xs">J</Kbd>
                            <span>/</span>
                            <Kbd size="xs">K</Kbd>
                            <span>to browse ·</span>
                            <Kbd size="xs">F</Kbd>
                            <span>for Reader Mode ·</span>
                            <Kbd size="xs">S</Kbd>
                            <span>to save ·</span>
                            <Kbd size="xs">M</Kbd>
                            <span>read</span>
                        </p>
                    </div>
                </div>

                <div className="no-scrollbar -mx-4 flex w-[calc(100%+2rem)] flex-nowrap items-center gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:w-auto sm:max-w-full sm:flex-wrap sm:px-0">
                    {/* Mobile Feeds Sheet Trigger */}
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setMobileFeedsOpen(true)}
                        className="shrink-0 lg:hidden"
                    >
                        <Filter className="h-3.5 w-3.5" />
                        <span>Feeds</span>
                    </Button>
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={refreshAllMut.isPending}
                        onClick={() => refreshAllMut.mutate()}
                        title="Refresh all feeds (R)"
                        className="shrink-0"
                    >
                        <RefreshCw
                            className={`h-3.5 w-3.5 ${refreshAllMut.isPending ? "animate-spin" : ""}`}
                        />
                        <span className="hidden sm:inline">Refresh</span>
                    </Button>
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={markAllReadMut.isPending || articles.length === 0}
                        onClick={() => markAllReadMut.mutate()}
                        title="Mark current view all read"
                        className="shrink-0"
                    >
                        <CheckCheck className="h-3.5 w-3.5" />
                        <span className="hidden md:inline">Mark Read</span>
                    </Button>
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setClipOpen(true)}
                        title="Save web article URL"
                        className="shrink-0"
                    >
                        <BookmarkPlus className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span className="sm:hidden">Clip</span>
                        <span className="hidden sm:inline">Save URL</span>
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => setAddOpen(true)} className="shrink-0">
                        <Plus className="h-3.5 w-3.5" />
                        <span>Subscribe</span>
                    </Button>
                </div>
            </div>

            {/* Mobile Quick Smart-Filter Pills + Search */}
            <div className="space-y-2 lg:hidden">
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
                    {(
                        [
                            { id: "unread", label: `Unread${totalUnread > 0 ? ` (${totalUnread})` : ""}` },
                            { id: "today", label: "Today" },
                            { id: "saved", label: "Saved" },
                            {
                                id: "offline",
                                label:
                                    offlineArticles.length > 0
                                        ? `Offline (${offlineArticles.length})`
                                        : "Offline",
                            },
                            { id: "all", label: "All" },
                        ] as Array<{ id: SmartFilter; label: string }>
                    ).map((f) => {
                        const active = smartFilter === f.id && selectedFeedId === null;
                        return (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => {
                                    setSmartFilter(f.id);
                                    setSelectedFeedId(null);
                                }}
                                className={`h-9 shrink-0 cursor-pointer rounded-full px-3.5 text-[13px] font-semibold transition active:scale-95 ${
                                    active
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                }`}
                            >
                                {f.label}
                            </button>
                        );
                    })}
                    {activeFeed && (
                        <button
                            type="button"
                            onClick={() => setSelectedFeedId(null)}
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3 text-[12.5px] font-semibold text-[var(--accent)] ring-1 ring-[var(--accent)]/40"
                        >
                            <span className="max-w-[140px] truncate">{activeFeed.title}</span>
                            <X className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>

                <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search headlines & summaries…"
                        className="h-10 w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-9 pl-10 text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    {search && (
                        <button
                            type="button"
                            onClick={() => setSearch("")}
                            aria-label="Clear search"
                            className="absolute top-1/2 right-2.5 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-muted)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>
            </div>

            {/* Main Workspace Grid: 3-Pane Desktop (Feeds | Stream | Editorial Reader), Clean Single-Column Mobile */}
            <div className="grid gap-3.5 lg:h-[calc(100dvh-8.75rem)] lg:min-h-[560px] lg:grid-cols-12">
                {/* Pane 1: Desktop Feeds & Folders Sidebar */}
                {!zenMode && (
                    <aside className="sentinel-surface-card hidden min-h-0 flex-col overflow-hidden rounded-2xl p-3 lg:col-span-2 lg:flex xl:col-span-2">
                        {renderFeedsList()}
                    </aside>
                )}

                {/* Pane 2: Rich Article Stream (Desktop middle column & Mobile primary view) */}
                {!zenMode && (
                    <section className="sentinel-surface-card flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-4 xl:col-span-4">
                        {/* Desktop Stream Search Header */}
                        <div className="hidden items-center gap-2 border-b border-[var(--border-subtle)]/75 p-2.5 lg:flex">
                            <div className="relative min-w-0 flex-1">
                                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    ref={searchInputRef}
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    placeholder="Search articles… (/)"
                                    className="h-8 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 pr-7 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                {search && (
                                    <button
                                        type="button"
                                        onClick={() => setSearch("")}
                                        className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                )}
                            </div>
                            <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                                {articles.length}
                            </span>
                        </div>

                        {/* Article Cards List */}
                        <div ref={articleListScrollRef} className="min-h-[260px] flex-1 overflow-y-auto">
                            {isLoading ? (
                                <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--text-muted)]">
                                    <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                                    Loading articles…
                                </div>
                            ) : feeds.length === 0 ? (
                                <div className="space-y-4 p-6 text-center">
                                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <Rss className="h-6 w-6" />
                                    </div>
                                    <div className="space-y-1">
                                        <h2 className="text-base font-bold">Start your private RSS reader</h2>
                                        <p className="mx-auto max-w-xs text-xs text-[var(--text-muted)]">
                                            Subscribe to any blog or news site — or tap any starter feed below
                                            to try it right now.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap justify-center gap-1.5">
                                        {STARTER_FEEDS.slice(0, 6).map((sf) => (
                                            <button
                                                key={sf.url}
                                                type="button"
                                                disabled={subscribeMut.isPending}
                                                onClick={() =>
                                                    subscribeMut.mutate({
                                                        url: sf.url,
                                                        category: sf.category,
                                                    })
                                                }
                                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                            >
                                                <Plus className="h-3 w-3" />
                                                {sf.title}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            ) : articles.length === 0 ? (
                                <div className="p-6">
                                    <EmptyState
                                        title={
                                            smartFilter === "unread"
                                                ? "All caught up"
                                                : smartFilter === "saved"
                                                  ? "No saved articles yet"
                                                  : "No matching articles"
                                        }
                                        description={
                                            smartFilter === "unread"
                                                ? "Switch to All or tap Refresh to pull the latest stories."
                                                : "Try clearing your search or switching filters."
                                        }
                                    />
                                    {smartFilter === "unread" && (
                                        <div className="mt-3 flex justify-center gap-2">
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onClick={() => setSmartFilter("all")}
                                            >
                                                Show All Articles
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="primary"
                                                onClick={() => refreshAllMut.mutate()}
                                            >
                                                <RefreshCw className="h-3.5 w-3.5" /> Refresh
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <VirtualList
                                    items={articles}
                                    estimateSize={112}
                                    scrollElementRef={articleListScrollRef}
                                    getItemKey={(art) => art.id}
                                    itemClassName="border-b border-[var(--border-subtle)]/65 last:border-b-0"
                                    renderItem={(art) => {
                                        const isSelected = displayedArticle?.id === art.id;
                                        const thumb = extractFirstImage(art.sanitized_html);
                                        const feedName =
                                            art.feed_title || domainFromUrl(art.url) || "Subscription";
                                        const rel = formatRelativeTime(
                                            art.published_at ?? art.created_at,
                                            nowMs,
                                        );
                                        return (
                                            <div
                                                className={`group relative transition-colors ${
                                                    isSelected
                                                        ? "bg-[var(--accent-soft)]/70"
                                                        : "hover:bg-[var(--bg-hover)]/65"
                                                }`}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => openArticle(art, true)}
                                                    className="flex w-full cursor-pointer items-start gap-3 px-4 py-3.5 text-left active:bg-[var(--bg-hover)]"
                                                >
                                                    <div className="min-w-0 flex-1 space-y-1">
                                                        {/* Feed Source + Relative Time + Unread Dot */}
                                                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                                            {!art.is_read && (
                                                                <span
                                                                    className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                                                                    aria-label="Unread"
                                                                />
                                                            )}
                                                            <span className="truncate font-semibold text-[var(--text-secondary)]">
                                                                {feedName}
                                                            </span>
                                                            {rel && (
                                                                <>
                                                                    <span>·</span>
                                                                    <span className="shrink-0 font-mono text-[10.5px]">
                                                                        {rel}
                                                                    </span>
                                                                </>
                                                            )}
                                                            {art.is_saved && (
                                                                <Bookmark className="ml-auto h-3.5 w-3.5 shrink-0 fill-[var(--accent)] text-[var(--accent)]" />
                                                            )}
                                                        </div>

                                                        {/* Title */}
                                                        <div
                                                            className={`line-clamp-2 text-[14.5px] leading-snug sm:text-[13.5px] ${
                                                                art.is_read
                                                                    ? "font-medium text-[var(--text-secondary)]"
                                                                    : "font-bold text-[var(--text-primary)]"
                                                            }`}
                                                        >
                                                            {art.title}
                                                        </div>

                                                        {/* Clean 2-line preview snippet */}
                                                        {art.summary && (
                                                            <p className="line-clamp-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
                                                                {art.summary}
                                                            </p>
                                                        )}
                                                    </div>

                                                    {/* Crisp Square Thumbnail when article includes imagery */}
                                                    {thumb && (
                                                        <img
                                                            src={thumb}
                                                            alt=""
                                                            loading="lazy"
                                                            referrerPolicy="no-referrer"
                                                            className="mt-0.5 h-16 w-16 shrink-0 rounded-xl border border-[var(--border-subtle)]/70 object-cover bg-[var(--bg-subtle)]"
                                                        />
                                                    )}
                                                </button>

                                                {/* Quick Desktop Hover Actions */}
                                                <div className="pointer-events-none absolute top-2.5 right-2.5 hidden items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 opacity-0 shadow-sm transition group-hover:pointer-events-auto group-hover:opacity-100 lg:flex">
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            markArticleMut.mutate({
                                                                id: art.id,
                                                                patch: { is_read: !art.is_read },
                                                            });
                                                        }}
                                                        title={art.is_read ? "Mark unread" : "Mark read"}
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                    >
                                                        <Check className="h-3.5 w-3.5" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            markArticleMut.mutate({
                                                                id: art.id,
                                                                patch: { is_saved: !art.is_saved },
                                                            });
                                                        }}
                                                        title={
                                                            art.is_saved ? "Remove bookmark" : "Save article"
                                                        }
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                                    >
                                                        <Bookmark
                                                            className={`h-3.5 w-3.5 ${
                                                                art.is_saved
                                                                    ? "fill-[var(--accent)] text-[var(--accent)]"
                                                                    : ""
                                                            }`}
                                                        />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    }}
                                />
                            )}
                        </div>
                    </section>
                )}

                {/* Pane 3: Desktop Editorial Reading Pane */}
                <article
                    className={`sentinel-surface-card relative hidden min-h-0 flex-col overflow-hidden rounded-2xl lg:flex ${
                        zenMode ? "lg:col-span-12" : "lg:col-span-6 xl:col-span-6"
                    }`}
                >
                    {displayedArticle ? (
                        <>
                            {/* Reading Progress Bar */}
                            <div className="h-[2px] w-full shrink-0 bg-[var(--border-subtle)]/40">
                                <div
                                    style={{ width: `${readProgress}%` }}
                                    className="h-full bg-[var(--accent)] transition-[width] duration-150"
                                />
                            </div>

                            {/* Sticky Editorial Toolbar */}
                            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)]/75 px-4 py-2">
                                <div className="flex items-center gap-1">
                                    <button
                                        type="button"
                                        disabled={currentIndex <= 0}
                                        onClick={goPrevArticle}
                                        title="Previous article (K)"
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                    >
                                        <ChevronLeft className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        disabled={currentIndex < 0 || currentIndex >= articles.length - 1}
                                        onClick={goNextArticle}
                                        title="Next article (J)"
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                    >
                                        <ChevronRight className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setZenMode((v) => !v)}
                                        title={zenMode ? "Exit focus mode" : "Focus reading mode"}
                                        className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition ${
                                            zenMode
                                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {zenMode ? (
                                            <Minimize2 className="h-4 w-4" />
                                        ) : (
                                            <Maximize2 className="h-4 w-4" />
                                        )}
                                    </button>
                                </div>

                                <div className="flex items-center gap-1.5">
                                    {displayedArticle.url && (
                                        <button
                                            type="button"
                                            disabled={fetchFullMut.isPending}
                                            onClick={() => fetchFullMut.mutate(displayedArticle.id)}
                                            title="Extract full article text (F)"
                                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-55"
                                        >
                                            {fetchFullMut.isPending ? (
                                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                            ) : (
                                                <FileText className="h-3.5 w-3.5" />
                                            )}
                                            <span>Full Text</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() =>
                                            markArticleMut.mutate({
                                                id: displayedArticle.id,
                                                patch: { is_read: !displayedArticle.is_read },
                                            })
                                        }
                                        title="Toggle read state (M)"
                                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <Check className="h-3.5 w-3.5" />
                                        <span>{displayedArticle.is_read ? "Unread" : "Read"}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            markArticleMut.mutate({
                                                id: displayedArticle.id,
                                                patch: { is_saved: !displayedArticle.is_saved },
                                            })
                                        }
                                        title="Save article (S)"
                                        className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition ${
                                            displayedArticle.is_saved
                                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Bookmark
                                            className={`h-3.5 w-3.5 ${
                                                displayedArticle.is_saved ? "fill-[var(--accent)]" : ""
                                            }`}
                                        />
                                        <span>{displayedArticle.is_saved ? "Saved" : "Save"}</span>
                                    </button>

                                    {/* Typography Popover */}
                                    <div className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setTypoOpen((v) => !v)}
                                            title="Typography settings"
                                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition ${
                                                typoOpen
                                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <Type className="h-4 w-4" />
                                        </button>
                                        {typoOpen && renderTypographyMenu()}
                                    </div>

                                    {displayedArticle.url && (
                                        <a
                                            href={displayedArticle.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            title="Open original (O)"
                                            className="flex h-8 w-8 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                        >
                                            <ExternalLink className="h-4 w-4" />
                                        </a>
                                    )}
                                </div>
                            </div>

                            {/* Scrollable Article Content */}
                            <div
                                ref={desktopArticleScrollRef}
                                onScroll={(e) => handleArticleScroll(e.currentTarget)}
                                className="min-h-0 flex-1 overflow-y-auto"
                            >
                                {renderArticleBody(displayedArticle, false)}
                            </div>
                        </>
                    ) : (
                        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center text-sm text-[var(--text-muted)]">
                            <BookOpen className="h-8 w-8 opacity-40" />
                            <div>Select an article to start reading</div>
                        </div>
                    )}
                </article>
            </div>

            {/* ── Full-Screen Native Mobile Reader Sheet (< lg) ── */}
            {mobileReaderOpen && displayedArticle && (
                <div className="fixed inset-0 z-[88] flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] lg:hidden">
                    {/* Mobile Top Header */}
                    <div className="relative shrink-0 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)] pt-[env(safe-area-inset-top)]">
                        <div className="flex h-12 items-center justify-between gap-2 px-3">
                            <button
                                type="button"
                                onClick={() => setMobileReaderOpen(false)}
                                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[14px] font-semibold text-[var(--accent)] active:scale-95"
                            >
                                <ArrowLeft className="h-4.5 w-4.5" />
                                <span>Back</span>
                            </button>

                            <span className="min-w-0 truncate text-xs font-semibold text-[var(--text-muted)]">
                                {displayedArticle.feed_title || domainFromUrl(displayedArticle.url)}
                            </span>

                            <div className="relative flex shrink-0 items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => setTypoOpen((v) => !v)}
                                    aria-label="Reading typography"
                                    className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-full ${
                                        typoOpen
                                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <Type className="h-4.5 w-4.5" />
                                </button>
                                {typoOpen && renderTypographyMenu()}
                            </div>
                        </div>

                        {/* Thin Accent Reading Progress Line */}
                        <div className="h-[2px] w-full bg-transparent">
                            <div
                                style={{ width: `${readProgress}%` }}
                                className="h-full bg-[var(--accent)] transition-[width] duration-150"
                            />
                        </div>
                    </div>

                    {/* Swipeable Mobile Reading Scroll View */}
                    <div
                        ref={mobileArticleScrollRef}
                        onScroll={(e) => handleArticleScroll(e.currentTarget)}
                        onTouchStart={handleMobileTouchStart}
                        onTouchMove={handleMobileTouchMove}
                        onTouchEnd={handleMobileTouchEnd}
                        onTouchCancel={() => {
                            swipeStartRef.current = null;
                            setSwipeOffsetX(0);
                        }}
                        className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-y-contain"
                    >
                        <div
                            style={{
                                transform:
                                    swipeOffsetX !== 0 ? `translateX(${swipeOffsetX * 0.4}px)` : undefined,
                                transition:
                                    swipeOffsetX === 0
                                        ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)"
                                        : "none",
                            }}
                        >
                            {renderArticleBody(displayedArticle, true)}
                        </div>
                    </div>

                    {/* Floating Liquid-Glass Mobile Reader Bottom Action Dock */}
                    <div className="pointer-events-none fixed right-0 bottom-0 left-0 z-[90] flex justify-center px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                        <div className="sentinel-glass-bar pointer-events-auto flex w-full max-w-md items-center justify-between gap-1 rounded-2xl px-2 py-1.5 shadow-2xl">
                            <button
                                type="button"
                                disabled={currentIndex <= 0}
                                onClick={goPrevArticle}
                                aria-label="Previous article"
                                className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-[var(--text-primary)] active:scale-95 disabled:opacity-30"
                            >
                                <ChevronLeft className="h-5 w-5" />
                            </button>

                            <button
                                type="button"
                                disabled={fetchFullMut.isPending || !displayedArticle.url}
                                onClick={() => fetchFullMut.mutate(displayedArticle.id)}
                                aria-label="Load full article"
                                className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent-soft)]/70 px-3 text-xs font-semibold text-[var(--accent)] active:scale-95 disabled:opacity-40"
                            >
                                {fetchFullMut.isPending ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                    <FileText className="h-4 w-4" />
                                )}
                                <span>Full</span>
                            </button>

                            <button
                                type="button"
                                onClick={() =>
                                    markArticleMut.mutate({
                                        id: displayedArticle.id,
                                        patch: { is_saved: !displayedArticle.is_saved },
                                    })
                                }
                                aria-label={displayedArticle.is_saved ? "Unsave" : "Save"}
                                className={`flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl active:scale-95 ${
                                    displayedArticle.is_saved
                                        ? "text-[var(--accent)]"
                                        : "text-[var(--text-secondary)]"
                                }`}
                            >
                                <Bookmark
                                    className={`h-4.5 w-4.5 ${
                                        displayedArticle.is_saved ? "fill-[var(--accent)]" : ""
                                    }`}
                                />
                            </button>

                            <button
                                type="button"
                                onClick={() => void handleShareArticle(displayedArticle)}
                                aria-label="Share article"
                                className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] active:scale-95"
                            >
                                <Share2 className="h-4.5 w-4.5" />
                            </button>

                            {displayedArticle.url && (
                                <a
                                    href={displayedArticle.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label="Open original"
                                    className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-secondary)] active:scale-95"
                                >
                                    <ExternalLink className="h-4.5 w-4.5" />
                                </a>
                            )}

                            <button
                                type="button"
                                disabled={currentIndex < 0 || currentIndex >= articles.length - 1}
                                onClick={goNextArticle}
                                aria-label="Next article"
                                className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-[var(--text-primary)] active:scale-95 disabled:opacity-30"
                            >
                                <ChevronRight className="h-5 w-5" />
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Mobile Subscriptions Drawer Sheet (< lg) ── */}
            {mobileFeedsOpen && (
                <div className="fixed inset-0 z-[88] flex flex-col justify-end bg-black/55 backdrop-blur-xs lg:hidden">
                    <div className="flex-1" onClick={() => setMobileFeedsOpen(false)} aria-hidden="true" />
                    <div className="sentinel-elevated-panel flex max-h-[82dvh] flex-col rounded-t-3xl border-t border-[var(--border-subtle)] p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
                        <div className="mb-3 flex items-center justify-between">
                            <div className="flex items-center gap-2 text-sm font-bold">
                                <Rss className="h-4 w-4 text-[var(--accent)]" />
                                Subscriptions
                            </div>
                            <button
                                type="button"
                                onClick={() => setMobileFeedsOpen(false)}
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto">
                            {renderFeedsList(() => setMobileFeedsOpen(false))}
                        </div>
                    </div>
                </div>
            )}

            {/* Subscribe Modal with Starter Feeds */}
            <ModalDialog
                open={addOpen}
                size="md"
                onOpenChange={setAddOpen}
                title="Subscribe to RSS / Atom Feed"
                description="Paste any blog, newsletter, or website URL — Sentinel automatically discovers RSS/Atom feeds."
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
                <div className="space-y-4 text-xs">
                    <form
                        id="rss-subscribe-form"
                        onSubmit={(e) => {
                            e.preventDefault();
                            subscribeMut.mutate(undefined);
                        }}
                        className="space-y-3"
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
                                placeholder="https://arstechnica.com or https://blog.rust-lang.org/feed.xml"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 font-mono text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                        <label className="block">
                            <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                                Folder / Category
                            </span>
                            <input
                                value={feedCategory}
                                onChange={(e) => setFeedCategory(e.target.value)}
                                placeholder="Tech, News, Homelab…"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px] text-[var(--text-primary)]"
                            />
                        </label>
                    </form>

                    <div className="border-t border-[var(--border-subtle)] pt-3">
                        <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Quick-Add Popular Feeds
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {STARTER_FEEDS.map((sf) => (
                                <button
                                    key={sf.url}
                                    type="button"
                                    disabled={subscribeMut.isPending}
                                    onClick={() =>
                                        subscribeMut.mutate({
                                            url: sf.url,
                                            category: sf.category,
                                        })
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                >
                                    <Plus className="h-3 w-3" />
                                    {sf.title}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            </ModalDialog>

            {/* OPML Import Modal */}
            <ModalDialog
                open={opmlOpen}
                size="lg"
                onOpenChange={setOpmlOpen}
                title="Import OPML Subscriptions"
                description="Upload or paste an OPML file from NetNewsWire, Reeder, Feedly, Miniflux, or FreshRSS."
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
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 font-mono text-xs"
                    />
                </div>
            </ModalDialog>

            {/* Read-It-Later URL Clipper & Bookmarklet Modal */}
            <UrlClipperModal
                open={clipOpen}
                onOpenChange={setClipOpen}
                onClipped={(art) => {
                    setSelectedFeedId(null);
                    setSmartFilter("saved");
                    setActiveArticle(art);
                    invalidateFeeds();
                }}
            />
        </div>
    );
}
