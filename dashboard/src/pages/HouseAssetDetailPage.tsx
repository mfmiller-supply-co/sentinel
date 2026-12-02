import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Activity,
    AlertTriangle,
    BookOpen,
    Camera,
    CheckCircle2,
    ChevronRight,
    Edit3,
    ExternalLink,
    GitBranch,
    HelpCircle,
    Plus,
    Upload,
    Wrench,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type HouseAttachment,
    type HouseMaintenanceTask,
    type HouseVerificationQuestion,
} from "../api/client";
import {
    HouseMediaViewerModal,
    HousePdfSplitLayout,
    HouseSubNav,
    attachmentAvailabilityMeta,
    connectivityStatusMeta,
    equipmentStatusMeta,
    formatSpecValue,
    identificationStatusMeta,
    matchScopeMeta,
    verificationStatusMeta,
    type MediaPreviewTarget,
} from "../components/house/HouseShared";
import { MaintenanceTaskModal } from "../components/house/MaintenanceTaskModal";
import { MaintenanceTaskCard, formatShortDate } from "../components/house/UpcomingMaintenanceCard";
import {
    BackLink,
    Badge,
    Button,
    ModalDialog,
    Section,
    SegmentedControl,
    formatBytes,
} from "../components/ui";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";

export function HouseAssetDetailPage({ assetId }: { assetId: string }) {
    const queryClient = useQueryClient();
    const { data: detail, isLoading, error } = useQuery(sentinelQueries.houseAssetDetail(assetId));
    const { data: allAssets = [] } = useQuery(sentinelQueries.houseAssets(null));

    const [activeTab, setActiveTab] = useState<"overview" | "files" | "service" | "checklist">("overview");
    const [mediaTarget, setMediaTarget] = useState<MediaPreviewTarget | null>(null);
    const [editOpen, setEditOpen] = useState(false);
    const [specOpen, setSpecOpen] = useState(false);
    const [serviceOpen, setServiceOpen] = useState(false);
    const [taskOpen, setTaskOpen] = useState(false);
    const [editingTask, setEditingTask] = useState<HouseMaintenanceTask | null>(null);
    const [nowMs] = useState(() => Date.now());
    const [uploadOpen, setUploadOpen] = useState(false);
    const [relOpen, setRelOpen] = useState(false);
    const [resolvingQ, setResolvingQ] = useState<HouseVerificationQuestion | null>(null);
    const [ambiguousAtt, setAmbiguousAtt] = useState<HouseAttachment | null>(null);

    const [editName, setEditName] = useState("");
    const [editPurpose, setEditPurpose] = useState("");
    const [editLocation, setEditLocation] = useState("");
    const [editMfg, setEditMfg] = useState("");
    const [editModel, setEditModel] = useState("");
    const [editCandidate, setEditCandidate] = useState("");
    const [editSerial, setEditSerial] = useState("");
    const [editInstallDate, setEditInstallDate] = useState("");
    const [editEquipStatus, setEditEquipStatus] = useState("needs_verification");
    const [editIdentStatus, setEditIdentStatus] = useState("unknown");

    const [specKey, setSpecKey] = useState("");
    const [specVal, setSpecVal] = useState("");
    const [specUnit, setSpecUnit] = useState("");
    const [specStatus, setSpecStatus] = useState("observed");
    const [specSource, setSpecSource] = useState("");

    const [svcDate, setSvcDate] = useState("");
    const [svcWork, setSvcWork] = useState("");
    const [svcProvider, setSvcProvider] = useState("");
    const [svcNotes, setSvcNotes] = useState("");

    const [uploadFiles, setUploadFiles] = useState<File[]>([]);
    const [uploadTitle, setUploadTitle] = useState("");
    const [uploadRole, setUploadRole] = useState("auto");
    const [uploadDesc, setUploadDesc] = useState("");
    const [uploadError, setUploadError] = useState<string | null>(null);

    const [relType, setRelType] = useState("serves");
    const [relTargetId, setRelTargetId] = useState("");
    const [relVerif, setRelVerif] = useState("tentative");
    const [relEvidence, setRelEvidence] = useState("");
    const [relNotes, setRelNotes] = useState("");

    const [qAnswer, setQAnswer] = useState("");
    const [qEvidence, setQEvidence] = useState("");

    const refreshAll = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["house-asset", assetId] }),
            queryClient.invalidateQueries({ queryKey: ["house-assets"] }),
            queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
            queryClient.invalidateQueries({ queryKey: ["house-questions"] }),
            queryClient.invalidateQueries({ queryKey: ["house-relationships"] }),
            queryClient.invalidateQueries({ queryKey: ["house-documents"] }),
        ]);
    };

    const updateAssetMutation = useMutation({
        mutationFn: async () =>
            api.houseUpdateAsset(assetId, {
                name: editName.trim() || null,
                purpose: editPurpose.trim() || null,
                location_text: editLocation.trim() || null,
                manufacturer: editMfg.trim() || null,
                model: editModel.trim() || null,
                candidate_model: editCandidate.trim() || null,
                serial: editSerial.trim() || null,
                install_date: editInstallDate.trim() || null,
                equipment_status: editEquipStatus,
                identification_status: editIdentStatus,
            }),
        onSuccess: async () => {
            setEditOpen(false);
            await refreshAll();
        },
    });

    const clearConflictsMutation = useMutation({
        mutationFn: async () => api.houseUpdateAsset(assetId, { clear_conflicts: true }),
        onSuccess: refreshAll,
    });

    const upsertSpecMutation = useMutation({
        mutationFn: async () => {
            let parsedVal: unknown = specVal.trim();
            if (parsedVal === "" || parsedVal === "null") {
                parsedVal = null;
            } else if (!Number.isNaN(Number(parsedVal))) {
                parsedVal = Number(parsedVal);
            }
            return api.houseUpsertAssetSpec(assetId, {
                spec_key: specKey.trim(),
                value: parsedVal,
                unit: specUnit.trim() || null,
                evidence_status: specStatus,
                source_ref: specSource.trim() || null,
            });
        },
        onSuccess: async () => {
            setSpecOpen(false);
            setSpecKey("");
            setSpecVal("");
            setSpecUnit("");
            setSpecSource("");
            await refreshAll();
        },
    });

    const createServiceMutation = useMutation({
        mutationFn: async () =>
            api.houseCreateMaintenanceEntry({
                asset_id: assetId,
                service_date: svcDate.trim() || null,
                work_performed: svcWork.trim(),
                provider: svcProvider.trim() || null,
                notes: svcNotes.trim() || null,
            }),
        onSuccess: async () => {
            setServiceOpen(false);
            setSvcDate("");
            setSvcWork("");
            setSvcProvider("");
            setSvcNotes("");
            await refreshAll();
        },
    });

    const completeTaskMutation = useMutation({
        mutationFn: (task: HouseMaintenanceTask) =>
            api.houseCompleteMaintenanceTask(task.id).then((res) => ({ res, title: task.title })),
        onSuccess: async ({ res, title }) => {
            hapticTap();
            const nextDate = formatShortDate(res.task.next_due_at);
            toast.ok(nextDate ? `Logged "${title}" · next due ${nextDate}` : `Marked "${title}" complete`);
            await Promise.all([
                refreshAll(),
                queryClient.invalidateQueries({ queryKey: ["house-maintenance-tasks"] }),
                queryClient.invalidateQueries({ queryKey: ["house-maintenance-entries"] }),
            ]);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not complete maintenance task");
        },
    });

    const uploadMutation = useMutation({
        mutationFn: async () => {
            if (uploadFiles.length === 0) throw new Error("Choose one or more photos or PDFs first");
            setUploadError(null);
            for (const file of uploadFiles) {
                const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
                const resolvedRole =
                    uploadRole === "auto" ? (isPdf ? "manual_pdf" : "photo_evidence") : uploadRole;
                const form = new FormData();
                form.append("file", file);
                form.append("asset_id", assetId);
                form.append("role", resolvedRole);
                if (uploadFiles.length === 1 && uploadTitle.trim()) {
                    form.append("title", uploadTitle.trim());
                }
                if (uploadDesc.trim()) form.append("description", uploadDesc.trim());
                await api.houseUploadAttachment(form);
            }
        },
        onSuccess: async () => {
            setUploadOpen(false);
            setUploadFiles([]);
            setUploadTitle("");
            setUploadDesc("");
            setUploadRole("auto");
            setUploadError(null);
            await refreshAll();
        },
        onError: (err: Error) => {
            setUploadError(err.message);
        },
    });

    const resolveAttachmentMutation = useMutation({
        mutationFn: async (input: {
            attachmentId: string;
            storage_root_id: string;
            root_relative_path: string;
        }) =>
            api.houseResolveAttachment(input.attachmentId, {
                storage_root_id: input.storage_root_id,
                root_relative_path: input.root_relative_path,
            }),
        onSuccess: async () => {
            setAmbiguousAtt(null);
            await refreshAll();
        },
    });

    const createRelMutation = useMutation({
        mutationFn: async () =>
            api.houseUpsertRelationship({
                source_kind: "asset",
                source_id: assetId,
                target_kind: "asset",
                target_id: relTargetId,
                relationship_type: relType,
                verification_status: relVerif,
                evidence_ref: relEvidence.trim() || null,
                notes: relNotes.trim() || null,
            }),
        onSuccess: async () => {
            setRelOpen(false);
            setRelTargetId("");
            setRelEvidence("");
            setRelNotes("");
            await refreshAll();
        },
    });

    const resolveQMutation = useMutation({
        mutationFn: async () => {
            if (!resolvingQ) return;
            return api.houseResolveQuestion(resolvingQ.id, {
                status: "resolved",
                resolution_answer: qAnswer.trim() || null,
                resolution_evidence_ref: qEvidence.trim() || null,
            });
        },
        onSuccess: async () => {
            setResolvingQ(null);
            setQAnswer("");
            setQEvidence("");
            await refreshAll();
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

    const openEditModal = () => {
        if (!detail) return;
        const a = detail.asset;
        setEditName(a.name);
        setEditPurpose(a.purpose ?? "");
        setEditLocation(a.location_text ?? "");
        setEditMfg(a.manufacturer ?? "");
        setEditModel(a.model ?? "");
        setEditCandidate(a.candidate_model ?? "");
        setEditSerial(a.serial ?? "");
        setEditInstallDate(a.install_date ?? "");
        setEditEquipStatus(a.equipment_status);
        setEditIdentStatus(a.identification_status);
        setEditOpen(true);
    };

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
            <div className="py-12 text-center text-[14.5px] text-[var(--text-muted)] sm:text-xs">
                Loading component record…
            </div>
        );
    }
    if (error || !detail) {
        return (
            <div className="space-y-4">
                <HouseSubNav />
                <div className="rounded-xl border border-[var(--status-err)]/40 bg-[var(--status-err-bg)] p-4 text-[14px] text-[var(--status-err)] sm:text-xs">
                    Could not load house asset "{assetId}".{" "}
                    <Link to="/house" className="underline">
                        Return to House overview
                    </Link>
                </div>
            </div>
        );
    }

    const { asset, system } = detail;
    const eqMeta = equipmentStatusMeta(asset.equipment_status);
    const idMeta = identificationStatusMeta(asset.identification_status);
    const connMeta = connectivityStatusMeta(asset.connectivity_status);
    const assetNameMap = new Map(allAssets.map((a) => [a.id, a.name]));

    return (
        <HousePdfSplitLayout
            pdfTarget={mediaTarget?.kind === "pdf" ? mediaTarget : null}
            onClosePdf={() => setMediaTarget(null)}
        >
            <div className="space-y-4 sm:space-y-5">
                {/* Crisp Back Pill + System Trail */}
                <div className="flex items-center justify-between gap-2">
                    <BackLink to="/house" label="House" trail={system.name} />
                </div>

                {/* Hero Header */}
                <div className="space-y-3">
                    <div>
                        <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-[var(--text-primary)]">
                            {asset.name}
                        </h1>
                        <p className="mt-1 text-[14.5px] leading-relaxed text-[var(--text-secondary)] sm:text-[13px]">
                            {asset.purpose ??
                                `${system.name} component${asset.location_text ? ` • ${asset.location_text}` : ""}`}
                        </p>
                    </div>

                    {/* Calm, Relevant Status Pills */}
                    <div className="flex flex-wrap items-center gap-1.5">
                        {asset.equipment_status !== "needs_verification" ? (
                            <Badge tone={eqMeta.tone}>{eqMeta.label}</Badge>
                        ) : (
                            <Badge tone="neutral">Needs label/serial</Badge>
                        )}
                        {asset.identification_status !== "unknown" && (
                            <Badge tone={idMeta.tone}>{idMeta.label}</Badge>
                        )}
                        {asset.connectivity_status !== "not_connected" && (
                            <Badge tone={connMeta.tone}>{connMeta.label}</Badge>
                        )}
                    </div>

                    {/* Clean 3-button iOS Quick Action Bar on mobile, compact row on desktop */}
                    <div className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap">
                        <Button
                            variant="primary"
                            size="sm"
                            className="w-full sm:w-auto"
                            onClick={openEditModal}
                        >
                            <Edit3 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            <span>Edit</span>
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            className="w-full sm:w-auto"
                            onClick={() => setUploadOpen(true)}
                        >
                            <Upload className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            <span>Add File</span>
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            className="w-full sm:w-auto"
                            onClick={() => setServiceOpen(true)}
                        >
                            <Wrench className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            <span>Service</span>
                        </Button>
                    </div>

                    {/* Clean 4-Tab Sliding Bar */}
                    <div className="no-scrollbar overflow-x-auto pb-0.5">
                        <SegmentedControl<"overview" | "files" | "service" | "checklist">
                            value={activeTab}
                            onChange={setActiveTab}
                            size="md"
                            tone="surface"
                            ariaLabel="Equipment detail tabs"
                            options={[
                                { value: "overview", label: "Overview" },
                                {
                                    value: "files",
                                    label: `Files (${detail.attachments.length + detail.documents.length})`,
                                },
                                {
                                    value: "service",
                                    label: `Service (${detail.maintenance_entries.length + detail.maintenance_tasks.length})`,
                                },
                                {
                                    value: "checklist",
                                    label: `Checklist (${detail.questions.filter((q) => q.status === "open").length})`,
                                },
                            ]}
                        />
                    </div>
                </div>

                {/* Import Conflict Banner */}
                {asset.import_conflicts.length > 0 && (
                    <div className="rounded-xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] p-4 text-[14px] text-[var(--status-warn)] sm:rounded-[var(--radius-md)] sm:text-xs">
                        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                            <div className="flex items-center gap-2 font-semibold">
                                <AlertTriangle className="h-4 w-4 shrink-0" />
                                <span>
                                    {asset.import_conflicts.length} import conflict(s) — local edits preserved
                                </span>
                            </div>
                            <Button
                                size="sm"
                                variant="secondary"
                                className="w-full sm:w-auto"
                                disabled={clearConflictsMutation.isPending}
                                onClick={() => clearConflictsMutation.mutate()}
                            >
                                Keep Local & Clear
                            </Button>
                        </div>
                        <div className="mt-2.5 space-y-1.5">
                            {asset.import_conflicts.map((c, idx) => (
                                <div
                                    key={`${c.field}-${idx}`}
                                    className="break-words rounded bg-[var(--bg-surface)]/80 px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] sm:text-[11px]"
                                >
                                    <strong>{c.field}</strong>: kept{" "}
                                    <span>{JSON.stringify(c.current_value)}</span> vs rev {c.revision}{" "}
                                    <span>{JSON.stringify(c.incoming_value)}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {activeTab === "overview" && (
                    <>
                        {/* Core Details */}
                        <Section title="Equipment Details">
                            <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
                                <div className="rounded-xl bg-[var(--bg-subtle)]/40 p-3">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Brand
                                    </div>
                                    <div className="mt-1 text-[14px] font-medium text-[var(--text-primary)]">
                                        {asset.manufacturer ?? "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-[var(--bg-subtle)]/40 p-3">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Model
                                    </div>
                                    <div className="mt-1 font-mono text-[14px] font-medium text-[var(--text-primary)]">
                                        {asset.model ?? asset.candidate_model ?? "—"}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-[var(--bg-subtle)]/40 p-3">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Location &amp; Serial
                                    </div>
                                    <div className="mt-1 truncate text-[13.5px] text-[var(--text-primary)]">
                                        {asset.location_text ?? "—"}
                                    </div>
                                    {asset.serial && (
                                        <div className="mt-0.5 font-mono text-[11.5px] text-[var(--text-muted)]">
                                            S/N {asset.serial}
                                        </div>
                                    )}
                                </div>
                                <div className="rounded-xl bg-[var(--bg-subtle)]/40 p-3">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Install Date
                                    </div>
                                    <div className="mt-1 font-mono text-[14px] text-[var(--text-primary)]">
                                        {asset.install_date ?? "—"}
                                    </div>
                                </div>
                            </div>

                            {asset.sentinel_notes.length > 0 && (
                                <div className="mt-4 border-t border-[var(--border-subtle)] pt-3 text-xs">
                                    <div className="mb-1.5 font-semibold text-[var(--text-primary)]">
                                        Notes
                                    </div>
                                    <ul className="list-disc space-y-1 pl-5 text-[var(--text-secondary)]">
                                        {asset.sentinel_notes.map((n, i) => (
                                            <li key={i}>{n}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </Section>

                        {/* Specifications */}
                        <Section
                            title={`Specifications (${detail.specifications.length})`}
                            actions={
                                <Button size="sm" variant="secondary" onClick={() => setSpecOpen(true)}>
                                    <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                    Add Spec
                                </Button>
                            }
                        >
                            {detail.specifications.length === 0 ? (
                                <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                    No specifications recorded yet.
                                </p>
                            ) : (
                                <>
                                    {/* Mobile stacked key-value cards — ZERO horizontal scroll! */}
                                    <div className="space-y-2.5 md:hidden">
                                        {detail.specifications.map((sp) => (
                                            <div
                                                key={sp.id}
                                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5"
                                            >
                                                <div className="flex items-start justify-between gap-2">
                                                    <span className="font-mono text-[13px] text-[var(--text-muted)]">
                                                        {sp.spec_key}
                                                    </span>
                                                    <Badge
                                                        tone={
                                                            sp.evidence_status === "observed" ||
                                                            sp.evidence_status === "verified"
                                                                ? "info"
                                                                : sp.evidence_status === "unknown"
                                                                  ? "neutral"
                                                                  : "warn"
                                                        }
                                                    >
                                                        {sp.evidence_status}
                                                    </Badge>
                                                </div>
                                                <div className="mt-1 font-mono text-[16px] font-semibold text-[var(--text-primary)]">
                                                    {formatSpecValue(sp.value, sp.unit)}
                                                </div>
                                                <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
                                                    {sp.source_ref ? (
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                handleSourceClick(sp.source_ref ?? "")
                                                            }
                                                            className="cursor-pointer rounded-md bg-[var(--accent-soft)] px-2.5 py-1 font-mono text-[12.5px] font-medium text-[var(--accent)] active:scale-95"
                                                        >
                                                            Source: {sp.source_ref}
                                                        </button>
                                                    ) : (
                                                        <span className="text-[var(--text-muted)]">
                                                            Provenance: {sp.provenance_kind}
                                                        </span>
                                                    )}
                                                    {sp.user_modified && <Badge tone="accent">Edited</Badge>}
                                                </div>
                                            </div>
                                        ))}
                                    </div>

                                    {/* Desktop table */}
                                    <div className="hidden overflow-x-auto md:block">
                                        <table className="w-full border-collapse text-left text-xs">
                                            <thead>
                                                <tr className="border-b border-[var(--border-subtle)] text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                                                    <th className="px-3 py-2">Specification</th>
                                                    <th className="px-3 py-2">Value</th>
                                                    <th className="px-3 py-2">Evidence Status</th>
                                                    <th className="px-3 py-2">Source / Provenance</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-[var(--border-subtle)]">
                                                {detail.specifications.map((sp) => (
                                                    <tr key={sp.id}>
                                                        <td className="px-3 py-2.5 font-mono text-[var(--text-primary)]">
                                                            {sp.spec_key}
                                                        </td>
                                                        <td className="px-3 py-2.5 font-mono font-semibold text-[var(--text-primary)]">
                                                            {formatSpecValue(sp.value, sp.unit)}
                                                        </td>
                                                        <td className="px-3 py-2.5">
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                <Badge
                                                                    tone={
                                                                        sp.evidence_status === "observed" ||
                                                                        sp.evidence_status === "verified"
                                                                            ? "info"
                                                                            : sp.evidence_status === "unknown"
                                                                              ? "neutral"
                                                                              : "warn"
                                                                    }
                                                                >
                                                                    {sp.evidence_status}
                                                                </Badge>
                                                                {sp.user_modified && (
                                                                    <Badge tone="accent">Edited</Badge>
                                                                )}
                                                            </div>
                                                        </td>
                                                        <td className="px-3 py-2.5 text-[var(--text-secondary)]">
                                                            {sp.source_ref ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        handleSourceClick(sp.source_ref ?? "")
                                                                    }
                                                                    className="cursor-pointer font-mono text-[var(--accent)] hover:underline"
                                                                >
                                                                    {sp.source_ref}
                                                                </button>
                                                            ) : (
                                                                <span className="text-[var(--text-muted)]">
                                                                    {sp.provenance_kind}
                                                                </span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </>
                            )}
                        </Section>

                        {/* Circuits in Panel */}
                        {detail.circuits_in_panel.length > 0 && (
                            <Section
                                title={`Panel Circuits (${detail.circuits_in_panel.length})`}
                                actions={
                                    <Link
                                        to="/house/electrical"
                                        className="text-xs font-medium text-[var(--accent)] hover:underline"
                                    >
                                        Open interactive breaker panel →
                                    </Link>
                                }
                            >
                                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                    {detail.circuits_in_panel.map((c) => (
                                        <div
                                            key={c.id}
                                            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5"
                                        >
                                            <div className="min-w-0">
                                                <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                                                    {c.positions.join("–")}
                                                </span>{" "}
                                                <span className="truncate text-xs text-[var(--text-secondary)]">
                                                    {c.label_verbatim}
                                                </span>
                                            </div>
                                            <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                                                {c.pole_count}P {c.amperes ? `${c.amperes}A` : ""}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </Section>
                        )}
                    </>
                )}

                {/* Photos & Manuals Tab */}
                {activeTab === "files" && (
                    <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
                        <Section
                            title={`Photos & Files (${detail.attachments.length})`}
                            actions={
                                <Button size="sm" variant="secondary" onClick={() => setUploadOpen(true)}>
                                    <Camera className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                    Upload
                                </Button>
                            }
                        >
                            {detail.attachments.length === 0 ? (
                                <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                    No photos or attachments linked yet.
                                </p>
                            ) : (
                                <div className="grid grid-cols-2 gap-3">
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
                                                className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 sm:rounded-[var(--radius-sm)] sm:bg-[var(--bg-surface)]"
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
                                                        className="block aspect-square w-full cursor-pointer overflow-hidden bg-black/25 sm:aspect-[4/3]"
                                                    >
                                                        <img
                                                            src={`/api/v1/house/attachments/${encodeURIComponent(att.id)}/thumbnail`}
                                                            alt={att.title}
                                                            loading="lazy"
                                                            className="h-full w-full object-cover transition-transform duration-200 active:scale-95 hover:scale-105"
                                                        />
                                                    </button>
                                                ) : (
                                                    <div className="flex aspect-[4/3] items-center justify-center bg-[var(--bg-subtle)] px-2 text-center text-[13px] text-[var(--text-muted)] sm:text-xs">
                                                        {availMeta.label}
                                                    </div>
                                                )}
                                                <div className="space-y-1.5 p-2.5">
                                                    <div className="truncate text-[13.5px] font-medium text-[var(--text-primary)] sm:text-xs">
                                                        {att.filename}
                                                    </div>
                                                    <div className="flex flex-wrap items-center gap-1">
                                                        <Badge tone={availMeta.tone}>{availMeta.label}</Badge>
                                                    </div>
                                                    {att.resolution_status === "ambiguous" && (
                                                        <Button
                                                            size="sm"
                                                            variant="secondary"
                                                            className="w-full"
                                                            onClick={() => setAmbiguousAtt(att)}
                                                        >
                                                            Resolve ({att.candidate_matches.length})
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
                        </Section>

                        <Section
                            title={`Manuals & References (${detail.documents.length})`}
                            subtitle="Archived PDFs are full-text indexed automatically."
                            actions={
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                        setUploadRole("manual_pdf");
                                        setUploadOpen(true);
                                    }}
                                >
                                    <Upload className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                    Add PDF
                                </Button>
                            }
                        >
                            {detail.documents.length === 0 ? (
                                <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                    No manuals linked to this asset.
                                </p>
                            ) : (
                                <div className="space-y-3">
                                    {detail.documents.map((doc) => {
                                        const scopeMeta = matchScopeMeta(doc.match_scope);
                                        const isViewing =
                                            mediaTarget?.kind === "pdf" &&
                                            Boolean(doc.attachment_id) &&
                                            mediaTarget.attachmentId === doc.attachment_id;
                                        return (
                                            <div
                                                key={doc.id}
                                                className={`space-y-2.5 rounded-xl border p-3.5 transition sm:rounded-[var(--radius-sm)] sm:p-3 ${
                                                    isViewing
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/30 ring-1 ring-[var(--accent)]/40"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 sm:bg-[var(--bg-surface)]"
                                                }`}
                                            >
                                                <div className="text-[15px] font-semibold leading-snug text-[var(--text-primary)] sm:text-xs">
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
                                                    {doc.archived_revision && (
                                                        <Badge tone="neutral">
                                                            Rev {doc.archived_revision}
                                                        </Badge>
                                                    )}
                                                    {doc.revision_match_to_owner_paperwork === false && (
                                                        <Badge tone="warn">
                                                            Paperwork Rev {doc.owner_paperwork_revision}{" "}
                                                            differs
                                                        </Badge>
                                                    )}
                                                </div>

                                                {doc.applicability && (
                                                    <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)] sm:text-xs">
                                                        {doc.applicability}
                                                    </p>
                                                )}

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
                                                        <BookOpen className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                                        Open PDF
                                                        {doc.page_count ? ` (${doc.page_count} pages)` : ""}
                                                    </Button>
                                                ) : doc.url ? (
                                                    <a
                                                        href={doc.url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[14px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] sm:min-h-0 sm:h-8 sm:w-auto sm:text-xs"
                                                    >
                                                        <span>Open External Reference</span>
                                                        <ExternalLink className="h-3.5 w-3.5" />
                                                    </a>
                                                ) : null}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </Section>
                    </div>
                )}

                {/* Relationships + Live Telemetry */}
                {activeTab === "overview" && (
                    <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
                        <Section
                            title={`Connected Equipment (${detail.relationships.length})`}
                            actions={
                                <Button size="sm" variant="secondary" onClick={() => setRelOpen(true)}>
                                    <GitBranch className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                    Add
                                </Button>
                            }
                        >
                            {detail.relationships.length === 0 ? (
                                <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                    No system relationships mapped yet.
                                </p>
                            ) : (
                                <div className="space-y-2.5">
                                    {detail.relationships.map((r) => {
                                        const outgoing = r.source_id === assetId;
                                        const peerId = outgoing ? r.target_id : r.source_id;
                                        const peerName = assetNameMap.get(peerId) ?? peerId;
                                        const vMeta = verificationStatusMeta(r.verification_status);
                                        return (
                                            <Link
                                                key={r.id}
                                                to="/house/assets/$assetId"
                                                params={{ assetId: peerId }}
                                                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5 active:scale-[0.99] hover:border-[var(--accent)] sm:rounded-[var(--radius-sm)] sm:bg-[var(--bg-surface)] sm:p-3"
                                            >
                                                <div className="min-w-0 space-y-1.5">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <Badge tone="accent">
                                                            {outgoing
                                                                ? r.relationship_type.replaceAll("_", " ")
                                                                : `${r.relationship_type.replaceAll("_", " ")} (in)`}
                                                        </Badge>
                                                        <Badge tone={vMeta.tone}>{vMeta.label}</Badge>
                                                    </div>
                                                    <div className="text-[15px] font-semibold text-[var(--text-primary)] sm:text-xs">
                                                        {peerName}
                                                    </div>
                                                    {r.notes && (
                                                        <p className="text-[13.5px] leading-snug text-[var(--text-secondary)] sm:text-[11px]">
                                                            {r.notes}
                                                        </p>
                                                    )}
                                                </div>
                                                <ChevronRight className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />
                                            </Link>
                                        );
                                    })}
                                </div>
                            )}
                        </Section>

                        <Section
                            title="Live Telemetry (Read-Only)"
                            subtitle="Autonomous house controls remain strictly external."
                        >
                            {detail.observations.length === 0 ? (
                                <div className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-4 sm:rounded-[var(--radius-sm)]">
                                    <Activity className="mt-0.5 h-5 w-5 shrink-0 text-[var(--text-muted)] sm:h-4 sm:w-4" />
                                    <div>
                                        <div className="text-[15px] font-semibold text-[var(--text-primary)] sm:text-xs">
                                            Not connected
                                        </div>
                                        <p className="mt-1 text-[13.5px] leading-relaxed text-[var(--text-muted)] sm:text-xs">
                                            No live telemetry integration is linked to this asset. Live
                                            observations stay strictly separate from nameplate specifications
                                            and historical notes.
                                        </p>
                                    </div>
                                </div>
                            ) : (
                                <div className="space-y-2">
                                    {detail.observations.map((obs) => (
                                        <div
                                            key={obs.id}
                                            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5"
                                        >
                                            <div>
                                                <div className="font-mono text-[14.5px] font-medium text-[var(--text-primary)] sm:text-xs">
                                                    {obs.metric}: {formatSpecValue(obs.value, obs.unit)}
                                                </div>
                                                <div className="text-[12.5px] text-[var(--text-muted)] sm:text-[11px]">
                                                    {obs.source} •{" "}
                                                    {new Date(obs.observed_at).toLocaleString()}
                                                </div>
                                            </div>
                                            <Badge tone={obs.stale ? "warn" : "info"}>
                                                {obs.stale ? "Stale" : obs.quality}
                                            </Badge>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </Section>
                    </div>
                )}

                {/* Checklist Tab */}
                {activeTab === "checklist" && (
                    <Section title={`Checklist (${detail.questions.length})`}>
                        {detail.questions.length === 0 ? (
                            <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                No open checklist items for this equipment.
                            </p>
                        ) : (
                            <div className="space-y-2.5">
                                {detail.questions.map((q) => (
                                    <div
                                        key={q.id}
                                        className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5 sm:flex-row sm:items-start sm:justify-between sm:bg-[var(--bg-surface)] sm:p-3"
                                    >
                                        <div className="flex items-start gap-2.5">
                                            <HelpCircle
                                                className={`mt-0.5 h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5 ${
                                                    q.status === "resolved"
                                                        ? "text-[var(--status-ok)]"
                                                        : "text-[var(--accent)]"
                                                }`}
                                            />
                                            <span className="text-[14px] leading-relaxed text-[var(--text-primary)] sm:text-xs">
                                                {q.question}
                                            </span>
                                        </div>
                                        {q.status !== "resolved" ? (
                                            <div className="flex shrink-0 items-center gap-1.5">
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    onClick={() => {
                                                        setResolvingQ(q);
                                                        setQAnswer("");
                                                        setQEvidence("");
                                                    }}
                                                >
                                                    Mark Done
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
                                        ) : (
                                            <div className="rounded-lg bg-[var(--bg-subtle)] p-2.5 text-xs text-[var(--text-secondary)]">
                                                <Badge tone="ok" className="mb-1">
                                                    Done
                                                </Badge>
                                                <div>{q.resolution_answer}</div>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </Section>
                )}

                {/* Service & Tasks Tab */}
                {activeTab === "service" && (
                    <Section
                        title="Service History & Recurring Tasks"
                        subtitle="Mark recurring tasks done to log history and roll the next due date forward, or tap Edit to change schedule & steps."
                        actions={
                            <div className="flex gap-1.5">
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
                                <Button size="sm" variant="secondary" onClick={() => setServiceOpen(true)}>
                                    <Wrench className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                    Log Service
                                </Button>
                            </div>
                        }
                    >
                        <div className="space-y-4">
                            <div className="space-y-2.5">
                                <div className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Recurring Service Tasks ({detail.maintenance_tasks.length})
                                </div>
                                {detail.maintenance_tasks.length === 0 ? (
                                    <p className="text-[13.5px] text-[var(--text-muted)] sm:text-xs">
                                        No recurring maintenance tasks scheduled for this equipment yet.
                                    </p>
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

                            <div className="space-y-2">
                                <div className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Service Log ({detail.maintenance_entries.length})
                                </div>
                                {detail.maintenance_entries.length === 0 ? (
                                    <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                                        No service history logged yet.
                                    </p>
                                ) : (
                                    detail.maintenance_entries.map((e) => (
                                        <div
                                            key={e.id}
                                            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-[14.5px] font-medium text-[var(--text-primary)] sm:text-xs">
                                                    {e.work_performed}
                                                </span>
                                                <span className="shrink-0 font-mono text-[12.5px] text-[var(--text-muted)] sm:text-[11px]">
                                                    {e.service_date ?? "Date unknown"}
                                                </span>
                                            </div>
                                            {e.provider && (
                                                <div className="mt-0.5 text-[13px] text-[var(--text-muted)] sm:text-[11px]">
                                                    Provider: {e.provider}
                                                </div>
                                            )}
                                            {e.notes && (
                                                <p className="mt-1 text-[13.5px] text-[var(--text-secondary)] sm:text-xs">
                                                    {e.notes}
                                                </p>
                                            )}
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </Section>
                )}

                {/* Photo Lightbox Modal (PDFs open in the right split column on desktop) */}
                <HouseMediaViewerModal
                    target={mediaTarget?.kind === "photo" ? mediaTarget : null}
                    onClose={() => setMediaTarget(null)}
                />

                <ModalDialog
                    open={editOpen}
                    onOpenChange={setEditOpen}
                    title="Edit Equipment Record"
                    description="User edits are preserved across future imports."
                    size="lg"
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setEditOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={updateAssetMutation.isPending}
                                onClick={() => updateAssetMutation.mutate()}
                            >
                                Save Changes
                            </Button>
                        </>
                    }
                >
                    <div className="grid gap-3.5 text-[14px] sm:grid-cols-2 sm:text-xs">
                        <label className="block space-y-1 sm:col-span-2">
                            <span className="font-medium">Component Name</span>
                            <input
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1 sm:col-span-2">
                            <span className="font-medium">Purpose</span>
                            <input
                                type="text"
                                value={editPurpose}
                                onChange={(e) => setEditPurpose(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Manufacturer</span>
                            <input
                                type="text"
                                value={editMfg}
                                onChange={(e) => setEditMfg(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Confirmed Installed Model</span>
                            <input
                                type="text"
                                value={editModel}
                                onChange={(e) => setEditModel(e.target.value)}
                                placeholder="Leave blank if unverified"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Candidate Family / Model</span>
                            <input
                                type="text"
                                value={editCandidate}
                                onChange={(e) => setEditCandidate(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Serial Number</span>
                            <input
                                type="text"
                                value={editSerial}
                                onChange={(e) => setEditSerial(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Location</span>
                            <input
                                type="text"
                                value={editLocation}
                                onChange={(e) => setEditLocation(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Confirmed Install Date</span>
                            <input
                                type="text"
                                value={editInstallDate}
                                onChange={(e) => setEditInstallDate(e.target.value)}
                                placeholder="YYYY-MM-DD (blank if unknown)"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Equipment Status</span>
                            <select
                                value={editEquipStatus}
                                onChange={(e) => setEditEquipStatus(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="needs_verification">Needs Verification</option>
                                <option value="documented">Documented</option>
                                <option value="in_service">In Service</option>
                                <option value="out_of_service">Out of Service</option>
                            </select>
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Identification Evidence</span>
                            <select
                                value={editIdentStatus}
                                onChange={(e) => setEditIdentStatus(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="unknown">Unknown</option>
                                <option value="tentative">Tentative</option>
                                <option value="label_reported">Label Reported</option>
                                <option value="user_reported">User Reported</option>
                                <option value="observed">Observed</option>
                            </select>
                        </label>
                    </div>
                </ModalDialog>

                <ModalDialog
                    open={specOpen}
                    onOpenChange={setSpecOpen}
                    title="Add or Update Specification"
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setSpecOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={!specKey.trim() || upsertSpecMutation.isPending}
                                onClick={() => upsertSpecMutation.mutate()}
                            >
                                Save Specification
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-3 text-[14px] sm:text-xs">
                        <label className="block space-y-1">
                            <span className="font-medium">Specification Key</span>
                            <input
                                type="text"
                                value={specKey}
                                onChange={(e) => setSpecKey(e.target.value)}
                                placeholder="e.g. bus_rating_amps, aux_heat_kw"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block space-y-1">
                                <span className="font-medium">Value (blank for Unknown)</span>
                                <input
                                    type="text"
                                    value={specVal}
                                    onChange={(e) => setSpecVal(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                            <label className="block space-y-1">
                                <span className="font-medium">Unit</span>
                                <input
                                    type="text"
                                    value={specUnit}
                                    onChange={(e) => setSpecUnit(e.target.value)}
                                    placeholder="kW, A, V, gal, psi"
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block space-y-1">
                                <span className="font-medium">Evidence Status</span>
                                <select
                                    value={specStatus}
                                    onChange={(e) => setSpecStatus(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                >
                                    <option value="observed">Observed</option>
                                    <option value="user_reported">User Reported</option>
                                    <option value="label_reported">Label Reported</option>
                                    <option value="unknown">Unknown</option>
                                </select>
                            </label>
                            <label className="block space-y-1">
                                <span className="font-medium">Source Citation</span>
                                <input
                                    type="text"
                                    value={specSource}
                                    onChange={(e) => setSpecSource(e.target.value)}
                                    placeholder="e.g. IMG_6650.jpeg"
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                        </div>
                    </div>
                </ModalDialog>

                <ModalDialog
                    open={serviceOpen}
                    onOpenChange={setServiceOpen}
                    title="Record Service History"
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setServiceOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={!svcWork.trim() || createServiceMutation.isPending}
                                onClick={() => createServiceMutation.mutate()}
                            >
                                Save Entry
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-3 text-[14px] sm:text-xs">
                        <label className="block space-y-1">
                            <span className="font-medium">Work Performed</span>
                            <input
                                type="text"
                                value={svcWork}
                                onChange={(e) => setSvcWork(e.target.value)}
                                placeholder="e.g. Flushed tank and checked anode rod"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block space-y-1">
                                <span className="font-medium">Service Date (blank if unknown)</span>
                                <input
                                    type="date"
                                    value={svcDate}
                                    onChange={(e) => setSvcDate(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                            <label className="block space-y-1">
                                <span className="font-medium">Provider / Technician</span>
                                <input
                                    type="text"
                                    value={svcProvider}
                                    onChange={(e) => setSvcProvider(e.target.value)}
                                    placeholder="DIY or contractor name"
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
                    lockedAssetId={assetId}
                />

                <ModalDialog
                    open={uploadOpen}
                    onOpenChange={setUploadOpen}
                    title="Add Photos, PDFs, or Receipts"
                    description="Pick one or multiple photos or PDF manuals. PDFs are automatically indexed for full-text search; read-only NAS originals are never touched."
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setUploadOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={uploadFiles.length === 0 || uploadMutation.isPending}
                                onClick={() => uploadMutation.mutate()}
                            >
                                <Upload className="h-4 w-4" />
                                {uploadMutation.isPending
                                    ? `Uploading ${uploadFiles.length} file${uploadFiles.length === 1 ? "" : "s"}…`
                                    : `Upload${uploadFiles.length > 0 ? ` (${uploadFiles.length})` : ""}`}
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-3.5 text-[14px] sm:text-xs">
                        {uploadError && (
                            <div className="rounded-lg border border-[var(--status-err)]/40 bg-[var(--status-err-bg)] p-3 text-[13px] text-[var(--status-err)]">
                                {uploadError}
                            </div>
                        )}
                        <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/45 px-4 py-6 text-center transition-colors hover:border-[var(--accent)]">
                            <Upload className="h-7 w-7 text-[var(--accent)]" />
                            <span className="mt-2 text-[15px] font-semibold text-[var(--text-primary)] sm:text-sm">
                                {uploadFiles.length > 0
                                    ? `${uploadFiles.length} file${uploadFiles.length === 1 ? "" : "s"} selected`
                                    : "Tap to pick Photos or PDFs"}
                            </span>
                            <span className="mt-1 text-[13px] text-[var(--text-muted)] sm:text-xs">
                                Camera, Photo Library, or Files • Multiple files supported
                            </span>
                            <input
                                type="file"
                                multiple
                                accept="image/*,.pdf,application/pdf"
                                onChange={(e) => {
                                    const list = e.target.files ? Array.from(e.target.files) : [];
                                    setUploadFiles(list);
                                    setUploadError(null);
                                }}
                                className="sr-only"
                            />
                        </label>
                        {uploadFiles.length > 0 && (
                            <div className="space-y-1.5">
                                {uploadFiles.map((f, idx) => (
                                    <div
                                        key={`${f.name}-${idx}`}
                                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] sm:text-xs"
                                    >
                                        <span className="truncate font-medium text-[var(--text-primary)]">
                                            {f.name}
                                        </span>
                                        <span className="shrink-0 font-mono text-[11.5px] text-[var(--text-muted)]">
                                            {formatBytes(f.size)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                        {uploadFiles.length <= 1 && (
                            <label className="block space-y-1">
                                <span className="font-medium">Title (optional)</span>
                                <input
                                    type="text"
                                    value={uploadTitle}
                                    onChange={(e) => setUploadTitle(e.target.value)}
                                    placeholder="Defaults to filename"
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                />
                            </label>
                        )}
                        <label className="block space-y-1">
                            <span className="font-medium">Category</span>
                            <select
                                value={uploadRole}
                                onChange={(e) => setUploadRole(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="auto">Auto-detect (PDF → Manual, Image → Photo)</option>
                                <option value="photo_evidence">Equipment Photo / Nameplate</option>
                                <option value="manual_pdf">Manufacturer Manual (PDF)</option>
                                <option value="service_receipt">Service Receipt / Inspection</option>
                            </select>
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Note (optional)</span>
                            <textarea
                                rows={2}
                                value={uploadDesc}
                                onChange={(e) => setUploadDesc(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] sm:p-2.5 sm:text-xs"
                            />
                        </label>
                    </div>
                </ModalDialog>

                <ModalDialog
                    open={relOpen}
                    onOpenChange={setRelOpen}
                    title="Add System Relationship"
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setRelOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={!relTargetId || createRelMutation.isPending}
                                onClick={() => createRelMutation.mutate()}
                            >
                                Save Relationship
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-3 text-[14px] sm:text-xs">
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block space-y-1">
                                <span className="font-medium">Type</span>
                                <select
                                    value={relType}
                                    onChange={(e) => setRelType(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                >
                                    <option value="feeds">Feeds</option>
                                    <option value="controls">Controls</option>
                                    <option value="serves">Serves</option>
                                    <option value="located_in">Located In</option>
                                    <option value="backs_up">Backs Up</option>
                                    <option value="monitors">Monitors</option>
                                    <option value="part_of">Part Of</option>
                                </select>
                            </label>
                            <label className="block space-y-1">
                                <span className="font-medium">Verification</span>
                                <select
                                    value={relVerif}
                                    onChange={(e) => setRelVerif(e.target.value)}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                                >
                                    <option value="tentative">Tentative</option>
                                    <option value="likely_unverified">Likely (Unverified)</option>
                                    <option value="label_reported_untraced">Label Reported (Untraced)</option>
                                    <option value="verified">Physically Verified</option>
                                </select>
                            </label>
                        </div>
                        <label className="block space-y-1">
                            <span className="font-medium">Target Component</span>
                            <select
                                value={relTargetId}
                                onChange={(e) => setRelTargetId(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="">Select component…</option>
                                {allAssets
                                    .filter((a) => a.id !== assetId)
                                    .map((a) => (
                                        <option key={a.id} value={a.id}>
                                            {a.name}
                                        </option>
                                    ))}
                            </select>
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Evidence Reference</span>
                            <input
                                type="text"
                                value={relEvidence}
                                onChange={(e) => setRelEvidence(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Notes</span>
                            <textarea
                                rows={2}
                                value={relNotes}
                                onChange={(e) => setRelNotes(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] sm:p-2.5 sm:text-xs"
                            />
                        </label>
                    </div>
                </ModalDialog>

                <ModalDialog
                    open={Boolean(ambiguousAtt)}
                    onOpenChange={(open) => {
                        if (!open) setAmbiguousAtt(null);
                    }}
                    title="Resolve Ambiguous NAS Photo"
                    description="Choose the exact file explicitly — Sentinel never selects silently."
                >
                    <div className="space-y-2.5 text-[14px] sm:text-xs">
                        {ambiguousAtt?.candidate_matches.map((cand) => (
                            <div
                                key={cand.root_relative_path}
                                className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5"
                            >
                                <div className="break-all font-mono font-medium text-[var(--text-primary)]">
                                    {cand.root_relative_path}
                                </div>
                                <div className="font-mono text-[12px] text-[var(--text-muted)]">
                                    {formatBytes(cand.byte_size)} • SHA: {cand.sha256.slice(0, 14)}…
                                </div>
                                <Button
                                    size="sm"
                                    variant="primary"
                                    className="w-full sm:w-auto"
                                    disabled={resolveAttachmentMutation.isPending}
                                    onClick={() => {
                                        if (!ambiguousAtt) return;
                                        resolveAttachmentMutation.mutate({
                                            attachmentId: ambiguousAtt.id,
                                            storage_root_id: cand.storage_root_id,
                                            root_relative_path: cand.root_relative_path,
                                        });
                                    }}
                                >
                                    Select This File
                                </Button>
                            </div>
                        ))}
                    </div>
                </ModalDialog>

                <ModalDialog
                    open={Boolean(resolvingQ)}
                    onOpenChange={(open) => {
                        if (!open) setResolvingQ(null);
                    }}
                    title="Resolve Verification Question"
                    footer={
                        <>
                            <Button variant="ghost" onClick={() => setResolvingQ(null)}>
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                disabled={!qAnswer.trim() || resolveQMutation.isPending}
                                onClick={() => resolveQMutation.mutate()}
                            >
                                <CheckCircle2 className="h-4 w-4" />
                                Mark Resolved
                            </Button>
                        </>
                    }
                >
                    <div className="space-y-3 text-[14px] sm:text-xs">
                        <div className="rounded-lg bg-[var(--bg-subtle)] p-3 text-[var(--text-primary)]">
                            {resolvingQ?.question}
                        </div>
                        <label className="block space-y-1">
                            <span className="font-medium">Verified Answer</span>
                            <textarea
                                rows={3}
                                value={qAnswer}
                                onChange={(e) => setQAnswer(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] sm:p-2.5 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Supporting Evidence</span>
                            <input
                                type="text"
                                value={qEvidence}
                                onChange={(e) => setQEvidence(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                    </div>
                </ModalDialog>
            </div>
        </HousePdfSplitLayout>
    );
}
