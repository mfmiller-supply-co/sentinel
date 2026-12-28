import { useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Bell,
    BellOff,
    Brain,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    Cpu,
    Crop,
    Moon,
    PawPrint,
    Plus,
    RefreshCw,
    Sparkles,
    Sun,
    Tag,
    Trash2,
    User,
    Users,
    X,
} from "lucide-react";
import { api, type Resource, type VisionEventMatchView, type VisionSubjectView } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { ClipTagStudioModal, type StudioClipItem } from "./ClipTagStudioModal";
import { Badge, Button } from "./ui";

const INSTALL_VISION_CMD =
    'curl -fsSL "https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/deploy/install-vision.sh" | bash';

const NOTIFY_MODES = [
    { value: "always", label: "Always", icon: Bell },
    { value: "normal", label: "Normal", icon: Bell },
    { value: "quiet", label: "Quiet Day", icon: Moon },
    { value: "mute", label: "Mute", icon: BellOff },
] as const;

function SubjectKindIcon({ kind, className = "h-3.5 w-3.5" }: { kind: string; className?: string }) {
    if (kind === "pet" || kind === "wildlife") {
        return <PawPrint className={`${className} shrink-0 text-[var(--accent)]`} />;
    }
    return <User className={`${className} shrink-0 text-[var(--accent)]`} />;
}

function TrainingProgressBar({
    total,
    dayCount,
    nightCount,
}: {
    total: number;
    dayCount: number;
    nightCount: number;
}) {
    const pct = Math.min(100, Math.round((total / 6) * 100));
    const statusLabel =
        total === 0 ? "Needs photos" : total < 3 ? "Learning" : total < 6 ? "Good" : "Trained";
    const barColor =
        total >= 6 ? "bg-[var(--status-ok)]" : total >= 3 ? "bg-[var(--accent)]" : "bg-[var(--status-warn)]";
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-[var(--text-secondary)]">
                    {statusLabel} · {total} {total === 1 ? "shot" : "shots"}
                </span>
                <div className="flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-0.5">
                        <Sun className="h-3 w-3 text-[var(--status-warn)]" />
                        {dayCount}
                    </span>
                    <span className="inline-flex items-center gap-0.5">
                        <Moon className="h-3 w-3 text-[var(--status-info)]" />
                        {nightCount}
                    </span>
                </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                    style={{ width: `${pct}%` }}
                    className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                />
            </div>
        </div>
    );
}

function SubjectSamplesDrawer({ subjectId }: { subjectId: string }) {
    const qc = useQueryClient();
    const { data: samples = [], isLoading } = useQuery({
        queryKey: ["vision-samples", subjectId],
        queryFn: () => api.listVisionSubjectSamples(subjectId),
        staleTime: 10_000,
    });

    const delMut = useMutation({
        mutationFn: (sampleId: string) => api.deleteVisionSample(sampleId),
        onSuccess: () => {
            hapticTap("light");
            toast.ok("Removed learned snapshot");
            void qc.invalidateQueries({ queryKey: ["vision-samples", subjectId] });
            void qc.invalidateQueries({ queryKey: ["vision-subjects"] });
            void qc.invalidateQueries({ queryKey: ["vision-status"] });
        },
        onError: (err: Error) => toast.err(err.message),
    });

    if (isLoading) {
        return <div className="py-3 text-xs text-[var(--text-muted)]">Loading learned crops…</div>;
    }
    if (samples.length === 0) {
        return (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-3 py-3 text-xs text-[var(--text-muted)]">
                No snapshots learned yet. Tap{" "}
                <span className="font-semibold text-[var(--text-primary)]">Teach from Clips</span> above and
                draw a tight box around them on 3–5 solo or group clips.
            </div>
        );
    }

    return (
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8">
            {samples.map((s) => (
                <div
                    key={s.id}
                    className={`group relative overflow-hidden rounded-xl border ${
                        s.is_negative
                            ? "border-[var(--status-err)]/55 opacity-75"
                            : "border-[var(--border-subtle)]"
                    } bg-[var(--bg-canvas)]`}
                >
                    <img
                        src={s.crop_b64}
                        alt="Learned crop"
                        loading="lazy"
                        className="aspect-square w-full object-cover"
                    />
                    <span className="absolute bottom-1 left-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white">
                        {s.is_negative ? "Not" : s.lighting === "night_ir" ? "IR" : "Day"}
                    </span>
                    <button
                        type="button"
                        disabled={delMut.isPending}
                        onClick={() => delMut.mutate(s.id)}
                        aria-label="Delete learned snapshot"
                        className="absolute top-1 right-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-black/75 text-white opacity-90 transition hover:bg-[var(--status-err)]"
                    >
                        <Trash2 className="h-2.5 w-2.5" />
                    </button>
                </div>
            ))}
        </div>
    );
}

