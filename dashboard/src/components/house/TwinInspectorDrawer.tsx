import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
    ArrowDownRight,
    ArrowUpRight,
    CheckCircle2,
    Cpu,
    Crosshair,
    ExternalLink,
    Eye,
    EyeOff,
    Info,
    Link2,
    MapPin,
    RefreshCw,
    RotateCcw,
    SlidersHorizontal,
    Sparkles,
    Wrench,
    X,
} from "lucide-react";
import type { HouseAsset, Resource } from "../../api/client";
import { Badge, Button, IosSwitch } from "../ui";
import { TwinAmbientConfigControls } from "./TwinAmbientEditor";
import { TwinAssetPreview3D } from "./TwinAssetPreview3D";
import {
    SearchablePicker,
    SeasonalityToggleCard,
    TreeSpeciesVisualGrid,
    type SearchablePickerOption,
    type TreeSpeciesGroup,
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
    stwinCatalogIdToLibraryId,
    type TwinAssetSwap,
    type TwinLibraryCatalogItem,
} from "./twinLibrary";
import {
    TWIN_TO_HOUSE_REGISTRY_MAP,
    resolveTwinAssetUrl,
    type TwinCatalogPrefab,
    type TwinEquipmentItem,
    type TwinSeasonalFoliageState,
    type TwinServicePage,
} from "./twinTypes";

const INTERNAL_SPEC_KEYS = new Set([
    "rig_target",
    "seasonal_states",
    "trunk_mesh",
    "foliage_mesh_prefix",
    "bulb_mesh_prefix",
    "bulb_material",
    "removable",
    "seasonal",
]);

function parseSpecs(item: TwinEquipmentItem, page?: TwinServicePage): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    const seen = new Set<string>();
    const addObj = (obj: Record<string, unknown> | undefined) => {
        if (!obj) return;
        for (const [k, v] of Object.entries(obj)) {
            if (v === null || v === undefined || v === "" || INTERNAL_SPEC_KEYS.has(k)) continue;
            if (typeof v === "object") continue;
            const prettyKey = k.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
            if (seen.has(prettyKey)) continue;
            seen.add(prettyKey);
            out.push([prettyKey, String(v)]);
        }
    };
    addObj(page?.specs);
    if (item.asset.specs_json) {
        try {
            const parsed = JSON.parse(item.asset.specs_json);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                addObj(parsed as Record<string, unknown>);
            }
        } catch {
            // ignore non-JSON specs
        }
    }
    return out;
}

function parseRawSpecsObj(item: TwinEquipmentItem): Record<string, unknown> {
    if (!item.asset.specs_json) return {};
    try {
        const parsed = JSON.parse(item.asset.specs_json);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        // ignore
    }
    return {};
}

type InspectorTab = "customize" | "links" | "specs";

