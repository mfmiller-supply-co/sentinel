import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Check,
    ChevronLeft,
    ChevronRight,
    Crop,
    Loader2,
    PawPrint,
    Plus,
    RotateCcw,
    Sparkles,
    User,
    X,
} from "lucide-react";
import {
    api,
    type DetectedObjectBox,
    type NormalizedCropBox,
    type VisionEventMatchView,
    type VisionSubjectView,
} from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

export interface StudioClipItem {
    eventId: string;
    resourceId: string;
    cameraName: string;
    startMs: number;
    detectionKind: "person" | "animal";
    detectedBoxes?: DetectedObjectBox[];
    hasThumbnail?: boolean;
}

interface ClipTagStudioModalProps {
    clips: StudioClipItem[];
    initialIndex: number;
    onClose: () => void;
}

interface BoxCandidate {
    key: string;
    kind: "person" | "animal";
    box: NormalizedCropBox;
    confidence?: number | null;
    matchId?: string;
    boxIndex?: number;
    label?: string;
    status?: string;
}

interface ManualSelection {
    box: NormalizedCropBox | null;
    matchId: string | null;
    boxIndex: number | null;
    kind?: "person" | "animal";
}

function clamp01(v: number): number {
    return Math.max(0, Math.min(1, v));
}

function protectBoxToCrop(b: DetectedObjectBox): NormalizedCropBox {
    const bw = Math.max(0.04, Math.min(1, b.w));
    const bh = Math.max(0.04, Math.min(1, b.h));
    const padX = bw * 0.08;
    const padY = bh * 0.08;
    const x = clamp01(b.u - bw * 0.5 - padX);
    const y = clamp01(b.v_bottom - bh - padY);
    const x2 = clamp01(b.u + bw * 0.5 + padX);
    const y2 = clamp01(b.v_bottom + padY);
    return {
        x,
        y,
        w: Math.max(0.04, x2 - x),
        h: Math.max(0.04, y2 - y),
    };
}

function normalizeBoxKind(raw: string): "person" | "animal" | null {
    const lower = raw.trim().toLowerCase();
    if (lower === "person" || lower === "face") return "person";
    if (lower === "animal" || lower === "pet") return "animal";
    return null;
}

function SubjectAvatarChip({
    subject,
    alreadyTagged,
    disabled,
    onSelect,
}: {
    subject: VisionSubjectView;
    alreadyTagged: boolean;
    disabled: boolean;
    onSelect: () => void;
}) {
    const isPet = subject.kind === "pet" || subject.kind === "wildlife";
    const avatar = subject.preview_crops[0];
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onSelect}
            className={`group inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border pr-3 pl-1.5 text-xs font-semibold transition active:scale-95 disabled:opacity-50 ${
                alreadyTagged
                    ? "border-[var(--status-ok)]/55 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/50"
            }`}
        >
            {avatar ? (
                <img
                    src={avatar}
                    alt={subject.name}
                    className="h-7 w-7 shrink-0 rounded-full border border-[var(--border-subtle)] object-cover"
                />
            ) : (
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--accent)]">
                    {isPet ? <PawPrint className="h-3.5 w-3.5" /> : <User className="h-3.5 w-3.5" />}
                </span>
            )}
            <span className="max-w-[120px] truncate">{subject.name}</span>
            {alreadyTagged && <Check className="h-3.5 w-3.5 shrink-0" />}
        </button>
    );
}

