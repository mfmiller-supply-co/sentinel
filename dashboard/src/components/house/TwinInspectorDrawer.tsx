import { Link } from "@tanstack/react-router";
import {
    ArrowDownRight,
    ArrowUpRight,
    Calendar,
    CheckCircle2,
    Cpu,
    Crosshair,
    ExternalLink,
    Link2,
    MapPin,
    RefreshCw,
    RotateCcw,
    Sparkles,
    Wrench,
    X,
} from "lucide-react";
import type { HouseAsset, Resource } from "../../api/client";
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
    stwinCatalogIdToLibraryId,
    type TwinAssetSwap,
    type TwinLibraryCatalogItem,
} from "./twinLibrary";
import {
    TWIN_TO_HOUSE_REGISTRY_MAP,
    type TwinCatalogPrefab,
    type TwinEquipmentItem,
    type TwinServicePage,
} from "./twinTypes";

const MONTH_OPTIONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseSpecs(item: TwinEquipmentItem, page?: TwinServicePage): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    const seen = new Set<string>();
    const addObj = (obj: Record<string, unknown> | undefined) => {
        if (!obj) return;
        for (const [k, v] of Object.entries(obj)) {
            if (v === null || v === undefined || v === "" || seen.has(k)) continue;
            seen.add(k);
            const label = k.replaceAll("_", " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
            const val =
                typeof v === "string" || typeof v === "number" || typeof v === "boolean"
                    ? String(v)
                    : JSON.stringify(v);
            out.push([label, val]);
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

export function TwinInspectorDrawer({
    item,
    servicePage,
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
    const defaultRegistryLink = TWIN_TO_HOUSE_REGISTRY_MAP[asset.id];
    const effectiveHouseAssetId =
        linkedHouseAssetId === "__none__"
            ? null
            : (linkedHouseAssetId ?? defaultRegistryLink?.primaryAssetId ?? null);
    const specs = parseSpecs(item, servicePage);
    const isRemovableAsset =
        specs.some(([k, v]) => k.toLowerCase() === "removable" && v.toLowerCase() === "true") ||
        item.model.equipment_class === "landscape_tree";
    const speciesLabel = specs.find(([k]) => k.toLowerCase() === "species")?.[1] ?? null;

    // Group `.stwin` `landscape_tree` catalog prefabs by `species_id` -> { mature, sapling }
    const treeSpeciesGroups = (() => {
        const map = new Map<
            string,
            {
                speciesId: string;
                displayName: string;
                mature?: TwinCatalogPrefab;
                sapling?: TwinCatalogPrefab;
            }
        >();
        for (const p of treeCatalogPrefabs) {
            if (p.category !== "landscape_tree") continue;
            const spId = p.species_id || p.catalog_id.replace(/_sapling$/, "");
            const existing = map.get(spId) ?? {
                speciesId: spId,
                displayName: (p.label || p.name || spId).replace(/\s*\(Mature\)|\s*Sapling$/i, "").trim(),
            };
            if (p.growth_stage === "sapling" || p.catalog_id.endsWith("_sapling")) {
                existing.sapling = p;
            } else {
                existing.mature = p;
                existing.displayName = (p.label || p.name || spId)
                    .replace(/\s*\(Mature\)|\s*Sapling$/i, "")
                    .trim();
            }
            map.set(spId, existing);
        }
        return Array.from(map.values()).sort((a, b) => a.displayName.localeCompare(b.displayName));
    })();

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
    const upstream = servicePage?.upstream ?? [];
    const downstream = servicePage?.downstream ?? [];
    const parts = servicePage?.parts ?? [];
    const maintenance = servicePage?.maintenance ?? [];
    const sortedResources = [...resources].sort((a, b) => a.name.localeCompare(b.name));
    const sortedHouseAssets = [...houseAssets].sort((a, b) => a.name.localeCompare(b.name));
    const linkedResource = linkedResourceId
        ? (resources.find((r) => r.id === linkedResourceId) ?? null)
        : null;
    const effectiveAmbient = resolveEffectiveAmbientConfig(asset.id, ambientState);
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

    return (
        <aside
            aria-label={`Inspect ${asset.name}`}
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[62dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:max-h-none md:w-[356px] ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
            }`}
        >
            {/* Mobile Sheet Handle */}
            <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
                <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
            </div>

            {/* Header */}
            <div className="flex shrink-0 items-start justify-between gap-2.5 border-b border-[var(--border-subtle)]/80 px-4 py-3.5">
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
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
                    <h2 className="mt-1.5 truncate text-[15.5px] font-semibold leading-snug text-[var(--text-primary)]">
                        {asset.name}
                    </h2>
                    {item.room_name && (
                        <div className="mt-0.5 flex items-center gap-1 text-xs text-[var(--text-muted)]">
                            <MapPin className="h-3 w-3 shrink-0" />
                            <span className="truncate">{item.room_name}</span>
                        </div>
                    )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={onFocus}
                        title="Focus 3D camera on this equipment"
                    >
                        <Crosshair className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Focus
                    </Button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close inspector"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {/* Scrollable Details Body */}
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 text-xs">
                {/* Bind Live Smart Device Directly to this 3D Model (Zero Floating Bubbles) */}
                {onLinkResource && sortedResources.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                                <Link2 className="h-3.5 w-3.5" />
                                Live Smart Device Link
                            </span>
                            {linkedResource && onOpenLinkedResource && (
                                <button
                                    type="button"
                                    onClick={() => onOpenLinkedResource(linkedResource.id)}
                                    className="cursor-pointer rounded-md bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/30"
                                >
                                    Open Live View →
                                </button>
                            )}
                        </div>
                        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                            Bind a live camera, Wi-Fi AP, or smart light directly to this 3D model so it
                            lights up, casts FOV/RF, and opens on click with no extra bubbles.
                        </p>
                        <select
                            aria-label="Link live smart device to this 3D model"
                            value={linkedResourceId ?? ""}
                            onChange={(e) => onLinkResource(e.target.value ? e.target.value : null)}
                            className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                            <option value="">Not linked to a live device</option>
                            {sortedResources.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name} ({String(r.kind).replaceAll("_", " ")})
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {/* House Registry / Service Item Link (Manuals, Maintenance Todos & Service History) */}
                {(effectiveHouseAssetId || (onLinkHouseAsset && sortedHouseAssets.length > 0)) && (
                    <div className="space-y-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/30 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                <Cpu className="h-3.5 w-3.5" />
                                House Registry / Service Item
                            </span>
                        </div>
                        {effectiveHouseAssetId && (
                            <Link
                                to="/house/assets/$assetId"
                                params={{ assetId: effectiveHouseAssetId }}
                                className="flex items-center justify-between gap-2 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition hover:brightness-110"
                            >
                                <span>Open Manuals, Todos &amp; History</span>
                                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                            </Link>
                        )}
                        {onLinkHouseAsset && sortedHouseAssets.length > 0 && (
                            <select
                                aria-label="Link House Registry service item to this 3D model"
                                value={effectiveHouseAssetId ?? ""}
                                onChange={(e) => onLinkHouseAsset(e.target.value ? e.target.value : null)}
                                className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            >
                                <option value="">Not linked to a service item</option>
                                {sortedHouseAssets.map((ha) => (
                                    <option key={ha.id} value={ha.id}>
                                        {ha.name}
                                        {ha.category ? ` (${ha.category.replaceAll("_", " ")})` : ""}
                                    </option>
                                ))}
                            </select>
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
                                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                        >
                                            <span>{rel.label}</span>
                                            <ExternalLink className="h-2.5 w-2.5 opacity-65" />
                                        </Link>
                                    ))}
                                </div>
                            )}
                    </div>
                )}

                {/* Swap 3D Model In-Place from Asset Library (Built-in Props, Scans & NAS GLBs) */}
                {onSetAssetSwap && libraryCatalog.length > 0 && (
                    <div className="space-y-2.5 rounded-xl border border-sky-500/30 bg-sky-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                                <RefreshCw className="h-3.5 w-3.5" />
                                Swap 3D Model
                            </span>
                            {assetSwap && (
                                <button
                                    type="button"
                                    onClick={() => onSetAssetSwap(null)}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--bg-canvas)]/80 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                >
                                    <RotateCcw className="h-3 w-3" />
                                    Restore Original
                                </button>
                            )}
                        </div>
                        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                            Replace this model in-place with any scanned .glb or built-in prop from your 3D
                            Asset Library.
                        </p>
                        <select
                            aria-label="Swap 3D model from asset library"
                            value={assetSwap?.libraryAssetId ?? ""}
                            onChange={(e) => {
                                const val = e.target.value;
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
                            className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                            <option value="">Original .stwin model</option>
                            {libraryCatalog.map((lib) => (
                                <option key={lib.id} value={lib.id}>
                                    {lib.name} ({LIBRARY_CATEGORY_META[lib.category].shortLabel}
                                    {lib.source !== "builtin" ? " · GLB" : ""})
                                </option>
                            ))}
                        </select>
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
                                        className="w-full accent-sky-400"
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
                                            onSetAssetSwap({ ...assetSwap, scale: Number(e.target.value) })
                                        }
                                        className="w-full accent-sky-400"
                                    />
                                </label>
                                <label className="block space-y-0.5">
                                    <div className="flex justify-between text-[11px]">
                                        <span className="text-[var(--text-secondary)]">Height Offset</span>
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
                                        className="w-full accent-sky-400"
                                    />
                                </label>
                            </div>
                        )}
                    </div>
                )}

                {/* Landscape Tree Species/Stage Swapper + Removable Asset Toggle */}
                {(isRemovableAsset || isAssetHidden) && (
                    <div className="space-y-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                                    {item.model.equipment_class === "landscape_tree"
                                        ? "Landscape Tree"
                                        : "Removable Asset"}
                                </div>
                                <div className="truncate text-[11px] text-[var(--text-muted)]">
                                    {activeTreeSwapPrefab?.species ??
                                        speciesLabel ??
                                        (isAssetHidden
                                            ? "Hidden in Sentinel overlay"
                                            : "Visible in 3D scene")}
                                </div>
                            </div>
                            {onToggleHideAsset && (
                                <Button
                                    size="sm"
                                    variant={isAssetHidden ? "primary" : "secondary"}
                                    onClick={onToggleHideAsset}
                                >
                                    {isAssetHidden ? "Restore" : "Hide / Remove"}
                                </Button>
                            )}
                        </div>

                        {item.model.equipment_class === "landscape_tree" &&
                            treeSpeciesGroups.length > 0 &&
                            onSetAssetSwap && (
                                <div className="space-y-2 border-t border-emerald-500/20 pt-2">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-emerald-200/80">
                                            Species & Stage
                                        </span>
                                        {activeTreeSwapPrefab && (
                                            <button
                                                type="button"
                                                onClick={() => onSetAssetSwap(null)}
                                                className="cursor-pointer text-[10.5px] font-medium text-emerald-300 hover:underline"
                                            >
                                                Reset Original
                                            </button>
                                        )}
                                    </div>
                                    <select
                                        aria-label="Swap tree species"
                                        value={activeTreeSpeciesId}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            if (!val) {
                                                onSetAssetSwap(null);
                                            } else {
                                                applyTreeSwap(val, activeTreeStage);
                                            }
                                        }}
                                        className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-emerald-400 focus:outline-none"
                                    >
                                        <option value="">Original as-built tree</option>
                                        {treeSpeciesGroups.map((g) => (
                                            <option key={g.speciesId} value={g.speciesId}>
                                                {g.displayName}
                                            </option>
                                        ))}
                                    </select>
                                    {activeTreeSpeciesId && (
                                        <div
                                            role="group"
                                            aria-label="Tree growth stage"
                                            className="grid grid-cols-2 gap-1.5"
                                        >
                                            {(["mature", "sapling"] as const).map((stage) => {
                                                const active = activeTreeStage === stage;
                                                return (
                                                    <button
                                                        key={stage}
                                                        type="button"
                                                        aria-pressed={active}
                                                        onClick={() =>
                                                            applyTreeSwap(activeTreeSpeciesId, stage)
                                                        }
                                                        className={`h-7 cursor-pointer rounded-lg text-[11px] font-semibold capitalize transition ${
                                                            active
                                                                ? "bg-emerald-500 text-zinc-950 shadow-xs"
                                                                : "bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                        }`}
                                                    >
                                                        {stage}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}
                    </div>
                )}

                {/* Seasonal Decoration Schedule (e.g., Pumpkins in Fall, Wreath in Winter) */}
                {onSetSeasonalRule && (
                    <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                                <Calendar className="h-3.5 w-3.5" />
                                Seasonal Decoration
                            </span>
                            {seasonalRule && (
                                <Badge tone={isSeasonalRuleActive(seasonalRule) ? "ok" : "neutral"}>
                                    {isSeasonalRuleActive(seasonalRule) ? "Active today" : "Off-season"}
                                </Badge>
                            )}
                        </div>
                        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                            Tag decor like pumpkins, wreaths, or holiday lights to appear automatically only
                            during their season.
                        </p>
                        <select
                            aria-label="Seasonal visibility schedule"
                            value={seasonalRule?.preset ?? "always"}
                            onChange={(e) => {
                                const val = e.target.value as TwinSeasonalPreset;
                                if (val === "always") {
                                    onSetSeasonalRule(null);
                                } else if (val === "custom") {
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

                        {seasonalRule?.preset === "custom" && (
                            <div className="grid grid-cols-2 gap-2 pt-0.5">
                                <div className="space-y-1">
                                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Starts
                                    </span>
                                    <div className="flex gap-1">
                                        <select
                                            aria-label="Season start month"
                                            value={seasonalRule.startMonth ?? 10}
                                            onChange={(e) =>
                                                onSetSeasonalRule({
                                                    ...seasonalRule,
                                                    startMonth: Number(e.target.value),
                                                })
                                            }
                                            className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)]"
                                        >
                                            {MONTH_OPTIONS.map((m, i) => (
                                                <option key={m} value={i + 1}>
                                                    {m}
                                                </option>
                                            ))}
                                        </select>
                                        <input
                                            type="number"
                                            aria-label="Season start day"
                                            min={1}
                                            max={31}
                                            value={seasonalRule.startDay ?? 1}
                                            onChange={(e) =>
                                                onSetSeasonalRule({
                                                    ...seasonalRule,
                                                    startDay: Math.max(
                                                        1,
                                                        Math.min(31, Number(e.target.value) || 1),
                                                    ),
                                                })
                                            }
                                            className="h-7 w-12 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-center font-mono text-[11px] text-[var(--text-primary)]"
                                        />
                                    </div>
                                </div>
                                <div className="space-y-1">
                                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Ends
                                    </span>
                                    <div className="flex gap-1">
                                        <select
                                            aria-label="Season end month"
                                            value={seasonalRule.endMonth ?? 10}
                                            onChange={(e) =>
                                                onSetSeasonalRule({
                                                    ...seasonalRule,
                                                    endMonth: Number(e.target.value),
                                                })
                                            }
                                            className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)]"
                                        >
                                            {MONTH_OPTIONS.map((m, i) => (
                                                <option key={m} value={i + 1}>
                                                    {m}
                                                </option>
                                            ))}
                                        </select>
                                        <input
                                            type="number"
                                            aria-label="Season end day"
                                            min={1}
                                            max={31}
                                            value={seasonalRule.endDay ?? 31}
                                            onChange={(e) =>
                                                onSetSeasonalRule({
                                                    ...seasonalRule,
                                                    endDay: Math.max(
                                                        1,
                                                        Math.min(31, Number(e.target.value) || 1),
                                                    ),
                                                })
                                            }
                                            className="h-7 w-12 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-center font-mono text-[11px] text-[var(--text-primary)]"
                                        />
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Ambient / Timer Lighting for Non-Smart Lights (Patio String Lights, Christmas Lights, etc.) */}
                {onUpdateAmbientState && (
                    <div className="space-y-2.5 rounded-xl border border-yellow-500/30 bg-yellow-500/6 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-yellow-300">
                                <Sparkles className="h-3.5 w-3.5" />
                                Ambient / Timer Lighting
                            </span>
                            {effectiveAmbient && (
                                <Badge tone={ambientIsLit ? "ok" : "neutral"}>
                                    {ambientIsLit
                                        ? "Lit now"
                                        : describeAmbientSchedule(effectiveAmbient.config)}
                                </Badge>
                            )}
                        </div>
                        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                            Light up non-smart fixtures on a dusk timer or assign to an ambient group (like
                            Christmas or patio string lights).
                        </p>
                        <select
                            aria-label="Ambient or timer lighting assignment"
                            value={ambientModeValue}
                            onChange={(e) => handleAmbientModeChange(e.target.value)}
                            className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                            <option value="none">No ambient timer</option>
                            <option value="standalone">Custom timer (this 3D model only)</option>
                            {ambientState.groups.map((g) => (
                                <option key={g.id} value={`group:${g.id}`}>
                                    Group: {g.name} ({describeAmbientSchedule(g.config)})
                                </option>
                            ))}
                        </select>
                        {effectiveAmbient && (
                            <div className="border-t border-[var(--border-subtle)]/60 pt-2">
                                {effectiveAmbient.group && (
                                    <div className="mb-2 text-[10.5px] font-medium text-yellow-200/85">
                                        Editing shared group "{effectiveAmbient.group.name}"
                                    </div>
                                )}
                                <TwinAmbientConfigControls
                                    config={effectiveAmbient.config}
                                    onChange={handleAmbientConfigEdit}
                                />
                            </div>
                        )}
                    </div>
                )}

                {/* Hardware Identity Grid */}
                {(asset.manufacturer || asset.model_number || asset.serial_number || asset.install_date) && (
                    <div className="grid grid-cols-2 gap-2">
                        {asset.manufacturer && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Manufacturer
                                </div>
                                <div className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                                    {asset.manufacturer}
                                </div>
                            </div>
                        )}
                        {asset.model_number && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Model
                                </div>
                                <div className="mt-0.5 break-words font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                                    {asset.model_number}
                                </div>
                            </div>
                        )}
                        {asset.serial_number && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Serial
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11.5px] text-[var(--text-primary)]">
                                    {asset.serial_number}
                                </div>
                            </div>
                        )}
                        {asset.install_date && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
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
                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-left transition hover:border-[var(--accent)] disabled:cursor-default"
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
                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-left transition hover:border-[var(--accent)] disabled:cursor-default"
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

                {/* Parts & Maintenance from Service Pages */}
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
            </div>
        </aside>
    );
}
