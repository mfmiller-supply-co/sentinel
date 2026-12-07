import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Upload } from "lucide-react";
import {
    api,
    type HouseAsset,
    type HouseAttachment,
    type HouseMaintenanceTask,
    type HouseVerificationQuestion,
} from "../../api/client";
import { toast } from "../../store/toastStore";
import { Button, ModalDialog, formatBytes } from "../ui";
import { MaintenanceTaskModal } from "./MaintenanceTaskModal";

export interface HouseAssetModalsProps {
    assetId: string;
    asset: HouseAsset;
    allAssets: HouseAsset[];
    editOpen: boolean;
    onEditOpenChange: (open: boolean) => void;
    specOpen: boolean;
    onSpecOpenChange: (open: boolean) => void;
    serviceOpen: boolean;
    onServiceOpenChange: (open: boolean) => void;
    taskOpen: boolean;
    editingTask: HouseMaintenanceTask | null;
    onTaskOpenChange: (open: boolean) => void;
    uploadOpen: boolean;
    defaultUploadRole: string;
    onUploadOpenChange: (open: boolean) => void;
    relOpen: boolean;
    onRelOpenChange: (open: boolean) => void;
    ambiguousAtt: HouseAttachment | null;
    onCloseAmbiguousAtt: () => void;
    resolvingQ: HouseVerificationQuestion | null;
    onCloseResolvingQ: () => void;
    onRefreshAll: () => Promise<void>;
}

