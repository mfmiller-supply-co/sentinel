import { useMemo, useRef, useState } from "react";
import {
    Box,
    Cpu,
    Crosshair,
    HardDrive,
    Lightbulb,
    Link2,
    Loader2,
    Lock,
    MapPin,
    PackagePlus,
    RefreshCw,
    Router,
    Search,
    Server,
    Sparkles,
    Thermometer,
    Trash2,
    Upload,
    Video,
    Wifi,
    X,
} from "lucide-react";
import type { Resource } from "../../api/client";
import { Badge } from "../ui";
import { TwinAmbientGroupsTab } from "./TwinAmbientEditor";
import { EMPTY_AMBIENT_LIGHTING_STATE, type TwinAmbientLightingState } from "./twinAmbient";
import type { TwinAtmosphereState } from "./twinAtmosphere";
import {
    classifyNetworkRole,
    describeResourceLiveState,
    describeSeasonalRule,
    deviceAccentHex,
    extractSmartLightState,
    isCameraLikeResource,
    isLightResource,
    isSeasonalRuleActive,
    isWifiApResource,
    type TwinDevicePin,
    type TwinSeasonalRule,
} from "./twinDevices";
import {
    LIBRARY_CATEGORY_META,
    type TwinAssetSwap,
    type TwinLibraryCatalogItem,
    type TwinLibraryCategory,
    type TwinPlacedLibraryAsset,
} from "./twinLibrary";
import type { TwinEquipmentItem } from "./twinTypes";

type DevicesTab = "live" | "ambient" | "equipment" | "library";

function ResourceKindIcon({ resource }: { resource: Resource }) {
    const kind = String(resource.kind);
    if (kind === "camera" || kind === "doorbell" || kind === "floodlight") {
        return <Video className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />;
    }
    if (isWifiApResource(resource)) {
        return <Wifi className="h-3.5 w-3.5 shrink-0 text-[var(--status-info)]" />;
    }
    const netRole = classifyNetworkRole(resource);
    if (netRole === "gateway") return <Router className="h-3.5 w-3.5 shrink-0 text-[var(--chart-4)]" />;
    if (netRole === "switch") return <Server className="h-3.5 w-3.5 shrink-0 text-[var(--chart-4)]" />;
    if (isLightResource(resource)) {
        const lt = extractSmartLightState(resource);
        return (
            <Lightbulb
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: lt.isOn ? lt.colorHex : "var(--text-muted)" }}
            />
        );
    }
    if (kind === "thermostat" || kind === "climate") {
        return <Thermometer className="h-3.5 w-3.5 shrink-0 text-[var(--chart-3)]" />;
    }
    if (kind === "lock" || kind === "garage_door" || kind === "sensor") {
        return <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--chart-4)]" />;
    }
    return <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
}

function groupOrderForResource(resource: Resource): { order: number; label: string } {
    if (isCameraLikeResource(resource)) return { order: 0, label: "Cameras & Doorbells" };
    if (isWifiApResource(resource) || String(resource.kind) === "network_device") {
        return { order: 1, label: "Wi-Fi APs & Network" };
    }
    if (isLightResource(resource)) return { order: 2, label: "Smart Lights" };
    const k = String(resource.kind);
    if (k === "thermostat" || k === "climate") return { order: 3, label: "Climate" };
    if (k === "lock" || k === "garage_door" || k === "sensor") {
        return { order: 4, label: "Security & Sensors" };
    }
    if (k === "appliance") return { order: 5, label: "Appliances" };
    return { order: 6, label: "Other Smart Devices" };
}

