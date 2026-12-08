import { Calendar, Crosshair, Maximize2, Move, RotateCw, Sparkles, Trash2, X } from "lucide-react";
import { Badge, Button } from "../ui";
import { TwinAmbientConfigControls } from "./TwinAmbientEditor";
import {
    DEFAULT_AMBIENT_CONFIG,
    EMPTY_AMBIENT_LIGHTING_STATE,
    describeAmbientSchedule,
    evaluateAmbientLightOn,
    resolveEffectiveAmbientConfig,
    type TwinAmbientLightConfig,
    type TwinAmbientLightingState,
} from "./twinAmbient";
import type { TwinAtmosphereState } from "./twinAtmosphere";
import {
    SEASONAL_PRESET_META,
    isSeasonalRuleActive,
    type TwinSeasonalPreset,
    type TwinSeasonalRule,
} from "./twinDevices";
import {
    LIBRARY_CATEGORY_META,
    type TwinLibraryCatalogItem,
    type TwinPlacedLibraryAsset,
} from "./twinLibrary";
import type { TwinGizmoMode } from "./twinXray";

export function TwinPlacedAssetCard({
    placed,
    catalog,
    seasonalRule = null,
    ambientState = EMPTY_AMBIENT_LIGHTING_STATE,
    atmosphere = null,
    gizmoMode = "translate",
    fullscreen = false,
    onUpdate,
    onSetGizmoMode,
    onMoveIn3D,
    onFocus,
    onRemove,
    onSetSeasonalRule,
    onUpdateAmbientState,
    onClose,
}: {
    placed: TwinPlacedLibraryAsset;
    catalog: ReadonlyArray<TwinLibraryCatalogItem>;
    seasonalRule?: TwinSeasonalRule | null;
    ambientState?: TwinAmbientLightingState;
    atmosphere?: TwinAtmosphereState | null;
    gizmoMode?: TwinGizmoMode;
    fullscreen?: boolean;
    onUpdate: (patch: Partial<TwinPlacedLibraryAsset>) => void;
    onSetGizmoMode?: (mode: TwinGizmoMode) => void;
    onMoveIn3D: () => void;
    onFocus: () => void;
    onRemove: () => void;
    onSetSeasonalRule?: (rule: TwinSeasonalRule | null) => void;
    onUpdateAmbientState?: (next: TwinAmbientLightingState) => void;
    onClose: () => void;
}) {
    const currentCatalogItem = catalog.find((c) => c.id === placed.libraryAssetId) ?? null;
    const categoryMeta = currentCatalogItem ? LIBRARY_CATEGORY_META[currentCatalogItem.category] : null;
    const effectiveAmbient = resolveEffectiveAmbientConfig(placed.id, ambientState);
    const ambientModeValue = effectiveAmbient?.group
        ? `group:${effectiveAmbient.group.id}`
        : effectiveAmbient
          ? "standalone"
          : "none";
    const ambientIsLit = effectiveAmbient
        ? evaluateAmbientLightOn(effectiveAmbient.config, atmosphere)
        : false;

    const handleAmbientModeChange = (val: string) => {
        if (!onUpdateAmbientState) return;
        const nextGroupById = { ...ambientState.assetGroupById };
        const nextConfigById = { ...ambientState.assetConfigById };
        if (val === "none") {
            delete nextGroupById[placed.id];
            delete nextConfigById[placed.id];
        } else if (val === "standalone") {
            delete nextGroupById[placed.id];
            nextConfigById[placed.id] = effectiveAmbient?.config ?? { ...DEFAULT_AMBIENT_CONFIG };
        } else if (val.startsWith("group:")) {
            const gid = val.slice(6);
            delete nextConfigById[placed.id];
            nextGroupById[placed.id] = gid;
        }
        onUpdateAmbientState({
            ...ambientState,
            assetGroupById: nextGroupById,
            assetConfigById: nextConfigById,
        });
    };

    const handleAmbientConfigEdit = (nextCfg: TwinAmbientLightConfig) => {
        if (!onUpdateAmbientState) return;
        if (effectiveAmbient?.group) {
            const gid = effectiveAmbient.group.id;
            onUpdateAmbientState({
                ...ambientState,
                groups: ambientState.groups.map((g) => (g.id === gid ? { ...g, config: nextCfg } : g)),
            });
        } else {
            onUpdateAmbientState({
                ...ambientState,
                assetConfigById: { ...ambientState.assetConfigById, [placed.id]: nextCfg },
            });
        }
    };

    return (
        <aside
            aria-label={`Edit placed asset ${placed.name}`}
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[62dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:max-h-none md:w-[344px] ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
            }`}
        >
            <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
                <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
            </div>

            {/* Header */}
            <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-4 py-3">
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="accent">{categoryMeta?.shortLabel ?? "Library Prop"}</Badge>
                        {currentCatalogItem && currentCatalogItem.source !== "builtin" && (
                            <Badge tone="ok">
                                {currentCatalogItem.source === "ios_scan"
                                    ? "iOS Scan"
                                    : currentCatalogItem.source === "nas_sync"
                                      ? "NAS GLB"
                                      : "Uploaded GLB"}
                            </Badge>
                        )}
                    </div>
                    <input
                        type="text"
                        aria-label="Placed asset label"
                        value={placed.name}
                        onChange={(e) => onUpdate({ name: e.target.value })}
                        className="mt-1.5 w-full rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-[15px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--border-subtle)] focus:border-[var(--accent)] focus:bg-[var(--bg-canvas)] focus:outline-none"
                    />
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    <Button size="sm" variant="secondary" onClick={onFocus} title="Focus camera">
                        <Crosshair className="h-3.5 w-3.5 text-[var(--accent)]" />
                    </Button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close placed asset editor"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {/* Scrollable Body */}
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain p-4 text-xs">
                {/* Swap 3D Model */}
                <div className="space-y-1.5">
                    <label
                        htmlFor="placed-swap-model"
                        className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
                    >
                        3D Model
                    </label>
                    <select
                        id="placed-swap-model"
                        value={placed.libraryAssetId}
                        onChange={(e) => {
                            const nextId = e.target.value;
                            const nextItem = catalog.find((c) => c.id === nextId);
                            onUpdate({
                                libraryAssetId: nextId,
                                name:
                                    currentCatalogItem && placed.name === currentCatalogItem.name && nextItem
                                        ? nextItem.name
                                        : placed.name,
                            });
                        }}
                        className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    >
                        {catalog.map((item) => (
                            <option key={item.id} value={item.id}>
                                {item.name} ({LIBRARY_CATEGORY_META[item.category].shortLabel})
                            </option>
                        ))}
                    </select>
                </div>

                {/* Transform Controls: Interactive 3D Gizmo + Fine Sliders */}
                <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/40 p-3">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            3D Gizmo &amp; Transform
                        </span>
                        <button
                            type="button"
                            onClick={onMoveIn3D}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                        >
                            Re-Drop
                        </button>
                    </div>

                    {onSetGizmoMode && (
                        <div
                            role="group"
                            aria-label="3D Transform Gizmo Mode"
                            className="grid grid-cols-4 gap-1 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5"
                        >
                            {(
                                [
                                    { id: "translate", label: "Move", keyHint: "T", Icon: Move },
                                    { id: "rotate", label: "Rotate", keyHint: "R", Icon: RotateCw },
                                    { id: "scale", label: "Scale", keyHint: "S", Icon: Maximize2 },
                                    { id: null, label: "Off", keyHint: "", Icon: null },
                                ] as const
                            ).map((opt) => {
                                const active = gizmoMode === opt.id;
                                return (
                                    <button
                                        key={opt.label}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => onSetGizmoMode(opt.id)}
                                        className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition ${
                                            active
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {opt.Icon && <opt.Icon className="h-3 w-3 shrink-0" />}
                                        <span>{opt.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                            <span className="text-[var(--text-secondary)]">Rotation</span>
                            <span className="font-mono text-[var(--text-primary)]">
                                {Math.round(placed.yawDeg)}°
                            </span>
                        </div>
                        <input
                            type="range"
                            min={0}
                            max={355}
                            step={5}
                            value={Math.round(((placed.yawDeg % 360) + 360) % 360)}
                            onChange={(e) => onUpdate({ yawDeg: Number(e.target.value) })}
                            className="w-full accent-[var(--accent)]"
                        />
                    </label>

                    <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                            <span className="text-[var(--text-secondary)]">Scale</span>
                            <span className="font-mono text-[var(--text-primary)]">
                                {placed.scale.toFixed(2)}×
                            </span>
                        </div>
                        <input
                            type="range"
                            min={0.25}
                            max={3.0}
                            step={0.05}
                            value={placed.scale}
                            onChange={(e) => onUpdate({ scale: Number(e.target.value) })}
                            className="w-full accent-[var(--accent)]"
                        />
                    </label>

                    <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                            <span className="text-[var(--text-secondary)]">Height Offset</span>
                            <span className="font-mono text-[var(--text-primary)]">
                                {placed.zOffsetM >= 0 ? "+" : ""}
                                {placed.zOffsetM.toFixed(2)} m
                            </span>
                        </div>
                        <input
                            type="range"
                            min={-1.5}
                            max={3.5}
                            step={0.05}
                            value={placed.zOffsetM}
                            onChange={(e) => onUpdate({ zOffsetM: Number(e.target.value) })}
                            className="w-full accent-[var(--accent)]"
                        />
                    </label>
                </div>

                {/* Seasonal Visibility Schedule */}
                {onSetSeasonalRule && (
                    <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                                <Calendar className="h-3.5 w-3.5" />
                                Seasonal Schedule
                            </span>
                            {seasonalRule && (
                                <Badge tone={isSeasonalRuleActive(seasonalRule) ? "ok" : "neutral"}>
                                    {isSeasonalRuleActive(seasonalRule) ? "Active today" : "Off-season"}
                                </Badge>
                            )}
                        </div>
                        <select
                            aria-label="Seasonal visibility schedule"
                            value={seasonalRule?.preset ?? "always"}
                            onChange={(e) => {
                                const val = e.target.value as TwinSeasonalPreset;
                                if (val === "always") onSetSeasonalRule(null);
                                else if (val === "custom") {
                                    onSetSeasonalRule({
                                        preset: "custom",
                                        startMonth: seasonalRule?.startMonth ?? 10,
                                        startDay: seasonalRule?.startDay ?? 1,
                                        endMonth: seasonalRule?.endMonth ?? 10,
                                        endDay: seasonalRule?.endDay ?? 31,
                                    });
                                } else {
                                    onSetSeasonalRule({ preset: val });
                                }
                            }}
                            className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                            <option value="always">Always visible (year-round)</option>
                            {(
                                ["fall_halloween", "winter_holiday", "spring", "summer", "custom"] as const
                            ).map((preset) => (
                                <option key={preset} value={preset}>
                                    {SEASONAL_PRESET_META[preset].label} (
                                    {SEASONAL_PRESET_META[preset].rangeLabel})
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {/* Ambient Lighting Timer */}
                {onUpdateAmbientState && (
                    <div className="space-y-2 rounded-xl border border-yellow-500/30 bg-yellow-500/6 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-yellow-300">
                                <Sparkles className="h-3.5 w-3.5" />
                                Ambient Glow
                            </span>
                            {effectiveAmbient && (
                                <Badge tone={ambientIsLit ? "ok" : "neutral"}>
                                    {ambientIsLit
                                        ? "Lit now"
                                        : describeAmbientSchedule(effectiveAmbient.config)}
                                </Badge>
                            )}
                        </div>
                        <select
                            aria-label="Ambient lighting assignment for placed prop"
                            value={ambientModeValue}
                            onChange={(e) => handleAmbientModeChange(e.target.value)}
                            className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                            <option value="none">No ambient glow</option>
                            <option value="standalone">Custom timer (this prop)</option>
                            {ambientState.groups.map((g) => (
                                <option key={g.id} value={`group:${g.id}`}>
                                    Group: {g.name} ({describeAmbientSchedule(g.config)})
                                </option>
                            ))}
                        </select>
                        {effectiveAmbient && (
                            <div className="border-t border-[var(--border-subtle)]/60 pt-2">
                                <TwinAmbientConfigControls
                                    config={effectiveAmbient.config}
                                    onChange={handleAmbientConfigEdit}
                                />
                            </div>
                        )}
                    </div>
                )}

                {/* Remove button */}
                <button
                    type="button"
                    onClick={onRemove}
                    className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-red-500/35 bg-red-500/10 text-xs font-semibold text-red-300 transition hover:bg-red-500/20"
                >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove from 3D House
                </button>
            </div>
        </aside>
    );
}
