import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    createColumnHelper,
    flexRender,
    getCoreRowModel,
    getFilteredRowModel,
    useReactTable,
} from "@tanstack/react-table";
import {
    CheckCircle2,
    ExternalLink,
    Pencil,
    Plus,
    RefreshCw,
    Search,
    Sparkles,
    Star,
    Trash2,
    Upload,
} from "lucide-react";
import { api, sentinelQueries, type LauncherApp, type LauncherDiscoverySuggestion } from "../api/client";
import { AppEditorModal, createEmptyLauncherApp } from "../components/AppEditorModal";
import { Badge, Button, EmptyState, ModalDialog, PageHeader, Section, StatusDot } from "../components/ui";
import { AppIcon } from "../icons/iconCatalog";
import { launchAppUrl } from "../widgets/registry";

const colHelper = createColumnHelper<LauncherApp>();

function AppNameCell({ app }: { app: LauncherApp }) {
    return (
        <div className="flex min-w-0 items-center gap-2.5">
            <AppIcon icon={app.icon} size="sm" fallbackName={app.name} />
            <div className="min-w-0">
                <button
                    type="button"
                    onClick={() => launchAppUrl(app)}
                    className="flex cursor-pointer items-center gap-1 truncate font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                >
                    <span className="truncate">{app.name}</span>
                    <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                </button>
                <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">{app.url}</div>
            </div>
        </div>
    );
}

function AppHealthCell({ app }: { app: LauncherApp }) {
    if (!app.health_check?.enabled) {
        return <span className="text-[11px] text-[var(--text-muted)]">Unmonitored</span>;
    }
    const state = app.health_status.state;
    const tone =
        state === "online" ? "ok" : state === "degraded" ? "warn" : state === "offline" ? "err" : "muted";
    return (
        <div className="flex items-center gap-1.5 text-xs">
            <StatusDot tone={tone} />
            <span className="capitalize">{state}</span>
            {app.health_status.latency_ms != null && (
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {app.health_status.latency_ms}ms
                </span>
            )}
        </div>
    );
}