export function HouseAssetModals({
    assetId,
    asset,
    allAssets,
    editOpen,
    onEditOpenChange,
    specOpen,
    onSpecOpenChange,
    serviceOpen,
    onServiceOpenChange,
    taskOpen,
    editingTask,
    onTaskOpenChange,
    uploadOpen,
    defaultUploadRole,
    onUploadOpenChange,
    relOpen,
    onRelOpenChange,
    ambiguousAtt,
    onCloseAmbiguousAtt,
    resolvingQ,
    onCloseResolvingQ,
    onRefreshAll,
}: HouseAssetModalsProps) {
    // Edit asset form (re-seeded cleanly when editOpen opens)
    const [editSeedKey, setEditSeedKey] = useState(0);
    const [wasEditOpen, setWasEditOpen] = useState(editOpen);
    const [editName, setEditName] = useState(asset.name);
    const [editPurpose, setEditPurpose] = useState(asset.purpose ?? "");
    const [editLocation, setEditLocation] = useState(asset.location_text ?? "");
    const [editMfg, setEditMfg] = useState(asset.manufacturer ?? "");
    const [editModel, setEditModel] = useState(asset.model ?? "");
    const [editCandidate, setEditCandidate] = useState(asset.candidate_model ?? "");
    const [editSerial, setEditSerial] = useState(asset.serial ?? "");
    const [editInstallDate, setEditInstallDate] = useState(asset.install_date ?? "");
    const [editEquipStatus, setEditEquipStatus] = useState(asset.equipment_status);
    const [editIdentStatus, setEditIdentStatus] = useState(asset.identification_status);

    if (editOpen && !wasEditOpen) {
        setWasEditOpen(true);
        setEditSeedKey((k) => k + 1);
        setEditName(asset.name);
        setEditPurpose(asset.purpose ?? "");
        setEditLocation(asset.location_text ?? "");
        setEditMfg(asset.manufacturer ?? "");
        setEditModel(asset.model ?? "");
        setEditCandidate(asset.candidate_model ?? "");
        setEditSerial(asset.serial ?? "");
        setEditInstallDate(asset.install_date ?? "");
        setEditEquipStatus(asset.equipment_status);
        setEditIdentStatus(asset.identification_status);
    } else if (!editOpen && wasEditOpen) {
        setWasEditOpen(false);
    }

    // Spec modal state
    const [specKey, setSpecKey] = useState("");
    const [specVal, setSpecVal] = useState("");
    const [specUnit, setSpecUnit] = useState("");
    const [specStatus, setSpecStatus] = useState("observed");
    const [specSource, setSpecSource] = useState("");

    // Service log modal state
    const [svcDate, setSvcDate] = useState("");
    const [svcWork, setSvcWork] = useState("");
    const [svcProvider, setSvcProvider] = useState("");
    const [svcNotes, setSvcNotes] = useState("");

    // Upload modal state
    const [uploadFiles, setUploadFiles] = useState<File[]>([]);
    const [uploadTitle, setUploadTitle] = useState("");
    const [uploadRole, setUploadRole] = useState(defaultUploadRole);
    const [wasUploadOpen, setWasUploadOpen] = useState(uploadOpen);
    const [uploadDesc, setUploadDesc] = useState("");
    const [uploadError, setUploadError] = useState<string | null>(null);

    if (uploadOpen && !wasUploadOpen) {
        setWasUploadOpen(true);
        setUploadRole(defaultUploadRole);
        setUploadError(null);
    } else if (!uploadOpen && wasUploadOpen) {
        setWasUploadOpen(false);
    }

    // Relationship modal state
    const [relType, setRelType] = useState("serves");
    const [relTargetId, setRelTargetId] = useState("");
    const [relVerif, setRelVerif] = useState("tentative");
    const [relEvidence, setRelEvidence] = useState("");
    const [relNotes, setRelNotes] = useState("");

    // Verification question modal state
    const [qAnswer, setQAnswer] = useState("");
    const [qEvidence, setQEvidence] = useState("");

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
            onEditOpenChange(false);
            toast.ok("Device updated");
            await onRefreshAll();
        },
        onError: (err: Error) => toast.err(err.message),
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
            onSpecOpenChange(false);
            setSpecKey("");
            setSpecVal("");
            setSpecUnit("");
            setSpecSource("");
            toast.ok("Specification saved");
            await onRefreshAll();
        },
        onError: (err: Error) => toast.err(err.message),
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
            onServiceOpenChange(false);
            setSvcDate("");
            setSvcWork("");
            setSvcProvider("");
            setSvcNotes("");
            toast.ok("Service entry logged");
            await onRefreshAll();
        },
        onError: (err: Error) => toast.err(err.message),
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
            onUploadOpenChange(false);
            setUploadFiles([]);
            setUploadTitle("");
            setUploadDesc("");
            setUploadRole("auto");
            setUploadError(null);
            toast.ok("Uploaded file(s)");
            await onRefreshAll();
        },
        onError: (err: Error) => {
            setUploadError(err.message);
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
            onRelOpenChange(false);
            setRelTargetId("");
            setRelEvidence("");
            setRelNotes("");
            toast.ok("Connection saved");
            await onRefreshAll();
        },
        onError: (err: Error) => toast.err(err.message),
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
            onCloseAmbiguousAtt();
            toast.ok("File matched");
            await onRefreshAll();
        },
        onError: (err: Error) => toast.err(err.message),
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
            onCloseResolvingQ();
            setQAnswer("");
            setQEvidence("");
            toast.ok("Check marked resolved");
            await onRefreshAll();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    return (
        <>
            <ModalDialog
                key={`edit-${editSeedKey}`}
                open={editOpen}
                onOpenChange={onEditOpenChange}
                title="Edit Device Record"
                description="Edits are preserved across future imports."
                size="lg"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => onEditOpenChange(false)}>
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
                        <span className="font-medium">Device Name</span>
                        <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1 sm:col-span-2">
                        <span className="font-medium">Short Role / Purpose</span>
                        <input
                            type="text"
                            value={editPurpose}
                            onChange={(e) => setEditPurpose(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="font-medium">Brand / Manufacturer</span>
                        <input
                            type="text"
                            value={editMfg}
                            onChange={(e) => setEditMfg(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="font-medium">Confirmed Model</span>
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
                        <span className="font-medium">Install Date</span>
                        <input
                            type="text"
                            value={editInstallDate}
                            onChange={(e) => setEditInstallDate(e.target.value)}
                            placeholder="YYYY-MM-DD"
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
                        <span className="font-medium">Model Verification</span>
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
                onOpenChange={onSpecOpenChange}
                title="Add Specification"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => onSpecOpenChange(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={!specKey.trim() || upsertSpecMutation.isPending}
                            onClick={() => upsertSpecMutation.mutate()}
                        >
                            Save Spec
                        </Button>
                    </>
                }
            >
                <div className="space-y-3 text-[14px] sm:text-xs">
                    <label className="block space-y-1">
                        <span className="font-medium">Name</span>
                        <input
                            type="text"
                            value={specKey}
                            onChange={(e) => setSpecKey(e.target.value)}
                            placeholder="e.g. Filter Size, Tank Capacity, Amps"
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1">
                            <span className="font-medium">Value</span>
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
                            <span className="font-medium">Confidence</span>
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
                            <span className="font-medium">Source (optional)</span>
                            <input
                                type="text"
                                value={specSource}
                                onChange={(e) => setSpecSource(e.target.value)}
                                placeholder="e.g. Nameplate photo or manual p.12"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                    </div>
                </div>
            </ModalDialog>

            <ModalDialog
                open={serviceOpen}
                onOpenChange={onServiceOpenChange}
                title="Log Service History"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => onServiceOpenChange(false)}>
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
                            placeholder="e.g. Replaced MERV-11 air filter"
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1">
                            <span className="font-medium">Date</span>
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
                                placeholder="DIY or contractor"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            />
                        </label>
                    </div>
                    <label className="block space-y-1">
                        <span className="font-medium">Notes (optional)</span>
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
                onOpenChange={onTaskOpenChange}
                task={editingTask}
                lockedAssetId={assetId}
            />

            <ModalDialog
                open={uploadOpen}
                onOpenChange={onUploadOpenChange}
                title="Upload Manual, Photo, or Receipt"
                description="PDFs are full-text indexed automatically for instant search."
                footer={
                    <>
                        <Button variant="ghost" onClick={() => onUploadOpenChange(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={uploadFiles.length === 0 || uploadMutation.isPending}
                            onClick={() => uploadMutation.mutate()}
                        >
                            <Upload className="h-4 w-4" />
                            {uploadMutation.isPending
                                ? `Uploading ${uploadFiles.length}…`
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
                                : "Tap to choose Photos or PDFs"}
                        </span>
                        <span className="mt-1 text-[13px] text-[var(--text-muted)] sm:text-xs">
                            Camera, Photo Library, or Files · Multiple files supported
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
                            <option value="manual_pdf">Service Manual (PDF)</option>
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
                onOpenChange={onRelOpenChange}
                title="Connect Equipment"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => onRelOpenChange(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={!relTargetId || createRelMutation.isPending}
                            onClick={() => createRelMutation.mutate()}
                        >
                            Save Connection
                        </Button>
                    </>
                }
            >
                <div className="space-y-3 text-[14px] sm:text-xs">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1">
                            <span className="font-medium">Relationship</span>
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
                            <span className="font-medium">Confidence</span>
                            <select
                                value={relVerif}
                                onChange={(e) => setRelVerif(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="tentative">Tentative</option>
                                <option value="likely_unverified">Likely</option>
                                <option value="label_reported_untraced">Label Reported</option>
                                <option value="verified">Verified</option>
                            </select>
                        </label>
                    </div>
                    <label className="block space-y-1">
                        <span className="font-medium">Connected Device</span>
                        <select
                            value={relTargetId}
                            onChange={(e) => setRelTargetId(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        >
                            <option value="">Select device…</option>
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
                        <span className="font-medium">Source (optional)</span>
                        <input
                            type="text"
                            value={relEvidence}
                            onChange={(e) => setRelEvidence(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="font-medium">Notes (optional)</span>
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
                    if (!open) onCloseAmbiguousAtt();
                }}
                title="Match Ambiguous File"
                description="Choose the exact file from your storage root."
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
                                {formatBytes(cand.byte_size)} · SHA {cand.sha256.slice(0, 14)}…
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
                                Select File
                            </Button>
                        </div>
                    ))}
                </div>
            </ModalDialog>

            <ModalDialog
                open={Boolean(resolvingQ)}
                onOpenChange={(open) => {
                    if (!open) onCloseResolvingQ();
                }}
                title="Resolve Check"
                footer={
                    <>
                        <Button variant="ghost" onClick={onCloseResolvingQ}>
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
                        <span className="font-medium">Finding / Answer</span>
                        <textarea
                            rows={3}
                            value={qAnswer}
                            onChange={(e) => setQAnswer(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] sm:p-2.5 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="font-medium">Evidence (optional)</span>
                        <input
                            type="text"
                            value={qEvidence}
                            onChange={(e) => setQEvidence(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                </div>
            </ModalDialog>
        </>
    );
}
