import { useCallback } from "react";
import { KeyboardSensor, PointerSensor } from "@dnd-kit/react";
import { useSortable } from "@dnd-kit/react/sortable";
import {
    ArrowLeftRight,
    BellOff,
    Camera,
    GripVertical,
    History,
    MessageSquare,
    Package,
    SlidersHorizontal,
} from "lucide-react";
import type { Resource } from "../../api/client";
import { useSession } from "../../auth/useSession";
import { formatLcdSummary, readDoorbellLcd, resourceSupportsMessages } from "../DoorbellMessageSheet";
import { LiveCameraPlayer } from "../LiveCameraPlayer";
import { SmoothCameraSnapshot, type CameraLens } from "../SmoothCameraSnapshot";
import { formatAgeShort, resourceHasPackageCamera, resourceSupportsTimeline } from "./securityHelpers";

export const CAMERA_DND_SENSORS = [
    PointerSensor.configure({
        // Activate immediately when grabbing the dedicated drag handle (or any tile in Reorder mode)
        // so touch drags on iPhone/iPad never suffer the default 250ms hold/5px-cancel lag.
        activationConstraints: () => undefined,
        preventActivation: (event, source) => {
            const target = event.target;
            if (!(target instanceof Element)) return true;
            if (source.handle && (source.handle === target || source.handle.contains(target))) {
                return false;
            }
            return true;
        },
    }),
    KeyboardSensor,
];

export const CAMERA_SORTABLE_TRANSITION = {
    duration: 240,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    idle: false,
} as const;

