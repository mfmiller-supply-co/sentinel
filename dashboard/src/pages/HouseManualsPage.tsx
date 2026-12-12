import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    BookOpen,
    Calendar,
    CheckCircle2,
    Copy,
    Download,
    ExternalLink,
    FileSearch,
    HardDrive,
    Link2,
    Loader2,
    Pin,
    Plus,
    RefreshCw,
    Share2,
    Sparkles,
    Trash2,
    Upload,
    WifiOff,
    Wrench,
} from "lucide-react";
import { api, sentinelQueries, type HouseDocument, type HouseMaintenanceTask } from "../api/client";
import { HouseDataTable } from "../components/house/HouseDataTable";
import { MaintenanceTasksTable, ServiceHistoryTable } from "../components/house/HouseRegistryTables";
import {
    HouseMediaViewerModal,
    HousePdfSplitLayout,
    HouseSubNav,
    matchScopeMeta,
    type MediaPreviewTarget,
} from "../components/house/HouseShared";
import { MaintenanceTaskModal } from "../components/house/MaintenanceTaskModal";
import { formatShortDate } from "../components/house/UpcomingMaintenanceCard";
import {
    Badge,
    Button,
    EmptyState,
    KbdChord,
    ModalDialog,
    PageHeader,
    Section,
    SegmentedControl,
} from "../components/ui";
import { hapticTap, shareNativeOrCopy } from "../pwa/nativeCapabilities";
import {
    listPinnedManualIds,
    pinManualOffline,
    readOfflineDocuments,
    saveOfflineDocuments,
    unpinManualOffline,
} from "../pwa/offlineVault";
import { toast } from "../store/toastStore";

const manualCol = createColumnHelper<HouseDocument>();

function buildManualColumns(opts: {
    assetMap: Map<string, string>;
    pinnedSet: Set<string>;
    busyDocId: string | null;
    onOpenPdf: (doc: HouseDocument) => void;
    onTogglePin: (docId: string, attachmentId: string, title: string) => void;
    onCopyForAi: (docId: string, title: string) => void;
    onReindex: (docId: string) => void;
    onArchiveLink: (docId: string, url: string, title: string) => void;
    onShare: (doc: HouseDocument) => void;
    onDelete: (docId: string, title: string) => void;
}) {
    return [
        manualCol.accessor("title", {
            header: "Manual",
            cell: (info) => {
                const doc = info.row.original;
                return (
                    <div className="min-w-0 max-w-md">
                        <div className="font-semibold text-[var(--text-primary)]">{doc.title}</div>
                        {doc.revision_match_to_owner_paperwork === false ? (
                            <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--status-warn)]">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>
                                    Rev {doc.archived_revision} ≠ {doc.owner_paperwork_revision}
                                </span>
                            </div>
                        ) : doc.applicability ? (
                            <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                                {doc.applicability}
                            </div>
                        ) : null}
                    </div>
                );
            },
        }),
        manualCol.accessor(
            (row) => row.linked_asset_ids.map((aid) => opts.assetMap.get(aid) ?? aid).join(", "),
            {
                id: "devices",
                header: "Device",
                cell: (info) => {
                    const doc = info.row.original;
                    if (doc.linked_asset_ids.length === 0) {
                        return <span className="text-[var(--text-muted)]">—</span>;
                    }
                    const visible = doc.linked_asset_ids.slice(0, 2);
                    const extra = doc.linked_asset_ids.length - visible.length;
                    return (
                        <div className="flex flex-wrap items-center gap-1">
                            {visible.map((aid) => (
                                <Link
                                    key={aid}
                                    to="/house/assets/$assetId"
                                    params={{ assetId: aid }}
                                    className="max-w-[160px] truncate rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:underline"
                                >
                                    {opts.assetMap.get(aid) ?? aid}
                                </Link>
                            ))}
                            {extra > 0 && (
                                <span className="text-[11px] text-[var(--text-muted)]">+{extra}</span>
                            )}
                        </div>
                    );
                },
            },
        ),
        manualCol.accessor((row) => row.page_count ?? 0, {
            id: "format",
            header: "Format",
            cell: (info) => {
                const doc = info.row.original;
                const isPdf =
                    doc.archive_status === "downloaded_original_pdf" ||
                    doc.archive_status === "user_uploaded";
                return (
                    <div className="flex flex-wrap items-center gap-1 whitespace-nowrap">
                        <Badge tone={isPdf ? "ok" : "neutral"}>
                            {isPdf ? (doc.page_count ? `PDF · ${doc.page_count}p` : "PDF") : "Link"}
                        </Badge>
                        {opts.pinnedSet.has(doc.id) && <Badge tone="info">Offline</Badge>}
                    </div>
                );
            },
        }),
        manualCol.display({
            id: "actions",
            header: "",
            meta: { align: "right" },
            enableSorting: false,
            cell: (info) => {
                const doc = info.row.original;
                const busy = opts.busyDocId === doc.id;
                return (
                    <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                        {doc.attachment_id ? (
                            <>
                                <Button
                                    size="sm"
                                    variant="primary"
                                    className="!min-h-[30px] !px-2.5 !text-[11.5px]"
                                    onClick={() => opts.onOpenPdf(doc)}
                                >
                                    <BookOpen className="h-3.5 w-3.5" />
                                    Read
                                </Button>
                                <button
                                    type="button"
                                    disabled={busy}
                                    title={
                                        opts.pinnedSet.has(doc.id)
                                            ? "Saved offline — click to unpin"
                                            : "Save PDF offline"
                                    }
                                    aria-label="Toggle offline pin"
                                    onClick={() =>
                                        opts.onTogglePin(doc.id, doc.attachment_id ?? "", doc.title)
                                    }
                                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                >
                                    {opts.pinnedSet.has(doc.id) ? (
                                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    ) : (
                                        <Pin className="h-3.5 w-3.5" />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    disabled={busy}
                                    title="Copy indexed text for AI"
                                    aria-label="Copy for AI"
                                    onClick={() => opts.onCopyForAi(doc.id, doc.title)}
                                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--accent)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                                >
                                    {busy ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <Sparkles className="h-3.5 w-3.5" />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    disabled={busy}
                                    title="Re-index searchable PDF text"
                                    aria-label="Re-index PDF"
                                    onClick={() => opts.onReindex(doc.id)}
                                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                </button>
                            </>
                        ) : doc.url ? (
                            <>
                                <a
                                    href={doc.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-2.5 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                                >
                                    Open
                                    <ExternalLink className="h-3 w-3" />
                                </a>
                                <button
                                    type="button"
                                    disabled={busy}
                                    title="Archive PDF locally"
                                    aria-label="Archive PDF"
                                    onClick={() => opts.onArchiveLink(doc.id, doc.url ?? "", doc.title)}
                                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                >
                                    {busy ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <Download className="h-3.5 w-3.5" />
                                    )}
                                </button>
                            </>
                        ) : null}
                        <button
                            type="button"
                            disabled={busy}
                            title="Share manual"
                            aria-label="Share manual"
                            onClick={() => opts.onShare(doc)}
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        >
                            <Share2 className="h-3.5 w-3.5" />
                        </button>
                        {doc.archive_status === "user_uploaded" && (
                            <button
                                type="button"
                                disabled={busy}
                                title={`Delete ${doc.title}`}
                                aria-label={`Delete ${doc.title}`}
                                onClick={() => opts.onDelete(doc.id, doc.title)}
                                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)] disabled:opacity-50"
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                );
            },
        }),
    ];
}

