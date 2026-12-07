import type {
    BackgroundPattern,
    DensitySetting,
    RadiusScale,
    ShadowStrength,
    ThemePaletteCore,
} from "../theme/themeCore";

export type SkinShellLayout = "sidebar" | "sidebar-right" | "topbar" | "dock-bottom" | "compact-strip";

export type SkinHeaderStyle = "floating-pill" | "full-bar" | "lcd-marquee" | "minimal";

export type SkinSurfaceStyle = "glass" | "bevel" | "brutalist" | "flat-paper" | "neon-crt";

export type SkinContentWidth = "full" | "wide" | "compact";

export type SkinPattern = BackgroundPattern | "scanlines" | "blueprint";

export interface SkinLayoutConfig {
    shell: SkinShellLayout;
    header: SkinHeaderStyle;
    surface: SkinSurfaceStyle;
    contentWidth: SkinContentWidth;
    pattern: SkinPattern;
    radiusScale?: RadiusScale;
    density?: DensitySetting;
    shadowStrength?: ShadowStrength;
    borderWidth?: number;
    fontFamily?: string;
    monoFontFamily?: string;
    cardGapPx?: number;
    showTicker?: boolean;
}

export interface SentinelSkinDefinition {
    schema_version: 1;
    id: string;
    name: string;
    author: string;
    version: string;
    description: string;
    tags?: string[];
    builtin?: boolean;
    source?: "builtin" | "installed" | "disk";
    layout: SkinLayoutConfig;
    /** Optional signature palette bundled with this skin (users can toggle whether to use it or mix with any palette). */
    palette?: Partial<ThemePaletteCore>;
    baseMode?: "dark" | "light";
    /** Optional sandboxed custom CSS scoped to Sentinel skin slots (`[data-skin-slot="..."]`). */
    customCss?: string;
    updated_at?: string;
}

export const DEFAULT_SKIN_ID = "sentinel-default";

export const DEFAULT_SKIN: SentinelSkinDefinition = {
    schema_version: 1,
    id: "sentinel-default",
    name: "Sentinel Studio",
    author: "Sentinel Core",
    version: "1.0.0",
    description:
        "Balanced left navigation rail, floating glass command pill, crisp vector dot-matrix backdrop, and smooth frosted surfaces.",
    tags: ["default", "sidebar", "glass"],
    builtin: true,
    source: "builtin",
    layout: {
        shell: "sidebar",
        header: "floating-pill",
        surface: "glass",
        contentWidth: "wide",
        pattern: "dot-matrix",
    },
};

export const CORE_SKINS: SentinelSkinDefinition[] = [DEFAULT_SKIN];

const SKIN_STYLE_ELEMENT_ID = "sentinel-skin-custom-css";

/**
 * Strips potentially unsafe constructs from community skin CSS so installed skins
 * can transform layout, bevels, borders, and animations without ever loading remote
 * resources or executing script expressions.
 */
