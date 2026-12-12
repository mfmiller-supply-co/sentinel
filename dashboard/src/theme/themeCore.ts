export type BaseMode = "dark" | "light";
export type DensitySetting = "compact" | "comfortable" | "spacious";
export type RadiusScale = "none" | "xs" | "sm" | "md" | "lg";
export type ShadowStrength = "none" | "subtle" | "medium" | "strong";
export type IconSizeScale = "sm" | "md" | "lg";
export type BackgroundPattern =
    | "dot-matrix"
    | "grid"
    | "crosshatch"
    | "blueprint"
    | "diagonal"
    | "hex"
    | "scanlines"
    | "aura"
    | "none";

export interface ThemePaletteCore {
    bgCanvas: string;
    bgSurface: string;
    bgSubtle: string;
    bgElevated: string;
    bgHover: string;
    borderSubtle: string;
    borderStrong: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    accent: string;
    accentHover: string;
    accentFg: string;
    accentSecondary: string;
    ok: string;
    warn: string;
    err: string;
    info: string;
    purple: string;
    cyan: string;
}

export interface ThemeDefinition {
    id: string;
    name: string;
    family: string;
    mode: BaseMode;
    author: string;
    license: string;
    description: string;
    builtin: boolean;
    palette: ThemePaletteCore;
    customTokens?: Record<string, string>;
}

export interface AppearanceConfig {
    schema_version: number;
    theme_id: string;
    dark_theme_id: string;
    light_theme_id: string;
    follow_system: boolean;
    favorite_themes: string[];
    font_family: string;
    mono_font_family: string;
    font_size_px: number;
    line_height: number;
    density: DensitySetting;
    radius_scale: RadiusScale;
    border_width: number;
    shadow_strength: ShadowStrength;
    widget_opacity: number;
    backdrop_blur_px: number;
    icon_size: IconSizeScale;
    nav_style: "sidebar" | "compact";
    background_pattern?: BackgroundPattern;
    /** Active Winamp-style full-layout skin ID (`sentinel-default`, `winamp-classic`, or any installed community skin). */
    skin_id?: string;
    /** When true (default), apply a skin's bundled signature palette if it includes one. */
    use_skin_palette?: boolean;
    usage_tracking_enabled: boolean;
}

export const DEFAULT_APPEARANCE: AppearanceConfig = {
    schema_version: 1,
    theme_id: "gruvbox-dark-medium",
    dark_theme_id: "gruvbox-dark-medium",
    light_theme_id: "gruvbox-light-medium",
    follow_system: false,
    favorite_themes: ["gruvbox-dark-medium", "catppuccin-mocha", "tokyo-night", "nord", "rose-pine"],
    font_family: "inter",
    mono_font_family: "jetbrains-mono",
    font_size_px: 13.5,
    line_height: 1.48,
    density: "comfortable",
    radius_scale: "sm",
    border_width: 1,
    shadow_strength: "subtle",
    widget_opacity: 1,
    backdrop_blur_px: 0,
    icon_size: "md",
    nav_style: "sidebar",
    background_pattern: "dot-matrix",
    skin_id: "sentinel-default",
    use_skin_palette: true,
    usage_tracking_enabled: true,
};

export const FONT_STACKS: Record<string, { label: string; value: string }> = {
    inter: {
        label: "Inter / System UI",
        value: '"Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif',
    },
    system: {
        label: "Native System Sans",
        value: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
    },
    "ibm-plex": {
        label: "IBM Plex Sans",
        value: '"IBM Plex Sans", "Inter", system-ui, sans-serif',
    },
    "geist-sans": {
        label: "Geist / Geometric",
        value: '"Geist", "Inter", -apple-system, sans-serif',
    },
    "humanist-serif": {
        label: "Editorial Serif",
        value: '"Iowan Old Style", "Newsreader", Georgia, Cambria, serif',
    },
};