function ClipTagStudioBody({
    clip,
    clipIdx,
    totalClips,
    onPrev,
    onNext,
    onClose,
}: {
    clip: StudioClipItem;
    clipIdx: number;
    totalClips: number;
    onPrev: () => void;
    onNext: () => void;
    onClose: () => void;
}) {
    const qc = useQueryClient();

    const [frameMode, setFrameMode] = useState<"thumbnail" | "offset_2s" | "offset_5s">("thumbnail");
    const [imageLoaded, setImageLoaded] = useState(false);
    const [imageError, setImageError] = useState(false);
    // null = auto-select first untagged detected box; object = explicit user choice (box: null = full frame)
    const [manualSelection, setManualSelection] = useState<ManualSelection | null>(null);
    const [kindOverride, setKindOverride] = useState<"person" | "animal" | null>(null);
    const [creatingNew, setCreatingNew] = useState(false);
    const [newName, setNewName] = useState("");
    const [newKind, setNewKind] = useState<"person" | "pet" | "wildlife" | "regular">(
        clip.detectionKind === "animal" ? "pet" : "person",
    );

    const frameRef = useRef<HTMLDivElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
    const [draftBox, setDraftBox] = useState<NormalizedCropBox | null>(null);

    const { data: subjects = [] } = useQuery({
        queryKey: ["vision-subjects"],
        queryFn: () => api.listVisionSubjects(),
        staleTime: 15_000,
    });

    const { data: eventMatches = [] } = useQuery({
        queryKey: ["vision-clip-matches", clip.eventId],
        queryFn: () => api.listVisionMatches({ event_ids: [clip.eventId], limit: 20 }),
        staleTime: 5_000,
    });

    const boxCandidates = useMemo<BoxCandidate[]>(() => {
        const out: BoxCandidate[] = [];
        const usedIndices = new Set<number>();

        for (const m of eventMatches) {
            if (m.status === "ignored") continue;
            if (m.box_x != null && m.box_y != null && m.box_w != null && m.box_h != null) {
                usedIndices.add(m.box_index);
                out.push({
                    key: `match-${m.id}`,
                    kind: m.detection_kind === "animal" ? "animal" : "person",
                    box: { x: m.box_x, y: m.box_y, w: m.box_w, h: m.box_h },
                    matchId: m.id,
                    boxIndex: m.box_index,
                    label:
                        m.subject_name && (m.status === "confirmed" || m.status === "auto_matched")
                            ? m.subject_name
                            : m.subject_name && m.status === "suggested"
                              ? `${m.subject_name}? (${Math.round(m.confidence * 100)}%)`
                              : m.detection_kind === "animal"
                                ? "Animal"
                                : "Person",
                    status: m.status,
                });
            }
        }

        const protectBoxes = (clip.detectedBoxes ?? [])
            .map((b) => ({
                kind: normalizeBoxKind(b.object_type),
                box: protectBoxToCrop(b),
                confidence: b.confidence,
            }))
            .filter(
                (
                    x,
                ): x is {
                    kind: "person" | "animal";
                    box: NormalizedCropBox;
                    confidence: number | null | undefined;
                } => x.kind !== null,
            );

        protectBoxes.forEach((pb, idx) => {
            if (usedIndices.has(idx)) return;
            const overlapsExisting = out.some((ex) => {
                const dx = Math.abs(ex.box.x - pb.box.x);
                const dy = Math.abs(ex.box.y - pb.box.y);
                return dx < 0.08 && dy < 0.08;
            });
            if (overlapsExisting) return;
            out.push({
                key: `protect-${idx}`,
                kind: pb.kind,
                box: pb.box,
                confidence: pb.confidence,
                boxIndex: idx,
                label: pb.kind === "animal" ? "Animal" : "Person",
                status: "detected",
            });
        });

        return out;
    }, [clip.detectedBoxes, eventMatches]);

    const autoCandidate = useMemo(
        () => boxCandidates.find((c) => c.status !== "confirmed" && c.status !== "auto_matched") ?? null,
        [boxCandidates],
    );

    const selectedBox = manualSelection ? manualSelection.box : (autoCandidate?.box ?? null);
    const selectedMatchId = manualSelection ? manualSelection.matchId : (autoCandidate?.matchId ?? null);
    const selectedBoxIndex = manualSelection ? manualSelection.boxIndex : (autoCandidate?.boxIndex ?? null);
    const activeKind: "person" | "animal" =
        kindOverride ?? manualSelection?.kind ?? autoCandidate?.kind ?? clip.detectionKind;
    const activeBox = draftBox ?? selectedBox;

    const imageSource: "snapshot_at" | "thumbnail" = frameMode === "thumbnail" ? "thumbnail" : "snapshot_at";
    const activeFrameTsMs =
        frameMode === "offset_2s"
            ? clip.startMs + 2_000
            : frameMode === "offset_5s"
              ? clip.startMs + 5_000
              : clip.startMs;

    // Sync live zoomed 1:1 preview onto the <canvas> DOM node (no setState in effect)
    useEffect(() => {
        const canvas = previewCanvasRef.current;
        const imgEl = imgRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const ready = imageLoaded || Boolean(imgEl?.complete && imgEl.naturalWidth > 0);
        if (!ready || !imgEl || imgEl.naturalWidth === 0 || imgEl.naturalHeight === 0) {
            return;
        }
        const nw = imgEl.naturalWidth;
        const nh = imgEl.naturalHeight;
        const sx = activeBox ? Math.floor(activeBox.x * nw) : 0;
        const sy = activeBox ? Math.floor(activeBox.y * nh) : 0;
        const sw = activeBox ? Math.max(16, Math.ceil(activeBox.w * nw)) : nw;
        const sh = activeBox ? Math.max(16, Math.ceil(activeBox.h * nh)) : nh;
        try {
            ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        } catch {
            // Ignore cross-origin or decode edge cases
        }
    }, [imageLoaded, activeBox]);

    const invalidateVision = useCallback(() => {
        void qc.invalidateQueries({ queryKey: ["vision-status"] });
        void qc.invalidateQueries({ queryKey: ["vision-subjects"] });
        void qc.invalidateQueries({ queryKey: ["vision-matches"] });
        void qc.invalidateQueries({ queryKey: ["vision-gallery-matches"] });
        void qc.invalidateQueries({ queryKey: ["vision-clip-matches", clip.eventId] });
    }, [qc, clip.eventId]);

    const tagMut = useMutation({
        mutationFn: ({
            subjectId,
            createName,
            createKind,
            negativeSubjectId,
        }: {
            subjectId?: string;
            createName?: string;
            createKind?: string;
            negativeSubjectId?: string | null;
        }) =>
            api.tagVisionEvent(clip.eventId, {
                resource_id: clip.resourceId,
                match_id: selectedMatchId,
                box_index: selectedBoxIndex,
                crop_box: selectedBox,
                image_source: imageSource,
                subject_id: subjectId ?? null,
                create_subject_name: createName ?? null,
                create_subject_kind: createKind ?? null,
                negative_subject_id: negativeSubjectId ?? null,
                detection_kind: activeKind,
                start_ms: activeFrameTsMs,
            }),
        onSuccess: (res) => {
            hapticTap("success");
            toast.ok(res.subject_name ? `Taught Sentinel: ${res.subject_name}` : "Saved");
            setCreatingNew(false);
            setNewName("");
            setManualSelection(null);
            invalidateVision();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const removeMatchMut = useMutation({
        mutationFn: (matchId: string) => api.deleteVisionMatch(matchId),
        onSuccess: () => {
            hapticTap("light");
            toast.ok("Removed tag from clip");
            invalidateVision();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const pointToNorm = (clientX: number, clientY: number): { x: number; y: number } | null => {
        const el = frameRef.current;
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return {
            x: clamp01((clientX - rect.left) / rect.width),
            y: clamp01((clientY - rect.top) / rect.height),
        };
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if ((e.target as HTMLElement).closest("[data-box-overlay='true']")) return;
        const pt = pointToNorm(e.clientX, e.clientY);
        if (!pt) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragOriginRef.current = pt;
        setDraftBox({ x: pt.x, y: pt.y, w: 0.01, h: 0.01 });
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const origin = dragOriginRef.current;
        if (!origin) return;
        const pt = pointToNorm(e.clientX, e.clientY);
        if (!pt) return;
        const x = Math.min(origin.x, pt.x);
        const y = Math.min(origin.y, pt.y);
        const w = Math.abs(pt.x - origin.x);
        const h = Math.abs(pt.y - origin.y);
        setDraftBox({ x, y, w, h });
    };

    const handlePointerUp = () => {
        if (!dragOriginRef.current) return;
        dragOriginRef.current = null;
        if (draftBox && draftBox.w >= 0.04 && draftBox.h >= 0.04) {
            hapticTap("light");
            setManualSelection({
                box: draftBox,
                matchId: null,
                boxIndex: null,
            });
        }
        setDraftBox(null);
    };

    const frameUrl =
        frameMode === "thumbnail"
            ? `/api/v1/resources/${encodeURIComponent(clip.resourceId)}/events/${encodeURIComponent(clip.eventId)}/thumbnail`
            : `/api/v1/resources/${encodeURIComponent(clip.resourceId)}/snapshot-at?ts=${encodeURIComponent(String(activeFrameTsMs))}&lens=main`;

    const confirmedMatches: VisionEventMatchView[] = eventMatches.filter(
        (m) =>
            m.subject_name &&
            (m.status === "confirmed" || m.status === "auto_matched" || m.status === "suggested"),
    );
    const taggedSubjectIds = new Set(
        confirmedMatches
            .filter((m) => m.status === "confirmed" || m.status === "auto_matched")
            .map((m) => m.subject_id)
            .filter((id): id is string => Boolean(id)),
    );

    const prioritizedSubjects = [...subjects].sort((a, b) => {
        const aMatches =
            activeKind === "animal"
                ? a.kind === "pet" || a.kind === "wildlife"
                : a.kind === "person" || a.kind === "regular";
        const bMatches =
            activeKind === "animal"
                ? b.kind === "pet" || b.kind === "wildlife"
                : b.kind === "person" || b.kind === "regular";
        if (aMatches !== bMatches) return aMatches ? -1 : 1;
        return a.name.localeCompare(b.name);
    });

    const selectedMatchObj = selectedMatchId ? eventMatches.find((m) => m.id === selectedMatchId) : undefined;

    return (
        <div className="flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] shadow-2xl sm:rounded-3xl">
            {/* Header */}
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                            {clip.cameraName}
                        </span>
                        <Badge tone="neutral">
                            {clipIdx + 1} / {totalClips}
                        </Badge>
                    </div>
                    <div className="font-mono text-[11px] text-[var(--text-muted)]">
                        {new Date(clip.startMs).toLocaleString([], {
                            month: "short",
                            day: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                        })}
                    </div>
                </div>

                <div className="flex items-center gap-1.5">
                    {totalClips > 1 && (
                        <div className="flex items-center gap-1">
                            <button
                                type="button"
                                disabled={clipIdx === 0}
                                onClick={onPrev}
                                aria-label="Previous clip"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-35"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </button>
                            <button
                                type="button"
                                disabled={clipIdx >= totalClips - 1}
                                onClick={onNext}
                                aria-label="Next clip"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-35"
                            >
                                <ChevronRight className="h-4 w-4" />
                            </button>
                        </div>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close tagging studio"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 space-y-3.5 overflow-y-auto p-4">
                {/* Interactive Frame Canvas */}
                <div className="space-y-1.5">
                    <div
                        ref={frameRef}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        className="relative aspect-video w-full touch-none select-none overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)]"
                    >
                        <img
                            ref={imgRef}
                            src={frameUrl}
                            alt={`${clip.cameraName} detection frame`}
                            draggable={false}
                            onLoad={() => {
                                setImageError(false);
                                setImageLoaded(true);
                            }}
                            onError={() => {
                                if (frameMode === "thumbnail") {
                                    setImageLoaded(false);
                                    setFrameMode("offset_2s");
                                } else {
                                    setImageError(true);
                                }
                            }}
                            className="h-full w-full object-fill"
                        />

                        {!imageLoaded && !imageError && (
                            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 text-xs font-medium text-white">
                                <span className="inline-flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5">
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    Loading frame…
                                </span>
                            </div>
                        )}

                        {imageError && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-4 text-center text-xs text-white/90">
                                <span>Frame unavailable at this offset</span>
                                {frameMode !== "thumbnail" && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImageError(false);
                                            setImageLoaded(false);
                                            setFrameMode("thumbnail");
                                        }}
                                        className="cursor-pointer rounded-full bg-[var(--accent)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-fg)]"
                                    >
                                        Use Event Still
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Clickable Detected / Matched Box Overlays */}
                        {boxCandidates.map((cand) => {
                            const isSelected =
                                selectedBox !== null &&
                                Math.abs(selectedBox.x - cand.box.x) < 0.002 &&
                                Math.abs(selectedBox.y - cand.box.y) < 0.002 &&
                                Math.abs(selectedBox.w - cand.box.w) < 0.002;
                            const isConfirmed = cand.status === "confirmed" || cand.status === "auto_matched";
                            return (
                                <button
                                    key={cand.key}
                                    type="button"
                                    data-box-overlay="true"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        hapticTap("light");
                                        setManualSelection({
                                            box: cand.box,
                                            matchId: cand.matchId ?? null,
                                            boxIndex: cand.boxIndex ?? null,
                                            kind: cand.kind,
                                        });
                                        setKindOverride(null);
                                        setNewKind(cand.kind === "animal" ? "pet" : "person");
                                    }}
                                    style={{
                                        left: `${cand.box.x * 100}%`,
                                        top: `${cand.box.y * 100}%`,
                                        width: `${cand.box.w * 100}%`,
                                        height: `${cand.box.h * 100}%`,
                                    }}
                                    className={`absolute cursor-pointer rounded-lg border-2 transition ${
                                        isSelected
                                            ? "border-[var(--accent)] bg-[var(--accent)]/15 shadow-[0_0_0_2px_rgba(0,0,0,0.45)]"
                                            : isConfirmed
                                              ? "border-[var(--status-ok)] bg-[var(--status-ok)]/10 hover:bg-[var(--status-ok)]/20"
                                              : "border-dashed border-white/80 bg-black/10 hover:border-[var(--accent)]"
                                    }`}
                                >
                                    <span
                                        className={`absolute -top-5 left-0 inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold shadow-sm ${
                                            isSelected
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : isConfirmed
                                                  ? "bg-[var(--status-ok)] text-white"
                                                  : "bg-black/75 text-white"
                                        }`}
                                    >
                                        {cand.label}
                                    </span>
                                </button>
                            );
                        })}

                        {/* Active Custom Drawn Box */}
                        {activeBox &&
                            !boxCandidates.some(
                                (c) =>
                                    Math.abs(c.box.x - activeBox.x) < 0.002 &&
                                    Math.abs(c.box.y - activeBox.y) < 0.002 &&
                                    Math.abs(c.box.w - activeBox.w) < 0.002,
                            ) && (
                                <div
                                    style={{
                                        left: `${activeBox.x * 100}%`,
                                        top: `${activeBox.y * 100}%`,
                                        width: `${activeBox.w * 100}%`,
                                        height: `${activeBox.h * 100}%`,
                                    }}
                                    className="pointer-events-none absolute rounded-lg border-2 border-[var(--accent)] bg-[var(--accent)]/15 shadow-[0_0_0_9999px_rgba(0,0,0,0.32)]"
                                />
                            )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1.5">
                            <Crop className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Tap a box or drag on the photo to isolate one person or pet
                        </span>
                        <div className="flex items-center gap-2">
                            <div className="inline-flex h-6 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[10.5px]">
                                {(
                                    [
                                        { id: "thumbnail", label: "Key Still" },
                                        { id: "offset_2s", label: "+2s" },
                                        { id: "offset_5s", label: "+5s" },
                                    ] as const
                                ).map((opt) => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => {
                                            if (frameMode === opt.id) return;
                                            setImageError(false);
                                            setImageLoaded(false);
                                            setFrameMode(opt.id);
                                        }}
                                        className={`h-full cursor-pointer rounded-full px-2 font-semibold transition ${
                                            frameMode === opt.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                            {selectedBox && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        setManualSelection({
                                            box: null,
                                            matchId: null,
                                            boxIndex: null,
                                        })
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
                                >
                                    <RotateCcw className="h-3 w-3" /> Full frame
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                {/* Already Tagged Subjects on This Clip */}
                {confirmedMatches.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-2">
                        <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                            In this clip:
                        </span>
                        {confirmedMatches.map((m) => (
                            <span
                                key={m.id}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-0.5 pr-1.5 pl-1 text-[11.5px] font-semibold text-[var(--text-primary)]"
                            >
                                {m.crop_b64 && (
                                    <img
                                        src={m.crop_b64}
                                        alt={m.subject_name ?? "Subject"}
                                        className="h-5 w-5 rounded-full object-cover"
                                    />
                                )}
                                <span>
                                    {m.subject_name}
                                    {m.status === "suggested" ? "?" : ""}
                                </span>
                                <button
                                    type="button"
                                    disabled={removeMatchMut.isPending}
                                    onClick={() => removeMatchMut.mutate(m.id)}
                                    aria-label={`Remove ${m.subject_name} from clip`}
                                    className="flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--status-err)]"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </span>
                        ))}
                    </div>
                )}

                {/* Live Crop Preview + Target Kind Switcher */}
                <div className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3">
                    <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                        <canvas
                            ref={previewCanvasRef}
                            width={144}
                            height={144}
                            className={`h-full w-full object-cover ${imageLoaded ? "block" : "hidden"}`}
                        />
                        {!imageLoaded && (
                            <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                                <Crop className="h-5 w-5" />
                            </div>
                        )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                                {activeBox ? "Selected crop ready to tag" : "Full frame selected"}
                            </span>
                            <div className="inline-flex h-7 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setKindOverride("person");
                                        setNewKind("person");
                                    }}
                                    className={`inline-flex h-full cursor-pointer items-center gap-1 rounded-full px-2.5 font-semibold transition ${
                                        activeKind === "person"
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-muted)]"
                                    }`}
                                >
                                    <User className="h-3 w-3" /> Person
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setKindOverride("animal");
                                        setNewKind("pet");
                                    }}
                                    className={`inline-flex h-full cursor-pointer items-center gap-1 rounded-full px-2.5 font-semibold transition ${
                                        activeKind === "animal"
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-muted)]"
                                    }`}
                                >
                                    <PawPrint className="h-3 w-3" /> Pet / Animal
                                </button>
                            </div>
                        </div>
                        <p className="text-[11.5px] text-[var(--text-muted)]">
                            {activeBox
                                ? "Tap who is inside this box below — then draw another box to tag someone else in the same clip."
                                : "For multiple people or pets, drag a box around one subject at a time so each stays sharp."}
                        </p>
                    </div>
                </div>

                {/* Confirm Suggested Match Banner if Selected */}
                {selectedMatchObj?.status === "suggested" &&
                    selectedMatchObj.subject_id &&
                    selectedMatchObj.subject_name && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 px-3 py-2">
                            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span>
                                    Looks like {selectedMatchObj.subject_name} (
                                    {Math.round(selectedMatchObj.confidence * 100)}%)
                                </span>
                            </div>
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={tagMut.isPending}
                                onClick={() =>
                                    tagMut.mutate({ subjectId: selectedMatchObj.subject_id ?? undefined })
                                }
                            >
                                <Check className="h-3.5 w-3.5" /> Confirm {selectedMatchObj.subject_name}
                            </Button>
                        </div>
                    )}

                {/* 1-Tap Subject Picker */}
                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                            Who is in this selection?
                        </span>
                        {tagMut.isPending && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)]">
                                <Loader2 className="h-3 w-3 animate-spin" /> Learning…
                            </span>
                        )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                        {prioritizedSubjects.map((subj) => (
                            <SubjectAvatarChip
                                key={subj.id}
                                subject={subj}
                                alreadyTagged={taggedSubjectIds.has(subj.id)}
                                disabled={tagMut.isPending}
                                onSelect={() =>
                                    tagMut.mutate({
                                        subjectId: subj.id,
                                        negativeSubjectId:
                                            selectedMatchObj?.subject_id &&
                                            selectedMatchObj.subject_id !== subj.id
                                                ? selectedMatchObj.subject_id
                                                : null,
                                    })
                                }
                            />
                        ))}

                        <button
                            type="button"
                            onClick={() => setCreatingNew((v) => !v)}
                            className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-dashed border-[var(--border-strong)] px-3.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                            <Plus className="h-3.5 w-3.5" /> New Person / Pet
                        </button>
                    </div>

                    {creatingNew && (
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                const trimmed = newName.trim();
                                if (!trimmed) return;
                                tagMut.mutate({
                                    createName: trimmed,
                                    createKind: newKind,
                                });
                            }}
                            className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-2.5"
                        >
                            <input
                                type="text"
                                value={newName}
                                onChange={(e) => setNewName(e.target.value)}
                                placeholder={activeKind === "animal" ? "Pet name (e.g. Milo)" : "Name"}
                                autoFocus
                                className="h-9 min-w-[150px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                            />
                            <select
                                value={newKind}
                                onChange={(e) =>
                                    setNewKind(e.target.value as "person" | "pet" | "wildlife" | "regular")
                                }
                                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)]"
                            >
                                <option value="person">Person</option>
                                <option value="pet">Pet</option>
                                <option value="wildlife">Wildlife</option>
                                <option value="regular">Regular / Delivery</option>
                            </select>
                            <Button
                                type="submit"
                                size="sm"
                                variant="primary"
                                disabled={!newName.trim() || tagMut.isPending}
                            >
                                Save &amp; Tag
                            </Button>
                        </form>
                    )}
                </div>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
                <div className="hidden items-center gap-1.5 text-[11px] text-[var(--text-muted)] md:flex">
                    <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] shadow-[0_1px_0_var(--border-strong)]">
                        ←
                    </kbd>
                    <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] shadow-[0_1px_0_var(--border-strong)]">
                        →
                    </kbd>
                    <span>step clips</span>
                </div>
                <div className="flex w-full items-center justify-end gap-2 md:w-auto">
                    <Button size="sm" variant="secondary" onClick={onClose}>
                        Done
                    </Button>
                    {clipIdx < totalClips - 1 && (
                        <Button size="sm" variant="primary" onClick={onNext}>
                            Next Clip <ChevronRight className="h-3.5 w-3.5" />
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
}

export function ClipTagStudioModal({ clips, initialIndex, onClose }: ClipTagStudioModalProps) {
    const [clipIdx, setClipIdx] = useState(() =>
        Math.max(0, Math.min(initialIndex, Math.max(0, clips.length - 1))),
    );
    const clip = clips[clipIdx];

    const goPrev = useCallback(() => {
        setClipIdx((i) => Math.max(0, i - 1));
    }, []);
    const goNext = useCallback(() => {
        setClipIdx((i) => Math.min(clips.length - 1, i + 1));
    }, [clips.length]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            const isTyping =
                target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.tagName === "SELECT";
            if (e.key === "Escape") {
                onClose();
            } else if (!isTyping && e.key === "ArrowLeft") {
                goPrev();
            } else if (!isTyping && e.key === "ArrowRight") {
                goNext();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose, goPrev, goNext]);

    if (!clip) return null;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Teach Sentinel clip tagger"
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <ClipTagStudioBody
                key={`${clip.resourceId}-${clip.eventId}`}
                clip={clip}
                clipIdx={clipIdx}
                totalClips={clips.length}
                onPrev={goPrev}
                onNext={goNext}
                onClose={onClose}
            />
        </div>
    );
}
