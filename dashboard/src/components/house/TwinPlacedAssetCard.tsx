import { useMemo } from "react";
import { Crosshair, Maximize2, Move, RotateCw, Sparkles, Trash2, X } from "lucide-react";
import { Badge, IosSwitch } from "../ui";
import { TwinAmbientConfigControls } from "./TwinAmbientEditor";
import { TwinAssetPreview3D } from "./TwinAssetPreview3D";
import {
    SearchablePicker,
    SeasonalityToggleCard,
    type SearchablePickerOption,
} from "./TwinInspectorControls";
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
import type { TwinSeason, TwinSeasonalRule } from "./twinDevices";
import {
    LIBRARY_CATEGORY_META,
    type TwinLibraryCatalogItem,
    type TwinPlacedLibraryAsset,
} from "./twinLibrary";
import type { TwinGizmoMode } from "./twinXray";

export function TwinPlacedAssetCard({
    placed,
    catalog,
    activeSeason = "summer",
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
    activeSeason?: TwinSeason;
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

    const catalogOptions = useMemo<SearchablePickerOption[]>(
        () =>
            catalog.map((item) => ({
                value: item.id,
                label: item.name,
                subtitle: item.summary,
                group: item.category,
                badge: LIBRARY_CATEGORY_META[item.category].shortLabel,
                dotColor: item.accentHex,
                keywords: item.tags.join(" "),
            })),
        [catalog],
    );

    const filterChips = useMemo(() => {
        const seen = new Set<string>();
        const chips: Array<{ id: string; label: string }> = [];
        for (const item of catalog) {
            if (!seen.has(item.category)) {
                seen.add(item.category);
                chips.push({ id: item.category, label: LIBRARY_CATEGORY_META[item.category].shortLabel });
            }
        }
        return chips;
    }, [catalog]);

    const effectiveAmbient = resolveEffectiveAmbientConfig(placed.id, ambientState);
    const ambientModeValue = effectiveAmbient?.group
        ? `group:${effectiveAmbient.group.id}`
        : effectiveAmbient
          ? "standalone"
          : "none";
    const ambientIsLit = effectiveAmbient
        ? evaluateAmbientLightOn(effectiveAmbient.config, atmosphere)
        : false;

    const ambientOptions = useMemo<SearchablePickerOption[]>(() => {
        const opts: SearchablePickerOption[] = [
            {
                value: "standalone",
                label: "Custom timer (this prop only)",
                subtitle: "Configure dusk/schedule glow independently",
                dotColor: "#facc15",
            },
        ];
        for (const g of ambientState.groups) {
            opts.push({
                value: `group:${g.id}`,
                label: g.name,
                subtitle: describeAmbientSchedule(g.config),
                badge: "Group",
                dotColor: g.config.colorHex || "#facc15",
            });
        }
        return opts;
    }, [ambientState.groups]);

    const handleAmbientModeChange = (val: string) => {
        if (!onUpdateAmbientState) return;
        const nextGroupById = { ...ambientState.assetGroupById };
        const nextConfigById = { ...ambientState.assetConfigById };
        if (!val || val === "none") {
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
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[72dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:max-h-none md:w-[356px] ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
            }`}
        >
            <div className="flex shrink-0 justify-center pt-1.5 pb-0.5 md:hidden" aria-hidden="true">
                <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
            </div>

            {/* Interactive 3D Studio Turntable Preview Stage */}
            <div className="relative shrink-0">
                <TwinAssetPreview3D
                    glbUrl={currentCatalogItem?.glbUrl ?? null}
                    builtinId={currentCatalogItem?.source === "builtin" ? currentCatalogItem.id : null}
                    activeSeason={activeSeason}
                    seasonalFoliage={currentCatalogItem?.seasonalFoliage ?? null}
                    accentHex={currentCatalogItem?.accentHex ?? "#38bdf8"}
                    caption={
                        currentCatalogItem?.seasonalFoliage
                            ? `${activeSeason} foliage`
                            : (currentCatalogItem?.name ?? null)
                    }
                    heightPx={136}
                />
                <div className="pointer-events-none absolute inset-x-2.5 top-2 flex items-start justify-between gap-2">
                    <div className="pointer-events-auto flex flex-wrap items-center gap-1">
                        <Badge tone="accent" className="backdrop-blur-md">
                            {categoryMeta?.shortLabel ?? "Library Prop"}
                        </Badge>
                        {currentCatalogItem && currentCatalogItem.source !== "builtin" && (
                            <Badge tone="ok" className="backdrop-blur-md">
                                {currentCatalogItem.source === "stwin"
                                    ? "Studio Tree"
                                    : currentCatalogItem.source === "ios_scan"
                                      ? "iOS Scan"
                                      : currentCatalogItem.source === "nas_sync"
                                        ? "NAS GLB"
                                        : "Uploaded GLB"}
                            </Badge>
                        )}
                    </div>
                    <div className="pointer-events-auto flex shrink-0 items-center gap-1">
                        <button
                            type="button"
                            onClick={onFocus}
                            title="Focus camera"
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/80 text-[var(--accent)] backdrop-blur-md transition hover:border-[var(--accent)]"
                        >
                            <Crosshair className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close placed asset editor"
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/80 text-[var(--text-muted)] backdrop-blur-md transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Editable Title Bar */}
            <div className="shrink-0 border-b border-[var(--border-subtle)]/80 px-4 py-2.5">
                <input
                    type="text"
                    aria-label="Placed asset label"
                    value={placed.name}
                    onChange={(e) => onUpdate({ name: e.target.value })}
                    className="w-full rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-[15px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--border-subtle)] focus:border-[var(--accent)] focus:bg-[var(--bg-canvas)] focus:outline-none"
                />
            </div>

            {/* Scrollable Body */}
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3.5 text-xs">
                {/* Searchable 3D Model Picker */}
                <div className="space-y-1.5">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        3D Model
                    </span>
                    <SearchablePicker
                        ariaLabel="Swap placed 3D model"
                        value={placed.libraryAssetId}
                        options={catalogOptions}
                        placeholder="Select 3D model…"
                        searchPlaceholder={`Search ${catalog.length} models & trees…`}
                        filterChips={filterChips}
                        onChange={(nextId) => {
                            if (!nextId) return;
                            const nextItem = catalog.find((c) => c.id === nextId);
                            onUpdate({
                                libraryAssetId: nextId,
                                name:
                                    currentCatalogItem && placed.name === currentCatalogItem.name && nextItem
                                        ? nextItem.name
                                        : placed.name,
                            });
                        }}
                    />
                </div>

                {/* Transform Controls: Interactive 3D Gizmo + Fine Sliders */}
                <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3">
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
                            className="grid grid-cols-4 gap-1 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)] p-0.5"
                        >
                            {(
                                [
                                    { id: "translate", label: "Move", Icon: Move },
                                    { id: "rotate", label: "Rotate", Icon: RotateCw },
                                    { id: "scale", label: "Scale", Icon: Maximize2 },
                                    { id: null, label: "Off", Icon: null },
                                ] as const
                            ).map((opt) => {
                                const active = gizmoMode === opt.id;
                                return (
                                    <button
                                        key={opt.label}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => onSetGizmoMode(opt.id)}
                                        className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-semibold transition ${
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

                {/* Tactile Seasonal Toggle + 5-Pill Picker */}
                {onSetSeasonalRule && (
                    <SeasonalityToggleCard seasonalRule={seasonalRule} onChange={onSetSeasonalRule} />
                )}

                {/* Tactile Ambient Glow Toggle */}
                {onUpdateAmbientState && (
                    <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                    <Sparkles className="h-3.5 w-3.5 text-yellow-400" />
                                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                                        Ambient Glow
                                    </span>
                                    {effectiveAmbient && (
                                        <Badge tone={ambientIsLit ? "ok" : "neutral"}>
                                            {ambientIsLit ? "Lit" : "Scheduled"}
                                        </Badge>
                                    )}
                                </div>
                                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                    {effectiveAmbient
                                        ? effectiveAmbient.group
                                            ? `Group · ${effectiveAmbient.group.name}`
                                            : describeAmbientSchedule(effectiveAmbient.config)
                                        : "Schedule a dusk timer or color glow"}
                                </p>
                            </div>
                            <IosSwitch
                                checked={Boolean(effectiveAmbient)}
                                ariaLabel="Enable ambient glow for placed prop"
                                onChange={(on) => handleAmbientModeChange(on ? "standalone" : "none")}
                            />
                        </div>
                        {effectiveAmbient && (
                            <div className="space-y-2.5 border-t border-[var(--border-subtle)]/60 pt-2.5">
                                {ambientState.groups.length > 0 && (
                                    <SearchablePicker
                                        ariaLabel="Ambient lighting group for placed prop"
                                        value={ambientModeValue}
                                        options={ambientOptions}
                                        placeholder="Choose timer or group…"
                                        searchPlaceholder="Search ambient groups…"
                                        onChange={(val) => handleAmbientModeChange(val || "standalone")}
                                    />
                                )}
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
