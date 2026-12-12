import { useDeferredValue, useState } from "react";
import {
    Check,
    Copy,
    Download,
    Layout,
    Palette,
    Plus,
    Search,
    Sparkles,
    Star,
    Trash2,
    Upload,
} from "lucide-react";
import type { CustomThemeRecord } from "../api/client";
import { SkinGalleryPanel } from "../components/SkinGalleryPanel";
import { Badge, Button, ModalDialog, PageHeader, Section } from "../components/ui";
import {
    FONT_STACKS,
    MONO_STACKS,
    evaluateThemeContrast,
    type BackgroundPattern,
    type DensitySetting,
    type IconSizeScale,
    type RadiusScale,
    type ShadowStrength,
    type ThemeDefinition,
    type ThemePaletteCore,
} from "../theme/themes";
import { useTheme } from "../theme/useTheme";

const PALETTE_FIELDS: Array<{ key: keyof ThemePaletteCore; label: string }> = [
    { key: "bgCanvas", label: "Canvas" },
    { key: "bgSurface", label: "Surface" },
    { key: "bgSubtle", label: "Subtle Surface" },
    { key: "bgElevated", label: "Elevated" },
    { key: "bgHover", label: "Hover Fill" },
    { key: "borderSubtle", label: "Subtle Border" },
    { key: "borderStrong", label: "Strong Border" },
    { key: "textPrimary", label: "Primary Text" },
    { key: "textSecondary", label: "Secondary Text" },
    { key: "textMuted", label: "Muted Text" },
    { key: "accent", label: "Accent" },
    { key: "accentHover", label: "Accent Hover" },
    { key: "accentFg", label: "Accent Text" },
    { key: "ok", label: "Success / Online" },
    { key: "warn", label: "Warning / Degraded" },
    { key: "err", label: "Error / Offline" },
    { key: "info", label: "Info" },
];

