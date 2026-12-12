import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    BookmarkPlus,
    Check,
    Copy,
    Highlighter,
    Link2,
    Loader2,
    StickyNote,
    Trash2,
    WifiOff,
} from "lucide-react";
import { api, type ArticleHighlight, type FeedArticle } from "../api/client";
import { toast } from "../store/toastStore";
import { Button, ModalDialog } from "./ui";

const OFFLINE_ARTICLES_KEY = "sentinel.offline_articles_v1";

export function loadOfflineArticles(): FeedArticle[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = window.localStorage.getItem(OFFLINE_ARTICLES_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as FeedArticle[]) : [];
    } catch {
        return [];
    }
}

export function saveOfflineArticle(article: FeedArticle): FeedArticle[] {
    const existing = loadOfflineArticles().filter((a) => a.id !== article.id);
    const next = [article, ...existing].slice(0, 60);
    try {
        window.localStorage.setItem(OFFLINE_ARTICLES_KEY, JSON.stringify(next));
    } catch {
        // ignore quota errors
    }
    return next;
}

export function removeOfflineArticle(articleId: string): FeedArticle[] {
    const next = loadOfflineArticles().filter((a) => a.id !== articleId);
    try {
        window.localStorage.setItem(OFFLINE_ARTICLES_KEY, JSON.stringify(next));
    } catch {
        // ignore
    }
    return next;
}

export function UrlClipperModal({
    open,
    onOpenChange,
    onClipped,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onClipped: (article: FeedArticle) => void;
}) {
    const [url, setUrl] = useState("");
    const [title, setTitle] = useState("");
    const [note, setNote] = useState("");
    const [copiedBm, setCopiedBm] = useState(false);

    const clipMut = useMutation({
        mutationFn: () =>
            api.clipUrlToReader({
                url: url.trim(),
                title: title.trim() || undefined,
                note: note.trim() || undefined,
            }),
        onSuccess: (article) => {
            setUrl("");
            setTitle("");
            setNote("");
            onOpenChange(false);
            onClipped(article);
            toast.ok(`Saved "${article.title}" to Reading List`);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not clip URL");
        },
    });

    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const bookmarkletCode = `javascript:(function(){window.open('${origin}/reader?clip_url='+encodeURIComponent(location.href)+'&clip_title='+encodeURIComponent(document.title),'_blank');})();`;

    const copyBookmarklet = async () => {
        try {
            await navigator.clipboard.writeText(bookmarkletCode);
            setCopiedBm(true);
            toast.ok("Bookmarklet copied! Create a browser bookmark and paste as URL.");
            window.setTimeout(() => setCopiedBm(false), 2500);
        } catch {
            toast.err("Clipboard copy failed");
        }
    };

    return (
        <ModalDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Save URL to Reading List"
            description="Archive any web article in clean full-text Reader Mode for distraction-free & offline reading."
            footer={
                <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button
                        variant="primary"
                        disabled={clipMut.isPending || !url.trim().startsWith("http")}
                        onClick={() => clipMut.mutate()}
                    >
                        {clipMut.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <BookmarkPlus className="h-3.5 w-3.5" />
                        )}
                        <span>{clipMut.isPending ? "Archiving…" : "Save Article"}</span>
                    </Button>
                </div>
            }
        >
            <div className="space-y-3.5 text-[12.5px]">
                <label className="block space-y-1">
                    <span className="font-semibold text-[var(--text-secondary)]">Article URL</span>
                    <div className="relative">
                        <Link2 className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[var(--text-muted)]" />
                        <input
                            type="url"
                            value={url}
                            onChange={(e) => setUrl(e.target.value)}
                            placeholder="https://example.com/long-read"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pr-3 pl-9 text-[13px] text-[var(--text-primary)]"
                            autoFocus
                        />
                    </div>
                </label>

                <label className="block space-y-1">
                    <span className="font-semibold text-[var(--text-secondary)]">
                        Custom Title <span className="font-normal text-[var(--text-muted)]">(optional)</span>
                    </span>
                    <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Auto-detected from page title"
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                    />
                </label>

                <label className="block space-y-1">
                    <span className="font-semibold text-[var(--text-secondary)]">
                        Initial Note <span className="font-normal text-[var(--text-muted)]">(optional)</span>
                    </span>
                    <textarea
                        rows={2}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Why you saved this article…"
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                    />
                </label>

                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 p-3">
                    <div className="flex items-center justify-between gap-2">
                        <div>
                            <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                1-Click Browser Bookmarklet
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)]">
                                Copy this snippet into a browser bookmark URL to clip any page directly into
                                Sentinel.
                            </p>
                        </div>
                        <Button size="sm" variant="secondary" onClick={() => void copyBookmarklet()}>
                            {copiedBm ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                            <span>{copiedBm ? "Copied" : "Copy"}</span>
                        </Button>
                    </div>
                </div>
            </div>
        </ModalDialog>
    );
}

