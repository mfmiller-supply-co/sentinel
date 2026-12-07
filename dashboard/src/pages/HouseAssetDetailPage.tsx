import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Activity,
    AlertTriangle,
    BookOpen,
    Camera,
    ChevronDown,
    ChevronRight,
    Edit3,
    ExternalLink,
    GitBranch,
    HelpCircle,
    History,
    MapPin,
    Plus,
    Upload,
    Workflow,
    Wrench,
    Zap,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type HouseAttachment,
    type HouseMaintenanceTask,
    type HouseVerificationQuestion,
} from "../api/client";
import { HouseAssetAutomationsTab } from "../components/house/HouseAssetAutomationsTab";
import { HouseAssetModals } from "../components/house/HouseAssetModals";
import {
    HouseMediaViewerModal,
    HousePdfSplitLayout,
    HouseSubNav,
    attachmentAvailabilityMeta,
    connectivityStatusMeta,
    equipmentStatusMeta,
    formatSpecValue,
    matchScopeMeta,
    systemIcon,
    type MediaPreviewTarget,
} from "../components/house/HouseShared";
import { MaintenanceTaskCard, formatShortDate } from "../components/house/UpcomingMaintenanceCard";
import {
    formatSpecKey,
    matchAutomationsForAsset,
    summarizeTasksByAsset,
} from "../components/house/houseHelpers";
import {
    BackLink,
    Badge,
    Button,
    EmptyState,
    SegmentedControl,
    StatusDot,
    healthTone,
} from "../components/ui";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";

type AssetTab = "overview" | "maintenance" | "manuals" | "history" | "automations";

