import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import {
    AlertTriangle,
    BookOpen,
    Box,
    CheckCircle2,
    Cpu,
    Download,
    Droplets,
    ExternalLink,
    FileText,
    Flame,
    GitBranch,
    Home,
    Maximize2,
    Minimize2,
    Network,
    Upload,
    Waves,
    X,
    Zap,
} from "lucide-react";
import { api, type HouseAttachment, type HouseDocument, type StageImportPreview } from "../../api/client";
import { Badge, Button, ModalDialog, formatBytes } from "../ui";

export type BadgeTone = "neutral" | "ok" | "warn" | "err" | "info" | "accent";

export function systemIcon(slug: string): ReactNode {
    switch (slug) {
        case "electrical":
            return <Zap className="h-4 w-4" />;
        case "hvac":
            return <Flame className="h-4 w-4" />;
        case "water":
            return <Droplets className="h-4 w-4" />;
        case "septic":
            return <Waves className="h-4 w-4" />;
        case "network":
            return <Network className="h-4 w-4" />;
        default:
            return <Cpu className="h-4 w-4" />;
    }
}

export function equipmentStatusMeta(status: string): { label: string; tone: BadgeTone } {
    switch (status) {
        case "documented":
            return { label: "Documented", tone: "info" };
        case "in_service":
            return { label: "In Service", tone: "info" };
        case "needs_verification":
            return { label: "Needs Verification", tone: "warn" };
        case "out_of_service":
            return { label: "Out of Service", tone: "err" };
        default:
            return { label: status.replaceAll("_", " "), tone: "neutral" };
    }
}

export function connectivityStatusMeta(status: string): { label: string; tone: BadgeTone } {
    switch (status) {
        case "connected":
            return { label: "Connected", tone: "ok" };
        case "degraded":
            return { label: "Degraded", tone: "warn" };
        case "not_connected":
            return { label: "Not Connected", tone: "neutral" };
        default:
            return { label: "Connectivity Unknown", tone: "neutral" };
    }
}

export function identificationStatusMeta(status: string): { label: string; tone: BadgeTone } {
    switch (status) {
        case "observed":
        case "verified":
            return { label: "Observed", tone: "info" };
        case "label_reported":
            return { label: "Label Reported", tone: "warn" };
        case "user_reported":
            return { label: "User Reported", tone: "accent" };
        case "tentative":
            return { label: "Tentative", tone: "warn" };
        default:
            return { label: "Model Unverified", tone: "warn" };
    }
}

export function verificationStatusMeta(status: string): { label: string; tone: BadgeTone } {
    switch (status) {
        case "verified":
            return { label: "Verified", tone: "ok" };
        case "likely_unverified":
            return { label: "Likely (Unverified)", tone: "warn" };
        case "label_reported_untraced":
            return { label: "Label Reported (Untraced)", tone: "warn" };
        case "tentative":
            return { label: "Tentative", tone: "warn" };
        default:
            return { label: status.replaceAll("_", " "), tone: "neutral" };
    }
}

export function attachmentAvailabilityMeta(avail: string): { label: string; tone: BadgeTone } {
    switch (avail) {
        case "available":
            return { label: "File Available", tone: "ok" };
        case "fallback_available":
            return { label: "Bundle Copy Available", tone: "info" };
        case "ambiguous":
            return { label: "Ambiguous Match", tone: "warn" };
        case "root_unconfigured":
            return { label: "NAS Root Unconfigured", tone: "warn" };
        case "root_unavailable":
            return { label: "NAS Unavailable", tone: "err" };
        case "reference_only":
            return { label: "External Link Only", tone: "neutral" };
        default:
            return { label: "File Missing", tone: "err" };
    }
}

export function matchScopeMeta(scope: string): { label: string; tone: BadgeTone } {
    switch (scope) {
        case "exact_model":
            return { label: "Exact Model Manual", tone: "info" };
        case "family_manual":
            return { label: "Family Manual", tone: "warn" };
        case "candidate_reference":
            return { label: "Candidate Reference", tone: "warn" };
        case "manufacturer_index":
            return { label: "Manufacturer Index", tone: "neutral" };
        default:
            return { label: "General Reference", tone: "neutral" };
    }
}

export function formatSpecValue(value: unknown, unit?: string | null): string {
    if (value === null || value === undefined) {
        return "Unknown";
    }
    const base =
        typeof value === "string"
            ? value
            : typeof value === "number" || typeof value === "boolean"
              ? String(value)
              : JSON.stringify(value);
    return unit ? `${base} ${unit}` : base;
}

