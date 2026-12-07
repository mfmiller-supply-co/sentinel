import { DEFAULT_SKIN, normalizeSkinDefinition, type SentinelSkinDefinition } from "./skinCore";

export * from "./skinCore";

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