function NasManualsFolderBar() {
    const queryClient = useQueryClient();
    const { data: nas, isLoading } = useQuery({
        queryKey: ["nas-backup"],
        queryFn: api.getNasBackup,
        retry: false,
    });
    const defaultDerived = nas?.folder_path
        ? `${nas.folder_path.replace(/\/+$/, "")}/manuals`
        : "/backups/sentinel/manuals";
    const [folderDraft, setFolderDraft] = useState<string | null>(null);
    const activeFolder = folderDraft ?? nas?.manuals_folder_path ?? defaultDerived;

    const saveFolderMut = useMutation({
        mutationFn: () => api.houseSetNasManualsFolder(activeFolder.trim() || null),
        onSuccess: (updated) => {
            setFolderDraft(null);
            toast.ok(`Saved NAS manuals folder (${updated.manuals_folder_path ?? defaultDerived})`);
            void queryClient.invalidateQueries({ queryKey: ["nas-backup"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save NAS manuals folder");
        },
    });

    const syncMut = useMutation({
        mutationFn: () => api.houseSyncManualsWithNas(activeFolder.trim() || null),
        onSuccess: (res) => {
            setFolderDraft(null);
            toast.ok(res.message);
            void Promise.all([
                queryClient.invalidateQueries({ queryKey: ["nas-backup"] }),
                queryClient.invalidateQueries({ queryKey: ["house-documents"] }),
                queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
            ]);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "NAS manual sync failed");
        },
    });

    if (isLoading) return null;

    if (!nas?.configured) {
        return (
            <div className="sentinel-surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5 sm:px-4">
                <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                        <HardDrive className="h-4.5 w-4.5" />
                    </span>
                    <div className="text-[12.5px] text-[var(--text-secondary)]">
                        <span className="font-semibold text-[var(--text-primary)]">
                            Synology NAS Manuals Sync:
                        </span>{" "}
                        Connect your NAS in System settings to mirror &amp; import PDF manuals from a shared
                        folder.
                    </div>
                </div>
                <Link to="/system" className="shrink-0">
                    <Button size="sm" variant="secondary">
                        Configure NAS
                    </Button>
                </Link>
            </div>
        );
    }

    return (
        <div className="sentinel-surface-card space-y-2.5 rounded-2xl p-3.5 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <HardDrive className="h-4.5 w-4.5" />
                    </span>
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                                Synology NAS Manuals Folder
                            </span>
                            <Badge tone="ok">NAS Connected</Badge>
                        </div>
                        <p className="text-[12px] text-[var(--text-muted)]">
                            {nas.last_manuals_sync_summary
                                ? nas.last_manuals_sync_summary
                                : "Drop PDFs into this NAS folder to auto-import & index them, or mirror Sentinel's manuals to your NAS."}
                        </p>
                    </div>
                </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                    type="text"
                    value={activeFolder}
                    onChange={(e) => setFolderDraft(e.target.value)}
                    placeholder={defaultDerived}
                    aria-label="Synology NAS manuals folder path"
                    className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9"
                />
                <div className="flex shrink-0 items-center gap-2">
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={saveFolderMut.isPending || syncMut.isPending}
                        onClick={() => saveFolderMut.mutate()}
                    >
                        {saveFolderMut.isPending ? "Saving…" : "Save Folder"}
                    </Button>
                    <Button
                        size="sm"
                        variant="primary"
                        disabled={syncMut.isPending}
                        onClick={() => syncMut.mutate()}
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${syncMut.isPending ? "animate-spin" : ""}`} />
                        {syncMut.isPending ? "Syncing…" : "Sync with NAS"}
                    </Button>
                </div>
            </div>
        </div>
    );
}

export function HouseManualsPage() {
    const queryClient = useQueryClient();
    const [tab, setTab] = useState<"manuals" | "maintenance" | "tasks">(() => {
        if (typeof window === "undefined") return "manuals";
        const q = new URLSearchParams(window.location.search).get("tab");
        if (q === "maintenance" || q === "tasks" || q === "manuals") return q;
        return "manuals";
    });
    const [nowMs] = useState(() => Date.now());
    const [editingTask, setEditingTask] = useState<HouseMaintenanceTask | null>(null);
    const [archiveFilter, setArchiveFilter] = useState<"all" | "pdf" | "link">("all");
    const [pdfSearch, setPdfSearch] = useState(() =>
        typeof window !== "undefined" ? (new URLSearchParams(window.location.search).get("q") ?? "") : "",
    );
    const deferredPdfSearch = useDeferredValue(pdfSearch.trim());
    const [mediaTarget, setMediaTarget] = useState<MediaPreviewTarget | null>(null);

    const initialSharedParams = useMemo(() => {
        if (typeof window === "undefined") return { url: "", title: "" };
        const params = new URLSearchParams(window.location.search);
        const sharedUrl = params.get("shared_url") ?? "";
        const sharedText = params.get("shared_text") ?? "";
        const sharedTitle = params.get("shared_title") ?? "";
        const urlMatch = sharedUrl || sharedText.match(/https?:\/\/\S+/)?.[0] || "";
        return { url: urlMatch, title: sharedTitle };
    }, []);

    // Add Manual modal state (also auto-prefills if opened via PWA Share Target!)
    const [addOpen, setAddOpen] = useState(() => Boolean(initialSharedParams.url));
    const [addMode, setAddMode] = useState<"upload" | "url" | "link">(() =>
        initialSharedParams.url ? "url" : "upload",
    );
    const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
    const [manualTitle, setManualTitle] = useState(() => initialSharedParams.title);
    const [manualUrl, setManualUrl] = useState(() => initialSharedParams.url);
    const [manualAssetId, setManualAssetId] = useState("");
    const [manualNotes, setManualNotes] = useState("");
    const [busyDocId, setBusyDocId] = useState<string | null>(null);
    const [exportingAi, setExportingAi] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const [serviceOpen, setServiceOpen] = useState(false);
    const [taskOpen, setTaskOpen] = useState(false);
    const [svcAssetId, setSvcAssetId] = useState("");
    const [svcWork, setSvcWork] = useState("");
    const [svcDate, setSvcDate] = useState("");
    const [svcProvider, setSvcProvider] = useState("");
    const [svcNotes, setSvcNotes] = useState("");

    const {
        data: liveDocuments,
        isLoading: docsLoading,
        isError: docsError,
    } = useQuery(sentinelQueries.houseDocuments());
    const { data: offlineDocuments = [] } = useQuery({
        queryKey: ["offline-vault-documents"],
        queryFn: readOfflineDocuments,
        staleTime: Infinity,
    });
    const { data: pinnedManualIds = [] } = useQuery({
        queryKey: ["offline-pinned-manuals"],
        queryFn: listPinnedManualIds,
        staleTime: 10_000,
    });

    useEffect(() => {
        if (liveDocuments && liveDocuments.length > 0) {
            void saveOfflineDocuments(liveDocuments);
        }
    }, [liveDocuments]);

    const usingOfflineDocs = Boolean(docsError && offlineDocuments.length > 0);
    const documents = liveDocuments && liveDocuments.length > 0 ? liveDocuments : offlineDocuments;
    const pinnedSet = useMemo(() => new Set(pinnedManualIds), [pinnedManualIds]);
    const { data: entries = [] } = useQuery(sentinelQueries.houseMaintenanceEntries(null));
    const { data: tasks = [] } = useQuery(sentinelQueries.houseMaintenanceTasks(null));
    const { data: assets = [] } = useQuery(sentinelQueries.houseAssets(null));

    const { data: pageHits = [], isFetching: searchingPages } = useQuery({
        queryKey: ["house-manual-pages", deferredPdfSearch],
        queryFn: () => api.houseSearchManualPages(deferredPdfSearch),
        enabled: deferredPdfSearch.length >= 2,
        staleTime: 10_000,
    });

    const filteredDocs = useMemo(() => {
        return documents.filter((d) => {
            const isPdf =
                d.archive_status === "downloaded_original_pdf" || d.archive_status === "user_uploaded";
            if (archiveFilter === "pdf" && !isPdf) return false;
            if (archiveFilter === "link" && isPdf) return false;
            return true;
        });
    }, [documents, archiveFilter]);

    const vaultStats = useMemo(() => {
        let archivedPdfs = 0;
        let indexedPdfs = 0;
        let totalPages = 0;
        for (const d of documents) {
            if (d.archive_status === "downloaded_original_pdf" || d.archive_status === "user_uploaded") {
                archivedPdfs += 1;
            }
            if (d.extracted_text_status === "indexed") {
                indexedPdfs += 1;
                totalPages += d.page_count ?? 0;
            }
        }
        return { archivedPdfs, indexedPdfs, totalPages };
    }, [documents]);

    const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a.name])), [assets]);

    const refresh = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["house-documents"] }),
            queryClient.invalidateQueries({ queryKey: ["house-attachments"] }),
            queryClient.invalidateQueries({ queryKey: ["house-maintenance-entries"] }),
            queryClient.invalidateQueries({ queryKey: ["house-maintenance-tasks"] }),
            queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
            queryClient.invalidateQueries({ queryKey: ["house-asset"] }),
        ]);
    };

    const uploadManualMut = useMutation({
        mutationFn: async () => {
            if (addMode === "upload") {
                if (selectedFiles.length === 0) {
                    throw new Error("Choose at least one PDF file to upload");
                }
                for (const file of selectedFiles) {
                    const form = new FormData();
                    form.append("file", file);
                    form.append("role", "manual_pdf");
                    if (manualAssetId) form.append("asset_id", manualAssetId);
                    if (selectedFiles.length === 1 && manualTitle.trim()) {
                        form.append("title", manualTitle.trim());
                    }
                    if (manualNotes.trim()) form.append("description", manualNotes.trim());
                    await api.houseUploadAttachment(form);
                }
                return `${selectedFiles.length} PDF manual${selectedFiles.length === 1 ? "" : "s"} uploaded & indexed`;
            }
            if (!manualUrl.trim()) {
                throw new Error("Enter a manual URL");
            }
            const doc = await api.houseImportManualUrl({
                url: manualUrl.trim(),
                title: manualTitle.trim() || null,
                asset_id: manualAssetId || null,
                description: manualNotes.trim() || null,
                download_pdf: addMode === "url",
            });
            return addMode === "url"
                ? `Archived & indexed "${doc.title}"${doc.page_count ? ` (${doc.page_count}p)` : ""}`
                : `Saved reference link "${doc.title}"`;
        },
        onSuccess: async (msg) => {
            toast.ok(msg);
            setAddOpen(false);
            setSelectedFiles([]);
            setManualTitle("");
            setManualUrl("");
            setManualNotes("");
            await refresh();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not add manual");
        },
    });

    const handleCopyManualForAi = async (docId: string, title: string) => {
        setBusyDocId(docId);
        try {
            const res = await api.houseGetDocumentPages(docId);
            if (!res.markdown || res.returned_pages === 0) {
                toast.info(`No extracted text yet for "${title}" — try Re-index first.`);
                return;
            }
            await navigator.clipboard.writeText(res.markdown);
            toast.ok(`Copied "${title}" (${res.returned_pages} pages) for AI`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not copy manual text");
        } finally {
            setBusyDocId(null);
        }
    };

    const handleCopyAllAiIndex = async (download: boolean) => {
        setExportingAi(true);
        try {
            const bundle = await api.houseExportManualsAiIndex();
            if (download) {
                const blob = new Blob([bundle.markdown], { type: "text/markdown;charset=utf-8" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "sentinel-house-manuals-ai-index.md";
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                toast.ok(
                    `Downloaded AI bundle (${bundle.indexed_documents} PDFs · ${bundle.total_indexed_pages} pages)`,
                );
            } else {
                await navigator.clipboard.writeText(bundle.markdown);
                toast.ok(
                    `Copied full AI manual index (${bundle.indexed_documents} PDFs · ${bundle.total_indexed_pages} pages)`,
                );
            }
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not export AI index");
        } finally {
            setExportingAi(false);
        }
    };

    const handleReindexDoc = async (docId: string) => {
        setBusyDocId(docId);
        try {
            const updated = await api.houseReindexDocument(docId);
            await refresh();
            toast.ok(
                updated.extracted_text_status === "indexed"
                    ? `Indexed ${updated.page_count ?? "?"} pages in "${updated.title}"`
                    : `Finished scan (${updated.extracted_text_status})`,
            );
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Re-index failed");
        } finally {
            setBusyDocId(null);
        }
    };

    const handleArchiveLinkDoc = async (docId: string, url: string, title: string) => {
        setBusyDocId(docId);
        try {
            const updated = await api.houseImportManualUrl({
                url,
                title,
                document_id: docId,
                download_pdf: true,
            });
            await refresh();
            toast.ok(`Archived "${updated.title}" (${updated.page_count ?? "?"}p) locally!`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "URL did not return a direct PDF");
        } finally {
            setBusyDocId(null);
        }
    };

    const handleTogglePinOffline = async (docId: string, attachmentId: string, title: string) => {
        hapticTap();
        setBusyDocId(docId);
        const fileUrl = `/api/v1/house/attachments/${encodeURIComponent(attachmentId)}/content`;
        try {
            if (pinnedSet.has(docId)) {
                await unpinManualOffline(docId, fileUrl);
                toast.ok(`Removed "${title}" from device offline storage`);
            } else {
                await pinManualOffline(docId, fileUrl);
                toast.ok(`Saved "${title}" offline on this device`);
            }
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["offline-pinned-manuals"] }),
                queryClient.invalidateQueries({ queryKey: ["offline-vault-summary"] }),
            ]);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not update offline manual cache");
        } finally {
            setBusyDocId(null);
        }
    };

    const handleShareManual = async (doc: {
        id: string;
        title: string;
        attachment_id?: string | null;
        url?: string | null;
    }) => {
        hapticTap();
        if (doc.attachment_id) {
            setBusyDocId(doc.id);
            try {
                const fileUrl = `/api/v1/house/attachments/${encodeURIComponent(doc.attachment_id)}/content`;
                const resp = await fetch(fileUrl, { credentials: "same-origin" });
                if (resp.ok) {
                    const blob = await resp.blob();
                    const safe = doc.title
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, "-")
                        .replace(/^-|-$/g, "");
                    const file = new File([blob], `${safe || "manual"}.pdf`, {
                        type: blob.type || "application/pdf",
                    });
                    const outcome = await shareNativeOrCopy({
                        title: doc.title,
                        text: `House manual: ${doc.title}`,
                        files: [file],
                    });
                    if (outcome === "copied") {
                        toast.ok("Manual link copied");
                    }
                    return;
                }
            } catch {
                // fall through to URL share
            } finally {
                setBusyDocId(null);
            }
        }
        const outcome = await shareNativeOrCopy({
            title: doc.title,
            url: doc.url ?? window.location.href,
        });
        if (outcome === "copied") {
            toast.ok("Manual reference copied");
        }
    };

    const handleDeleteDoc = async (docId: string, title: string) => {
        if (!window.confirm(`Remove "${title}" from your Manuals Vault?`)) return;
        setBusyDocId(docId);
        try {
            await api.houseDeleteDocument(docId);
            await refresh();
            toast.ok(`Removed "${title}"`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not delete manual");
        } finally {
            setBusyDocId(null);
        }
    };

    const createServiceMutation = useMutation({
        mutationFn: async () =>
            api.houseCreateMaintenanceEntry({
                asset_id: svcAssetId,
                service_date: svcDate.trim() || null,
                work_performed: svcWork.trim(),
                provider: svcProvider.trim() || null,
                notes: svcNotes.trim() || null,
            }),
        onSuccess: async () => {
            setServiceOpen(false);
            setSvcWork("");
            setSvcDate("");
            setSvcProvider("");
            setSvcNotes("");
            await refresh();
        },
    });

    const completeTaskMutation = useMutation({
        mutationFn: (task: HouseMaintenanceTask) =>
            api.houseCompleteMaintenanceTask(task.id).then((res) => ({ res, title: task.title })),
        onSuccess: async ({ res, title }) => {
            hapticTap();
            const nextDate = formatShortDate(res.task.next_due_at);
            toast.ok(nextDate ? `Logged "${title}" · next due ${nextDate}` : `Marked "${title}" complete`);
            await refresh();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not complete maintenance task");
        },
    });

    return (
        <HousePdfSplitLayout
            pdfTarget={mediaTarget?.kind === "pdf" ? mediaTarget : null}
            onClosePdf={() => setMediaTarget(null)}
        >
            <div className="space-y-4 sm:space-y-5">
                <PageHeader
                    title="Manuals Vault, AI Index & Maintenance"
                    description="Upload or archive manufacturer PDFs in one place, search across every page, and expose structured citations to AI assistants via MCP or Markdown export."
                    actions={
                        <>
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setAddMode("upload");
                                    setAddOpen(true);
                                }}
                            >
                                <Upload className="h-3.5 w-3.5" />
                                Add Manual
                            </Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    setEditingTask(null);
                                    setTaskOpen(true);
                                }}
                            >
                                <Calendar className="h-3.5 w-3.5" />
                                New Task
                            </Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    setSvcAssetId(assets[0]?.id ?? "");
                                    setServiceOpen(true);
                                }}
                            >
                                <Wrench className="h-3.5 w-3.5" />
                                Record Service
                            </Button>
                        </>
                    }
                />

                <HouseSubNav />

                {usingOfflineDocs && (
                    <div className="flex items-center gap-2 rounded-xl border border-[var(--status-info)]/35 bg-[var(--status-info-bg)] px-3.5 py-2.5 text-[13px] font-medium text-[var(--status-info)]">
                        <WifiOff className="h-4 w-4 shrink-0" />
                        <span>
                            Viewing cached Offline Manuals Vault ({pinnedManualIds.length} PDF
                            {pinnedManualIds.length === 1 ? "" : "s"} pinned for offline reading).
                        </span>
                    </div>
                )}

                {/* Clean Sliding 3-Segment Control */}
                <SegmentedControl<"manuals" | "maintenance" | "tasks">
                    value={tab}
                    onChange={setTab}
                    size="md"
                    tone="accent"
                    ariaLabel="Manuals and maintenance sections"
                    className="w-full sm:w-auto"
                    options={[
                        { value: "manuals", label: `Manuals (${documents.length})` },
                        { value: "maintenance", label: `Service (${entries.length})` },
                        { value: "tasks", label: `Tasks (${tasks.length})` },
                    ]}
                />

                {tab === "manuals" && (
                    <div className="space-y-4 sm:space-y-5">
                        {/* Manuals Vault & AI Knowledge Index Bar */}
                        <div className="sentinel-surface-card flex flex-col gap-3 rounded-2xl p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
                            <div className="flex min-w-0 items-start gap-3">
                                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <Sparkles className="h-5 w-5" />
                                </span>
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                                            AI-Indexed Manuals Vault
                                        </span>
                                        <Badge tone="ok">MCP Ready</Badge>
                                    </div>
                                    <div className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">
                                        {vaultStats.archivedPdfs} PDFs archived · {vaultStats.totalPages}{" "}
                                        pages indexed for instant{" "}
                                        <KbdChord
                                            keys={["⌘", "K"]}
                                            size="xs"
                                            className="mx-0.5 hidden align-middle md:inline-flex"
                                        />
                                        <span className="md:hidden">Command Palette</span> &amp; AI retrieval
                                    </div>
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="primary"
                                    onClick={() => {
                                        setAddMode("upload");
                                        setAddOpen(true);
                                    }}
                                >
                                    <Upload className="h-3.5 w-3.5" />
                                    Add Manual
                                </Button>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={exportingAi}
                                    onClick={() => void handleCopyAllAiIndex(false)}
                                >
                                    {exportingAi ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                    )}
                                    Copy AI Index
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={exportingAi}
                                    onClick={() => void handleCopyAllAiIndex(true)}
                                >
                                    <Download className="h-3.5 w-3.5" />
                                    .md
                                </Button>
                            </div>
                        </div>

                        {/* Synology NAS Manuals Folder Sync */}
                        <NasManualsFolderBar />

                        {/* Full-text PDF Search */}
                        <div className="space-y-3">
                            <div className="relative">
                                <FileSearch className="pointer-events-none absolute top-1/2 left-3.5 h-5 w-5 -translate-y-1/2 text-[var(--text-muted)] sm:h-4 sm:w-4" />
                                <input
                                    type="search"
                                    value={pdfSearch}
                                    onChange={(e) => setPdfSearch(e.target.value)}
                                    placeholder="Search inside archived PDF manuals…"
                                    className="h-12 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 pl-11 text-[16px] text-[var(--text-primary)] shadow-[var(--shadow-sm)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:rounded-[var(--radius-sm)] sm:pl-10 sm:text-sm"
                                />
                            </div>

                            {deferredPdfSearch.length >= 2 && (
                                <div className="sentinel-surface-card space-y-2.5 rounded-xl p-3.5 sm:rounded-[var(--radius-md)] sm:p-4">
                                    {searchingPages ? (
                                        <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                            Searching manual pages…
                                        </p>
                                    ) : pageHits.length === 0 ? (
                                        <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                            No extracted PDF text matches "{deferredPdfSearch}".
                                        </p>
                                    ) : (
                                        <div className="grid gap-2.5 md:grid-cols-2">
                                            {pageHits.map((hit) => {
                                                const scopeMeta = matchScopeMeta(hit.match_scope);
                                                const doc = documents.find((d) => d.id === hit.document_id);
                                                return (
                                                    <button
                                                        key={`${hit.document_id}-p${hit.page_number}`}
                                                        type="button"
                                                        onClick={() => {
                                                            if (hit.attachment_id) {
                                                                setMediaTarget({
                                                                    kind: "pdf",
                                                                    attachmentId: hit.attachment_id,
                                                                    title: hit.document_title,
                                                                    page: hit.page_number,
                                                                    document: doc,
                                                                });
                                                            }
                                                        }}
                                                        className="cursor-pointer rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5 text-left active:scale-[0.99] hover:border-[var(--accent)]"
                                                    >
                                                        <div className="flex items-start justify-between gap-2">
                                                            <span className="text-[14.5px] font-semibold leading-snug text-[var(--text-primary)] sm:text-xs">
                                                                {hit.document_title}
                                                            </span>
                                                            <Badge tone="accent" className="shrink-0">
                                                                p.{hit.page_number}
                                                            </Badge>
                                                        </div>
                                                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                                                            <Badge tone={scopeMeta.tone}>
                                                                {scopeMeta.label}
                                                            </Badge>
                                                            {hit.revision_match_to_owner_paperwork ===
                                                                false && (
                                                                <Badge tone="warn">
                                                                    Rev {hit.archived_revision} ≠{" "}
                                                                    {hit.owner_paperwork_revision}
                                                                </Badge>
                                                            )}
                                                        </div>
                                                        <p className="mt-2 line-clamp-3 text-[13.5px] leading-relaxed text-[var(--text-secondary)] sm:text-xs">
                                                            {hit.snippet}
                                                        </p>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Filter Pills */}
                        <SegmentedControl<"all" | "pdf" | "link">
                            value={archiveFilter}
                            onChange={setArchiveFilter}
                            size="sm"
                            tone="surface"
                            ariaLabel="Manual archive filter"
                            className="w-full sm:w-auto"
                            options={[
                                { value: "all", label: "All" },
                                { value: "pdf", label: "Archived PDFs" },
                                { value: "link", label: "External Links" },
                            ]}
                        />

                        {/* Document Catalog — Sortable TanStack Table on desktop, clean cards on mobile */}
                        {docsLoading ? (
                            <p className="py-8 text-center text-[14.5px] text-[var(--text-muted)] sm:text-xs">
                                Loading documents…
                            </p>
                        ) : filteredDocs.length === 0 ? (
                            <EmptyState
                                title="No manuals in this category"
                                description="Import your House baseline ZIP bundle to archive and index manufacturer PDFs."
                            />
                        ) : (
                            <HouseDataTable<HouseDocument>
                                data={filteredDocs}
                                initialSorting={[{ id: "title", desc: false }]}
                                getRowId={(doc) => doc.id}
                                isRowHighlighted={(doc) =>
                                    mediaTarget?.kind === "pdf" &&
                                    Boolean(doc.attachment_id) &&
                                    mediaTarget.attachmentId === doc.attachment_id
                                }
                                onRowClick={(doc) => {
                                    if (doc.attachment_id) {
                                        setMediaTarget({
                                            kind: "pdf",
                                            attachmentId: doc.attachment_id,
                                            title: doc.title,
                                            document: doc,
                                        });
                                    }
                                }}
                                columns={buildManualColumns({
                                    assetMap,
                                    pinnedSet,
                                    busyDocId,
                                    onOpenPdf: (doc) =>
                                        setMediaTarget({
                                            kind: "pdf",
                                            attachmentId: doc.attachment_id ?? "",
                                            title: doc.title,
                                            document: doc,
                                        }),
                                    onTogglePin: (docId, attachmentId, title) =>
                                        void handleTogglePinOffline(docId, attachmentId, title),
                                    onCopyForAi: (docId, title) => void handleCopyManualForAi(docId, title),
                                    onReindex: (docId) => void handleReindexDoc(docId),
                                    onArchiveLink: (docId, url, title) =>
                                        void handleArchiveLinkDoc(docId, url, title),
                                    onShare: (doc) => void handleShareManual(doc),
                                    onDelete: (docId, title) => void handleDeleteDoc(docId, title),
                                })}
                                renderMobileCard={(doc) => {
                                    const scopeMeta = matchScopeMeta(doc.match_scope);
                                    const isViewing =
                                        mediaTarget?.kind === "pdf" &&
                                        Boolean(doc.attachment_id) &&
                                        mediaTarget.attachmentId === doc.attachment_id;
                                    return (
                                        <div
                                            className={`sentinel-surface-card flex flex-col justify-between gap-3 rounded-xl p-4 transition ${
                                                isViewing
                                                    ? "border-[var(--accent)] ring-1 ring-[var(--accent)]/40"
                                                    : ""
                                            }`}
                                        >
                                            <div className="space-y-2">
                                                <div className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
                                                    {doc.title}
                                                </div>
                                                <div className="flex flex-wrap gap-1.5">
                                                    <Badge
                                                        tone={
                                                            doc.archive_status ===
                                                                "downloaded_original_pdf" ||
                                                            doc.archive_status === "user_uploaded"
                                                                ? "ok"
                                                                : "neutral"
                                                        }
                                                    >
                                                        {doc.archive_status === "downloaded_original_pdf"
                                                            ? "Archived PDF"
                                                            : doc.archive_status === "user_uploaded"
                                                              ? "Uploaded PDF"
                                                              : "External Link"}
                                                    </Badge>
                                                    <Badge tone={scopeMeta.tone}>{scopeMeta.label}</Badge>
                                                    {doc.page_count && (
                                                        <Badge tone="info">{doc.page_count}p</Badge>
                                                    )}
                                                </div>
                                                {doc.applicability && (
                                                    <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                                                        {doc.applicability}
                                                    </p>
                                                )}
                                            </div>

                                            <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                                                {doc.linked_asset_ids.length > 0 && (
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        {doc.linked_asset_ids.map((aid) => (
                                                            <Link
                                                                key={aid}
                                                                to="/house/assets/$assetId"
                                                                params={{ assetId: aid }}
                                                                className="rounded-md bg-[var(--bg-subtle)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent)] hover:underline"
                                                            >
                                                                {assetMap.get(aid) ?? aid}
                                                            </Link>
                                                        ))}
                                                    </div>
                                                )}
                                                <div className="flex flex-wrap items-center gap-2">
                                                    {doc.attachment_id ? (
                                                        <>
                                                            <Button
                                                                size="sm"
                                                                variant="primary"
                                                                onClick={() =>
                                                                    setMediaTarget({
                                                                        kind: "pdf",
                                                                        attachmentId: doc.attachment_id ?? "",
                                                                        title: doc.title,
                                                                        document: doc,
                                                                    })
                                                                }
                                                            >
                                                                <BookOpen className="h-3.5 w-3.5" />
                                                                Read PDF
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant={
                                                                    pinnedSet.has(doc.id)
                                                                        ? "secondary"
                                                                        : "ghost"
                                                                }
                                                                disabled={busyDocId === doc.id}
                                                                onClick={() =>
                                                                    void handleTogglePinOffline(
                                                                        doc.id,
                                                                        doc.attachment_id ?? "",
                                                                        doc.title,
                                                                    )
                                                                }
                                                            >
                                                                {pinnedSet.has(doc.id) ? (
                                                                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                                                ) : (
                                                                    <Pin className="h-3.5 w-3.5" />
                                                                )}
                                                                {pinnedSet.has(doc.id) ? "Offline" : "Pin"}
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                disabled={busyDocId === doc.id}
                                                                onClick={() => void handleShareManual(doc)}
                                                            >
                                                                <Share2 className="h-3.5 w-3.5" />
                                                                Share
                                                            </Button>
                                                        </>
                                                    ) : doc.url ? (
                                                        <a
                                                            href={doc.url}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 text-xs font-medium text-[var(--accent)]"
                                                        >
                                                            Open Reference
                                                            <ExternalLink className="h-3.5 w-3.5" />
                                                        </a>
                                                    ) : null}
                                                    {doc.archive_status === "user_uploaded" && (
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            aria-label={`Delete ${doc.title}`}
                                                            disabled={busyDocId === doc.id}
                                                            onClick={() =>
                                                                void handleDeleteDoc(doc.id, doc.title)
                                                            }
                                                            className="ml-auto text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </Button>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                }}
                            />
                        )}
                    </div>
                )}

                {tab === "maintenance" && (
                    <Section
                        title={`Service History (${entries.length})`}
                        subtitle="Unknown service dates remain explicitly blank."
                        actions={
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setSvcAssetId(assets[0]?.id ?? "");
                                    setServiceOpen(true);
                                }}
                            >
                                <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                Log Service
                            </Button>
                        }
                    >
                        {entries.length === 0 ? (
                            <EmptyState
                                title="No service entries yet"
                                description="Log filter changes, tank flushes, septic pumpouts, HVAC tune-ups, or electrical work."
                            />
                        ) : (
                            <ServiceHistoryTable
                                entries={entries}
                                assetMap={assetMap}
                                searchPlaceholder="Filter service history…"
                            />
                        )}
                    </Section>
                )}

                {tab === "tasks" && (
                    <Section
                        title={`Recurring Maintenance Tasks (${tasks.length})`}
                        subtitle="Edit cadence, next due dates, and steps, pause reminders, or mark tasks done in one tap."
                        actions={
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setEditingTask(null);
                                    setTaskOpen(true);
                                }}
                            >
                                <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                Add Task
                            </Button>
                        }
                    >
                        {tasks.length === 0 ? (
                            <EmptyState
                                title="No recurring tasks yet"
                                description="Schedule reminders for HVAC filter replacements, septic inspections, well water testing, or anode rod checks."
                            />
                        ) : (
                            <MaintenanceTasksTable
                                tasks={tasks}
                                nowMs={nowMs}
                                busyTaskId={
                                    completeTaskMutation.isPending
                                        ? (completeTaskMutation.variables?.id ?? null)
                                        : null
                                }
                                onComplete={(task) => completeTaskMutation.mutate(task)}
                                onEdit={(task) => {
                                    setEditingTask(task);
                                    setTaskOpen(true);
                                }}
                                searchPlaceholder="Filter maintenance tasks…"
                            />
                        )}
                    </Section>
                )}

                <HouseMediaViewerModal
                    target={mediaTarget?.kind === "photo" ? mediaTarget : null}
                    onClose={() => setMediaTarget(null)}
                />

                <ModalDialog
                    open={serviceOpen}
                    onOpenChange={setServiceOpen}
                    title="Record Service Entry"
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setServiceOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={!svcAssetId || !svcWork.trim() || createServiceMutation.isPending}
                                onClick={() => createServiceMutation.mutate()}
                            >
                                Save Entry
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-3 text-[14px] sm:text-xs">
                        <label className="block space-y-1">
                            <span className="font-medium">Equipment Asset</span>
                            <select
                                value={svcAssetId}
                                onChange={(e) => setSvcAssetId(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                {assets.map((a) => (
                                    <option key={a.id} value={a.id}>
                                        {a.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Work Performed</span>
                            <input
                                type="text"
                                value={svcWork}
                                onChange={(e) => setSvcWork(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block space-y-1">
                                <span className="font-medium">Service Date</span>
                                <input
                                    type="date"
                                    value={svcDate}
                                    onChange={(e) => setSvcDate(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                            <label className="block space-y-1">
                                <span className="font-medium">Provider</span>
                                <input
                                    type="text"
                                    value={svcProvider}
                                    onChange={(e) => setSvcProvider(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                        </div>
                        <label className="block space-y-1">
                            <span className="font-medium">Notes</span>
                            <textarea
                                rows={3}
                                value={svcNotes}
                                onChange={(e) => setSvcNotes(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] sm:p-2.5 sm:text-xs"
                            />
                        </label>
                    </div>
                </ModalDialog>

                <MaintenanceTaskModal
                    open={taskOpen}
                    onOpenChange={(open) => {
                        setTaskOpen(open);
                        if (!open) setEditingTask(null);
                    }}
                    task={editingTask}
                    defaultAssetId={assets[0]?.id}
                />

                <ModalDialog
                    open={addOpen}
                    onOpenChange={setAddOpen}
                    title="Add Manual to Vault"
                    description="Uploaded and imported PDFs are stored locally on your Sentinel server and automatically indexed page-by-page for Command Palette search and AI assistants."
                    size="md"
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setAddOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={
                                    uploadManualMut.isPending ||
                                    (addMode === "upload" ? selectedFiles.length === 0 : !manualUrl.trim())
                                }
                                onClick={() => uploadManualMut.mutate()}
                            >
                                {uploadManualMut.isPending ? (
                                    <>
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        Indexing…
                                    </>
                                ) : addMode === "upload" ? (
                                    <>
                                        <Upload className="h-3.5 w-3.5" />
                                        Upload &amp; Index
                                    </>
                                ) : addMode === "url" ? (
                                    <>
                                        <Download className="h-3.5 w-3.5" />
                                        Archive &amp; Index PDF
                                    </>
                                ) : (
                                    <>
                                        <Link2 className="h-3.5 w-3.5" />
                                        Save Link
                                    </>
                                )}
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-4 text-[14px] sm:text-xs">
                        <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-1">
                            {(
                                [
                                    ["upload", "Upload PDF"],
                                    ["url", "PDF URL"],
                                    ["link", "Web Link"],
                                ] as const
                            ).map(([mode, label]) => (
                                <button
                                    key={mode}
                                    type="button"
                                    onClick={() => setAddMode(mode)}
                                    className={`min-h-[38px] cursor-pointer rounded-lg px-2 text-[12.5px] font-semibold transition-colors ${
                                        addMode === mode
                                            ? "sentinel-nav-pill-active"
                                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>

                        {addMode === "upload" ? (
                            <div className="space-y-2">
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept="application/pdf,.pdf"
                                    multiple
                                    onChange={(e) => setSelectedFiles(Array.from(e.target.files ?? []))}
                                    className="hidden"
                                />
                                <button
                                    type="button"
                                    onClick={() => fileInputRef.current?.click()}
                                    className="flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/55 px-4 py-6 text-center transition hover:border-[var(--accent)]"
                                >
                                    <Upload className="h-6 w-6 text-[var(--accent)]" />
                                    <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                                        {selectedFiles.length > 0
                                            ? `${selectedFiles.length} PDF${selectedFiles.length === 1 ? "" : "s"} selected`
                                            : "Tap to choose PDF manual(s)"}
                                    </div>
                                    <div className="text-[12px] text-[var(--text-muted)]">
                                        {selectedFiles.length > 0
                                            ? selectedFiles.map((f) => f.name).join(", ")
                                            : "Supports selecting multiple manuals from Files or iCloud Drive"}
                                    </div>
                                </button>
                            </div>
                        ) : (
                            <label className="block space-y-1">
                                <span className="font-medium">
                                    {addMode === "url" ? "Direct PDF URL" : "Manufacturer / Support URL"}
                                </span>
                                <input
                                    type="url"
                                    value={manualUrl}
                                    onChange={(e) => setManualUrl(e.target.value)}
                                    placeholder={
                                        addMode === "url"
                                            ? "https://manufacturer.com/manual.pdf"
                                            : "https://manufacturer.com/support/product"
                                    }
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                        )}

                        {(addMode !== "upload" || selectedFiles.length <= 1) && (
                            <label className="block space-y-1">
                                <span className="font-medium">Title (optional)</span>
                                <input
                                    type="text"
                                    value={manualTitle}
                                    onChange={(e) => setManualTitle(e.target.value)}
                                    placeholder="e.g. Bosch 800 Dishwasher Use & Care Manual"
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                        )}

                        <label className="block space-y-1">
                            <span className="font-medium">Link to Equipment (optional)</span>
                            <select
                                value={manualAssetId}
                                onChange={(e) => setManualAssetId(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="">General house manual (unlinked)</option>
                                {assets.map((a) => (
                                    <option key={a.id} value={a.id}>
                                        {a.name}
                                        {a.model ? ` (${a.model})` : ""}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className="block space-y-1">
                            <span className="font-medium">Notes / Covered Models (optional)</span>
                            <textarea
                                rows={2}
                                value={manualNotes}
                                onChange={(e) => setManualNotes(e.target.value)}
                                placeholder="Model numbers, filter sizes, or purchase notes…"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] sm:p-2.5 sm:text-xs"
                            />
                        </label>
                    </div>
                </ModalDialog>
            </div>
        </HousePdfSplitLayout>
    );
}