export function HouseSubNav({ rightSlot }: { rightSlot?: ReactNode }) {
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    const tabs = [
        { to: "/house", label: "Devices", icon: Home, exact: true },
        { to: "/house/twin", label: "3D House", icon: Box, exact: false },
        { to: "/house/electrical", label: "Electrical", icon: Zap, exact: false },
        { to: "/house/relationships", label: "Topology", icon: GitBranch, exact: false },
        { to: "/house/manuals", label: "Manuals", icon: BookOpen, exact: false },
        { to: "/house/binder", label: "Binder", icon: FileText, exact: false },
    ];

    return (
        <div className="mb-4 flex flex-col gap-2.5 sm:mb-5 sm:flex-row sm:items-center sm:justify-between sm:border-b sm:border-[var(--border-subtle)] sm:pb-3">
            <nav
                aria-label="House views"
                className="no-scrollbar -mx-3.5 flex items-center gap-1.5 overflow-x-auto px-3.5 py-0.5 sm:mx-0 sm:px-0 sm:py-0"
            >
                {tabs.map((t) => {
                    const active = t.exact ? pathname === t.to : pathname.startsWith(t.to);
                    const Icon = t.icon;
                    return (
                        <Link
                            key={t.to}
                            to={t.to}
                            className={`inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-full border px-3.5 py-2 text-[14px] font-medium whitespace-nowrap transition-all active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/40 focus-visible:shadow-none sm:min-h-0 sm:rounded-[var(--radius-sm)] sm:px-3 sm:py-1.5 sm:text-xs ${
                                active
                                    ? "border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:border-transparent sm:bg-transparent"
                            }`}
                        >
                            <Icon className="h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5" />
                            <span>{t.label}</span>
                        </Link>
                    );
                })}
            </nav>
            {rightSlot && <div className="hidden flex-wrap items-center gap-2 sm:flex">{rightSlot}</div>}
        </div>
    );
}

export interface MediaPreviewTarget {
    kind: "photo" | "pdf";
    attachmentId: string;
    title: string;
    page?: number;
    attachment?: HouseAttachment;
    document?: HouseDocument;
}

function useDesktopSplitViewport(): boolean {
    const [isDesktop, setIsDesktop] = useState<boolean>(() =>
        typeof window !== "undefined" ? window.matchMedia("(min-width: 1024px)").matches : true,
    );
    useEffect(() => {
        if (typeof window === "undefined") return;
        const mq = window.matchMedia("(min-width: 1024px)");
        const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    }, []);
    return isDesktop;
}

/**
 * Split-pane layout for House Registry pages:
 * - On desktop/landscape tablet (`lg+`), opens any selected PDF manual in a sticky,
 *   scrollable right-hand column right beside the equipment/maintenance record on the left.
 * - On mobile / narrow portrait screens (`< lg`), falls back cleanly to the mobile modal launcher.
 */
