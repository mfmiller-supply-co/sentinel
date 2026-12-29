import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
    AlertTriangle,
    BookOpen,
    Calendar,
    Columns2,
    Eye,
    FileCode2,
    FilePlus2,
    FileText,
    ImagePlus,
    Menu,
    Pencil,
    RefreshCw,
    Save,
    Search,
    Tag,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import { runbookApi, type RunbookPageDetail, type RunbookPageSummary } from "../api/runbookApi";
import { RunbookMarkdown } from "../components/RunbookMarkdown";
import { Badge, Button, KbdChord, ModalDialog } from "../components/ui";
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
        const base =
            text
                .toLowerCase()
                .replace(/[^a-z0-9\s\-_/]/g, "")
                .replace(/[\s\-_/]+/g, "-")
                .replace(/^-+|-+$/g, "") || "section";
        const count = seen.get(base) ?? 0;
        const id = count === 0 ? base : `${base}-${count}`;
        seen.set(base, count + 1);
        out.push({ level, text, id });
    }
    return out;
}

interface EditorDraft {
    title: string;
    category: string;
    order: string;
    summary: string;
    tagsText: string;
    body: string;
}

function RunbookEditorPane({
    page,
    saving,
    uploading,
    onSave,
    onCancel,
    onUploadFiles,
    onNavigatePage,
    onDirtyChange,
}: {
    page: RunbookPageDetail;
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
    const [tagsText, setTagsText] = useState(page.tags.join(", "));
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
        tagsText !== page.tags.join(", ") ||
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
        onSave({ title, category, order, summary, tagsText, body });
    }, [onSave, title, category, order, summary, tagsText, body]);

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
            className={`space-y-3 rounded-2xl border p-3.5 transition-colors sm:p-4 ${
                dragOver
                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/25"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            }`}
        >
            {/* Editor Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[12px] font-semibold text-[var(--text-primary)]">
                        {page.filename}
                    </span>
                    {isDirty && <Badge tone="warn">Unsaved changes</Badge>}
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
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 transition ${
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
            <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/60 p-3 sm:grid-cols-12">
                <label className="space-y-1 sm:col-span-5">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Title
                    </span>
                    <input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>

                <label className="space-y-1 sm:col-span-3">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Category
                    </span>
                    <input
                        list="runbook-categories"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <datalist id="runbook-categories">
                        {STANDARD_CATEGORIES.map((c) => (
                            <option key={c} value={c} />
                        ))}
                    </datalist>
                </label>

                <label className="space-y-1 sm:col-span-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Order
                    </span>
                    <input
                        type="number"
                        value={order}
                        onChange={(e) => setOrder(e.target.value)}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>

                <label className="space-y-1 sm:col-span-3">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Tags (comma separated)
                    </span>
                    <input
                        value={tagsText}
                        onChange={(e) => setTagsText(e.target.value)}
                        placeholder="unifi, vlan, backup"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>

                <label className="space-y-1 sm:col-span-12">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Summary
                    </span>
                    <input
                        value={summary}
                        onChange={(e) => setSummary(e.target.value)}
                        placeholder="One-line summary shown in search and header…"
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                </label>
            </div>

            {/* Split / Single Editor + Preview */}
            <div
                className={`grid gap-4 ${
                    viewMode === "split" ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1"
                }`}
            >
                {viewMode !== "preview" && (
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                            <span>
                                Markdown Body · Drag &amp; drop or paste images/PDFs to upload into _assets/
                            </span>
                            <span className="font-mono tabular-nums">
                                {body.length.toLocaleString()} chars
                            </span>
                        </div>
                        <textarea
                            ref={textareaRef}
                            value={body}
                            onChange={(e) => setBody(e.target.value)}
                            onPaste={handlePaste}
                            rows={24}
                            spellCheck={false}
                            className="min-h-[480px] w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] p-3.5 font-mono text-[13px] leading-[1.6] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>
                )}

                {viewMode !== "edit" && (
                    <div className="min-h-[480px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4 sm:p-5">
                        <div className="mb-3 border-b border-[var(--border-subtle)]/70 pb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Live Preview
                        </div>
                        <div className="max-w-[68ch]">
                            <RunbookMarkdown markdown={body} onNavigatePage={onNavigatePage} />
                        </div>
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
    const [editMode, setEditMode] = useState(false);
    const [editorDirty, setEditorDirty] = useState(false);
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
    const [newPageOpen, setNewPageOpen] = useState(false);
    const [newTitle, setNewTitle] = useState("");
    const [newCategory, setNewCategory] = useState("Operations");
    const [newOrder, setNewOrder] = useState("10");
    const [newSummary, setNewSummary] = useState("");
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

    const listData = listQuery.data;
    const activeSlug = useMemo(() => {
        if (initialSlug && initialSlug.trim()) return initialSlug.trim();
        const firstHome = listData?.pages.find((p) => p.is_home);
        return firstHome?.slug ?? listData?.pages[0]?.slug ?? "home";
    }, [initialSlug, listData]);

    const pageQuery = useQuery({
        queryKey: ["runbook-page", activeSlug],
        queryFn: () => runbookApi.getPage(activeSlug),
        enabled: Boolean(listData?.available && activeSlug),
        retry: false,
    });

    const page = pageQuery.data ?? null;

    const saveMut = useMutation({
        mutationFn: ({ slug, draft }: { slug: string; draft: EditorDraft }) => {
            const parsedOrder = Number.parseInt(draft.order, 10);
            const tags = draft.tagsText
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean);
            return runbookApi.updatePage(slug, {
                slug,
                title: draft.title.trim(),
                category: draft.category.trim() || "General",
                order: Number.isFinite(parsedOrder) ? parsedOrder : undefined,
                summary: draft.summary.trim(),
                tags,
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

    const createMut = useMutation({
        mutationFn: () => {
            const title = newTitle.trim();
            const parsedOrder = Number.parseInt(newOrder, 10);
            return runbookApi.createPage({
                title,
                category: newCategory.trim() || "General",
                order: Number.isFinite(parsedOrder) ? parsedOrder : 10,
                summary: newSummary.trim(),
                tags: [],
                body: `# ${title}\n\n`,
            });
        },
        onSuccess: (created) => {
            setNewPageOpen(false);
            setNewTitle("");
            setNewSummary("");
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

    const selectSlug = useCallback(
        (target: string, anchor?: string) => {
            if (editMode && editorDirty) {
                const ok = window.confirm("You have unsaved edits. Discard changes and switch pages?");
                if (!ok) return;
            }
            const cleanTarget = target.trim().replace(/^\.\//, "");
            // Resolve filename references like "01-network-and-vlans.md" to their parsed slug
            const matched = listData?.pages.find(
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
            void navigate({ to: "/runbook/$slug", params: { slug: resolvedSlug } });

            if (anchor) {
                window.setTimeout(() => {
                    document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth" });
                }, 140);
            }
        },
        [editMode, editorDirty, listData, navigate],
    );

    const handleUploadFiles = useCallback(
        async (files: File[], insertAtCursor?: (snippet: string) => void) => {
            if (files.length === 0) return;
            setUploading(true);
            try {
                const mdFiles = files.filter((f) => f.name.toLowerCase().endsWith(".md"));
                let overwrite = false;
                if (mdFiles.length > 0 && listData) {
                    const existingNames = new Set(listData.pages.map((p) => p.filename.toLowerCase()));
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
        [listData, navigate, qc],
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

    // Active section highlight for right-hand sticky TOC
    const tocHeadings = useMemo(() => {
        if (!page) return [];
        const base = page.headings.length > 0 ? page.headings : extractLiveHeadings(page.body);
        return base.filter((h) => h.level >= 2 && h.level <= 3);
    }, [page]);

    useEffect(() => {
        if (editMode || tocHeadings.length === 0) return;
        const elements = tocHeadings
            .map((h) => document.getElementById(h.id))
            .filter((el): el is HTMLElement => el !== null);
        if (elements.length === 0) return;

        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        setActiveHeadingId(entry.target.id);
                        break;
                    }
                }
            },
            { rootMargin: "-80px 0px -65% 0px", threshold: 0.1 },
        );
        for (const el of elements) observer.observe(el);
        return () => observer.disconnect();
    }, [editMode, tocHeadings]);

    const renderSidebarContent = () => (
        <div className="flex h-full flex-col gap-3">
            {/* Search Box */}
            <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search runbook…"
                    aria-label="Search runbook pages"
                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 pr-3 pl-8 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
            </div>

            {/* New Page + Upload .md actions */}
            <div className="grid grid-cols-2 gap-1.5">
                <Button
                    size="sm"
                    variant="primary"
                    disabled={!listData?.available}
                    onClick={() => setNewPageOpen(true)}
                >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    <span>New Page</span>
                </Button>
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={!listData?.available || uploading}
                    onClick={() => mdUploadRef.current?.click()}
                >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Upload .md</span>
                </Button>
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
            </div>

            {/* Categorized Page List */}
            <nav aria-label="Runbook pages" className="flex-1 space-y-4 overflow-y-auto pr-0.5">
                {listData?.categories.map((group) => (
                    <div key={group.category} className="space-y-1">
                        <div className="px-2 text-[10.5px] font-bold uppercase tracking-[0.11em] text-[var(--text-muted)]">
                            {group.category}
                        </div>
                        <div className="space-y-0.5">
                            {group.pages.map((item: RunbookPageSummary) => {
                                const isActive = item.slug === activeSlug;
                                return (
                                    <button
                                        key={item.slug}
                                        type="button"
                                        onClick={() => selectSlug(item.slug)}
                                        className={`w-full cursor-pointer rounded-xl px-2.5 py-2 text-left transition ${
                                            isActive
                                                ? "border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/75 hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="truncate text-[13px] font-semibold">
                                                {item.title}
                                            </span>
                                            {item.is_home && (
                                                <span className="shrink-0 rounded-full bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-muted)]">
                                                    Home
                                                </span>
                                            )}
                                        </div>
                                        {item.snippet && (
                                            <div className="mt-0.5 line-clamp-2 text-[11px] text-[var(--text-muted)]">
                                                {item.snippet}
                                            </div>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ))}

                {listData?.available && listData.pages.length === 0 && (
                    <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-[12px] text-[var(--text-muted)]">
                        {debouncedQuery
                            ? `No pages matched “${debouncedQuery}”.`
                            : "No Markdown files found yet."}
                    </div>
                )}
            </nav>
        </div>
    );

    return (
        <div className="w-full min-w-0 space-y-4">
            {/* Degraded Banner if NAS mount is temporarily unreachable */}
            {listData && !listData.available && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] px-4 py-3 text-[13px]">
                    <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[var(--status-warn)]" />
                        <div>
                            <div className="font-semibold text-[var(--text-primary)]">
                                Runbook storage unavailable ({listData.root_dir})
                            </div>
                            <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                                {listData.error ??
                                    "The NAS share may be rebooting or not mounted yet. Sentinel will reconnect automatically once reachable."}
                            </div>
                        </div>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => void listQuery.refetch()}>
                        <RefreshCw className="h-3.5 w-3.5" />
                        Retry
                    </Button>
                </div>
            )}

            {/* Mobile Top Bar with Pages Drawer Trigger */}
            <div className="flex items-center justify-between gap-2 lg:hidden">
                <button
                    type="button"
                    onClick={() => setMobileDrawerOpen(true)}
                    className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-semibold text-[var(--text-primary)]"
                >
                    <Menu className="h-4 w-4 text-[var(--accent)]" />
                    <span>Pages ({listData?.total ?? 0})</span>
                </button>
                {page && !editMode && (
                    <Button size="sm" variant="secondary" onClick={() => setEditMode(true)}>
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Edit</span>
                    </Button>
                )}
            </div>

            {/* 3-Column Wiki Layout: Sidebar | Main Reading/Edit Pane | Right Sticky TOC */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)_210px]">
                {/* Desktop Left Sidebar */}
                <aside className="sentinel-surface-card sticky top-4 hidden max-h-[calc(100dvh-7rem)] flex-col rounded-2xl p-3.5 lg:flex">
                    {renderSidebarContent()}
                </aside>

                {/* Center Reading or Split-Editing Pane */}
                <main className="min-w-0">
                    {pageQuery.isLoading ? (
                        <div className="sentinel-surface-card space-y-3 rounded-2xl p-6">
                            <div className="sentinel-shimmer h-7 w-64 rounded-lg" />
                            <div className="sentinel-shimmer h-4 w-full max-w-md rounded-md" />
                            <div className="sentinel-shimmer h-40 w-full rounded-xl" />
                        </div>
                    ) : !page ? (
                        <div className="sentinel-surface-card flex flex-col items-center justify-center gap-3 rounded-2xl px-6 py-16 text-center">
                            <BookOpen className="h-8 w-8 text-[var(--accent)]" />
                            <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                {listData?.available
                                    ? "Select or create a Runbook page"
                                    : "Waiting for Runbook folder"}
                            </div>
                            <p className="max-w-md text-[13px] text-[var(--text-muted)]">
                                Infrastructure Runbook pages are stored directly as Markdown files with YAML
                                frontmatter and can be edited here or by agents over MCP.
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
                        <article className="sentinel-surface-card rounded-2xl p-5 sm:p-7">
                            {/* Page Metadata Header */}
                            <header className="mb-6 space-y-3 border-b border-[var(--border-subtle)]/80 pb-5">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="min-w-0 space-y-1.5">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Badge tone="accent">{page.category}</Badge>
                                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]">
                                                <FileText className="h-3 w-3" />
                                                {page.filename}
                                            </span>
                                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]">
                                                <Calendar className="h-3 w-3" />
                                                Updated {page.updated}
                                            </span>
                                        </div>
                                        <h1 className="text-[24px] font-bold tracking-tight text-[var(--text-primary)] sm:text-[28px]">
                                            {page.title}
                                        </h1>
                                        {page.summary && (
                                            <p className="max-w-[68ch] text-[14px] leading-relaxed text-[var(--text-secondary)]">
                                                {page.summary}
                                            </p>
                                        )}
                                    </div>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => setEditMode(true)}
                                        >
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
                                            onClick={() => setDeleteConfirmOpen(true)}
                                        >
                                            <Trash2 className="h-3.5 w-3.5 text-[var(--text-muted)] hover:text-[var(--status-err)]" />
                                        </Button>
                                    </div>
                                </div>

                                {page.tags.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                        <Tag className="h-3 w-3 text-[var(--text-muted)]" />
                                        {page.tags.map((tag) => (
                                            <button
                                                key={tag}
                                                type="button"
                                                onClick={() => setSearchInput(tag)}
                                                className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                                            >
                                                #{tag}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </header>

                            {/* Comfortable ~68ch Reading Measure */}
                            <div className="max-w-[68ch]">
                                <RunbookMarkdown markdown={page.body} onNavigatePage={selectSlug} />
                            </div>
                        </article>
                    )}
                </main>

                {/* Right Sticky "On this page" TOC (Desktop xl+) */}
                <aside className="hidden xl:block">
                    {!editMode && tocHeadings.length > 0 && (
                        <div className="sticky top-4 space-y-2 border-l border-[var(--border-subtle)]/80 pl-3.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-[0.11em] text-[var(--text-muted)]">
                                On this page
                            </div>
                            <nav aria-label="Table of contents" className="space-y-1">
                                {tocHeadings.map((h) => {
                                    const active = activeHeadingId === h.id;
                                    return (
                                        <a
                                            key={h.id}
                                            href={`#${h.id}`}
                                            onClick={(e) => {
                                                e.preventDefault();
                                                setActiveHeadingId(h.id);
                                                document
                                                    .getElementById(h.id)
                                                    ?.scrollIntoView({ behavior: "smooth" });
                                            }}
                                            className={`block truncate text-[12px] leading-snug transition ${
                                                h.level >= 3 ? "pl-3" : ""
                                            } ${
                                                active
                                                    ? "font-semibold text-[var(--accent)]"
                                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {h.text}
                                        </a>
                                    );
                                })}
                            </nav>
                        </div>
                    )}
                </aside>
            </div>

            {/* Mobile Pages Navigation Drawer */}
            {mobileDrawerOpen && (
                <div
                    className="fixed inset-0 z-50 flex bg-black/55 lg:hidden"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) setMobileDrawerOpen(false);
                    }}
                >
                    <div className="flex h-full w-[86vw] max-w-[320px] flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-2xl">
                        <div className="mb-3 flex items-center justify-between">
                            <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                                Infrastructure Runbook
                            </span>
                            <button
                                type="button"
                                aria-label="Close runbook drawer"
                                onClick={() => setMobileDrawerOpen(false)}
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="min-h-0 flex-1">{renderSidebarContent()}</div>
                    </div>
                </div>
            )}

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
