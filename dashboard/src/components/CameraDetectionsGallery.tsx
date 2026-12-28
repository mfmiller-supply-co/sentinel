import { useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
    Bell,
    Car,
    Download,
    Film,
    Loader2,
    Package,
    PawPrint,
    Play,
    RefreshCw,
    Tag,
    User,
} from "lucide-react";
import {
    api,
    type CameraTimelineEvent,
    type DetectedObjectBox,
    type Resource,
    type VisionEventMatchView,
} from "../api/client";
import { hapticTap, shareNativeOrCopy } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { ClipTagStudioModal, type StudioClipItem } from "./ClipTagStudioModal";

type ClipKind = "person" | "package" | "vehicle" | "animal" | "ring" | "motion";
type ClipFilter = "all" | "smart" | "person" | "package" | "vehicle" | "animal" | "ring";

interface GalleryClip {
    id: string;
    camera: Resource;
    startMs: number;
    endMs: number | null;
    hasThumbnail: boolean;
    detectedBoxes: DetectedObjectBox[];
    kind: ClipKind;
    label: string;
    color: string;
}

function summarizeMatchesLabel(
    matches: VisionEventMatchView[],
    fallbackLabel: string,
): { label: string; isConfirmed: boolean; count: number } {
    const confirmed: string[] = [];
    const suggested: string[] = [];
    const seen = new Set<string>();
    for (const m of matches) {
        if (!m.subject_name) continue;
        const key = m.subject_id ?? m.subject_name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (m.status === "confirmed" || m.status === "auto_matched") {
            confirmed.push(m.subject_name);
        } else if (m.status === "suggested") {
            suggested.push(m.subject_name);
        }
    }
    const firstConfirmed = confirmed[0];
    if (confirmed.length === 1 && firstConfirmed) {
        return { label: firstConfirmed, isConfirmed: true, count: 1 };
    }
    if (confirmed.length === 2 && firstConfirmed && confirmed[1]) {
        return { label: `${firstConfirmed} & ${confirmed[1]}`, isConfirmed: true, count: 2 };
    }
    if (confirmed.length > 2 && firstConfirmed) {
        return {
            label: `${firstConfirmed} +${confirmed.length - 1}`,
            isConfirmed: true,
            count: confirmed.length,
        };
    }
    const firstSuggested = suggested[0];
    if (firstSuggested) {
        return { label: `${firstSuggested}?`, isConfirmed: false, count: suggested.length };
    }
    return { label: fallbackLabel, isConfirmed: false, count: 0 };
}

function classifyEvent(ev: CameraTimelineEvent): {
    kind: ClipKind;
    label: string;
    color: string;
} {
    if (ev.event_type === "ring") {
        return { kind: "ring", label: "Doorbell", color: "var(--status-err)" };
    }
    const smart = ev.smart_detect_types.map((s) => s.toLowerCase());
    if (smart.includes("person")) {
        return { kind: "person", label: "Person", color: "var(--accent)" };
    }
    if (smart.includes("package")) {
        return { kind: "package", label: "Package", color: "var(--status-ok)" };
    }
    if (smart.includes("vehicle")) {
        return { kind: "vehicle", label: "Vehicle", color: "var(--status-info)" };
    }
    if (smart.includes("animal")) {
        return { kind: "animal", label: "Animal", color: "var(--chart-6)" };
    }
    return { kind: "motion", label: "Motion", color: "var(--status-warn)" };
}

function ClipGlyph({ kind }: { kind: ClipKind }) {
    switch (kind) {
        case "person":
            return <User className="h-3 w-3" />;
        case "package":
            return <Package className="h-3 w-3" />;
        case "vehicle":
            return <Car className="h-3 w-3" />;
        case "animal":
            return <PawPrint className="h-3 w-3" />;
        case "ring":
            return <Bell className="h-3 w-3" />;
        default:
            return <Film className="h-3 w-3" />;
    }
}