function buildAppColumns(handlers: {
    onToggleFavorite: (app: LauncherApp) => void;
    onProbe: (id: string) => void;
    onEdit: (app: LauncherApp) => void;
    onDelete: (id: string) => void;
}) {
    return [
        colHelper.accessor("name", {
            header: "Application",
            cell: (info) => <AppNameCell app={info.row.original} />,
        }),
        colHelper.accessor("group_name", {
            header: "Group",
            cell: (info) => <Badge>{info.getValue() || "General"}</Badge>,
        }),
        colHelper.display({
            id: "health",
            header: "Health",
            cell: (info) => <AppHealthCell app={info.row.original} />,
        }),
        colHelper.accessor("launch_count", {
            header: "Launches",
            cell: (info) => <span className="font-mono text-xs">{info.getValue()}</span>,
        }),
        colHelper.display({
            id: "actions",
            header: "",
            cell: (info) => {
                const app = info.row.original;
                return (
                    <div className="flex items-center justify-end gap-1">
                        <button
                            type="button"
                            onClick={() => handlers.onToggleFavorite(app)}
                            title="Toggle favorite"
                            className="cursor-pointer rounded p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                            <Star
                                className={`h-3.5 w-3.5 ${
                                    app.favorite ? "fill-[var(--status-warn)] text-[var(--status-warn)]" : ""
                                }`}
                            />
                        </button>
                        {app.health_check?.enabled && (
                            <button
                                type="button"
                                onClick={() => handlers.onProbe(app.id)}
                                title="Probe health now"
                                className="cursor-pointer rounded p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)]"
                            >
                                <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => handlers.onEdit(app)}
                            title="Edit application"
                            className="cursor-pointer rounded p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={() => handlers.onDelete(app.id)}
                            title="Delete application"
                            className="cursor-pointer rounded p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    </div>
                );
            },
        }),
    ];
}

export function LauncherAppsPage() {
    const queryClient = useQueryClient();
    const [globalFilter, setGlobalFilter] = useState("");
    const [editorApp, setEditorApp] = useState<LauncherApp | null>(null);
    const [editorError, setEditorError] = useState<string | null>(null);
    const [importOpen, setImportOpen] = useState(false);
    const [bookmarkHtml, setBookmarkHtml] = useState("");
    const [bookmarkGroup, setBookmarkGroup] = useState("Imported Bookmarks");
    const [toast, setToast] = useState<string | null>(null);

    useEffect(() => {
        if (!toast) return;
        const id = window.setTimeout(() => setToast(null), 3500);
        return () => window.clearTimeout(id);
    }, [toast]);

    const { data: apps = [], isLoading } = useQuery(sentinelQueries.launcherApps(false));
    const { data: suggestions = [] } = useQuery(sentinelQueries.discoverySuggestions());

    const upsertMut = useMutation({
        mutationFn: api.upsertLauncherApp,
        onSuccess: (saved) => {
            setEditorError(null);
            setEditorApp(null);
            setToast(`Saved "${saved.name}"`);
            queryClient.setQueryData<LauncherApp[]>(["launcher-apps", false], (prev) => {
                if (!prev) return [saved];
                const exists = prev.some((a) => a.id === saved.id);
                return exists ? prev.map((a) => (a.id === saved.id ? saved : a)) : [...prev, saved];
            });
            void queryClient.invalidateQueries({ queryKey: ["launcher-apps"] });
            void queryClient.invalidateQueries({ queryKey: ["launcher-suggestions"] });
        },
        onError: (err) => {
            setEditorError(err instanceof Error ? err.message : "Failed to save application");
        },
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteLauncherApp,
        onSuccess: () => {
            setToast("Application removed");
            void queryClient.invalidateQueries({ queryKey: ["launcher-apps"] });
            void queryClient.invalidateQueries({ queryKey: ["launcher-suggestions"] });
        },
    });

    const probeMut = useMutation({
        mutationFn: api.checkAppHealthNow,
        onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["launcher-apps"] }),
    });

    const importBookmarksMut = useMutation({
        mutationFn: () => api.importBrowserBookmarks(bookmarkHtml, bookmarkGroup || null),
        onSuccess: (res) => {
            setImportOpen(false);
            setBookmarkHtml("");
            setToast(`Imported ${res.imported_bookmarks} browser bookmarks`);
            void queryClient.invalidateQueries({ queryKey: ["launcher-apps"] });
        },
    });

    const adoptSuggestion = (s: LauncherDiscoverySuggestion) => {
        const now = new Date().toISOString();
        upsertMut.mutate({
            ...createEmptyLauncherApp(),
            id: `res-app-${s.resource_id}`,
            name: s.name,
            description: `Sentinel ${s.kind.replace(/_/g, " ")}`,
            url: s.suggested_url,
            icon: s.suggested_icon,
            group_name: "Infrastructure",
            resource_id: s.resource_id,
            created_at: now,
            updated_at: now,
        });
    };

    const columns = buildAppColumns({
        onToggleFavorite: (app) => upsertMut.mutate({ ...app, favorite: !app.favorite }),
        onProbe: (id) => probeMut.mutate(id),
        onEdit: (app) => {
            setEditorError(null);
            setEditorApp(app);
        },
        onDelete: (id) => deleteMut.mutate(id),
    });

    const table = useReactTable({
        data: apps,
        columns,
        state: { globalFilter },
        onGlobalFilterChange: setGlobalFilter,
        getCoreRowModel: getCoreRowModel(),
        getFilteredRowModel: getFilteredRowModel(),
    });

    const newSuggestions = suggestions.filter((s) => !s.already_registered);

    return (
        <div className="mx-auto max-w-7xl space-y-5">
            <PageHeader
                title="Applications & Bookmarks"
                description="Register self-hosted services and bookmarks — site favicons are inherited and cached automatically."
                actions={
                    <>
                        <Button size="sm" onClick={() => setImportOpen(true)}>
                            <Upload className="h-3.5 w-3.5" /> Import Bookmarks
                        </Button>
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                                setEditorError(null);
                                setEditorApp(createEmptyLauncherApp());
                            }}
                        >
                            <Plus className="h-3.5 w-3.5" /> Add App / Bookmark
                        </Button>
                    </>
                }
            />

            {newSuggestions.length > 0 && (
                <Section
                    title="Discovered Sentinel Infrastructure Suggestions"
                    subtitle="Opt-in quick registration — Sentinel never implicitly adds infrastructure to your launcher"
                >
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {newSuggestions.slice(0, 6).map((s) => (
                            <div
                                key={s.resource_id}
                                className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5"
                            >
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <AppIcon icon={s.suggested_icon} size="sm" fallbackName={s.name} />
                                    <div className="min-w-0">
                                        <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                                            {s.name}
                                        </div>
                                        <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                                            {s.kind}
                                        </div>
                                    </div>
                                </div>
                                <Button size="sm" onClick={() => adoptSuggestion(s)}>
                                    <Sparkles className="h-3 w-3" /> Add
                                </Button>
                            </div>
                        ))}
                    </div>
                </Section>
            )}

            <Section
                title={`Registered Items (${apps.length})`}
                actions={
                    <div className="relative w-full sm:w-56">
                        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)] sm:left-2.5 sm:h-3.5 sm:w-3.5" />
                        <input
                            value={globalFilter}
                            onChange={(e) => setGlobalFilter(e.target.value)}
                            placeholder="Filter by name, URL, group…"
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pr-3 pl-9 text-[16px] text-[var(--text-primary)] sm:h-auto sm:py-1 sm:pr-2.5 sm:pl-8 sm:text-xs"
                        />
                    </div>
                }
            >
                {isLoading ? (
                    <div className="py-8 text-center text-sm text-[var(--text-muted)] sm:text-xs">
                        Loading applications…
                    </div>
                ) : apps.length === 0 ? (
                    <EmptyState
                        title="No applications or bookmarks yet"
                        description="Click Add App / Bookmark above to register your self-hosted tools or import browser bookmarks."
                    />
                ) : (
                    <>
                        {/* Mobile touch-first cards */}
                        <div className="space-y-2.5 md:hidden">
                            {table.getRowModel().rows.map((row) => {
                                const app = row.original;
                                return (
                                    <div
                                        key={row.id}
                                        className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5"
                                    >
                                        <div className="flex items-start justify-between gap-2.5">
                                            <button
                                                type="button"
                                                onClick={() => launchAppUrl(app)}
                                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                                            >
                                                <AppIcon icon={app.icon} size="md" fallbackName={app.name} />
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-1.5 text-[15px] font-semibold text-[var(--text-primary)]">
                                                        <span className="truncate">{app.name}</span>
                                                        <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" />
                                                    </div>
                                                    <div className="truncate font-mono text-[12px] text-[var(--text-muted)]">
                                                        {app.url}
                                                    </div>
                                                </div>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    upsertMut.mutate({ ...app, favorite: !app.favorite })
                                                }
                                                aria-label="Toggle favorite"
                                                className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                                            >
                                                <Star
                                                    className={`h-4 w-4 ${
                                                        app.favorite
                                                            ? "fill-[var(--status-warn)] text-[var(--status-warn)]"
                                                            : ""
                                                    }`}
                                                />
                                            </button>
                                        </div>
                                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <Badge>{app.group_name || "General"}</Badge>
                                                <AppHealthCell app={app} />
                                            </div>
                                            <div className="flex items-center gap-1">
                                                {app.health_check?.enabled && (
                                                    <button
                                                        type="button"
                                                        onClick={() => probeMut.mutate(app.id)}
                                                        aria-label="Probe health"
                                                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                                                    >
                                                        <RefreshCw className="h-4 w-4" />
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setEditorError(null);
                                                        setEditorApp(app);
                                                    }}
                                                    aria-label="Edit application"
                                                    className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                >
                                                    <Pencil className="h-4 w-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => deleteMut.mutate(app.id)}
                                                    aria-label="Delete application"
                                                    className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                                >
                                                    <Trash2 className="h-4 w-4" />
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Desktop data table */}
                        <div className="hidden overflow-x-auto md:block">
                            <table className="w-full border-collapse text-left text-xs">
                                <thead>
                                    {table.getHeaderGroups().map((hg) => (
                                        <tr
                                            key={hg.id}
                                            className="border-b border-[var(--border-subtle)] text-[11px] uppercase tracking-wider text-[var(--text-muted)]"
                                        >
                                            {hg.headers.map((h) => (
                                                <th key={h.id} className="px-2 py-2 font-medium">
                                                    {flexRender(h.column.columnDef.header, h.getContext())}
                                                </th>
                                            ))}
                                        </tr>
                                    ))}
                                </thead>
                                <tbody className="divide-y divide-[var(--border-subtle)]">
                                    {table.getRowModel().rows.map((row) => (
                                        <tr
                                            key={row.id}
                                            className="transition-colors hover:bg-[var(--bg-hover)]/60"
                                        >
                                            {row.getVisibleCells().map((cell) => (
                                                <td key={cell.id} className="px-2 py-2.5">
                                                    {flexRender(
                                                        cell.column.columnDef.cell,
                                                        cell.getContext(),
                                                    )}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </Section>

            {editorApp && (
                <AppEditorModal
                    app={editorApp}
                    onClose={() => {
                        setEditorError(null);
                        setEditorApp(null);
                    }}
                    onSave={(next) => upsertMut.mutate(next)}
                    saving={upsertMut.isPending}
                    errorMessage={editorError}
                />
            )}

            <ModalDialog
                open={importOpen}
                size="lg"
                onOpenChange={setImportOpen}
                title="Import Browser Bookmarks HTML"
                description="Paste or upload a Netscape Bookmarks HTML export from Safari, Chrome, Firefox, or Arc."
                footer={
                    <>
                        <Button onClick={() => setImportOpen(false)}>Cancel</Button>
                        <Button
                            variant="primary"
                            disabled={!bookmarkHtml.trim() || importBookmarksMut.isPending}
                            onClick={() => importBookmarksMut.mutate()}
                        >
                            Import Bookmarks
                        </Button>
                    </>
                }
            >
                <div className="space-y-3.5 text-xs">
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Target Group
                        </span>
                        <input
                            value={bookmarkGroup}
                            onChange={(e) => setBookmarkGroup(e.target.value)}
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px]"
                        />
                    </label>
                    <input
                        type="file"
                        accept=".html,.htm"
                        onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (f) setBookmarkHtml(await f.text());
                        }}
                        className="block w-full text-xs text-[var(--text-secondary)]"
                    />
                    <textarea
                        rows={8}
                        value={bookmarkHtml}
                        onChange={(e) => setBookmarkHtml(e.target.value)}
                        placeholder='<DT><A HREF="https://github.com">GitHub</A>'
                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 font-mono text-xs"
                    />
                </div>
            </ModalDialog>

            {toast && (
                <div className="sentinel-toast-in fixed right-5 bottom-20 z-50 flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--status-ok)]/40 bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs font-medium text-[var(--status-ok)] shadow-[var(--shadow-md)] md:bottom-6">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>{toast}</span>
                </div>
            )}
        </div>
    );
}
