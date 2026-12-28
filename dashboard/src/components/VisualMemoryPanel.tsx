import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Bell,
    BellOff,
    Brain,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    Cpu,
    Moon,
    PawPrint,
    Plus,
    RefreshCw,
    Sparkles,
    Trash2,
    User,
    Users,
    X,
} from "lucide-react";
import { api, type VisionEventMatchView, type VisionSubjectView } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

const INSTALL_VISION_CMD =
    'curl -fsSL "https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/deploy/install-vision.sh" | bash';

const NOTIFY_MODES = [
    { value: "always", label: "Always Alert" },
    { value: "normal", label: "Normal" },
    { value: "quiet", label: "Quiet Day" },
    { value: "mute", label: "Mute" },
] as const;

function SubjectKindIcon({ kind }: { kind: string }) {
    if (kind === "pet" || kind === "wildlife") {
        return <PawPrint className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
    }
    return <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
}

function NotifyModeBadge({ mode }: { mode: string }) {
    if (mode === "mute") {
        return (
            <Badge tone="neutral">
                <BellOff className="h-3 w-3" /> Muted
            </Badge>
        );
    }
    if (mode === "quiet") {
        return (
            <Badge tone="info">
                <Moon className="h-3 w-3" /> Quiet Day
            </Badge>
        );
    }
    if (mode === "always") {
        return (
            <Badge tone="warn">
                <Bell className="h-3 w-3" /> Always Alert
            </Badge>
        );
    }
    return <Badge tone="ok">Normal Alerts</Badge>;
}

