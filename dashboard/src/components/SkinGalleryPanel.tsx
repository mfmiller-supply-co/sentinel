import { useState, type ChangeEvent } from "react";
import {
    Check,
    Code2,
    Copy,
    Download,
    Globe,
    Layers,
    Layout,
    Loader2,
    Plus,
    Sparkles,
    Trash2,
    Upload,
} from "lucide-react";
import { api } from "../api/client";
import {
    decodeSkinShareInput,
    encodeSkinShareCode,
    normalizeSkinDefinition,
    type SentinelSkinDefinition,
    type SkinContentWidth,
    type SkinHeaderStyle,
    type SkinPattern,
    type SkinShellLayout,
    type SkinSurfaceStyle,
} from "../skins/skins";
import { useTheme } from "../theme/useTheme";
import { Badge, Button, ModalDialog, Section } from "./ui";
import { toast } from "../store/toastStore";

const SHELL_OPTIONS: Array<{ id: SkinShellLayout; label: string; hint: string }> = [
    { id: "sidebar", label: "Left Sidebar", hint: "Classic rail on the left" },
    { id: "sidebar-right", label: "Right Cockpit", hint: "Navigation docked right" },
    { id: "topbar", label: "Top Command Bar", hint: "Horizontal full-width nav" },
    { id: "dock-bottom", label: "Floating Dock", hint: "Sidebar-free bottom dock" },
    { id: "compact-strip", label: "Winamp Studio Rack", hint: "LCD marquee + strip + dock" },
];

const HEADER_OPTIONS: Array<{ id: SkinHeaderStyle; label: string }> = [
    { id: "floating-pill", label: "Floating Pill" },
    { id: "full-bar", label: "Full Titlebar" },
    { id: "lcd-marquee", label: "LCD Marquee" },
    { id: "minimal", label: "Minimal" },
];

const SURFACE_OPTIONS: Array<{ id: SkinSurfaceStyle; label: string; hint: string }> = [
    { id: "glass", label: "Frosted Glass", hint: "Translucent blur" },
    { id: "bevel", label: "3D Hardware Bevel", hint: "Winamp 90s chrome" },
    { id: "brutalist", label: "Field Instrument", hint: "2px ink + hard shadow" },
    { id: "flat-paper", label: "Editorial Matte", hint: "Flat hairline cards" },
    { id: "neon-crt", label: "Cyberdeck CRT", hint: "Phosphor glow edge" },
];

const PATTERN_OPTIONS: Array<{ id: SkinPattern; label: string }> = [
    { id: "dot-matrix", label: "Vector Dot Matrix" },
    { id: "grid", label: "Precision Grid" },
    { id: "blueprint", label: "Blueprint Grid" },
    { id: "scanlines", label: "CRT Scanlines" },
    { id: "aura", label: "Soft Aura" },
    { id: "none", label: "Solid Canvas" },
];

const WIDTH_OPTIONS: Array<{ id: SkinContentWidth; label: string }> = [
    { id: "compact", label: "Focused (1080px)" },
    { id: "wide", label: "Wide (1560px)" },
    { id: "full", label: "Full Bleed (100%)" },
];

const DEFAULT_COMMUNITY_CATALOG_URL =
    "https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/skins/index.json";

