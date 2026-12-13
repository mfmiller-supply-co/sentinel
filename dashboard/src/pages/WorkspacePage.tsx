import { Suspense, lazy, useEffect, useState } from "react";
import { DragDropProvider, DragOverlay, KeyboardSensor, PointerSensor } from "@dnd-kit/react";
import { isSortableOperation, useSortable } from "@dnd-kit/react/sortable";
import { move } from "@dnd-kit/helpers";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    Check,
    ChevronDown,
    ChevronRight,
    Columns,
    Copy,
    EyeOff,
    Flame,
    GripVertical,
    Lightbulb,
    MoonStar,
    Network,
    Pencil,
    Plane,
    Plus,
    Radar,
    Redo2,
    Settings2,
    SlidersHorizontal,
    Sun,
    Thermometer,
    Trash2,
    Undo2,
    Video,
    Workflow,
} from "lucide-react";
import {
    SentinelApiError,
    api,
    sentinelQueries,
    type LauncherApp,
    type WidgetInstance,
    type Workspace,
    type WorkspaceSection,
} from "../api/client";
import { UnifiedScenesStrip } from "../components/AdaptiveAndScenesPanel";
import { DailyBriefingCard } from "../components/DailyBriefingCard";
import { DecemberWrappedBanner } from "../components/DecemberWrappedBanner";
import { MobileThumbControlPlane } from "../components/MobileThumbControlPlane";
import { RouteSkeleton } from "../components/StateScreens";
import { UpcomingMaintenanceCard } from "../components/house/UpcomingMaintenanceCard";
import { Badge, Button, ModalDialog } from "../components/ui";
import { toast } from "../store/toastStore";
import { useUiStore } from "../store/uiStore";
import { useTheme } from "../theme/useTheme";
import { FlipCalendarWidget, HeroWeatherCard, WorkspaceBrandWidget } from "../widgets/HeroWidgets";
import { WIDGET_CATALOG, getWidgetMeta, renderWidgetBody } from "../widgets/registry";

const AppEditorModal = lazy(() =>
    import("../components/AppEditorModal").then((m) => ({ default: m.AppEditorModal })),
);
const WidgetSettingsModal = lazy(() =>
    import("../components/WidgetSettingsModal").then((m) => ({ default: m.WidgetSettingsModal })),
);

function createEmptyLauncherApp(): LauncherApp {
    const now = new Date().toISOString();
    return {
        id: `app-${Date.now().toString(36)}`,
        name: "",
        description: "",
        url: "",
        local_url: null,
        external_url: null,
        icon: { kind: "favicon", site_url: "", cached_hash: null },
        categories: [],
        tags: [],
        group_name: "General",
        favorite: false,
        open_mode: "new_tab",
        shortcut: null,
        resource_id: null,
        health_check: null,
        health_status: { state: "unknown" },
        launch_count: 0,
        last_launched_at: null,
        archived: false,
        display_order: 0,
        display_prefs: {},
        created_at: now,
        updated_at: now,
    };
}

const HERO_SECTION_ID = "__hero__";

interface HeroWidgetItem {
    widget: WidgetInstance;
    hidden?: boolean;
}

function defaultHeroWidgets(): HeroWidgetItem[] {
    return [
        {
            widget: {
                id: "hero-workspace-brand",
                widget_type: "workspace_brand",
                schema_version: 1,
                title: "Workspace Identity",
                col_span: 4,
                row_span: 1,
                order: 0,
                presentation: "medium",
                config: {
                    name: "",
                    subtitle: "",
                    show_greeting: true,
                    icon_data_url: "",
                    icon_style: "framed",
                },
            },
        },
        {
            widget: {
                id: "hero-flip-calendar",
                widget_type: "flip_calendar",
                schema_version: 1,
                title: "Flip Calendar",
                col_span: 4,
                row_span: 1,
                order: 1,
                presentation: "medium",
                config: {
                    calendar_style: "crimson",
                    show_time: false,
                    show_week: true,
                },
            },
        },
        {
            widget: {
                id: "hero-weather",
                widget_type: "weather",
                schema_version: 1,
                title: "Local Weather",
                col_span: 4,
                row_span: 1,
                order: 2,
                presentation: "medium",
                config: {
                    label: "Home",
                    latitude: 40.7128,
                    longitude: -74.006,
                    unit: "F",
                    show_details: true,
                },
            },
        },
    ];
}

const SPAN_CHOICES = [3, 4, 6, 8, 12];

const WORKSPACE_DND_SENSORS = [
    PointerSensor.configure({
        activationConstraints: () => undefined,
        preventActivation(event, source) {
            const target = event.target;
            if (target instanceof HTMLElement && target.closest("input, textarea, select")) {
                return true;
            }
            const handle = source.handle;
            if (handle && target instanceof Node) {
                return !handle.contains(target);
            }
            return false;
        },
    }),
    KeyboardSensor,
];

const WORKSPACE_SORTABLE_TRANSITION = {
    duration: 240,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    idle: false,
} as const;

const WORKSPACE_DROP_ANIMATION = {
    duration: 200,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

function colSpanClass(span: number): string {
    if (span >= 12) return "col-span-12";
    if (span >= 8) return "col-span-12 lg:col-span-8";
    if (span >= 6) return "col-span-12 md:col-span-6";
    if (span >= 4) return "col-span-12 md:col-span-6 xl:col-span-4";
    return "col-span-12 sm:col-span-6 xl:col-span-3";
}

function heroColSpanClass(span: number): string {
    if (span >= 12) return "col-span-12";
    if (span >= 8) return "col-span-12 sm:col-span-8";
    if (span >= 6) return "col-span-12 sm:col-span-6";
    if (span >= 4) return "col-span-12 sm:col-span-4";
    return "col-span-12 sm:col-span-3";
}

function SortableHeroWidgetCard({
    item,
    index,
    total,
    editMode,
    workspaceName,
    onMove,
    onConfigure,
    onToggleHidden,
}: {
    item: HeroWidgetItem;
    index: number;
    total: number;
    editMode: boolean;
    workspaceName: string;
    onMove: (delta: -1 | 1) => void;
    onConfigure: () => void;
    onToggleHidden: () => void;
}) {
    const w = item.widget;
    const { ref, handleRef, isDragging } = useSortable({
        id: w.id,
        index,
        group: HERO_SECTION_ID,
        type: "hero-widget",
        disabled: !editMode,
        transition: WORKSPACE_SORTABLE_TRANSITION,
    });
    const meta = getWidgetMeta(w.widget_type);
    const Icon = meta.icon;
    const isCompact = w.presentation === "compact";
    const isExpanded = w.presentation === "expanded";

    return (
        <div
            ref={ref}
            className={`group relative flex min-w-0 items-center overflow-hidden rounded-2xl transition-[border-color,background-color,box-shadow] duration-150 ${heroColSpanClass(
                w.col_span,
            )} ${
                isCompact
                    ? "min-h-[62px] px-2.5 py-2 sm:min-h-[68px] sm:px-3"
                    : isExpanded
                      ? "min-h-[78px] px-3.5 py-3 sm:min-h-[92px] sm:px-5 sm:py-4"
                      : "min-h-[70px] px-3 py-2.5 sm:min-h-[82px] sm:px-4 sm:py-3"
            } ${
                isDragging
                    ? "border-2 border-dashed border-[var(--accent)] bg-[var(--accent-soft)]/30 shadow-[inset_0_0_24px_var(--accent-soft)]"
                    : editMode
                      ? "sentinel-surface-card border-[var(--accent)]/45 ring-1 ring-[var(--accent)]/25"
                      : "sentinel-surface-card hover:border-[var(--border-strong)]"
            }`}
        >
            {/* Exact-size dotted dropzone label while dragging */}
            {isDragging && (
                <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-2">
                    <div className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--accent)]/45 bg-[var(--bg-elevated)] px-3 py-1 text-[11.5px] font-semibold text-[var(--accent)] shadow-sm">
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">Drop {w.title || meta.name} here</span>
                        <span className="shrink-0 font-mono text-[10.5px] opacity-75">{w.col_span}/12</span>
                    </div>
                </div>
            )}

            <div
                className={`min-w-0 flex-1 ${isDragging ? "pointer-events-none invisible select-none" : ""}`}
            >
                {w.widget_type === "workspace_brand" ? (
                    <WorkspaceBrandWidget
                        widget={w}
                        fallbackName={workspaceName}
                        compact={isCompact || w.col_span <= 4}
                    />
                ) : w.widget_type === "flip_calendar" ? (
                    <FlipCalendarWidget widget={w} compact={isCompact || w.col_span <= 4} />
                ) : (
                    <HeroWeatherCard widget={w} editMode={editMode} />
                )}
            </div>

            {!isDragging &&
                (editMode ? (
                    <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5 shadow-sm">
                        <button
                            ref={handleRef}
                            type="button"
                            title="Drag to reorder"
                            aria-label={`Drag ${w.title || meta.name}`}
                            className="flex h-6 w-6 cursor-grab touch-none items-center justify-center rounded-md text-[var(--accent)] hover:bg-[var(--accent-soft)] active:cursor-grabbing"
                        >
                            <GripVertical className="h-3 w-3" />
                        </button>
                        <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => onMove(-1)}
                            title="Move left"
                            aria-label="Move hero widget left"
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                        >
                            <ArrowLeft className="h-3 w-3" />
                        </button>
                        <button
                            type="button"
                            disabled={index === total - 1}
                            onClick={() => onMove(1)}
                            title="Move right"
                            aria-label="Move hero widget right"
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                        >
                            <ArrowRight className="h-3 w-3" />
                        </button>
                        <button
                            type="button"
                            onClick={onConfigure}
                            title="Customize widget"
                            aria-label={`Customize ${w.title || meta.name}`}
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                        >
                            <SlidersHorizontal className="h-3 w-3" />
                        </button>
                        <button
                            type="button"
                            onClick={onToggleHidden}
                            title="Hide widget"
                            aria-label={`Hide ${w.title || meta.name}`}
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                        >
                            <EyeOff className="h-3 w-3" />
                        </button>
                    </div>
                ) : (
                    <button
                        type="button"
                        onClick={onConfigure}
                        title="Customize widget"
                        aria-label={`Customize ${w.title || meta.name}`}
                        className="absolute top-2 right-2 flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] group-hover:opacity-100"
                    >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                    </button>
                ))}
        </div>
    );
}