export function sanitizeSkinCss(raw?: string | null): string {
    if (!raw || typeof raw !== "string") return "";
    return raw
        .slice(0, 32 * 1024)
        .replace(/@import\b[^;]*;?/gi, "/* blocked-import */")
        .replace(/@charset\b[^;]*;?/gi, "")
        .replace(/url\(\s*['"]?\s*(?:https?:|\/\/|javascript:|vbscript:)/gi, "url(about:blank#blocked-")
        .replace(/expression\s*\(/gi, "/* blocked */(")
        .replace(/behavior\s*:/gi, "/* blocked */:")
        .replace(/-moz-binding\s*:/gi, "/* blocked */:");
}

export function normalizeSkinDefinition(raw: unknown): SentinelSkinDefinition | null {
    if (!raw || typeof raw !== "object") return null;
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!id || !name || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return null;
    const layoutRaw = obj.layout as Record<string, unknown> | undefined;
    if (!layoutRaw || typeof layoutRaw !== "object") return null;

    const validShells: SkinShellLayout[] = [
        "sidebar",
        "sidebar-right",
        "topbar",
        "dock-bottom",
        "compact-strip",
    ];
    const validHeaders: SkinHeaderStyle[] = ["floating-pill", "full-bar", "lcd-marquee", "minimal"];
    const validSurfaces: SkinSurfaceStyle[] = ["glass", "bevel", "brutalist", "flat-paper", "neon-crt"];
    const validWidths: SkinContentWidth[] = ["full", "wide", "compact"];
    const validPatterns: SkinPattern[] = ["dot-matrix", "grid", "scanlines", "blueprint", "aura", "none"];

    const shell = validShells.includes(layoutRaw.shell as SkinShellLayout)
        ? (layoutRaw.shell as SkinShellLayout)
        : "sidebar";
    const header = validHeaders.includes(layoutRaw.header as SkinHeaderStyle)
        ? (layoutRaw.header as SkinHeaderStyle)
        : "floating-pill";
    const surface = validSurfaces.includes(layoutRaw.surface as SkinSurfaceStyle)
        ? (layoutRaw.surface as SkinSurfaceStyle)
        : "glass";
    const contentWidth = validWidths.includes(layoutRaw.contentWidth as SkinContentWidth)
        ? (layoutRaw.contentWidth as SkinContentWidth)
        : "wide";
    const pattern = validPatterns.includes(layoutRaw.pattern as SkinPattern)
        ? (layoutRaw.pattern as SkinPattern)
        : "dot-matrix";

    return {
        schema_version: 1,
        id,
        name,
        author: typeof obj.author === "string" && obj.author.trim() ? obj.author.trim() : "Community",
        version: typeof obj.version === "string" && obj.version.trim() ? obj.version.trim() : "1.0.0",
        description:
            typeof obj.description === "string" ? obj.description.trim() : "Custom Sentinel layout skin.",
        tags: Array.isArray(obj.tags)
            ? obj.tags.filter((t): t is string => typeof t === "string").slice(0, 8)
            : [],
        builtin: Boolean(obj.builtin),
        source:
            obj.source === "disk" || obj.source === "builtin" || obj.source === "installed"
                ? obj.source
                : "installed",
        baseMode: obj.baseMode === "light" ? "light" : obj.baseMode === "dark" ? "dark" : undefined,
        layout: {
            shell,
            header,
            surface,
            contentWidth,
            pattern,
            radiusScale: layoutRaw.radiusScale as RadiusScale | undefined,
            density: layoutRaw.density as DensitySetting | undefined,
            shadowStrength: layoutRaw.shadowStrength as ShadowStrength | undefined,
            borderWidth: typeof layoutRaw.borderWidth === "number" ? layoutRaw.borderWidth : undefined,
            fontFamily: typeof layoutRaw.fontFamily === "string" ? layoutRaw.fontFamily : undefined,
            monoFontFamily:
                typeof layoutRaw.monoFontFamily === "string" ? layoutRaw.monoFontFamily : undefined,
            cardGapPx: typeof layoutRaw.cardGapPx === "number" ? layoutRaw.cardGapPx : undefined,
            showTicker: typeof layoutRaw.showTicker === "boolean" ? layoutRaw.showTicker : undefined,
        },
        palette:
            obj.palette && typeof obj.palette === "object"
                ? (obj.palette as Partial<ThemePaletteCore>)
                : undefined,
        customCss: typeof obj.customCss === "string" ? obj.customCss : undefined,
        updated_at: typeof obj.updated_at === "string" ? obj.updated_at : undefined,
    };
}

export function applySkinToDocument(skin: SentinelSkinDefinition): void {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.dataset.skin = skin.id;
    root.dataset.skinShell = skin.layout.shell;
    root.dataset.skinSurface = skin.layout.surface;
    root.dataset.skinHeader = skin.layout.header;
    root.dataset.skinWidth = skin.layout.contentWidth;

    if (skin.layout.pattern === "scanlines" || skin.layout.pattern === "blueprint") {
        root.dataset.bgPattern = skin.layout.pattern;
    }

    if (typeof skin.layout.cardGapPx === "number" && Number.isFinite(skin.layout.cardGapPx)) {
        root.style.setProperty("--skin-gap", `${Math.max(6, Math.min(36, skin.layout.cardGapPx))}px`);
    } else {
        root.style.removeProperty("--skin-gap");
    }

    const safeCss = sanitizeSkinCss(skin.customCss);
    let styleEl = document.getElementById(SKIN_STYLE_ELEMENT_ID) as HTMLStyleElement | null;
    if (safeCss.trim()) {
        if (!styleEl) {
            styleEl = document.createElement("style");
            styleEl.id = SKIN_STYLE_ELEMENT_ID;
            document.head.appendChild(styleEl);
        }
        styleEl.textContent = safeCss;
    } else if (styleEl) {
        styleEl.remove();
    }
}
