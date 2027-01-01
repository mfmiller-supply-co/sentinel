import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
    AlertTriangle,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    BookOpen,
    Calendar,
    Check,
    ChevronDown,
    ChevronRight,
    Clock,
    Columns2,
    Eye,
    FileCode2,
    FilePlus2,
    FileText,
    Filter,
    ImagePlus,
    Link2,
    ListTree,
    Menu,
    Pencil,
    RefreshCw,
    Save,
    Search,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import {
    runbookApi,
    type RunbookCategoryGroup,
    type RunbookPageDetail,
    type RunbookPageSummary,
} from "../api/runbookApi";
import { RunbookMarkdown, cleanHeadingLabel, slugifyHeading } from "../components/RunbookMarkdown";
import {
    InlineTagAdder,
    RunbookTagEditorInput,
    RunbookTagPill,
    getCategoryColorVar,
} from "../components/RunbookTags";
import { Badge, Button, KbdChord, ModalDialog } from "../components/ui";
import { isAssistantOrApiRoute, useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";

const STANDARD_CATEGORIES = [
    "Overview",
    "Networking",
    "Security",
    "Storage",
    "Compute",
    "Media",
    "Operations",
    "Planning",
];

function extractLiveHeadings(markdown: string): Array<{ level: number; text: string; id: string }> {
    const out: Array<{ level: number; text: string; id: string }> = [];
    const seen = new Map<string, number>();
    let inFence = false;
    let marker = "";
    for (const raw of markdown.split("\n")) {
        const trimmed = raw.trim();
        if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
            const m = trimmed.startsWith("```") ? "```" : "~~~";
            if (!inFence) {
                inFence = true;
                marker = m;
            } else if (marker === m) {
                inFence = false;
                marker = "";
            }
            continue;
        }
        if (inFence) continue;
        const match = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
        if (!match) continue;
        const level = match[1]?.length ?? 2;
        const text = match[2] ?? "";
        const base = slugifyHeading(text);
        const count = seen.get(base) ?? 0;
        const id = count === 0 ? base : `${base}-${count}`;
        seen.set(base, count + 1);
        out.push({ level, text, id });
    }
    return out;
}

function formatBytesCompact(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
}

function estimateReadMinutes(body: string): number {
    const words = body.trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 210));
}

function formatDisplayDate(isoDate: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
    if (!m) return isoDate;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(d.getTime())) return isoDate;
    return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

interface EditorDraft {
    title: string;
    category: string;
    order: string;
    summary: string;
    tags: string[];
    body: string;
}