export const CAMERA_DROP_ANIMATION = {
    duration: 220,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

export function SortableCameraTile({
    cam,
    index,
    reorderMode,
    liveGrid,
    activeLens,
    paused,
    manualTick,
    packageDetectedAt,
    snoozeRemainingMin,
    onOpen,
    onOpenAtTimestamp,
    onOpenMessages,
    onOpenControls,
    onToggleLens,
}: {
    cam: Resource;
    index: number;
    reorderMode: boolean;
    liveGrid: boolean;
    activeLens: CameraLens;
    paused: boolean;
    manualTick: number;
    packageDetectedAt?: string | null;
    snoozeRemainingMin?: number;
    onOpen: (mode: "live" | "timeline") => void;
    onOpenAtTimestamp: (tsMs: number) => void;
    onOpenMessages: () => void;
    onOpenControls: () => void;
    onToggleLens: () => void;
}) {
    const { ref, handleRef, isDragging } = useSortable({
        id: cam.id,
        index,
        group: "cameras",
        type: "camera",
        transition: CAMERA_SORTABLE_TRANSITION,
    });

    const { canAccessSection, hasScope } = useSession();
    const state = cam.state as Record<string, unknown>;
    const motion = Boolean(state.motion_detected);
    const healthy = cam.health === "healthy";
    const hasPkg = resourceHasPackageCamera(cam);
    const canMessage =
        canAccessSection("doorbell_messages") && hasScope("security") && resourceSupportsMessages(cam);
    const lcdText = resourceSupportsMessages(cam) ? formatLcdSummary(readDoorbellLcd(cam)) : null;
    const pipLens: CameraLens = activeLens === "main" ? "package" : "main";

    const setCardRefs = useCallback(
        (node: HTMLDivElement | null) => {
            ref(node);
            if (reorderMode) {
                handleRef(node);
            }
        },
        [handleRef, ref, reorderMode],
    );

    return (
        <div
            ref={setCardRefs}
            style={reorderMode ? { WebkitTouchCallout: "none" } : undefined}
            className={`sentinel-surface-card group relative flex flex-col overflow-hidden rounded-2xl transition-[opacity,border-color,box-shadow] duration-150 ${
                reorderMode ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""
            } ${
                isDragging
                    ? "opacity-35 ring-2 ring-dashed ring-[var(--accent)]"
                    : reorderMode
                      ? "ring-2 ring-[var(--accent)]/65"
                      : "hover:border-[var(--accent)]/55"
            }`}
        >
            {/* Unobstructed 16:9 Live Camera Viewport */}
            <div className="relative overflow-hidden bg-[var(--bg-terminal)]">
                <button
                    type="button"
                    onClick={() => {
                        if (!reorderMode) onOpen("live");
                    }}
                    className={`block w-full text-left focus:outline-none ${
                        reorderMode ? "pointer-events-none" : "cursor-pointer"
                    }`}
                >
                    <div className="relative">
                        <SmoothCameraSnapshot
                            cameraId={cam.id}
                            lens={activeLens}
                            alt={`${cam.name} ${activeLens === "package" ? "package" : "live"} view`}
                            paused={paused || liveGrid}
                            manualTick={manualTick}
                            className={
                                reorderMode
                                    ? ""
                                    : "transition-transform duration-300 group-hover:scale-[1.015]"
                            }
                        />
                        {liveGrid && !reorderMode && (
                            <LiveCameraPlayer
                                key={`grid-${cam.id}-${activeLens}`}
                                cameraId={cam.id}
                                lens={activeLens}
                                alt={`${cam.name} live feed`}
                                muted
                                fallbackQuality="mobile"
                                fit="cover"
                                compact
                                paused={paused}
                                autoPauseOffscreen
                            />
                        )}
                    </div>
                </button>

                {/* Subtle drag grip icon (quiet visual cue, zero hand-holding text) */}
                {reorderMode ? (
                    <div className="sentinel-canvas-hud pointer-events-none absolute top-2.5 left-2.5 z-20 inline-flex h-8 w-8 items-center justify-center rounded-full border-[var(--accent)]/60 text-[var(--accent)]">
                        <GripVertical className="h-4 w-4" />
                    </div>
                ) : (
                    !motion && (
                        <button
                            ref={handleRef}
                            type="button"
                            onClick={(e) => e.stopPropagation()}
                            aria-label={`Drag to reorder ${cam.name}`}
                            title="Drag to reorder"
                            className="sentinel-canvas-hud absolute top-2.5 left-2.5 z-20 hidden h-8 w-8 cursor-grab touch-none items-center justify-center rounded-full text-[var(--text-secondary)] opacity-0 transition-opacity group-hover:opacity-100 hover:border-[var(--accent)] hover:text-[var(--accent)] active:cursor-grabbing md:inline-flex"
                        >
                            <GripVertical className="h-4 w-4" />
                        </button>
                    )
                )}

                {!reorderMode && motion && (
                    <span className="pointer-events-none absolute top-2.5 left-2.5 z-20 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent-fg)] shadow">
                        Motion
                    </span>
                )}

                {/* Package Detected Pill (1-tap jump to delivery clip) + Snoozed Badge */}
                {!reorderMode && (Boolean(packageDetectedAt) || (snoozeRemainingMin ?? 0) > 0) && (
                    <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1.5">
                        {packageDetectedAt && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const ts = Date.parse(packageDetectedAt);
                                    if (Number.isFinite(ts)) onOpenAtTimestamp(ts);
                                }}
                                title="Jump to package delivery clip"
                                className="sentinel-canvas-hud inline-flex cursor-pointer items-center gap-1 rounded-full border-[var(--accent)]/60 px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] active:scale-95"
                            >
                                <Package className="h-3 w-3" />
                                <span>Package · {formatAgeShort(packageDetectedAt)}</span>
                            </button>
                        )}
                        {snoozeRemainingMin !== undefined && snoozeRemainingMin > 0 && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenControls();
                                }}
                                title="Adjust or resume camera alerts"
                                className="sentinel-canvas-hud inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 font-mono text-[10.5px] font-semibold text-[var(--status-warn)] active:scale-95"
                            >
                                <BellOff className="h-3 w-3" />
                                {snoozeRemainingMin}m
                            </button>
                        )}
                    </div>
                )}

                {reorderMode && (
                    <span className="sentinel-canvas-hud pointer-events-none absolute top-2.5 right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-full font-mono text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {index + 1}
                    </span>
                )}

                {/* Dual-Lens Package Camera PiP Thumbnail (1-click Main ↔ Package Swap) */}
                {!reorderMode && hasPkg && (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggleLens();
                        }}
                        title={
                            pipLens === "package"
                                ? "Click to swap to Package Camera"
                                : "Click to swap back to Main Camera"
                        }
                        aria-label={
                            pipLens === "package"
                                ? `Swap ${cam.name} to Package Camera`
                                : `Swap ${cam.name} to Main Camera`
                        }
                        className="group/pip absolute right-2.5 bottom-2.5 z-20 w-[30%] min-w-[104px] max-w-[150px] cursor-pointer overflow-hidden rounded-xl border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] shadow-[var(--shadow-md)] transition-all duration-200 hover:scale-[1.04] hover:border-[var(--accent)] active:scale-[0.97]"
                    >
                        <SmoothCameraSnapshot
                            cameraId={cam.id}
                            lens={pipLens}
                            alt={`${cam.name} ${pipLens === "package" ? "package" : "main"} lens preview`}
                            paused={paused}
                            manualTick={manualTick}
                            aspectClassName="aspect-[4/3]"
                        />
                        <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)]/75 bg-[var(--bg-surface-solid)]/95 px-2 py-1">
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-tight text-[var(--text-primary)]">
                                {pipLens === "package" ? (
                                    <Package className="h-2.5 w-2.5 text-[var(--accent)]" />
                                ) : (
                                    <Camera className="h-2.5 w-2.5 text-[var(--accent)]" />
                                )}
                                {pipLens === "package" ? "Pkg" : "Main"}
                            </span>
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors group-hover/pip:bg-[var(--accent)] group-hover/pip:text-[var(--accent-fg)]">
                                <ArrowLeftRight className="h-2.5 w-2.5" />
                            </span>
                        </div>
                    </button>
                )}
            </div>

            {/* Themed Card Control Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface)] px-3.5 py-2.5">
                <button
                    type="button"
                    onClick={() => {
                        if (!reorderMode) onOpen("live");
                    }}
                    className={`flex min-w-0 flex-1 items-center gap-2.5 text-left focus:outline-none ${
                        reorderMode ? "pointer-events-none" : "cursor-pointer"
                    }`}
                >
                    <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                            healthy
                                ? "bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]"
                                : "bg-[var(--status-err)]"
                        }`}
                    />
                    <div className="min-w-0">
                        <div className="truncate text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-[14px]">
                            {cam.name}
                        </div>
                        {hasPkg && activeLens === "package" ? (
                            <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--accent)]">
                                <Package className="h-3 w-3" />
                                Package Camera
                            </div>
                        ) : (
                            lcdText && (
                                <div className="flex items-center gap-1 truncate text-[11.5px] font-medium text-[var(--text-muted)]">
                                    <MessageSquare className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate">{lcdText}</span>
                                </div>
                            )
                        )}
                    </div>
                </button>

                {!reorderMode && (
                    <div className="flex shrink-0 items-center gap-1.5">
                        {canMessage && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenMessages();
                                }}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                            >
                                <MessageSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span className="hidden sm:inline">Message</span>
                            </button>
                        )}
                        {resourceSupportsTimeline(cam) && (
                            <button
                                type="button"
                                onClick={() => onOpen("timeline")}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95"
                            >
                                <History className="h-3.5 w-3.5" />
                                <span>Timeline</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onOpenControls();
                            }}
                            aria-label={`${cam.name} controls`}
                            title="Alerts, Night Vision & Privacy"
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border transition-colors active:scale-95 ${
                                (snoozeRemainingMin ?? 0) > 0
                                    ? "border-[var(--status-warn)]/50 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                    : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
