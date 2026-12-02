import { useDeferredValue, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    BookOpen,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    FolderOpen,
    HelpCircle,
    RefreshCw,
    Search,
    Upload,
    Wrench,
    Zap,
} from "lucide-react";
import { api, sentinelQueries, type HouseAsset, type HouseVerificationQuestion } from "../api/client";
import {
    HouseImportModal,
    HouseMediaViewerModal,
    HousePdfSplitLayout,
    HouseSubNav,
    attachmentAvailabilityMeta,
    connectivityStatusMeta,
    equipmentStatusMeta,
    systemIcon,
    type MediaPreviewTarget,
} from "../components/house/HouseShared";
import { UpcomingMaintenanceCard } from "../components/house/UpcomingMaintenanceCard";
import {
    Badge,
    Button,
    EmptyState,
    ModalDialog,
    PageHeader,
    Section,
    SegmentedControl,
} from "../components/ui";

const PRO_REQUIRED_RE =
    /electrician|bus rating|bonding|ct fit|voltage-reference|interior catalog|without removing covers|subpanel feeder|feeder actually supplies|starting-current|installer|commissioning|load calc/i;

function isProQuestion(q: HouseVerificationQuestion): boolean {
    return PRO_REQUIRED_RE.test(q.question);
}

export function HouseOverviewPage() {
    const queryClient = useQueryClient();
    const [selectedSystemId, setSelectedSystemId] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState("");
    const deferredQuery = useDeferredValue(searchQuery.trim());
    const [importOpen, setImportOpen] = useState(false);
    const [storageOpen, setStorageOpen] = useState(false);
    const [questionFilter, setQuestionFilter] = useState<"diy" | "pro" | "all">("diy");
    const [showAllQuestions, setShowAllQuestions] = useState(false);
    const [mediaTarget, setMediaTarget] = useState<MediaPreviewTarget | null>(null);
    const [resolvingQuestion, setResolvingQuestion] = useState<HouseVerificationQuestion | null>(null);
    const [resolutionAnswer, setResolutionAnswer] = useState("");
    const [resolutionEvidence, setResolutionEvidence] = useState("");
    const [nasMessage, setNasMessage] = useState<string | null>(null);

    const { data: overview, isLoading: overviewLoading } = useQuery(sentinelQueries.houseOverview());
    const { data: assets = [], isLoading: assetsLoading } = useQuery(
        sentinelQueries.houseAssets(selectedSystemId),
    );
    const { data: openQuestions = [] } = useQuery(sentinelQueries.houseQuestions("open"));
    const { data: searchResults, isFetching: searching } = useQuery({
        queryKey: ["house-search", deferredQuery],
        queryFn: () => api.houseSearch(deferredQuery),
        enabled: deferredQuery.length >= 2,
        staleTime: 10_000,
    });

    const diyQuestions = useMemo(() => openQuestions.filter((q) => !isProQuestion(q)), [openQuestions]);
    const proQuestions = useMemo(() => openQuestions.filter((q) => isProQuestion(q)), [openQuestions]);
    const filteredQuestions = useMemo(() => {
        const pool =
            questionFilter === "diy" ? diyQuestions : questionFilter === "pro" ? proQuestions : openQuestions;
        if (!selectedSystemId) return pool;
        return pool.filter((q) => q.system_id === selectedSystemId);
    }, [questionFilter, diyQuestions, proQuestions, openQuestions, selectedSystemId]);

    const rescanNasMutation = useMutation({
        mutationFn: api.houseRescanNas,
        onSuccess: async (res) => {
            const status = typeof res.status === "string" ? res.status : "completed";
            setNasMessage(`NAS rescan ${status}.`);
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
                queryClient.invalidateQueries({ queryKey: ["house-assets"] }),
                queryClient.invalidateQueries({ queryKey: ["house-documents"] }),
            ]);
        },
        onError: (err: Error) => {
            setNasMessage(`NAS rescan error: ${err.message}`);
        },
    });

    const resolveMutation = useMutation({
        mutationFn: async () => {
            if (!resolvingQuestion) return;
            return api.houseResolveQuestion(resolvingQuestion.id, {
                status: "resolved",
                resolution_answer: resolutionAnswer.trim() || null,
                resolution_evidence_ref: resolutionEvidence.trim() || null,
            });
        },
        onSuccess: async () => {
            setResolvingQuestion(null);
            setResolutionAnswer("");
            setResolutionEvidence("");
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["house-questions"] }),
                queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
                queryClient.invalidateQueries({ queryKey: ["house-asset"] }),
            ]);
        },
    });

    const dismissQuestionMutation = useMutation({
        mutationFn: (questionId: string) =>
            api.houseResolveQuestion(questionId, {
                status: "dismissed",
                resolution_answer: "Dismissed by homeowner",
                resolution_evidence_ref: null,
            }),
        onSuccess: async () => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["house-questions"] }),
                queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
                queryClient.invalidateQueries({ queryKey: ["house-asset"] }),
            ]);
        },
    });

    const selectedSystem = overview?.systems.find((s) => s.system.id === selectedSystemId) ?? null;

    return (
        <HousePdfSplitLayout
            pdfTarget={mediaTarget?.kind === "pdf" ? mediaTarget : null}
            onClosePdf={() => setMediaTarget(null)}
        >
            <div className="space-y-4 sm:space-y-5">
                {/* Desktop Header (on mobile the top bar already shows "House Registry") */}
                <div className="hidden sm:block">
                    <PageHeader
                        title="House Registry"
                        description="Your home's major equipment, searchable PDF manuals, breaker panel, and maintenance records."
                        actions={
                            <>
                                <Link to="/house/manuals">
                                    <Button size="sm" variant="secondary">
                                        <BookOpen className="h-3.5 w-3.5" />
                                        Manuals &amp; NAS Sync
                                    </Button>
                                </Link>
                                <Link to="/house/electrical">
                                    <Button size="sm" variant="secondary">
                                        <Zap className="h-3.5 w-3.5" />
                                        Breakers
                                    </Button>
                                </Link>
                            </>
                        }
                    />
                </div>

                <HouseSubNav />

                {/* Primary Search Bar (iOS-native 48px touch height) */}
                <div className="space-y-3">
                    <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-5 w-5 -translate-y-1/2 text-[var(--text-muted)] sm:h-4 sm:w-4" />
                        <input
                            type="search"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            aria-label="Search house equipment, circuits, manuals, and PDF text"
                            placeholder="Search equipment, breakers, or PDF manuals…"
                            className="h-12 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 pl-11 text-[16px] text-[var(--text-primary)] shadow-[var(--shadow-sm)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:rounded-[var(--radius-sm)] sm:pl-10 sm:text-sm"
                        />
                    </div>

                    {/* Live Search Results */}
                    {deferredQuery.length >= 2 && (
                        <div className="sentinel-surface-card space-y-3 rounded-xl p-3.5 sm:rounded-[var(--radius-md)] sm:p-4">
                            {searching ? (
                                <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                    Searching registry and PDF pages…
                                </p>
                            ) : searchResults ? (
                                searchResults.assets.length === 0 &&
                                searchResults.circuits.length === 0 &&
                                searchResults.documents.length === 0 &&
                                searchResults.document_pages.length === 0 &&
                                searchResults.questions.length === 0 ? (
                                    <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                        No matches for "{deferredQuery}".
                                    </p>
                                ) : (
                                    <div className="space-y-4">
                                        {searchResults.assets.length > 0 && (
                                            <div className="space-y-1.5">
                                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                    Equipment ({searchResults.assets.length})
                                                </div>
                                                <div className="grid gap-2 sm:grid-cols-2">
                                                    {searchResults.assets.slice(0, 6).map((a) => (
                                                        <Link
                                                            key={a.id}
                                                            to="/house/assets/$assetId"
                                                            params={{ assetId: a.id }}
                                                            className="flex min-h-[52px] items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2.5 active:scale-[0.99] hover:border-[var(--accent)] sm:min-h-0 sm:py-2"
                                                        >
                                                            <div className="min-w-0">
                                                                <div className="truncate text-[14.5px] font-medium text-[var(--text-primary)] sm:text-xs">
                                                                    {a.name}
                                                                </div>
                                                                <div className="truncate text-[13px] text-[var(--text-muted)] sm:text-[11px]">
                                                                    {[
                                                                        a.manufacturer,
                                                                        a.model ?? a.candidate_model,
                                                                    ]
                                                                        .filter(Boolean)
                                                                        .join(" • ") || a.category}
                                                                </div>
                                                            </div>
                                                            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                                        </Link>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        {searchResults.circuits.length > 0 && (
                                            <div className="space-y-1.5">
                                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                    Electrical Circuits ({searchResults.circuits.length})
                                                </div>
                                                <div className="grid gap-2 sm:grid-cols-2">
                                                    {searchResults.circuits.slice(0, 6).map((c) => (
                                                        <Link
                                                            key={c.id}
                                                            to="/house/electrical"
                                                            className="flex min-h-[52px] items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2.5 hover:border-[var(--accent)] sm:min-h-0 sm:py-2"
                                                        >
                                                            <div className="min-w-0">
                                                                <div className="truncate text-[14.5px] font-medium text-[var(--text-primary)] sm:text-xs">
                                                                    {c.label_verbatim}
                                                                </div>
                                                                <div className="font-mono text-[12.5px] text-[var(--text-muted)] sm:text-[11px]">
                                                                    Pos {c.positions.join("–")} •{" "}
                                                                    {c.pole_count}P
                                                                    {c.amperes ? ` • ${c.amperes}A` : ""}
                                                                </div>
                                                            </div>
                                                            <Badge tone="warn">Untraced</Badge>
                                                        </Link>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        {searchResults.document_pages.length > 0 && (
                                            <div className="space-y-1.5">
                                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                    Manual PDF Excerpts ({searchResults.document_pages.length}
                                                    )
                                                </div>
                                                <div className="grid gap-2 sm:grid-cols-2">
                                                    {searchResults.document_pages.slice(0, 6).map((hit) => (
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
                                                                    });
                                                                }
                                                            }}
                                                            className="cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 text-left active:scale-[0.99] hover:border-[var(--accent)]"
                                                        >
                                                            <div className="flex items-center justify-between gap-2">
                                                                <span className="truncate text-[14px] font-medium text-[var(--text-primary)] sm:text-xs">
                                                                    {hit.document_title}
                                                                </span>
                                                                <Badge tone="accent">
                                                                    p.{hit.page_number}
                                                                </Badge>
                                                            </div>
                                                            <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-[var(--text-secondary)] sm:text-[11px]">
                                                                {hit.snippet}
                                                            </p>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )
                            ) : null}
                        </div>
                    )}
                </div>

                {overviewLoading ? (
                    <div className="py-12 text-center text-[14.5px] text-[var(--text-muted)] sm:text-xs">
                        Loading House registry…
                    </div>
                ) : overview ? (
                    <>
                        {/* Clean 4-Tile Homeowner Summary Strip */}
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                            <div className="sentinel-surface-card rounded-xl p-3">
                                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                    Equipment
                                </div>
                                <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--text-primary)]">
                                    {overview.total_assets}
                                </div>
                            </div>
                            <Link
                                to="/house/manuals"
                                className="sentinel-surface-card rounded-xl p-3 transition hover:border-[var(--accent)]"
                            >
                                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                    PDF Manuals
                                </div>
                                <div className="mt-0.5 flex items-baseline justify-between">
                                    <span className="font-mono text-lg font-semibold text-[var(--text-primary)]">
                                        {overview.archived_pdf_count}
                                    </span>
                                    <span className="text-[11px] font-medium text-[var(--accent)]">
                                        Sync NAS →
                                    </span>
                                </div>
                            </Link>
                            <Link
                                to="/house/electrical"
                                className="sentinel-surface-card rounded-xl p-3 transition hover:border-[var(--accent)]"
                            >
                                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                    Breakers
                                </div>
                                <div className="mt-0.5 flex items-baseline justify-between">
                                    <span className="font-mono text-lg font-semibold text-[var(--text-primary)]">
                                        {overview.total_circuits}
                                    </span>
                                    <span className="text-[11px] font-medium text-[var(--accent)]">
                                        View →
                                    </span>
                                </div>
                            </Link>
                            <div className="sentinel-surface-card rounded-xl p-3">
                                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                    DIY Checks
                                </div>
                                <div className="mt-0.5 flex items-baseline justify-between">
                                    <span className="font-mono text-lg font-semibold text-[var(--text-primary)]">
                                        {diyQuestions.length}
                                    </span>
                                    <span className="text-[11px] text-[var(--text-muted)]">
                                        +{proQuestions.length} pro
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Mobile: Clean swipeable 5-system filter strip right above equipment! */}
                        <div
                            aria-label="Filter by house system"
                            className="no-scrollbar -mx-3.5 flex items-center gap-2 overflow-x-auto px-3.5 py-0.5 sm:hidden"
                        >
                            <button
                                type="button"
                                onClick={() => setSelectedSystemId(null)}
                                className={`inline-flex min-h-[42px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[14px] font-medium whitespace-nowrap transition-all active:scale-[0.97] ${
                                    selectedSystemId === null
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                }`}
                            >
                                <span>All</span>
                                <span className="font-mono text-[12.5px] opacity-85">
                                    {overview.total_assets}
                                </span>
                            </button>
                            {overview.systems.map((s) => {
                                const active = selectedSystemId === s.system.id;
                                return (
                                    <button
                                        key={s.system.id}
                                        type="button"
                                        onClick={() => setSelectedSystemId(active ? null : s.system.id)}
                                        className={`inline-flex min-h-[42px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[14px] font-medium whitespace-nowrap transition-all active:scale-[0.97] ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <span className={active ? "" : "text-[var(--accent)]"}>
                                            {systemIcon(s.system.slug)}
                                        </span>
                                        <span>{s.system.name}</span>
                                        <span className="font-mono text-[12.5px] opacity-85">
                                            {s.asset_count}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        {/* Desktop/Tablet: 5-System Summary Cards */}
                        <section aria-label="House systems" className="hidden sm:block">
                            <div className="mb-2.5 flex items-center justify-between gap-2">
                                <h2 className="text-sm font-semibold text-[var(--text-primary)]">Systems</h2>
                                {selectedSystemId && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => setSelectedSystemId(null)}
                                    >
                                        Show all 5 systems
                                    </Button>
                                )}
                            </div>
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                                {overview.systems.map((s) => {
                                    const active = selectedSystemId === s.system.id;
                                    return (
                                        <button
                                            key={s.system.id}
                                            type="button"
                                            onClick={() => setSelectedSystemId(active ? null : s.system.id)}
                                            className={`cursor-pointer rounded-[var(--radius-md)] border p-3.5 text-left transition-all ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                                    : "sentinel-surface-card border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                                                    <span className="text-[var(--accent)]">
                                                        {systemIcon(s.system.slug)}
                                                    </span>
                                                    <span className="text-sm">{s.system.name}</span>
                                                </div>
                                                <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
                                                    {s.asset_count}
                                                </span>
                                            </div>
                                            <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-[var(--text-muted)]">
                                                {s.system.description}
                                            </p>
                                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                                                {s.connected_count > 0 && (
                                                    <Badge tone="ok">{s.connected_count} live</Badge>
                                                )}
                                                {s.documented_count > 0 && (
                                                    <Badge tone="info">{s.documented_count} verified</Badge>
                                                )}
                                                {s.needs_verification_count > 0 && (
                                                    <span className="text-[11px] text-[var(--text-muted)]">
                                                        {s.needs_verification_count} to check
                                                    </span>
                                                )}
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </section>

                        {/* EQUIPMENT LIST FIRST — Scannable iOS-style cards on mobile, rich grid on desktop */}
                        <section className="space-y-2.5">
                            <div className="flex items-center justify-between gap-2 px-0.5">
                                <h2 className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-sm">
                                    {selectedSystem
                                        ? `${selectedSystem.system.name} (${assets.length})`
                                        : `Equipment (${assets.length})`}
                                </h2>
                                <span className="text-[13px] text-[var(--text-muted)] sm:text-xs">
                                    {overview.total_circuits} circuits • {overview.archived_pdf_count} PDFs
                                </span>
                            </div>

                            {assetsLoading ? (
                                <p className="py-6 text-center text-[14.5px] text-[var(--text-muted)] sm:text-xs">
                                    Loading equipment…
                                </p>
                            ) : assets.length === 0 ? (
                                <EmptyState
                                    title="No equipment records yet"
                                    description="Import your Sentinel House baseline bundle (ZIP or JSON) to populate equipment, circuits, manuals, and verification questions."
                                    action={
                                        <Button variant="primary" onClick={() => setImportOpen(true)}>
                                            <Upload className="h-4 w-4" />
                                            Import Baseline Bundle
                                        </Button>
                                    }
                                />
                            ) : (
                                <div className="grid gap-2.5 sm:gap-3 md:grid-cols-2 xl:grid-cols-3">
                                    {assets.map((asset: HouseAsset) => {
                                        const eqMeta = equipmentStatusMeta(asset.equipment_status);
                                        const connMeta = connectivityStatusMeta(asset.connectivity_status);
                                        return (
                                            <Link
                                                key={asset.id}
                                                to="/house/assets/$assetId"
                                                params={{ assetId: asset.id }}
                                                className="sentinel-surface-card group flex items-center justify-between gap-3 rounded-xl p-4 transition-all active:scale-[0.985] hover:border-[var(--accent)] sm:flex-col sm:items-stretch sm:rounded-[var(--radius-md)] sm:p-3.5"
                                            >
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <div className="text-[15.5px] font-semibold leading-snug text-[var(--text-primary)] group-hover:text-[var(--accent)] sm:text-[13.5px]">
                                                                {asset.name}
                                                            </div>
                                                            <div className="mt-0.5 text-[13.5px] text-[var(--text-secondary)] sm:text-xs">
                                                                {asset.manufacturer ?? "Manufacturer unknown"}
                                                                {" · "}
                                                                {asset.model ? (
                                                                    <span className="font-mono">
                                                                        {asset.model}
                                                                    </span>
                                                                ) : asset.candidate_model ? (
                                                                    <span className="font-mono text-[var(--status-warn)]">
                                                                        {asset.candidate_model}
                                                                    </span>
                                                                ) : (
                                                                    <span className="italic text-[var(--text-muted)]">
                                                                        Model unverified
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {asset.import_conflicts.length > 0 && (
                                                            <Badge tone="err" className="shrink-0">
                                                                <AlertTriangle className="h-3 w-3" />
                                                                Conflict
                                                            </Badge>
                                                        )}
                                                    </div>

                                                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                                        {asset.equipment_status !== "needs_verification" ? (
                                                            <Badge tone={eqMeta.tone}>{eqMeta.label}</Badge>
                                                        ) : (
                                                            <span className="text-[11.5px] text-[var(--text-muted)]">
                                                                Needs label/serial
                                                            </span>
                                                        )}
                                                        {asset.connectivity_status !== "not_connected" && (
                                                            <Badge tone={connMeta.tone}>
                                                                {connMeta.label}
                                                            </Badge>
                                                        )}
                                                        {asset.location_text && (
                                                            <span className="hidden truncate text-[11px] text-[var(--text-muted)] sm:inline">
                                                                • {asset.location_text}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                <ChevronRight className="h-5 w-5 shrink-0 text-[var(--text-muted)] sm:hidden" />
                                            </Link>
                                        );
                                    })}
                                </div>
                            )}
                        </section>

                        {/* Recurring Maintenance Schedule with 1-tap Mark Done & full editor */}
                        <UpcomingMaintenanceCard
                            variant="full"
                            maxItems={6}
                            filterAssetIds={selectedSystemId ? new Set(assets.map((a) => a.id)) : null}
                            defaultAssetId={assets[0]?.id}
                        />

                        {/* Homeowner Checklist (DIY vs Electrician/Pro) */}
                        <Section
                            title="Homeowner Verification Checklist"
                            subtitle="Open questions about your home's labels, specs, or wiring. Record what you confirm or skip items you don't need."
                            actions={
                                <SegmentedControl<"diy" | "pro" | "all">
                                    value={questionFilter}
                                    onChange={(id) => {
                                        setQuestionFilter(id);
                                        setShowAllQuestions(false);
                                    }}
                                    size="xs"
                                    tone="accent"
                                    ariaLabel="Checklist filter"
                                    options={[
                                        { value: "diy", label: `DIY (${diyQuestions.length})` },
                                        { value: "pro", label: `Pro (${proQuestions.length})` },
                                        { value: "all", label: `All (${openQuestions.length})` },
                                    ]}
                                />
                            }
                        >
                            {filteredQuestions.length === 0 ? (
                                <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                    All clear — nothing open in this checklist view.
                                </p>
                            ) : (
                                <div className="space-y-2.5">
                                    {(showAllQuestions
                                        ? filteredQuestions
                                        : filteredQuestions.slice(0, 5)
                                    ).map((q) => {
                                        const pro = isProQuestion(q);
                                        return (
                                            <div
                                                key={q.id}
                                                className="flex flex-col gap-3 rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-surface)]/80 p-3.5 sm:flex-row sm:items-start sm:justify-between"
                                            >
                                                <div className="min-w-0 space-y-1.5">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <Badge tone={pro ? "warn" : "accent"}>
                                                            {pro ? "Electrician / Pro" : "DIY Check"}
                                                        </Badge>
                                                        {q.asset_id && (
                                                            <Link
                                                                to="/house/assets/$assetId"
                                                                params={{ assetId: q.asset_id }}
                                                                className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                                                            >
                                                                <Wrench className="h-3 w-3 opacity-75" />
                                                                {q.asset_name ?? q.asset_id}
                                                            </Link>
                                                        )}
                                                    </div>
                                                    <div className="flex items-start gap-2">
                                                        <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)] sm:h-3.5 sm:w-3.5" />
                                                        <span className="text-[13.5px] leading-relaxed text-[var(--text-primary)] sm:text-[13px]">
                                                            {q.question}
                                                        </span>
                                                    </div>
                                                </div>
                                                <div className="flex shrink-0 items-center gap-1.5 sm:pt-0.5">
                                                    <Button
                                                        size="sm"
                                                        variant="secondary"
                                                        onClick={() => {
                                                            setResolvingQuestion(q);
                                                            setResolutionAnswer("");
                                                            setResolutionEvidence("");
                                                        }}
                                                    >
                                                        Answer
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        disabled={dismissQuestionMutation.isPending}
                                                        onClick={() => dismissQuestionMutation.mutate(q.id)}
                                                        title="Dismiss this checklist item"
                                                    >
                                                        Skip
                                                    </Button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                    {filteredQuestions.length > 5 && (
                                        <div className="pt-1 text-center">
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => setShowAllQuestions((s) => !s)}
                                            >
                                                {showAllQuestions
                                                    ? "Show fewer"
                                                    : `Show all ${filteredQuestions.length} items`}
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </Section>

                        {/* Recent Completed Service History (distinct from Recurring Maintenance Schedule above) */}
                        <Section
                            title="Recent Service History"
                            subtitle="Completed repairs, filter changes, and technician visits logged for your home."
                            actions={
                                <Link
                                    to="/house/manuals"
                                    search={{ tab: "maintenance" }}
                                    className="text-[13.5px] font-medium text-[var(--accent)] hover:underline sm:text-xs"
                                >
                                    Full service log →
                                </Link>
                            }
                        >
                            {overview.recent_maintenance.length === 0 ? (
                                <div className="flex items-center gap-2.5 text-[14px] text-[var(--text-muted)] sm:text-xs">
                                    <Wrench className="h-4 w-4 shrink-0" />
                                    <span>
                                        No service visits logged yet — tap Mark Done on any recurring task
                                        above or log a service entry under an equipment page.
                                    </span>
                                </div>
                            ) : (
                                <div className="grid gap-2.5 sm:grid-cols-2">
                                    {overview.recent_maintenance.slice(0, 6).map((m) => (
                                        <div
                                            key={m.id}
                                            className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 px-3.5 py-2.5"
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <span className="text-[13.5px] font-semibold text-[var(--text-primary)] sm:text-[13px]">
                                                    {m.work_performed}
                                                </span>
                                                <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)]">
                                                    {m.service_date ?? "Date unknown"}
                                                </span>
                                            </div>
                                            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-[var(--text-muted)] sm:text-[11.5px]">
                                                <Link
                                                    to="/house/assets/$assetId"
                                                    params={{ assetId: m.asset_id }}
                                                    className="font-medium text-[var(--accent)] hover:underline"
                                                >
                                                    {m.asset_name ?? m.asset_id}
                                                </Link>
                                                {m.provider && <span>· {m.provider}</span>}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </Section>

                        {/* Advanced: Baseline Import, Local Storage Roots & Nameplate Calculations */}
                        <section className="sentinel-surface-card overflow-hidden rounded-xl sm:rounded-[var(--radius-md)]">
                            <button
                                type="button"
                                onClick={() => setStorageOpen((o) => !o)}
                                className="flex min-h-[54px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left sm:px-5"
                            >
                                <div className="flex items-center gap-2.5">
                                    <FolderOpen className="h-4.5 w-4.5 text-[var(--text-muted)] sm:h-4 sm:w-4" />
                                    <div>
                                        <div className="text-[14.5px] font-semibold text-[var(--text-primary)] sm:text-[13px]">
                                            Advanced: Import, Local Storage &amp; Nameplate Notes
                                        </div>
                                        <div className="text-[12.5px] text-[var(--text-muted)] sm:text-xs">
                                            {overview.total_photos} photos • {overview.archived_pdf_count}{" "}
                                            PDFs
                                            {overview.latest_import
                                                ? ` • import rev ${overview.latest_import.revision}`
                                                : ""}
                                        </div>
                                    </div>
                                </div>
                                <ChevronDown
                                    className={`h-5 w-5 text-[var(--text-muted)] transition-transform ${
                                        storageOpen ? "rotate-180" : ""
                                    }`}
                                />
                            </button>

                            {storageOpen && (
                                <div className="space-y-4 border-t border-[var(--border-subtle)] p-4 sm:p-5">
                                    <div className="grid grid-cols-2 gap-2 sm:flex">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            className="w-full sm:w-auto"
                                            disabled={rescanNasMutation.isPending}
                                            onClick={() => rescanNasMutation.mutate()}
                                        >
                                            <RefreshCw
                                                className={`h-4 w-4 sm:h-3.5 sm:w-3.5 ${
                                                    rescanNasMutation.isPending ? "animate-spin" : ""
                                                }`}
                                            />
                                            Re-scan Local Mount
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="primary"
                                            className="w-full sm:w-auto"
                                            onClick={() => setImportOpen(true)}
                                        >
                                            <Upload className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                            Import Baseline
                                        </Button>
                                    </div>

                                    {overview.calculations.length > 0 && (
                                        <div className="space-y-2">
                                            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                Calculated Nameplate Notes
                                            </div>
                                            {overview.calculations.map((calc, idx) => {
                                                const id = String(calc.id ?? `calc-${idx}`);
                                                const label = String(
                                                    calc.description ?? calc.name ?? calc.title ?? id,
                                                );
                                                const kw =
                                                    calc.power_kw ??
                                                    calc.combined_power_kw ??
                                                    calc.value ??
                                                    null;
                                                const amps =
                                                    calc.current_a_at_240v ??
                                                    calc.combined_current_a_at_240v ??
                                                    null;
                                                const note = String(calc.limitations ?? calc.note ?? "");
                                                return (
                                                    <div
                                                        key={id}
                                                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3"
                                                    >
                                                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                                                            {label}
                                                        </div>
                                                        <div className="mt-1 font-mono text-xs font-semibold text-[var(--text-primary)]">
                                                            {kw !== null ? `${String(kw)} kW` : ""}
                                                            {amps !== null
                                                                ? ` (${String(amps)} A @ 240V)`
                                                                : ""}
                                                        </div>
                                                        {note && (
                                                            <p className="mt-1 text-[11.5px] text-[var(--text-secondary)]">
                                                                {note}
                                                            </p>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}

                                    <div className="space-y-2">
                                        {overview.storage_roots.map((root) => {
                                            const availMeta = attachmentAvailabilityMeta(
                                                root.availability === "available"
                                                    ? "available"
                                                    : root.availability === "unconfigured"
                                                      ? "root_unconfigured"
                                                      : "root_unavailable",
                                            );
                                            return (
                                                <div
                                                    key={root.id}
                                                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3"
                                                >
                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                        <span className="text-[14px] font-medium text-[var(--text-primary)] sm:text-xs">
                                                            {root.label}
                                                        </span>
                                                        <Badge tone={availMeta.tone}>{availMeta.label}</Badge>
                                                    </div>
                                                    <div className="mt-1 break-all font-mono text-[12px] text-[var(--text-muted)] sm:text-[11px]">
                                                        {root.configured_path
                                                            ? root.configured_path
                                                            : "Unconfigured — set [house] nas_photo_root in config.toml"}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                    {nasMessage && (
                                        <p className="text-[13.5px] text-[var(--text-secondary)] sm:text-xs">
                                            {nasMessage}
                                        </p>
                                    )}
                                </div>
                            )}
                        </section>
                    </>
                ) : null}

                <HouseImportModal open={importOpen} onOpenChange={setImportOpen} />
                <HouseMediaViewerModal
                    target={mediaTarget?.kind === "photo" ? mediaTarget : null}
                    onClose={() => setMediaTarget(null)}
                />

                <ModalDialog
                    open={Boolean(resolvingQuestion)}
                    onOpenChange={(open) => {
                        if (!open) setResolvingQuestion(null);
                    }}
                    title="Resolve Verification Question"
                    description="Record factual findings and cite supporting evidence."
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setResolvingQuestion(null)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={!resolutionAnswer.trim() || resolveMutation.isPending}
                                onClick={() => resolveMutation.mutate()}
                            >
                                <CheckCircle2 className="h-4 w-4" />
                                Mark Resolved
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-3 text-[14px] sm:text-xs">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-[var(--text-primary)]">
                            {resolvingQuestion?.question}
                        </div>
                        <label className="block space-y-1.5">
                            <span className="font-medium text-[var(--text-primary)]">
                                Verified Answer / Finding
                            </span>
                            <textarea
                                rows={3}
                                value={resolutionAnswer}
                                onChange={(e) => setResolutionAnswer(e.target.value)}
                                placeholder="What was physically observed or confirmed?"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1.5">
                            <span className="font-medium text-[var(--text-primary)]">
                                Supporting Evidence Reference
                            </span>
                            <input
                                type="text"
                                value={resolutionEvidence}
                                onChange={(e) => setResolutionEvidence(e.target.value)}
                                placeholder="e.g. photo:IMG_6650, electrician invoice, manual p.12"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                            />
                        </label>
                    </div>
                </ModalDialog>

                {overview && overview.total_documents > 0 && (
                    <div className="flex justify-center pt-1 sm:justify-end">
                        <Link
                            to="/house/manuals"
                            className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-[14px] font-medium text-[var(--accent)] hover:border-[var(--accent)] sm:min-h-0 sm:border-transparent sm:bg-transparent sm:px-0 sm:text-xs sm:hover:underline"
                        >
                            <BookOpen className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            Browse all {overview.total_documents} manuals & PDF search
                        </Link>
                    </div>
                )}
            </div>
        </HousePdfSplitLayout>
    );
}