function SortableWidgetCard({
    widget,
    index,
    sectionId,
    editMode,
    onUpdateWidget,
    onConfigureWidget,
    onDeleteWidget,
    onRequestAddApp,
}: {
    widget: WidgetInstance;
    index: number;
    sectionId: string;
    editMode: boolean;
    onUpdateWidget: (updated: WidgetInstance) => void;
    onConfigureWidget: () => void;
    onDeleteWidget: (id: string) => void;
    onRequestAddApp: () => void;
}) {
    const { ref, handleRef, isDragging } = useSortable({
        id: widget.id,
        index,
        group: sectionId,
        type: "widget",
        disabled: !editMode,
        transition: WORKSPACE_SORTABLE_TRANSITION,
    });
    const meta = getWidgetMeta(widget.widget_type);
    const Icon = meta.icon;

    const cycleSpan = () => {
        const idx = SPAN_CHOICES.indexOf(widget.col_span);
        const nextSpan = SPAN_CHOICES[(idx + 1) % SPAN_CHOICES.length] ?? 6;
        onUpdateWidget({ ...widget, col_span: nextSpan });
    };

    const cyclePresentation = () => {
        const modes = ["compact", "medium", "expanded"];
        const idx = modes.indexOf(widget.presentation);
        onUpdateWidget({ ...widget, presentation: modes[(idx + 1) % modes.length] ?? "medium" });
    };

    return (
        <article
            ref={ref}
            className={`widget-container relative flex min-w-0 max-w-full flex-col overflow-hidden rounded-2xl transition-[border-color,background-color,box-shadow] duration-150 ${colSpanClass(
                widget.col_span,
            )} ${
                isDragging
                    ? "border-2 border-dashed border-[var(--accent)] bg-[var(--accent-soft)]/25 shadow-[inset_0_0_32px_var(--accent-soft)]"
                    : editMode
                      ? "sentinel-surface-card ring-1 ring-[var(--accent)]/30"
                      : "sentinel-surface-card hover:border-[var(--border-strong)]"
            }`}
        >
            {/* Exact-size dotted dropzone indicator matching the dragged widget's footprint */}
            {isDragging && (
                <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 p-4 text-center">
                    <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--accent)]/45 bg-[var(--bg-elevated)] px-3.5 py-1.5 text-[12.5px] font-semibold text-[var(--accent)] shadow-md">
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">Drop &ldquo;{widget.title || meta.name}&rdquo; here</span>
                        <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px]">
                            {widget.col_span}/12
                        </span>
                    </div>
                </div>
            )}

            <div
                className={`flex items-center justify-between gap-2 ${
                    isDragging ? "pointer-events-none invisible select-none" : ""
                } ${
                    editMode
                        ? "border-b border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 px-3 py-2 sm:px-3.5"
                        : "px-3.5 pt-3 pb-1 sm:px-4.5 sm:pt-3.5 sm:pb-1.5"
                }`}
            >
                <div className="flex min-w-0 items-center gap-2">
                    {editMode && (
                        <button
                            ref={handleRef}
                            type="button"
                            aria-label={`Drag ${widget.title || meta.name}`}
                            className="flex h-7 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg bg-[var(--accent-soft)]/70 text-[var(--accent)] transition hover:bg-[var(--accent-soft)] active:cursor-grabbing"
                        >
                            <GripVertical className="h-3.5 w-3.5" />
                        </button>
                    )}
                    <span className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Icon className="h-3.5 w-3.5" />
                    </span>
                    <h3 className="truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                        {widget.title || meta.name}
                    </h3>
                </div>

                {editMode && (
                    <div className="flex shrink-0 items-center gap-1.5">
                        <button
                            type="button"
                            onClick={cycleSpan}
                            title="Cycle widget width"
                            className="hidden h-8 cursor-pointer items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] sm:inline-flex"
                        >
                            {widget.col_span}/12
                        </button>
                        <button
                            type="button"
                            onClick={cyclePresentation}
                            title="Cycle density presentation"
                            className="hidden h-8 cursor-pointer items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium capitalize text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] md:inline-flex"
                        >
                            {widget.presentation}
                        </button>
                        <button
                            type="button"
                            onClick={onConfigureWidget}
                            title="Configure widget"
                            aria-label={`Configure ${widget.title || meta.name}`}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-95"
                        >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={() => onDeleteWidget(widget.id)}
                            aria-label={`Remove ${widget.title || meta.name}`}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition hover:border-[var(--status-err)]/50 hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)] active:scale-95"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    </div>
                )}
            </div>

            <div
                className={`sentinel-card-body flex flex-1 flex-col px-3.5 pb-3.5 sm:px-4.5 sm:pb-4 ${
                    editMode ? "pt-3" : "pt-1.5"
                } ${isDragging ? "pointer-events-none invisible select-none" : ""}`}
            >
                {renderWidgetBody(
                    widget,
                    (nextConfig) => onUpdateWidget({ ...widget, config: nextConfig }),
                    onRequestAddApp,
                )}
            </div>
        </article>
    );
}