export function HousePdfSplitLayout({
    pdfTarget,
    onClosePdf,
    children,
}: {
    pdfTarget: MediaPreviewTarget | null;
    onClosePdf: () => void;
    children: ReactNode;
}) {
    const isDesktop = useDesktopSplitViewport();
    const [widePane, setWidePane] = useState(false);

    const activePdf = pdfTarget && pdfTarget.kind === "pdf" ? pdfTarget : null;
    const showSidePane = Boolean(activePdf && isDesktop);

    const baseUrl = activePdf
        ? `/api/v1/house/attachments/${encodeURIComponent(activePdf.attachmentId)}`
        : "";
    const contentUrl = activePdf
        ? activePdf.page && activePdf.page > 0
            ? `${baseUrl}/content#page=${activePdf.page}`
            : `${baseUrl}/content`
        : "";
    const downloadUrl = activePdf ? `${baseUrl}/download` : "";

    return (
        <>
            <div
                className={
                    showSidePane
                        ? `grid items-start gap-5 ${
                              widePane
                                  ? "lg:grid-cols-[minmax(0,1fr)_minmax(520px,58%)]"
                                  : "lg:grid-cols-[minmax(0,1fr)_minmax(440px,48%)]"
                          }`
                        : ""
                }
            >
                <div className="min-w-0">{children}</div>

                {showSidePane && activePdf && (
                    <aside
                        aria-label={`PDF Viewer: ${activePdf.title}`}
                        className="sentinel-surface-card sticky top-2 flex h-[calc(100dvh-6.25rem)] min-w-0 flex-col overflow-hidden rounded-2xl border-[var(--border-strong)] shadow-xl"
                    >
                        {/* Viewer Toolbar */}
                        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 px-3.5 py-2.5">
                            <div className="flex min-w-0 items-center gap-2">
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <BookOpen className="h-3.5 w-3.5" />
                                </span>
                                <div className="min-w-0">
                                    <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        {activePdf.title}
                                    </div>
                                    <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                        <span>PDF Manual</span>
                                        {activePdf.page && activePdf.page > 0 && (
                                            <span className="font-mono font-semibold text-[var(--accent)]">
                                                · Page {activePdf.page}
                                            </span>
                                        )}
                                        {activePdf.attachment?.byte_size ? (
                                            <span>· {formatBytes(activePdf.attachment.byte_size)}</span>
                                        ) : null}
                                    </div>
                                </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => setWidePane((w) => !w)}
                                    title={widePane ? "Standard split width" : "Wider PDF view"}
                                    aria-label={widePane ? "Standard split width" : "Wider PDF view"}
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    {widePane ? (
                                        <Minimize2 className="h-3.5 w-3.5" />
                                    ) : (
                                        <Maximize2 className="h-3.5 w-3.5" />
                                    )}
                                </button>
                                <a
                                    href={contentUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    title="Open PDF in new tab"
                                    aria-label="Open PDF in new tab"
                                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                                <a
                                    href={downloadUrl}
                                    title="Download original PDF"
                                    aria-label="Download original PDF"
                                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <Download className="h-3.5 w-3.5" />
                                </a>
                                <button
                                    type="button"
                                    onClick={onClosePdf}
                                    title="Close PDF viewer"
                                    aria-label="Close PDF viewer"
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                        </div>

                        {activePdf.document?.revision_match_to_owner_paperwork === false && (
                            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] px-3.5 py-2 text-[11.5px] text-[var(--status-warn)]">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">
                                    Archived rev{" "}
                                    <code className="font-mono">
                                        {activePdf.document.archived_revision ?? "unknown"}
                                    </code>{" "}
                                    differs from on-site booklet{" "}
                                    <code className="font-mono">
                                        {activePdf.document.owner_paperwork_revision ?? "unknown"}
                                    </code>
                                    .
                                </span>
                            </div>
                        )}

                        {/* Native Scrollable PDF Viewer */}
                        <object
                            key={contentUrl}
                            data={contentUrl}
                            type="application/pdf"
                            aria-label={activePdf.title}
                            className="min-h-0 w-full flex-1 bg-[var(--bg-canvas)]"
                        >
                            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-[var(--text-secondary)]">
                                <p>
                                    Inline PDF preview is unavailable in this browser. Open in a new tab or
                                    download the manual.
                                </p>
                                <a
                                    href={contentUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3.5 py-2 font-medium text-[var(--accent-fg)]"
                                >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    Open PDF{activePdf.page ? ` (Page ${activePdf.page})` : ""}
                                </a>
                            </div>
                        </object>
                    </aside>
                )}
            </div>

            {activePdf && !isDesktop && <HouseMediaViewerModal target={activePdf} onClose={onClosePdf} />}
        </>
    );
}