export function HouseAssetDetailPage({ assetId }: { assetId: string }) {
    const queryClient = useQueryClient();
    const { data: detail, isLoading, error } = useQuery(sentinelQueries.houseAssetDetail(assetId));
    const { data: allAssets = [] } = useQuery(sentinelQueries.houseAssets(null));
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: resources = [] } = useQuery(sentinelQueries.resources());

    const [activeTab, setActiveTab] = useState<AssetTab>("overview");
    const [mediaTarget, setMediaTarget] = useState<MediaPreviewTarget | null>(null);
    const [checksOpen, setChecksOpen] = useState(false);

    // Modals
    const [editOpen, setEditOpen] = useState(false);
    const [specOpen, setSpecOpen] = useState(false);
    const [serviceOpen, setServiceOpen] = useState(false);
    const [taskOpen, setTaskOpen] = useState(false);
    const [editingTask, setEditingTask] = useState<HouseMaintenanceTask | null>(null);
    const [uploadOpen, setUploadOpen] = useState(false);
    const [defaultUploadRole, setDefaultUploadRole] = useState("auto");
    const [relOpen, setRelOpen] = useState(false);
    const [resolvingQ, setResolvingQ] = useState<HouseVerificationQuestion | null>(null);
    const [ambiguousAtt, setAmbiguousAtt] = useState<HouseAttachment | null>(null);
    const [nowMs] = useState(() => Date.now());

    const refreshAll = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["house-asset", assetId] }),
            queryClient.invalidateQueries({ queryKey: ["house-assets"] }),
            queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
            queryClient.invalidateQueries({ queryKey: ["house-questions"] }),
            queryClient.invalidateQueries({ queryKey: ["house-relationships"] }),
            queryClient.invalidateQueries({ queryKey: ["house-documents"] }),
            queryClient.invalidateQueries({ queryKey: ["house-maintenance-tasks"] }),
        ]);
    };

    const clearConflictsMutation = useMutation({
        mutationFn: async () => api.houseUpdateAsset(assetId, { clear_conflicts: true }),
        onSuccess: refreshAll,
    });

    const completeTaskMutation = useMutation({
        mutationFn: (task: HouseMaintenanceTask) =>
            api.houseCompleteMaintenanceTask(task.id).then((res) => ({ res, title: task.title })),
        onSuccess: async ({ res, title }) => {
            hapticTap();
            const nextDate = formatShortDate(res.task.next_due_at);
            toast.ok(nextDate ? `Logged "${title}" · next due ${nextDate}` : `Marked "${title}" complete`);
            await refreshAll();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not complete maintenance task");
        },
    });

    const dismissQMutation = useMutation({
        mutationFn: (qId: string) =>
            api.houseResolveQuestion(qId, {
                status: "dismissed",
                resolution_answer: "Dismissed by homeowner",
                resolution_evidence_ref: null,
            }),
        onSuccess: refreshAll,
    });

    const linkedResource = useMemo(
        () => resources.find((r) => r.id === detail?.asset.linked_resource_id) ?? null,
        [resources, detail],
    );

    const matchedAutomations = useMemo(
        () => (detail ? matchAutomationsForAsset(detail.asset, automations, linkedResource) : []),
        [detail, automations, linkedResource],
    );

    const taskSummary = useMemo(() => {
        if (!detail) return { total: 0, overdue: 0, dueSoon: 0, nextDueAt: null };
        return (
            summarizeTasksByAsset(detail.maintenance_tasks, nowMs).get(assetId) ?? {
                total: 0,
                overdue: 0,
                dueSoon: 0,
                nextDueAt: null,
            }
        );
    }, [detail, nowMs, assetId]);

    const handleSourceClick = (sourceRef: string) => {
        if (!detail) return;
        const lower = sourceRef.toLowerCase();
        const photoLink = detail.attachments.find(
            (l) =>
                l.attachment.filename.toLowerCase() === lower ||
                (l.attachment.source_id ?? "").toLowerCase() === lower ||
                lower.includes(l.attachment.filename.toLowerCase()),
        );
        if (photoLink) {
            setMediaTarget({
                kind: photoLink.attachment.mime_type.includes("pdf") ? "pdf" : "photo",
                attachmentId: photoLink.attachment.id,
                title: photoLink.attachment.title,
                attachment: photoLink.attachment,
            });
            return;
        }
        const pageMatch = sourceRef.match(/(?:p\.|page\s*=?\s*)(\d+)/i);
        const citedPage = pageMatch?.[1] ? Number.parseInt(pageMatch[1], 10) : undefined;
        const doc = detail.documents.find(
            (d) =>
                (d.source_id ?? "").toLowerCase() === lower ||
                lower.includes((d.source_id ?? "___").toLowerCase()) ||
                d.title.toLowerCase().includes(lower),
        );
        if (doc?.attachment_id) {
            setMediaTarget({
                kind: "pdf",
                attachmentId: doc.attachment_id,
                title: doc.title,
                page: citedPage,
                document: doc,
            });
        }
    };

    if (isLoading) {
        return (
            <div className="py-12 text-center text-sm text-[var(--text-muted)]">Loading device record…</div>
        );
    }
    if (error || !detail) {
        return (
            <div className="space-y-4">
                <HouseSubNav />
                <div className="rounded-xl border border-[var(--status-err)]/40 bg-[var(--status-err-bg)] p-4 text-sm text-[var(--status-err)]">
                    Could not load device "{assetId}".{" "}
                    <Link to="/house" className="underline">
                        Back to Home Resources
                    </Link>
                </div>
            </div>
        );
    }

    const { asset, system } = detail;
    const eqMeta = equipmentStatusMeta(asset.equipment_status);
    const connMeta = connectivityStatusMeta(asset.connectivity_status);
    const assetNameMap = new Map(allAssets.map((a) => [a.id, a.name]));
    const openQuestions = detail.questions.filter((q) => q.status === "open");
    const resolvedQuestions = detail.questions.filter((q) => q.status === "resolved");
    const brandModel = [asset.manufacturer, asset.model ?? asset.candidate_model].filter(Boolean).join(" · ");

    return (
        <HousePdfSplitLayout
            pdfTarget={mediaTarget?.kind === "pdf" ? mediaTarget : null}
            onClosePdf={() => setMediaTarget(null)}
        >
            <div className="min-w-0 space-y-4 pb-8 sm:space-y-5">
                <BackLink to="/house" label="Home Resources" trail={system.name} />

                {/* Clean Hero Header Card */}
                <section className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                    <div className="flex flex-col gap-3.5 sm:flex-row sm:items-start sm:justify-between">
                        <div className="flex min-w-0 items-start gap-3.5">
                            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                {systemIcon(system.slug)}
                            </span>
                            <div className="min-w-0">
                                <h1 className="text-[20px] font-semibold leading-tight tracking-tight text-[var(--text-primary)] sm:text-[22px]">
                                    {asset.name}
                                </h1>
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)] sm:text-[13px]">
                                    {brandModel && <span>{brandModel}</span>}
                                    {asset.location_text && (
                                        <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                                            <MapPin className="h-3.5 w-3.5 shrink-0" />
                                            {asset.location_text}
                                        </span>
                                    )}
                                </div>
                                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                    <Badge tone="neutral">{system.name}</Badge>
                                    {asset.equipment_status !== "needs_verification" && (
                                        <Badge tone={eqMeta.tone}>{eqMeta.label}</Badge>
                                    )}
                                    {(asset.connectivity_status !== "not_connected" || linkedResource) && (
                                        <Badge
                                            tone={
                                                linkedResource
                                                    ? healthTone(linkedResource.health)
                                                    : connMeta.tone
                                            }
                                        >
                                            <StatusDot
                                                tone={
                                                    linkedResource
                                                        ? linkedResource.health === "healthy"
                                                            ? "ok"
                                                            : linkedResource.health === "degraded"
                                                              ? "warn"
                                                              : "err"
                                                        : asset.connectivity_status === "connected"
                                                          ? "ok"
                                                          : "warn"
                                                }
                                            />
                                            {linkedResource
                                                ? `Live · ${linkedResource.name}`
                                                : connMeta.label}
                                        </Badge>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Quick Actions */}
                        <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0 sm:flex-wrap">
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setEditingTask(null);
                                    setTaskOpen(true);
                                }}
                            >
                                <Plus className="h-3.5 w-3.5" />
                                Add Todo
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => setServiceOpen(true)}>
                                <Wrench className="h-3.5 w-3.5" />
                                Log Service
                            </Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    setDefaultUploadRole("auto");
                                    setUploadOpen(true);
                                }}
                            >
                                <Upload className="h-3.5 w-3.5" />
                                Upload
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)}>
                                <Edit3 className="h-3.5 w-3.5" />
                                Edit
                            </Button>
                        </div>
                    </div>

                    {/* Linked Live Sentinel Device Banner */}
                    {linkedResource && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/25 bg-[var(--accent-soft)]/35 px-3.5 py-2.5">
                            <div className="flex min-w-0 items-center gap-2 text-xs text-[var(--text-primary)]">
                                <Activity className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                <span className="truncate font-medium">
                                    Connected to live Sentinel device <strong>{linkedResource.name}</strong>
                                </span>
                            </div>
                            <Link
                                to="/resources/$resourceId"
                                params={{ resourceId: linkedResource.id }}
                                className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
                            >
                                Open Live Controls
                                <ExternalLink className="h-3.5 w-3.5" />
                            </Link>
                        </div>
                    )}

                    {/* 4-Tile Device Stat Snapshot (clickable tab jumps) */}
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <button
                            type="button"
                            onClick={() => setActiveTab("maintenance")}
                            className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-left transition ${
                                activeTab === "maintenance"
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-[var(--border-strong)]"
                            }`}
                        >
                            <div className="min-w-0">
                                <div className="text-[11px] text-[var(--text-muted)]">Todos</div>
                                <div className="font-mono text-base font-bold text-[var(--text-primary)]">
                                    {taskSummary.total}
                                </div>
                            </div>
                            <Badge
                                tone={
                                    taskSummary.overdue > 0 ? "err" : taskSummary.dueSoon > 0 ? "warn" : "ok"
                                }
                            >
                                {taskSummary.overdue > 0
                                    ? `${taskSummary.overdue} late`
                                    : taskSummary.dueSoon > 0
                                      ? `${taskSummary.dueSoon} soon`
                                      : "OK"}
                            </Badge>
                        </button>

                        <button
                            type="button"
                            onClick={() => setActiveTab("manuals")}
                            className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-left transition ${
                                activeTab === "manuals"
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-[var(--border-strong)]"
                            }`}
                        >
                            <div className="min-w-0">
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    Manuals &amp; Photos
                                </div>
                                <div className="font-mono text-base font-bold text-[var(--text-primary)]">
                                    {detail.documents.length + detail.attachments.length}
                                </div>
                            </div>
                            <BookOpen className="h-4 w-4 shrink-0 text-[var(--status-info)]" />
                        </button>

                        <button
                            type="button"
                            onClick={() => setActiveTab("history")}
                            className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-left transition ${
                                activeTab === "history"
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-[var(--border-strong)]"
                            }`}
                        >
                            <div className="min-w-0">
                                <div className="text-[11px] text-[var(--text-muted)]">History</div>
                                <div className="font-mono text-base font-bold text-[var(--text-primary)]">
                                    {detail.maintenance_entries.length}
                                </div>
                            </div>
                            <History className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        </button>

                        <button
                            type="button"
                            onClick={() => setActiveTab("automations")}
                            className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-left transition ${
                                activeTab === "automations"
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-[var(--border-strong)]"
                            }`}
                        >
                            <div className="min-w-0">
                                <div className="text-[11px] text-[var(--text-muted)]">Automations</div>
                                <div className="font-mono text-base font-bold text-[var(--text-primary)]">
                                    {matchedAutomations.length}
                                </div>
                            </div>
                            <Workflow className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        </button>
                    </div>
                </section>

                {/* Import Conflict Banner (only if conflicts exist) */}
                {asset.import_conflicts.length > 0 && (
                    <div className="rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] p-3.5 text-xs text-[var(--status-warn)]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 font-semibold">
                                <AlertTriangle className="h-4 w-4 shrink-0" />
                                <span>
                                    {asset.import_conflicts.length} import conflict(s) — local edits kept
                                </span>
                            </div>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={clearConflictsMutation.isPending}
                                onClick={() => clearConflictsMutation.mutate()}
                            >
                                Dismiss
                            </Button>
                        </div>
                    </div>
                )}

                {/* 5 Clean Navigation Tabs */}
                <div className="no-scrollbar overflow-x-auto pb-0.5">
                    <SegmentedControl<AssetTab>
                        value={activeTab}
                        onChange={setActiveTab}
                        size="md"
                        tone="surface"
                        ariaLabel="Device sections"
                        options={[
                            { value: "overview", label: "Overview" },
                            {
                                value: "maintenance",
                                label:
                                    taskSummary.overdue > 0
                                        ? `Todos (${taskSummary.overdue}!)`
                                        : `Todos (${detail.maintenance_tasks.length})`,
                            },
                            {
                                value: "manuals",
                                label: `Manuals (${detail.documents.length + detail.attachments.length})`,
                            },
                            {
                                value: "history",
                                label: `History (${detail.maintenance_entries.length})`,
                            },
                            {
                                value: "automations",
                                label: `Automations (${matchedAutomations.length})`,
                            },
                        ]}
                    />
                </div>

                {/* TAB 1: OVERVIEW */}
                {activeTab === "overview" && (
                    <div className="space-y-4">
                        {/* Quick Facts Grid */}
                        <div className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                            <div className="flex items-center justify-between gap-2">
                                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Device Details
                                </h2>
                                <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)}>
                                    <Edit3 className="h-3.5 w-3.5" />
                                    Edit
                                </Button>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                                <div className="rounded-xl bg-[var(--bg-subtle)]/45 p-3">
                                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Brand
                                    </div>
                                    <div className="mt-1 truncate text-sm font-medium text-[var(--text-primary)]">
                                        {asset.manufacturer ?? "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-[var(--bg-subtle)]/45 p-3">
                                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Model
                                    </div>
                                    <div className="mt-1 truncate font-mono text-sm font-medium text-[var(--text-primary)]">
                                        {asset.model ?? asset.candidate_model ?? "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-[var(--bg-subtle)]/45 p-3">
                                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Serial
                                    </div>
                                    <div className="mt-1 truncate font-mono text-sm font-medium text-[var(--text-primary)]">
                                        {asset.serial ?? "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-[var(--bg-subtle)]/45 p-3">
                                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Installed
                                    </div>
                                    <div className="mt-1 truncate font-mono text-sm font-medium text-[var(--text-primary)]">
                                        {asset.install_date ?? "—"}
                                    </div>
                                </div>
                            </div>

                            {asset.purpose && (
                                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                                    {asset.purpose}
                                </p>
                            )}

                            {asset.sentinel_notes.length > 0 && (
                                <div className="border-t border-[var(--border-subtle)]/70 pt-3">
                                    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Notes
                                    </div>
                                    <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-[var(--text-secondary)]">
                                        {asset.sentinel_notes.map((n, i) => (
                                            <li key={i}>{n}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>

                        {/* Clean Human-Readable Specs Grid */}
                        <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                            <div className="flex items-center justify-between gap-2">
                                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Key Specs ({detail.specifications.length})
                                </h2>
                                <Button size="sm" variant="secondary" onClick={() => setSpecOpen(true)}>
                                    <Plus className="h-3.5 w-3.5" />
                                    Add Spec
                                </Button>
                            </div>

                            {detail.specifications.length === 0 ? (
                                <p className="text-xs text-[var(--text-muted)]">
                                    No specs recorded yet — add filter sizes, amperage, capacity, or part
                                    numbers.
                                </p>
                            ) : (
                                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                    {detail.specifications.map((sp) => (
                                        <div
                                            key={sp.id}
                                            className="flex flex-col justify-between gap-1.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3"
                                        >
                                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                                {formatSpecKey(sp.spec_key)}
                                            </div>
                                            <div className="font-mono text-[15px] font-semibold text-[var(--text-primary)]">
                                                {formatSpecValue(sp.value, sp.unit)}
                                            </div>
                                            {sp.source_ref && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleSourceClick(sp.source_ref ?? "")}
                                                    className="w-fit cursor-pointer truncate font-mono text-[11px] text-[var(--accent)] hover:underline"
                                                >
                                                    Source: {sp.source_ref}
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Connected Equipment + Panel Circuits + Live Telemetry (only rendered when relevant) */}
                        <div className="grid gap-4 lg:grid-cols-2">
                            <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                                <div className="flex items-center justify-between gap-2">
                                    <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                        Connected Equipment ({detail.relationships.length})
                                    </h2>
                                    <Button size="sm" variant="secondary" onClick={() => setRelOpen(true)}>
                                        <GitBranch className="h-3.5 w-3.5" />
                                        Connect
                                    </Button>
                                </div>
                                {detail.relationships.length === 0 ? (
                                    <p className="text-xs text-[var(--text-muted)]">
                                        No connected devices mapped yet.
                                    </p>
                                ) : (
                                    <div className="space-y-2">
                                        {detail.relationships.map((r) => {
                                            const outgoing = r.source_id === assetId;
                                            const peerId = outgoing ? r.target_id : r.source_id;
                                            const peerName = assetNameMap.get(peerId) ?? peerId;
                                            return (
                                                <Link
                                                    key={r.id}
                                                    to="/house/assets/$assetId"
                                                    params={{ assetId: peerId }}
                                                    className="flex items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5 transition hover:border-[var(--accent)]"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-1.5">
                                                            <Badge tone="accent">
                                                                {outgoing
                                                                    ? r.relationship_type.replaceAll("_", " ")
                                                                    : `${r.relationship_type.replaceAll("_", " ")} (in)`}
                                                            </Badge>
                                                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                                {peerName}
                                                            </span>
                                                        </div>
                                                        {r.notes && (
                                                            <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                                                                {r.notes}
                                                            </p>
                                                        )}
                                                    </div>
                                                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                                </Link>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            {/* Panel Breakers (for electrical panels) OR Live Observations (when present) */}
                            {detail.circuits_in_panel.length > 0 ? (
                                <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                            <Zap className="h-4 w-4 text-[var(--accent)]" />
                                            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                                Breakers ({detail.circuits_in_panel.length})
                                            </h2>
                                        </div>
                                        <Link
                                            to="/house/electrical"
                                            className="text-xs font-medium text-[var(--accent)] hover:underline"
                                        >
                                            Panel diagram →
                                        </Link>
                                    </div>
                                    <div className="grid max-h-72 gap-1.5 overflow-y-auto sm:grid-cols-2">
                                        {detail.circuits_in_panel.map((c) => (
                                            <div
                                                key={c.id}
                                                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3 py-2 text-xs"
                                            >
                                                <span className="min-w-0 truncate text-[var(--text-primary)]">
                                                    <strong className="font-mono">
                                                        {c.positions.join("–")}
                                                    </strong>{" "}
                                                    {c.label_verbatim}
                                                </span>
                                                <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                                                    {c.amperes ? `${c.amperes}A` : `${c.pole_count}P`}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ) : detail.observations.length > 0 ? (
                                <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                                    <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                        Live Readings ({detail.observations.length})
                                    </h2>
                                    <div className="space-y-2">
                                        {detail.observations.map((obs) => (
                                            <div
                                                key={obs.id}
                                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5"
                                            >
                                                <div className="min-w-0">
                                                    <div className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                                                        {formatSpecKey(obs.metric)}:{" "}
                                                        {formatSpecValue(obs.value, obs.unit)}
                                                    </div>
                                                    <div className="text-[11px] text-[var(--text-muted)]">
                                                        {obs.source} ·{" "}
                                                        {new Date(obs.observed_at).toLocaleString()}
                                                    </div>
                                                </div>
                                                <Badge tone={obs.stale ? "warn" : "ok"}>
                                                    {obs.stale ? "Stale" : obs.quality}
                                                </Badge>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ) : null}
                        </div>
                    </div>
                )}

                {/* TAB 2: MAINTENANCE TODOS */}
                {activeTab === "maintenance" && (
                    <div className="space-y-4">
                        <div className="sentinel-surface-card space-y-3.5 rounded-2xl p-4 sm:p-5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                        Maintenance Todos ({detail.maintenance_tasks.length})
                                    </h2>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Tap Mark Done to log history and roll the next due date forward.
                                    </p>
                                </div>
                                <Button
                                    size="sm"
                                    variant="primary"
                                    onClick={() => {
                                        setEditingTask(null);
                                        setTaskOpen(true);
                                    }}
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                    Add Todo
                                </Button>
                            </div>

                            {detail.maintenance_tasks.length === 0 ? (
                                <EmptyState
                                    title="No maintenance todos yet"
                                    description="Schedule recurring filter changes, flushes, or annual inspections."
                                    action={
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => {
                                                setEditingTask(null);
                                                setTaskOpen(true);
                                            }}
                                        >
                                            <Plus className="h-3.5 w-3.5" />
                                            Create First Todo
                                        </Button>
                                    }
                                />
                            ) : (
                                <div className="grid gap-3 md:grid-cols-2">
                                    {detail.maintenance_tasks.map((t) => (
                                        <MaintenanceTaskCard
                                            key={t.id}
                                            task={t}
                                            nowMs={nowMs}
                                            hideAssetLink
                                            busy={
                                                completeTaskMutation.isPending &&
                                                completeTaskMutation.variables?.id === t.id
                                            }
                                            onComplete={(task) => completeTaskMutation.mutate(task)}
                                            onEdit={(task) => {
                                                setEditingTask(task);
                                                setTaskOpen(true);
                                            }}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Optional Verification Checks (collapsed by default so zero text walls) */}
                        {openQuestions.length > 0 && (
                            <div className="sentinel-surface-card overflow-hidden rounded-2xl">
                                <button
                                    type="button"
                                    onClick={() => setChecksOpen((o) => !o)}
                                    className="flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
                                >
                                    <div className="flex items-center gap-2">
                                        <HelpCircle className="h-4 w-4 text-[var(--accent)]" />
                                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                                            Open Verification Checks ({openQuestions.length})
                                        </span>
                                    </div>
                                    <ChevronDown
                                        className={`h-4 w-4 text-[var(--text-muted)] transition-transform ${
                                            checksOpen ? "rotate-180" : ""
                                        }`}
                                    />
                                </button>
                                {checksOpen && (
                                    <div className="space-y-2.5 border-t border-[var(--border-subtle)] p-4">
                                        {openQuestions.map((q) => (
                                            <div
                                                key={q.id}
                                                className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3 sm:flex-row sm:items-start sm:justify-between"
                                            >
                                                <span className="text-xs leading-relaxed text-[var(--text-primary)]">
                                                    {q.question}
                                                </span>
                                                <div className="flex shrink-0 items-center gap-1.5">
                                                    <Button
                                                        size="sm"
                                                        variant="secondary"
                                                        onClick={() => setResolvingQ(q)}
                                                    >
                                                        Answer
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        disabled={dismissQMutation.isPending}
                                                        onClick={() => dismissQMutation.mutate(q.id)}
                                                    >
                                                        Skip
                                                    </Button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {/* TAB 3: SERVICE MANUALS & PHOTOS */}
                {activeTab === "manuals" && (
                    <div className="grid gap-4 lg:grid-cols-2">
                        {/* Service Manuals First */}
                        <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                            <div className="flex items-center justify-between gap-2">
                                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Service Manuals ({detail.documents.length})
                                </h2>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                        setDefaultUploadRole("manual_pdf");
                                        setUploadOpen(true);
                                    }}
                                >
                                    <Upload className="h-3.5 w-3.5" />
                                    Add PDF
                                </Button>
                            </div>

                            {detail.documents.length === 0 ? (
                                <EmptyState
                                    title="No service manuals yet"
                                    description="Upload a manufacturer PDF to read it side-by-side and search every page."
                                />
                            ) : (
                                <div className="space-y-2.5">
                                    {detail.documents.map((doc) => {
                                        const scopeMeta = matchScopeMeta(doc.match_scope);
                                        const isViewing =
                                            mediaTarget?.kind === "pdf" &&
                                            Boolean(doc.attachment_id) &&
                                            mediaTarget.attachmentId === doc.attachment_id;
                                        return (
                                            <div
                                                key={doc.id}
                                                className={`space-y-2.5 rounded-xl border p-3.5 transition ${
                                                    isViewing
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/30"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35"
                                                }`}
                                            >
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <div className="text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
                                                            {doc.title}
                                                        </div>
                                                        <div className="mt-1 flex flex-wrap gap-1.5">
                                                            <Badge tone={scopeMeta.tone}>
                                                                {scopeMeta.label}
                                                            </Badge>
                                                            {doc.page_count && (
                                                                <Badge tone="neutral">
                                                                    {doc.page_count} pages
                                                                </Badge>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>

                                                {doc.attachment_id ? (
                                                    <Button
                                                        size="sm"
                                                        variant="primary"
                                                        className="w-full sm:w-auto"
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
                                                        Open Manual PDF
                                                    </Button>
                                                ) : doc.url ? (
                                                    <a
                                                        href={doc.url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                                                    >
                                                        <span>Open External Link</span>
                                                        <ExternalLink className="h-3.5 w-3.5" />
                                                    </a>
                                                ) : null}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Photos & Receipts */}
                        <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                            <div className="flex items-center justify-between gap-2">
                                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Photos &amp; Files ({detail.attachments.length})
                                </h2>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                        setDefaultUploadRole("photo_evidence");
                                        setUploadOpen(true);
                                    }}
                                >
                                    <Camera className="h-3.5 w-3.5" />
                                    Upload
                                </Button>
                            </div>

                            {detail.attachments.length === 0 ? (
                                <EmptyState
                                    title="No photos or receipts yet"
                                    description="Snap a nameplate label, wiring sticker, or receipt for quick reference."
                                />
                            ) : (
                                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-2">
                                    {detail.attachments.map((link) => {
                                        const att = link.attachment;
                                        const availMeta = attachmentAvailabilityMeta(att.availability);
                                        const isImage = att.mime_type.startsWith("image/");
                                        const canView =
                                            att.availability === "available" ||
                                            att.availability === "fallback_available";
                                        return (
                                            <div
                                                key={att.id}
                                                className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35"
                                            >
                                                {isImage && canView ? (
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            setMediaTarget({
                                                                kind: "photo",
                                                                attachmentId: att.id,
                                                                title: att.title,
                                                                attachment: att,
                                                            })
                                                        }
                                                        className="block aspect-[4/3] w-full cursor-pointer overflow-hidden bg-black/25"
                                                    >
                                                        <img
                                                            src={`/api/v1/house/attachments/${encodeURIComponent(att.id)}/thumbnail`}
                                                            alt={att.title}
                                                            loading="lazy"
                                                            className="h-full w-full object-cover transition-transform duration-200 hover:scale-105"
                                                        />
                                                    </button>
                                                ) : (
                                                    <div className="flex aspect-[4/3] items-center justify-center bg-[var(--bg-subtle)] px-2 text-center text-xs text-[var(--text-muted)]">
                                                        {availMeta.label}
                                                    </div>
                                                )}
                                                <div className="space-y-1.5 p-2.5">
                                                    <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                                                        {att.filename}
                                                    </div>
                                                    {att.resolution_status === "ambiguous" && (
                                                        <Button
                                                            size="sm"
                                                            variant="secondary"
                                                            className="w-full"
                                                            onClick={() => setAmbiguousAtt(att)}
                                                        >
                                                            Match File ({att.candidate_matches.length})
                                                        </Button>
                                                    )}
                                                    {!isImage && canView && (
                                                        <Button
                                                            size="sm"
                                                            variant="secondary"
                                                            className="w-full"
                                                            onClick={() =>
                                                                setMediaTarget({
                                                                    kind: "pdf",
                                                                    attachmentId: att.id,
                                                                    title: att.title,
                                                                    attachment: att,
                                                                })
                                                            }
                                                        >
                                                            Open PDF
                                                        </Button>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* TAB 4: SERVICE & ACTIVITY HISTORY */}
                {activeTab === "history" && (
                    <div className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Service History ({detail.maintenance_entries.length})
                                </h2>
                                <p className="text-xs text-[var(--text-muted)]">
                                    Completed repairs, filter changes, and technician visits.
                                </p>
                            </div>
                            <Button size="sm" variant="primary" onClick={() => setServiceOpen(true)}>
                                <Wrench className="h-3.5 w-3.5" />
                                Log Service
                            </Button>
                        </div>

                        {detail.maintenance_entries.length === 0 && resolvedQuestions.length === 0 ? (
                            <EmptyState
                                title="No history logged yet"
                                description="Log a repair or tap Mark Done on a maintenance todo to start this device's timeline."
                                action={
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => setServiceOpen(true)}
                                    >
                                        Log First Entry
                                    </Button>
                                }
                            />
                        ) : (
                            <div className="relative space-y-2.5 pl-4 before:absolute before:top-2 before:bottom-2 before:left-1.5 before:w-px before:bg-[var(--border-subtle)]">
                                {detail.maintenance_entries.map((e) => (
                                    <div
                                        key={e.id}
                                        className="relative rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5"
                                    >
                                        <span
                                            aria-hidden="true"
                                            className="absolute top-4 -left-[13px] h-2 w-2 rounded-full bg-[var(--accent)] ring-4 ring-[var(--bg-surface)]"
                                        />
                                        <div className="flex flex-wrap items-start justify-between gap-2">
                                            <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                {e.work_performed}
                                            </span>
                                            <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)]">
                                                {formatShortDate(e.service_date) ??
                                                    e.service_date ??
                                                    "Undated"}
                                            </span>
                                        </div>
                                        {e.provider && (
                                            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                                                {e.provider}
                                            </div>
                                        )}
                                        {e.notes && (
                                            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                                                {e.notes}
                                            </p>
                                        )}
                                    </div>
                                ))}

                                {resolvedQuestions.map((q) => (
                                    <div
                                        key={q.id}
                                        className="relative rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/25 p-3.5"
                                    >
                                        <span
                                            aria-hidden="true"
                                            className="absolute top-4 -left-[13px] h-2 w-2 rounded-full bg-[var(--status-ok)] ring-4 ring-[var(--bg-surface)]"
                                        />
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <Badge tone="ok">Verified Finding</Badge>
                                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                {formatShortDate(q.resolved_at) ?? "Resolved"}
                                            </span>
                                        </div>
                                        <div className="mt-1.5 text-xs font-medium text-[var(--text-primary)]">
                                            {q.resolution_answer}
                                        </div>
                                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                            {q.question}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* TAB 5: AUTOMATIONS & LIVE DEVICE LINK */}
                {activeTab === "automations" && (
                    <HouseAssetAutomationsTab asset={asset} onRefreshAsset={refreshAll} />
                )}

                {/* Photo Lightbox Modal */}
                <HouseMediaViewerModal
                    target={mediaTarget?.kind === "photo" ? mediaTarget : null}
                    onClose={() => setMediaTarget(null)}
                />

                {/* Extracted Modals */}
                <HouseAssetModals
                    assetId={assetId}
                    asset={asset}
                    allAssets={allAssets}
                    editOpen={editOpen}
                    onEditOpenChange={setEditOpen}
                    specOpen={specOpen}
                    onSpecOpenChange={setSpecOpen}
                    serviceOpen={serviceOpen}
                    onServiceOpenChange={setServiceOpen}
                    taskOpen={taskOpen}
                    editingTask={editingTask}
                    onTaskOpenChange={(open) => {
                        setTaskOpen(open);
                        if (!open) setEditingTask(null);
                    }}
                    uploadOpen={uploadOpen}
                    defaultUploadRole={defaultUploadRole}
                    onUploadOpenChange={setUploadOpen}
                    relOpen={relOpen}
                    onRelOpenChange={setRelOpen}
                    ambiguousAtt={ambiguousAtt}
                    onCloseAmbiguousAtt={() => setAmbiguousAtt(null)}
                    resolvingQ={resolvingQ}
                    onCloseResolvingQ={() => setResolvingQ(null)}
                    onRefreshAll={refreshAll}
                />
            </div>
        </HousePdfSplitLayout>
    );
}
