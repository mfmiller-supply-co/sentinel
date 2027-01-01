import { useEffect, useMemo, useRef, useState } from "react";
import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { isSortableOperation } from "@dnd-kit/react/sortable";
import { move } from "@dnd-kit/helpers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
    ArrowUpDown,
    Bell,
    BellOff,
    Bookmark,
    Brain,
    Camera,
    Check,
    Film,
    GripVertical,
    LayoutGrid,
    Lightbulb,
    MessageSquare,
    Play,
    Radio,
    RefreshCw,
    Search,
    Sparkles,
    Trash2,
} from "lucide-react";
import { api } from "../api/client";
import { useSession } from "../auth/useSession";
import { CameraAiSearchBar } from "../components/CameraAiSearchBar";
import { CameraDetectionsGallery } from "../components/CameraDetectionsGallery";
import { CameraHardwareDrawer, useCameraSnoozeMap } from "../components/CameraQuickControls";
import { DoorbellMessageSheet, resourceSupportsMessages } from "../components/DoorbellMessageSheet";
import { MultiCamSyncModal } from "../components/MultiCamSyncModal";
import { VisualMemoryPanel } from "../components/VisualMemoryPanel";
import { cameraSnapshotUrl, type CameraLens } from "../components/SmoothCameraSnapshot";
import { CameraWallSkeleton } from "../components/StateScreens";
import { Badge, EmptyState, SegmentedControl } from "../components/ui";
import { CameraFullscreenPlayer } from "../components/security/CameraFullscreenPlayer";
import { RecentDetectionsStrip } from "../components/security/RecentDetectionsStrip";
import {
    CAMERA_DND_SENSORS,
    CAMERA_DROP_ANIMATION,
    SortableCameraTile,
} from "../components/security/SortableCameraTile";
import {
    LIVE_GRID_PREF_KEY,
    describeCameraLogEvent,
    resourceHasPackageCamera,
    resourceSupportsTimeline,
} from "../components/security/securityHelpers";
import { useCameraOrder } from "../hooks/useCameraOrder";
import { isAssistantOrApiRoute, useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";

export function SecurityPage() {
    const { canAccessSection, hasScope } = useSession();
    const canUseDoorbellMessages = canAccessSection("doorbell_messages") && hasScope("security");
    const [manualTick, setManualTick] = useState(0);
    const [lensByCam, setLensByCam] = useState<Record<string, CameraLens>>({});
    const [reorderMode, setReorderMode] = useState(false);
    const [isDraggingCam, setIsDraggingCam] = useState(false);
    const [activeView, setActiveView] = useState<"live" | "clips" | "memory" | "bookmarks" | "log">("live");
    const [aiSearchOpen, setAiSearchOpen] = useState(false);
    const { data: savedBookmarks = [] } = useQuery({
        queryKey: ["camera-bookmarks"],
        queryFn: () => api.listCameraBookmarks({ limit: 50 }),
        staleTime: 20_000,
    });
    const deleteBookmarkMut = useMutation({
        mutationFn: api.deleteCameraBookmark,
        onSuccess: () => {
            toast.ok("Bookmark removed");
            void qc.invalidateQueries({ queryKey: ["camera-bookmarks"] });
            void qc.invalidateQueries({ queryKey: ["daily-briefing"] });
        },
    });
    const [logCategory, setLogCategory] = useState<"all" | "messages" | "detections">("all");
    const [logCamId, setLogCamId] = useState<string>("all");
    const [messageSheet, setMessageSheet] = useState<{
        open: boolean;
        targetId?: string;
        tab: "screen" | "voice" | "timers";
    }>({ open: false, tab: "screen" });
    const navigate = useNavigate();
    const routeSearch = useSearch({ strict: false }) as {
        camera?: string;
        mode?: "live" | "timeline";
        ts?: number;
        event?: string;
        push_action?: string;
    };
    const lastDeepLinkRef = useRef<string | null>(null);
    const [expandedCam, setExpandedCam] = useState<{
        id: string;
        name: string;
        mode: "live" | "timeline";
        lens: CameraLens;
        initialTimestampMs?: number | null;
        initialEventId?: string | null;
        hasPackageCamera: boolean;
        supportsMessages: boolean;
    } | null>(null);
    const [syncOpen, setSyncOpen] = useState(false);
    const [snoozeBarOpen, setSnoozeBarOpen] = useState(false);
    const [controlsCamId, setControlsCamId] = useState<string | null>(null);

    const expandedCamId = expandedCam?.id ?? null;
    const expandedCamName = expandedCam?.name ?? null;
    const expandedCamMode = expandedCam?.mode ?? null;

    useEffect(() => {
        if (expandedCamId && expandedCamName) {
            useAppContextStore.getState().setEntity({
                kind: "camera",
                id: expandedCamId,
                label: expandedCamName,
                subtitle: expandedCamMode === "timeline" ? "Timeline" : "Live",
            });
        } else if (activeView !== "live") {
            useAppContextStore.getState().setEntity({
                kind: "camera",
                id: `view:${activeView}`,
                label: `Cameras · ${activeView}`,
            });
        } else {
            useAppContextStore.getState().setEntity(null);
        }
    }, [activeView, expandedCamId, expandedCamMode, expandedCamName]);

    useEffect(() => {
        return () => {
            if (typeof window !== "undefined" && isAssistantOrApiRoute(window.location.pathname)) return;
            useAppContextStore.getState().setEntity(null);
        };
    }, []);
    const [liveGrid, setLiveGrid] = useState<boolean>(() => {
        try {
            return localStorage.getItem(LIVE_GRID_PREF_KEY) === "1";
        } catch {
            return false;
        }
    });
    const toggleLiveGrid = () => {
        setLiveGrid((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(LIVE_GRID_PREF_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            toast.info(next ? "30fps Live Grid enabled" : "Switched to low-power Snapshots");
            return next;
        });
    };

    const qc = useQueryClient();
    const { getSnoozeRemainingMin, setSnoozeForCameras } = useCameraSnoozeMap();
    const { data: resources = [], isLoading: resourcesLoading } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
    });
    const { data: events = [] } = useQuery({
        queryKey: ["events"],
        queryFn: () => api.listEvents({ limit: 80 }),
    });

    const rawCameras = useMemo(
        () => resources.filter((r) => r.kind === "camera" || r.kind === "doorbell"),
        [resources],
    );
    const floodlights = useMemo(
        () => resources.filter((r) => (r.kind as string) === "floodlight"),
        [resources],
    );
    const floodlightMut = useMutation({
        mutationFn: (fl: { id: string; on: boolean; name: string }) =>
            api
                .executeCommand({
                    command_name: "switch.set_state",
                    resource_id: fl.id,
                    input: { on: fl.on },
                })
                .then(() => fl),
        onSuccess: (fl) => {
            toast.ok(`${fl.name} turned ${fl.on ? "on" : "off"}`);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not toggle floodlight");
        },
    });
    const [pageOpenedAt] = useState(() => Date.now());
    const latestPackageByCam = useMemo(() => {
        const map = new Map<string, string>();
        const cutoffMs = pageOpenedAt - 24 * 3_600 * 1000;
        for (const ev of events) {
            if (ev.event_type !== "smart.detected" || !ev.resource_id) continue;
            if (map.has(ev.resource_id)) continue;
            const payload = (ev.payload ?? {}) as Record<string, unknown>;
            const raw =
                payload.raw && typeof payload.raw === "object"
                    ? (payload.raw as Record<string, unknown>)
                    : null;
            const st = String(payload.smart_type ?? raw?.smart_type ?? "").toLowerCase();
            const rawTypes = Array.isArray(payload.smart_detect_types)
                ? payload.smart_detect_types
                : Array.isArray(raw?.smart_detect_types)
                  ? raw.smart_detect_types
                  : [];
            const isPkg = st === "package" || rawTypes.some((t) => String(t).toLowerCase() === "package");
            if (!isPkg) continue;
            const ts = Date.parse(ev.timestamp);
            if (Number.isFinite(ts) && ts >= cutoffMs) {
                map.set(ev.resource_id, ev.timestamp);
            }
        }
        return map;
    }, [events, pageOpenedAt]);
    const { orderedCameras: cameras, saveOrder, isSaving } = useCameraOrder(rawCameras);
    const timelineCameras = useMemo(() => cameras.filter((c) => resourceSupportsTimeline(c)), [cameras]);
    const doorbells = useMemo(
        () => (canUseDoorbellMessages ? cameras.filter((c) => resourceSupportsMessages(c)) : []),
        [cameras, canUseDoorbellMessages],
    );
    const camById = useMemo(() => new Map(cameras.map((c) => [c.id, c])), [cameras]);

    // Deep-link from Web Push notifications (e.g. /security?camera=<id>&mode=timeline&ts=<ms>&event=<id>)
    // straight into the matching camera's clip or live doorbell player.
    useEffect(() => {
        const targetCamId = routeSearch.camera;
        if (!targetCamId) {
            lastDeepLinkRef.current = null;
            return;
        }
        const cam = camById.get(targetCamId);
        if (!cam) return;

        const targetMode: "live" | "timeline" =
            routeSearch.mode ?? (routeSearch.ts !== undefined ? "timeline" : "live");
        const pushAction = routeSearch.push_action ?? "";
        const key = `${targetCamId}|${targetMode}|${routeSearch.ts ?? ""}|${routeSearch.event ?? ""}|${pushAction}`;
        if (lastDeepLinkRef.current === key) return;
        lastDeepLinkRef.current = key;

        if (pushAction === "snooze_30m") {
            void api
                .snoozeCamera(cam.id, 30)
                .then(() => {
                    toast.ok(`Snoozed ${cam.name} alerts for 30 minutes`);
                })
                .catch(() => {
                    toast.err(`Could not snooze ${cam.name}`);
                });
        } else if (pushAction === "porch_lights") {
            const porchCandidates = resources.filter((r) => {
                if (r.kind !== "light") return false;
                const n = r.name.toLowerCase();
                return (
                    n.includes("porch") ||
                    n.includes("front") ||
                    n.includes("entry") ||
                    n.includes("exterior") ||
                    n.includes("outside") ||
                    n.includes("flood") ||
                    n.includes("driveway") ||
                    n.includes("garage")
                );
            });
            const targets =
                porchCandidates.length > 0
                    ? porchCandidates
                    : resources.filter((r) => r.kind === "light").slice(0, 2);
            if (targets.length > 0) {
                void Promise.allSettled(
                    targets.map((l) =>
                        api.executeCommand({
                            resource_id: l.id,
                            command_name: "switch.set_state",
                            input: { on: true },
                        }),
                    ),
                ).then(() => {
                    toast.ok(
                        `Turned on ${targets
                            .map((t) => t.name)
                            .slice(0, 2)
                            .join(" & ")}${targets.length > 2 ? ` +${targets.length - 2}` : ""}`,
                    );
                });
            }
        }

        const hasPkg = resourceHasPackageCamera(cam);
        const canMsg = canUseDoorbellMessages && resourceSupportsMessages(cam);
        setSyncOpen(false);
        setExpandedCam({
            id: cam.id,
            name: cam.name,
            mode: targetMode,
            lens: "main",
            initialTimestampMs: routeSearch.ts ?? null,
            initialEventId: routeSearch.event ?? null,
            hasPackageCamera: hasPkg,
            supportsMessages: canMsg,
        });
        // Clear query params so closing the player doesn't reopen it and future alerts always trigger
        void navigate({ to: "/security", search: {}, replace: true });
    }, [
        camById,
        canUseDoorbellMessages,
        navigate,
        resources,
        routeSearch.camera,
        routeSearch.event,
        routeSearch.mode,
        routeSearch.push_action,
        routeSearch.ts,
    ]);
    const warmIdsKey = useMemo(
        () =>
            rawCameras
                .map((c) => c.id)
                .sort()
                .join(","),
        [rawCameras],
    );

    // Pre-warm zero-transcode H.264 fMP4 hubs while the Cameras screen is visible so
    // tapping any camera opens live 30fps hardware-decoded video in <100ms.
    useEffect(() => {
        if (!warmIdsKey) return;
        const ids = warmIdsKey.split(",");
        const warm = () => {
            if (document.visibilityState === "hidden") return;
            void api.warmCameras(ids).catch(() => {});
        };
        warm();
        const timer = window.setInterval(warm, 45_000);
        return () => window.clearInterval(timer);
    }, [warmIdsKey]);

    const cameraLog = useMemo(() => {
        const out: Array<{
            id: string;
            timestamp: string;
            clipTimestampMs: number | null;
            clipEventId: string | null;
            resourceId: string | null;
            category: "messages" | "detections";
            title: string;
            detail: string;
            actor: string | null;
        }> = [];
        for (const ev of events) {
            if (ev.resource_id && !camById.has(ev.resource_id) && ev.event_type === "command.completed") {
                continue;
            }
            const parsed = describeCameraLogEvent(ev, camById);
            if (!parsed) continue;
            if (logCategory !== "all" && parsed.category !== logCategory) continue;
            if (logCamId !== "all" && ev.resource_id !== logCamId) continue;
            const payload = (ev.payload ?? {}) as Record<string, unknown>;
            const raw =
                payload.raw && typeof payload.raw === "object"
                    ? (payload.raw as Record<string, unknown>)
                    : null;
            const candidateTs =
                typeof payload.start_ms === "number"
                    ? payload.start_ms
                    : typeof raw?.start_ms === "number"
                      ? raw.start_ms
                      : Date.parse(ev.timestamp);
            const clipTimestampMs =
                Number.isFinite(candidateTs) && candidateTs > 1_000_000_000_000
                    ? Math.floor(candidateTs)
                    : null;
            const clipEventId =
                typeof payload.event_id === "string" && payload.event_id.trim().length > 0
                    ? payload.event_id.trim()
                    : typeof raw?.event_id === "string" && raw.event_id.trim().length > 0
                      ? raw.event_id.trim()
                      : null;
            out.push({
                id: ev.id,
                timestamp: ev.timestamp,
                clipTimestampMs,
                clipEventId,
                resourceId: ev.resource_id ?? null,
                category: parsed.category,
                title: parsed.title,
                detail: parsed.detail,
                actor: parsed.actor,
            });
        }
        return out;
    }, [events, camById, logCategory, logCamId]);

    return (
        <div className="w-full space-y-3 sm:space-y-4">
            {/* Compact Top View Switcher: Instant 1-Tap Access to Live Feeds, Clips, Saved & Log */}
            <div className="flex flex-col gap-2.5 md:mb-2 md:flex-row md:items-center md:justify-between">
                <div className="hidden items-baseline gap-2.5 md:flex">
                    <h1 className="text-[24px] font-semibold tracking-tight text-[var(--text-primary)]">
                        Cameras
                    </h1>
                    <p className="text-[13px] font-medium text-[var(--text-muted)]">
                        {cameras.length} {cameras.length === 1 ? "camera" : "cameras"}
                        {liveGrid ? " · Live 30fps" : ""}
                    </p>
                </div>

                <SegmentedControl
                    ariaLabel="Camera section"
                    value={activeView}
                    onChange={(next) => {
                        setActiveView(next);
                        if (next !== "live" && reorderMode) setReorderMode(false);
                    }}
                    tone="accent"
                    size="sm"
                    pill
                    scrollable={false}
                    className="w-full md:w-[460px]"
                    options={[
                        {
                            value: "live",
                            label: (
                                <>
                                    <Camera className="h-3.5 w-3.5 shrink-0" />
                                    <span>Feeds</span>
                                </>
                            ),
                        },
                        {
                            value: "clips",
                            label: (
                                <>
                                    <Film className="h-3.5 w-3.5 shrink-0" />
                                    <span>Clips</span>
                                </>
                            ),
                        },
                        {
                            value: "memory",
                            label: (
                                <>
                                    <Brain className="h-3.5 w-3.5 shrink-0" />
                                    <span>Memory</span>
                                </>
                            ),
                        },
                        {
                            value: "bookmarks",
                            label: (
                                <>
                                    <Bookmark className="h-3.5 w-3.5 shrink-0" />
                                    <span>
                                        Saved
                                        {savedBookmarks.length > 0 ? ` ${savedBookmarks.length}` : ""}
                                    </span>
                                </>
                            ),
                        },
                        {
                            value: "log",
                            label: (
                                <>
                                    <Bell className="h-3.5 w-3.5 shrink-0" />
                                    <span>Log</span>
                                </>
                            ),
                        },
                    ]}
                />
            </div>

            {/* Single-Row Horizontally Scrollable Action Pill Strip (No Wrapping, No Stacked Buttons) */}
            {cameras.length > 0 && (
                <div className="no-scrollbar -mx-4 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                    {activeView === "live" && (
                        <button
                            type="button"
                            onClick={toggleLiveGrid}
                            title={liveGrid ? "Switch to low-power Snapshots" : "Switch wall to Live 30fps"}
                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                liveGrid
                                    ? "border-[var(--status-ok)]/50 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {liveGrid ? (
                                <>
                                    <Radio className="h-3.5 w-3.5 shrink-0 animate-pulse" />
                                    <span>Live 30fps</span>
                                </>
                            ) : (
                                <>
                                    <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span>Snapshots</span>
                                </>
                            )}
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => setAiSearchOpen((v) => !v)}
                        className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                            aiSearchOpen
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {aiSearchOpen ? (
                            <Sparkles className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        )}
                        <span>AI Search</span>
                    </button>

                    {doorbells.length > 0 && (
                        <button
                            type="button"
                            onClick={() =>
                                setMessageSheet({
                                    open: true,
                                    targetId: doorbells[0]?.id,
                                    tab: "screen",
                                })
                            }
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition hover:bg-[var(--accent-hover)] active:scale-95"
                        >
                            <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                            <span>Messages</span>
                        </button>
                    )}

                    {timelineCameras.length > 1 && (
                        <button
                            type="button"
                            onClick={() => setSyncOpen(true)}
                            title="Scrub all cameras together at the exact same timestamp"
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            <span>Sync</span>
                        </button>
                    )}

                    {floodlights.map((fl) => {
                        const flState = (
                            typeof fl.state === "object" && fl.state !== null ? fl.state : {}
                        ) as Record<string, unknown>;
                        const isOn = Boolean(flState.on);
                        return (
                            <button
                                key={fl.id}
                                type="button"
                                disabled={floodlightMut.isPending}
                                onClick={() => floodlightMut.mutate({ id: fl.id, on: !isOn, name: fl.name })}
                                title={`Toggle ${fl.name}`}
                                className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                    isOn
                                        ? "border-[var(--status-warn)]/60 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                                <span className="max-w-[120px] truncate">{fl.name}</span>
                            </button>
                        );
                    })}

                    {cameras.length > 0 &&
                        (() => {
                            const snoozedCount = cameras.filter(
                                (c) => getSnoozeRemainingMin(c.id) > 0,
                            ).length;
                            return (
                                <button
                                    type="button"
                                    onClick={() => setSnoozeBarOpen((v) => !v)}
                                    className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                        snoozedCount > 0 || snoozeBarOpen
                                            ? "border-[var(--status-warn)]/60 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <BellOff className="h-3.5 w-3.5 shrink-0" />
                                    <span>
                                        {snoozedCount > 0 ? `Snoozed (${snoozedCount})` : "Snooze All"}
                                    </span>
                                </button>
                            );
                        })()}

                    {activeView === "live" && cameras.length > 1 && (
                        <button
                            type="button"
                            onClick={() => setReorderMode((v) => !v)}
                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                reorderMode
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {reorderMode ? (
                                <>
                                    <Check className="h-3.5 w-3.5 shrink-0" />
                                    <span>{isSaving ? "Saving…" : "Done"}</span>
                                </>
                            ) : (
                                <>
                                    <ArrowUpDown className="h-3.5 w-3.5 shrink-0" />
                                    <span>Reorder</span>
                                </>
                            )}
                        </button>
                    )}

                    {activeView === "live" && (
                        <button
                            type="button"
                            onClick={() => setManualTick((k) => k + 1)}
                            aria-label="Refresh cameras"
                            title="Refresh snapshots"
                            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>
            )}

            {/* Quick Whole-Home Camera Alert Snooze Strip ("Kids in Yard" / "Guests Over") */}
            {snoozeBarOpen && cameras.length > 0 && (
                <div className="sentinel-surface-card flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5">
                    <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <BellOff className="h-4 w-4 text-[var(--status-warn)]" />
                        <span>Snooze all {cameras.length} cameras</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {(
                            [
                                { mins: 30, label: "30m" },
                                { mins: 60, label: "1h" },
                                { mins: 180, label: "3h" },
                                { mins: 0, label: "Resume All" },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.mins}
                                type="button"
                                onClick={() => {
                                    setSnoozeForCameras(
                                        cameras.map((c) => c.id),
                                        opt.mins,
                                    );
                                    setSnoozeBarOpen(false);
                                }}
                                className={`h-8 cursor-pointer rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-95 ${
                                    opt.mins === 0
                                        ? "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                                        : "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* Collapsible AI Camera Semantic Timeline Search & Live Vision Analysis */}
            {aiSearchOpen && cameras.length > 0 && (
                <CameraAiSearchBar
                    cameras={cameras}
                    defaultExpanded
                    onClose={() => setAiSearchOpen(false)}
                    onOpenClip={(cam, tsMs, eventId) => {
                        setSyncOpen(false);
                        setExpandedCam({
                            id: cam.id,
                            name: cam.name,
                            mode: "timeline",
                            lens: "main",
                            initialTimestampMs: tsMs,
                            initialEventId: eventId ?? null,
                            hasPackageCamera: resourceHasPackageCamera(cam),
                            supportsMessages: canUseDoorbellMessages && resourceSupportsMessages(cam),
                        });
                    }}
                />
            )}

            {/* Active View Content: Immediately Visible Above the Fold */}
            {activeView === "live" ? (
                resourcesLoading ? (
                    <CameraWallSkeleton count={4} />
                ) : cameras.length === 0 ? (
                    <EmptyState
                        title="No cameras discovered"
                        description="Connect a camera provider or RTSP IP camera integration under Integrations to view live feeds and recordings."
                    />
                ) : (
                    <>
                        {!reorderMode && (
                            <RecentDetectionsStrip
                                cameras={cameras}
                                onSelectClip={(cam, tsMs, eventId) =>
                                    setExpandedCam({
                                        id: cam.id,
                                        name: cam.name,
                                        mode: "timeline",
                                        lens: "main",
                                        initialTimestampMs: tsMs,
                                        initialEventId: eventId,
                                        hasPackageCamera: resourceHasPackageCamera(cam),
                                        supportsMessages:
                                            canUseDoorbellMessages && resourceSupportsMessages(cam),
                                    })
                                }
                                onOpenAllClips={() => setActiveView("clips")}
                            />
                        )}

                        <DragDropProvider
                            sensors={CAMERA_DND_SENSORS}
                            onDragStart={() => {
                                setIsDraggingCam(true);
                            }}
                            onDragEnd={(event) => {
                                setIsDraggingCam(false);
                                if (event.canceled || !isSortableOperation(event.operation)) {
                                    return;
                                }
                                const currentIds = cameras.map((c) => c.id);
                                const nextIds = move(currentIds, event);
                                const changed =
                                    nextIds.length === currentIds.length &&
                                    nextIds.some((id, idx) => id !== currentIds[idx]);
                                if (changed) {
                                    saveOrder(nextIds);
                                    toast.ok("Camera order saved");
                                }
                            }}
                        >
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-4">
                                {cameras.map((cam, index) => {
                                    const hasPkg = resourceHasPackageCamera(cam);
                                    const canMsg = canUseDoorbellMessages && resourceSupportsMessages(cam);
                                    const activeLens: CameraLens = hasPkg
                                        ? (lensByCam[cam.id] ?? "main")
                                        : "main";
                                    return (
                                        <SortableCameraTile
                                            key={cam.id}
                                            cam={cam}
                                            index={index}
                                            reorderMode={reorderMode}
                                            liveGrid={liveGrid}
                                            activeLens={activeLens}
                                            paused={Boolean(expandedCam) || syncOpen || isDraggingCam}
                                            manualTick={manualTick}
                                            packageDetectedAt={latestPackageByCam.get(cam.id) ?? null}
                                            snoozeRemainingMin={getSnoozeRemainingMin(cam.id)}
                                            onOpen={(mode) =>
                                                setExpandedCam({
                                                    id: cam.id,
                                                    name: cam.name,
                                                    mode,
                                                    lens: activeLens,
                                                    initialTimestampMs: null,
                                                    hasPackageCamera: hasPkg,
                                                    supportsMessages: canMsg,
                                                })
                                            }
                                            onOpenAtTimestamp={(tsMs) =>
                                                setExpandedCam({
                                                    id: cam.id,
                                                    name: cam.name,
                                                    mode: "timeline",
                                                    lens: activeLens,
                                                    initialTimestampMs: tsMs,
                                                    hasPackageCamera: hasPkg,
                                                    supportsMessages: canMsg,
                                                })
                                            }
                                            onOpenMessages={() =>
                                                setMessageSheet({
                                                    open: true,
                                                    targetId: cam.id,
                                                    tab: "screen",
                                                })
                                            }
                                            onOpenControls={() => setControlsCamId(cam.id)}
                                            onToggleLens={() =>
                                                setLensByCam((prev) => ({
                                                    ...prev,
                                                    [cam.id]: prev[cam.id] === "package" ? "main" : "package",
                                                }))
                                            }
                                        />
                                    );
                                })}
                            </div>

                            <DragOverlay dropAnimation={CAMERA_DROP_ANIMATION}>
                                {(source) => {
                                    const dragged = cameras.find((c) => c.id === String(source.id));
                                    if (!dragged) return null;
                                    const draggedLens: CameraLens = resourceHasPackageCamera(dragged)
                                        ? (lensByCam[dragged.id] ?? "main")
                                        : "main";
                                    return (
                                        <div className="sentinel-surface-card pointer-events-none w-[min(86vw,360px)] overflow-hidden rounded-2xl shadow-[var(--shadow-md)] ring-2 ring-[var(--accent)]">
                                            <img
                                                src={cameraSnapshotUrl(dragged.id, draggedLens)}
                                                alt={dragged.name}
                                                draggable={false}
                                                className="aspect-video w-full select-none bg-[var(--bg-terminal)] object-cover"
                                            />
                                            <div className="flex items-center gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface-solid)] px-3.5 py-2.5 text-[13px] font-semibold text-[var(--text-primary)]">
                                                <GripVertical className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                <span className="truncate">{dragged.name}</span>
                                            </div>
                                        </div>
                                    );
                                }}
                            </DragOverlay>
                        </DragDropProvider>

                        {/* Quick jump to Clips at bottom of feeds for muscle memory */}
                        <div className="flex justify-center pt-1">
                            <button
                                type="button"
                                onClick={() => setActiveView("clips")}
                                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--accent)] active:scale-95"
                            >
                                <Film className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span>Browse Recent Detection Clips</span>
                            </button>
                        </div>
                    </>
                )
            ) : activeView === "clips" ? (
                cameras.length > 0 ? (
                    <CameraDetectionsGallery
                        cameras={cameras}
                        onSelectClip={(cam, tsMs, eventId) =>
                            setExpandedCam({
                                id: cam.id,
                                name: cam.name,
                                mode: "timeline",
                                lens: "main",
                                initialTimestampMs: tsMs,
                                initialEventId: eventId,
                                hasPackageCamera: resourceHasPackageCamera(cam),
                                supportsMessages: canUseDoorbellMessages && resourceSupportsMessages(cam),
                            })
                        }
                    />
                ) : (
                    <EmptyState
                        title="No cameras discovered"
                        description="Connect a camera integration to browse smart detection clips."
                    />
                )
            ) : activeView === "memory" ? (
                <VisualMemoryPanel cameras={cameras} />
            ) : activeView === "bookmarks" ? (
                savedBookmarks.length === 0 ? (
                    <div className="sentinel-surface-card rounded-2xl px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                        No saved timeline bookmarks yet. Open any camera timeline or Sync Timeline and tap{" "}
                        <span className="font-semibold text-[var(--text-primary)]">Bookmark</span> to pin
                        deliveries, contractors, or notable moments.
                    </div>
                ) : (
                    <div className="sentinel-surface-card divide-y divide-[var(--border-subtle)]/65 overflow-hidden rounded-2xl">
                        {savedBookmarks.map((bm) => {
                            const targetCam = camById.get(bm.resource_id);
                            return (
                                <div
                                    key={bm.id}
                                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]"
                                >
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (!targetCam) return;
                                            setExpandedCam({
                                                id: targetCam.id,
                                                name: targetCam.name,
                                                mode: resourceSupportsTimeline(targetCam)
                                                    ? "timeline"
                                                    : "live",
                                                lens: "main",
                                                initialTimestampMs: bm.timestamp_ms,
                                                initialEventId: bm.event_id ?? null,
                                                hasPackageCamera: resourceHasPackageCamera(targetCam),
                                                supportsMessages:
                                                    canUseDoorbellMessages &&
                                                    resourceSupportsMessages(targetCam),
                                            });
                                        }}
                                        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left transition hover:text-[var(--accent)]"
                                    >
                                        <Bookmark className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warn)]" />
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="truncate font-semibold text-[var(--text-primary)]">
                                                    {bm.title}
                                                </span>
                                                <Badge tone="accent">{bm.tag}</Badge>
                                                <span className="text-[11.5px] text-[var(--text-muted)]">
                                                    {bm.camera_name}
                                                </span>
                                            </div>
                                            {bm.note && (
                                                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                                                    {bm.note}
                                                </p>
                                            )}
                                            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                                {new Date(bm.timestamp_ms).toLocaleString()} · saved by{" "}
                                                {bm.created_by}
                                            </div>
                                        </div>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => deleteBookmarkMut.mutate(bm.id)}
                                        aria-label={`Delete bookmark ${bm.title}`}
                                        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--status-err)]"
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )
            ) : (
                <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex h-8 items-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                            {(
                                [
                                    { id: "all", label: "All" },
                                    { id: "messages", label: "Messages" },
                                    { id: "detections", label: "Rings & Motion" },
                                ] as const
                            ).map((opt) => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setLogCategory(opt.id)}
                                    className={`h-full cursor-pointer rounded-full px-2.5 font-semibold transition ${
                                        logCategory === opt.id
                                            ? "sentinel-nav-pill-active"
                                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                        {cameras.length > 1 && (
                            <select
                                value={logCamId}
                                onChange={(e) => setLogCamId(e.target.value)}
                                aria-label="Filter events by camera"
                                className="h-8 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)]"
                            >
                                <option value="all">All Cameras</option>
                                {cameras.map((c) => (
                                    <option key={c.id} value={c.id}>
                                        {c.name}
                                    </option>
                                ))}
                            </select>
                        )}
                    </div>

                    {cameraLog.length === 0 ? (
                        <div className="sentinel-surface-card rounded-2xl px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                            No logged camera events yet. Doorbell rings, motion, screen messages, and voice
                            announcements appear here.
                        </div>
                    ) : (
                        <div className="sentinel-surface-card divide-y divide-[var(--border-subtle)]/65 overflow-hidden rounded-2xl">
                            {cameraLog.slice(0, 25).map((ev) => {
                                const targetCam = ev.resourceId ? camById.get(ev.resourceId) : undefined;
                                const evTs = Date.parse(ev.timestamp);
                                const canOpenClip =
                                    ev.category === "detections" &&
                                    Boolean(targetCam) &&
                                    Number.isFinite(evTs);

                                const rowContent = (
                                    <>
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <span
                                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                                                    ev.category === "messages"
                                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                                }`}
                                            >
                                                {ev.category === "messages" ? (
                                                    <MessageSquare className="h-3.5 w-3.5" />
                                                ) : (
                                                    <Bell className="h-3.5 w-3.5" />
                                                )}
                                            </span>
                                            <div className="min-w-0 text-left">
                                                <div className="truncate font-medium text-[var(--text-primary)]">
                                                    {ev.title}
                                                </div>
                                                <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                                    {ev.detail}
                                                    {ev.actor ? ` · ${ev.actor}` : ""}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-2">
                                            {canOpenClip && (
                                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                                                    <Play className="h-2.5 w-2.5 fill-current" />
                                                    Clip
                                                </span>
                                            )}
                                            <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                                                {new Date(ev.timestamp).toLocaleTimeString([], {
                                                    hour: "numeric",
                                                    minute: "2-digit",
                                                })}
                                            </span>
                                        </div>
                                    </>
                                );

                                if (canOpenClip && targetCam) {
                                    return (
                                        <button
                                            key={ev.id}
                                            type="button"
                                            onClick={() =>
                                                setExpandedCam({
                                                    id: targetCam.id,
                                                    name: targetCam.name,
                                                    mode: "timeline",
                                                    lens: "main",
                                                    initialTimestampMs: ev.clipTimestampMs ?? evTs,
                                                    initialEventId: ev.clipEventId,
                                                    hasPackageCamera: resourceHasPackageCamera(targetCam),
                                                    supportsMessages:
                                                        canUseDoorbellMessages &&
                                                        resourceSupportsMessages(targetCam),
                                                })
                                            }
                                            className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-[13.5px] transition hover:bg-[var(--bg-subtle)]/55 sm:py-2.5 sm:text-[13px]"
                                        >
                                            {rowContent}
                                        </button>
                                    );
                                }

                                return (
                                    <div
                                        key={ev.id}
                                        className="flex items-center justify-between gap-3 px-4 py-3 text-[13.5px] sm:py-2.5 sm:text-[13px]"
                                    >
                                        {rowContent}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>
            )}

            {expandedCam && (
                <CameraFullscreenPlayer
                    key={`${expandedCam.id}-${expandedCam.mode}-${expandedCam.initialTimestampMs ?? "live"}-${expandedCam.initialEventId ?? ""}`}
                    cam={{ id: expandedCam.id, name: expandedCam.name }}
                    cameraResource={camById.get(expandedCam.id)}
                    allCameras={cameras}
                    initialMode={expandedCam.mode}
                    initialLens={expandedCam.lens}
                    initialTimestampMs={expandedCam.initialTimestampMs ?? null}
                    initialEventId={expandedCam.initialEventId ?? null}
                    hasPackageCamera={expandedCam.hasPackageCamera}
                    supportsMessages={expandedCam.supportsMessages}
                    onSelectCamera={(nextCam, currentMode) =>
                        setExpandedCam({
                            id: nextCam.id,
                            name: nextCam.name,
                            mode: resourceSupportsTimeline(nextCam) ? currentMode : "live",
                            lens: "main",
                            initialTimestampMs: null,
                            initialEventId: null,
                            hasPackageCamera: resourceHasPackageCamera(nextCam),
                            supportsMessages: canUseDoorbellMessages && resourceSupportsMessages(nextCam),
                        })
                    }
                    onOpenMessages={(tab) => {
                        const target = expandedCam.id;
                        setExpandedCam(null);
                        setMessageSheet({ open: true, targetId: target, tab });
                    }}
                    onClose={() => setExpandedCam(null)}
                />
            )}

            {syncOpen && timelineCameras.length > 1 && (
                <MultiCamSyncModal
                    cameras={timelineCameras}
                    onOpenCameraAt={(cam, tsMs, eventId) => {
                        setSyncOpen(false);
                        const hasPkg = resourceHasPackageCamera(cam);
                        const canMsg = canUseDoorbellMessages && resourceSupportsMessages(cam);
                        setExpandedCam({
                            id: cam.id,
                            name: cam.name,
                            mode: "timeline",
                            lens: "main",
                            initialTimestampMs: tsMs,
                            initialEventId: eventId ?? null,
                            hasPackageCamera: hasPkg,
                            supportsMessages: canMsg,
                        });
                    }}
                    onClose={() => setSyncOpen(false)}
                />
            )}

            {doorbells.length > 0 && (
                <DoorbellMessageSheet
                    open={messageSheet.open}
                    onOpenChange={(open) => setMessageSheet((prev) => ({ ...prev, open }))}
                    doorbells={doorbells}
                    initialTargetId={messageSheet.targetId}
                    initialTab={messageSheet.tab}
                />
            )}

            {controlsCamId && camById.get(controlsCamId) && (
                <CameraHardwareDrawer
                    camera={camById.get(controlsCamId)!}
                    mode="sheet"
                    onClose={() => setControlsCamId(null)}
                />
            )}
        </div>
    );
}