function SubjectSamplesGrid({ subjectId, onDeleted }: { subjectId: string; onDeleted: () => void }) {
    const { data: samples = [], isLoading } = useQuery({
        queryKey: ["vision-samples", subjectId],
        queryFn: () => api.listVisionSubjectSamples(subjectId),
    });

    const delMut = useMutation({
        mutationFn: (sampleId: string) => api.deleteVisionSample(sampleId),
        onSuccess: () => {
            toast.ok("Removed learned snapshot");
            onDeleted();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not delete sample"),
    });

    if (isLoading) {
        return <div className="py-3 text-xs text-[var(--text-muted)]">Loading learned crops…</div>;
    }
    if (samples.length === 0) {
        return (
            <div className="py-2 text-xs text-[var(--text-muted)]">
                No visual snapshots saved yet. Tag a detection clip below or in the Clips tab to start
                teaching Sentinel.
            </div>
        );
    }

    return (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6">
            {samples.map((s) => (
                <div
                    key={s.id}
                    className={`group relative overflow-hidden rounded-xl border ${
                        s.is_negative
                            ? "border-[var(--status-err)]/50 opacity-75"
                            : "border-[var(--border-subtle)]"
                    } bg-[var(--bg-canvas)]`}
                >
                    <img
                        src={s.crop_b64}
                        alt="Learned crop"
                        loading="lazy"
                        className="aspect-square w-full object-cover"
                    />
                    <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-white">
                        {s.is_negative ? "Not this" : s.lighting === "night_ir" ? "IR" : "Day"}
                    </span>
                    <button
                        type="button"
                        disabled={delMut.isPending}
                        onClick={() => delMut.mutate(s.id)}
                        aria-label="Delete learned snapshot"
                        className="absolute top-1 right-1 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white opacity-90 transition hover:bg-[var(--status-err)]"
                    >
                        <Trash2 className="h-3 w-3" />
                    </button>
                </div>
            ))}
        </div>
    );
}

export function VisualMemoryPanel() {
    const qc = useQueryClient();
    const [newName, setNewName] = useState("");
    const [newKind, setNewKind] = useState<"person" | "pet" | "wildlife" | "regular">("pet");
    const [newNotify, setNewNotify] = useState<"always" | "normal" | "quiet" | "mute">("mute");
    const [expandedSubjectId, setExpandedSubjectId] = useState<string | null>(null);
    const [inlineNewForEvent, setInlineNewForEvent] = useState<string | null>(null);
    const [inlineNewName, setInlineNewName] = useState("");

    const { data: status } = useQuery({
        queryKey: ["vision-status"],
        queryFn: api.getVisionStatus,
        staleTime: 30_000,
    });
    const { data: subjects = [] } = useQuery({
        queryKey: ["vision-subjects"],
        queryFn: api.listVisionSubjects,
        staleTime: 20_000,
    });
    const { data: recentMatches = [] } = useQuery({
        queryKey: ["vision-matches", "recent"],
        queryFn: () => api.listVisionMatches({ limit: 40 }),
        staleTime: 20_000,
    });

    const refreshAll = () => {
        void qc.invalidateQueries({ queryKey: ["vision-status"] });
        void qc.invalidateQueries({ queryKey: ["vision-subjects"] });
        void qc.invalidateQueries({ queryKey: ["vision-matches"] });
        void qc.invalidateQueries({ queryKey: ["vision-samples"] });
    };

    const saveSubjectMut = useMutation({
        mutationFn: api.saveVisionSubject,
        onSuccess: (saved) => {
            hapticTap("success");
            toast.ok(`Saved "${saved.name}"`);
            setNewName("");
            refreshAll();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save subject"),
    });

    const deleteSubjectMut = useMutation({
        mutationFn: api.deleteVisionSubject,
        onSuccess: () => {
            toast.ok("Deleted subject");
            refreshAll();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Delete failed"),
    });

    const syncHouseholdMut = useMutation({
        mutationFn: api.syncHouseholdVisionSubjects,
        onSuccess: (list) => {
            hapticTap("success");
            toast.ok(`Synced household members (${list.length} total subjects)`);
            refreshAll();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Sync failed"),
    });

    const tagEventMut = useMutation({
        mutationFn: (vars: { eventId: string; body: Parameters<typeof api.tagVisionEvent>[1] }) =>
            api.tagVisionEvent(vars.eventId, vars.body),
        onSuccess: (updated) => {
            hapticTap("success");
            toast.ok(
                updated.status === "ignored"
                    ? "Ignored clip"
                    : `Learned "${updated.subject_name ?? "subject"}" from clip`,
            );
            setInlineNewForEvent(null);
            setInlineNewName("");
            refreshAll();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Tagging failed"),
    });

    const reindexMut = useMutation({
        mutationFn: api.reindexVisionSamples,
        onSuccess: (rep) => {
            hapticTap("success");
            toast.ok(`Re-indexed ${rep.reindexed}/${rep.total_samples} samples with ${rep.embedder_id}`);
            refreshAll();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Re-index failed"),
    });

    const reviewQueue: VisionEventMatchView[] = recentMatches.filter(
        (m) => m.status === "unknown" || m.status === "suggested",
    );

    const handleQuickNotifyChange = (subj: VisionSubjectView, nextMode: string) => {
        hapticTap("light");
        saveSubjectMut.mutate({
            id: subj.id,
            name: subj.name,
            kind: subj.kind,
            household_member_id: subj.household_member_id ?? null,
            notify_mode: nextMode,
            notes: subj.notes ?? null,
        });
    };

    return (
        <div className="space-y-4">
            {/* Local Vision Engine Status Card */}
            <section className="sentinel-surface-card space-y-3 rounded-2xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Brain className="h-4.5 w-4.5" />
                        </span>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                                    Local Visual Memory
                                </h2>
                                {status?.onnx_sidecar_ready ? (
                                    <Badge tone="ok">
                                        <Cpu className="h-3 w-3" /> ONNX Neural Ready
                                    </Badge>
                                ) : (
                                    <Badge tone="info">Built-in Fast Descriptor</Badge>
                                )}
                            </div>
                            <p className="text-xs text-[var(--text-muted)]">
                                100% local on this host · {status?.subject_count ?? subjects.length} known
                                people/pets · {status?.sample_count ?? 0} learned snapshots
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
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
                                Upgrade {status?.needs_reindex_count} Samples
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
                    </div>
                </div>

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
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:border-[var(--accent)]"
                            >
                                <Copy className="h-3 w-3" /> Copy command
                            </button>
                        </div>
                        <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                            Built-in recognition works right now. For much higher pet &amp; person accuracy
                            across angles and night IR, run on your Sentinel host:
                        </p>
                        <pre className="mt-1.5 overflow-x-auto rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)]">
                            {INSTALL_VISION_CMD}
                        </pre>
                    </div>
                )}
            </section>

            {/* 1-Tap Teaching Queue (Recent Unknown & Suggested Detections) */}
            {reviewQueue.length > 0 && (
                <section className="sentinel-surface-card space-y-3 rounded-2xl p-4">
                    <div className="flex items-center justify-between gap-2">
                        <div>
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Teach Sentinel ({reviewQueue.length} recent)
                            </h3>
                            <p className="text-xs text-[var(--text-muted)]">
                                Tap who is in each clip — every tap improves daylight &amp; night IR matching.
                            </p>
                        </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {reviewQueue.slice(0, 9).map((m) => {
                            const matchingSubjects = subjects.filter((s) =>
                                m.detection_kind === "animal"
                                    ? s.kind === "pet" || s.kind === "wildlife"
                                    : s.kind === "person" || s.kind === "regular",
                            );
                            const chipSubjects = matchingSubjects.length > 0 ? matchingSubjects : subjects;
                            return (
                                <div
                                    key={m.event_id}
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
                                    </div>

                                    {/* Confirm / Reject Suggested Match */}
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

                                    {/* 1-Tap Subject Chips */}
                                    <div className="flex flex-wrap gap-1.5">
                                        {chipSubjects.slice(0, 6).map((subj) => (
                                            <button
                                                key={subj.id}
                                                type="button"
                                                disabled={tagEventMut.isPending}
                                                onClick={() =>
                                                    tagEventMut.mutate({
                                                        eventId: m.event_id,
                                                        body: {
                                                            resource_id: m.resource_id,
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
                                            onClick={() => {
                                                setInlineNewForEvent(
                                                    inlineNewForEvent === m.event_id ? null : m.event_id,
                                                );
                                                setInlineNewName("");
                                            }}
                                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-dashed border-[var(--border-strong)] px-2.5 text-[11px] font-semibold text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                        >
                                            <Plus className="h-3 w-3" /> New
                                        </button>
                                        <button
                                            type="button"
                                            disabled={tagEventMut.isPending}
                                            onClick={() =>
                                                tagEventMut.mutate({
                                                    eventId: m.event_id,
                                                    body: {
                                                        resource_id: m.resource_id,
                                                        ignore: true,
                                                        detection_kind: m.detection_kind,
                                                        start_ms: m.event_ts_ms,
                                                    },
                                                })
                                            }
                                            className="inline-flex h-7 cursor-pointer items-center rounded-full px-2 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        >
                                            Ignore
                                        </button>
                                    </div>

                                    {inlineNewForEvent === m.event_id && (
                                        <div className="flex gap-1.5 pt-1">
                                            <input
                                                value={inlineNewName}
                                                onChange={(e) => setInlineNewName(e.target.value)}
                                                placeholder="Name (e.g. Milo, Matt, Deer)"
                                                className="h-8 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                            />
                                            <Button
                                                size="sm"
                                                variant="primary"
                                                disabled={!inlineNewName.trim() || tagEventMut.isPending}
                                                onClick={() =>
                                                    tagEventMut.mutate({
                                                        eventId: m.event_id,
                                                        body: {
                                                            resource_id: m.resource_id,
                                                            create_subject_name: inlineNewName.trim(),
                                                            create_subject_kind:
                                                                m.detection_kind === "animal"
                                                                    ? "pet"
                                                                    : "person",
                                                            detection_kind: m.detection_kind,
                                                            start_ms: m.event_ts_ms,
                                                        },
                                                    })
                                                }
                                            >
                                                Save
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Known People & Pets Roster + Per-Subject Alert Rules */}
            <section className="sentinel-surface-card space-y-3.5 rounded-2xl p-4">
                <div>
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Known People &amp; Pets ({subjects.length})
                    </h3>
                    <p className="text-xs text-[var(--text-muted)]">
                        Set per-person or per-pet push rules — e.g. Mute your own pets &amp; family while
                        keeping Unknown alerts active.
                    </p>
                </div>

                {/* Quick Add Subject Form */}
                <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
                    <input
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="Add person or pet (e.g. Matt, Milo, Delivery)…"
                        className="h-9 min-w-[170px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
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
                    <select
                        value={newNotify}
                        onChange={(e) =>
                            setNewNotify(e.target.value as "always" | "normal" | "quiet" | "mute")
                        }
                        aria-label="Alert rule"
                        className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)]"
                    >
                        {NOTIFY_MODES.map((m) => (
                            <option key={m.value} value={m.value}>
                                {m.label}
                            </option>
                        ))}
                    </select>
                    <Button
                        size="sm"
                        variant="primary"
                        disabled={!newName.trim() || saveSubjectMut.isPending}
                        onClick={() =>
                            saveSubjectMut.mutate({
                                name: newName.trim(),
                                kind: newKind,
                                notify_mode: newNotify,
                            })
                        }
                    >
                        <Plus className="h-3.5 w-3.5" /> Add
                    </Button>
                </div>

                {subjects.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--border-strong)] p-5 text-center text-xs text-[var(--text-muted)]">
                        <Sparkles className="mx-auto mb-1.5 h-5 w-5 text-[var(--accent)]" />
                        Tap <strong>Import Household</strong> above or add your pets &amp; family members,
                        then tag a few detection clips in the <strong>Clips</strong> tab so Sentinel learns
                        them.
                    </div>
                ) : (
                    <div className="space-y-2.5">
                        {subjects.map((subj) => {
                            const expanded = expandedSubjectId === subj.id;
                            return (
                                <div
                                    key={subj.id}
                                    className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3"
                                >
                                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                                        <button
                                            type="button"
                                            onClick={() => setExpandedSubjectId(expanded ? null : subj.id)}
                                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                                        >
                                            {subj.preview_crops[0] ? (
                                                <img
                                                    src={subj.preview_crops[0]}
                                                    alt={subj.name}
                                                    className="h-11 w-11 shrink-0 rounded-xl border border-[var(--border-subtle)] object-cover"
                                                />
                                            ) : (
                                                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)]">
                                                    <SubjectKindIcon kind={subj.kind} />
                                                </span>
                                            )}
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                                                        {subj.name}
                                                    </span>
                                                    <Badge tone="neutral">{subj.kind}</Badge>
                                                    <NotifyModeBadge mode={subj.notify_mode} />
                                                </div>
                                                <div className="mt-0.5 flex items-center gap-1 text-xs text-[var(--text-muted)]">
                                                    <span>
                                                        {subj.sample_count} learned snapshot
                                                        {subj.sample_count === 1 ? "" : "s"}
                                                    </span>
                                                    {expanded ? (
                                                        <ChevronUp className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <ChevronDown className="h-3.5 w-3.5" />
                                                    )}
                                                </div>
                                            </div>
                                        </button>

                                        <div className="flex items-center gap-1.5">
                                            <select
                                                value={subj.notify_mode}
                                                onChange={(e) =>
                                                    handleQuickNotifyChange(subj, e.target.value)
                                                }
                                                aria-label={`Alert mode for ${subj.name}`}
                                                className="h-8 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)]"
                                            >
                                                {NOTIFY_MODES.map((m) => (
                                                    <option key={m.value} value={m.value}>
                                                        {m.label}
                                                    </option>
                                                ))}
                                            </select>
                                            <button
                                                type="button"
                                                onClick={() => deleteSubjectMut.mutate(subj.id)}
                                                aria-label={`Delete ${subj.name}`}
                                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                    </div>

                                    {expanded && (
                                        <div className="border-t border-[var(--border-subtle)]/70 pt-2.5">
                                            <SubjectSamplesGrid subjectId={subj.id} onDeleted={refreshAll} />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>
        </div>
    );
}