export const MONO_STACKS: Record<string, { label: string; value: string }> = {
    "jetbrains-mono": {
        label: "JetBrains Mono",
        value: '"JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    },
    "sf-mono": {
        label: "SF Mono / System Mono",
        value: '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    },
    "fira-code": {
        label: "Fira Code",
        value: '"Fira Code", "JetBrains Mono", ui-monospace, monospace',
    },
    iosevka: {
        label: "Iosevka / Condensed",
        value: '"Iosevka", "JetBrains Mono", ui-monospace, monospace',
    },
};

export function makeTheme(
    id: string,
    name: string,
    family: string,
    mode: BaseMode,
    author: string,
    license: string,
    description: string,
    palette: ThemePaletteCore,
): ThemeDefinition {
    return { id, name, family, mode, author, license, description, builtin: true, palette };
}

export const DEFAULT_THEME: ThemeDefinition = makeTheme(
    "gruvbox-dark-medium",
    "Gruvbox Dark",
    "Gruvbox",
    "dark",
    "Pavel Pertsev (morhetz)",
    "MIT",
    "Authentic warm retro groove — Sentinel's default dark theme.",
    {
        bgCanvas: "#282828",
        bgSurface: "#32302f",
        bgSubtle: "#3c3836",
        bgElevated: "#3c3836",
        bgHover: "#504945",
        borderSubtle: "#504945",
        borderStrong: "#665c54",
        textPrimary: "#ebdbb2",
        textSecondary: "#d5c4a1",
        textMuted: "#b3a48e",
        accent: "#fe8019",
        accentHover: "#d65d0e",
        accentFg: "#1d2021",
        accentSecondary: "#fabd2f",
        ok: "#b8bb26",
        warn: "#fabd2f",
        err: "#fe7c6e",
        info: "#8cb0a2",
        purple: "#d3869b",
        cyan: "#8ec07c",
    },
);

export const DEFAULT_LIGHT_THEME: ThemeDefinition = makeTheme(
    "gruvbox-light-medium",
    "Gruvbox Light",
    "Gruvbox",
    "light",
    "Pavel Pertsev (morhetz)",
    "MIT",
    "Warm parchment Gruvbox light mode (#fbf1c7).",
    {
        bgCanvas: "#fbf1c7",
        bgSurface: "#f9f5d7",
        bgSubtle: "#f2e5bc",
        bgElevated: "#fffbeb",
        bgHover: "#ebdbb2",
        borderSubtle: "#d5c4a1",
        borderStrong: "#bdae93",
        textPrimary: "#3c3836",
        textSecondary: "#504945",
        textMuted: "#665c54",
        accent: "#af3a03",
        accentHover: "#d65d0e",
        accentFg: "#fbf1c7",
        accentSecondary: "#b57614",
        ok: "#5f5c08",
        warn: "#8f5600",
        err: "#9d0006",
        info: "#076678",
        purple: "#8f3f71",
        cyan: "#427b58",
    },
);

export const CORE_THEMES: ThemeDefinition[] = [DEFAULT_THEME, DEFAULT_LIGHT_THEME];

export function hexToRgb(hex: string): [number, number, number] | null {
    const clean = hex.trim().replace(/^#/, "");
    if (clean.length === 3) {
        const c0 = clean.charAt(0);
        const c1 = clean.charAt(1);
        const c2 = clean.charAt(2);
        const r = Number.parseInt(c0 + c0, 16);
        const g = Number.parseInt(c1 + c1, 16);
        const b = Number.parseInt(c2 + c2, 16);
        return Number.isNaN(r) ? null : [r, g, b];
    }
    if (clean.length === 6) {
        const r = Number.parseInt(clean.slice(0, 2), 16);
        const g = Number.parseInt(clean.slice(2, 4), 16);
        const b = Number.parseInt(clean.slice(4, 6), 16);
        return Number.isNaN(r) ? null : [r, g, b];
    }
    return null;
}

export function hexAlpha(hex: string, alpha: number): string {
    const rgb = hexToRgb(hex);
    if (!rgb) return `rgba(128, 128, 128, ${alpha})`;
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

export function relativeLuminance(hex: string): number {
    const rgb = hexToRgb(hex);
    if (!rgb) return 0;
    const [r = 0, g = 0, b = 0] = rgb.map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fgHex: string, bgHex: string): number {
    const l1 = relativeLuminance(fgHex);
    const l2 = relativeLuminance(bgHex);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

export interface ContrastCheckResult {
    label: string;
    ratio: number;
    passesAA: boolean;
    passesAAA: boolean;
}

export function evaluateThemeContrast(theme: ThemeDefinition): ContrastCheckResult[] {
    const p = theme.palette;
    const checks: Array<{ label: string; fg: string; bg: string }> = [
        { label: "Primary Text / Surface", fg: p.textPrimary, bg: p.bgSurface },
        { label: "Primary Text / Canvas", fg: p.textPrimary, bg: p.bgCanvas },
        { label: "Secondary Text / Surface", fg: p.textSecondary, bg: p.bgSurface },
        { label: "Muted Text / Surface", fg: p.textMuted, bg: p.bgSurface },
        { label: "Accent Text / Accent Fill", fg: p.accentFg, bg: p.accent },
    ];
    return checks.map((c) => {
        const ratio = contrastRatio(c.fg, c.bg);
        return {
            label: c.label,
            ratio: Math.round(ratio * 100) / 100,
            passesAA: ratio >= 4.5,
            passesAAA: ratio >= 7,
        };
    });
}

// ── Semantic CSS Variable Generation ─────────────────────────────────────────

const RADIUS_MAP: Record<RadiusScale, { sm: string; md: string; lg: string }> = {
    none: { sm: "0px", md: "0px", lg: "0px" },
    xs: { sm: "3px", md: "5px", lg: "7px" },
    sm: { sm: "6px", md: "8px", lg: "10px" },
    md: { sm: "8px", md: "12px", lg: "16px" },
    lg: { sm: "12px", md: "16px", lg: "22px" },
};

const SHADOW_MAP: Record<ShadowStrength, { sm: string; md: string }> = {
    none: { sm: "none", md: "none" },
    subtle: {
        sm: "0 1px 2px rgba(0, 0, 0, 0.24)",
        md: "0 10px 28px rgba(0, 0, 0, 0.38)",
    },
    medium: {
        sm: "0 2px 6px rgba(0, 0, 0, 0.3)",
        md: "0 14px 36px rgba(0, 0, 0, 0.48)",
    },
    strong: {
        sm: "0 4px 10px rgba(0, 0, 0, 0.42)",
        md: "0 20px 50px rgba(0, 0, 0, 0.65)",
    },
};

export function buildThemeCssVars(
    theme: ThemeDefinition,
    appearance: AppearanceConfig,
): Record<string, string> {
    const p = theme.palette;
    const softAlpha = theme.mode === "dark" ? 0.16 : 0.12;
    const radii = RADIUS_MAP[appearance.radius_scale] ?? RADIUS_MAP.sm;
    const shadows = SHADOW_MAP[appearance.shadow_strength] ?? SHADOW_MAP.subtle;
    const fontSans =
        FONT_STACKS[appearance.font_family]?.value ?? FONT_STACKS.inter?.value ?? "system-ui, sans-serif";
    const fontMono =
        MONO_STACKS[appearance.mono_font_family]?.value ??
        MONO_STACKS["jetbrains-mono"]?.value ??
        "ui-monospace, monospace";
    const opacity = Math.min(1, Math.max(0.55, appearance.widget_opacity || 1));

    const vars: Record<string, string> = {
        "--bg-canvas": p.bgCanvas,
        "--bg-surface": opacity < 0.99 ? hexAlpha(p.bgSurface, opacity) : p.bgSurface,
        "--bg-surface-solid": p.bgSurface,
        "--bg-subtle": p.bgSubtle,
        "--bg-elevated": p.bgElevated,
        "--bg-hover": p.bgHover,
        "--bg-terminal": theme.mode === "dark" ? p.bgCanvas : p.bgSubtle,
        "--border-subtle": p.borderSubtle,
        "--border-strong": p.borderStrong,
        "--border-width": `${Math.min(2, Math.max(0, appearance.border_width || 1))}px`,
        "--text-primary": p.textPrimary,
        "--text-secondary": p.textSecondary,
        "--text-muted": p.textMuted,
        "--accent": p.accent,
        "--accent-hover": p.accentHover,
        "--accent-soft": hexAlpha(p.accent, softAlpha),
        "--accent-fg": p.accentFg,
        "--accent-secondary": p.accentSecondary,
        "--status-ok": p.ok,
        "--status-ok-bg": hexAlpha(p.ok, softAlpha),
        "--status-warn": p.warn,
        "--status-warn-bg": hexAlpha(p.warn, softAlpha),
        "--status-err": p.err,
        "--status-err-bg": hexAlpha(p.err, softAlpha),
        "--status-info": p.info,
        "--status-info-bg": hexAlpha(p.info, softAlpha),
        "--status-stale": p.textMuted,
        "--status-stale-bg": hexAlpha(p.textMuted, softAlpha),
        "--chart-1": p.accent,
        "--chart-2": p.ok,
        "--chart-3": p.info,
        "--chart-4": p.purple,
        "--chart-5": p.warn,
        "--chart-6": p.cyan,
        "--syntax-keyword": p.purple,
        "--syntax-string": p.ok,
        "--syntax-number": p.accent,
        "--syntax-comment": p.textMuted,
        "--syntax-func": p.info,
        "--syntax-type": p.warn,
        "--focus-ring": `0 0 0 2px ${p.bgSurface}, 0 0 0 4px ${p.accent}`,
        "--radius-sm": radii.sm,
        "--radius-md": radii.md,
        "--radius-lg": radii.lg,
        "--shadow-sm": shadows.sm,
        "--shadow-md": shadows.md,
        "--font-sans": fontSans,
        "--font-mono": fontMono,
        "--font-size-base": `${Math.min(18, Math.max(11.5, appearance.font_size_px || 13.5))}px`,
        "--line-height-base": `${Math.min(1.85, Math.max(1.25, appearance.line_height || 1.48))}`,
        "--backdrop-blur": `${Math.min(24, Math.max(0, appearance.backdrop_blur_px || 0))}px`,
    };

    if (theme.customTokens) {
        for (const [k, v] of Object.entries(theme.customTokens)) {
            if (k.startsWith("--") && typeof v === "string") {
                vars[k] = v;
            }
        }
    }
    return vars;
}

export function applyThemeToDocument(theme: ThemeDefinition, appearance: AppearanceConfig): void {
    const vars = buildThemeCssVars(theme, appearance);
    const root = document.documentElement;
    const bgPattern: BackgroundPattern = appearance.background_pattern ?? "dot-matrix";
    root.dataset.theme = theme.mode;
    root.dataset.themeId = theme.id;
    root.dataset.density = appearance.density;
    root.dataset.bgPattern = bgPattern;
    root.style.colorScheme = theme.mode;
    root.style.backgroundColor = theme.palette.bgCanvas;

    for (const [k, v] of Object.entries(vars)) {
        root.style.setProperty(k, v);
    }

    const tc = document.getElementById("sentinel-theme-color");
    if (tc) {
        tc.setAttribute("content", theme.palette.bgCanvas);
    }

    try {
        localStorage.setItem("sentinel.theme.vars.v1", JSON.stringify(vars));
        localStorage.setItem(
            "sentinel.theme.meta.v1",
            JSON.stringify({
                mode: theme.mode,
                themeId: theme.id,
                density: appearance.density,
                bgPattern,
                bgCanvas: theme.palette.bgCanvas,
                bgSurface: theme.palette.bgSurface,
            }),
        );
    } catch {
        // Ignore private browsing storage quota errors
    }
}