export function TwinDevicesDrawer({
    resources,
    pinsByResourceId,
    equipment,
    seasonalRules = {},
    ambientState = EMPTY_AMBIENT_LIGHTING_STATE,
    atmosphere = null,
    showOffSeasonDecor = false,
    selectedPinResourceId,
    selectedAssetId,
    selectedPlacedAssetId = null,
    placingResourceId,
    placingLibraryAssetId = null,
    libraryCatalog = [],
    placedLibraryAssets = [],
    assetSwaps = {},
    nasConfigured = false,
    nasFolderPath = null,
    lastNasSyncSummary = null,
    uploadingGlb = false,
    syncingNas = false,
    fullscreen = false,
    onToggleShowOffSeason,
    onUpdateAmbientState,
    onSelectPin,
    onStartPlacement,
    onStartLibraryPlacement,
    onSelectPlacedAsset,
    onUploadLibraryGlb,
    onDeleteLibraryAsset,
    onSaveNasFolder,
    onSyncNasLibrary,
    onSelectEquipment,
    onClose,
}: {
    resources: ReadonlyArray<Resource>;
    pinsByResourceId: ReadonlyMap<string, TwinDevicePin>;
    equipment: ReadonlyArray<TwinEquipmentItem>;
    seasonalRules?: Readonly<Record<string, TwinSeasonalRule>>;
    ambientState?: TwinAmbientLightingState;
    atmosphere?: TwinAtmosphereState | null;
    showOffSeasonDecor?: boolean;
    selectedPinResourceId: string | null;
    selectedAssetId: string | null;
    selectedPlacedAssetId?: string | null;
    placingResourceId: string | null;
    placingLibraryAssetId?: string | null;
    libraryCatalog?: ReadonlyArray<TwinLibraryCatalogItem>;
    placedLibraryAssets?: ReadonlyArray<TwinPlacedLibraryAsset>;
    assetSwaps?: Readonly<Record<string, TwinAssetSwap>>;
    nasConfigured?: boolean;
    nasFolderPath?: string | null;
    lastNasSyncSummary?: string | null;
    uploadingGlb?: boolean;
    syncingNas?: boolean;
    fullscreen?: boolean;
    onToggleShowOffSeason?: () => void;
    onUpdateAmbientState?: (next: TwinAmbientLightingState) => void;
    onSelectPin: (resourceId: string) => void;
    onStartPlacement: (resourceId: string) => void;
    onStartLibraryPlacement?: (libraryAssetId: string) => void;
    onSelectPlacedAsset?: (placedId: string) => void;
    onUploadLibraryGlb?: (file: File, name: string, category: TwinLibraryCategory) => void;
    onDeleteLibraryAsset?: (libraryAssetId: string) => void;
    onSaveNasFolder?: (folderPath: string) => void;
    onSyncNasLibrary?: (folderPath?: string) => void;
    onSelectEquipment: (assetId: string) => void;
    onClose: () => void;
}) {
    const [tab, setTab] = useState<DevicesTab>("live");
    const [query, setQuery] = useState("");
    const [libCategory, setLibCategory] = useState<"all" | "scans" | TwinLibraryCategory>("all");
    const [uploadName, setUploadName] = useState("");
    const [uploadCategory, setUploadCategory] = useState<TwinLibraryCategory>("custom");
    const [nasFolderDraft, setNasFolderDraft] = useState<string | null>(null);
    const [showNasFolderEdit, setShowNasFolderEdit] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const q = query.trim().toLowerCase();

    const groupedResources = useMemo(() => {
        const filtered = resources.filter((r) => {
            if (!q) return true;
            return (
                r.name.toLowerCase().includes(q) ||
                String(r.kind).toLowerCase().includes(q) ||
                (r.manufacturer ?? "").toLowerCase().includes(q) ||
                (r.model ?? "").toLowerCase().includes(q)
            );
        });

        const buckets = new Map<string, { order: number; label: string; items: Resource[] }>();
        for (const r of filtered) {
            const g = groupOrderForResource(r);
            const existing = buckets.get(g.label);
            if (existing) existing.items.push(r);
            else buckets.set(g.label, { order: g.order, label: g.label, items: [r] });
        }

        return Array.from(buckets.values())
            .sort((a, b) => a.order - b.order)
            .map((b) => ({
                ...b,
                items: b.items.sort((a, bItem) => {
                    const aPinned = pinsByResourceId.has(a.id) ? 0 : 1;
                    const bPinned = pinsByResourceId.has(bItem.id) ? 0 : 1;
                    if (aPinned !== bPinned) return aPinned - bPinned;
                    return a.name.localeCompare(bItem.name);
                }),
            }));
    }, [resources, q, pinsByResourceId]);

    const filteredEquipment = useMemo(() => {
        return equipment
            .filter((eq) => {
                if (!q) return true;
                return (
                    eq.asset.name.toLowerCase().includes(q) ||
                    (eq.room_name ?? "").toLowerCase().includes(q) ||
                    (eq.asset.asset_category ?? "").toLowerCase().includes(q) ||
                    (eq.asset.manufacturer ?? "").toLowerCase().includes(q)
                );
            })
            .sort((a, b) => a.asset.name.localeCompare(b.asset.name));
    }, [equipment, q]);

    const filteredLibrary = useMemo(() => {
        return libraryCatalog.filter((item) => {
            if (libCategory === "scans" && item.source === "builtin") return false;
            if (libCategory !== "all" && libCategory !== "scans" && item.category !== libCategory) {
                return false;
            }
            if (!q) return true;
            return (
                item.name.toLowerCase().includes(q) ||
                item.summary.toLowerCase().includes(q) ||
                item.category.toLowerCase().includes(q) ||
                item.tags.some((t) => t.toLowerCase().includes(q))
            );
        });
    }, [libraryCatalog, libCategory, q]);

    const placedCount = pinsByResourceId.size;
    const ambientCount =
        ambientState.groups.length +
        Object.keys(ambientState.assetConfigById).filter((id) => !ambientState.assetGroupById[id]).length;
    const customGlbCount = libraryCatalog.filter((c) => c.source !== "builtin").length;
    const effectiveNasFolder = nasFolderDraft ?? nasFolderPath ?? "";

    return (
        <aside
            aria-label="3D House Devices"
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[62dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:left-4 md:max-h-none md:w-[316px] ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)]"
            }`}
        >
            {/* Mobile Sheet Handle */}
            <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
                <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
            </div>

            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80 px-3.5 py-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">Devices</h2>
                        {placedCount > 0 && <Badge tone="ok">{placedCount} mapped</Badge>}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        Link live devices to 3D models or place anywhere on the map
                    </p>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close devices panel"
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>

            {/* Tabs + Search */}
            <div className="shrink-0 space-y-2 border-b border-[var(--border-subtle)]/70 px-3 py-2.5">
                <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--bg-subtle)]/70 p-1">
                    <button
                        type="button"
                        onClick={() => setTab("live")}
                        className={`flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-[10.5px] font-semibold transition md:h-7 ${
                            tab === "live"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Video className="h-3 w-3 shrink-0" />
                        <span>Live</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab("library")}
                        className={`flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-[10.5px] font-semibold transition md:h-7 ${
                            tab === "library"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <PackagePlus className="h-3 w-3 shrink-0" />
                        <span>Library</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab("ambient")}
                        className={`flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-[10.5px] font-semibold transition md:h-7 ${
                            tab === "ambient"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Sparkles className="h-3 w-3 shrink-0" />
                        <span>Glow{ambientCount > 0 ? ` ${ambientCount}` : ""}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab("equipment")}
                        className={`flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-[10.5px] font-semibold transition md:h-7 ${
                            tab === "equipment"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Box className="h-3 w-3 shrink-0" />
                        <span>3D</span>
                    </button>
                </div>

                {tab !== "ambient" && (
                    <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                            type="search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder={
                                tab === "live"
                                    ? "Filter cameras & devices…"
                                    : tab === "library"
                                      ? "Search props, scans & NAS GLBs…"
                                      : "Filter 3D equipment…"
                            }
                            className="h-8 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 pr-2.5 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>
                )}
            </div>

            {/* List */}
            <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5">
                {tab === "library" ? (
                    <div className="space-y-3">
                        {/* NAS-Backed 3D Library Sync Bar */}
                        <div className="space-y-2 rounded-xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] p-2.5">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                    <HardDrive className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                                    <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                                        NAS 3D Library
                                    </span>
                                    {customGlbCount > 0 && (
                                        <span className="rounded-full bg-[var(--status-ok-bg)] px-1.5 font-mono text-[9.5px] font-bold text-[var(--status-ok)]">
                                            {customGlbCount} GLB
                                        </span>
                                    )}
                                </div>
                                {nasConfigured && onSyncNasLibrary && (
                                    <button
                                        type="button"
                                        disabled={syncingNas}
                                        onClick={() => onSyncNasLibrary(nasFolderDraft ?? undefined)}
                                        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] px-2 text-[10.5px] font-semibold text-[var(--status-ok)] transition hover:opacity-90 disabled:opacity-50"
                                    >
                                        {syncingNas ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                            <RefreshCw className="h-3 w-3" />
                                        )}
                                        <span>{syncingNas ? "Syncing…" : "Sync NAS"}</span>
                                    </button>
                                )}
                            </div>

                            {nasConfigured ? (
                                <div className="space-y-1.5">
                                    <div className="flex items-center justify-between gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                                        <span className="truncate font-mono">
                                            {nasFolderPath || "/3d-library"}
                                        </span>
                                        {onSaveNasFolder && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setNasFolderDraft(nasFolderPath ?? "");
                                                    setShowNasFolderEdit((v) => !v);
                                                }}
                                                className="shrink-0 cursor-pointer text-[10px] font-semibold text-[var(--status-ok)] hover:underline"
                                            >
                                                {showNasFolderEdit ? "Cancel" : "Change folder"}
                                            </button>
                                        )}
                                    </div>
                                    {showNasFolderEdit && onSaveNasFolder && (
                                        <div className="flex items-center gap-1">
                                            <input
                                                type="text"
                                                aria-label="NAS 3D library folder path"
                                                value={effectiveNasFolder}
                                                onChange={(e) => setNasFolderDraft(e.target.value)}
                                                placeholder="/sentinel-backups/3d-library"
                                                className="h-7 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[10.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    onSaveNasFolder(effectiveNasFolder);
                                                    setShowNasFolderEdit(false);
                                                }}
                                                className="h-7 shrink-0 cursor-pointer rounded-lg bg-[var(--status-ok)] px-2.5 text-[10.5px] font-semibold text-[var(--accent-fg)]"
                                            >
                                                Save
                                            </button>
                                        </div>
                                    )}
                                    {lastNasSyncSummary && (
                                        <p className="text-[10px] leading-snug text-[var(--status-ok)]">
                                            {lastNasSyncSummary}
                                        </p>
                                    )}
                                    <p className="text-[10px] leading-snug text-[var(--text-muted)]">
                                        Drop .glb scans in your NAS folder or upload below — assets sync both
                                        ways.
                                    </p>
                                </div>
                            ) : (
                                <p className="text-[10.5px] leading-snug text-[var(--text-muted)]">
                                    Connect a Synology, WebDAV, or mounted NAS in System → Backup to mirror
                                    and import .glb scans automatically.
                                </p>
                            )}
                        </div>

                        {/* Upload .GLB Scan / Asset */}
                        {onUploadLibraryGlb && (
                            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/40 p-2.5">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Add .GLB Asset
                                    </span>
                                    <span className="text-[10px] text-[var(--text-muted)]">
                                        {nasConfigured ? "Auto-mirrors to NAS" : "Stored in Sentinel"}
                                    </span>
                                </div>
                                <div className="flex gap-1.5">
                                    <input
                                        type="text"
                                        aria-label="New 3D asset name"
                                        value={uploadName}
                                        onChange={(e) => setUploadName(e.target.value)}
                                        placeholder="Name (optional)"
                                        className="h-7 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                    />
                                    <select
                                        aria-label="New 3D asset category"
                                        value={uploadCategory}
                                        onChange={(e) =>
                                            setUploadCategory(e.target.value as TwinLibraryCategory)
                                        }
                                        className="h-7 cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                    >
                                        {(Object.keys(LIBRARY_CATEGORY_META) as TwinLibraryCategory[]).map(
                                            (cat) => (
                                                <option key={cat} value={cat}>
                                                    {LIBRARY_CATEGORY_META[cat].shortLabel}
                                                </option>
                                            ),
                                        )}
                                    </select>
                                </div>
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept=".glb,model/gltf-binary"
                                    className="hidden"
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (!file) return;
                                        const inferredName =
                                            uploadName.trim() ||
                                            file.name
                                                .replace(/\.glb$/i, "")
                                                .replace(/[_-]+/g, " ")
                                                .trim();
                                        onUploadLibraryGlb(file, inferredName, uploadCategory);
                                        setUploadName("");
                                        e.target.value = "";
                                    }}
                                />
                                <button
                                    type="button"
                                    disabled={uploadingGlb}
                                    onClick={() => fileInputRef.current?.click()}
                                    className="flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--accent)]/60 bg-[var(--accent-soft)]/35 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]/60 disabled:opacity-50"
                                >
                                    {uploadingGlb ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <Upload className="h-3.5 w-3.5" />
                                    )}
                                    <span>{uploadingGlb ? "Uploading .glb…" : "Upload .glb Model"}</span>
                                </button>
                            </div>
                        )}

                        {/* Category Filter Chips */}
                        <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5">
                            {(
                                [
                                    { id: "all", label: "All" },
                                    { id: "scans", label: `Scans (${customGlbCount})` },
                                    { id: "seasonal", label: "Seasonal" },
                                    { id: "yard", label: "Yard" },
                                    { id: "furniture", label: "Furniture" },
                                    { id: "lighting", label: "Lighting" },
                                ] as const
                            ).map((chip) => (
                                <button
                                    key={chip.id}
                                    type="button"
                                    onClick={() => setLibCategory(chip.id)}
                                    className={`h-6 shrink-0 cursor-pointer rounded-full px-2.5 text-[10.5px] font-semibold transition ${
                                        libCategory === chip.id
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {chip.label}
                                </button>
                            ))}
                        </div>

                        {/* Placed Props on House */}
                        {placedLibraryAssets.length > 0 && (
                            <div className="space-y-1">
                                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Placed on House ({placedLibraryAssets.length})
                                </div>
                                {placedLibraryAssets.map((p) => {
                                    const active = selectedPlacedAssetId === p.id;
                                    return (
                                        <button
                                            key={p.id}
                                            type="button"
                                            onClick={() => onSelectPlacedAsset?.(p.id)}
                                            className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/70"
                                                    : "border-transparent bg-[var(--bg-subtle)]/40 hover:border-[var(--border-subtle)]"
                                            }`}
                                        >
                                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                {p.name}
                                            </span>
                                            <Crosshair className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* Catalog Items */}
                        <div className="space-y-1">
                            <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Catalog ({filteredLibrary.length}) · Tap Place or Swap in Inspector
                            </div>
                            {filteredLibrary.length === 0 ? (
                                <div className="px-3 py-6 text-center text-xs text-[var(--text-muted)]">
                                    No library models match this filter.
                                </div>
                            ) : (
                                filteredLibrary.map((item) => {
                                    const isPlacing = placingLibraryAssetId === item.id;
                                    const isCustom = item.source !== "builtin";
                                    return (
                                        <div
                                            key={item.id}
                                            className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 transition ${
                                                isPlacing
                                                    ? "border-emerald-400/70 bg-emerald-500/10"
                                                    : "border-transparent bg-[var(--bg-subtle)]/40 hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]/70"
                                            }`}
                                        >
                                            <div className="flex min-w-0 flex-1 items-center gap-2">
                                                <span
                                                    aria-hidden="true"
                                                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10"
                                                    style={{
                                                        backgroundColor: `color-mix(in srgb, ${item.accentHex} 14%, transparent)`,
                                                    }}
                                                >
                                                    <Box
                                                        className="h-3.5 w-3.5"
                                                        style={{ color: item.accentHex }}
                                                    />
                                                </span>
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                            {item.name}
                                                        </span>
                                                        {isCustom && (
                                                            <span className="shrink-0 rounded-full bg-[var(--status-ok-bg)] px-1.5 text-[9px] font-bold text-[var(--status-ok)]">
                                                                {item.source === "ios_scan"
                                                                    ? "SCAN"
                                                                    : item.source === "nas_sync"
                                                                      ? "NAS"
                                                                      : "GLB"}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="truncate text-[10px] text-[var(--text-muted)]">
                                                        {item.summary}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex shrink-0 items-center gap-1">
                                                {isCustom && onDeleteLibraryAsset && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onDeleteLibraryAsset(item.id)}
                                                        title="Delete uploaded model"
                                                        aria-label={`Delete ${item.name}`}
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                                    >
                                                        <Trash2 className="h-3 w-3" />
                                                    </button>
                                                )}
                                                {onStartLibraryPlacement && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onStartLibraryPlacement(item.id)}
                                                        className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[10.5px] font-semibold transition ${
                                                            isPlacing
                                                                ? "border-[var(--status-ok)] bg-[var(--status-ok)] text-[var(--accent-fg)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface-solid)]/80 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                                        }`}
                                                    >
                                                        <MapPin className="h-3 w-3" />
                                                        <span>{isPlacing ? "Tap 3D…" : "Place"}</span>
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                ) : tab === "ambient" && onUpdateAmbientState ? (
                    <TwinAmbientGroupsTab
                        ambientState={ambientState}
                        equipment={equipment}
                        atmosphere={atmosphere}
                        onUpdateAmbientState={onUpdateAmbientState}
                        onSelectEquipment={onSelectEquipment}
                    />
                ) : tab === "live" ? (
                    groupedResources.length === 0 ? (
                        <div className="px-3 py-8 text-center text-xs text-[var(--text-muted)]">
                            {resources.length === 0
                                ? "No smart-home devices connected yet."
                                : "No live devices match your search."}
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {groupedResources.map((group) => (
                                <div key={group.label} className="space-y-1">
                                    <div className="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        {group.label} ({group.items.length})
                                    </div>
                                    {group.items.map((res) => {
                                        const pin = pinsByResourceId.get(res.id);
                                        const selected = selectedPinResourceId === res.id;
                                        const placing = placingResourceId === res.id;
                                        const accent = deviceAccentHex(res);
                                        return (
                                            <div
                                                key={res.id}
                                                className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 transition ${
                                                    selected
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/70"
                                                        : placing
                                                          ? "border-emerald-400/70 bg-emerald-500/10"
                                                          : "border-transparent bg-[var(--bg-subtle)]/40 hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]/70"
                                                }`}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        if (pin) onSelectPin(res.id);
                                                        else onStartPlacement(res.id);
                                                    }}
                                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                                >
                                                    <ResourceKindIcon resource={res} />
                                                    <div className="min-w-0 flex-1">
                                                        <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                            {res.name}
                                                        </div>
                                                        <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                                                            <span
                                                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                                                style={{ backgroundColor: accent }}
                                                            />
                                                            <span className="truncate">
                                                                {describeResourceLiveState(res)}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </button>

                                                {pin ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => onSelectPin(res.id)}
                                                        title={
                                                            pin.linkedAssetId
                                                                ? "Linked to a 3D model — click to focus & inspect"
                                                                : "Focus & inspect on 3D map"
                                                        }
                                                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] px-2 text-[10.5px] font-semibold text-[var(--status-ok)] transition hover:opacity-90"
                                                    >
                                                        {pin.linkedAssetId ? (
                                                            <Link2 className="h-3 w-3" />
                                                        ) : (
                                                            <Crosshair className="h-3 w-3" />
                                                        )}
                                                        <span>{pin.linkedAssetId ? "3D" : "View"}</span>
                                                    </button>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => onStartPlacement(res.id)}
                                                        title="Tap any 3D model to link, or tap any surface to place"
                                                        className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[10.5px] font-semibold transition ${
                                                            placing
                                                                ? "border-[var(--status-ok)] bg-[var(--status-ok)] text-[var(--accent-fg)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface-solid)]/80 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                                        }`}
                                                    >
                                                        <MapPin className="h-3 w-3" />
                                                        <span>{placing ? "Tap 3D…" : "Link"}</span>
                                                    </button>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            ))}
                        </div>
                    )
                ) : filteredEquipment.length === 0 ? (
                    <div className="px-3 py-8 text-center text-xs text-[var(--text-muted)]">
                        No 3D equipment matches your search.
                    </div>
                ) : (
                    <div className="space-y-1">
                        {Object.keys(seasonalRules).length > 0 && onToggleShowOffSeason && (
                            <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-[var(--status-warn)]/25 bg-[var(--status-warn-bg)] px-2.5 py-1.5 text-[11px]">
                                <span className="font-medium text-[var(--status-warn)]">
                                    {Object.keys(seasonalRules).length} seasonal decor tagged
                                </span>
                                <button
                                    type="button"
                                    onClick={onToggleShowOffSeason}
                                    className={`cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                        showOffSeasonDecor
                                            ? "bg-[var(--status-warn)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-canvas)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {showOffSeasonDecor ? "Showing all" : "Preview off-season"}
                                </button>
                            </div>
                        )}
                        {filteredEquipment.map((eq) => {
                            const selected = selectedAssetId === eq.asset.id;
                            const rule = seasonalRules[eq.asset.id];
                            const offSeason = rule ? !isSeasonalRuleActive(rule) : false;
                            const isSwapped = Boolean(assetSwaps[eq.asset.id]);
                            return (
                                <button
                                    key={eq.asset.id}
                                    type="button"
                                    onClick={() => onSelectEquipment(eq.asset.id)}
                                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                                        selected
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)]/70"
                                            : "border-transparent bg-[var(--bg-subtle)]/40 hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]/70"
                                    }`}
                                >
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5">
                                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                {eq.asset.name}
                                            </span>
                                            {isSwapped && (
                                                <span className="shrink-0 rounded-full bg-[var(--status-info-bg)] px-1.5 text-[9.5px] font-semibold text-[var(--status-info)]">
                                                    Swapped
                                                </span>
                                            )}
                                            {rule && (
                                                <span
                                                    className={`shrink-0 rounded-full px-1.5 py-0.2 text-[9.5px] font-semibold ${
                                                        offSeason
                                                            ? "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                            : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                    }`}
                                                >
                                                    {offSeason ? "Off-season" : describeSeasonalRule(rule)}
                                                </span>
                                            )}
                                        </div>
                                        <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                            {eq.room_name ?? "House"}
                                            {eq.asset.asset_category
                                                ? ` · ${eq.asset.asset_category.replaceAll("_", " ")}`
                                                : ""}
                                        </div>
                                    </div>
                                    <Crosshair className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>
        </aside>
    );
}