function SkinLayoutWireframe({
    skin,
    fallbackBg,
    fallbackSurface,
    fallbackAccent,
}: {
    skin: SentinelSkinDefinition;
    fallbackBg: string;
    fallbackSurface: string;
    fallbackAccent: string;
}) {
    const bg = skin.palette?.bgCanvas ?? fallbackBg;
    const surface = skin.palette?.bgSurface ?? fallbackSurface;
    const accent = skin.palette?.accent ?? fallbackAccent;
    const border = skin.palette?.borderStrong ?? "rgba(255,255,255,0.18)";
    const { shell, header, surface: surfStyle } = skin.layout;

    const cardRadius =
        surfStyle === "bevel" || surfStyle === "neon-crt" ? "2px" : surfStyle === "brutalist" ? "4px" : "7px";

    return (
        <div
            className="relative flex h-24 w-full flex-col overflow-hidden rounded-xl border p-1.5"
            style={{
                backgroundColor: bg,
                borderColor: border,
                boxShadow:
                    surfStyle === "brutalist"
                        ? `2px 2px 0 ${border}`
                        : surfStyle === "bevel"
                          ? "inset 1px 1px 0 rgba(255,255,255,0.22), inset -1px -1px 0 rgba(0,0,0,0.6)"
                          : undefined,
            }}
        >
            {(header === "lcd-marquee" || skin.layout.showTicker) && (
                <div
                    className="mb-1 flex h-2.5 w-full items-center justify-between px-1.5 font-mono text-[6px]"
                    style={{ backgroundColor: "var(--bg-terminal)", color: accent }}
                >
                    <span>SENTINEL // LCD</span>
                    <span>12:00</span>
                </div>
            )}
            {(shell === "topbar" || shell === "compact-strip") && (
                <div
                    className="mb-1 flex h-3 w-full items-center gap-1 px-1"
                    style={{ backgroundColor: surface, borderRadius: cardRadius }}
                >
                    <span className="h-1.5 w-3 rounded-xs" style={{ backgroundColor: accent }} />
                    <span className="h-1 w-4 rounded-xs opacity-45" style={{ backgroundColor: border }} />
                    <span className="h-1 w-4 rounded-xs opacity-45" style={{ backgroundColor: border }} />
                    <span className="ml-auto h-1.5 w-1.5 rounded-full" style={{ backgroundColor: accent }} />
                </div>
            )}
            <div
                className={`flex min-h-0 flex-1 gap-1.5 ${
                    shell === "sidebar-right" ? "flex-row-reverse" : ""
                }`}
            >
                {(shell === "sidebar" || shell === "sidebar-right") && (
                    <div
                        className="flex w-8 shrink-0 flex-col gap-1 p-1"
                        style={{
                            backgroundColor: surface,
                            borderRadius: cardRadius,
                            border: `1px solid ${border}`,
                        }}
                    >
                        <span className="h-1.5 w-full rounded-xs" style={{ backgroundColor: accent }} />
                        <span
                            className="h-1 w-4/5 rounded-xs opacity-45"
                            style={{ backgroundColor: border }}
                        />
                        <span
                            className="h-1 w-3/4 rounded-xs opacity-35"
                            style={{ backgroundColor: border }}
                        />
                    </div>
                )}
                <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                    <div
                        className="col-span-2 p-1"
                        style={{
                            backgroundColor: surface,
                            borderRadius: cardRadius,
                            border: `1px solid ${border}`,
                        }}
                    >
                        <div className="h-1.5 w-8 rounded-xs" style={{ backgroundColor: accent }} />
                        <div
                            className="mt-1.5 h-1 w-full rounded-xs opacity-35"
                            style={{ backgroundColor: border }}
                        />
                        <div
                            className="mt-1 h-1 w-2/3 rounded-xs opacity-25"
                            style={{ backgroundColor: border }}
                        />
                    </div>
                    <div
                        className="p-1"
                        style={{
                            backgroundColor: surface,
                            borderRadius: cardRadius,
                            border: `1px solid ${border}`,
                        }}
                    >
                        <div
                            className="mx-auto mt-1 h-4 w-4 rounded-full border-2"
                            style={{ borderColor: accent }}
                        />
                    </div>
                </div>
            </div>
            {(shell === "dock-bottom" || shell === "compact-strip") && (
                <div className="mt-1 flex justify-center">
                    <div
                        className="flex items-center gap-1 px-2 py-0.5"
                        style={{
                            backgroundColor: surface,
                            borderRadius: surfStyle === "bevel" ? "2px" : "999px",
                            border: `1px solid ${border}`,
                        }}
                    >
                        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: accent }} />
                        <span
                            className="h-1.5 w-1.5 rounded-full opacity-45"
                            style={{ backgroundColor: border }}
                        />
                        <span
                            className="h-1.5 w-1.5 rounded-full opacity-45"
                            style={{ backgroundColor: border }}
                        />
                        <span
                            className="h-1.5 w-1.5 rounded-full opacity-45"
                            style={{ backgroundColor: border }}
                        />
                    </div>
                </div>
            )}
        </div>
    );
}

