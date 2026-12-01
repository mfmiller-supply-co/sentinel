import type {
    BackgroundPattern,
    DensitySetting,
    RadiusScale,
    ShadowStrength,
    ThemePaletteCore,
} from "../theme/themes";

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

export const BUILTIN_SKINS: SentinelSkinDefinition[] = [
    DEFAULT_SKIN,
    {
        schema_version: 1,
        id: "winamp-classic",
        name: "Winamp Classic 2.9",
        author: "Sentinel Heritage",
        version: "2.9.5",
        description:
            "Inspired by classic desktop audio racks: 3D brushed-steel hardware bevels, recessed phosphor-green LCD status marquee, sharp corners, and a compact bottom utility dock.",
        tags: ["retro", "winamp", "hardware", "lcd", "bevel"],
        builtin: true,
        source: "builtin",
        baseMode: "dark",
        layout: {
            shell: "compact-strip",
            header: "lcd-marquee",
            surface: "bevel",
            contentWidth: "wide",
            pattern: "scanlines",
            radiusScale: "none",
            density: "compact",
            shadowStrength: "strong",
            borderWidth: 2,
            monoFontFamily: "jetbrains-mono",
            showTicker: true,
        },
        palette: {
            bgCanvas: "#191c22",
            bgSurface: "#262b35",
            bgSubtle: "#1f242d",
            bgElevated: "#303744",
            bgHover: "#3b4352",
            borderSubtle: "#485164",
            borderStrong: "#6b7790",
            textPrimary: "#e8edf5",
            textSecondary: "#b8c3d6",
            textMuted: "#7f8da6",
            accent: "#00e65b",
            accentHover: "#33ff85",
            accentFg: "#08140d",
            accentSecondary: "#f6c445",
            ok: "#00e65b",
            warn: "#f6c445",
            err: "#ff5353",
            info: "#4db8ff",
        },
    },
    {
        schema_version: 1,
        id: "command-deck",
        name: "Command Deck (HUD)",
        author: "Sentinel Core",
        version: "1.0.0",
        description:
            "Full-bleed widescreen layout with a horizontal top navigation bar, zero sidebar clutter, crisp architectural borders, and a technical blueprint grid.",
        tags: ["topbar", "widescreen", "hud", "dashboard"],
        builtin: true,
        source: "builtin",
        layout: {
            shell: "topbar",
            header: "full-bar",
            surface: "glass",
            contentWidth: "full",
            pattern: "blueprint",
            radiusScale: "xs",
            density: "comfortable",
            borderWidth: 1,
        },
    },
    {
        schema_version: 1,
        id: "studio-dock",
        name: "Floating Studio Dock",
        author: "Sentinel Core",
        version: "1.0.0",
        description:
            "Sidebar-free modern desktop layout with a centered floating glass dock at the bottom, generous breathing room, and soft rounded cards.",
        tags: ["dock", "minimal", "glass", "modern"],
        builtin: true,
        source: "builtin",
        layout: {
            shell: "dock-bottom",
            header: "floating-pill",
            surface: "glass",
            contentWidth: "wide",
            pattern: "aura",
            radiusScale: "lg",
            density: "spacious",
            shadowStrength: "medium",
        },
    },
    {
        schema_version: 1,
        id: "field-instrument",
        name: "Field Instrument (OP-1)",
        author: "Sentinel Industrial",
        version: "1.0.0",
        description:
            "Tactile Dieter Rams & synthesizer-inspired industrial design with bold 2px ink borders, crisp offset hard shadows, monospace labels, and a bottom instrument dock.",
        tags: ["brutalist", "industrial", "tactile", "dock"],
        builtin: true,
        source: "builtin",
        baseMode: "light",
        layout: {
            shell: "dock-bottom",
            header: "full-bar",
            surface: "brutalist",
            contentWidth: "wide",
            pattern: "dot-matrix",
            radiusScale: "xs",
            density: "comfortable",
            borderWidth: 2,
            fontFamily: "ibm-plex",
            monoFontFamily: "jetbrains-mono",
        },
        palette: {
            bgCanvas: "#eceae4",
            bgSurface: "#f7f5f0",
            bgSubtle: "#e2dfd7",
            bgElevated: "#ffffff",
            bgHover: "#dcd8ce",
            borderSubtle: "#242423",
            borderStrong: "#111111",
            textPrimary: "#151514",
            textSecondary: "#3d3c39",
            textMuted: "#6c6a64",
            accent: "#ff5500",
            accentHover: "#e04600",
            accentFg: "#ffffff",
            accentSecondary: "#0066ff",
            ok: "#15803d",
            warn: "#ca8a04",
            err: "#dc2626",
            info: "#0284c7",
        },
    },
    {
        schema_version: 1,
        id: "cyberdeck-crt",
        name: "Cyberdeck Terminal",
        author: "Sentinel Underground",
        version: "1.0.0",
        description:
            "Phosphor CRT terminal layout with a glowing right-hand navigation rail, recessed live telemetry marquee, scanline texture, and pure monospace chrome.",
        tags: ["crt", "terminal", "right-rail", "neon"],
        builtin: true,
        source: "builtin",
        baseMode: "dark",
        layout: {
            shell: "sidebar-right",
            header: "lcd-marquee",
            surface: "neon-crt",
            contentWidth: "full",
            pattern: "scanlines",
            radiusScale: "none",
            density: "compact",
            borderWidth: 1,
            fontFamily: "ibm-plex",
            monoFontFamily: "jetbrains-mono",
            showTicker: true,
        },
        palette: {
            bgCanvas: "#090d0f",
            bgSurface: "#0f161a",
            bgSubtle: "#141f24",
            bgElevated: "#18262d",
            bgHover: "#1f323b",
            borderSubtle: "#1f4f59",
            borderStrong: "#2ad4d9",
            textPrimary: "#d8fbf9",
            textSecondary: "#8fd9d5",
            textMuted: "#559491",
            accent: "#2ad4d9",
            accentHover: "#5cebf0",
            accentFg: "#041617",
            accentSecondary: "#ffb84d",
            ok: "#39ff88",
            warn: "#ffb84d",
            err: "#ff4d6d",
            info: "#38bdf8",
        },
    },
];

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

export function encodeSkinShareCode(skin: SentinelSkinDefinition): string {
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
    const json = JSON.stringify(clean);
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    for (const b of bytes) {
        bin += String.fromCharCode(b);
    }
    return `sentinel-skin:v1:${btoa(bin)}`;
}

export function decodeSkinShareInput(input: string): SentinelSkinDefinition {
    const trimmed = input.trim();
    let jsonText = trimmed;
    if (trimmed.startsWith("sentinel-skin:v1:")) {
        const b64 = trimmed.slice("sentinel-skin:v1:".length).trim();
        const bin = atob(b64);
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        jsonText = new TextDecoder().decode(bytes);
    }
    const parsed = JSON.parse(jsonText) as unknown;
    const normalized = normalizeSkinDefinition(parsed);
    if (!normalized) {
        throw new Error("Invalid Sentinel skin format — expected id, name, and layout fields.");
    }
    return normalized;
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