export function VisualMemoryPanel({ cameras = [] }: { cameras?: Resource[] }) {
    const qc = useQueryClient();
    const [showAddForm, setShowAddForm] = useState(false);
    const [newName, setNewName] = useState("");
    const [newKind, setNewKind] = useState<"person" | "pet" | "wildlife" | "regular">("pet");
    const [expandedSubjectId, setExpandedSubjectId] = useState<string | null>(null);
    const [studioState, setStudioState] = useState<{
        clips: StudioClipItem[];
        index: number;
    } | null>(null);
    const [clipAnchorNow] = useState(() => Date.now());

    const { data: status } = useQuery({
        queryKey: ["vision-status"],
        queryFn: () => api.getVisionStatus(),
        staleTime: 15_000,
    });

    const { data: subjects = [] } = useQuery({
        queryKey: ["vision-subjects"],
        queryFn: () => api.listVisionSubjects(),
        staleTime: 15_000,
    });

    const { data: recentMatches = [] } = useQuery({
        queryKey: ["vision-matches", "review"],
        queryFn: () => api.listVisionMatches({ limit: 80 }),
        staleTime: 15_000,
    });

    // Pull last 72h of clips across cameras so users can bootstrap & teach right inside Memory
    const windowStart = clipAnchorNow - 72 * 3_600 * 1000;
    const clipQueries = useQueries({
        queries: cameras.slice(0, 8).map((cam) => ({
            queryKey: ["vision-memory-clips", cam.id, windowStart],
            queryFn: () => api.cameraTimeline(cam.id, windowStart, clipAnchorNow),
            staleTime: 60_000,
            retry: false,
        })),
    });

    const matchesByEventId = useMemo(() => {
        const map = new Map<string, VisionEventMatchView[]>();
        for (const m of recentMatches) {
            const list = map.get(m.event_id);
            if (list) list.push(m);
            else map.set(m.event_id, [m]);
        }
        return map;
    }, [recentMatches]);

    const recentTaggableClips = useMemo<StudioClipItem[]>(() => {
        const out: StudioClipItem[] = [];
        cameras.slice(0, 8).forEach((cam, idx) => {
            const rows = clipQueries[idx]?.data ?? [];
            for (const ev of rows) {
                const smart = ev.smart_detect_types.map((s) => s.toLowerCase());
                const isPerson = smart.includes("person") || smart.includes("face");
                const isAnimal = smart.includes("animal");
                if (!isPerson && !isAnimal) continue;
                out.push({
                    eventId: ev.id,
                    resourceId: cam.id,
                    cameraName: cam.name,
                    startMs: ev.start_ms,
                    detectionKind: isAnimal && !isPerson ? "animal" : "person",
                    detectedBoxes: ev.detected_boxes ?? [],
                    hasThumbnail: ev.has_thumbnail,
                });
            }
        });
        out.sort((a, b) => b.startMs - a.startMs);
        return out;
    }, [cameras, clipQueries]);

    const untaggedRecentClips = useMemo(
        () =>
            recentTaggableClips.filter((c) => {
                const ms = matchesByEventId.get(c.eventId) ?? [];
                return !ms.some((m) => m.status === "confirmed" || m.status === "auto_matched");
            }),
        [recentTaggableClips, matchesByEventId],
    );

    const reviewQueue: VisionEventMatchView[] = useMemo(
        () => recentMatches.filter((m) => m.status === "unknown" || m.status === "suggested").slice(0, 8),
        [recentMatches],
    );

    const invalidateAll = () => {
        void qc.invalidateQueries({ queryKey: ["vision-status"] });
        void qc.invalidateQueries({ queryKey: ["vision-subjects"] });
        void qc.invalidateQueries({ queryKey: ["vision-matches"] });
        void qc.invalidateQueries({ queryKey: ["vision-gallery-matches"] });
    };

    const syncHouseholdMut = useMutation({
        mutationFn: () => api.syncHouseholdVisionSubjects(),
        onSuccess: (list) => {
            hapticTap("success");
            toast.ok(`Synced ${list.length} household subjects`);
            invalidateAll();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const saveSubjectMut = useMutation({
        mutationFn: (body: {
            id?: string | null;
            name: string;
            kind: string;
            notify_mode: string;
            household_member_id?: string | null;
        }) => api.saveVisionSubject(body),
        onSuccess: (saved) => {
            hapticTap("light");
            toast.ok(`Saved ${saved.name}`);
            setNewName("");
            setShowAddForm(false);
            invalidateAll();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const deleteSubjectMut = useMutation({
        mutationFn: (id: string) => api.deleteVisionSubject(id),
        onSuccess: () => {
            hapticTap("light");
            toast.ok("Removed subject");
            invalidateAll();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const tagEventMut = useMutation({
        mutationFn: ({
            eventId,
            body,
        }: {
            eventId: string;
            body: Parameters<typeof api.tagVisionEvent>[1];
        }) => api.tagVisionEvent(eventId, body),
        onSuccess: (res) => {
            hapticTap("success");
            if (res.status === "ignored") {
                toast.ok("Dismissed");
            } else if (res.subject_name) {
                toast.ok(`Taught Sentinel: ${res.subject_name}`);
            }
            invalidateAll();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const reindexMut = useMutation({
        mutationFn: () => api.reindexVisionSamples(),
        onSuccess: (rep) => {
            hapticTap("success");
            toast.ok(`Re-indexed ${rep.reindexed}/${rep.total_samples} crops with ${rep.embedder_id}`);
            invalidateAll();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const openQuickTeach = (clipsToUse: StudioClipItem[], index = 0) => {
        if (clipsToUse.length === 0) {
            toast.ok("No recent person or animal clips found in the last 3 days");
            return;
        }
        hapticTap("light");
        setStudioState({ clips: clipsToUse, index });
    };

    const quickStripClips = (
        untaggedRecentClips.length > 0 ? untaggedRecentClips : recentTaggableClips
    ).slice(0, 12);

    return (
        <div className="space-y-4">
            {/* Hero Status & Action Bar */}
            <section className="sentinel-surface-card space-y-3.5 rounded-2xl p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Brain className="h-5 w-5" />
                        </span>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Visual Memory
                                </h2>
                                {status?.onnx_sidecar_ready ? (
                                    <Badge tone="ok">
                                        <Cpu className="h-3 w-3" /> ONNX Neural Ready
                                    </Badge>
                                ) : (
                                    <Badge tone="info">Built-in Descriptor</Badge>
                                )}
                            </div>
                            <p className="text-xs text-[var(--text-muted)]">
                                100% local · multi-subject per-box recognition for people &amp; pets
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                        {recentTaggableClips.length > 0 && (
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => openQuickTeach(quickStripClips, 0)}
                            >
                                <Crop className="h-3.5 w-3.5" />
                                Teach from Clips
                                {untaggedRecentClips.length > 0 ? ` (${untaggedRecentClips.length})` : ""}
                            </Button>
                        )}
                        {(status?.needs_reindex_count ?? 0) > 0 && (
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={reindexMut.isPending}
                                onClick={() => reindexMut.mutate()}
                            >
                                <RefreshCw
                                    className={`h-3.5 w-3.5 ${reindexMut.isPending ? "animate-spin" : ""}`}
                                />
                                Upgrade {status?.needs_reindex_count}
                            </Button>
                        )}
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={syncHouseholdMut.isPending}
                            onClick={() => syncHouseholdMut.mutate()}
                        >
                            <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Import Household
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setShowAddForm((v) => !v)}>
                            <Plus className="h-3.5 w-3.5" />
                            Add
                        </Button>
                    </div>
                </div>

                {/* Compact 3-Metric Telemetry Strip */}
                <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-3 py-2">
                        <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                            People &amp; Pets
                        </div>
                        <div className="font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                            {status?.subject_count ?? subjects.length}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-3 py-2">
                        <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                            Learned Shots
                        </div>
                        <div className="font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                            {status?.sample_count ?? 0}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-3 py-2">
                        <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                            Ready to Teach
                        </div>
                        <div className="font-mono text-lg font-semibold tabular-nums text-[var(--accent)]">
                            {Math.max(reviewQueue.length, untaggedRecentClips.length)}
                        </div>
                    </div>
                </div>

                {/* Inline Add Subject Form */}
                {showAddForm && (
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            const trimmed = newName.trim();
                            if (!trimmed) return;
                            saveSubjectMut.mutate({ name: trimmed, kind: newKind, notify_mode: "normal" });
                        }}
                        className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-2.5"
                    >
                        <input
                            type="text"
                            value={newName}
                            onChange={(e) => setNewName(e.target.value)}
                            placeholder="Add person, pet, or regular (e.g. Milo)…"
                            autoFocus
                            className="h-9 min-w-[180px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <select
                            value={newKind}
                            onChange={(e) =>
                                setNewKind(e.target.value as "person" | "pet" | "wildlife" | "regular")
                            }
                            aria-label="Subject type"
                            className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)]"
                        >
                            <option value="pet">Pet</option>
                            <option value="person">Person</option>
                            <option value="wildlife">Wildlife</option>
                            <option value="regular">Regular / Delivery</option>
                        </select>
                        <Button
                            type="submit"
                            size="sm"
                            variant="primary"
                            disabled={!newName.trim() || saveSubjectMut.isPending}
                        >
                            <Plus className="h-3.5 w-3.5" /> Save
                        </Button>
                    </form>
                )}

                {status && !status.onnx_sidecar_ready && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3 text-xs text-[var(--text-secondary)]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--text-primary)]">
                                Optional: Enable Neural ONNX Recognition (DINOv2-small q8, ~120 MB RAM)
                            </span>
                            <button
                                type="button"
                                onClick={() => {
                                    void navigator.clipboard?.writeText(INSTALL_VISION_CMD);
                                    toast.ok("Copied host install command");
                                }}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                            >
                                <Copy className="h-3 w-3" /> Copy Installer
                            </button>
                        </div>
                        <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                            Built-in recognition works out of the box. For high-accuracy pet &amp; person
                            matching across angles and night IR, run on your Sentinel host:
                        </p>
                        <pre className="mt-2 overflow-x-auto rounded-lg bg-[var(--bg-terminal)] px-2.5 py-2 font-mono text-[11px] text-[var(--text-primary)]">
                            {INSTALL_VISION_CMD}
                        </pre>
                    </div>
                )}
            </section>

            {/* Fast Visual Strip: Teach from Recent Camera Clips */}
            {quickStripClips.length > 0 && (
                <section className="sentinel-surface-card space-y-3 rounded-2xl p-4">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                {untaggedRecentClips.length > 0
                                    ? "Quick-Teach from Recent Clips"
                                    : "Recent People & Pet Clips"}
                            </h3>
                            <Badge tone="accent">{quickStripClips.length}</Badge>
                        </div>
                        <button
                            type="button"
                            onClick={() => openQuickTeach(quickStripClips, 0)}
                            className="cursor-pointer text-xs font-semibold text-[var(--accent)] hover:underline"
                        >
                            Start Batch Tagging →
                        </button>
                    </div>

                    <p className="text-[11.5px] text-[var(--text-muted)]">
                        Tap any clip to open the Crop Studio — drag a box around each person or dog to teach
                        multiple subjects from the same frame.
                    </p>

                    <div className="no-scrollbar -mx-1 flex gap-2.5 overflow-x-auto px-1 pb-1">
                        {quickStripClips.map((clip, idx) => {
                            const ms = matchesByEventId.get(clip.eventId) ?? [];
                            const taggedNames = ms
                                .filter(
                                    (m) =>
                                        m.subject_name &&
                                        (m.status === "confirmed" || m.status === "auto_matched"),
                                )
                                .map((m) => m.subject_name as string);
                            return (
                                <button
                                    key={`${clip.resourceId}-${clip.eventId}`}
                                    type="button"
                                    onClick={() => openQuickTeach(quickStripClips, idx)}
                                    className="group relative w-44 shrink-0 cursor-pointer overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-left transition hover:border-[var(--accent)] active:scale-[0.98]"
                                >
                                    <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
                                        <img
                                            src={`/api/v1/resources/${encodeURIComponent(clip.resourceId)}/events/${encodeURIComponent(clip.eventId)}/thumbnail`}
                                            alt={clip.cameraName}
                                            loading="lazy"
                                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                                        />
                                        <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-semibold text-white">
                                            {clip.detectionKind === "animal" ? (
                                                <PawPrint className="h-2.5 w-2.5" />
                                            ) : (
                                                <User className="h-2.5 w-2.5" />
                                            )}
                                            {taggedNames.length > 0
                                                ? taggedNames.slice(0, 2).join(" & ")
                                                : clip.detectionKind === "animal"
                                                  ? "Animal"
                                                  : "Person"}
                                        </span>
                                        <span className="absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-fg)] shadow-sm">
                                            <Tag className="h-2.5 w-2.5" /> Tag
                                        </span>
                                    </div>
                                    <div className="px-2.5 py-2">
                                        <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                            {clip.cameraName}
                                        </div>
                                        <div className="font-mono text-[10px] text-[var(--text-muted)]">
                                            {new Date(clip.startMs).toLocaleTimeString([], {
                                                hour: "numeric",
                                                minute: "2-digit",
                                            })}
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Live Incoming Detections Awaiting 1-Tap Confirmation */}
            {reviewQueue.length > 0 && (
                <section className="sentinel-surface-card space-y-3 rounded-2xl p-4">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <Brain className="h-4 w-4 text-[var(--accent)]" />
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Live Detections to Confirm
                            </h3>
                            <Badge tone="warn">{reviewQueue.length}</Badge>
                        </div>
                        <span className="text-[11px] text-[var(--text-muted)]">
                            1 tap reinforces or corrects live memory
                        </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {reviewQueue.map((m) => (
                            <div
                                key={m.id}
                                className="flex flex-col gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3"
                            >
                                <div className="flex items-center gap-3">
                                    {m.crop_b64 ? (
                                        <img
                                            src={m.crop_b64}
                                            alt={`${m.detection_kind} at ${m.camera_name}`}
                                            className="h-16 w-16 shrink-0 rounded-xl border border-[var(--border-subtle)] object-cover"
                                        />
                                    ) : (
                                        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)]">
                                            <SubjectKindIcon kind={m.detection_kind} />
                                        </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                {m.camera_name}
                                            </span>
                                            <Badge tone="neutral">
                                                {m.lighting === "night_ir" ? "Night IR" : "Day"}
                                            </Badge>
                                        </div>
                                        <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                                            {m.status === "suggested" && m.subject_name
                                                ? `Looks like ${m.subject_name} (${Math.round(m.confidence * 100)}%)`
                                                : `Unknown ${m.detection_kind}`}
                                        </div>
                                        <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                            {new Date(m.event_ts_ms).toLocaleTimeString([], {
                                                hour: "numeric",
                                                minute: "2-digit",
                                            })}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            openQuickTeach(
                                                [
                                                    {
                                                        eventId: m.event_id,
                                                        resourceId: m.resource_id,
                                                        cameraName: m.camera_name,
                                                        startMs: m.event_ts_ms,
                                                        detectionKind:
                                                            m.detection_kind === "animal"
                                                                ? "animal"
                                                                : "person",
                                                    },
                                                ],
                                                0,
                                            )
                                        }
                                        title="Open full frame in Crop Studio"
                                        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                    >
                                        <Crop className="h-3.5 w-3.5" />
                                    </button>
                                </div>

                                {m.status === "suggested" && m.subject_id && m.subject_name && (
                                    <div className="flex items-center gap-1.5">
                                        <Button
                                            size="sm"
                                            variant="primary"
                                            disabled={tagEventMut.isPending}
                                            onClick={() =>
                                                tagEventMut.mutate({
                                                    eventId: m.event_id,
                                                    body: {
                                                        resource_id: m.resource_id,
                                                        match_id: m.id,
                                                        subject_id: m.subject_id,
                                                        detection_kind: m.detection_kind,
                                                        start_ms: m.event_ts_ms,
                                                    },
                                                })
                                            }
                                            className="flex-1"
                                        >
                                            <Check className="h-3.5 w-3.5" />
                                            Yes, {m.subject_name}
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled={tagEventMut.isPending}
                                            onClick={() =>
                                                tagEventMut.mutate({
                                                    eventId: m.event_id,
                                                    body: {
                                                        resource_id: m.resource_id,
                                                        match_id: m.id,
                                                        negative_subject_id: m.subject_id,
                                                        ignore: true,
                                                        detection_kind: m.detection_kind,
                                                        start_ms: m.event_ts_ms,
                                                    },
                                                })
                                            }
                                        >
                                            <X className="h-3.5 w-3.5" />
                                            Not {m.subject_name}
                                        </Button>
                                    </div>
                                )}

                                <div className="flex flex-wrap gap-1.5">
                                    {subjects.slice(0, 6).map((subj) => (
                                        <button
                                            key={subj.id}
                                            type="button"
                                            disabled={tagEventMut.isPending}
                                            onClick={() =>
                                                tagEventMut.mutate({
                                                    eventId: m.event_id,
                                                    body: {
                                                        resource_id: m.resource_id,
                                                        match_id: m.id,
                                                        subject_id: subj.id,
                                                        negative_subject_id:
                                                            m.subject_id && m.subject_id !== subj.id
                                                                ? m.subject_id
                                                                : null,
                                                        detection_kind: m.detection_kind,
                                                        start_ms: m.event_ts_ms,
                                                    },
                                                })
                                            }
                                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-95"
                                        >
                                            <SubjectKindIcon kind={subj.kind} />
                                            <span>{subj.name}</span>
                                        </button>
                                    ))}
                                    <button
                                        type="button"
                                        disabled={tagEventMut.isPending}
                                        onClick={() =>
                                            tagEventMut.mutate({
                                                eventId: m.event_id,
                                                body: {
                                                    resource_id: m.resource_id,
                                                    match_id: m.id,
                                                    ignore: true,
                                                    detection_kind: m.detection_kind,
                                                    start_ms: m.event_ts_ms,
                                                },
                                            })
                                        }
                                        className="inline-flex h-7 cursor-pointer items-center rounded-full border border-[var(--border-subtle)] px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    >
                                        Ignore
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {/* Known People & Pets Roster */}
            <section className="space-y-3">
                <div className="flex items-center justify-between px-1">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Known People &amp; Pets
                    </h3>
                    <span className="text-[11px] text-[var(--text-muted)]">
                        Per-subject push notifications
                    </span>
                </div>

                {subjects.length === 0 ? (
                    <div className="sentinel-surface-card rounded-2xl px-4 py-8 text-center">
                        <div className="mx-auto mb-2.5 flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Users className="h-5 w-5" />
                        </div>
                        <p className="text-sm font-semibold text-[var(--text-primary)]">
                            No people or pets taught yet
                        </p>
                        <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--text-muted)]">
                            Import your household or tap Teach from Clips to tag yourself and your pets in
                            seconds.
                        </p>
                        <div className="mt-4 flex flex-wrap justify-center gap-2">
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => openQuickTeach(quickStripClips, 0)}
                                disabled={quickStripClips.length === 0}
                            >
                                <Crop className="h-3.5 w-3.5" /> Teach from Clips
                            </Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={syncHouseholdMut.isPending}
                                onClick={() => syncHouseholdMut.mutate()}
                            >
                                <Users className="h-3.5 w-3.5 text-[var(--accent)]" /> Import Household
                            </Button>
                        </div>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {subjects.map((subj: VisionSubjectView) => {
                            const expanded = expandedSubjectId === subj.id;
                            const heroCrop = subj.preview_crops[0];
                            return (
                                <div
                                    key={subj.id}
                                    className="sentinel-surface-card flex flex-col justify-between gap-3 rounded-2xl p-3.5"
                                >
                                    <div className="flex items-start gap-3">
                                        {/* Avatar */}
                                        <div className="relative h-14 w-14 shrink-0">
                                            {heroCrop ? (
                                                <img
                                                    src={heroCrop}
                                                    alt={subj.name}
                                                    className="h-14 w-14 rounded-2xl border border-[var(--border-subtle)] object-cover"
                                                />
                                            ) : (
                                                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                                                    <SubjectKindIcon kind={subj.kind} className="h-6 w-6" />
                                                </div>
                                            )}
                                            <span className="absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] shadow-xs">
                                                <SubjectKindIcon kind={subj.kind} className="h-3 w-3" />
                                            </span>
                                        </div>

                                        {/* Name & Strength */}
                                        <div className="min-w-0 flex-1 space-y-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <div className="flex min-w-0 items-center gap-1.5">
                                                    <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                                                        {subj.name}
                                                    </span>
                                                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium capitalize text-[var(--text-muted)]">
                                                        {subj.kind}
                                                    </span>
                                                </div>
                                                <div className="flex shrink-0 items-center gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            setExpandedSubjectId(expanded ? null : subj.id)
                                                        }
                                                        aria-label={`Inspect ${subj.name} learned snapshots`}
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                    >
                                                        {expanded ? (
                                                            <ChevronUp className="h-3.5 w-3.5" />
                                                        ) : (
                                                            <ChevronDown className="h-3.5 w-3.5" />
                                                        )}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={deleteSubjectMut.isPending}
                                                        onClick={() => deleteSubjectMut.mutate(subj.id)}
                                                        aria-label={`Delete ${subj.name}`}
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--status-err)]/50 hover:text-[var(--status-err)]"
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                    </button>
                                                </div>
                                            </div>

                                            <TrainingProgressBar
                                                total={subj.sample_count}
                                                dayCount={subj.day_sample_count ?? subj.sample_count}
                                                nightCount={subj.night_ir_sample_count ?? 0}
                                            />
                                        </div>
                                    </div>

                                    {/* Segmented Alert Mode Selector */}
                                    <div className="grid grid-cols-4 gap-1 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 p-1">
                                        {NOTIFY_MODES.map((m) => {
                                            const active = subj.notify_mode === m.value;
                                            return (
                                                <button
                                                    key={m.value}
                                                    type="button"
                                                    disabled={saveSubjectMut.isPending}
                                                    onClick={() => {
                                                        if (active) return;
                                                        saveSubjectMut.mutate({
                                                            id: subj.id,
                                                            name: subj.name,
                                                            kind: subj.kind,
                                                            household_member_id: subj.household_member_id,
                                                            notify_mode: m.value,
                                                        });
                                                    }}
                                                    className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold transition active:scale-95 ${
                                                        active
                                                            ? m.value === "mute"
                                                                ? "bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs"
                                                                : "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    {m.label}
                                                </button>
                                            );
                                        })}
                                    </div>

                                    {expanded && (
                                        <div className="border-t border-[var(--border-subtle)]/65 pt-2.5">
                                            <SubjectSamplesDrawer subjectId={subj.id} />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>

            {studioState && (
                <ClipTagStudioModal
                    clips={studioState.clips}
                    initialIndex={studioState.index}
                    onClose={() => setStudioState(null)}
                />
            )}
        </div>
    );
}