export function SkinGalleryPanel() {
    const {
        appearance,
        activeTheme,
        allSkins,
        activeSkin,
        selectSkin,
        updateAppearance,
        saveCustomSkin,
        deleteCustomSkin,
    } = useTheme();

    // Studio modal state
    const [studioOpen, setStudioOpen] = useState(false);
    const [draft, setDraft] = useState<SentinelSkinDefinition>(() => ({
        ...activeSkin,
        id: `custom-${Date.now().toString(36)}`,
        name: "My Custom Skin",
        author: "Household",
        version: "1.0.0",
        builtin: false,
    }));
    const [includePalette, setIncludePalette] = useState(false);
    const [savingSkin, setSavingSkin] = useState(false);
    const [studioError, setStudioError] = useState<string | null>(null);

    // Community import modal state
    const [importOpen, setImportOpen] = useState(false);
    const [importText, setImportText] = useState("");
    const [remoteUrl, setRemoteUrl] = useState("");
    const [fetchingUrl, setFetchingUrl] = useState(false);
    const [remoteCatalog, setRemoteCatalog] = useState<SentinelSkinDefinition[]>([]);
    const [importError, setImportError] = useState<string | null>(null);

    const openStudioFrom = (source: SentinelSkinDefinition, asNew: boolean) => {
        setDraft({
            schema_version: 1,
            id: asNew ? `skin-${Date.now().toString(36)}` : source.id,
            name: asNew ? `${source.name} Remix` : source.name,
            author: asNew ? "Household" : source.author,
            version: source.version || "1.0.0",
            description: source.description,
            tags: source.tags ? [...source.tags] : [],
            builtin: false,
            baseMode: source.baseMode ?? activeTheme.mode,
            layout: { ...source.layout },
            palette: source.palette ? { ...source.palette } : { ...activeTheme.palette },
            customCss: source.customCss ?? "",
        });
        setIncludePalette(Boolean(source.palette));
        setStudioError(null);
        setStudioOpen(true);
    };

    const handleSaveStudio = async () => {
        const cleanId = draft.id
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "");
        if (!cleanId) {
            setStudioError("Skin ID must contain letters or numbers.");
            return;
        }
        if (!draft.name.trim()) {
            setStudioError("Please give your skin a name.");
            return;
        }
        setSavingSkin(true);
        setStudioError(null);
        try {
            const toSave: SentinelSkinDefinition = {
                ...draft,
                id: cleanId,
                name: draft.name.trim(),
                author: draft.author.trim() || "Household",
                description: draft.description.trim() || "Custom Sentinel layout skin.",
                builtin: false,
                palette: includePalette ? (draft.palette ?? activeTheme.palette) : undefined,
                customCss: draft.customCss?.trim() ? draft.customCss : undefined,
            };
            const saved = await saveCustomSkin(toSave);
            selectSkin(saved.id, includePalette);
            setStudioOpen(false);
            toast.ok(`Saved and activated "${saved.name}"`);
        } catch (err) {
            setStudioError(err instanceof Error ? err.message : "Failed to save skin");
        } finally {
            setSavingSkin(false);
        }
    };

    const handleExportFile = (skin: SentinelSkinDefinition) => {
        const clean: SentinelSkinDefinition = {
            schema_version: 1,
            id: skin.id,
            name: skin.name,
            author: skin.author,
            version: skin.version,
            description: skin.description,
            tags: skin.tags,
            baseMode: skin.baseMode,
            layout: skin.layout,
            ...(skin.palette ? { palette: skin.palette } : {}),
            ...(skin.customCss ? { customCss: skin.customCss } : {}),
        };
        const blob = new Blob([JSON.stringify(clean, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${skin.id}.sentinel-skin.json`;
        a.click();
        URL.revokeObjectURL(url);
        toast.ok(`Exported ${skin.id}.sentinel-skin.json`);
    };

    const handleCopyShareCode = async (skin: SentinelSkinDefinition) => {
        try {
            await navigator.clipboard.writeText(encodeSkinShareCode(skin));
            toast.ok(`Copied share code for "${skin.name}"`);
        } catch {
            toast.err("Clipboard unavailable in this browser context");
        }
    };

    const handleImportPasted = async () => {
        setImportError(null);
        try {
            const parsed = decodeSkinShareInput(importText);
            const saved = await saveCustomSkin({ ...parsed, builtin: false });
            selectSkin(saved.id, Boolean(saved.palette));
            setImportText("");
            setImportOpen(false);
            toast.ok(`Installed skin "${saved.name}"`);
        } catch (err) {
            setImportError(err instanceof Error ? err.message : "Invalid skin JSON or share code");
        }
    };

    const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setImportError(null);
        try {
            const text = await file.text();
            const parsed = decodeSkinShareInput(text);
            const saved = await saveCustomSkin({ ...parsed, builtin: false });
            selectSkin(saved.id, Boolean(saved.palette));
            setImportOpen(false);
            toast.ok(`Installed skin "${saved.name}" from file`);
        } catch (err) {
            setImportError(err instanceof Error ? err.message : "Could not read skin file");
        } finally {
            e.target.value = "";
        }
    };

    const handleFetchUrl = async (targetUrl?: string) => {
        const url = (targetUrl ?? remoteUrl).trim();
        if (!url) return;
        setFetchingUrl(true);
        setImportError(null);
        setRemoteCatalog([]);
        try {
            const res = await api.importSkinFromUrl(url);
            if (res.kind === "directory") {
                const valid = res.skins
                    .map((s) => normalizeSkinDefinition(s))
                    .filter((s): s is SentinelSkinDefinition => s !== null);
                setRemoteCatalog(valid);
                if (valid.length === 0) {
                    setImportError("Catalog URL returned no valid Sentinel skins.");
                }
            } else {
                const normalized = normalizeSkinDefinition(res.skin);
                if (!normalized) {
                    throw new Error("Remote file was not a valid Sentinel skin.");
                }
                const saved = await saveCustomSkin({ ...normalized, builtin: false });
                selectSkin(saved.id, Boolean(saved.palette));
                setRemoteUrl("");
                setImportOpen(false);
                toast.ok(`Installed community skin "${saved.name}"`);
            }
        } catch (err) {
            setImportError(err instanceof Error ? err.message : "Failed to fetch skin URL");
        } finally {
            setFetchingUrl(false);
        }
    };

    return (
        <div className="space-y-6">
            <Section
                title="Full-Layout Skins"
                subtitle="Transform Sentinel's entire shell architecture — navigation dock, top command bar, right cockpit, Winamp-style 3D bevels, and recessed LCD telemetry. Mix with any color palette or create and share your own with zero code."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                                setImportError(null);
                                setRemoteCatalog([]);
                                setImportOpen(true);
                            }}
                        >
                            <Globe className="h-3.5 w-3.5" />
                            Install Community Skin
                        </Button>
                        <Button size="sm" variant="primary" onClick={() => openStudioFrom(activeSkin, true)}>
                            <Plus className="h-3.5 w-3.5" />
                            Create Skin
                        </Button>
                    </div>
                }
            >
                {activeSkin.palette && (
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3.5 py-2.5 text-xs">
                        <div className="flex items-center gap-2 text-[var(--text-secondary)]">
                            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                            <span>
                                <strong>{activeSkin.name}</strong> includes a signature color palette. You can
                                use its built-in colors or pair its layout with any palette from the Color
                                Palettes tab.
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={() =>
                                updateAppearance({
                                    use_skin_palette: appearance.use_skin_palette === false,
                                })
                            }
                            className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                                appearance.use_skin_palette !== false
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                            }`}
                        >
                            {appearance.use_skin_palette !== false
                                ? "Using Skin Palette"
                                : "Using Custom Palette"}
                        </button>
                    </div>
                )}

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {allSkins.map((skin) => {
                        const isActive = skin.id === activeSkin.id;
                        const isRemovable = !skin.builtin && skin.source !== "disk";
                        return (
                            <div
                                key={skin.id}
                                className={`sentinel-surface-card flex flex-col justify-between rounded-2xl border p-4 transition-all ${
                                    isActive
                                        ? "border-[var(--accent)] ring-1 ring-[var(--accent)]/40"
                                        : "border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
                                }`}
                            >
                                <div>
                                    <button
                                        type="button"
                                        onClick={() => selectSkin(skin.id)}
                                        className="block w-full cursor-pointer text-left"
                                    >
                                        <SkinLayoutWireframe
                                            skin={skin}
                                            fallbackBg={activeTheme.palette.bgCanvas}
                                            fallbackSurface={activeTheme.palette.bgSurface}
                                            fallbackAccent={activeTheme.palette.accent}
                                        />
                                    </button>
                                    <div className="mt-3 flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5">
                                                <h3 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                                                    {skin.name}
                                                </h3>
                                                {isActive && (
                                                    <span className="inline-flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)]">
                                                        <Check className="h-3 w-3" />
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                                by {skin.author} · v{skin.version}
                                            </p>
                                        </div>
                                        <Badge
                                            tone={
                                                skin.source === "disk"
                                                    ? "info"
                                                    : skin.builtin
                                                      ? "neutral"
                                                      : "ok"
                                            }
                                        >
                                            {skin.source === "disk"
                                                ? "Disk /skins"
                                                : skin.builtin
                                                  ? "Built-in"
                                                  : "Community"}
                                        </Badge>
                                    </div>
                                    <p className="mt-2 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                                        {skin.description}
                                    </p>
                                    <div className="mt-2.5 flex flex-wrap gap-1.5 text-[10.5px] font-mono text-[var(--text-muted)]">
                                        <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5">
                                            {skin.layout.shell}
                                        </span>
                                        <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5">
                                            {skin.layout.surface}
                                        </span>
                                        <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5">
                                            {skin.layout.header}
                                        </span>
                                    </div>
                                </div>

                                <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)]/70 pt-3">
                                    <Button
                                        size="sm"
                                        variant={isActive ? "secondary" : "primary"}
                                        onClick={() => selectSkin(skin.id)}
                                    >
                                        {isActive ? "Active" : "Apply Skin"}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => openStudioFrom(skin, Boolean(skin.builtin))}
                                        title={skin.builtin ? "Remix in Skin Studio" : "Edit in Skin Studio"}
                                    >
                                        <Layers className="h-3.5 w-3.5" />
                                        {skin.builtin ? "Remix" : "Edit"}
                                    </Button>
                                    <button
                                        type="button"
                                        onClick={() => void handleCopyShareCode(skin)}
                                        title="Copy shareable skin code"
                                        className="ml-auto flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <Copy className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleExportFile(skin)}
                                        title="Download .sentinel-skin.json"
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                        <Download className="h-3.5 w-3.5" />
                                    </button>
                                    {isRemovable && (
                                        <button
                                            type="button"
                                            onClick={() => void deleteCustomSkin(skin.id)}
                                            title="Uninstall skin"
                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </Section>

            {/* Zero-Code Skin Studio Modal */}
            <ModalDialog
                open={studioOpen}
                onOpenChange={setStudioOpen}
                title="Sentinel Skin Studio"
                description="Design a complete app layout and export a shareable .sentinel-skin.json bundle without touching code."
                size="lg"
            >
                <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="sm:col-span-2">
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Skin Name
                            </label>
                            <input
                                value={draft.name}
                                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                                placeholder="e.g. Midnight Cassette"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Author
                            </label>
                            <input
                                value={draft.author}
                                onChange={(e) => setDraft((d) => ({ ...d, author: e.target.value }))}
                                placeholder="Your name or handle"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Skin ID (slug)
                            </label>
                            <input
                                value={draft.id}
                                onChange={(e) => setDraft((d) => ({ ...d, id: e.target.value }))}
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                            />
                        </div>
                        <div className="sm:col-span-2">
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Description
                            </label>
                            <input
                                value={draft.description}
                                onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Layout className="h-3.5 w-3.5" />
                            App Shell Topology
                        </label>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                            {SHELL_OPTIONS.map((opt) => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() =>
                                        setDraft((d) => ({
                                            ...d,
                                            layout: { ...d.layout, shell: opt.id },
                                        }))
                                    }
                                    className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                                        draft.layout.shell === opt.id
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                    }`}
                                >
                                    <div className="text-xs font-semibold">{opt.label}</div>
                                    <div className="mt-0.5 text-[10.5px] opacity-80">{opt.hint}</div>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div>
                            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                                Surface Material
                            </label>
                            <select
                                value={draft.layout.surface}
                                onChange={(e) =>
                                    setDraft((d) => ({
                                        ...d,
                                        layout: {
                                            ...d.layout,
                                            surface: e.target.value as SkinSurfaceStyle,
                                        },
                                    }))
                                }
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                            >
                                {SURFACE_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>
                                        {opt.label} — {opt.hint}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                                Header / Chrome
                            </label>
                            <select
                                value={draft.layout.header}
                                onChange={(e) =>
                                    setDraft((d) => ({
                                        ...d,
                                        layout: {
                                            ...d.layout,
                                            header: e.target.value as SkinHeaderStyle,
                                            showTicker: e.target.value === "lcd-marquee",
                                        },
                                    }))
                                }
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                            >
                                {HEADER_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>
                                        {opt.label}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                                Backdrop Pattern
                            </label>
                            <select
                                value={draft.layout.pattern}
                                onChange={(e) =>
                                    setDraft((d) => ({
                                        ...d,
                                        layout: {
                                            ...d.layout,
                                            pattern: e.target.value as SkinPattern,
                                        },
                                    }))
                                }
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
                            >
                                {PATTERN_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>
                                        {opt.label}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                                Content Width
                            </label>
                            <div className="grid grid-cols-3 gap-1.5">
                                {WIDTH_OPTIONS.map((opt) => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() =>
                                            setDraft((d) => ({
                                                ...d,
                                                layout: { ...d.layout, contentWidth: opt.id },
                                            }))
                                        }
                                        className={`cursor-pointer rounded-lg border px-2 py-2 text-xs font-medium ${
                                            draft.layout.contentWidth === opt.id
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="flex items-end">
                            <label className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3.5 py-2.5 text-xs">
                                <span className="font-medium text-[var(--text-primary)]">
                                    Bundle current color palette ({activeTheme.name})
                                </span>
                                <input
                                    type="checkbox"
                                    checked={includePalette}
                                    onChange={(e) => {
                                        setIncludePalette(e.target.checked);
                                        if (e.target.checked && !draft.palette) {
                                            setDraft((d) => ({
                                                ...d,
                                                baseMode: activeTheme.mode,
                                                palette: { ...activeTheme.palette },
                                            }));
                                        }
                                    }}
                                    className="h-4 w-4 accent-[var(--accent)]"
                                />
                            </label>
                        </div>
                    </div>

                    <div>
                        <label className="mb-1 flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                            <span className="inline-flex items-center gap-1.5">
                                <Code2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                                Sandboxed Custom CSS (Optional)
                            </span>
                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                Slots: [data-skin-slot=&quot;sidebar|topbar|dock|lcd|main&quot;]
                            </span>
                        </label>
                        <textarea
                            rows={5}
                            value={draft.customCss ?? ""}
                            onChange={(e) => setDraft((d) => ({ ...d, customCss: e.target.value }))}
                            placeholder={`/* Example: customize dock or cards */\n[data-skin-slot="dock"] {\n  border-width: 2px;\n}`}
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-xs text-[var(--text-primary)]"
                        />
                    </div>

                    {studioError && (
                        <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                            {studioError}
                        </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
                        <Button variant="ghost" onClick={() => setStudioOpen(false)}>
                            Cancel
                        </Button>
                        <Button variant="secondary" onClick={() => handleExportFile(draft)}>
                            <Download className="h-3.5 w-3.5" />
                            Download JSON
                        </Button>
                        <Button
                            variant="primary"
                            disabled={savingSkin}
                            onClick={() => void handleSaveStudio()}
                        >
                            {savingSkin ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                            Save & Activate Skin
                        </Button>
                    </div>
                </div>
            </ModalDialog>

            {/* Community Skin Installer Modal */}
            <ModalDialog
                open={importOpen}
                onOpenChange={setImportOpen}
                title="Install Community Skin"
                description="Load any layout skin from a URL, community catalog, .sentinel-skin.json file, or share code — no git push or server rebuild required."
                size="lg"
            >
                <div className="space-y-4">
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                                1. Install from HTTPS URL or Community Catalog
                            </span>
                            <button
                                type="button"
                                disabled={fetchingUrl}
                                onClick={() => {
                                    setRemoteUrl(DEFAULT_COMMUNITY_CATALOG_URL);
                                    void handleFetchUrl(DEFAULT_COMMUNITY_CATALOG_URL);
                                }}
                                className="cursor-pointer text-xs font-semibold text-[var(--accent)] hover:underline"
                            >
                                Load Sentinel Community Catalog →
                            </button>
                        </div>
                        <div className="mt-2 flex gap-2">
                            <input
                                type="url"
                                value={remoteUrl}
                                onChange={(e) => setRemoteUrl(e.target.value)}
                                placeholder="https://raw.githubusercontent.com/.../my-skin.sentinel-skin.json"
                                className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
                            />
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={fetchingUrl || !remoteUrl.trim()}
                                onClick={() => void handleFetchUrl()}
                            >
                                {fetchingUrl ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <Globe className="h-3.5 w-3.5" />
                                )}
                                Fetch
                            </Button>
                        </div>

                        {remoteCatalog.length > 0 && (
                            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                {remoteCatalog.map((skin) => (
                                    <div
                                        key={skin.id}
                                        className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
                                    >
                                        <div>
                                            <div className="text-sm font-semibold text-[var(--text-primary)]">
                                                {skin.name}
                                            </div>
                                            <div className="text-[11px] text-[var(--text-muted)]">
                                                by {skin.author} · {skin.layout.shell} · {skin.layout.surface}
                                            </div>
                                            <p className="mt-1 text-xs text-[var(--text-secondary)]">
                                                {skin.description}
                                            </p>
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="primary"
                                            className="mt-2.5 self-start"
                                            onClick={async () => {
                                                const saved = await saveCustomSkin({
                                                    ...skin,
                                                    builtin: false,
                                                });
                                                selectSkin(saved.id, Boolean(saved.palette));
                                                setImportOpen(false);
                                                toast.ok(`Installed "${saved.name}"`);
                                            }}
                                        >
                                            Install & Apply
                                        </Button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                                2. Upload `.sentinel-skin.json` or Paste Share Code
                            </span>
                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                                <Upload className="h-3.5 w-3.5" />
                                Choose File
                                <input
                                    type="file"
                                    accept=".json,application/json"
                                    onChange={(e) => void handleImportFile(e)}
                                    className="hidden"
                                />
                            </label>
                        </div>
                        <textarea
                            rows={4}
                            value={importText}
                            onChange={(e) => setImportText(e.target.value)}
                            placeholder="Paste a sentinel-skin:v1:... share code or raw .sentinel-skin.json here…"
                            className="mt-2 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-xs text-[var(--text-primary)]"
                        />
                        <div className="mt-2 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[var(--text-muted)]">
                                Tip: You can also drop `.json` skins into <code>&lt;data_dir&gt;/skins/</code>{" "}
                                on your server.
                            </span>
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={!importText.trim()}
                                onClick={() => void handleImportPasted()}
                            >
                                Install from Text
                            </Button>
                        </div>
                    </div>

                    {importError && (
                        <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                            {importError}
                        </div>
                    )}
                </div>
            </ModalDialog>
        </div>
    );
}