export function TwinInspectorDrawer({
    item,
    servicePage,
    releaseId,
    activeSeason = "summer",
    resources = [],
    linkedResourceId = null,
    houseAssets = [],
    linkedHouseAssetId = null,
    seasonalRule = null,
    ambientState = EMPTY_AMBIENT_LIGHTING_STATE,
    atmosphere = null,
    libraryCatalog = [],
    treeCatalogPrefabs = [],
    assetSwap = null,
    isAssetHidden = false,
    fullscreen = false,
    onLinkResource,
    onOpenLinkedResource,
    onLinkHouseAsset,
    onSetSeasonalRule,
    onUpdateAmbientState,
    onSetAssetSwap,
    onToggleHideAsset,
    onFocus,
    onSelectAssetId,
    onClose,
}: {
    item: TwinEquipmentItem;
    servicePage?: TwinServicePage;
    releaseId?: string;
    activeSeason?: TwinSeason;
    resources?: ReadonlyArray<Resource>;
    linkedResourceId?: string | null;
    houseAssets?: ReadonlyArray<HouseAsset>;
    linkedHouseAssetId?: string | null;
    seasonalRule?: TwinSeasonalRule | null;
    ambientState?: TwinAmbientLightingState;
    atmosphere?: TwinAtmosphereState | null;
    libraryCatalog?: ReadonlyArray<TwinLibraryCatalogItem>;
    treeCatalogPrefabs?: ReadonlyArray<TwinCatalogPrefab>;
    assetSwap?: TwinAssetSwap | null;
    isAssetHidden?: boolean;
    fullscreen?: boolean;
    onLinkResource?: (resourceId: string | null) => void;
    onOpenLinkedResource?: (resourceId: string) => void;
    onLinkHouseAsset?: (houseAssetId: string | null) => void;
    onSetSeasonalRule?: (rule: TwinSeasonalRule | null) => void;
    onUpdateAmbientState?: (next: TwinAmbientLightingState) => void;
    onSetAssetSwap?: (swap: TwinAssetSwap | null) => void;
    onToggleHideAsset?: () => void;
    onFocus: () => void;
    onSelectAssetId: (assetId: string) => void;
    onClose: () => void;
}) {
    const asset = servicePage?.asset ?? item.asset;
    const rawSpecs = useMemo(() => parseRawSpecsObj(item), [item]);
    const specs = useMemo(() => parseSpecs(item, servicePage), [item, servicePage]);
    const isLandscapeTree = item.model.equipment_class === "landscape_tree";
    const isRemovableAsset = rawSpecs.removable === true || isLandscapeTree;
    const speciesLabel = typeof rawSpecs.species === "string" ? rawSpecs.species : null;

    const defaultRegistryLink = TWIN_TO_HOUSE_REGISTRY_MAP[asset.id];
    const effectiveHouseAssetId =
        linkedHouseAssetId === "__none__"
            ? null
            : (linkedHouseAssetId ?? defaultRegistryLink?.primaryAssetId ?? null);

    const [activeTab, setActiveTab] = useState<InspectorTab>("customize");

    // Group `.stwin` `landscape_tree` catalog prefabs by `species_id` -> visual species cards
    const treeSpeciesGroups = useMemo<TreeSpeciesGroup[]>(() => {
        const map = new Map<string, TreeSpeciesGroup>();
        for (const p of treeCatalogPrefabs) {
            if (p.category !== "landscape_tree") continue;
            const spId = p.species_id || p.catalog_id.replace(/_sapling$/, "");
            const cleanName = (p.label || p.name || spId).replace(/\s*\(Mature\)|\s*Sapling$/i, "").trim();
            const existing = map.get(spId) ?? {
                speciesId: spId,
                displayName: cleanName,
                foliageType: p.foliage_type === "evergreen" ? "evergreen" : "deciduous",
                springHex: p.seasonal_states?.spring?.color_hex ?? "#74AD44",
                summerHex: p.seasonal_states?.summer?.color_hex ?? "#3B6B2E",
                autumnHex: p.seasonal_states?.autumn?.color_hex ?? "#C9361C",
            };
            if (p.growth_stage === "sapling" || p.catalog_id.endsWith("_sapling")) {
                existing.sapling = p;
            } else {
                existing.mature = p;
                existing.displayName = cleanName;
            }
            map.set(spId, existing);
        }
        return Array.from(map.values()).sort((a, b) => a.displayName.localeCompare(b.displayName));
    }, [treeCatalogPrefabs]);

    const activeTreeSwapPrefab = assetSwap
        ? (treeCatalogPrefabs.find(
              (p) => stwinCatalogIdToLibraryId(p.catalog_id) === assetSwap.libraryAssetId,
          ) ?? null)
        : null;
    const activeTreeSpeciesId = activeTreeSwapPrefab
        ? activeTreeSwapPrefab.species_id || activeTreeSwapPrefab.catalog_id.replace(/_sapling$/, "")
        : "";
    const activeTreeStage: "mature" | "sapling" =
        activeTreeSwapPrefab?.growth_stage === "sapling" ||
        activeTreeSwapPrefab?.catalog_id.endsWith("_sapling")
            ? "sapling"
            : "mature";

    const applyTreeSwap = (speciesId: string, stage: "mature" | "sapling") => {
        if (!onSetAssetSwap) return;
        const grp = treeSpeciesGroups.find((g) => g.speciesId === speciesId);
        const target = stage === "sapling" ? (grp?.sapling ?? grp?.mature) : (grp?.mature ?? grp?.sapling);
        if (!target) return;
        onSetAssetSwap({
            libraryAssetId: stwinCatalogIdToLibraryId(target.catalog_id),
            scale: 1.0,
            yawOffsetDeg: assetSwap?.yawOffsetDeg ?? 0,
            zOffsetM: 0,
        });
    };

    const swappedCatalogItem = assetSwap
        ? (libraryCatalog.find((c) => c.id === assetSwap.libraryAssetId) ?? null)
        : null;

    // Resolve the live 3D preview model URL + seasonal foliage rig (reflects active swap immediately!)
    const previewModel = useMemo(() => {
        if (swappedCatalogItem) {
            return {
                glbUrl: swappedCatalogItem.glbUrl ?? null,
                builtinId: swappedCatalogItem.source === "builtin" ? swappedCatalogItem.id : null,
                seasonalFoliage: swappedCatalogItem.seasonalFoliage ?? null,
                caption: `Swapped · ${swappedCatalogItem.name}`,
            };
        }
        const rawGlb = item.model.glb_url ?? item.model.glb_relative_path;
        const glbUrl = rawGlb ? resolveTwinAssetUrl(rawGlb, releaseId) : null;
        const seasonalFoliage =
            rawSpecs.rig_target === "seasonal_foliage" &&
            rawSpecs.seasonal_states &&
            typeof rawSpecs.seasonal_states === "object"
                ? {
                      trunkMesh:
                          typeof rawSpecs.trunk_mesh === "string" && rawSpecs.trunk_mesh
                              ? rawSpecs.trunk_mesh
                              : "TreeTrunk",
                      foliageMeshPrefix:
                          typeof rawSpecs.foliage_mesh_prefix === "string" && rawSpecs.foliage_mesh_prefix
                              ? rawSpecs.foliage_mesh_prefix
                              : "TreeFoliage",
                      states: rawSpecs.seasonal_states as Record<string, TwinSeasonalFoliageState>,
                  }
                : null;
        return {
            glbUrl,
            builtinId: null,
            seasonalFoliage,
            caption: isLandscapeTree ? `${activeSeason} foliage` : item.room_name || null,
        };
    }, [swappedCatalogItem, item, releaseId, rawSpecs, isLandscapeTree, activeSeason]);

    const dimensionsLabel =
        item.model.size_x > 0 && item.model.size_y > 0 && item.model.size_z > 0
            ? `${item.model.size_x.toFixed(1)}×${item.model.size_y.toFixed(1)}×${item.model.size_z.toFixed(1)}m`
            : null;

    const upstream = servicePage?.upstream ?? [];
    const downstream = servicePage?.downstream ?? [];
    const parts = servicePage?.parts ?? [];
    const maintenance = servicePage?.maintenance ?? [];

    const linkedResource = linkedResourceId
        ? (resources.find((r) => r.id === linkedResourceId) ?? null)
        : null;

    const resourceOptions = useMemo<SearchablePickerOption[]>(
        () =>
            [...resources]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((r) => ({
                    value: r.id,
                    label: r.name,
                    badge: String(r.kind).replaceAll("_", " "),
                    subtitle: r.model ?? r.manufacturer ?? undefined,
                    dotColor: r.health === "healthy" ? "var(--status-ok)" : "var(--status-warn)",
                })),
        [resources],
    );

    const houseAssetOptions = useMemo<SearchablePickerOption[]>(
        () =>
            [...houseAssets]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((ha) => ({
                    value: ha.id,
                    label: ha.name,
                    badge: ha.category ? ha.category.replaceAll("_", " ") : undefined,
                    subtitle: [ha.manufacturer, ha.model].filter(Boolean).join(" · ") || undefined,
                })),
        [houseAssets],
    );

    const librarySwapOptions = useMemo<SearchablePickerOption[]>(
        () =>
            libraryCatalog.map((lib) => ({
                value: lib.id,
                label: lib.name,
                subtitle: lib.summary,
                group: lib.category,
                badge: LIBRARY_CATEGORY_META[lib.category].shortLabel,
                dotColor: lib.accentHex,
                keywords: lib.tags.join(" "),
            })),
        [libraryCatalog],
    );

    const libraryFilterChips = useMemo(() => {
        const seen = new Set<string>();
        const chips: Array<{ id: string; label: string }> = [];
        for (const lib of libraryCatalog) {
            if (!seen.has(lib.category)) {
                seen.add(lib.category);
                chips.push({ id: lib.category, label: LIBRARY_CATEGORY_META[lib.category].shortLabel });
            }
        }
        return chips;
    }, [libraryCatalog]);

    const effectiveAmbient = resolveEffectiveAmbientConfig(asset.id, ambientState);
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
                label: "Custom timer (this model only)",
                subtitle: "Configure dusk/schedule glow independently",
                dotColor: "var(--status-warn)",
            },
        ];
        for (const g of ambientState.groups) {
            opts.push({
                value: `group:${g.id}`,
                label: g.name,
                subtitle: describeAmbientSchedule(g.config),
                badge: "Group",
                dotColor: g.config.colorHex || "var(--status-warn)",
            });
        }
        return opts;
    }, [ambientState.groups]);

    const handleAmbientModeChange = (val: string) => {
        if (!onUpdateAmbientState) return;
        const nextGroupById = { ...ambientState.assetGroupById };
        const nextConfigById = { ...ambientState.assetConfigById };
        if (!val || val === "none") {
            delete nextGroupById[asset.id];
            delete nextConfigById[asset.id];
        } else if (val === "standalone") {
            delete nextGroupById[asset.id];
            nextConfigById[asset.id] = effectiveAmbient?.config ?? { ...DEFAULT_AMBIENT_CONFIG };
        } else if (val.startsWith("group:")) {
            const gid = val.slice(6);
            delete nextConfigById[asset.id];
            nextGroupById[asset.id] = gid;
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
                assetConfigById: { ...ambientState.assetConfigById, [asset.id]: nextCfg },
            });
        }
    };

    const hasLinksActive = Boolean(linkedResourceId || effectiveHouseAssetId);
    const hasCustomizeActive = Boolean(seasonalRule || effectiveAmbient || assetSwap || isAssetHidden);
    const specsCount = specs.length + upstream.length + downstream.length + parts.length + maintenance.length;

    return (
        <aside
            aria-label={`Inspect ${asset.name}`}
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[72dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:max-h-none md:w-[368px] ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
            }`}
        >
            {/* Mobile Sheet Handle */}
            <div className="flex shrink-0 justify-center pt-1.5 pb-0.5 md:hidden" aria-hidden="true">
                <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
            </div>

            {/* Interactive 3D Studio Turntable Preview Stage */}
            <div className="relative shrink-0">
                <TwinAssetPreview3D
                    glbUrl={previewModel.glbUrl}
                    builtinId={previewModel.builtinId}
                    activeSeason={activeSeason}
                    seasonalFoliage={previewModel.seasonalFoliage}
                    accentHex={
                        typeof window !== "undefined"
                            ? getComputedStyle(document.documentElement)
                                  .getPropertyValue(isLandscapeTree ? "--status-ok" : "--status-info")
                                  .trim() || undefined
                            : undefined
                    }
                    dimensionsLabel={dimensionsLabel}
                    caption={previewModel.caption}
                    heightPx={148}
                />

                {/* Top Floating Controls over 3D Stage */}
                <div className="pointer-events-none absolute inset-x-2.5 top-2 flex items-start justify-between gap-2">
                    <div className="pointer-events-auto flex flex-wrap items-center gap-1">
                        {asset.asset_category && (
                            <Badge tone="accent">{asset.asset_category.replaceAll("_", " ")}</Badge>
                        )}
                        {item.verification_tier === "measured" && (
                            <Badge tone="ok">
                                <CheckCircle2 className="h-3 w-3" />
                                Measured
                            </Badge>
                        )}
                    </div>
                    <div className="pointer-events-auto flex shrink-0 items-center gap-1">
                        <button
                            type="button"
                            onClick={onFocus}
                            title="Focus 3D camera on this asset"
                            className="sentinel-canvas-hud inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                            <Crosshair className="h-3 w-3 text-[var(--accent)]" />
                            Focus
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close inspector"
                            className="sentinel-canvas-hud flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Title + Compact Action Strip */}
            <div className="shrink-0 border-b border-[var(--border-subtle)]/80 px-4 pt-3 pb-2.5">
                <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                        <h2 className="truncate text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
                            {asset.name}
                        </h2>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--text-muted)]">
                            {item.room_name && (
                                <span className="inline-flex items-center gap-1">
                                    <MapPin className="h-3 w-3 shrink-0" />
                                    <span className="truncate">{item.room_name}</span>
                                </span>
                            )}
                            {(activeTreeSwapPrefab?.species || speciesLabel) && (
                                <span className="truncate text-[var(--status-ok)]">
                                    · {activeTreeSwapPrefab?.species ?? speciesLabel}
                                </span>
                            )}
                        </div>
                    </div>
                    {linkedResource && onOpenLinkedResource && (
                        <button
                            type="button"
                            onClick={() => onOpenLinkedResource(linkedResource.id)}
                            className="shrink-0 cursor-pointer rounded-full border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--status-ok)] transition hover:opacity-90"
                        >
                            Live →
                        </button>
                    )}
                </div>

                {/* Segmented Tabs */}
                <div
                    role="tablist"
                    aria-label="Asset inspector sections"
                    className="mt-2.5 grid grid-cols-3 gap-1 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/70 p-0.5"
                >
                    {(
                        [
                            {
                                id: "customize",
                                label: "Customize",
                                Icon: SlidersHorizontal,
                                dot: hasCustomizeActive,
                            },
                            { id: "links", label: "Links", Icon: Link2, dot: hasLinksActive },
                            {
                                id: "specs",
                                label: specsCount > 0 ? `Specs (${specsCount})` : "Specs",
                                Icon: Info,
                                dot: false,
                            },
                        ] as const
                    ).map(({ id, label, Icon, dot }) => {
                        const active = activeTab === id;
                        return (
                            <button
                                key={id}
                                role="tab"
                                type="button"
                                aria-selected={active}
                                onClick={() => setActiveTab(id)}
                                className={`relative flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[11px] font-semibold transition ${
                                    active
                                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-subtle)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon className="h-3 w-3 shrink-0" />
                                <span className="truncate">{label}</span>
                                {dot && (
                                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
                                )}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Tab Content Body */}
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3.5 text-xs">
                {activeTab === "customize" && (
                    <>
                        {/* Landscape Tree Visual Species Grid + Hide/Remove Switch */}
                        {(isRemovableAsset || isAssetHidden) && (
                            <div className="space-y-3 rounded-xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] p-3">
                                {onToggleHideAsset && (
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-2">
                                            {isAssetHidden ? (
                                                <EyeOff className="h-4 w-4 shrink-0 text-[var(--status-warn)]" />
                                            ) : (
                                                <Eye className="h-4 w-4 shrink-0 text-[var(--status-ok)]" />
                                            )}
                                            <div className="min-w-0">
                                                <div className="text-xs font-semibold text-[var(--text-primary)]">
                                                    {isAssetHidden
                                                        ? "Hidden from 3D Yard"
                                                        : "Visible in 3D Yard"}
                                                </div>
                                                <div className="text-[10.5px] text-[var(--text-muted)]">
                                                    {isAssetHidden
                                                        ? "Toggle on to restore this asset"
                                                        : "Hide or remove without touching .stwin"}
                                                </div>
                                            </div>
                                        </div>
                                        <IosSwitch
                                            checked={!isAssetHidden}
                                            ariaLabel="Toggle asset visibility in 3D scene"
                                            onChange={() => onToggleHideAsset()}
                                        />
                                    </div>
                                )}

                                {isLandscapeTree && treeSpeciesGroups.length > 0 && onSetAssetSwap && (
                                    <div className="border-t border-[var(--status-ok)]/20 pt-2.5">
                                        <TreeSpeciesVisualGrid
                                            groups={treeSpeciesGroups}
                                            activeSpeciesId={activeTreeSpeciesId}
                                            activeStage={activeTreeStage}
                                            onSelect={applyTreeSwap}
                                            onReset={() => onSetAssetSwap(null)}
                                        />
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Tactile Seasonal Visibility Toggle + 5-Pill Picker */}
                        {onSetSeasonalRule && (
                            <SeasonalityToggleCard seasonalRule={seasonalRule} onChange={onSetSeasonalRule} />
                        )}

                        {/* Tactile Ambient / Timer Glow Toggle */}
                        {onUpdateAmbientState && (
                            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-1.5">
                                            <Sparkles className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                                                Ambient / Timer Glow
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
                                                : "Light up non-smart fixtures on a dusk timer"}
                                        </p>
                                    </div>
                                    <IosSwitch
                                        checked={Boolean(effectiveAmbient)}
                                        ariaLabel="Enable ambient timer glow"
                                        onChange={(on) => handleAmbientModeChange(on ? "standalone" : "none")}
                                    />
                                </div>

                                {effectiveAmbient && (
                                    <div className="space-y-2.5 border-t border-[var(--border-subtle)]/60 pt-2.5">
                                        {ambientState.groups.length > 0 && (
                                            <SearchablePicker
                                                ariaLabel="Ambient lighting group"
                                                value={ambientModeValue}
                                                options={ambientOptions}
                                                placeholder="Choose timer or group…"
                                                searchPlaceholder="Search ambient groups…"
                                                onChange={(val) =>
                                                    handleAmbientModeChange(val || "standalone")
                                                }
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

                        {/* Searchable Swap 3D Model Picker */}
                        {onSetAssetSwap && libraryCatalog.length > 0 && (
                            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                        <RefreshCw className="h-3.5 w-3.5 text-[var(--status-info)]" />
                                        Swap 3D Model
                                    </span>
                                    {assetSwap && (
                                        <button
                                            type="button"
                                            onClick={() => onSetAssetSwap(null)}
                                            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--bg-canvas)]/80 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--status-info)] transition hover:bg-[var(--status-info-bg)]"
                                        >
                                            <RotateCcw className="h-3 w-3" />
                                            Restore Original
                                        </button>
                                    )}
                                </div>
                                <SearchablePicker
                                    ariaLabel="Swap 3D model from asset library"
                                    value={assetSwap?.libraryAssetId ?? ""}
                                    options={librarySwapOptions}
                                    placeholder="Original .stwin model"
                                    emptyOptionLabel="Original .stwin model"
                                    searchPlaceholder={`Search ${libraryCatalog.length} models & trees…`}
                                    filterChips={libraryFilterChips}
                                    onChange={(val) => {
                                        if (!val) {
                                            onSetAssetSwap(null);
                                        } else {
                                            onSetAssetSwap({
                                                libraryAssetId: val,
                                                yawOffsetDeg: assetSwap?.yawOffsetDeg ?? 0,
                                                scale: assetSwap?.scale ?? 1.0,
                                                zOffsetM: assetSwap?.zOffsetM ?? 0,
                                            });
                                        }
                                    }}
                                />
                                {assetSwap && (
                                    <div className="space-y-2 border-t border-[var(--border-subtle)]/60 pt-2">
                                        <label className="block space-y-0.5">
                                            <div className="flex justify-between text-[11px]">
                                                <span className="text-[var(--text-secondary)]">Rotation</span>
                                                <span className="font-mono text-[var(--text-primary)]">
                                                    {Math.round(assetSwap.yawOffsetDeg)}°
                                                </span>
                                            </div>
                                            <input
                                                type="range"
                                                min={-180}
                                                max={180}
                                                step={5}
                                                value={assetSwap.yawOffsetDeg}
                                                onChange={(e) =>
                                                    onSetAssetSwap({
                                                        ...assetSwap,
                                                        yawOffsetDeg: Number(e.target.value),
                                                    })
                                                }
                                                className="w-full accent-[var(--accent)]"
                                            />
                                        </label>
                                        <label className="block space-y-0.5">
                                            <div className="flex justify-between text-[11px]">
                                                <span className="text-[var(--text-secondary)]">Scale</span>
                                                <span className="font-mono text-[var(--text-primary)]">
                                                    {assetSwap.scale.toFixed(2)}×
                                                </span>
                                            </div>
                                            <input
                                                type="range"
                                                min={0.25}
                                                max={3.0}
                                                step={0.05}
                                                value={assetSwap.scale}
                                                onChange={(e) =>
                                                    onSetAssetSwap({
                                                        ...assetSwap,
                                                        scale: Number(e.target.value),
                                                    })
                                                }
                                                className="w-full accent-[var(--accent)]"
                                            />
                                        </label>
                                        <label className="block space-y-0.5">
                                            <div className="flex justify-between text-[11px]">
                                                <span className="text-[var(--text-secondary)]">
                                                    Height Offset
                                                </span>
                                                <span className="font-mono text-[var(--text-primary)]">
                                                    {assetSwap.zOffsetM >= 0 ? "+" : ""}
                                                    {assetSwap.zOffsetM.toFixed(2)} m
                                                </span>
                                            </div>
                                            <input
                                                type="range"
                                                min={-1.5}
                                                max={2.5}
                                                step={0.05}
                                                value={assetSwap.zOffsetM}
                                                onChange={(e) =>
                                                    onSetAssetSwap({
                                                        ...assetSwap,
                                                        zOffsetM: Number(e.target.value),
                                                    })
                                                }
                                                className="w-full accent-[var(--accent)]"
                                            />
                                        </label>
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}

                {activeTab === "links" && (
                    <>
                        {/* Live Smart Device Binding */}
                        {onLinkResource && resourceOptions.length > 0 && (
                            <div className="space-y-2.5 rounded-xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--status-ok)]">
                                        <Link2 className="h-3.5 w-3.5" />
                                        Live Smart Device
                                    </span>
                                    {linkedResource && onOpenLinkedResource && (
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => onOpenLinkedResource(linkedResource.id)}
                                        >
                                            Open Live View →
                                        </Button>
                                    )}
                                </div>
                                <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                                    Bind a live camera, Wi-Fi AP, or smart light to this 3D model so it lights
                                    up, casts FOV/RF, and controls on tap.
                                </p>
                                <SearchablePicker
                                    ariaLabel="Link live smart device to this 3D model"
                                    value={linkedResourceId ?? ""}
                                    options={resourceOptions}
                                    placeholder="Not linked to a live device"
                                    emptyOptionLabel="Unlink live device"
                                    searchPlaceholder={`Search ${resourceOptions.length} live devices…`}
                                    onChange={(val) => onLinkResource(val || null)}
                                />
                            </div>
                        )}

                        {/* House Registry / Service Item Binding */}
                        {(effectiveHouseAssetId || (onLinkHouseAsset && houseAssetOptions.length > 0)) && (
                            <div className="space-y-2.5 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/25 p-3">
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                                    <Cpu className="h-3.5 w-3.5" />
                                    House Registry &amp; Manuals
                                </span>
                                {effectiveHouseAssetId && (
                                    <Link
                                        to="/house/assets/$assetId"
                                        params={{ assetId: effectiveHouseAssetId }}
                                        className="flex items-center justify-between gap-2 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition hover:brightness-110"
                                    >
                                        <span>Open Manuals, Todos &amp; Service Log</span>
                                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                                    </Link>
                                )}
                                {onLinkHouseAsset && houseAssetOptions.length > 0 && (
                                    <SearchablePicker
                                        ariaLabel="Link House Registry service item"
                                        value={effectiveHouseAssetId ?? ""}
                                        options={houseAssetOptions}
                                        placeholder="Not linked to a service item"
                                        emptyOptionLabel="Unlink service item"
                                        searchPlaceholder={`Search ${houseAssetOptions.length} house assets…`}
                                        onChange={(val) => onLinkHouseAsset(val || null)}
                                    />
                                )}
                                {defaultRegistryLink?.relatedAssetIds &&
                                    defaultRegistryLink.relatedAssetIds.length > 0 &&
                                    effectiveHouseAssetId === defaultRegistryLink.primaryAssetId && (
                                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                                            {defaultRegistryLink.relatedAssetIds.map((rel) => (
                                                <Link
                                                    key={rel.id}
                                                    to="/house/assets/$assetId"
                                                    params={{ assetId: rel.id }}
                                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                                >
                                                    <span>{rel.label}</span>
                                                    <ExternalLink className="h-2.5 w-2.5 opacity-65" />
                                                </Link>
                                            ))}
                                        </div>
                                    )}
                            </div>
                        )}
                    </>
                )}

                {activeTab === "specs" && (
                    <>
                        {/* Hardware Identity Grid */}
                        {(asset.manufacturer ||
                            asset.model_number ||
                            asset.serial_number ||
                            asset.install_date) && (
                            <div className="grid grid-cols-2 gap-2">
                                {asset.manufacturer && (
                                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-2.5">
                                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            Manufacturer
                                        </div>
                                        <div className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                                            {asset.manufacturer}
                                        </div>
                                    </div>
                                )}
                                {asset.model_number && (
                                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-2.5">
                                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            Model
                                        </div>
                                        <div className="mt-0.5 break-words font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                                            {asset.model_number}
                                        </div>
                                    </div>
                                )}
                                {asset.serial_number && (
                                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-2.5">
                                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            Serial
                                        </div>
                                        <div className="mt-0.5 break-all font-mono text-[11.5px] text-[var(--text-primary)]">
                                            {asset.serial_number}
                                        </div>
                                    </div>
                                )}
                                {asset.install_date && (
                                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-2.5">
                                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            Installed
                                        </div>
                                        <div className="mt-0.5 font-mono text-[11.5px] text-[var(--text-primary)]">
                                            {asset.install_date}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Technical Specs */}
                        {specs.length > 0 && (
                            <div className="space-y-1.5">
                                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Specifications
                                </div>
                                <div className="divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35">
                                    {specs.map(([key, val]) => (
                                        <div key={key} className="flex flex-col gap-0.5 px-3 py-2">
                                            <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
                                                {key}
                                            </span>
                                            <span className="break-words text-xs text-[var(--text-primary)]">
                                                {val}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Upstream / Downstream Utility Connections */}
                        {(upstream.length > 0 || downstream.length > 0) && (
                            <div className="space-y-2">
                                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Connections
                                </div>
                                <div className="space-y-1.5">
                                    {upstream.map((u, idx) => {
                                        const targetId = u.asset_id ?? u.id;
                                        const label = u.name ?? u.label ?? targetId ?? "Upstream";
                                        return (
                                            <button
                                                key={`up-${targetId ?? idx}`}
                                                type="button"
                                                disabled={!targetId}
                                                onClick={() => targetId && onSelectAssetId(targetId)}
                                                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-left transition hover:border-[var(--accent)] disabled:cursor-default"
                                            >
                                                <span className="flex min-w-0 items-center gap-1.5">
                                                    <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-[var(--status-info)]" />
                                                    <span className="truncate font-medium text-[var(--text-primary)]">
                                                        {label}
                                                    </span>
                                                </span>
                                                <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
                                                    {u.edge_type?.replaceAll("_", " ") ?? "Feeds"}
                                                </span>
                                            </button>
                                        );
                                    })}
                                    {downstream.map((d, idx) => {
                                        const targetId = d.asset_id ?? d.id;
                                        const label = d.name ?? d.label ?? targetId ?? "Downstream";
                                        return (
                                            <button
                                                key={`dn-${targetId ?? idx}`}
                                                type="button"
                                                disabled={!targetId}
                                                onClick={() => targetId && onSelectAssetId(targetId)}
                                                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-left transition hover:border-[var(--accent)] disabled:cursor-default"
                                            >
                                                <span className="flex min-w-0 items-center gap-1.5">
                                                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                    <span className="truncate font-medium text-[var(--text-primary)]">
                                                        {label}
                                                    </span>
                                                </span>
                                                <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
                                                    {d.edge_type?.replaceAll("_", " ") ?? "Supplies"}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {parts.length > 0 && (
                            <div className="space-y-1.5">
                                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Parts ({parts.length})
                                </div>
                                <div className="space-y-1">
                                    {parts.map((p, idx) => (
                                        <div
                                            key={idx}
                                            className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]"
                                        >
                                            {String(p.name ?? p.part_number ?? JSON.stringify(p))}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {maintenance.length > 0 && (
                            <div className="space-y-1.5">
                                <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <Wrench className="h-3 w-3" />
                                    <span>Maintenance ({maintenance.length})</span>
                                </div>
                                <div className="space-y-1">
                                    {maintenance.map((m, idx) => (
                                        <div
                                            key={idx}
                                            className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]"
                                        >
                                            {String(m.title ?? m.task ?? m.summary ?? JSON.stringify(m))}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {specsCount === 0 &&
                            !asset.manufacturer &&
                            !asset.model_number &&
                            !asset.serial_number &&
                            !asset.install_date && (
                                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-center text-[11.5px] text-[var(--text-muted)]">
                                    No additional technical specifications recorded for this 3D asset.
                                </div>
                            )}
                    </>
                )}
            </div>
        </aside>
    );
}
