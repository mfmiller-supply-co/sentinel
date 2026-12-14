import { useMemo, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { Bell, Car, ChevronRight, Film, Package, PawPrint, User } from "lucide-react";
import { api, type CameraTimelineEvent, type Resource } from "../../api/client";
import { hapticTap } from "../../pwa/nativeCapabilities";
import { formatDuration, resourceSupportsTimeline } from "./securityHelpers";

type StripFilter = "smart" | "person" | "package" | "vehicle" | "all";
type StripKind = "person" | "package" | "vehicle" | "animal" | "ring" | "motion";

interface StripItem {
    id: string;
    camera: Resource;
    startMs: number;
    endMs: number | null;
    hasThumbnail: boolean;
    kind: StripKind;
    label: string;
    color: string;
}

function classifyStripEvent(ev: CameraTimelineEvent): { kind: StripKind; label: string; color: string } {
    const rawKind = (ev as CameraTimelineEvent & { detection_kind?: unknown }).detection_kind;
    const detKind = typeof rawKind === "string" ? rawKind.toLowerCase() : null;
    if (detKind === "ring" || ev.event_type === "ring") {
        return { kind: "ring", label: "Ring", color: "var(--status-err)" };
    }
    if (detKind === "person") return { kind: "person", label: "Person", color: "var(--accent)" };
    if (detKind === "package") return { kind: "package", label: "Package", color: "var(--status-ok)" };
    if (detKind === "vehicle") return { kind: "vehicle", label: "Vehicle", color: "var(--status-info)" };
    if (detKind === "animal") return { kind: "animal", label: "Animal", color: "var(--chart-6)" };
    const smart = ev.smart_detect_types.map((s) => s.toLowerCase());
    if (smart.includes("person")) return { kind: "person", label: "Person", color: "var(--accent)" };
    if (smart.includes("package")) return { kind: "package", label: "Package", color: "var(--status-ok)" };
    if (smart.includes("vehicle")) return { kind: "vehicle", label: "Vehicle", color: "var(--status-info)" };
    if (smart.includes("animal")) return { kind: "animal", label: "Animal", color: "var(--chart-6)" };
    return { kind: "motion", label: "Motion", color: "var(--status-warn)" };
}

function StripKindGlyph({ kind }: { kind: StripKind }) {
    switch (kind) {
        case "person":
            return <User className="h-2.5 w-2.5" />;
        case "package":
            return <Package className="h-2.5 w-2.5" />;
        case "vehicle":
            return <Car className="h-2.5 w-2.5" />;
        case "animal":
            return <PawPrint className="h-2.5 w-2.5" />;
        case "ring":
            return <Bell className="h-2.5 w-2.5" />;
        default:
            return <Film className="h-2.5 w-2.5" />;
    }
}

function formatAgo(ms: number, nowMs: number): string {
    const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
    if (diffSec < 60) return "Just now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

/**
 * Compact 1-row Recent Detections strip rendered directly above the
 * live camera grid so users can glance at recent people, packages, and vehicles and jump
 * straight into clip playback with a single tap—without switching tabs.
 */
export function RecentDetectionsStrip({
    cameras,
    onSelectClip,
    onOpenAllClips,
}: {
    cameras: Resource[];
    onSelectClip: (cam: Resource, timestampMs: number, eventId: string) => void;
    onOpenAllClips: () => void;
}) {
    const [filter, setFilter] = useState<StripFilter>("smart");
    // Bucket to the nearest minute so query keys stay stable across re-renders
    const [anchorNow] = useState<number>(() => Math.floor(Date.now() / 60_000) * 60_000);
    const windowStart = anchorNow - 24 * 3_600 * 1000;

    const timelineCameras = useMemo(
        () => cameras.filter((c) => resourceSupportsTimeline(c)).slice(0, 8),
        [cameras],
    );

    const queries = useQueries({
        queries: timelineCameras.map((cam) => ({
            queryKey: ["camera-timeline-strip", cam.id, windowStart, anchorNow],
            queryFn: () => api.cameraTimeline(cam.id, windowStart, anchorNow),
            staleTime: 45_000,
            retry: false,
        })),
    });

    const items = useMemo<StripItem[]>(() => {
        const merged: StripItem[] = [];
        timelineCameras.forEach((cam, idx) => {
            const rows = queries[idx]?.data ?? [];
            for (const ev of rows) {
                const cls = classifyStripEvent(ev);
                merged.push({
                    id: ev.id,
                    camera: cam,
                    startMs: ev.start_ms,
                    endMs: ev.end_ms ?? null,
                    hasThumbnail: ev.has_thumbnail,
                    kind: cls.kind,
                    label: cls.label,
                    color: cls.color,
                });
            }
        });
        merged.sort((a, b) => b.startMs - a.startMs);
        return merged;
    }, [queries, timelineCameras]);

    const filtered = useMemo(() => {
        if (filter === "all") return items;
        if (filter === "smart") {
            const smartOnly = items.filter((i) => i.kind !== "motion");
            return smartOnly.length > 0 ? smartOnly : items;
        }
        return items.filter((i) => i.kind === filter);
    }, [filter, items]);

    const isLoading = queries.some((q) => q.isLoading);
    if (timelineCameras.length === 0) return null;
    if (!isLoading && items.length === 0) return null;

    const visible = filtered.slice(0, 14);

    return (
        <section aria-label="Recent detections" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <div className="no-scrollbar flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto">
                    <span className="mr-1 shrink-0 text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--text-muted)]">
                        Recent
                    </span>
                    {(
                        [
                            { id: "smart", label: "Smart" },
                            { id: "person", label: "Person" },
                            { id: "package", label: "Package" },
                            { id: "vehicle", label: "Vehicle" },
                            { id: "all", label: "All" },
                        ] as const
                    ).map((opt) => {
                        const active = filter === opt.id;
                        return (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setFilter(opt.id);
                                }}
                                className={`h-6.5 shrink-0 cursor-pointer rounded-full border px-2.5 text-[11px] font-semibold transition active:scale-95 ${
                                    active
                                        ? "border-[var(--accent)]/55 bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        );
                    })}
                </div>

                <button
                    type="button"
                    onClick={() => {
                        hapticTap("light");
                        onOpenAllClips();
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 text-[11.5px] font-semibold text-[var(--accent)] active:opacity-75"
                >
                    <span>All Clips</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                </button>
            </div>

            {isLoading && visible.length === 0 ? (
                <div className="no-scrollbar -mx-4 flex flex-nowrap gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                    {Array.from({ length: 4 }).map((_, idx) => (
                        <div
                            key={idx}
                            className="w-36 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]"
                        >
                            <div className="sentinel-shimmer aspect-video w-full" />
                            <div className="space-y-1 p-2">
                                <div className="h-2.5 w-2/3 rounded bg-[var(--bg-subtle)]" />
                                <div className="h-2 w-1/2 rounded bg-[var(--bg-subtle)]" />
                            </div>
                        </div>
                    ))}
                </div>
            ) : visible.length === 0 ? (
                <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 px-3 py-2 text-[12px] text-[var(--text-muted)]">
                    No {filter} detections in the last 24h.
                </div>
            ) : (
                <div className="no-scrollbar -mx-4 flex flex-nowrap gap-2 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:px-0">
                    {visible.map((item) => (
                        <button
                            key={`${item.camera.id}-${item.id}`}
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                onSelectClip(item.camera, item.startMs, item.id);
                            }}
                            className="group relative w-[148px] shrink-0 cursor-pointer overflow-hidden rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] text-left transition hover:border-[var(--accent)]/55 active:scale-[0.97]"
                        >
                            <div className="relative aspect-video w-full overflow-hidden bg-[var(--bg-terminal)]">
                                {item.hasThumbnail ? (
                                    <img
                                        src={`/api/v1/resources/${encodeURIComponent(item.camera.id)}/events/${encodeURIComponent(item.id)}/thumbnail`}
                                        alt={`${item.label} on ${item.camera.name}`}
                                        loading="lazy"
                                        decoding="async"
                                        onError={(e) => {
                                            const img = e.currentTarget;
                                            if (!img.dataset.fallbackApplied) {
                                                img.dataset.fallbackApplied = "1";
                                                img.src = `/api/v1/resources/${encodeURIComponent(item.camera.id)}/snapshot`;
                                            } else {
                                                img.style.display = "none";
                                            }
                                        }}
                                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                    />
                                ) : (
                                    <div className="flex h-full items-center justify-center text-[var(--text-muted)]/45">
                                        <Film className="h-4 w-4" />
                                    </div>
                                )}
                                <span
                                    style={{ backgroundColor: item.color }}
                                    className="absolute top-1.5 left-1.5 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent-fg)] shadow-xs"
                                >
                                    <StripKindGlyph kind={item.kind} />
                                    {item.label}
                                </span>
                                <span className="absolute right-1.5 bottom-1 rounded bg-black/75 px-1 py-0.25 font-mono text-[9.5px] font-semibold text-white">
                                    {formatDuration(item.startMs, item.endMs)}
                                </span>
                            </div>
                            <div className="px-2 py-1.5">
                                <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                                    {item.camera.name}
                                </div>
                                <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                                    {formatAgo(item.startMs, anchorNow)}
                                </div>
                            </div>
                        </button>
                    ))}
                </div>
            )}
        </section>
    );
}