export function ThemesPage() {
    const {
        appearance,
        allThemes,
        activeTheme,
        updateAppearance,
        selectTheme,
        toggleFavoriteTheme,
        saveCustomTheme,
        deleteCustomTheme,
    } = useTheme();

    const [studioTab, setStudioTab] = useState<"skins" | "palettes">("skins");
    const [search, setSearch] = useState("");
    const deferredSearch = useDeferredValue(search);
    const [modeFilter, setModeFilter] = useState<"all" | "dark" | "light" | "favorites" | "custom">("all");
    const [editorOpen, setEditorOpen] = useState(false);
    const [editingId, setEditingId] = useState<string>("");
    const [editingName, setEditingName] = useState<string>("");
    const [editingMode, setEditingMode] = useState<"dark" | "light">("dark");
    const [editingPalette, setEditingPalette] = useState<ThemePaletteCore>(activeTheme.palette);
    const [editorNotice, setEditorNotice] = useState<string | null>(null);
    const [importOpen, setImportOpen] = useState(false);
    const [importJson, setImportJson] = useState("");

    const q = deferredSearch.trim().toLowerCase();
    const favorites = new Set(appearance.favorite_themes ?? []);

    const filteredThemes = allThemes.filter((t) => {
        if (modeFilter === "dark" && t.mode !== "dark") return false;
        if (modeFilter === "light" && t.mode !== "light") return false;
        if (modeFilter === "favorites" && !favorites.has(t.id)) return false;
        if (modeFilter === "custom" && t.builtin) return false;
        if (!q) return true;
        return (
            t.name.toLowerCase().includes(q) ||
            t.family.toLowerCase().includes(q) ||
            t.author.toLowerCase().includes(q) ||
            t.description.toLowerCase().includes(q)
        );
    });

    const openDuplicateEditor = (source: ThemeDefinition, isNewCopy = true) => {
        setEditingId(isNewCopy ? `custom-${source.id}-${Date.now().toString(36)}` : source.id);
        setEditingName(isNewCopy ? `${source.name} Custom` : source.name);
        setEditingMode(source.mode);
        setEditingPalette({ ...source.palette });
        setEditorNotice(null);
        setEditorOpen(true);
    };

    const previewTheme: ThemeDefinition = {
        id: editingId || "preview",
        name: editingName || "Custom Theme",
        family: "Custom",
        mode: editingMode,
        author: "Personal",
        license: "Custom",
        description: "",
        builtin: false,
        palette: editingPalette,
    };

    const contrastResults = evaluateThemeContrast(editorOpen ? previewTheme : activeTheme);

    const handleSaveCustomTheme = async () => {
        if (!editingName.trim()) {
            setEditorNotice("Please provide a theme name.");
            return;
        }
        const now = new Date().toISOString();
        const rec: CustomThemeRecord = {
            id: editingId || `custom-${Date.now().toString(36)}`,
            name: editingName.trim(),
            schema_version: 1,
            base_mode: editingMode,
            author: "Personal",
            license: "Custom",
            is_favorite: true,
            palette: { ...editingPalette },
            tokens: {},
            created_at: now,
            updated_at: now,
        };
        try {
            const saved = await saveCustomTheme(rec);
            selectTheme(saved.id);
            setEditorOpen(false);
        } catch (err) {
            setEditorNotice(err instanceof Error ? err.message : "Failed to save custom theme");
        }
    };

    const handleExportTheme = (theme: ThemeDefinition) => {
        const blob = new Blob([JSON.stringify(theme, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `sentinel-theme-${theme.id}.json`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const handleImportTheme = async () => {
        try {
            const parsed = JSON.parse(importJson) as Partial<ThemeDefinition>;
            if (!parsed.name || !parsed.palette) {
                throw new Error("Theme JSON must include 'name' and 'palette'");
            }
            const now = new Date().toISOString();
            const rec: CustomThemeRecord = {
                id: parsed.id ? `imported-${parsed.id}` : `imported-${Date.now().toString(36)}`,
                name: parsed.name,
                schema_version: 1,
                base_mode: parsed.mode === "light" ? "light" : "dark",
                author: parsed.author ?? "Imported",
                license: parsed.license ?? "Custom",
                is_favorite: true,
                palette: { ...activeTheme.palette, ...parsed.palette },
                tokens: parsed.customTokens ?? {},
                created_at: now,
                updated_at: now,
            };
            const saved = await saveCustomTheme(rec);
            selectTheme(saved.id);
            setImportOpen(false);
            setImportJson("");
        } catch (err) {
            setEditorNotice(err instanceof Error ? err.message : "Invalid theme JSON");
        }
    };

    return (
        <div className="w-full min-w-0 space-y-5">
            <PageHeader
                title="Skins & Appearance Studio"
                description="Transform Sentinel's entire layout with Winamp-inspired skins, install community layouts via URL or JSON without touching code, or fine-tune color palettes and typography."
                actions={
                    studioTab === "palettes" ? (
                        <>
                            <Button size="sm" onClick={() => setImportOpen(true)}>
                                <Upload className="h-3.5 w-3.5" /> Import Palette JSON
                            </Button>
                            <Button size="sm" onClick={() => handleExportTheme(activeTheme)}>
                                <Download className="h-3.5 w-3.5" /> Export Active
                            </Button>
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => openDuplicateEditor(activeTheme, true)}
                            >
                                <Plus className="h-3.5 w-3.5" /> Duplicate & Edit Palette
                            </Button>
                        </>
                    ) : undefined
                }
            />

            <div className="no-scrollbar flex max-w-full min-w-0 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-1 sm:inline-flex">
                <button
                    type="button"
                    onClick={() => setStudioTab("skins")}
                    className={`inline-flex min-h-[44px] sm:min-h-0 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg px-4 sm:py-2 text-xs font-semibold transition ${
                        studioTab === "skins"
                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    <Layout className="h-3.5 w-3.5 shrink-0" />
                    Layout Skins & Community
                </button>
                <button
                    type="button"
                    onClick={() => setStudioTab("palettes")}
                    className={`inline-flex min-h-[44px] sm:min-h-0 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg px-4 sm:py-2 text-xs font-semibold transition ${
                        studioTab === "palettes"
                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    <Palette className="h-3.5 w-3.5 shrink-0" />
                    Color Palettes & Typography ({allThemes.length})
                </button>
            </div>

            {studioTab === "skins" ? (
                <SkinGalleryPanel />
            ) : (
                <>
                    {/* Active Theme Summary & Contrast Bar */}
                    <Section
                        title={`Active Theme: ${activeTheme.name}`}
                        subtitle={`${activeTheme.family} · ${activeTheme.mode.toUpperCase()} · by ${activeTheme.author} (${activeTheme.license})`}
                        actions={
                            <div className="flex flex-wrap items-center gap-2">
                                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                                    <input
                                        type="checkbox"
                                        checked={appearance.follow_system}
                                        onChange={(e) =>
                                            updateAppearance({ follow_system: e.target.checked })
                                        }
                                    />
                                    Follow OS Light/Dark
                                </label>
                                {!activeTheme.builtin && (
                                    <Button size="sm" onClick={() => openDuplicateEditor(activeTheme, false)}>
                                        <Palette className="h-3.5 w-3.5" /> Edit Tokens
                                    </Button>
                                )}
                            </div>
                        }
                    >
                        <div className="grid gap-4 lg:grid-cols-2">
                            <div className="space-y-3">
                                <div className="flex flex-wrap gap-1.5">
                                    {Object.entries(activeTheme.palette)
                                        .slice(0, 12)
                                        .map(([key, hex]) => (
                                            <div
                                                key={key}
                                                className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[11px]"
                                            >
                                                <span
                                                    className="h-3 w-3 rounded-sm border border-black/20"
                                                    style={{ backgroundColor: hex }}
                                                />
                                                <span className="font-mono text-[var(--text-muted)]">
                                                    {hex}
                                                </span>
                                            </div>
                                        ))}
                                </div>
                                {appearance.follow_system && (
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        <label className="text-xs">
                                            <span className="mb-1 block text-[var(--text-muted)]">
                                                System Dark Theme
                                            </span>
                                            <select
                                                value={appearance.dark_theme_id}
                                                onChange={(e) =>
                                                    updateAppearance({ dark_theme_id: e.target.value })
                                                }
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                                            >
                                                {allThemes
                                                    .filter((t) => t.mode === "dark")
                                                    .map((t) => (
                                                        <option key={t.id} value={t.id}>
                                                            {t.name}
                                                        </option>
                                                    ))}
                                            </select>
                                        </label>
                                        <label className="text-xs">
                                            <span className="mb-1 block text-[var(--text-muted)]">
                                                System Light Theme
                                            </span>
                                            <select
                                                value={appearance.light_theme_id}
                                                onChange={(e) =>
                                                    updateAppearance({ light_theme_id: e.target.value })
                                                }
                                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                                            >
                                                {allThemes
                                                    .filter((t) => t.mode === "light")
                                                    .map((t) => (
                                                        <option key={t.id} value={t.id}>
                                                            {t.name}
                                                        </option>
                                                    ))}
                                            </select>
                                        </label>
                                    </div>
                                )}
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                                {contrastResults.map((c) => (
                                    <div
                                        key={c.label}
                                        className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                                    >
                                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                                            {c.label}
                                        </div>
                                        <div className="mt-1 flex items-center justify-between">
                                            <span className="font-mono font-semibold text-[var(--text-primary)]">
                                                {c.ratio}:1
                                            </span>
                                            <Badge tone={c.passesAAA ? "ok" : c.passesAA ? "info" : "warn"}>
                                                {c.passesAAA ? "AAA" : c.passesAA ? "AA" : "Low"}
                                            </Badge>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </Section>

                    {/* Typography, Density & Surface Controls */}
                    <Section
                        title="Typography, Layout & Surface Tuning"
                        subtitle="Applies globally across workspaces, widgets, command center, and RSS reader"
                    >
                        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                            <label className="text-xs">
                                <span className="mb-1 block font-medium text-[var(--text-secondary)]">
                                    UI Font
                                </span>
                                <select
                                    value={appearance.font_family}
                                    onChange={(e) => updateAppearance({ font_family: e.target.value })}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                                >
                                    {Object.entries(FONT_STACKS).map(([k, v]) => (
                                        <option key={k} value={k}>
                                            {v.label}
                                        </option>
                                    ))}
                                </select>
                            </label>

                            <label className="text-xs">
                                <span className="mb-1 block font-medium text-[var(--text-secondary)]">
                                    Monospace Font
                                </span>
                                <select
                                    value={appearance.mono_font_family}
                                    onChange={(e) => updateAppearance({ mono_font_family: e.target.value })}
                                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                                >
                                    {Object.entries(MONO_STACKS).map(([k, v]) => (
                                        <option key={k} value={k}>
                                            {v.label}
                                        </option>
                                    ))}
                                </select>
                            </label>

                            <label className="text-xs">
                                <span className="mb-1 flex justify-between font-medium text-[var(--text-secondary)]">
                                    <span>Font Size</span>
                                    <span className="font-mono">{appearance.font_size_px}px</span>
                                </span>
                                <input
                                    type="range"
                                    min={11.5}
                                    max={17}
                                    step={0.5}
                                    value={appearance.font_size_px}
                                    onChange={(e) =>
                                        updateAppearance({ font_size_px: Number(e.target.value) })
                                    }
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>

                            <label className="text-xs">
                                <span className="mb-1 flex justify-between font-medium text-[var(--text-secondary)]">
                                    <span>Line Height</span>
                                    <span className="font-mono">{appearance.line_height.toFixed(2)}</span>
                                </span>
                                <input
                                    type="range"
                                    min={1.3}
                                    max={1.75}
                                    step={0.05}
                                    value={appearance.line_height}
                                    onChange={(e) =>
                                        updateAppearance({ line_height: Number(e.target.value) })
                                    }
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>

                            <div className="min-w-0 text-xs">
                                <div className="mb-1 font-medium text-[var(--text-secondary)]">Density</div>
                                <div className="grid grid-cols-3 gap-1">
                                    {(["compact", "comfortable", "spacious"] as DensitySetting[]).map((d) => (
                                        <Button
                                            key={d}
                                            size="sm"
                                            variant={appearance.density === d ? "primary" : "secondary"}
                                            onClick={() => updateAppearance({ density: d })}
                                            className="min-w-0 shrink !min-h-[34px] !px-1.5 !text-[11.5px] capitalize"
                                        >
                                            <span className="truncate">{d}</span>
                                        </Button>
                                    ))}
                                </div>
                            </div>

                            <div className="min-w-0 text-xs">
                                <div className="mb-1 font-medium text-[var(--text-secondary)]">
                                    Corner Radius
                                </div>
                                <div className="grid grid-cols-5 gap-1">
                                    {(["none", "xs", "sm", "md", "lg"] as RadiusScale[]).map((r) => (
                                        <Button
                                            key={r}
                                            size="sm"
                                            variant={appearance.radius_scale === r ? "primary" : "secondary"}
                                            onClick={() => updateAppearance({ radius_scale: r })}
                                            className="min-w-0 shrink !min-h-[34px] !px-1 !text-[11px] uppercase"
                                        >
                                            <span className="truncate">{r}</span>
                                        </Button>
                                    ))}
                                </div>
                            </div>

                            <div className="min-w-0 text-xs">
                                <div className="mb-1 font-medium text-[var(--text-secondary)]">
                                    Shadow Depth
                                </div>
                                <div className="grid grid-cols-4 gap-1">
                                    {(["none", "subtle", "medium", "strong"] as ShadowStrength[]).map((s) => (
                                        <Button
                                            key={s}
                                            size="sm"
                                            variant={
                                                appearance.shadow_strength === s ? "primary" : "secondary"
                                            }
                                            onClick={() => updateAppearance({ shadow_strength: s })}
                                            className="min-w-0 shrink !min-h-[34px] !px-1 !text-[11px] capitalize"
                                        >
                                            <span className="truncate">{s}</span>
                                        </Button>
                                    ))}
                                </div>
                            </div>

                            <div className="min-w-0 text-xs">
                                <div className="mb-1 font-medium text-[var(--text-secondary)]">
                                    Launcher Icon Size
                                </div>
                                <div className="grid grid-cols-3 gap-1">
                                    {(["sm", "md", "lg"] as IconSizeScale[]).map((sz) => (
                                        <Button
                                            key={sz}
                                            size="sm"
                                            variant={appearance.icon_size === sz ? "primary" : "secondary"}
                                            onClick={() => updateAppearance({ icon_size: sz })}
                                            className="min-w-0 shrink !min-h-[34px] !px-1.5 !text-[11.5px] uppercase"
                                        >
                                            <span className="truncate">{sz}</span>
                                        </Button>
                                    ))}
                                </div>
                            </div>

                            <div className="text-xs sm:col-span-2 lg:col-span-4">
                                <div className="mb-1.5 flex items-center justify-between">
                                    <span className="font-medium text-[var(--text-secondary)]">
                                        Background Pattern
                                    </span>
                                    <span className="text-[11px] text-[var(--text-muted)]">
                                        Live Retina vector texture across the workspace
                                    </span>
                                </div>
                                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9">
                                    {(
                                        [
                                            {
                                                id: "dot-matrix",
                                                label: "Dots",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "radial-gradient(circle, var(--accent) 1.25px, transparent 1.25px)",
                                                    backgroundSize: "9px 9px",
                                                },
                                            },
                                            {
                                                id: "grid",
                                                label: "Grid",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "linear-gradient(to right, color-mix(in srgb, var(--accent) 45%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--accent) 45%, transparent) 1px, transparent 1px)",
                                                    backgroundSize: "11px 11px",
                                                },
                                            },
                                            {
                                                id: "crosshatch",
                                                label: "Crosshatch",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 14 14'%3E%3Cpath d='M7 4v6M4 7h6' fill='none' stroke='%2394a3b8' stroke-width='1.1' stroke-linecap='round'/%3E%3C/svg%3E\")",
                                                    backgroundSize: "14px 14px",
                                                },
                                            },
                                            {
                                                id: "blueprint",
                                                label: "Blueprint",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "linear-gradient(to right, color-mix(in srgb, var(--accent) 45%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--accent) 45%, transparent) 1px, transparent 1px), linear-gradient(to right, color-mix(in srgb, var(--text-muted) 22%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--text-muted) 22%, transparent) 1px, transparent 1px)",
                                                    backgroundSize: "20px 20px, 20px 20px, 5px 5px, 5px 5px",
                                                },
                                            },
                                            {
                                                id: "diagonal",
                                                label: "Diagonal",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "repeating-linear-gradient(-45deg, transparent, transparent 6px, color-mix(in srgb, var(--accent) 40%, transparent) 6px, color-mix(in srgb, var(--accent) 40%, transparent) 7px)",
                                                },
                                            },
                                            {
                                                id: "hex",
                                                label: "Hex Mesh",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='28' viewBox='0 0 28 49'%3E%3Cpath d='M13.99 9.25l13 7.5v15l-13 7.5L1 31.75v-15l12.99-7.5z' fill='none' stroke='%2394a3b8' stroke-width='1.5'/%3E%3C/svg%3E\")",
                                                    backgroundSize: "14px 24px",
                                                },
                                            },
                                            {
                                                id: "scanlines",
                                                label: "Scanlines",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "repeating-linear-gradient(0deg, transparent 0px, transparent 2px, color-mix(in srgb, var(--accent) 32%, transparent) 2px, color-mix(in srgb, var(--accent) 32%, transparent) 3px)",
                                                },
                                            },
                                            {
                                                id: "aura",
                                                label: "Glow Only",
                                                previewStyle: {
                                                    backgroundImage:
                                                        "radial-gradient(ellipse 90% 70% at 50% 0%, color-mix(in srgb, var(--accent) 55%, transparent), transparent 78%)",
                                                },
                                            },
                                            {
                                                id: "none",
                                                label: "Clean",
                                                previewStyle: {},
                                            },
                                        ] as Array<{
                                            id: BackgroundPattern;
                                            label: string;
                                            previewStyle: Record<string, string>;
                                        }>
                                    ).map((pat) => {
                                        const activePat = appearance.background_pattern ?? "dot-matrix";
                                        const isActive = activePat === pat.id;
                                        return (
                                            <button
                                                key={pat.id}
                                                type="button"
                                                onClick={() =>
                                                    updateAppearance({ background_pattern: pat.id })
                                                }
                                                className={`group flex cursor-pointer flex-col overflow-hidden rounded-xl border text-left transition ${
                                                    isActive
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 hover:border-[var(--border-strong)]"
                                                }`}
                                            >
                                                <span
                                                    className="block h-9 w-full border-b border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]"
                                                    style={pat.previewStyle}
                                                />
                                                <span
                                                    className={`truncate px-2 py-1.5 text-center text-[11px] font-semibold ${
                                                        isActive
                                                            ? "text-[var(--accent)]"
                                                            : "text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    {pat.label}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    </Section>

                    {/* Theme Browser */}
                    <Section
                        title={`Theme Catalog (${filteredThemes.length})`}
                        subtitle="Click any theme card for instant live switching without reload"
                        actions={
                            <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
                                <div className="relative w-full sm:w-52">
                                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                    <input
                                        value={search}
                                        onChange={(e) => setSearch(e.target.value)}
                                        placeholder="Search Gruvbox, Catppuccin, Nord..."
                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] py-1 pr-2.5 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                                    />
                                </div>
                                <div className="flex max-w-full flex-wrap gap-1">
                                    {(["all", "dark", "light", "favorites", "custom"] as const).map((f) => (
                                        <Button
                                            key={f}
                                            size="sm"
                                            variant={modeFilter === f ? "primary" : "ghost"}
                                            onClick={() => setModeFilter(f)}
                                            className="capitalize"
                                        >
                                            {f}
                                        </Button>
                                    ))}
                                </div>
                            </div>
                        }
                    >
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                            {filteredThemes.map((theme) => {
                                const isActive = activeTheme.id === theme.id;
                                const isFav = favorites.has(theme.id);
                                const p = theme.palette;
                                return (
                                    <div
                                        key={theme.id}
                                        className={`group flex flex-col overflow-hidden rounded-[var(--radius-md)] border transition-all ${
                                            isActive
                                                ? "border-[var(--accent)] ring-2 ring-[var(--accent-soft)]"
                                                : "border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
                                        } bg-[var(--bg-surface)]`}
                                    >
                                        {/* Mini IDE Live Preview */}
                                        <button
                                            type="button"
                                            onClick={() => selectTheme(theme.id)}
                                            className="cursor-pointer p-3 text-left"
                                            style={{ backgroundColor: p.bgCanvas, color: p.textPrimary }}
                                        >
                                            <div
                                                className="rounded-md border p-2.5"
                                                style={{
                                                    backgroundColor: p.bgSurface,
                                                    borderColor: p.borderSubtle,
                                                }}
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="flex items-center gap-1.5">
                                                        <span
                                                            className="h-2.5 w-2.5 rounded-full"
                                                            style={{ backgroundColor: p.err }}
                                                        />
                                                        <span
                                                            className="h-2.5 w-2.5 rounded-full"
                                                            style={{ backgroundColor: p.warn }}
                                                        />
                                                        <span
                                                            className="h-2.5 w-2.5 rounded-full"
                                                            style={{ backgroundColor: p.ok }}
                                                        />
                                                    </div>
                                                    <span
                                                        className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                                                        style={{
                                                            backgroundColor: p.accent,
                                                            color: p.accentFg,
                                                        }}
                                                    >
                                                        {theme.mode}
                                                    </span>
                                                </div>
                                                <div className="mt-2.5 space-y-1 font-mono text-[11px]">
                                                    <div className="flex items-center gap-1.5">
                                                        <span style={{ color: p.purple }}>fn</span>
                                                        <span style={{ color: p.info }}>sentinel</span>
                                                        <span style={{ color: p.textMuted }}>()</span>
                                                    </div>
                                                    <div className="flex gap-1.5">
                                                        <span style={{ color: p.ok }}>● online</span>
                                                        <span style={{ color: p.accent }}>● active</span>
                                                    </div>
                                                </div>
                                            </div>
                                        </button>

                                        <div className="flex flex-1 flex-col justify-between gap-2 border-t border-[var(--border-subtle)] p-2.5">
                                            <div>
                                                <div className="flex items-center justify-between gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => selectTheme(theme.id)}
                                                        className="flex cursor-pointer items-center gap-1.5 truncate text-left text-[13px] font-semibold text-[var(--text-primary)]"
                                                    >
                                                        {isActive && (
                                                            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                        )}
                                                        <span className="truncate">{theme.name}</span>
                                                    </button>
                                                    <div className="flex shrink-0 items-center gap-0.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => toggleFavoriteTheme(theme.id)}
                                                            aria-label={`Favorite ${theme.name}`}
                                                            className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--warn)]"
                                                        >
                                                            <Star
                                                                className={`h-3.5 w-3.5 ${
                                                                    isFav
                                                                        ? "fill-[var(--status-warn)] text-[var(--status-warn)]"
                                                                        : ""
                                                                }`}
                                                            />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => openDuplicateEditor(theme, true)}
                                                            title="Duplicate & customize"
                                                            className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                                        >
                                                            <Copy className="h-3.5 w-3.5" />
                                                        </button>
                                                        {!theme.builtin && (
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    void deleteCustomTheme(theme.id)
                                                                }
                                                                title="Delete custom theme"
                                                                className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                                            >
                                                                <Trash2 className="h-3.5 w-3.5" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                                <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--text-muted)]">
                                                    {theme.description}
                                                </p>
                                            </div>
                                            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                                                <span>{theme.author}</span>
                                                <span className="font-mono">{theme.family}</span>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </Section>

                    {/* Custom Theme Token Editor Modal */}
                    <ModalDialog
                        open={editorOpen}
                        size="lg"
                        onOpenChange={setEditorOpen}
                        title="Custom Theme Editor"
                        description="Customize semantic palette tokens and verify WCAG readability before saving to SQLite."
                        footer={
                            <>
                                <Button onClick={() => setEditorOpen(false)}>Cancel</Button>
                                <Button variant="primary" onClick={() => void handleSaveCustomTheme()}>
                                    <Sparkles className="h-3.5 w-3.5" /> Save & Activate
                                </Button>
                            </>
                        }
                    >
                        <div className="space-y-4">
                            <div className="grid gap-3.5 sm:grid-cols-3">
                                <label className="text-xs sm:col-span-2">
                                    <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                                        Theme Name
                                    </span>
                                    <input
                                        value={editingName}
                                        onChange={(e) => setEditingName(e.target.value)}
                                        className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13.5px] text-[var(--text-primary)]"
                                    />
                                </label>
                                <label className="text-xs">
                                    <span className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                                        Base Mode
                                    </span>
                                    <select
                                        value={editingMode}
                                        onChange={(e) => setEditingMode(e.target.value as "dark" | "light")}
                                        className="h-10 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--text-primary)]"
                                    >
                                        <option value="dark">Dark</option>
                                        <option value="light">Light</option>
                                    </select>
                                </label>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                                {PALETTE_FIELDS.map(({ key, label }) => (
                                    <label
                                        key={key}
                                        className="flex items-center gap-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2 text-xs"
                                    >
                                        <input
                                            type="color"
                                            value={editingPalette[key]}
                                            onChange={(e) =>
                                                setEditingPalette((prev) => ({
                                                    ...prev,
                                                    [key]: e.target.value,
                                                }))
                                            }
                                            className="h-7 w-8 shrink-0 cursor-pointer rounded border-0 bg-transparent"
                                        />
                                        <div className="min-w-0">
                                            <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                                                {label}
                                            </div>
                                            <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                {editingPalette[key]}
                                            </div>
                                        </div>
                                    </label>
                                ))}
                            </div>

                            {editorNotice && (
                                <div className="rounded bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                                    {editorNotice}
                                </div>
                            )}
                        </div>
                    </ModalDialog>

                    {/* Theme JSON Import Modal */}
                    <ModalDialog
                        open={importOpen}
                        size="md"
                        onOpenChange={setImportOpen}
                        title="Import Theme JSON"
                        description="Paste an exported Sentinel theme definition JSON. CSS injection vectors are rejected server-side."
                        footer={
                            <>
                                <Button onClick={() => setImportOpen(false)}>Cancel</Button>
                                <Button variant="primary" onClick={() => void handleImportTheme()}>
                                    Import Theme
                                </Button>
                            </>
                        }
                    >
                        <div className="space-y-3">
                            <textarea
                                rows={10}
                                value={importJson}
                                onChange={(e) => setImportJson(e.target.value)}
                                placeholder='{"name": "My Studio", "mode": "dark", "palette": {"bgCanvas": "#1d2021", ...}}'
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 font-mono text-xs text-[var(--text-primary)]"
                            />
                            {editorNotice && (
                                <div className="text-xs text-[var(--status-err)]">{editorNotice}</div>
                            )}
                        </div>
                    </ModalDialog>
                </>
            )}
        </div>
    );
}
