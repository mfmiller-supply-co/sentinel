import { useDeferredValue, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    BookOpen,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    ClipboardCheck,
    Cpu,
    FolderOpen,
    HelpCircle,
    History,
    MapPin,
    RefreshCw,
    Search,
    Upload,
    Workflow,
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
import { UpcomingMaintenanceCard, formatShortDate } from "../components/house/UpcomingMaintenanceCard";
import { matchAutomationsForAsset, summarizeTasksByAsset } from "../components/house/houseHelpers";
import {
    Badge,
    Button,
    EmptyState,
    ModalDialog,
    PageHeader,
    SegmentedControl,
    StatusDot,
} from "../components/ui";

const PRO_REQUIRED_RE =
    /electrician|bus rating|bonding|ct fit|voltage-reference|interior catalog|without removing covers|subpanel feeder|feeder actually supplies|starting-current|installer|commissioning|load calc/i;

function isProQuestion(q: HouseVerificationQuestion): boolean {
    return PRO_REQUIRED_RE.test(q.question);
}

type OverviewTab = "devices" | "maintenance" | "history" | "checklist";
type QuickFilter = "all" | "attention" | "live";

export function HouseOverviewPage() {
    const queryClient = useQueryClient();
    const [activeView, setActiveView] = useState<OverviewTab>("devices");
    const [selectedSystemId, setSelectedSystemId] = useState<string | null>(null);
    const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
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
    const [nowMs] = useState(() => Date.now());

    const { data: overview, isLoading: overviewLoading } = useQuery(sentinelQueries.houseOverview());
    const { data: allAssets = [], isLoading: assetsLoading } = useQuery(sentinelQueries.houseAssets(null));
    const { data: allTasks = [] } = useQuery(sentinelQueries.houseMaintenanceTasks());
    const { data: allDocs = [] } = useQuery(sentinelQueries.houseDocuments());
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: openQuestions = [] } = useQuery(sentinelQueries.houseQuestions("open"));
    const { data: searchResults, isFetching: searching } = useQuery({
        queryKey: ["house-search", deferredQuery],
        queryFn: () => api.houseSearch(deferredQuery),
        enabled: deferredQuery.length >= 2,
        staleTime: 10_000,
    });

    const systemMap = useMemo(() => {
        const map = new Map<string, { name: string; slug: string }>();
        for (const s of overview?.systems ?? []) {
            map.set(s.system.id, { name: s.system.name, slug: s.system.slug });
        }
        return map;
    }, [overview]);

    const resourceById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);

    const taskSummaryByAsset = useMemo(() => summarizeTasksByAsset(allTasks, nowMs), [allTasks, nowMs]);

    const manualCountByAsset = useMemo(() => {
        const counts = new Map<string, number>();
        for (const doc of allDocs) {
            for (const aid of doc.linked_asset_ids) {
                counts.set(aid, (counts.get(aid) ?? 0) + 1);
            }
        }
        return counts;
    }, [allDocs]);

    const automationCountByAsset = useMemo(() => {
        const counts = new Map<string, number>();
        for (const asset of allAssets) {
            const linked = asset.linked_resource_id ? resourceById.get(asset.linked_resource_id) : null;
            const matched = matchAutomationsForAsset(asset, automations, linked);
            if (matched.length > 0) counts.set(asset.id, matched.length);
        }
        return counts;
    }, [allAssets, automations, resourceById]);

    const stats = useMemo(() => {
        let overdue = 0;
        let dueSoon = 0;
        let activeTodos = 0;
        for (const summary of taskSummaryByAsset.values()) {
            overdue += summary.overdue;
            dueSoon += summary.dueSoon;
            activeTodos += summary.total;
        }
        const liveConnected = allAssets.filter(
            (a) => a.connectivity_status === "connected" || Boolean(a.linked_resource_id),
        ).length;
        const enabledAutomations = automations.filter((r) => r.enabled).length;
        return {
            overdue,
            dueSoon,
            activeTodos,
            liveConnected,
            enabledAutomations,
            totalAutomations: automations.length,
        };
    }, [taskSummaryByAsset, allAssets, automations]);

    const visibleAssets = useMemo(() => {
        return allAssets
            .filter((asset) => {
                if (selectedSystemId && asset.system_id !== selectedSystemId) return false;
                if (quickFilter === "live") {
                    return asset.connectivity_status === "connected" || Boolean(asset.linked_resource_id);
                }
                if (quickFilter === "attention") {
                    const t = taskSummaryByAsset.get(asset.id);
                    return (
                        (t?.overdue ?? 0) > 0 ||
                        (t?.dueSoon ?? 0) > 0 ||
                        asset.import_conflicts.length > 0 ||
                        asset.equipment_status === "out_of_service"
                    );
                }
                return true;
            })
            .sort((a, b) => {
                const aOver = taskSummaryByAsset.get(a.id)?.overdue ?? 0;
                const bOver = taskSummaryByAsset.get(b.id)?.overdue ?? 0;
                if (aOver !== bOver) return bOver - aOver;
                const aDue = taskSummaryByAsset.get(a.id)?.dueSoon ?? 0;
                const bDue = taskSummaryByAsset.get(b.id)?.dueSoon ?? 0;
                if (aDue !== bDue) return bDue - aDue;
                return a.name.localeCompare(b.name);
            });
    }, [allAssets, selectedSystemId, quickFilter, taskSummaryByAsset]);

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
    const filteredAssetIds = useMemo(
        () => (selectedSystemId ? new Set(visibleAssets.map((a) => a.id)) : null),
        [selectedSystemId, visibleAssets],
    );

    return (
        <HousePdfSplitLayout
            pdfTarget={mediaTarget?.kind === "pdf" ? mediaTarget : null}
            onClosePdf={() => setMediaTarget(null)}
        >
            <div className="min-w-0 space-y-4 pb-8 sm:space-y-5">
                {/* Desktop Header */}
                <div className="hidden sm:block">
                    <PageHeader
                        title="Home Resources"
                        description="Major home equipment, maintenance todos, service manuals, history, and automations."
                        actions={
                            <>
                                <Link to="/house/manuals">
                                    <Button size="sm" variant="secondary">
                                        <BookOpen className="h-3.5 w-3.5" />
                                        Manuals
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

                {overviewLoading ? (
                    <div className="py-12 text-center text-sm text-[var(--text-muted)]">
                        Loading home resources…
                    </div>
                ) : overview ? (
                    <>
                        {/* Top Visual Stat Snapshot (2x2 mobile, 4-across desktop) */}
                        <section
                            aria-label="Home resources snapshot"
                            className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3"
                        >
                            <button
                                type="button"
                                onClick={() => {
                                    setActiveView("devices");
                                    setQuickFilter("all");
                                    setSelectedSystemId(null);
                                }}
                                className="sentinel-surface-card group flex min-w-0 cursor-pointer flex-col justify-between rounded-2xl p-3.5 text-left transition hover:border-[var(--accent)] active:scale-[0.99] sm:p-4"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                                        Home Devices
                                    </span>
                                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <Cpu className="h-3.5 w-3.5" />
                                    </span>
                                </div>
                                <div className="mt-2 flex items-baseline gap-2">
                                    <span className="font-mono text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                                        {overview.total_assets}
                                    </span>
                                    <span className="truncate text-[11.5px] text-[var(--text-muted)]">
                                        {overview.systems.length} systems
                                    </span>
                                </div>
                                <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
                                    <StatusDot tone={stats.liveConnected > 0 ? "ok" : "muted"} />
                                    <span className="truncate">
                                        {stats.liveConnected > 0
                                            ? `${stats.liveConnected} live connected`
                                            : `${overview.total_circuits} circuits`}
                                    </span>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => setActiveView("maintenance")}
                                className="sentinel-surface-card group flex min-w-0 cursor-pointer flex-col justify-between rounded-2xl p-3.5 text-left transition hover:border-[var(--accent)] active:scale-[0.99] sm:p-4"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                                        Maintenance
                                    </span>
                                    <span
                                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                                            stats.overdue > 0
                                                ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                                : stats.dueSoon > 0
                                                  ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                  : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                        }`}
                                    >
                                        <Wrench className="h-3.5 w-3.5" />
                                    </span>
                                </div>
                                <div className="mt-2 flex items-baseline gap-2">
                                    <span className="font-mono text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                                        {stats.activeTodos}
                                    </span>
                                    <span className="truncate text-[11.5px] text-[var(--text-muted)]">
                                        {stats.activeTodos === 1 ? "todo" : "todos"}
                                    </span>
                                </div>
                                <div className="mt-1.5 truncate text-[11.5px] font-medium">
                                    {stats.overdue > 0 ? (
                                        <span className="text-[var(--status-err)]">
                                            {stats.overdue} overdue
                                            {stats.dueSoon > 0 ? ` · ${stats.dueSoon} due soon` : ""}
                                        </span>
                                    ) : stats.dueSoon > 0 ? (
                                        <span className="text-[var(--status-warn)]">
                                            {stats.dueSoon} due within 14d
                                        </span>
                                    ) : (
                                        <span className="text-[var(--status-ok)]">All caught up</span>
                                    )}
                                </div>
                            </button>

                            <Link
                                to="/house/manuals"
                                className="sentinel-surface-card group flex min-w-0 flex-col justify-between rounded-2xl p-3.5 text-left transition hover:border-[var(--accent)] active:scale-[0.99] sm:p-4"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                                        Service Manuals
                                    </span>
                                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--status-info-bg)] text-[var(--status-info)]">
                                        <BookOpen className="h-3.5 w-3.5" />
                                    </span>
                                </div>
                                <div className="mt-2 flex items-baseline gap-2">
                                    <span className="font-mono text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                                        {overview.archived_pdf_count}
                                    </span>
                                    <span className="truncate text-[11.5px] text-[var(--text-muted)]">
                                        PDFs
                                    </span>
                                </div>
                                <div className="mt-1.5 flex items-center justify-between gap-1 text-[11.5px] text-[var(--text-secondary)]">
                                    <span className="truncate">{overview.total_photos} photos</span>
                                    <span className="shrink-0 font-medium text-[var(--accent)]">
                                        Library →
                                    </span>
                                </div>
                            </Link>

                            <Link
                                to="/automations"
                                className="sentinel-surface-card group flex min-w-0 flex-col justify-between rounded-2xl p-3.5 text-left transition hover:border-[var(--accent)] active:scale-[0.99] sm:p-4"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
                                        Automations
                                    </span>
                                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <Workflow className="h-3.5 w-3.5" />
                                    </span>
                                </div>
                                <div className="mt-2 flex items-baseline gap-2">
                                    <span className="font-mono text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                                        {stats.enabledAutomations}
                                    </span>
                                    <span className="truncate text-[11.5px] text-[var(--text-muted)]">
                                        of {stats.totalAutomations} active
                                    </span>
                                </div>
                                <div className="mt-1.5 flex items-center justify-between gap-1 text-[11.5px] text-[var(--text-secondary)]">
                                    <span className="truncate">Home rules</span>
                                    <span className="shrink-0 font-medium text-[var(--accent)]">
                                        Manage →
                                    </span>
                                </div>
                            </Link>
                        </section>

                        {/* Search + Clean View Switcher */}
                        <div className="space-y-3">
                            <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
                                <div className="relative min-w-0 flex-1">
                                    <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                                    <input
                                        type="search"
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        aria-label="Search home devices, breakers, and PDF manuals"
                                        placeholder="Search devices, model numbers, breakers, or manual text…"
                                        className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 pl-10 text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                                    />
                                </div>

                                <div className="no-scrollbar overflow-x-auto pb-0.5 md:shrink-0 md:pb-0">
                                    <SegmentedControl<OverviewTab>
                                        value={activeView}
                                        onChange={setActiveView}
                                        size="sm"
                                        tone="surface"
                                        ariaLabel="Home resources view"
                                        options={[
                                            { value: "devices", label: `Devices (${allAssets.length})` },
                                            {
                                                value: "maintenance",
                                                label:
                                                    stats.overdue > 0
                                                        ? `Todos (${stats.overdue}!)`
                                                        : `Todos (${stats.activeTodos})`,
                                            },
                                            {
                                                value: "history",
                                                label: `History (${overview.recent_maintenance.length})`,
                                            },
                                            {
                                                value: "checklist",
                                                label: `Checks (${openQuestions.length})`,
                                            },
                                        ]}
                                    />
                                </div>
                            </div>

                            {/* Live Search Results Overlay */}
                            {deferredQuery.length >= 2 && (
                                <div className="sentinel-surface-card space-y-3 rounded-2xl p-3.5 sm:p-4">
                                    {searching ? (
                                        <p className="text-xs text-[var(--text-muted)]">
                                            Searching devices, circuits, and PDF manuals…
                                        </p>
                                    ) : searchResults ? (
                                        searchResults.assets.length === 0 &&
                                        searchResults.circuits.length === 0 &&
                                        searchResults.document_pages.length === 0 ? (
                                            <p className="text-xs text-[var(--text-muted)]">
                                                No matches for "{deferredQuery}".
                                            </p>
                                        ) : (
                                            <div className="space-y-3.5">
                                                {searchResults.assets.length > 0 && (
                                                    <div className="space-y-1.5">
                                                        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            Devices ({searchResults.assets.length})
                                                        </div>
                                                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                                            {searchResults.assets.slice(0, 6).map((a) => (
                                                                <Link
                                                                    key={a.id}
                                                                    to="/house/assets/$assetId"
                                                                    params={{ assetId: a.id }}
                                                                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2.5 transition hover:border-[var(--accent)]"
                                                                >
                                                                    <div className="min-w-0">
                                                                        <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                            {a.name}
                                                                        </div>
                                                                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                                                                            {[
                                                                                a.manufacturer,
                                                                                a.model ?? a.candidate_model,
                                                                            ]
                                                                                .filter(Boolean)
                                                                                .join(" · ") || a.category}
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
                                                            Breakers ({searchResults.circuits.length})
                                                        </div>
                                                        <div className="grid gap-2 sm:grid-cols-2">
                                                            {searchResults.circuits.slice(0, 4).map((c) => (
                                                                <Link
                                                                    key={c.id}
                                                                    to="/house/electrical"
                                                                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 transition hover:border-[var(--accent)]"
                                                                >
                                                                    <div className="min-w-0">
                                                                        <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                            {c.label_verbatim}
                                                                        </div>
                                                                        <div className="font-mono text-[11px] text-[var(--text-muted)]">
                                                                            Pos {c.positions.join("–")} ·{" "}
                                                                            {c.pole_count}P
                                                                            {c.amperes
                                                                                ? ` · ${c.amperes}A`
                                                                                : ""}
                                                                        </div>
                                                                    </div>
                                                                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                                                </Link>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}

                                                {searchResults.document_pages.length > 0 && (
                                                    <div className="space-y-1.5">
                                                        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                            Manual Pages (
                                                            {searchResults.document_pages.length})
                                                        </div>
                                                        <div className="grid gap-2 sm:grid-cols-2">
                                                            {searchResults.document_pages
                                                                .slice(0, 4)
                                                                .map((hit) => (
                                                                    <button
                                                                        key={`${hit.document_id}-p${hit.page_number}`}
                                                                        type="button"
                                                                        onClick={() => {
                                                                            if (hit.attachment_id) {
                                                                                setMediaTarget({
                                                                                    kind: "pdf",
                                                                                    attachmentId:
                                                                                        hit.attachment_id,
                                                                                    title: hit.document_title,
                                                                                    page: hit.page_number,
                                                                                });
                                                                            }
                                                                        }}
                                                                        className="cursor-pointer rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5 text-left transition hover:border-[var(--accent)]"
                                                                    >
                                                                        <div className="flex items-center justify-between gap-2">
                                                                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                                {hit.document_title}
                                                                            </span>
                                                                            <Badge tone="accent">
                                                                                p.{hit.page_number}
                                                                            </Badge>
                                                                        </div>
                                                                        <p className="mt-1 line-clamp-2 text-[11px] text-[var(--text-secondary)]">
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

                        {/* System Filter Pills (clean single row on both mobile and desktop) */}
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                            <div
                                aria-label="Filter by home system"
                                className="no-scrollbar -mx-3.5 flex items-center gap-1.5 overflow-x-auto px-3.5 py-0.5 sm:mx-0 sm:px-0"
                            >
                                <button
                                    type="button"
                                    onClick={() => setSelectedSystemId(null)}
                                    className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition active:scale-[0.97] ${
                                        selectedSystemId === null
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span>All Systems</span>
                                    <span className="font-mono text-[11px] opacity-80">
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
                                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition active:scale-[0.97] ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <span className={active ? "" : "text-[var(--accent)]"}>
                                                {systemIcon(s.system.slug)}
                                            </span>
                                            <span>{s.system.name}</span>
                                            <span className="font-mono text-[11px] opacity-80">
                                                {s.asset_count}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>

                            {activeView === "devices" && (
                                <div className="flex shrink-0 items-center gap-1.5">
                                    {(
                                        [
                                            { id: "all", label: "All" },
                                            { id: "attention", label: "Needs Action" },
                                            { id: "live", label: "Live" },
                                        ] as const
                                    ).map((opt) => (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => setQuickFilter(opt.id)}
                                            className={`h-8 cursor-pointer rounded-lg border px-2.5 text-[11.5px] font-semibold transition ${
                                                quickFilter === opt.id
                                                    ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* TAB 1: CLEAN HOME DEVICES GRID */}
                        {activeView === "devices" && (
                            <section aria-label="Home devices" className="space-y-3">
                                {assetsLoading ? (
                                    <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                                        Loading devices…
                                    </div>
                                ) : visibleAssets.length === 0 ? (
                                    <EmptyState
                                        title={
                                            allAssets.length === 0
                                                ? "No home devices yet"
                                                : "No matching devices"
                                        }
                                        description={
                                            allAssets.length === 0
                                                ? "Import your Sentinel House baseline bundle to populate your equipment, manuals, and breaker panel."
                                                : "Try clearing the system or status filter above."
                                        }
                                        action={
                                            allAssets.length === 0 ? (
                                                <Button variant="primary" onClick={() => setImportOpen(true)}>
                                                    <Upload className="h-4 w-4" />
                                                    Import Baseline Bundle
                                                </Button>
                                            ) : (
                                                <Button
                                                    variant="secondary"
                                                    size="sm"
                                                    onClick={() => {
                                                        setSelectedSystemId(null);
                                                        setQuickFilter("all");
                                                    }}
                                                >
                                                    Reset Filters
                                                </Button>
                                            )
                                        }
                                    />
                                ) : (
                                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                        {visibleAssets.map((asset: HouseAsset) => {
                                            const sys = systemMap.get(asset.system_id);
                                            const taskMeta = taskSummaryByAsset.get(asset.id);
                                            const manualCount = manualCountByAsset.get(asset.id) ?? 0;
                                            const autoCount = automationCountByAsset.get(asset.id) ?? 0;
                                            const isLive =
                                                asset.connectivity_status === "connected" ||
                                                Boolean(asset.linked_resource_id);
                                            const eqMeta = equipmentStatusMeta(asset.equipment_status);
                                            const connMeta = connectivityStatusMeta(
                                                asset.connectivity_status,
                                            );
                                            const brandModel = [
                                                asset.manufacturer,
                                                asset.model ?? asset.candidate_model,
                                            ]
                                                .filter(Boolean)
                                                .join(" · ");

                                            return (
                                                <Link
                                                    key={asset.id}
                                                    to="/house/assets/$assetId"
                                                    params={{ assetId: asset.id }}
                                                    className="sentinel-surface-card group flex min-w-0 flex-col justify-between gap-3 rounded-2xl p-4 transition hover:border-[var(--accent)] active:scale-[0.99]"
                                                >
                                                    {/* Top row: Icon + Name + Model + Chevron */}
                                                    <div className="flex items-start justify-between gap-3">
                                                        <div className="flex min-w-0 items-start gap-3">
                                                            <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                                                {systemIcon(sys?.slug ?? "")}
                                                                {isLive && (
                                                                    <span
                                                                        title="Live connected"
                                                                        className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[var(--status-ok)] ring-2 ring-[var(--bg-surface)]"
                                                                    />
                                                                )}
                                                            </span>
                                                            <div className="min-w-0">
                                                                <div className="truncate text-[14.5px] font-semibold leading-snug text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                                    {asset.name}
                                                                </div>
                                                                <div className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                                                                    {brandModel ||
                                                                        sys?.name ||
                                                                        asset.category}
                                                                </div>
                                                                {asset.location_text && (
                                                                    <div className="mt-1 inline-flex max-w-full items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                                                        <MapPin className="h-3 w-3 shrink-0 opacity-75" />
                                                                        <span className="truncate">
                                                                            {asset.location_text}
                                                                        </span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent)]" />
                                                    </div>

                                                    {/* Bottom scannable chip strip (todos, manuals, automations, status) */}
                                                    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)]/70 pt-2.5">
                                                        {taskMeta && taskMeta.overdue > 0 ? (
                                                            <Badge tone="err">
                                                                <Wrench className="h-3 w-3" />
                                                                {taskMeta.overdue} overdue
                                                            </Badge>
                                                        ) : taskMeta && taskMeta.dueSoon > 0 ? (
                                                            <Badge tone="warn">
                                                                <Wrench className="h-3 w-3" />
                                                                {taskMeta.dueSoon} due soon
                                                            </Badge>
                                                        ) : taskMeta && taskMeta.total > 0 ? (
                                                            <Badge tone="neutral">
                                                                <Wrench className="h-3 w-3" />
                                                                {taskMeta.total}{" "}
                                                                {taskMeta.total === 1 ? "todo" : "todos"}
                                                            </Badge>
                                                        ) : null}

                                                        {manualCount > 0 && (
                                                            <Badge tone="info">
                                                                <BookOpen className="h-3 w-3" />
                                                                {manualCount}{" "}
                                                                {manualCount === 1 ? "manual" : "manuals"}
                                                            </Badge>
                                                        )}

                                                        {autoCount > 0 && (
                                                            <Badge tone="accent">
                                                                <Workflow className="h-3 w-3" />
                                                                {autoCount}{" "}
                                                                {autoCount === 1 ? "rule" : "rules"}
                                                            </Badge>
                                                        )}

                                                        {asset.import_conflicts.length > 0 && (
                                                            <Badge tone="err">
                                                                <AlertTriangle className="h-3 w-3" />
                                                                Conflict
                                                            </Badge>
                                                        )}

                                                        {!taskMeta?.total &&
                                                            manualCount === 0 &&
                                                            autoCount === 0 &&
                                                            asset.import_conflicts.length === 0 && (
                                                                <Badge
                                                                    tone={
                                                                        isLive
                                                                            ? connMeta.tone
                                                                            : asset.equipment_status ===
                                                                                "needs_verification"
                                                                              ? "neutral"
                                                                              : eqMeta.tone
                                                                    }
                                                                >
                                                                    {isLive
                                                                        ? connMeta.label
                                                                        : asset.equipment_status ===
                                                                            "needs_verification"
                                                                          ? (sys?.name ?? "Device")
                                                                          : eqMeta.label}
                                                                </Badge>
                                                            )}
                                                    </div>
                                                </Link>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>
                        )}

                        {/* TAB 2: MAINTENANCE TODOS */}
                        {activeView === "maintenance" && (
                            <UpcomingMaintenanceCard
                                variant="full"
                                maxItems={24}
                                filterAssetIds={filteredAssetIds}
                                defaultAssetId={visibleAssets[0]?.id ?? allAssets[0]?.id}
                            />
                        )}

                        {/* TAB 3: SERVICE HISTORY TIMELINE */}
                        {activeView === "history" && (
                            <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <History className="h-4 w-4 text-[var(--accent)]" />
                                        <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                            Service History
                                            {selectedSystem ? ` · ${selectedSystem.system.name}` : ""}
                                        </h2>
                                    </div>
                                    <Link
                                        to="/house/manuals"
                                        search={{ tab: "maintenance" }}
                                        className="text-xs font-medium text-[var(--accent)] hover:underline"
                                    >
                                        Full log →
                                    </Link>
                                </div>

                                {overview.recent_maintenance.length === 0 ? (
                                    <EmptyState
                                        title="No service history logged yet"
                                        description="Complete a maintenance todo or open any device to record a service visit."
                                    />
                                ) : (
                                    <div className="relative space-y-2.5 pl-4 before:absolute before:top-2 before:bottom-2 before:left-1.5 before:w-px before:bg-[var(--border-subtle)]">
                                        {overview.recent_maintenance
                                            .filter(
                                                (m) => !filteredAssetIds || filteredAssetIds.has(m.asset_id),
                                            )
                                            .map((m) => (
                                                <div
                                                    key={m.id}
                                                    className="relative rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3.5"
                                                >
                                                    <span
                                                        aria-hidden="true"
                                                        className="absolute top-4 -left-[13px] h-2 w-2 rounded-full bg-[var(--accent)] ring-4 ring-[var(--bg-surface)]"
                                                    />
                                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                                {m.work_performed}
                                                            </div>
                                                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]">
                                                                <Link
                                                                    to="/house/assets/$assetId"
                                                                    params={{ assetId: m.asset_id }}
                                                                    className="font-medium text-[var(--accent)] hover:underline"
                                                                >
                                                                    {m.asset_name ?? m.asset_id}
                                                                </Link>
                                                                {m.provider && <span>· {m.provider}</span>}
                                                            </div>
                                                            {m.notes && (
                                                                <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
                                                                    {m.notes}
                                                                </p>
                                                            )}
                                                        </div>
                                                        <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)]">
                                                            {formatShortDate(m.service_date) ??
                                                                m.service_date ??
                                                                "Undated"}
                                                        </span>
                                                    </div>
                                                </div>
                                            ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* TAB 4: VERIFICATION CHECKLIST (cleanly tucked out of the main device grid) */}
                        {activeView === "checklist" && (
                            <div className="sentinel-surface-card space-y-3.5 rounded-2xl p-4 sm:p-5">
                                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="flex items-center gap-2">
                                        <ClipboardCheck className="h-4 w-4 text-[var(--accent)]" />
                                        <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                            Verification Checks ({filteredQuestions.length})
                                        </h2>
                                    </div>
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
                                </div>

                                {filteredQuestions.length === 0 ? (
                                    <EmptyState
                                        title="All caught up"
                                        description="No open verification items in this view."
                                    />
                                ) : (
                                    <div className="space-y-2.5">
                                        {(showAllQuestions
                                            ? filteredQuestions
                                            : filteredQuestions.slice(0, 8)
                                        ).map((q) => {
                                            const pro = isProQuestion(q);
                                            return (
                                                <div
                                                    key={q.id}
                                                    className="flex flex-col gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5 sm:flex-row sm:items-start sm:justify-between"
                                                >
                                                    <div className="min-w-0 space-y-1.5">
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            <Badge tone={pro ? "warn" : "accent"}>
                                                                {pro ? "Pro" : "DIY"}
                                                            </Badge>
                                                            {q.asset_id && (
                                                                <Link
                                                                    to="/house/assets/$assetId"
                                                                    params={{ assetId: q.asset_id }}
                                                                    className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
                                                                >
                                                                    {q.asset_name ?? q.asset_id}
                                                                </Link>
                                                            )}
                                                        </div>
                                                        <div className="flex items-start gap-2">
                                                            <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                            <span className="text-[13px] leading-relaxed text-[var(--text-primary)]">
                                                                {q.question}
                                                            </span>
                                                        </div>
                                                    </div>
                                                    <div className="flex shrink-0 items-center gap-1.5">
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
                                                            onClick={() =>
                                                                dismissQuestionMutation.mutate(q.id)
                                                            }
                                                        >
                                                            Skip
                                                        </Button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                        {filteredQuestions.length > 8 && (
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
                            </div>
                        )}

                        {/* Compact Collapsible Admin / Import / Storage Bar */}
                        <section className="sentinel-surface-card overflow-hidden rounded-2xl">
                            <button
                                type="button"
                                onClick={() => setStorageOpen((o) => !o)}
                                className="flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left"
                            >
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <FolderOpen className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                        Import, NAS Sync &amp; Storage
                                    </span>
                                    <span className="hidden text-xs text-[var(--text-muted)] sm:inline">
                                        · {overview.total_photos} photos · {overview.archived_pdf_count} PDFs
                                    </span>
                                </div>
                                <ChevronDown
                                    className={`h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${
                                        storageOpen ? "rotate-180" : ""
                                    }`}
                                />
                            </button>

                            {storageOpen && (
                                <div className="space-y-3 border-t border-[var(--border-subtle)] p-4">
                                    <div className="flex flex-wrap gap-2">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            disabled={rescanNasMutation.isPending}
                                            onClick={() => rescanNasMutation.mutate()}
                                        >
                                            <RefreshCw
                                                className={`h-3.5 w-3.5 ${
                                                    rescanNasMutation.isPending ? "animate-spin" : ""
                                                }`}
                                            />
                                            Re-scan Storage
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="primary"
                                            onClick={() => setImportOpen(true)}
                                        >
                                            <Upload className="h-3.5 w-3.5" />
                                            Import Bundle
                                        </Button>
                                    </div>

                                    {overview.storage_roots.length > 0 && (
                                        <div className="grid gap-2 sm:grid-cols-2">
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
                                                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3"
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className="text-xs font-medium text-[var(--text-primary)]">
                                                                {root.label}
                                                            </span>
                                                            <Badge tone={availMeta.tone}>
                                                                {availMeta.label}
                                                            </Badge>
                                                        </div>
                                                        <div className="mt-1 break-all font-mono text-[11px] text-[var(--text-muted)]">
                                                            {root.configured_path ?? "Unconfigured"}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                    {nasMessage && (
                                        <p className="text-xs text-[var(--text-secondary)]">{nasMessage}</p>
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
                    title="Resolve Verification Check"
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
                    <div className="space-y-3 text-xs">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-[var(--text-primary)]">
                            {resolvingQuestion?.question}
                        </div>
                        <label className="block space-y-1">
                            <span className="font-medium text-[var(--text-primary)]">Answer / Finding</span>
                            <textarea
                                rows={3}
                                value={resolutionAnswer}
                                onChange={(e) => setResolutionAnswer(e.target.value)}
                                placeholder="What did you confirm?"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[16px] text-[var(--text-primary)] sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium text-[var(--text-primary)]">
                                Supporting Evidence (optional)
                            </span>
                            <input
                                type="text"
                                value={resolutionEvidence}
                                onChange={(e) => setResolutionEvidence(e.target.value)}
                                placeholder="e.g. Photo filename or manual page"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[16px] text-[var(--text-primary)] sm:text-xs"
                            />
                        </label>
                    </div>
                </ModalDialog>
            </div>
        </HousePdfSplitLayout>
    );
}