function RunbookEditorPane({
    page,
    allKnownTags,
    saving,
    uploading,
    onSave,
    onCancel,
    onUploadFiles,
    onNavigatePage,
    onDirtyChange,
}: {
    page: RunbookPageDetail;
    allKnownTags: string[];
    saving: boolean;
    uploading: boolean;
    onSave: (draft: EditorDraft) => void;
    onCancel: () => void;
    onUploadFiles: (files: File[], insertAtCursor: (snippet: string) => void) => Promise<void>;
    onNavigatePage: (target: string, anchor?: string) => void;
    onDirtyChange: (dirty: boolean) => void;
}) {
    const [title, setTitle] = useState(page.title);
    const [category, setCategory] = useState(page.category);
    const [order, setOrder] = useState(String(page.order));
    const [summary, setSummary] = useState(page.summary);
    const [tags, setTags] = useState<string[]>(page.tags);
    const [body, setBody] = useState(page.body);
    const [viewMode, setViewMode] = useState<"split" | "edit" | "preview">("split");
    const [dragOver, setDragOver] = useState(false);

    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const assetInputRef = useRef<HTMLInputElement | null>(null);

    const isDirty =
        title !== page.title ||
        category !== page.category ||
        order !== String(page.order) ||
        summary !== page.summary ||
        tags.join("|") !== page.tags.join("|") ||
        body !== page.body;

    useEffect(() => {
        onDirtyChange(isDirty);
    }, [isDirty, onDirtyChange]);

    const insertAtCursor = useCallback((snippet: string) => {
        const el = textareaRef.current;
        if (!el) {
            setBody((prev) => `${prev}${prev.endsWith("\n") ? "" : "\n"}${snippet}\n`);
            return;
        }
        const start = el.selectionStart ?? el.value.length;
        const end = el.selectionEnd ?? el.value.length;
        setBody((prev) => {
            const before = prev.slice(0, start);
            const after = prev.slice(end);
            const padBefore = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
            const padAfter = after.length > 0 && !after.startsWith("\n") ? "\n" : "";
            return `${before}${padBefore}${snippet}${padAfter}${after}`;
        });
    }, []);

    const triggerSave = useCallback(() => {
        onSave({ title, category, order, summary, tags, body });
    }, [onSave, title, category, order, summary, tags, body]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                triggerSave();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [triggerSave]);

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) {
            void onUploadFiles(files, insertAtCursor);
        }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const items = Array.from(e.clipboardData.items);
        const pastedFiles: File[] = [];
        for (const item of items) {
            if (item.kind === "file") {
                const f = item.getAsFile();
                if (f) pastedFiles.push(f);
            }
        }
        if (pastedFiles.length > 0) {
            e.preventDefault();
            void onUploadFiles(pastedFiles, insertAtCursor);
        }
    };

    return (
        <div
            onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className={`space-y-4 rounded-2xl border p-4 transition-colors sm:p-6 ${
                dragOver
                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/20"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            }`}
        >
            {/* Editor Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)]/80 pb-3.5">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[12px] font-semibold text-[var(--text-primary)]">
                        <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {page.filename}
                    </span>
                    {isDirty && <Badge tone="warn">Unsaved</Badge>}
                    {uploading && <Badge tone="info">Uploading…</Badge>}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-0.5 text-[11.5px] font-semibold">
                        {(
                            [
                                { id: "edit", label: "Edit", Icon: FileCode2 },
                                { id: "split", label: "Split", Icon: Columns2 },
                                { id: "preview", label: "Preview", Icon: Eye },
                            ] as const
                        ).map(({ id, label, Icon }) => (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setViewMode(id)}
                                className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 transition ${
                                    viewMode === id
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon className="h-3.5 w-3.5" />
                                <span className={id === "split" ? "hidden sm:inline" : ""}>{label}</span>
                            </button>
                        ))}
                    </div>

                    <input
                        ref={assetInputRef}
                        type="file"
                        multiple
                        accept=".png,.jpg,.jpeg,.webp,.svg,.pdf,.md"
                        className="hidden"
                        onChange={(e) => {
                            const files = Array.from(e.target.files ?? []);
                            e.target.value = "";
                            if (files.length > 0) {
                                void onUploadFiles(files, insertAtCursor);
                            }
                        }}
                    />
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={uploading}
                        onClick={() => assetInputRef.current?.click()}
                    >
                        <ImagePlus className="h-3.5 w-3.5" />
                        <span>Insert Asset</span>
                    </Button>
                    <Button size="sm" variant="ghost" onClick={onCancel}>
                        Cancel
                    </Button>
                    <Button size="sm" variant="primary" disabled={saving} onClick={triggerSave}>
                        <Save className="h-3.5 w-3.5" />
                        <span>{saving ? "Saving…" : "Save"}</span>
                        <span className="hidden md:inline-flex">
                            <KbdChord keys={["⌘", "S"]} />
                        </span>
                    </Button>
                </div>
            </div>

            {/* Frontmatter Metadata Fields */}
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/55 p-3.5 sm:grid-cols-12">
                <label className="space-y-1 sm:col-span-6">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        Title
                    </span>
                    <input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>

                <label className="space-y-1 sm:col-span-4">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        Category
                    </span>
                    <input
                        list="runbook-categories"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <datalist id="runbook-categories">
                        {STANDARD_CATEGORIES.map((c) => (
                            <option key={c} value={c} />
                        ))}
                    </datalist>
                </label>

                <label className="space-y-1 sm:col-span-2">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        Order
                    </span>
                    <input
                        type="number"
                        value={order}
                        onChange={(e) => setOrder(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>

                <label className="space-y-1 sm:col-span-12">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        Summary
                    </span>
                    <input
                        value={summary}
                        onChange={(e) => setSummary(e.target.value)}
                        placeholder="One-line summary shown under the page title…"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>

                <div className="space-y-1 sm:col-span-12">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        Tags
                    </span>
                    <RunbookTagEditorInput tags={tags} allKnownTags={allKnownTags} onChange={setTags} />
                </div>
            </div>

            {/* Split / Single Editor + Preview */}
            <div
                className={`grid gap-4 ${
                    viewMode === "split" ? "grid-cols-1 xl:grid-cols-2" : "grid-cols-1"
                }`}
            >
                {viewMode !== "preview" && (
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                            <span>Markdown Body · Drag &amp; drop or paste images/PDFs into _assets/</span>
                            <span className="font-mono tabular-nums">
                                {body.length.toLocaleString()} chars
                            </span>
                        </div>
                        <textarea
                            ref={textareaRef}
                            value={body}
                            onChange={(e) => setBody(e.target.value)}
                            onPaste={handlePaste}
                            rows={26}
                            spellCheck={false}
                            className="min-h-[540px] w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] p-4 font-mono text-[13px] leading-[1.65] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>
                )}

                {viewMode !== "edit" && (
                    <div className="min-h-[540px] overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-5 sm:p-6">
                        <div className="mb-4 border-b border-[var(--border-subtle)]/70 pb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                            Live Preview
                        </div>
                        <RunbookMarkdown markdown={body} pageTitle={title} onNavigatePage={onNavigatePage} />
                    </div>
                )}
            </div>
        </div>
    );
}

export function RunbookPage({ initialSlug }: { initialSlug?: string }) {
    const navigate = useNavigate();
    const qc = useQueryClient();

    const [searchInput, setSearchInput] = useState("");
    const [debouncedQuery, setDebouncedQuery] = useState("");
    const [selectedTag, setSelectedTag] = useState<string | null>(null);
    const [showAllFilterTags, setShowAllFilterTags] = useState(false);
    const [editMode, setEditMode] = useState(false);
    const [editorDirty, setEditorDirty] = useState(false);
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [mobileTocOpen, setMobileTocOpen] = useState(false);
    const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
    const [copiedLink, setCopiedLink] = useState(false);
    const [newPageOpen, setNewPageOpen] = useState(false);
    const [newTitle, setNewTitle] = useState("");
    const [newCategory, setNewCategory] = useState("Operations");
    const [newOrder, setNewOrder] = useState("10");
    const [newSummary, setNewSummary] = useState("");
    const [newTags, setNewTags] = useState<string[]>([]);
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [uploading, setUploading] = useState(false);

    const mdUploadRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 180);
        return () => window.clearTimeout(t);
    }, [searchInput]);

    const listQuery = useQuery({
        queryKey: ["runbook-pages", debouncedQuery],
        queryFn: () => runbookApi.listPages(debouncedQuery ? { q: debouncedQuery } : undefined),
        staleTime: 15_000,
    });

    const fullIndexQuery = useQuery({
        queryKey: ["runbook-pages", ""],
        queryFn: () => runbookApi.listPages(),
        staleTime: 30_000,
    });

    const listData = listQuery.data;
    const allPages = useMemo(
        () => fullIndexQuery.data?.pages ?? listData?.pages ?? [],
        [fullIndexQuery.data?.pages, listData?.pages],
    );

    // Aggregate all tags across the entire Runbook with frequency counts
    const tagStats = useMemo(() => {
        const counts = new Map<string, number>();
        for (const p of allPages) {
            for (const rawTag of p.tags) {
                const clean = rawTag.trim();
                if (!clean) continue;
                counts.set(clean, (counts.get(clean) ?? 0) + 1);
            }
        }
        return Array.from(counts.entries())
            .map(([tag, count]) => ({ tag, count }))
            .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    }, [allPages]);

    const allKnownTags = useMemo(() => tagStats.map((t) => t.tag), [tagStats]);

    // Apply active tag filter cleanly on top of search categories
    const filteredCategories: RunbookCategoryGroup[] = useMemo(() => {
        const source = listData?.categories ?? [];
        if (!selectedTag) return source;
        const needle = selectedTag.toLowerCase();
        return source
            .map((g) => ({
                category: g.category,
                pages: g.pages.filter((p) => p.tags.some((t) => t.toLowerCase() === needle)),
            }))
            .filter((g) => g.pages.length > 0);
    }, [listData?.categories, selectedTag]);

    const filteredTotal = useMemo(
        () => filteredCategories.reduce((sum, g) => sum + g.pages.length, 0),
        [filteredCategories],
    );

    const activeSlug = useMemo(() => {
        if (initialSlug && initialSlug.trim()) return initialSlug.trim();
        const firstHome = allPages.find((p) => p.is_home);
        return firstHome?.slug ?? allPages[0]?.slug ?? "home";
    }, [initialSlug, allPages]);

    const pageQuery = useQuery({
        queryKey: ["runbook-page", activeSlug],
        queryFn: () => runbookApi.getPage(activeSlug),
        enabled: Boolean((fullIndexQuery.data?.available ?? listData?.available) && activeSlug),
        retry: false,
    });

    const page = pageQuery.data ?? null;

    const pageTitle = page?.title ?? null;
    const pageCategory = page?.category ?? undefined;

    useEffect(() => {
        if (activeSlug) {
            useAppContextStore.getState().setEntity({
                kind: "runbook_page",
                id: activeSlug,
                label: pageTitle ?? activeSlug,
                subtitle: pageCategory,
            });
        } else {
            useAppContextStore.getState().setEntity(null);
        }
    }, [activeSlug, pageCategory, pageTitle]);

    useEffect(() => {
        return () => {
            if (typeof window !== "undefined" && isAssistantOrApiRoute(window.location.pathname)) return;
            useAppContextStore.getState().setEntity(null);
        };
    }, []);

    // Sequential Prev / Next navigation across the ordered runbook
    const { prevPage, nextPage } = useMemo(() => {
        const idx = allPages.findIndex((p) => p.slug === activeSlug);
        if (idx < 0) return { prevPage: null, nextPage: null };
        return {
            prevPage: idx > 0 ? (allPages[idx - 1] ?? null) : null,
            nextPage: idx < allPages.length - 1 ? (allPages[idx + 1] ?? null) : null,
        };
    }, [allPages, activeSlug]);

    const saveMut = useMutation({
        mutationFn: ({ slug, draft }: { slug: string; draft: EditorDraft }) => {
            const parsedOrder = Number.parseInt(draft.order, 10);
            return runbookApi.updatePage(slug, {
                slug,
                title: draft.title.trim(),
                category: draft.category.trim() || "General",
                order: Number.isFinite(parsedOrder) ? parsedOrder : undefined,
                summary: draft.summary.trim(),
                tags: draft.tags,
                body: draft.body,
            });
        },
        onSuccess: (saved) => {
            qc.setQueryData(["runbook-page", saved.slug], saved);
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            setEditorDirty(false);
            setEditMode(false);
            toast.ok(`Saved ${saved.filename} to NAS`);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to save runbook page");
        },
    });

    // Quick inline tag add/remove mutation (saves straight to NAS without leaving reading view!)
    const quickTagsMut = useMutation({
        mutationFn: ({ targetPage, nextTags }: { targetPage: RunbookPageDetail; nextTags: string[] }) =>
            runbookApi.updatePage(targetPage.slug, {
                slug: targetPage.slug,
                title: targetPage.title,
                category: targetPage.category,
                order: targetPage.order,
                summary: targetPage.summary,
                tags: nextTags,
                body: targetPage.body,
            }),
        onSuccess: (saved) => {
            qc.setQueryData(["runbook-page", saved.slug], saved);
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            toast.ok("Tags updated");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not update tags");
        },
    });

    const createMut = useMutation({
        mutationFn: () => {
            const title = newTitle.trim();
            const parsedOrder = Number.parseInt(newOrder, 10);
            return runbookApi.createPage({
                title,
                category: newCategory.trim() || "General",
                order: Number.isFinite(parsedOrder) ? parsedOrder : 10,
                summary: newSummary.trim(),
                tags: newTags,
                body: `# ${title}\n\n`,
            });
        },
        onSuccess: (created) => {
            setNewPageOpen(false);
            setNewTitle("");
            setNewSummary("");
            setNewTags([]);
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            qc.setQueryData(["runbook-page", created.slug], created);
            setEditMode(true);
            void navigate({ to: "/runbook/$slug", params: { slug: created.slug } });
            toast.ok(`Created ${created.filename}`);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to create page");
        },
    });

    const deleteMut = useMutation({
        mutationFn: ({ slug, force }: { slug: string; force: boolean }) => runbookApi.deletePage(slug, force),
        onSuccess: (res) => {
            setDeleteConfirmOpen(false);
            setEditMode(false);
            setEditorDirty(false);
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            void navigate({ to: "/runbook" });
            toast.ok(`Deleted ${res.filename}`);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to delete page");
        },
    });

    const toggleTagFilter = useCallback((tag: string, openMobileSheetIfNarrow = false) => {
        setSelectedTag((prev) => {
            const next = prev && prev.toLowerCase() === tag.toLowerCase() ? null : tag;
            if (
                next &&
                openMobileSheetIfNarrow &&
                typeof window !== "undefined" &&
                window.innerWidth < 1024
            ) {
                setMobileDrawerOpen(true);
            }
            return next;
        });
    }, []);

    const selectSlug = useCallback(
        (target: string, anchor?: string) => {
            if (editMode && editorDirty) {
                const ok = window.confirm("You have unsaved edits. Discard changes and switch pages?");
                if (!ok) return;
            }
            const cleanTarget = target.trim().replace(/^\.\//, "");
            const matched = allPages.find(
                (p) =>
                    p.slug.toLowerCase() === cleanTarget.toLowerCase() ||
                    p.filename.toLowerCase() === cleanTarget.toLowerCase() ||
                    p.filename.replace(/\.md$/i, "").toLowerCase() ===
                        cleanTarget.replace(/\.md$/i, "").toLowerCase(),
            );
            const resolvedSlug = matched?.slug ?? cleanTarget.replace(/\.md$/i, "");

            setEditMode(false);
            setEditorDirty(false);
            setMobileDrawerOpen(false);
            setMobileTocOpen(false);
            void navigate({ to: "/runbook/$slug", params: { slug: resolvedSlug } });

            if (anchor) {
                window.setTimeout(() => {
                    document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
                }, 140);
            } else {
                document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" });
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
        },
        [editMode, editorDirty, allPages, navigate],
    );

    const handleUploadFiles = useCallback(
        async (files: File[], insertAtCursor?: (snippet: string) => void) => {
            if (files.length === 0) return;
            setUploading(true);
            try {
                const mdFiles = files.filter((f) => f.name.toLowerCase().endsWith(".md"));
                let overwrite = false;
                if (mdFiles.length > 0 && allPages.length > 0) {
                    const existingNames = new Set(allPages.map((p) => p.filename.toLowerCase()));
                    const colliding = mdFiles.filter((f) => existingNames.has(f.name.toLowerCase()));
                    if (colliding.length > 0) {
                        const ok = window.confirm(
                            `Overwrite existing file${colliding.length === 1 ? "" : "s"} (${colliding.map((f) => f.name).join(", ")})?`,
                        );
                        if (!ok) return;
                        overwrite = true;
                    }
                }

                const res = await runbookApi.uploadFiles(files, overwrite);
                let insertedCount = 0;
                let uploadedPageSlug: string | null = null;
                for (const item of res.uploaded) {
                    if (item.kind === "asset" && item.markdown && insertAtCursor) {
                        insertAtCursor(item.markdown);
                        insertedCount += 1;
                    } else if (item.kind === "page" && item.slug) {
                        uploadedPageSlug = item.slug;
                    }
                }

                void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
                if (insertedCount > 0) {
                    toast.ok(
                        `Uploaded ${insertedCount} asset${insertedCount === 1 ? "" : "s"} into _assets/`,
                    );
                }
                if (uploadedPageSlug) {
                    toast.ok(`Uploaded ${mdFiles.length} Markdown page${mdFiles.length === 1 ? "" : "s"}`);
                    void navigate({ to: "/runbook/$slug", params: { slug: uploadedPageSlug } });
                }
            } catch (err) {
                toast.err(err instanceof Error ? err.message : "Upload failed");
            } finally {
                setUploading(false);
            }
        },
        [allPages, navigate, qc],
    );

    // Keyboard shortcut: Cmd/Ctrl+E toggles edit mode when reading
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e" && page && !newPageOpen) {
                e.preventDefault();
                setEditMode((v) => !v);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [page, newPageOpen]);

    // Clean TOC headings (H2 + H3, stripped of raw Markdown punctuation)
    const tocHeadings = useMemo(() => {
        if (!page) return [];
        const base = page.headings.length > 0 ? page.headings : extractLiveHeadings(page.body);
        return base
            .filter((h) => h.level >= 2 && h.level <= 3)
            .map((h) => ({
                ...h,
                label: cleanHeadingLabel(h.text),
            }));
    }, [page]);

    const resolvedActiveHeading =
        activeHeadingId && tocHeadings.some((h) => h.id === activeHeadingId)
            ? activeHeadingId
            : (tocHeadings[0]?.id ?? null);

    useEffect(() => {
        if (editMode || tocHeadings.length === 0) return;
        const elements = tocHeadings
            .map((h) => document.getElementById(h.id))
            .filter((el): el is HTMLElement => el !== null);
        if (elements.length === 0) return;

        const observer = new IntersectionObserver(
            (entries) => {
                const visible = entries
                    .filter((e) => e.isIntersecting)
                    .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
                if (visible[0]?.target.id) {
                    setActiveHeadingId(visible[0].target.id);
                }
            },
            { rootMargin: "-72px 0px -68% 0px", threshold: [0, 0.25, 1] },
        );
        for (const el of elements) observer.observe(el);
        return () => observer.disconnect();
    }, [editMode, tocHeadings]);

    const scrollToHeading = (id: string) => {
        setActiveHeadingId(id);
        setMobileTocOpen(false);
        document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    const handleCopyPageUrl = () => {
        if (typeof window === "undefined") return;
        void navigator.clipboard.writeText(window.location.href).then(() => {
            setCopiedLink(true);
            toast.ok("Copied page link");
            window.setTimeout(() => setCopiedLink(false), 1600);
        });
    };

    const visibleFilterTags = showAllFilterTags ? tagStats : tagStats.slice(0, 8);

    const renderSidebarHeaderAndFilters = () => (
        <div className="shrink-0 space-y-3">
            {/* Sidebar Header */}
            <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                        Runbook
                    </span>
                    {listData?.available && (
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                            {filteredTotal}
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        disabled={!listData?.available}
                        onClick={() => {
                            setMobileDrawerOpen(false);
                            setNewPageOpen(true);
                        }}
                        title="New Runbook page"
                        aria-label="New Runbook page"
                        className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2.5 text-[12px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] disabled:opacity-40"
                    >
                        <FilePlus2 className="h-3.5 w-3.5" />
                        <span>New</span>
                    </button>
                    <button
                        type="button"
                        disabled={!listData?.available || uploading}
                        onClick={() => mdUploadRef.current?.click()}
                        title="Upload Markdown (.md) files"
                        aria-label="Upload Markdown files"
                        className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)] disabled:opacity-40"
                    >
                        <Upload className="h-3.5 w-3.5" />
                    </button>
                </div>
            </div>

            {/* Clean Search Input */}
            <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search pages or content…"
                    aria-label="Search runbook pages"
                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 pr-7 pl-8 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition focus:border-[var(--accent)] focus:outline-none"
                />
                {searchInput && (
                    <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => setSearchInput("")}
                        className="absolute top-1/2 right-2 flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>

            {/* Colorful Tag Filter Strip */}
            {tagStats.length > 0 && (
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/65 bg-[var(--bg-canvas)]/45 p-2.5">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-[0.09em] text-[var(--text-muted)]">
                            <Filter className="h-3 w-3 text-[var(--accent)]/85" />
                            <span>Filter by tag</span>
                        </span>
                        {selectedTag ? (
                            <button
                                type="button"
                                onClick={() => setSelectedTag(null)}
                                className="cursor-pointer text-[11px] font-semibold text-[var(--accent)] hover:underline"
                            >
                                Clear
                            </button>
                        ) : tagStats.length > 8 ? (
                            <button
                                type="button"
                                onClick={() => setShowAllFilterTags((v) => !v)}
                                className="cursor-pointer text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                {showAllFilterTags ? "Less" : `+${tagStats.length - 8} more`}
                            </button>
                        ) : null}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                        {visibleFilterTags.map(({ tag, count }) => {
                            const isSelected =
                                selectedTag !== null && selectedTag.toLowerCase() === tag.toLowerCase();
                            return (
                                <RunbookTagPill
                                    key={tag}
                                    tag={tag}
                                    count={count}
                                    size="xs"
                                    active={isSelected}
                                    onClick={() => toggleTagFilter(tag)}
                                />
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );

    const renderSidebarNavList = (mobile = false) => (
        <nav
            aria-label="Runbook pages"
            className={`min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pr-1 ${
                mobile ? "pb-[max(2.5rem,env(safe-area-inset-bottom,0px))]" : ""
            }`}
        >
            {filteredCategories.map((group) => {
                const catColor = getCategoryColorVar(group.category);
                return (
                    <div key={group.category} className="space-y-1">
                        <div className="flex items-center gap-1.5 px-2 pb-0.5 text-[10.5px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]/90">
                            <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ backgroundColor: `var(${catColor})` }}
                            />
                            <span>{group.category}</span>
                        </div>
                        <div className="space-y-0.5 border-l border-[var(--border-subtle)]/65 pl-2">
                            {group.pages.map((item: RunbookPageSummary) => {
                                const isActive = item.slug === activeSlug;
                                return (
                                    <button
                                        key={item.slug}
                                        type="button"
                                        onClick={() => selectSlug(item.slug)}
                                        className={`relative -ml-[9px] w-[calc(100%+9px)] cursor-pointer rounded-r-lg border-l-2 pr-2.5 pl-3 text-left transition ${
                                            mobile ? "min-h-[42px] py-2" : "py-1.5"
                                        } ${
                                            isActive
                                                ? "border-l-[var(--accent)] bg-[var(--accent-soft)]/70 text-[var(--text-primary)]"
                                                : "border-l-transparent text-[var(--text-secondary)] hover:border-l-[var(--border-strong)] hover:bg-[var(--bg-subtle)]/55 hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <div
                                            className={`leading-[1.35] ${mobile ? "text-[14px]" : "text-[13px]"} ${
                                                isActive
                                                    ? "font-semibold text-[var(--accent)]"
                                                    : "font-medium"
                                            }`}
                                        >
                                            {item.title}
                                        </div>
                                        {item.snippet && (
                                            <div className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-[var(--text-muted)]">
                                                {item.snippet}
                                            </div>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                );
            })}

            {listData?.available && filteredTotal === 0 && (
                <div className="space-y-2 rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-[12px] text-[var(--text-muted)]">
                    <div>
                        {selectedTag && debouncedQuery
                            ? `No pages with tag “${selectedTag}” matched “${debouncedQuery}”.`
                            : selectedTag
                              ? `No pages tagged “${selectedTag}”.`
                              : debouncedQuery
                                ? `No pages matched “${debouncedQuery}”.`
                                : "No Markdown files found yet."}
                    </div>
                    {(selectedTag || debouncedQuery) && (
                        <button
                            type="button"
                            onClick={() => {
                                setSelectedTag(null);
                                setSearchInput("");
                            }}
                            className="cursor-pointer font-semibold text-[var(--accent)] hover:underline"
                        >
                            Reset filters
                        </button>
                    )}
                </div>
            )}
        </nav>
    );

    const renderSidebarContent = () => (
        <div className="flex min-h-0 flex-1 flex-col gap-3.5">
            {renderSidebarHeaderAndFilters()}
            {renderSidebarNavList(false)}
        </div>
    );

    const pageCategoryColor = page ? getCategoryColorVar(page.category) : "--accent";

    return (
        <div className="mx-auto w-full max-w-[1600px] min-w-0 space-y-4">
            <input
                ref={mdUploadRef}
                type="file"
                multiple
                accept=".md,text/markdown"
                className="hidden"
                onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    if (files.length > 0) void handleUploadFiles(files);
                }}
            />

            {/* Graceful Degraded Banner if NAS mount is temporarily unreachable */}
            {listData && !listData.available && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-4 py-3 text-[13px]">
                    <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[var(--status-warn)]" />
                        <div>
                            <div className="font-semibold text-[var(--text-primary)]">
                                Runbook storage unavailable ({listData.root_dir})
                            </div>
                            <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                                {listData.error ??
                                    "The NAS share may be rebooting or unmounted. Sentinel will reconnect automatically once reachable."}
                            </div>
                        </div>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => void listQuery.refetch()}>
                        <RefreshCw className="h-3.5 w-3.5" />
                        Retry
                    </Button>
                </div>
            )}

            {/* Mobile & Tablet Compact Control Bar (< lg) */}
            <div className="space-y-2 lg:hidden">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setMobileDrawerOpen(true)}
                            className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-semibold text-[var(--text-primary)]"
                        >
                            <Menu className="h-4 w-4 text-[var(--accent)]" />
                            <span>Pages</span>
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                {filteredTotal}
                            </span>
                            {selectedTag && (
                                <span
                                    className="h-2 w-2 rounded-full"
                                    style={{ backgroundColor: "var(--accent)" }}
                                />
                            )}
                        </button>

                        {!editMode && tocHeadings.length > 0 && (
                            <button
                                type="button"
                                onClick={() => setMobileTocOpen((v) => !v)}
                                aria-expanded={mobileTocOpen}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-medium text-[var(--text-secondary)]"
                            >
                                <ListTree className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span>On this page</span>
                                <ChevronDown
                                    className={`h-3.5 w-3.5 transition-transform ${mobileTocOpen ? "rotate-180" : ""}`}
                                />
                            </button>
                        )}
                    </div>

                    {page && !editMode && (
                        <Button size="sm" variant="secondary" onClick={() => setEditMode(true)}>
                            <Pencil className="h-3.5 w-3.5" />
                            <span>Edit</span>
                        </Button>
                    )}
                </div>

                {/* Active Tag Filter Pill Banner on Mobile */}
                {selectedTag && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[12px]">
                        <div className="flex items-center gap-2">
                            <span className="text-[var(--text-muted)]">Filtered by</span>
                            <RunbookTagPill
                                tag={selectedTag}
                                size="xs"
                                active
                                onRemove={() => setSelectedTag(null)}
                            />
                        </div>
                        <button
                            type="button"
                            onClick={() => setMobileDrawerOpen(true)}
                            className="cursor-pointer font-semibold text-[var(--accent)]"
                        >
                            View {filteredTotal} →
                        </button>
                    </div>
                )}

                {/* Collapsible Mobile/Tablet TOC Panel */}
                {!editMode && mobileTocOpen && tocHeadings.length > 0 && (
                    <div className="max-h-[50dvh] overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                        <nav
                            aria-label="On this page"
                            className="space-y-1 border-l border-[var(--border-subtle)] pl-3"
                        >
                            {tocHeadings.map((h) => {
                                const active = resolvedActiveHeading === h.id;
                                return (
                                    <button
                                        key={h.id}
                                        type="button"
                                        onClick={() => scrollToHeading(h.id)}
                                        className={`block w-full cursor-pointer py-1 text-left text-[12.5px] leading-snug ${
                                            h.level >= 3 ? "pl-3 text-[12px]" : ""
                                        } ${
                                            active
                                                ? "font-semibold text-[var(--accent)]"
                                                : "text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {h.label}
                                    </button>
                                );
                            })}
                        </nav>
                    </div>
                )}
            </div>

            {/* 3-Column Editorial Docs Layout: Left Tree + Tags | Center Reading/Edit Canvas | Right Sticky TOC (2xl+) */}
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[248px_minmax(0,1fr)] 2xl:grid-cols-[248px_minmax(0,1fr)_216px]">
                {/* Desktop Left Sidebar */}
                <aside className="sticky top-4 hidden max-h-[calc(100dvh-6.5rem)] flex-col rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/85 p-3.5 lg:flex">
                    {renderSidebarContent()}
                </aside>

                {/* Center Article or Split Editor */}
                <div className="min-w-0">
                    {pageQuery.isLoading ? (
                        <div className="sentinel-surface-card space-y-4 rounded-2xl p-6 sm:p-9">
                            <div className="sentinel-shimmer h-4 w-32 rounded-md" />
                            <div className="sentinel-shimmer h-8 w-80 rounded-lg" />
                            <div className="sentinel-shimmer h-4 w-full max-w-lg rounded-md" />
                            <div className="sentinel-shimmer mt-4 h-48 w-full rounded-xl" />
                        </div>
                    ) : !page ? (
                        <div className="sentinel-surface-card flex flex-col items-center justify-center gap-3 rounded-2xl px-6 py-16 text-center">
                            <BookOpen className="h-8 w-8 text-[var(--accent)]" />
                            <div className="text-[16px] font-semibold text-[var(--text-primary)]">
                                {listData?.available
                                    ? "Select or create a Runbook page"
                                    : "Waiting for Runbook folder"}
                            </div>
                            <p className="max-w-md text-[13.5px] leading-relaxed text-[var(--text-muted)]">
                                Infrastructure Runbook pages live as plain Markdown files with YAML
                                frontmatter and stay in sync between Sentinel, your NAS, and MCP agents.
                            </p>
                            {listData?.available && (
                                <Button variant="primary" size="sm" onClick={() => setNewPageOpen(true)}>
                                    <FilePlus2 className="h-3.5 w-3.5" />
                                    Create First Page
                                </Button>
                            )}
                        </div>
                    ) : editMode ? (
                        <RunbookEditorPane
                            key={`${page.slug}:${page.mtime}`}
                            page={page}
                            allKnownTags={allKnownTags}
                            saving={saveMut.isPending}
                            uploading={uploading}
                            onSave={(draft) => saveMut.mutate({ slug: page.slug, draft })}
                            onCancel={() => {
                                if (editorDirty && !window.confirm("Discard unsaved edits?")) return;
                                setEditorDirty(false);
                                setEditMode(false);
                            }}
                            onUploadFiles={handleUploadFiles}
                            onNavigatePage={selectSlug}
                            onDirtyChange={setEditorDirty}
                        />
                    ) : (
                        <article className="sentinel-surface-card rounded-2xl px-5 py-6 sm:px-8 sm:py-7">
                            {/* Top Breadcrumb + Utility Row */}
                            <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-muted)]">
                                    <button
                                        type="button"
                                        onClick={() => selectSlug("home")}
                                        className="cursor-pointer transition hover:text-[var(--text-primary)]"
                                    >
                                        Runbook
                                    </button>
                                    <ChevronRight className="h-3.5 w-3.5 opacity-60" />
                                    <span
                                        className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold"
                                        style={{
                                            borderColor: `color-mix(in srgb, var(${pageCategoryColor}) 35%, var(--border-subtle))`,
                                            backgroundColor: `color-mix(in srgb, var(${pageCategoryColor}) 12%, var(--bg-surface))`,
                                            color: `var(${pageCategoryColor})`,
                                        }}
                                    >
                                        <span
                                            aria-hidden="true"
                                            className="h-1.5 w-1.5 rounded-full"
                                            style={{ backgroundColor: `var(${pageCategoryColor})` }}
                                        />
                                        {page.category}
                                    </span>
                                </div>

                                <div className="flex items-center gap-1.5">
                                    {tocHeadings.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={() => setMobileTocOpen((v) => !v)}
                                            aria-expanded={mobileTocOpen}
                                            className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] lg:inline-flex 2xl:hidden"
                                        >
                                            <ListTree className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            <span>On this page</span>
                                            <ChevronDown
                                                className={`h-3.5 w-3.5 transition-transform ${mobileTocOpen ? "rotate-180" : ""}`}
                                            />
                                        </button>
                                    )}
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        title="Copy direct link to page"
                                        aria-label="Copy link to page"
                                        onClick={handleCopyPageUrl}
                                    >
                                        {copiedLink ? (
                                            <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                        ) : (
                                            <Link2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                        )}
                                    </Button>
                                    <Button size="sm" variant="secondary" onClick={() => setEditMode(true)}>
                                        <Pencil className="h-3.5 w-3.5" />
                                        <span>Edit</span>
                                        <span className="hidden md:inline-flex">
                                            <KbdChord keys={["⌘", "E"]} />
                                        </span>
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        title={
                                            page.is_home
                                                ? "Delete home page (requires confirmation)"
                                                : `Delete ${page.filename}`
                                        }
                                        aria-label={`Delete ${page.filename}`}
                                        onClick={() => setDeleteConfirmOpen(true)}
                                    >
                                        <Trash2 className="h-3.5 w-3.5 text-[var(--text-muted)] hover:text-[var(--status-err)]" />
                                    </Button>
                                </div>
                            </div>

                            {/* Collapsible On-This-Page Panel for Desktop lg..xl (hidden at 2xl where right rail is sticky) */}
                            {mobileTocOpen && tocHeadings.length > 0 && (
                                <div className="mb-6 hidden max-h-[45dvh] overflow-y-auto overscroll-contain rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5 lg:block 2xl:hidden">
                                    <div className="mb-2 text-[10.5px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]">
                                        On this page
                                    </div>
                                    <nav
                                        aria-label="On this page"
                                        className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2"
                                    >
                                        {tocHeadings.map((h) => {
                                            const active = resolvedActiveHeading === h.id;
                                            return (
                                                <button
                                                    key={h.id}
                                                    type="button"
                                                    onClick={() => scrollToHeading(h.id)}
                                                    className={`block w-full cursor-pointer truncate rounded-md px-2 py-1 text-left text-[12.5px] leading-snug transition hover:bg-[var(--bg-subtle)]/70 ${
                                                        h.level >= 3 ? "pl-4 text-[12px]" : ""
                                                    } ${
                                                        active
                                                            ? "font-semibold text-[var(--accent)]"
                                                            : "text-[var(--text-secondary)]"
                                                    }`}
                                                >
                                                    {h.label}
                                                </button>
                                            );
                                        })}
                                    </nav>
                                </div>
                            )}

                            {/* Clean Editorial Title Block + Interactive Colored Tags */}
                            <header className="mb-7 space-y-3.5 border-b border-[var(--border-subtle)]/75 pb-6">
                                <h1 className="text-[26px] leading-[1.2] font-bold tracking-tight text-[var(--text-primary)] sm:text-[31px]">
                                    {page.title}
                                </h1>

                                {page.summary && (
                                    <p className="max-w-[68ch] text-[15px] leading-[1.65] text-[var(--text-secondary)]">
                                        {page.summary}
                                    </p>
                                )}

                                {/* Quiet Metadata Row */}
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-[var(--text-muted)]">
                                    <span className="inline-flex items-center gap-1.5 font-mono">
                                        <Calendar className="h-3.5 w-3.5 text-[var(--accent)]/80" />
                                        Updated {formatDisplayDate(page.updated)}
                                    </span>
                                    <span className="inline-flex items-center gap-1.5 font-mono">
                                        <Clock className="h-3.5 w-3.5 opacity-75" />
                                        {estimateReadMinutes(page.body)} min read
                                    </span>
                                    <span className="inline-flex items-center gap-1.5 font-mono">
                                        <FileText className="h-3.5 w-3.5 opacity-75" />
                                        {page.filename}
                                    </span>
                                </div>

                                {/* Real Colored Tag Pills + Inline Add / Remove */}
                                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                    {page.tags.map((tag) => {
                                        const isFiltered =
                                            selectedTag !== null &&
                                            selectedTag.toLowerCase() === tag.toLowerCase();
                                        return (
                                            <RunbookTagPill
                                                key={tag}
                                                tag={tag}
                                                active={isFiltered}
                                                onClick={() => toggleTagFilter(tag, true)}
                                                onRemove={() => {
                                                    if (quickTagsMut.isPending) return;
                                                    const nextTags = page.tags.filter((t) => t !== tag);
                                                    quickTagsMut.mutate({ targetPage: page, nextTags });
                                                }}
                                            />
                                        );
                                    })}
                                    <InlineTagAdder
                                        existingPageTags={page.tags}
                                        allKnownTags={allKnownTags}
                                        disabled={quickTagsMut.isPending}
                                        onAddTag={(newTag) => {
                                            const nextTags = [...page.tags, newTag];
                                            quickTagsMut.mutate({ targetPage: page, nextTags });
                                        }}
                                    />
                                </div>
                            </header>

                            {/* Rendered Markdown Content (prose capped at 72ch, tables/code breathe full width) */}
                            <RunbookMarkdown
                                markdown={page.body}
                                pageTitle={page.title}
                                onNavigatePage={selectSlug}
                            />

                            {/* Previous / Next Sequential Navigation Footer */}
                            {(prevPage || nextPage) && (
                                <nav
                                    aria-label="Runbook page pagination"
                                    className="mt-10 grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)]/75 pt-6 sm:grid-cols-2"
                                >
                                    {prevPage ? (
                                        <button
                                            type="button"
                                            onClick={() => selectSlug(prevPage.slug)}
                                            className="group flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-4 py-3 text-left transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-subtle)]/50"
                                        >
                                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                                                <ArrowLeft className="h-3 w-3 transition-transform group-hover:-translate-x-0.5" />
                                                Previous
                                            </span>
                                            <span className="text-[13.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                {prevPage.title}
                                            </span>
                                        </button>
                                    ) : (
                                        <div />
                                    )}

                                    {nextPage && (
                                        <button
                                            type="button"
                                            onClick={() => selectSlug(nextPage.slug)}
                                            className="group flex cursor-pointer flex-col items-end gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-4 py-3 text-right transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-subtle)]/50"
                                        >
                                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                                                Next
                                                <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
                                            </span>
                                            <span className="text-[13.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                {nextPage.title}
                                            </span>
                                        </button>
                                    )}
                                </nav>
                            )}
                        </article>
                    )}
                </div>

                {/* Right Sticky "On this page" Table of Contents (Wide Desktop 2xl+) */}
                <aside className="sticky top-4 hidden max-h-[calc(100dvh-6.5rem)] flex-col overflow-y-auto 2xl:flex">
                    {!editMode && page && (
                        <div className="space-y-4 px-1">
                            {tocHeadings.length > 0 && (
                                <div className="space-y-2.5">
                                    <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--text-muted)]">
                                        <ListTree className="h-3.5 w-3.5 text-[var(--accent)]/85" />
                                        <span>On this page</span>
                                    </div>
                                    <nav
                                        aria-label="Table of contents"
                                        className="border-l border-[var(--border-subtle)]/80"
                                    >
                                        {tocHeadings.map((h) => {
                                            const active = resolvedActiveHeading === h.id;
                                            return (
                                                <a
                                                    key={h.id}
                                                    href={`#${h.id}`}
                                                    onClick={(e) => {
                                                        e.preventDefault();
                                                        scrollToHeading(h.id);
                                                    }}
                                                    className={`-ml-px block border-l-2 py-1.5 pr-2 leading-[1.4] transition ${
                                                        h.level >= 3
                                                            ? "pl-5 text-[12px]"
                                                            : "pl-3.5 text-[12.5px]"
                                                    } ${
                                                        active
                                                            ? "border-l-[var(--accent)] font-semibold text-[var(--accent)]"
                                                            : "border-l-transparent text-[var(--text-muted)] hover:border-l-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    {h.label}
                                                </a>
                                            );
                                        })}
                                    </nav>
                                </div>
                            )}

                            <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-3.5 text-[11.5px] text-[var(--text-muted)]">
                                <div className="flex items-center justify-between gap-2">
                                    <span>Size</span>
                                    <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                                        {formatBytesCompact(page.size_bytes)}
                                    </span>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <span>Sections</span>
                                    <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                                        {tocHeadings.length}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        document
                                            .querySelector("main")
                                            ?.scrollTo({ top: 0, behavior: "smooth" });
                                        window.scrollTo({ top: 0, behavior: "smooth" });
                                    }}
                                    className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                                >
                                    <ArrowUp className="h-3 w-3" />
                                    <span>Back to top</span>
                                </button>
                            </div>
                        </div>
                    )}
                </aside>
            </div>

            {/* Mobile Pages Bottom Sheet (portaled above bottom dock & iOS safe areas, full touch scroll) */}
            <Dialog.Root open={mobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
                <Dialog.Portal>
                    <Dialog.Backdrop className="fixed inset-0 z-[70] bg-black/55 lg:hidden" />
                    <Dialog.Popup
                        initialFocus={(openType) => {
                            const isCoarse =
                                openType === "touch" ||
                                (typeof window !== "undefined" &&
                                    window.matchMedia("(pointer: coarse)").matches);
                            return isCoarse ? false : undefined;
                        }}
                        className="fixed inset-x-0 bottom-0 z-[71] flex max-h-[86dvh] flex-col rounded-t-[24px] border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl lg:hidden"
                    >
                        <div className="shrink-0 px-4 pt-3 pb-3">
                            <div className="mb-2.5 flex justify-center" aria-hidden="true">
                                <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                            </div>
                            <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)]/70 pb-2.5">
                                <div>
                                    <Dialog.Title className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                                        Runbook Pages
                                    </Dialog.Title>
                                    <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                                        {filteredTotal} of {allPages.length} pages
                                        {selectedTag ? ` · tagged ${selectedTag}` : ""}
                                    </Dialog.Description>
                                </div>
                                <button
                                    type="button"
                                    aria-label="Close runbook pages menu"
                                    onClick={() => setMobileDrawerOpen(false)}
                                    className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-5 w-5" />
                                </button>
                            </div>
                            {renderSidebarHeaderAndFilters()}
                        </div>

                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-1">
                            {renderSidebarNavList(true)}
                        </div>
                    </Dialog.Popup>
                </Dialog.Portal>
            </Dialog.Root>

            {/* New Page Modal */}
            <ModalDialog
                open={newPageOpen}
                onOpenChange={setNewPageOpen}
                title="New Runbook Page"
                description="Creates a Markdown file with YAML frontmatter directly in your Runbook folder."
                size="sm"
            >
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (!newTitle.trim()) return;
                        createMut.mutate();
                    }}
                    className="space-y-3"
                >
                    <label className="block space-y-1">
                        <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            Page Title
                        </span>
                        <input
                            required
                            value={newTitle}
                            onChange={(e) => setNewTitle(e.target.value)}
                            placeholder="e.g. Tailscale Subnet Router & Exit Node"
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                        <label className="block space-y-1">
                            <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                                Category
                            </span>
                            <select
                                value={newCategory}
                                onChange={(e) => setNewCategory(e.target.value)}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            >
                                {STANDARD_CATEGORIES.map((c) => (
                                    <option key={c} value={c}>
                                        {c}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="block space-y-1">
                            <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                                Order
                            </span>
                            <input
                                type="number"
                                value={newOrder}
                                onChange={(e) => setNewOrder(e.target.value)}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </label>
                    </div>
                    <label className="block space-y-1">
                        <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            Summary (optional)
                        </span>
                        <input
                            value={newSummary}
                            onChange={(e) => setNewSummary(e.target.value)}
                            placeholder="Short description of this runbook…"
                            className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </label>
                    <div className="space-y-1">
                        <span className="block text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            Tags (optional)
                        </span>
                        <RunbookTagEditorInput
                            tags={newTags}
                            allKnownTags={allKnownTags}
                            onChange={setNewTags}
                        />
                    </div>
                    <div className="flex justify-end gap-2 pt-2">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setNewPageOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            disabled={createMut.isPending || !newTitle.trim()}
                        >
                            {createMut.isPending ? "Creating…" : "Create & Edit"}
                        </Button>
                    </div>
                </form>
            </ModalDialog>

            {/* Delete Confirmation Modal */}
            <ModalDialog
                open={deleteConfirmOpen}
                onOpenChange={setDeleteConfirmOpen}
                title={page?.is_home ? "Delete Home Runbook Page?" : `Delete ${page?.filename ?? "page"}?`}
                description={
                    page?.is_home
                        ? "This will permanently delete README.md from your NAS Runbook folder."
                        : "This removes the Markdown file directly from your NAS Runbook folder."
                }
                size="sm"
            >
                <div className="flex justify-end gap-2 pt-2">
                    <Button variant="ghost" size="sm" onClick={() => setDeleteConfirmOpen(false)}>
                        Cancel
                    </Button>
                    <Button
                        variant="danger"
                        size="sm"
                        disabled={deleteMut.isPending || !page}
                        onClick={() => {
                            if (!page) return;
                            deleteMut.mutate({ slug: page.slug, force: page.is_home });
                        }}
                    >
                        {deleteMut.isPending ? "Deleting…" : "Delete Permanently"}
                    </Button>
                </div>
            </ModalDialog>
        </div>
    );
}
