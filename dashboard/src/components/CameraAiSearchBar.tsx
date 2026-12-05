import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Clock, Eye, Loader2, Play, Search, Sparkles, X } from "lucide-react";
import { api, type CameraEventCaption, type Resource } from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button } from "./ui";

export function CameraAiSearchBar({
    cameras,
    onOpenClip,
    onClose,
    defaultExpanded = false,
}: {
    cameras: Resource[];
    onOpenClip: (cam: Resource, tsMs: number, eventId?: string | null) => void;
    onClose?: () => void;
    defaultExpanded?: boolean;
}) {
    const qc = useQueryClient();
    const [query, setQuery] = useState("");
    const [hours, setHours] = useState<number>(72);
    const [selectedCamId, setSelectedCamId] = useState<string>("");
    const [expanded, setExpanded] = useState(defaultExpanded);

    const { data: captions = [], isFetching } = useQuery({
        queryKey: ["ai-camera-captions", query.trim(), selectedCamId, hours],
        queryFn: () =>
            api.searchCameraCaptions({
                q: query.trim() || undefined,
                resource_id: selectedCamId || undefined,
                hours,
                limit: 24,
            }),
        enabled: expanded || query.trim().length > 0,
        staleTime: 15_000,
    });

    const analyzeMut = useMutation({
        mutationFn: (camId: string) =>
            api.analyzeCameraSnapshot({
                resource_id: camId,
                detection_type: "live",
            }),
        onSuccess: (cap) => {
            setExpanded(true);
            void qc.invalidateQueries({ queryKey: ["ai-camera-captions"] });
            toast.ok(`${cap.camera_name}: ${cap.caption.slice(0, 90)}`);
        },
        onError: () => toast.err("Could not analyze camera snapshot"),
    });

    const camMap = new Map(cameras.map((c) => [c.id, c]));

    const openCaptionClip = (cap: CameraEventCaption) => {
        const cam = camMap.get(cap.resource_id);
        if (!cam) return;
        onOpenClip(cam, cap.timestamp_ms, cap.event_id ?? null);
    };

    if (cameras.length === 0) return null;

    return (
        <section className="sentinel-surface-card space-y-2.5 rounded-2xl border border-[var(--border-subtle)] p-3">
            {/* Row 1: Full-width mobile-safe search input + Close */}
            <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--accent)]" />
                    <input
                        type="text"
                        value={query}
                        onFocus={() => setExpanded(true)}
                        onChange={(e) => {
                            setQuery(e.target.value);
                            if (!expanded) setExpanded(true);
                        }}
                        placeholder="Search 'package', 'white van', 'person'…"
                        className="h-10 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-8 pl-9 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-[13px]"
                    />
                    {query && (
                        <button
                            type="button"
                            onClick={() => setQuery("")}
                            aria-label="Clear AI search"
                            className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>

                {onClose && (
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close AI search"
                        className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] transition hover:text-[var(--text-primary)] sm:h-9 sm:w-9"
                    >
                        <X className="h-4 w-4" />
                    </button>
                )}
            </div>

            {/* Row 2: Single-row horizontally scrollable filter & Analyze Live bar */}
            <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto">
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={analyzeMut.isPending}
                    onClick={() => {
                        const targetId = selectedCamId || cameras[0]?.id;
                        if (targetId) analyzeMut.mutate(targetId);
                    }}
                    title="Run AI Vision description on the selected camera's live view right now"
                    className="!h-8 shrink-0 !rounded-full !px-3"
                >
                    {analyzeMut.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                        <Eye className="h-3.5 w-3.5 text-[var(--accent)]" />
                    )}
                    <span>Analyze Live</span>
                </Button>

                <div className="inline-flex h-8 shrink-0 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 font-mono text-[11px]">
                    {(
                        [
                            { hrs: 24, label: "24h" },
                            { hrs: 72, label: "3d" },
                            { hrs: 168, label: "7d" },
                            { hrs: 720, label: "30d" },
                        ] as const
                    ).map((opt) => (
                        <button
                            key={opt.hrs}
                            type="button"
                            onClick={() => {
                                setHours(opt.hrs);
                                setExpanded(true);
                            }}
                            className={`h-full cursor-pointer rounded-full px-2 font-semibold transition ${
                                hours === opt.hrs
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>

                {cameras.length > 1 && (
                    <select
                        value={selectedCamId}
                        onChange={(e) => {
                            setSelectedCamId(e.target.value);
                            setExpanded(true);
                        }}
                        aria-label="Filter AI captions by camera"
                        className="h-8 shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)]"
                    >
                        <option value="">All Cameras</option>
                        {cameras.map((c) => (
                            <option key={c.id} value={c.id}>
                                {c.name}
                            </option>
                        ))}
                    </select>
                )}
            </div>

            {expanded && (
                <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11.5px] text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-secondary)]">
                            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>
                                {isFetching
                                    ? "Searching AI captions…"
                                    : `${captions.length} captioned event${captions.length === 1 ? "" : "s"}`}
                            </span>
                        </span>
                        <span className="hidden text-[11px] sm:inline">
                            Smart detections &amp; rings auto-caption in the background
                        </span>
                    </div>

                    {captions.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3.5 py-3.5 text-center text-[12px] text-[var(--text-muted)]">
                            No AI captions matched yet. Tap <strong>Analyze Live</strong> to inspect a camera
                            now, or configure a Vision model in <strong>Assistant</strong>.
                        </div>
                    ) : (
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {captions.slice(0, 9).map((cap) => (
                                <button
                                    key={cap.id}
                                    type="button"
                                    onClick={() => openCaptionClip(cap)}
                                    className="group flex cursor-pointer flex-col justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-3 text-left transition hover:border-[var(--accent)]/60"
                                >
                                    <div className="space-y-1">
                                        <div className="flex items-center justify-between gap-2 text-[11px]">
                                            <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                                                <Camera className="h-3 w-3 text-[var(--accent)]" />
                                                <span className="truncate">{cap.camera_name}</span>
                                            </span>
                                            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-[var(--text-muted)]">
                                                <Clock className="h-2.5 w-2.5" />
                                                {new Date(cap.timestamp_ms).toLocaleTimeString([], {
                                                    hour: "numeric",
                                                    minute: "2-digit",
                                                })}
                                            </span>
                                        </div>
                                        <p className="line-clamp-3 text-[12px] leading-snug text-[var(--text-secondary)]">
                                            {cap.caption}
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                                        <div className="flex flex-wrap gap-1">
                                            {cap.tags.slice(0, 3).map((t) => (
                                                <Badge key={t} tone="neutral">
                                                    {t}
                                                </Badge>
                                            ))}
                                        </div>
                                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] opacity-85 group-hover:opacity-100">
                                            <Play className="h-2.5 w-2.5 fill-current" />
                                            <span>Clip</span>
                                        </span>
                                    </div>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}