export function WorkspacePage() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const search = useSearch({ strict: false }) as { ws?: string };
    const { allThemes, setWorkspaceOverrideThemeId } = useTheme();

    const { data: workspaces = [], isLoading } = useQuery(sentinelQueries.workspaces());
    const editMode = useUiStore((s) => s.workspaceEditMode);
    const setEditMode = useUiStore((s) => s.setWorkspaceEditMode);
    const toggleEditMode = useUiStore((s) => s.toggleWorkspaceEditMode);
    const [draftWorkspace, setDraftWorkspace] = useState<Workspace | null>(null);
    const [undoStack, setUndoStack] = useState<Workspace[]>([]);
    const [redoStack, setRedoStack] = useState<Workspace[]>([]);
    const [addWidgetSectionId, setAddWidgetSectionId] = useState<string | null>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [newWsOpen, setNewWsOpen] = useState(false);
    const [newWsName, setNewWsName] = useState("");
    const [notice, setNotice] = useState<string | null>(null);
    const [quickAddApp, setQuickAddApp] = useState<LauncherApp | null>(null);
    const [quickAddError, setQuickAddError] = useState<string | null>(null);
    const [editingWidget, setEditingWidget] = useState<{
        sectionId: string;
        widget: WidgetInstance;
    } | null>(null);
    const [sceneBusy, setSceneBusy] = useState<string | null>(null);
    const [mobileWidgetsOpen, setMobileWidgetsOpen] = useState(false);
    const [draftHeroItems, setDraftHeroItems] = useState<HeroWidgetItem[] | null>(null);
    const { data: discoveredDevices = [] } = useQuery(sentinelQueries.discoveredDevices());
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: heroWidgetsPref } = useQuery({
        queryKey: ["preference", "workspace_hero_widgets"],
        queryFn: () => api.getPreference("workspace_hero_widgets"),
        staleTime: 60_000,
        retry: false,
    });
    const saveHeroWidgetsMut = useMutation({
        mutationFn: (nextMap: Record<string, HeroWidgetItem[]>) =>
            api.putPreference("workspace_hero_widgets", { schema_version: 1, by_workspace: nextMap }),
        onSuccess: (_data, nextMap) => {
            queryClient.setQueryData(["preference", "workspace_hero_widgets"], {
                schema_version: 1,
                by_workspace: nextMap,
            });
        },
    });
    const newLanDevices = discoveredDevices.filter(
        (d) => !d.already_configured && d.setup_flow !== "info_only",
    );

    const addAppMutation = useMutation({
        mutationFn: api.upsertLauncherApp,
        onSuccess: (saved) => {
            setQuickAddError(null);
            setQuickAddApp(null);
            toast.ok(`Added "${saved.name}" to your launcher`);
            queryClient.setQueryData<LauncherApp[]>(["launcher-apps", false], (prev) => {
                if (!prev) return [saved];
                const exists = prev.some((a) => a.id === saved.id);
                return exists ? prev.map((a) => (a.id === saved.id ? saved : a)) : [...prev, saved];
            });
            void queryClient.invalidateQueries({ queryKey: ["launcher-apps"] });
        },
        onError: (err) => {
            setQuickAddError(err instanceof Error ? err.message : "Failed to save application");
        },
    });

    const serverWorkspace =
        workspaces.find((w) => search.ws && (w.slug === search.ws || w.id === search.ws)) ??
        workspaces.find((w) => w.is_default) ??
        workspaces[0] ??
        null;

    const activeWorkspace =
        draftWorkspace &&
        serverWorkspace &&
        draftWorkspace.id === serverWorkspace.id &&
        draftWorkspace.revision >= serverWorkspace.revision
            ? draftWorkspace
            : serverWorkspace;

    // Apply per-workspace theme override when present, clean up on unmount
    useEffect(() => {
        setWorkspaceOverrideThemeId(activeWorkspace?.theme_override ?? null);
        return () => setWorkspaceOverrideThemeId(null);
    }, [activeWorkspace?.theme_override, setWorkspaceOverrideThemeId]);

    // Always exit edit mode cleanly when navigating away from Home
    useEffect(() => () => setEditMode(false), [setEditMode]);

    useHotkey("Mod+E", toggleEditMode, { ignoreInputs: true });

    const saveMutation = useMutation({
        mutationFn: ({ ws, expectedRev }: { ws: Workspace; expectedRev?: number }) =>
            api.upsertWorkspace(ws, expectedRev),
        onSuccess: (saved) => {
            setNotice(null);
            queryClient.setQueryData<Workspace[]>(["workspaces"], (prev) => {
                if (!prev) return [saved];
                const exists = prev.some((w) => w.id === saved.id);
                return exists ? prev.map((w) => (w.id === saved.id ? saved : w)) : [...prev, saved];
            });
            setDraftWorkspace(null);
        },
        onError: (err) => {
            if (err instanceof SentinelApiError && err.status === 409) {
                setNotice("Workspace was updated from another session — refreshed latest revision.");
                setDraftWorkspace(null);
                void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
            } else {
                setNotice(err instanceof Error ? err.message : "Failed to save workspace");
            }
        },
    });

    const deleteWsMutation = useMutation({
        mutationFn: (id: string) => api.deleteWorkspace(id),
        onSuccess: () => {
            setDraftWorkspace(null);
            setSettingsOpen(false);
            void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
            void navigate({ to: "/", search: {} });
        },
    });

    const commitWorkspace = (next: Workspace, recordUndo = true) => {
        if (recordUndo && activeWorkspace) {
            setUndoStack((s) => [...s.slice(-19), activeWorkspace]);
            setRedoStack([]);
        }
        setDraftWorkspace(next);
        saveMutation.mutate({ ws: next, expectedRev: activeWorkspace?.revision });
    };

    const handleUndo = () => {
        const prev = undoStack[undoStack.length - 1];
        if (!prev || !activeWorkspace) return;
        setUndoStack((s) => s.slice(0, -1));
        setRedoStack((s) => [...s, activeWorkspace]);
        commitWorkspace({ ...prev, revision: activeWorkspace.revision }, false);
    };

    const handleRedo = () => {
        const next = redoStack[redoStack.length - 1];
        if (!next || !activeWorkspace) return;
        setRedoStack((s) => s.slice(0, -1));
        setUndoStack((s) => [...s, activeWorkspace]);
        commitWorkspace({ ...next, revision: activeWorkspace.revision }, false);
    };

    const addSection = () => {
        if (!activeWorkspace) return;
        const sec: WorkspaceSection = {
            id: `sec-${Date.now().toString(36)}`,
            title: `Section ${activeWorkspace.sections.length + 1}`,
            collapsed: false,
            columns: 12,
            order: activeWorkspace.sections.length,
            widgets: [],
        };
        commitWorkspace({
            ...activeWorkspace,
            sections: [...activeWorkspace.sections, sec],
        });
    };

    const addWidgetToSection = (sectionId: string, widgetType: string) => {
        if (!activeWorkspace) return;
        const meta = getWidgetMeta(widgetType);
        const inst: WidgetInstance = {
            id: `w-${Date.now().toString(36)}`,
            widget_type: meta.type,
            title: meta.name,
            schema_version: 1,
            col_span: meta.defaultColSpan,
            row_span: 1,
            order: 99,
            presentation: "medium",
            config: { ...meta.defaultConfig },
            mobile_override: null,
        };
        commitWorkspace({
            ...activeWorkspace,
            sections: activeWorkspace.sections.map((sec) =>
                sec.id === sectionId ? { ...sec, widgets: [...sec.widgets, inst] } : sec,
            ),
        });
        setAddWidgetSectionId(null);
    };

    const createWorkspace = (duplicateFrom?: Workspace) => {
        const name = newWsName.trim() || (duplicateFrom ? `${duplicateFrom.name} Copy` : "Work");
        const slug = name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "");
        const now = new Date().toISOString();
        const fresh: Workspace = {
            id: `ws-${Date.now().toString(36)}`,
            name,
            slug: `${slug || "workspace"}-${Date.now().toString(36).slice(-3)}`,
            icon: { kind: "catalog", source: "lucide", slug: "compass" },
            is_default: false,
            theme_override: duplicateFrom?.theme_override ?? null,
            background: {},
            density: "comfortable",
            schema_version: 1,
            revision: 1,
            display_order: workspaces.length,
            sections: duplicateFrom
                ? duplicateFrom.sections.map((s) => ({
                      ...s,
                      id: `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                      widgets: s.widgets.map((w) => ({
                          ...w,
                          id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                      })),
                  }))
                : [
                      {
                          id: `sec-${Date.now().toString(36)}`,
                          title: "Quick Launch",
                          collapsed: false,
                          columns: 12,
                          order: 0,
                          widgets: [
                              {
                                  id: `w-${Date.now().toString(36)}-search`,
                                  widget_type: "search_bar",
                                  title: "Quick Search",
                                  schema_version: 1,
                                  col_span: 12,
                                  row_span: 1,
                                  order: 0,
                                  presentation: "medium",
                                  config: {},
                              },
                              {
                                  id: `w-${Date.now().toString(36)}-apps`,
                                  widget_type: "app_grid",
                                  title: "Applications",
                                  schema_version: 1,
                                  col_span: 8,
                                  row_span: 1,
                                  order: 1,
                                  presentation: "medium",
                                  config: {},
                              },
                              {
                                  id: `w-${Date.now().toString(36)}-clock`,
                                  widget_type: "clock",
                                  title: "Clock",
                                  schema_version: 1,
                                  col_span: 4,
                                  row_span: 1,
                                  order: 2,
                                  presentation: "medium",
                                  config: {},
                              },
                          ],
                      },
                  ],
            created_at: now,
            updated_at: now,
        };
        saveMutation.mutate(
            { ws: fresh },
            {
                onSuccess: (saved) => {
                    setNewWsOpen(false);
                    setNewWsName("");
                    void navigate({ to: "/", search: { ws: saved.slug } });
                },
            },
        );
    };

    if (isLoading || !activeWorkspace) {
        return <RouteSkeleton label="Loading personal workspace" />;
    }

    const sectionWidgetMap: Record<string, WidgetInstance[]> = {};
    for (const sec of activeWorkspace.sections) {
        sectionWidgetMap[sec.id] = sec.widgets;
    }

    const showWorkspaceTabs = workspaces.length > 1 || editMode;

    const heroPrefMap: Record<string, HeroWidgetItem[]> =
        heroWidgetsPref &&
        typeof heroWidgetsPref === "object" &&
        typeof (heroWidgetsPref as { by_workspace?: unknown }).by_workspace === "object" &&
        (heroWidgetsPref as { by_workspace?: unknown }).by_workspace !== null
            ? ((heroWidgetsPref as { by_workspace: Record<string, HeroWidgetItem[]> }).by_workspace ?? {})
            : {};

    const rawHeroItems = heroPrefMap[activeWorkspace.id];
    const savedHeroItems: HeroWidgetItem[] =
        Array.isArray(rawHeroItems) && rawHeroItems.length > 0 ? rawHeroItems : defaultHeroWidgets();
    const heroItems: HeroWidgetItem[] = draftHeroItems ?? savedHeroItems;

    const saveHeroItems = (nextItems: HeroWidgetItem[]) => {
        const nextMap = { ...heroPrefMap, [activeWorkspace.id]: nextItems };
        queryClient.setQueryData(["preference", "workspace_hero_widgets"], {
            schema_version: 1,
            by_workspace: nextMap,
        });
        saveHeroWidgetsMut.mutate(nextMap);
    };

    const moveHeroItem = (idx: number, delta: -1 | 1) => {
        const target = idx + delta;
        if (target < 0 || target >= heroItems.length) return;
        const copy = [...heroItems];
        const [moved] = copy.splice(idx, 1);
        if (!moved) return;
        copy.splice(target, 0, moved);
        saveHeroItems(copy);
    };

    const toggleHeroItemHidden = (widgetId: string) => {
        saveHeroItems(
            heroItems.map((item) => (item.widget.id === widgetId ? { ...item, hidden: !item.hidden } : item)),
        );
    };

    const visibleHeroItems = heroItems.filter((item) => !item.hidden);
    const hiddenHeroItems = heroItems.filter((item) => item.hidden);

    // Compact live telemetry strip metrics
    const thermostats = resources.filter((r) => (r.kind as string) === "thermostat");
    const lights = resources.filter(
        (r) => (r.kind as string) === "light" || (r.kind as string) === "floodlight",
    );
    const cameras = resources.filter((r) => r.kind === "camera" || (r.kind as string) === "doorbell");
    const netDevices = resources.filter((r) => (r.kind as string) === "network_device");
    const activeFlows = automations.filter((a) => a.enabled).length;

    const litLightsCount = lights.filter((l) => {
        const st =
            typeof l.state === "object" && l.state !== null ? (l.state as Record<string, unknown>) : {};
        return st.on === true && st.reachable !== false && l.health !== "unreachable";
    }).length;
    const offlineLightsCount = lights.filter((l) => {
        const st =
            typeof l.state === "object" && l.state !== null ? (l.state as Record<string, unknown>) : {};
        return st.reachable === false || l.health === "unreachable";
    }).length;
    const thermoTemps = thermostats
        .map((t) => {
            const st =
                typeof t.state === "object" && t.state !== null ? (t.state as Record<string, unknown>) : {};
            return typeof st.current_temp_f === "number" ? `${st.current_temp_f.toFixed(0)}°` : null;
        })
        .filter((v): v is string => v !== null);
    const totalClients = netDevices.reduce((acc, d) => {
        const st =
            typeof d.state === "object" && d.state !== null ? (d.state as Record<string, unknown>) : {};
        return acc + (typeof st.connected_clients === "number" ? st.connected_clients : 0);
    }, 0);
    const totalPoe = netDevices.reduce((acc, d) => {
        const st =
            typeof d.state === "object" && d.state !== null ? (d.state as Record<string, unknown>) : {};
        return acc + (typeof st.poe_watts === "number" ? st.poe_watts : 0);
    }, 0);
    const healthyCameras = cameras.filter((c) => c.health === "healthy").length;
    const lightGroups = resources.filter((r) => (r.kind as string) === "light_group");

    const runWholeHomeScene = async (mode: "morning" | "cozy" | "goodnight" | "away") => {
        setSceneBusy(mode);
        const cmds: Array<Promise<unknown>> = [];
        const lightTargets = lightGroups.length > 0 ? lightGroups : lights;

        if (mode === "morning") {
            const porch = lightTargets.find((l) => l.name.toLowerCase().includes("porch"));
            if (porch) {
                cmds.push(
                    api.executeCommand({
                        command_name: "switch.set_state",
                        resource_id: porch.id,
                        input: { on: false },
                    }),
                );
            }
            for (const th of thermostats) {
                cmds.push(
                    api.executeCommand({
                        command_name: "climate.set_target_temperature",
                        resource_id: th.id,
                        input: { target_temp_f: 70 },
                    }),
                );
            }
        } else if (mode === "cozy") {
            const cozyTargets = lightGroups.length > 0 ? lightGroups : lights;
            for (const lt of cozyTargets) {
                const st =
                    typeof lt.state === "object" && lt.state !== null
                        ? (lt.state as Record<string, unknown>)
                        : {};
                if (st.reachable === false || lt.health === "unreachable") continue;
                const hasCT = lt.capabilities.some((c) => (c.kind as string) === "color_temp_control");
                cmds.push(
                    api.executeCommand({
                        command_name: hasCT ? "light.set_color_temp" : "light.set_brightness",
                        resource_id: lt.id,
                        input: hasCT ? { color_temp_k: 2400, brightness: 45 } : { brightness: 40 },
                    }),
                );
            }
        } else if (mode === "goodnight") {
            for (const lt of lightTargets) {
                cmds.push(
                    api.executeCommand({
                        command_name: "switch.set_state",
                        resource_id: lt.id,
                        input: { on: false },
                    }),
                );
            }
            for (const th of thermostats) {
                cmds.push(
                    api.executeCommand({
                        command_name: "climate.set_target_temperature",
                        resource_id: th.id,
                        input: { target_temp_f: 66 },
                    }),
                );
            }
        } else {
            for (const lt of lightTargets) {
                cmds.push(
                    api.executeCommand({
                        command_name: "switch.set_state",
                        resource_id: lt.id,
                        input: { on: false },
                    }),
                );
            }
            for (const th of thermostats) {
                const st =
                    typeof th.state === "object" && th.state !== null
                        ? (th.state as Record<string, unknown>)
                        : {};
                const curMode = typeof st.mode === "string" ? st.mode.toLowerCase() : "heat";
                cmds.push(
                    api.executeCommand({
                        command_name: "climate.set_target_temperature",
                        resource_id: th.id,
                        input: { target_temp_f: curMode === "cool" ? 76 : 64 },
                    }),
                );
            }
        }

        await Promise.allSettled(cmds);
        void queryClient.invalidateQueries({ queryKey: ["resources"] });
        const labels = {
            morning: "Morning",
            cozy: "Cozy Evening",
            goodnight: "Goodnight",
            away: "Eco Away",
        };
        toast.ok(`${labels[mode]} applied · ${cmds.length} device command${cmds.length === 1 ? "" : "s"}`);
        setSceneBusy(null);
    };

    return (
        <div className="w-full min-w-0 space-y-3 md:space-y-4">
            {/* Mobile Workspace Tabs (only when multiple workspaces exist) or Unified Edit Dock */}
            {!editMode ? (
                workspaces.length > 1 && (
                    <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5 md:hidden">
                        {workspaces.map((ws) => {
                            const active = ws.id === activeWorkspace.id;
                            return (
                                <button
                                    key={ws.id}
                                    type="button"
                                    onClick={() => {
                                        setDraftWorkspace(null);
                                        void navigate({ to: "/", search: { ws: ws.slug } });
                                    }}
                                    className={`h-8 shrink-0 cursor-pointer rounded-full border px-3 text-[12px] font-medium transition-colors ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    {ws.name}
                                </button>
                            );
                        })}
                    </div>
                )
            ) : (
                <div className="sentinel-surface-card space-y-2 rounded-2xl border-[var(--accent)]/35 p-2.5 md:hidden">
                    <div className="flex items-center justify-between gap-2">
                        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Pencil className="h-3 w-3" />
                            </span>
                            {workspaces.length > 1 ? (
                                workspaces.map((ws) => {
                                    const active = ws.id === activeWorkspace.id;
                                    return (
                                        <button
                                            key={ws.id}
                                            type="button"
                                            onClick={() => {
                                                setDraftWorkspace(null);
                                                void navigate({ to: "/", search: { ws: ws.slug } });
                                            }}
                                            className={`h-7 shrink-0 cursor-pointer rounded-full px-2.5 text-[12px] font-semibold transition ${
                                                active
                                                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {ws.name}
                                        </button>
                                    );
                                })
                            ) : (
                                <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                    Editing {activeWorkspace.name}
                                </span>
                            )}
                            <button
                                type="button"
                                onClick={() => setNewWsOpen(true)}
                                title="Create workspace"
                                aria-label="Create workspace"
                                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-dashed border-[var(--border-strong)] text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                                <Plus className="h-3.5 w-3.5" />
                            </button>
                        </div>

                        <button
                            type="button"
                            onClick={() => setEditMode(false)}
                            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[var(--accent)] px-3.5 text-[12px] font-semibold text-[var(--accent-fg)] shadow-sm transition active:scale-95"
                        >
                            <Check className="h-3.5 w-3.5" />
                            Done
                        </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/65 pt-2">
                        <div className="inline-flex items-center rounded-xl bg-[var(--bg-canvas)]/70 p-0.5">
                            <button
                                type="button"
                                disabled={undoStack.length === 0}
                                onClick={handleUndo}
                                title="Undo"
                                aria-label="Undo layout change"
                                className="flex h-7 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-35"
                            >
                                <Undo2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                disabled={redoStack.length === 0}
                                onClick={handleRedo}
                                title="Redo"
                                aria-label="Redo layout change"
                                className="flex h-7 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-35"
                            >
                                <Redo2 className="h-3.5 w-3.5" />
                            </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={addSection}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--border-strong)] active:scale-95"
                            >
                                <Columns className="h-3.5 w-3.5 text-[var(--accent)]" />
                                Section
                            </button>
                            <button
                                type="button"
                                onClick={() => setSettingsOpen(true)}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--border-strong)] active:scale-95"
                            >
                                <Settings2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                Settings
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Calm Architectural Header: Desktop Workspace Tabs/Actions + All-Viewport Customizable Hero Widget Trio */}
            <div className="space-y-2.5 md:space-y-3">
                <div className="hidden flex-wrap items-center justify-between gap-3 md:flex">
                    {showWorkspaceTabs ? (
                        <div className="flex min-w-0 max-w-full items-center gap-2 overflow-x-auto py-0.5 [scrollbar-width:none]">
                            {workspaces.map((ws) => {
                                const active = ws.id === activeWorkspace.id;
                                return (
                                    <button
                                        key={ws.id}
                                        type="button"
                                        onClick={() => {
                                            setDraftWorkspace(null);
                                            void navigate({ to: "/", search: { ws: ws.slug } });
                                        }}
                                        className={`min-h-[40px] shrink-0 cursor-pointer rounded-xl border px-4 py-1.5 text-[14px] font-medium transition-colors ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {ws.name}
                                    </button>
                                );
                            })}
                            <button
                                type="button"
                                onClick={() => setNewWsOpen(true)}
                                title="Create workspace"
                                aria-label="Create workspace"
                                className="flex h-[40px] w-[40px] shrink-0 cursor-pointer items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                                <Plus className="h-4.5 w-4.5" />
                            </button>
                        </div>
                    ) : (
                        <div className="flex min-w-0 items-center gap-2">
                            {newLanDevices.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => void navigate({ to: "/integrations" })}
                                    className="flex min-h-[36px] cursor-pointer items-center gap-2 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 px-3.5 py-1.5 text-left transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/70"
                                >
                                    <Radar className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                                        {newLanDevices.length} new{" "}
                                        {newLanDevices.length === 1 ? "device" : "devices"} on LAN →
                                    </span>
                                </button>
                            )}
                        </div>
                    )}

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {!editMode && (
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setQuickAddError(null);
                                    setQuickAddApp(createEmptyLauncherApp());
                                }}
                            >
                                <Plus className="h-3.5 w-3.5" /> Add App
                            </Button>
                        )}
                        {editMode && (
                            <>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={undoStack.length === 0}
                                    onClick={handleUndo}
                                    title="Undo layout change"
                                >
                                    <Undo2 className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={redoStack.length === 0}
                                    onClick={handleRedo}
                                    title="Redo layout change"
                                >
                                    <Redo2 className="h-3.5 w-3.5" />
                                </Button>
                                <Button size="sm" onClick={addSection}>
                                    <Columns className="h-3.5 w-3.5" /> Add Section
                                </Button>
                                <Button size="sm" onClick={() => setSettingsOpen(true)}>
                                    <Settings2 className="h-3.5 w-3.5" /> Workspace Settings
                                </Button>
                            </>
                        )}
                        <Button
                            size="sm"
                            variant={editMode ? "primary" : "secondary"}
                            onClick={toggleEditMode}
                        >
                            {editMode ? (
                                <>
                                    <Check className="h-3.5 w-3.5" />
                                    <span>Done Editing</span>
                                </>
                            ) : (
                                <>
                                    <Pencil className="h-3.5 w-3.5" />
                                    <span>Customize</span>
                                </>
                            )}
                        </Button>
                    </div>
                </div>

                {/* Customizable Top Hero Widget Row: Desktop always visible; Mobile visible in Customize mode */}
                {visibleHeroItems.length > 0 && (
                    <div className={editMode ? "block" : "hidden md:block"}>
                        <DragDropProvider
                            sensors={WORKSPACE_DND_SENSORS}
                            onDragOver={(event) => {
                                if (!editMode || !isSortableOperation(event.operation)) return;
                                const currentIds = visibleHeroItems.map((h) => h.widget.id);
                                const nextIds = move(currentIds, event);
                                const byId = new Map(visibleHeroItems.map((h) => [h.widget.id, h]));
                                const nextVisible = nextIds
                                    .map((id) => byId.get(id))
                                    .filter((it): it is HeroWidgetItem => Boolean(it));
                                const hiddenOnes = heroItems.filter((i) => i.hidden);
                                setDraftHeroItems([
                                    ...nextVisible.map((it, i) => ({
                                        ...it,
                                        widget: { ...it.widget, order: i },
                                    })),
                                    ...hiddenOnes,
                                ]);
                            }}
                            onDragEnd={(event) => {
                                if (!editMode) return;
                                if (event.canceled) {
                                    setDraftHeroItems(null);
                                    return;
                                }
                                if (draftHeroItems) {
                                    saveHeroItems(draftHeroItems);
                                    setDraftHeroItems(null);
                                }
                            }}
                        >
                            <div className="grid grid-cols-12 gap-2 sm:gap-2.5 md:gap-3">
                                {visibleHeroItems.map((item, idx) => (
                                    <SortableHeroWidgetCard
                                        key={item.widget.id}
                                        item={item}
                                        index={idx}
                                        total={visibleHeroItems.length}
                                        editMode={editMode}
                                        workspaceName={activeWorkspace.name}
                                        onMove={(delta) => {
                                            const realIdx = heroItems.findIndex(
                                                (h) => h.widget.id === item.widget.id,
                                            );
                                            if (realIdx >= 0) moveHeroItem(realIdx, delta);
                                        }}
                                        onConfigure={() =>
                                            setEditingWidget({
                                                sectionId: HERO_SECTION_ID,
                                                widget: item.widget,
                                            })
                                        }
                                        onToggleHidden={() => toggleHeroItemHidden(item.widget.id)}
                                    />
                                ))}
                            </div>
                            <DragOverlay dropAnimation={WORKSPACE_DROP_ANIMATION}>
                                {(source) => {
                                    const found = heroItems.find((h) => h.widget.id === String(source.id));
                                    const w = found?.widget;
                                    const meta = w ? getWidgetMeta(w.widget_type) : null;
                                    const Icon = meta?.icon ?? GripVertical;
                                    return (
                                        <div className="pointer-events-none inline-flex scale-[1.03] items-center gap-2 rounded-2xl border-2 border-[var(--accent)] bg-[var(--bg-elevated)] px-4 py-2.5 text-[13px] font-semibold text-[var(--text-primary)] shadow-2xl">
                                            <GripVertical className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            <Icon className="h-4 w-4 text-[var(--accent)]" />
                                            <span>{w?.title || meta?.name || "Header Widget"}</span>
                                            {w && (
                                                <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--accent)]">
                                                    {w.col_span}/12
                                                </span>
                                            )}
                                        </div>
                                    );
                                }}
                            </DragOverlay>
                        </DragDropProvider>
                    </div>
                )}

                {editMode && hiddenHeroItems.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                        <span>Hidden header widgets:</span>
                        {hiddenHeroItems.map((item) => (
                            <button
                                key={item.widget.id}
                                type="button"
                                onClick={() => toggleHeroItemHidden(item.widget.id)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                                <Plus className="h-3 w-3" />
                                {item.widget.title || getWidgetMeta(item.widget.widget_type).name}
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {/* Thumb-First Mobile Control Plane (1-tap rooms/lights, inline climate +/-, live cameras, modes) */}
            {!editMode && (
                <MobileThumbControlPlane
                    workspaceName={activeWorkspace.name}
                    brandConfig={
                        heroItems.find((h) => h.widget.widget_type === "workspace_brand")?.widget.config
                    }
                    onRunWholeHomeScene={(mode) => void runWholeHomeScene(mode)}
                    sceneBusy={sceneBusy}
                />
            )}

            {/* Desktop Live Household Telemetry Strip + 1-Tap Whole-Home Modes */}
            {!editMode &&
                (thermostats.length > 0 ||
                    lights.length > 0 ||
                    cameras.length > 0 ||
                    netDevices.length > 0 ||
                    automations.length > 0) && (
                    <div className="hidden flex-wrap items-center justify-between gap-2 md:flex">
                        {/* Desktop: Sleek Single-Line Telemetry Pills */}
                        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto py-0.5">
                            {thermostats.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => void navigate({ to: "/climate" })}
                                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span className="font-medium text-[var(--text-muted)]">Climate</span>
                                    <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                        {thermoTemps.length > 0 ? thermoTemps.join(" / ") : "Live"}
                                    </span>
                                </button>
                            )}
                            {lights.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => void navigate({ to: "/lights" })}
                                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <Lightbulb className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                    <span className="font-medium text-[var(--text-muted)]">Lights</span>
                                    <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                        {litLightsCount}/{lights.length} On
                                    </span>
                                    {offlineLightsCount > 0 && (
                                        <span className="rounded-full bg-[var(--status-warn-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--status-warn)]">
                                            {offlineLightsCount} off-grid
                                        </span>
                                    )}
                                </button>
                            )}
                            {cameras.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => void navigate({ to: "/security" })}
                                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <Video className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    <span className="font-medium text-[var(--text-muted)]">Cameras</span>
                                    <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                        {healthyCameras}/{cameras.length}
                                    </span>
                                </button>
                            )}
                            {netDevices.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => void navigate({ to: "/network" })}
                                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                    <Network className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span className="font-medium text-[var(--text-muted)]">Network</span>
                                    <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                        {totalClients} online
                                        {totalPoe > 0 ? ` · ${totalPoe.toFixed(0)}W` : ""}
                                    </span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => void navigate({ to: "/automations" })}
                                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                                <Workflow className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span className="font-medium text-[var(--text-muted)]">Automations</span>
                                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                    {activeFlows}
                                </span>
                            </button>
                        </div>

                        {(thermostats.length > 0 || lights.length > 0) && (
                            <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[var(--bg-subtle)]/80 p-1 sm:grid-cols-4 md:flex md:items-center md:gap-1.5 md:rounded-full">
                                {(
                                    [
                                        {
                                            id: "morning",
                                            label: "Morning",
                                            tip: "Porch Off · Thermostats 70°F",
                                            Icon: Sun,
                                        },
                                        {
                                            id: "cozy",
                                            label: "Cozy",
                                            tip: "Warm 2400K at 45%",
                                            Icon: Flame,
                                        },
                                        {
                                            id: "goodnight",
                                            label: "Goodnight",
                                            tip: "All Lights Off · Thermostats 66°F",
                                            Icon: MoonStar,
                                        },
                                        {
                                            id: "away",
                                            label: "Away",
                                            tip: "All Lights Off · Eco Temp",
                                            Icon: Plane,
                                        },
                                    ] as const
                                ).map(({ id, label, tip, Icon }) => (
                                    <button
                                        key={id}
                                        type="button"
                                        title={tip}
                                        disabled={sceneBusy !== null}
                                        onClick={() => void runWholeHomeScene(id)}
                                        className={`inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-xl px-1.5 text-[11.5px] font-semibold transition active:scale-95 disabled:opacity-50 md:h-8 md:gap-1.5 md:rounded-full md:px-3 md:text-[12px] ${
                                            sceneBusy === id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Icon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        {label}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

            {notice && (
                <div className="rounded-[var(--radius-sm)] bg-[var(--status-warn-bg)] px-3.5 py-2 text-xs text-[var(--status-warn)]">
                    {notice}
                </div>
            )}

            {!editMode && (
                <div className="hidden md:block">
                    <UnifiedScenesStrip compact />
                </div>
            )}

            {/* Mobile Collapsible Drawer Trigger for Full Workspace Widgets (keeps Mobile Home calm & thumb-focused) */}
            {!editMode && activeWorkspace.sections.length > 0 && (
                <div className="md:hidden">
                    <button
                        type="button"
                        onClick={() => setMobileWidgetsOpen((v) => !v)}
                        aria-expanded={mobileWidgetsOpen}
                        className="sentinel-surface-card flex h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-2xl px-3.5 text-[13px] font-semibold text-[var(--text-secondary)] transition active:scale-[0.99]"
                    >
                        <span>Workspace Widgets</span>
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
                            <span>
                                {activeWorkspace.sections.reduce((acc, s) => acc + s.widgets.length, 0)}{" "}
                                widgets
                            </span>
                            <ChevronDown
                                className={`h-4 w-4 transition-transform ${mobileWidgetsOpen ? "rotate-180" : ""}`}
                            />
                        </span>
                    </button>
                </div>
            )}

            {/* Modern @dnd-kit/react Drag-and-Drop Workspace Grid (always visible on Desktop & Edit mode; expandable on Mobile) */}
            <div className={editMode || mobileWidgetsOpen ? "block" : "hidden md:block"}>
                <DragDropProvider
                    sensors={WORKSPACE_DND_SENSORS}
                    onDragOver={(event) => {
                        if (!editMode || !isSortableOperation(event.operation)) return;
                        const updatedMap = move(sectionWidgetMap, event);
                        const nextSections = activeWorkspace.sections.map((sec) => ({
                            ...sec,
                            widgets: (updatedMap[sec.id] ?? sec.widgets).map((w, idx) => ({
                                ...w,
                                order: idx,
                            })),
                        }));
                        setDraftWorkspace({ ...activeWorkspace, sections: nextSections });
                    }}
                    onDragEnd={(event) => {
                        if (!editMode || event.canceled) return;
                        commitWorkspace(activeWorkspace);
                    }}
                >
                    <div className="space-y-5">
                        {activeWorkspace.sections.map((section, sectionIdx) => {
                            const moveSectionBy = (delta: -1 | 1) => {
                                const targetIdx = sectionIdx + delta;
                                if (targetIdx < 0 || targetIdx >= activeWorkspace.sections.length) return;
                                const next = [...activeWorkspace.sections];
                                const cur = next[sectionIdx];
                                const swap = next[targetIdx];
                                if (!cur || !swap) return;
                                next[sectionIdx] = swap;
                                next[targetIdx] = cur;
                                commitWorkspace({
                                    ...activeWorkspace,
                                    sections: next.map((s, idx) => ({ ...s, order: idx })),
                                });
                            };
                            return (
                                <section key={section.id} className="min-w-0 space-y-2.5">
                                    {(editMode || activeWorkspace.sections.length > 1) &&
                                        (editMode ? (
                                            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 px-2.5 py-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        commitWorkspace({
                                                            ...activeWorkspace,
                                                            sections: activeWorkspace.sections.map((s) =>
                                                                s.id === section.id
                                                                    ? { ...s, collapsed: !s.collapsed }
                                                                    : s,
                                                            ),
                                                        })
                                                    }
                                                    aria-label={
                                                        section.collapsed
                                                            ? "Expand section"
                                                            : "Collapse section"
                                                    }
                                                    className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                                >
                                                    {section.collapsed ? (
                                                        <ChevronRight className="h-4 w-4" />
                                                    ) : (
                                                        <ChevronDown className="h-4 w-4" />
                                                    )}
                                                </button>

                                                <input
                                                    value={section.title}
                                                    aria-label="Section title"
                                                    placeholder="Section name"
                                                    onChange={(e) =>
                                                        setDraftWorkspace({
                                                            ...activeWorkspace,
                                                            sections: activeWorkspace.sections.map((s) =>
                                                                s.id === section.id
                                                                    ? { ...s, title: e.target.value }
                                                                    : s,
                                                            ),
                                                        })
                                                    }
                                                    onBlur={() => commitWorkspace(activeWorkspace)}
                                                    className="h-8 min-w-0 flex-1 rounded-lg bg-transparent px-1.5 text-[12.5px] font-bold uppercase tracking-[0.1em] text-[var(--text-primary)] transition placeholder:text-[var(--text-muted)] focus:bg-[var(--bg-canvas)]/70 focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                                                />

                                                <div className="flex shrink-0 items-center gap-1">
                                                    {activeWorkspace.sections.length > 1 && (
                                                        <div className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-0.5">
                                                            <button
                                                                type="button"
                                                                disabled={sectionIdx === 0}
                                                                onClick={() => moveSectionBy(-1)}
                                                                title="Move section up"
                                                                aria-label={`Move ${section.title || "section"} up`}
                                                                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-30"
                                                            >
                                                                <ArrowUp className="h-3.5 w-3.5" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                disabled={
                                                                    sectionIdx ===
                                                                    activeWorkspace.sections.length - 1
                                                                }
                                                                onClick={() => moveSectionBy(1)}
                                                                title="Move section down"
                                                                aria-label={`Move ${section.title || "section"} down`}
                                                                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-30"
                                                            >
                                                                <ArrowDown className="h-3.5 w-3.5" />
                                                            </button>
                                                        </div>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => setAddWidgetSectionId(section.id)}
                                                        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[var(--accent-soft)] px-2.5 text-[12px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] active:scale-95"
                                                    >
                                                        <Plus className="h-3.5 w-3.5" />
                                                        <span className="hidden xs:inline sm:inline">
                                                            Widget
                                                        </span>
                                                    </button>
                                                    {activeWorkspace.sections.length > 1 && (
                                                        <button
                                                            type="button"
                                                            aria-label={`Delete ${section.title || "section"}`}
                                                            onClick={() =>
                                                                commitWorkspace({
                                                                    ...activeWorkspace,
                                                                    sections: activeWorkspace.sections
                                                                        .filter((s) => s.id !== section.id)
                                                                        .map((s, idx) => ({
                                                                            ...s,
                                                                            order: idx,
                                                                        })),
                                                                })
                                                            }
                                                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-muted)] transition hover:border-[var(--status-err)]/50 hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)] active:scale-95"
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="flex items-center gap-2.5">
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        commitWorkspace({
                                                            ...activeWorkspace,
                                                            sections: activeWorkspace.sections.map((s) =>
                                                                s.id === section.id
                                                                    ? { ...s, collapsed: !s.collapsed }
                                                                    : s,
                                                            ),
                                                        })
                                                    }
                                                    className="flex min-h-[28px] shrink-0 cursor-pointer items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                >
                                                    {section.collapsed ? (
                                                        <ChevronRight className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <ChevronDown className="h-3.5 w-3.5" />
                                                    )}
                                                    <span>{section.title}</span>
                                                </button>
                                                <div className="h-px flex-1 bg-[var(--border-subtle)]/70" />
                                            </div>
                                        ))}

                                    {!section.collapsed && (
                                        <div className="grid grid-cols-12 items-start gap-4">
                                            {section.widgets.map((widget, index) => (
                                                <SortableWidgetCard
                                                    key={widget.id}
                                                    widget={widget}
                                                    index={index}
                                                    sectionId={section.id}
                                                    editMode={editMode}
                                                    onConfigureWidget={() =>
                                                        setEditingWidget({ sectionId: section.id, widget })
                                                    }
                                                    onRequestAddApp={() => {
                                                        setQuickAddError(null);
                                                        setQuickAddApp(createEmptyLauncherApp());
                                                    }}
                                                    onUpdateWidget={(updated) =>
                                                        commitWorkspace({
                                                            ...activeWorkspace,
                                                            sections: activeWorkspace.sections.map((s) =>
                                                                s.id === section.id
                                                                    ? {
                                                                          ...s,
                                                                          widgets: s.widgets.map((w) =>
                                                                              w.id === updated.id
                                                                                  ? updated
                                                                                  : w,
                                                                          ),
                                                                      }
                                                                    : s,
                                                            ),
                                                        })
                                                    }
                                                    onDeleteWidget={(wid) =>
                                                        commitWorkspace({
                                                            ...activeWorkspace,
                                                            sections: activeWorkspace.sections.map((s) =>
                                                                s.id === section.id
                                                                    ? {
                                                                          ...s,
                                                                          widgets: s.widgets.filter(
                                                                              (w) => w.id !== wid,
                                                                          ),
                                                                      }
                                                                    : s,
                                                            ),
                                                        })
                                                    }
                                                />
                                            ))}
                                        </div>
                                    )}
                                </section>
                            );
                        })}
                    </div>
                    <DragOverlay dropAnimation={WORKSPACE_DROP_ANIMATION}>
                        {(source) => {
                            const widget = activeWorkspace.sections
                                .flatMap((s) => s.widgets)
                                .find((w) => w.id === String(source.id));
                            const meta = widget ? getWidgetMeta(widget.widget_type) : null;
                            const Icon = meta?.icon ?? GripVertical;
                            const title = widget ? widget.title || meta?.name || "Widget" : "Widget";
                            return (
                                <div className="pointer-events-none inline-flex scale-[1.03] items-center gap-2 rounded-2xl border-2 border-[var(--accent)] bg-[var(--bg-elevated)] px-4 py-2.5 text-[13px] font-semibold text-[var(--text-primary)] shadow-2xl">
                                    <GripVertical className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <Icon className="h-4 w-4 text-[var(--accent)]" />
                                    <span>{title}</span>
                                    {widget && (
                                        <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--accent)]">
                                            {widget.col_span}/12
                                        </span>
                                    )}
                                </div>
                            );
                        }}
                    </DragOverlay>
                </DragDropProvider>
            </div>

            {/* Quiet Today & Upkeep Section (below primary controls & widgets so Home opens straight to actions) */}
            {!editMode && (
                <section aria-label="Today and upkeep" className="space-y-2.5 pt-1">
                    <div className="px-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--text-muted)]">
                        Today &amp; Upkeep
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                        <DailyBriefingCard />
                        <UpcomingMaintenanceCard variant="compact" />
                    </div>
                    <DecemberWrappedBanner />
                </section>
            )}

            {/* Mobile bottom-of-page thumb-friendly Customize pill (iOS Today View pattern) */}
            {!editMode && (
                <div className="flex justify-center pt-2 pb-1 md:hidden">
                    <button
                        type="button"
                        onClick={() => {
                            setEditMode(true);
                            document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/85 px-4 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-xs transition active:scale-95 hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                        <Pencil className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Customize Home</span>
                    </button>
                </div>
            )}

            {/* Add Widget Modal */}
            <ModalDialog
                open={addWidgetSectionId !== null}
                size="lg"
                onOpenChange={(o) => !o && setAddWidgetSectionId(null)}
                title="Add Widget"
                description="Choose a typed, container-responsive Sentinel widget to place in this section."
                footer={<Button onClick={() => setAddWidgetSectionId(null)}>Close</Button>}
            >
                <div className="grid gap-2.5 sm:grid-cols-2">
                    {WIDGET_CATALOG.map((meta) => {
                        const Icon = meta.icon;
                        return (
                            <button
                                key={meta.type}
                                type="button"
                                onClick={() =>
                                    addWidgetSectionId && addWidgetToSection(addWidgetSectionId, meta.type)
                                }
                                className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-3.5 text-left transition-all duration-150 hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]"
                            >
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <Icon className="h-4 w-4" />
                                </span>
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                                            {meta.name}
                                        </span>
                                        <Badge>{meta.category}</Badge>
                                    </div>
                                    <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                                        {meta.description}
                                    </p>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </ModalDialog>

            {/* Create Workspace Modal */}
            <ModalDialog
                open={newWsOpen}
                size="sm"
                onOpenChange={setNewWsOpen}
                title="Create Workspace"
                description="Create a focused workspace for Home, Work, Homelab, Media, or News."
                footer={
                    <>
                        <Button onClick={() => createWorkspace(activeWorkspace)}>
                            <Copy className="h-3.5 w-3.5" /> Duplicate Current
                        </Button>
                        <Button variant="primary" onClick={() => createWorkspace()}>
                            <Plus className="h-3.5 w-3.5" /> Create Blank
                        </Button>
                    </>
                }
            >
                <label className="block text-xs">
                    <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                        Workspace Name
                    </span>
                    <input
                        autoFocus
                        value={newWsName}
                        onChange={(e) => setNewWsName(e.target.value)}
                        placeholder="e.g., Homelab, Work, News & Reading"
                        className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px] text-[var(--text-primary)]"
                    />
                </label>
            </ModalDialog>

            {/* Workspace Settings Modal */}
            <ModalDialog
                open={settingsOpen}
                size="md"
                onOpenChange={setSettingsOpen}
                title={`Workspace Settings: ${activeWorkspace.name}`}
                description="Configure per-workspace theme override, default landing status, or delete."
                footer={
                    <div className="flex w-full items-center justify-between gap-2">
                        {workspaces.length > 1 ? (
                            <Button
                                variant="danger"
                                onClick={() => deleteWsMutation.mutate(activeWorkspace.id)}
                            >
                                <Trash2 className="h-3.5 w-3.5" /> Delete Workspace
                            </Button>
                        ) : (
                            <span className="text-xs text-[var(--text-muted)]">
                                At least one workspace is required
                            </span>
                        )}
                        <Button variant="primary" onClick={() => setSettingsOpen(false)}>
                            Done
                        </Button>
                    </div>
                }
            >
                <div className="space-y-4 text-xs">
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Workspace Name
                        </span>
                        <input
                            value={activeWorkspace.name}
                            onChange={(e) => commitWorkspace({ ...activeWorkspace, name: e.target.value })}
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px] text-[var(--text-primary)]"
                        />
                    </label>
                    <label className="block">
                        <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Per-Workspace Theme Override
                        </span>
                        <select
                            value={activeWorkspace.theme_override ?? ""}
                            onChange={(e) =>
                                commitWorkspace({
                                    ...activeWorkspace,
                                    theme_override: e.target.value || null,
                                })
                            }
                            className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--text-primary)]"
                        >
                            <option value="">Use Global Theme</option>
                            {allThemes.map((t) => (
                                <option key={t.id} value={t.id}>
                                    {t.name} ({t.mode})
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3.5 py-2.5 text-[13px] font-medium text-[var(--text-primary)]">
                        <input
                            type="checkbox"
                            checked={activeWorkspace.is_default}
                            onChange={(e) =>
                                commitWorkspace({
                                    ...activeWorkspace,
                                    is_default: e.target.checked,
                                })
                            }
                        />
                        Set as default landing workspace
                    </label>
                </div>
            </ModalDialog>

            {editingWidget && (
                <Suspense fallback={null}>
                    <WidgetSettingsModal
                        widget={editingWidget.widget}
                        onClose={() => setEditingWidget(null)}
                        onSave={(updated) => {
                            if (editingWidget.sectionId === HERO_SECTION_ID) {
                                saveHeroItems(
                                    heroItems.map((item) =>
                                        item.widget.id === updated.id ? { ...item, widget: updated } : item,
                                    ),
                                );
                            } else {
                                commitWorkspace({
                                    ...activeWorkspace,
                                    sections: activeWorkspace.sections.map((s) =>
                                        s.id === editingWidget.sectionId
                                            ? {
                                                  ...s,
                                                  widgets: s.widgets.map((w) =>
                                                      w.id === updated.id ? updated : w,
                                                  ),
                                              }
                                            : s,
                                    ),
                                });
                            }
                            setEditingWidget(null);
                            toast.ok(`Updated "${updated.title || getWidgetMeta(updated.widget_type).name}"`);
                        }}
                    />
                </Suspense>
            )}

            {quickAddApp && (
                <Suspense fallback={null}>
                    <AppEditorModal
                        app={quickAddApp}
                        onClose={() => {
                            setQuickAddError(null);
                            setQuickAddApp(null);
                        }}
                        onSave={(next) => addAppMutation.mutate(next)}
                        saving={addAppMutation.isPending}
                        errorMessage={quickAddError}
                    />
                </Suspense>
            )}
        </div>
    );
}