export function ArticleNotesAndOfflinePanel({
    article,
    isOffline,
    onToggleOffline,
}: {
    article: FeedArticle;
    isOffline: boolean;
    onToggleOffline: (article: FeedArticle) => void;
}) {
    const qc = useQueryClient();
    const [open, setOpen] = useState(false);
    const [noteDraftOverride, setNoteDraftOverride] = useState<string | null>(null);
    const [highlightsOverride, setHighlightsOverride] = useState<ArticleHighlight[] | null>(null);

    const { data: noteRec } = useQuery({
        queryKey: ["article-note", article.id],
        queryFn: () => api.getArticleNote(article.id),
        staleTime: 30_000,
    });

    const draftNote = noteDraftOverride ?? noteRec?.note ?? "";
    const highlights = highlightsOverride ?? noteRec?.highlights ?? [];
    const dirty = noteDraftOverride !== null && noteDraftOverride !== (noteRec?.note ?? "");

    const saveMut = useMutation({
        mutationFn: (payload: { note: string; highlights: ArticleHighlight[] }) =>
            api.saveArticleNote(article.id, payload),
        onSuccess: (saved) => {
            qc.setQueryData(["article-note", article.id], saved);
            setNoteDraftOverride(null);
            setHighlightsOverride(null);
            toast.ok("Article notes saved");
        },
        onError: () => toast.err("Could not save notes"),
    });

    const captureSelection = () => {
        const selected = window.getSelection()?.toString().trim() ?? "";
        if (selected.length < 4) {
            toast.info("Select some text in the article first, then tap Highlight.");
            return;
        }
        const next: ArticleHighlight = {
            id: `${Date.now()}`,
            text: selected.slice(0, 800),
            note: "",
            color: "amber",
            created_at: new Date().toISOString(),
        };
        const updated = [next, ...highlights];
        setHighlightsOverride(updated);
        setOpen(true);
        saveMut.mutate({ note: draftNote, highlights: updated });
    };

    const removeHighlight = (id: string) => {
        const updated = highlights.filter((h) => h.id !== id);
        setHighlightsOverride(updated);
        saveMut.mutate({ note: draftNote, highlights: updated });
    };

    const noteCount = highlights.length + (draftNote.trim().length > 0 ? 1 : 0);

    return (
        <div className="mt-6 space-y-2.5 border-t border-[var(--border-subtle)]/75 pt-4">
            <div className="flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    onClick={() => setOpen((v) => !v)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                        open || noteCount > 0
                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    <StickyNote className="h-3.5 w-3.5" />
                    <span>Notes &amp; Highlights{noteCount > 0 ? ` (${noteCount})` : ""}</span>
                </button>

                <button
                    type="button"
                    onClick={captureSelection}
                    title="Highlight currently selected passage in this article"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--status-warn)]/60 hover:text-[var(--status-warn)]"
                >
                    <Highlighter className="h-3.5 w-3.5" />
                    <span>Highlight Selection</span>
                </button>

                <button
                    type="button"
                    onClick={() => onToggleOffline(article)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                        isOffline
                            ? "border-[var(--status-ok)]/50 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    <WifiOff className="h-3.5 w-3.5" />
                    <span>{isOffline ? "Saved Offline" : "Save Offline"}</span>
                </button>
            </div>

            {open && (
                <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5">
                    {highlights.length > 0 && (
                        <div className="space-y-2">
                            <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                Highlights
                            </div>
                            {highlights.map((h) => (
                                <div
                                    key={h.id}
                                    className="flex items-start justify-between gap-2 rounded-xl border-l-3 border-[var(--status-warn)] bg-[var(--status-warn-bg)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                                >
                                    <blockquote className="italic">“{h.text}”</blockquote>
                                    <button
                                        type="button"
                                        onClick={() => removeHighlight(h.id)}
                                        aria-label="Remove highlight"
                                        className="shrink-0 cursor-pointer p-1 text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                            <span className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                                Personal Note
                            </span>
                            {dirty && (
                                <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={saveMut.isPending}
                                    onClick={() => saveMut.mutate({ note: draftNote, highlights })}
                                >
                                    {saveMut.isPending ? "Saving…" : "Save Note"}
                                </Button>
                            )}
                        </div>
                        <textarea
                            rows={3}
                            value={draftNote}
                            onChange={(e) => setNoteDraftOverride(e.target.value)}
                            placeholder="Jot takeaways, quotes, or follow-ups for this article…"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                        />
                    </div>
                </div>
            )}
        </div>
    );
}