function formatDuration(startMs: number, endMs?: number | null): string {
    if (!endMs || endMs <= startMs) return "Clip";
    const secs = Math.max(1, Math.round((endMs - startMs) / 1000));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function formatRelativeClock(ms: number, nowMs: number): string {
    const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
    const clock = new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (diffSec < 60) return `Just now · ${clock}`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago · ${clock}`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago · ${clock}`;
    const day = new Date(ms).toLocaleDateString([], { weekday: "short" });
    return `${day} · ${clock}`;
}

export function CameraDetectionsGallery({
    cameras,
    onSelectClip,
}: {
    cameras: Resource[];
    onSelectClip: (cam: Resource, timestampMs: number, eventId: string) => void;
}) {
    const [windowHours, setWindowHours] = useState<6 | 24 | 72>(24);
    const [anchorNow, setAnchorNow] = useState<number>(() => Date.now());
    const [filter, setFilter] = useState<ClipFilter>("smart");
    const [cameraId, setCameraId] = useState<string>("all");
    const [subjectFilter, setSubjectFilter] = useState<string>("all");
    const [showCount, setShowCount] = useState<number>(12);
    const [savingClipKey, setSavingClipKey] = useState<string | null>(null);
    const [studioEventId, setStudioEventId] = useState<string | null>(null);

    const { data: visionSubjects = [] } = useQuery({
        queryKey: ["vision-subjects"],
        queryFn: api.listVisionSubjects,
        staleTime: 30_000,
    });
    const { data: visionMatches = [] } = useQuery({
        queryKey: ["vision-gallery-matches"],
        queryFn: () => api.listVisionMatches({ limit: 250 }),
        staleTime: 20_000,
    });

    const matchesByEventId = useMemo(() => {
        const map = new Map<string, VisionEventMatchView[]>();
        for (const m of visionMatches) {
            const list = map.get(m.event_id);
            if (list) list.push(m);
            else map.set(m.event_id, [m]);
        }
        return map;
    }, [visionMatches]);

    const handleShareGalleryClip = async (clip: GalleryClip) => {
        const key = `${clip.camera.id}-${clip.id}`;
        if (savingClipKey) return;
        hapticTap("light");
        setSavingClipKey(key);
        try {
            const start = Math.floor(clip.startMs - 1_500);
            const rawEnd =
                clip.endMs && clip.endMs > clip.startMs ? clip.endMs + 3_000 : clip.startMs + 25_000;
            const end = Math.floor(
                Math.min(Date.now() - 500, Math.min(start + 45_000, Math.max(start + 12_000, rawEnd))),
            );
            const url = `/api/v1/resources/${encodeURIComponent(clip.camera.id)}/clip?start=${start}&end=${end}`;
            const resp = await fetch(url, { credentials: "same-origin" });
            if (!resp.ok) throw new Error(`Clip HTTP ${resp.status}`);
            const blob = await resp.blob();
            const safeName = clip.camera.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "");
            const filename = `${safeName || "camera"}-${clip.kind}-${new Date(clip.startMs).toISOString().replace(/[:.]/g, "-")}.mp4`;
            const file = new File([blob], filename, { type: "video/mp4" });
            const outcome = await shareNativeOrCopy({
                title: `${clip.camera.name} · ${clip.label}`,
                text: `Recorded ${clip.label.toLowerCase()} clip from Sentinel (${clip.camera.name})`,
                files: [file],
            });
            if (outcome === "copied") {
                const objUrl = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = objUrl;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(objUrl);
                toast.ok(`Saved ${clip.camera.name} clip`);
            }
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not export clip");
        } finally {
            setSavingClipKey(null);
        }
    };

    const windowStart = anchorNow - windowHours * 3_600 * 1000;
    const windowEnd = anchorNow;

    const targetCameras = useMemo(
        () => (cameraId === "all" ? cameras : cameras.filter((c) => c.id === cameraId)),
        [cameraId, cameras],
    );

    const queries = useQueries({
        queries: targetCameras.map((cam) => ({
            queryKey: ["camera-timeline", cam.id, windowStart, windowEnd],
            queryFn: () => api.cameraTimeline(cam.id, windowStart, windowEnd),
            staleTime: 45_000,
            retry: false,
        })),
    });

    const isLoading = queries.some((q) => q.isLoading);
    const isFetching = queries.some((q) => q.isFetching);

    const clips = useMemo<GalleryClip[]>(() => {
        const merged: GalleryClip[] = [];
        targetCameras.forEach((cam, idx) => {
            const rows = queries[idx]?.data ?? [];
            for (const ev of rows) {
                const cls = classifyEvent(ev);
                merged.push({
                    id: ev.id,
                    camera: cam,
                    startMs: ev.start_ms,
                    endMs: ev.end_ms ?? null,
                    hasThumbnail: ev.has_thumbnail,
                    detectedBoxes: ev.detected_boxes ?? [],
                    kind: cls.kind,
                    label: cls.label,
                    color: cls.color,
                });
            }
        });
        merged.sort((a, b) => b.startMs - a.startMs);
        return merged;
    }, [queries, targetCameras]);

    const countsByFilter = useMemo(() => {
        let smart = 0;
        let person = 0;
        let pkg = 0;
        let vehicle = 0;
        let animal = 0;
        let ring = 0;
        for (const c of clips) {
            if (c.kind !== "motion") smart += 1;
            if (c.kind === "person") person += 1;
            else if (c.kind === "package") pkg += 1;
            else if (c.kind === "vehicle") vehicle += 1;
            else if (c.kind === "animal") animal += 1;
            else if (c.kind === "ring") ring += 1;
        }
        return {
            smart,
            all: clips.length,
            person,
            package: pkg,
            vehicle,
            animal,
            ring,
        };
    }, [clips]);

    const filteredClips = useMemo(() => {
        const base =
            filter === "all"
                ? clips
                : filter === "smart"
                  ? clips.filter((c) => c.kind !== "motion")
                  : clips.filter((c) => c.kind === filter);
        if (subjectFilter === "all") return base;
        if (subjectFilter === "__unknown__") {
            return base.filter((c) => {
                if (c.kind !== "person" && c.kind !== "animal") return false;
                const ms = matchesByEventId.get(c.id) ?? [];
                return !ms.some((m) => m.status === "confirmed" || m.status === "auto_matched");
            });
        }
        return base.filter((c) =>
            (matchesByEventId.get(c.id) ?? []).some((m) => m.subject_id === subjectFilter),
        );
    }, [clips, filter, matchesByEventId, subjectFilter]);

    const taggableStudioClips = useMemo<StudioClipItem[]>(
        () =>
            filteredClips
                .filter(
                    (c): c is GalleryClip & { kind: "person" | "animal" } =>
                        c.kind === "person" || c.kind === "animal",
                )
                .map((c) => ({
                    eventId: c.id,
                    resourceId: c.camera.id,
                    cameraName: c.camera.name,
                    startMs: c.startMs,
                    detectionKind: c.kind,
                    detectedBoxes: c.detectedBoxes,
                    hasThumbnail: c.hasThumbnail,
                })),
        [filteredClips],
    );

    const studioInitialIndex = useMemo(() => {
        if (!studioEventId) return -1;
        return taggableStudioClips.findIndex((c) => c.eventId === studioEventId);
    }, [studioEventId, taggableStudioClips]);

    const handleRefresh = () => {
        setAnchorNow(Date.now());
        for (const q of queries) {
            void q.refetch();
        }
    };

    const visibleClips = filteredClips.slice(0, showCount);

    return (
        <div className="space-y-3">
            {/* Compact Mobile-First Filter Toolbar */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="no-scrollbar -mx-4 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                    {(
                        [
                            { id: "smart", label: "Smart", icon: null },
                            { id: "all", label: "All", icon: null },
                            { id: "person", label: "Person", icon: "person" as const },
                            { id: "package", label: "Package", icon: "package" as const },
                            { id: "vehicle", label: "Vehicle", icon: "vehicle" as const },
                            { id: "animal", label: "Animal", icon: "animal" as const },
                            { id: "ring", label: "Ring", icon: "ring" as const },
                        ] as const
                    ).map((opt) => {
                        const count = countsByFilter[opt.id];
                        const isSelected = filter === opt.id;
                        return (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                    setFilter(opt.id);
                                    setShowCount(12);
                                }}
                                className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-[0.97] ${
                                    isSelected
                                        ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/75 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.icon && <ClipGlyph kind={opt.icon} />}
                                <span>{opt.label}</span>
                                {count > 0 && (
                                    <span
                                        className={`rounded-full px-1.5 py-0.25 font-mono text-[10px] ${
                                            isSelected
                                                ? "bg-[var(--accent)]/20 text-[var(--accent)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                        }`}
                                    >
                                        {count}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>

                <div className="flex shrink-0 items-center justify-between gap-1.5 sm:justify-end">
                    <div className="inline-flex h-8 items-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 font-mono text-[11px]">
                        {(
                            [
                                { hrs: 6, label: "6h" },
                                { hrs: 24, label: "24h" },
                                { hrs: 72, label: "3d" },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.hrs}
                                type="button"
                                onClick={() => {
                                    setWindowHours(opt.hrs);
                                    setAnchorNow(Date.now());
                                }}
                                className={`h-full cursor-pointer rounded-full px-2.5 font-semibold transition ${
                                    windowHours === opt.hrs
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                        {visionSubjects.length > 0 && (
                            <select
                                value={subjectFilter}
                                onChange={(e) => setSubjectFilter(e.target.value)}
                                aria-label="Filter clips by person or pet"
                                className="h-8 max-w-[140px] truncate rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)]"
                            >
                                <option value="all">Anyone</option>
                                <option value="__unknown__">Unknown</option>
                                {visionSubjects.map((s) => (
                                    <option key={s.id} value={s.id}>
                                        {s.name}
                                    </option>
                                ))}
                            </select>
                        )}
                        {cameras.length > 1 && (
                            <select
                                value={cameraId}
                                onChange={(e) => setCameraId(e.target.value)}
                                aria-label="Filter clips by camera"
                                className="h-8 max-w-[155px] truncate rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)]"
                            >
                                <option value="all">All Cameras</option>
                                {cameras.map((c) => (
                                    <option key={c.id} value={c.id}>
                                        {c.name}
                                    </option>
                                ))}
                            </select>
                        )}

                        <button
                            type="button"
                            onClick={handleRefresh}
                            aria-label="Refresh detection clips"
                            title="Refresh clips"
                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
                        </button>
                    </div>
                </div>
            </div>

            {/* Thumbnail Grid */}
            {isLoading && clips.length === 0 ? (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    {Array.from({ length: 4 }).map((_, i) => (
                        <div
                            key={i}
                            className="sentinel-surface-card overflow-hidden rounded-2xl border border-[var(--border-subtle)]/70"
                        >
                            <div className="sentinel-shimmer aspect-video w-full" />
                            <div className="space-y-1.5 p-2.5">
                                <div className="h-3 w-2/3 rounded bg-[var(--bg-subtle)]" />
                                <div className="h-2.5 w-1/2 rounded bg-[var(--bg-subtle)]" />
                            </div>
                        </div>
                    ))}
                </div>
            ) : visibleClips.length === 0 ? (
                <div className="sentinel-surface-card rounded-2xl px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                    No {filter === "all" ? "" : filter === "smart" ? "smart " : `${filter} `}clips recorded in
                    the last {windowHours === 72 ? "3 days" : `${windowHours} hours`}.
                    {filter === "smart" && clips.length > 0 && (
                        <button
                            type="button"
                            onClick={() => setFilter("all")}
                            className="ml-2 cursor-pointer font-semibold text-[var(--accent)] hover:underline"
                        >
                            Show {clips.length} motion clips
                        </button>
                    )}
                </div>
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                        {visibleClips.map((clip) => {
                            const clipKey = `${clip.camera.id}-${clip.id}`;
                            const isSaving = savingClipKey === clipKey;
                            const isTaggable = clip.kind === "person" || clip.kind === "animal";
                            const clipMatches = isTaggable ? (matchesByEventId.get(clip.id) ?? []) : [];
                            const summary = summarizeMatchesLabel(clipMatches, clip.label);
                            const badgeLabel = summary.label;
                            return (
                                <div
                                    key={clipKey}
                                    className="sentinel-surface-card sentinel-cv-card group relative flex flex-col overflow-hidden rounded-2xl transition hover:border-[var(--accent)]/65"
                                >
                                    <button
                                        type="button"
                                        onClick={() => onSelectClip(clip.camera, clip.startMs, clip.id)}
                                        className="relative aspect-video w-full cursor-pointer overflow-hidden bg-[var(--bg-terminal)] text-left focus:outline-none active:opacity-90"
                                    >
                                        {clip.hasThumbnail ? (
                                            <img
                                                src={`/api/v1/resources/${encodeURIComponent(clip.camera.id)}/events/${encodeURIComponent(clip.id)}/thumbnail`}
                                                alt={`${badgeLabel} at ${clip.camera.name}`}
                                                loading="lazy"
                                                decoding="async"
                                                onError={(e) => {
                                                    const img = e.currentTarget;
                                                    if (!img.dataset.fallbackApplied) {
                                                        img.dataset.fallbackApplied = "1";
                                                        img.src = `/api/v1/resources/${encodeURIComponent(clip.camera.id)}/snapshot`;
                                                    } else {
                                                        img.style.display = "none";
                                                    }
                                                }}
                                                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                                            />
                                        ) : (
                                            <div className="flex h-full items-center justify-center text-[var(--text-muted)]/45">
                                                <Film className="h-5 w-5" />
                                            </div>
                                        )}

                                        <span
                                            style={{ backgroundColor: clip.color }}
                                            className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-fg)] shadow-sm"
                                        >
                                            <ClipGlyph kind={clip.kind} />
                                            <span>{badgeLabel}</span>
                                        </span>

                                        <span className="absolute right-1.5 bottom-1.5 rounded-md border border-[var(--border-subtle)]/60 bg-[var(--bg-surface-solid)]/92 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--text-primary)]">
                                            {formatDuration(clip.startMs, clip.endMs)}
                                        </span>

                                        <span
                                            aria-hidden="true"
                                            className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition group-hover:bg-black/20 group-hover:opacity-100"
                                        >
                                            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-md">
                                                <Play className="h-4 w-4 translate-x-0.5 fill-current" />
                                            </span>
                                        </span>
                                    </button>

                                    <div className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)]/65 bg-[var(--bg-surface)] px-2.5 py-2">
                                        <button
                                            type="button"
                                            onClick={() => onSelectClip(clip.camera, clip.startMs, clip.id)}
                                            className="min-w-0 flex-1 cursor-pointer space-y-0.5 text-left"
                                        >
                                            <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                                {clip.camera.name}
                                            </div>
                                            <div className="truncate font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                                {formatRelativeClock(clip.startMs, anchorNow)}
                                            </div>
                                        </button>
                                        {isTaggable && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    setStudioEventId(clip.id);
                                                }}
                                                aria-label={`Tag people or pets in ${clip.camera.name} clip`}
                                                title="Open Clip Tagging Studio"
                                                className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-semibold transition active:scale-95 ${
                                                    summary.isConfirmed
                                                        ? "border-[var(--status-ok)]/50 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)]"
                                                }`}
                                            >
                                                <Tag className="h-3 w-3" />
                                                <span>{summary.isConfirmed ? "Edit" : "Tag"}</span>
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            disabled={savingClipKey !== null}
                                            onClick={() => void handleShareGalleryClip(clip)}
                                            aria-label={`Save or share ${clip.label} clip from ${clip.camera.name}`}
                                            title="Save or share MP4 clip"
                                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)] active:scale-95 disabled:opacity-45"
                                        >
                                            {isSaving ? (
                                                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                                            ) : (
                                                <Download className="h-3.5 w-3.5" />
                                            )}
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {filteredClips.length > showCount && (
                        <div className="flex justify-center pt-1">
                            <button
                                type="button"
                                onClick={() => setShowCount((n) => n + 12)}
                                className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            >
                                Load more clips ({filteredClips.length - showCount} remaining)
                            </button>
                        </div>
                    )}
                </>
            )}

            {studioInitialIndex >= 0 && (
                <ClipTagStudioModal
                    clips={taggableStudioClips}
                    initialIndex={studioInitialIndex}
                    onClose={() => setStudioEventId(null)}
                />
            )}
        </div>
    );
}