export function HouseMediaViewerModal({
    target,
    onClose,
}: {
    target: MediaPreviewTarget | null;
    onClose: () => void;
}) {
    if (!target) return null;
    const baseUrl = `/api/v1/house/attachments/${encodeURIComponent(target.attachmentId)}`;
    const contentUrl =
        target.kind === "pdf" && target.page && target.page > 0
            ? `${baseUrl}/content#page=${target.page}`
            : `${baseUrl}/content`;
    const downloadUrl = `${baseUrl}/download`;

    return (
        <ModalDialog
            open={Boolean(target)}
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
            title={target.title}
            description={
                target.kind === "pdf"
                    ? target.page
                        ? `Authenticated PDF stream — opened at page ${target.page}`
                        : "Authenticated Range-streamed PDF manual"
                    : (target.attachment?.description ?? "Authenticated equipment photo")
            }
            size="xl"
            footer={
                <div className="flex w-full flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                        {target.attachment?.byte_size ? (
                            <span>{formatBytes(target.attachment.byte_size)}</span>
                        ) : null}
                        {target.attachment?.root_relative_path ? (
                            <span className="font-mono">{target.attachment.root_relative_path}</span>
                        ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                        <a
                            href={contentUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] sm:min-h-0 sm:h-8"
                        >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open Tab
                        </a>
                        <a
                            href={downloadUrl}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] sm:min-h-0 sm:h-8"
                        >
                            <Download className="h-3.5 w-3.5" />
                            Download Original
                        </a>
                        <Button variant="primary" size="sm" onClick={onClose}>
                            Close
                        </Button>
                    </div>
                </div>
            }
        >
            <div className="space-y-3">
                {target.document?.revision_match_to_owner_paperwork === false && (
                    <div className="flex items-start gap-2.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] p-3 text-xs text-[var(--status-warn)]">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>
                            <div className="font-semibold">
                                Document revision differs from photographed paperwork
                            </div>
                            <p className="mt-0.5 opacity-90">
                                Archived PDF revision is{" "}
                                <code className="font-mono">
                                    {target.document.archived_revision ?? "unknown"}
                                </code>
                                , while the photographed booklet on-site is{" "}
                                <code className="font-mono">
                                    {target.document.owner_paperwork_revision ?? "unknown"}
                                </code>
                                . Verify revision-specific wiring or menus against the physical booklet.
                            </p>
                        </div>
                    </div>
                )}

                {target.attachment?.resolution_status === "candidate_hash_differs" && (
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5 text-xs text-[var(--text-secondary)]">
                        <div className="font-medium text-[var(--text-primary)]">
                            Original NAS file differs from inventory chat-upload hash (both preserved)
                        </div>
                        <div className="mt-1 grid gap-1 font-mono text-[11px] text-[var(--text-muted)] sm:grid-cols-2">
                            <span className="truncate">
                                Inventory SHA-256: {target.attachment.source_sha256?.slice(0, 16) ?? "—"}…
                            </span>
                            <span className="truncate">
                                Discovered SHA-256: {target.attachment.discovered_sha256?.slice(0, 16) ?? "—"}
                                …
                            </span>
                        </div>
                    </div>
                )}

                {target.kind === "photo" ? (
                    <div className="flex justify-center overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-black/35 p-1.5 sm:p-2">
                        <img
                            src={contentUrl}
                            alt={target.title}
                            className="max-h-[62dvh] w-full rounded object-contain sm:max-h-[65dvh] sm:w-auto"
                        />
                    </div>
                ) : (
                    <>
                        {/* Native Safari mobile PDF launcher (avoids iOS Safari embedded <object> truncation) */}
                        <div className="flex flex-col items-center gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-5 text-center sm:hidden">
                            <BookOpen className="h-9 w-9 text-[var(--accent)]" />
                            <div className="space-y-1">
                                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    {target.title}
                                </div>
                                <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                                    {target.page
                                        ? `Opens directly at Page ${target.page} in Safari's native full-screen PDF reader with pinch-zoom and search.`
                                        : "Opens in Safari's native full-screen PDF reader with pinch-zoom and text search."}
                                </p>
                            </div>
                            <a
                                href={contentUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-[15px] font-semibold text-[var(--accent-fg)] active:scale-[0.98]"
                            >
                                <ExternalLink className="h-4 w-4" />
                                Open PDF in Safari{target.page ? ` (Page ${target.page})` : ""}
                            </a>
                        </div>
                        <div className="hidden overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] sm:block">
                            <object
                                data={contentUrl}
                                type="application/pdf"
                                aria-label={target.title}
                                className="h-[65dvh] w-full"
                            >
                                <div className="flex h-[32dvh] flex-col items-center justify-center gap-3 p-6 text-center text-xs text-[var(--text-secondary)]">
                                    <p>
                                        Inline PDF preview is not supported by this browser. Open in a new tab
                                        or download the original manual.
                                    </p>
                                    <a
                                        href={contentUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3.5 py-2 font-medium text-[var(--accent-fg)]"
                                    >
                                        <ExternalLink className="h-3.5 w-3.5" />
                                        Open PDF{target.page ? ` (Page ${target.page})` : ""}
                                    </a>
                                </div>
                            </object>
                        </div>
                    </>
                )}
            </div>
        </ModalDialog>
    );
}

export function HouseImportModal({
    open,
    onOpenChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const queryClient = useQueryClient();
    const [mode, setMode] = useState<"zip" | "json">("zip");
    const [zipFile, setZipFile] = useState<File | null>(null);
    const [jsonText, setJsonText] = useState("");
    const [jsonFilename, setJsonFilename] = useState<string>("sentinel-home-inventory.json");
    const [preview, setPreview] = useState<StageImportPreview | null>(null);
    const [resultMessage, setResultMessage] = useState<string | null>(null);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    const invalidateHouse = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
            queryClient.invalidateQueries({ queryKey: ["house-assets"] }),
            queryClient.invalidateQueries({ queryKey: ["house-circuits"] }),
            queryClient.invalidateQueries({ queryKey: ["house-documents"] }),
            queryClient.invalidateQueries({ queryKey: ["house-relationships"] }),
            queryClient.invalidateQueries({ queryKey: ["house-questions"] }),
        ]);
    };

    const zipMutation = useMutation({
        mutationFn: async (file: File) => api.houseImportZipBundle(file, true),
        onSuccess: async () => {
            setErrorMessage(null);
            setResultMessage("Bundle extracted, PDF manuals text-indexed, and inventory committed.");
            setZipFile(null);
            await invalidateHouse();
        },
        onError: (err: Error) => {
            setErrorMessage(err.message);
        },
    });

    const stageMutation = useMutation({
        mutationFn: async () => api.houseStageImport(jsonText, jsonFilename),
        onSuccess: (data) => {
            setErrorMessage(null);
            setPreview(data);
        },
        onError: (err: Error) => {
            setErrorMessage(err.message);
        },
    });

    const commitMutation = useMutation({
        mutationFn: async (runId: string) => api.houseCommitImport(runId),
        onSuccess: async (run) => {
            setErrorMessage(null);
            setResultMessage(
                `Committed ${run.source_record_id} rev ${run.revision} (${run.conflicts.length} conflicts preserved for review).`,
            );
            setPreview(null);
            await invalidateHouse();
        },
        onError: (err: Error) => {
            setErrorMessage(err.message);
        },
    });

    const handleJsonFilePick = async (file: File | undefined) => {
        if (!file) return;
        setJsonFilename(file.name);
        const text = await file.text();
        setJsonText(text);
        setPreview(null);
        setResultMessage(null);
        setErrorMessage(null);
    };

    return (
        <ModalDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Import House Baseline Bundle or Inventory JSON"
            description="Lossless repeatable import. Existing user edits are preserved and any conflicting incoming values are surfaced for review."
            size="lg"
            footer={
                <div className="flex w-full items-center justify-end gap-2">
                    <Button variant="ghost" onClick={() => onOpenChange(false)}>
                        Close
                    </Button>
                    {mode === "zip" ? (
                        <Button
                            variant="primary"
                            disabled={!zipFile || zipMutation.isPending}
                            onClick={() => {
                                if (zipFile) zipMutation.mutate(zipFile);
                            }}
                        >
                            <Upload className="h-4 w-4" />
                            {zipMutation.isPending ? "Importing & Indexing PDFs…" : "Upload & Import ZIP"}
                        </Button>
                    ) : preview ? (
                        <Button
                            variant="primary"
                            disabled={commitMutation.isPending}
                            onClick={() => commitMutation.mutate(preview.import_run_id)}
                        >
                            <CheckCircle2 className="h-4 w-4" />
                            {commitMutation.isPending ? "Committing…" : "Commit Staged Import"}
                        </Button>
                    ) : (
                        <Button
                            variant="primary"
                            disabled={!jsonText.trim() || stageMutation.isPending}
                            onClick={() => stageMutation.mutate()}
                        >
                            <FileText className="h-4 w-4" />
                            {stageMutation.isPending ? "Validating…" : "Stage & Validate JSON"}
                        </Button>
                    )}
                </div>
            }
        >
            <div className="space-y-4">
                <div className="flex gap-2">
                    <Button
                        size="sm"
                        variant={mode === "zip" ? "primary" : "secondary"}
                        onClick={() => {
                            setMode("zip");
                            setErrorMessage(null);
                            setResultMessage(null);
                        }}
                    >
                        ZIP Bundle (JSON + Manuals + Photos)
                    </Button>
                    <Button
                        size="sm"
                        variant={mode === "json" ? "primary" : "secondary"}
                        onClick={() => {
                            setMode("json");
                            setErrorMessage(null);
                            setResultMessage(null);
                        }}
                    >
                        Stage Inventory JSON
                    </Button>
                </div>

                {errorMessage && (
                    <div className="rounded-[var(--radius-sm)] border border-[var(--status-err)]/40 bg-[var(--status-err-bg)] p-3 text-xs text-[var(--status-err)]">
                        {errorMessage}
                    </div>
                )}

                {resultMessage && (
                    <div className="rounded-[var(--radius-sm)] border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] p-3 text-xs text-[var(--status-ok)]">
                        {resultMessage}
                    </div>
                )}

                {mode === "zip" ? (
                    <div className="space-y-3">
                        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                            Upload a complete Sentinel House baseline ZIP (up to 150 MiB). Path traversal and
                            escaping symlinks are rejected before extraction. Archived PDFs are stored under
                            Sentinel-managed bundle storage and indexed per-page for local text search.
                        </p>
                        <label className="flex cursor-pointer flex-col items-center justify-center rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/50 px-4 py-6 text-center hover:border-[var(--accent)]">
                            <Upload className="h-6 w-6 text-[var(--text-muted)]" />
                            <span className="mt-2 text-sm font-medium text-[var(--text-primary)]">
                                {zipFile ? zipFile.name : "Choose sentinel-home-baseline-*.zip"}
                            </span>
                            <span className="mt-1 text-xs text-[var(--text-muted)]">
                                {zipFile
                                    ? formatBytes(zipFile.size)
                                    : "Bounded extraction • Originals on NAS remain read-only"}
                            </span>
                            <input
                                type="file"
                                accept=".zip,application/zip"
                                className="sr-only"
                                onChange={(e) => {
                                    setZipFile(e.target.files?.[0] ?? null);
                                    setResultMessage(null);
                                    setErrorMessage(null);
                                }}
                            />
                        </label>
                    </div>
                ) : (
                    <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs text-[var(--text-secondary)]">
                                Load a <code className="font-mono">.json</code> inventory file or paste JSON
                                below to stage and inspect conflicts before committing.
                            </span>
                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                                <Upload className="h-3.5 w-3.5" />
                                Pick JSON File
                                <input
                                    type="file"
                                    accept=".json,application/json"
                                    className="sr-only"
                                    onChange={(e) => {
                                        void handleJsonFilePick(e.target.files?.[0]);
                                    }}
                                />
                            </label>
                        </div>
                        <textarea
                            value={jsonText}
                            onChange={(e) => {
                                setJsonText(e.target.value);
                                setPreview(null);
                            }}
                            rows={7}
                            placeholder='{"schema_version": "0.1.0", "record_id": "home-baseline", ...}'
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-base text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                        />

                        {preview && (
                            <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-3.5 text-xs">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="font-semibold text-[var(--text-primary)]">
                                        Staged Preview: {preview.title}
                                    </div>
                                    <Badge tone="info">
                                        {preview.source_record_id} • rev {preview.revision}
                                    </Badge>
                                </div>
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                    <div className="rounded bg-[var(--bg-surface)] p-2">
                                        <div className="text-[11px] text-[var(--text-muted)]">Assets</div>
                                        <div className="font-mono text-sm font-semibold">
                                            {preview.assets_total} ({preview.assets_new} new)
                                        </div>
                                    </div>
                                    <div className="rounded bg-[var(--bg-surface)] p-2">
                                        <div className="text-[11px] text-[var(--text-muted)]">Circuits</div>
                                        <div className="font-mono text-sm font-semibold">
                                            {preview.circuits_total} ({preview.circuits_new} new)
                                        </div>
                                    </div>
                                    <div className="rounded bg-[var(--bg-surface)] p-2">
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            Docs / Photos
                                        </div>
                                        <div className="font-mono text-sm font-semibold">
                                            {preview.documents_total} / {preview.photos_total}
                                        </div>
                                    </div>
                                    <div className="rounded bg-[var(--bg-surface)] p-2">
                                        <div className="text-[11px] text-[var(--text-muted)]">Conflicts</div>
                                        <div className="font-mono text-sm font-semibold">
                                            {preview.conflicts.length}
                                        </div>
                                    </div>
                                </div>
                                {preview.conflicts.length > 0 && (
                                    <p className="text-[var(--status-warn)]">
                                        {preview.conflicts.length} incoming field(s) differ from your local
                                        edits. Committing will preserve your edits and flag conflicts on each
                                        affected record.
                                    </p>
                                )}
                                {preview.unresolved_refs.length > 0 && (
                                    <p className="text-[var(--text-muted)]">
                                        {preview.unresolved_refs.length} unresolved reference(s) will be
                                        retained visibly.
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </ModalDialog>
    );
}
