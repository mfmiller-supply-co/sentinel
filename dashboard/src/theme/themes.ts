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

function makeTheme(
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

/**
 * Canonical IDE, terminal, and editor palettes sourced from upstream specifications.
 * Default theme: Gruvbox Dark Medium (morhetz/gruvbox).
 */
export const BUILTIN_THEMES: ThemeDefinition[] = [
    // ── Gruvbox Family (Default) ───────────────────────────────────────────
    makeTheme(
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
            textMuted: "#a89984",
            accent: "#fe8019",
            accentHover: "#d65d0e",
            accentFg: "#1d2021",
            accentSecondary: "#fabd2f",
            ok: "#b8bb26",
            warn: "#fabd2f",
            err: "#fb4934",
            info: "#83a598",
            purple: "#d3869b",
            cyan: "#8ec07c",
        },
    ),
    makeTheme(
        "gruvbox-dark-hard",
        "Gruvbox Dark Hard",
        "Gruvbox",
        "dark",
        "Pavel Pertsev (morhetz)",
        "MIT",
        "Higher-contrast Gruvbox dark canvas (#1d2021).",
        {
            bgCanvas: "#1d2021",
            bgSurface: "#282828",
            bgSubtle: "#32302f",
            bgElevated: "#3c3836",
            bgHover: "#504945",
            borderSubtle: "#3c3836",
            borderStrong: "#665c54",
            textPrimary: "#fbf1c7",
            textSecondary: "#ebdbb2",
            textMuted: "#a89984",
            accent: "#fe8019",
            accentHover: "#fabd2f",
            accentFg: "#1d2021",
            accentSecondary: "#b8bb26",
            ok: "#b8bb26",
            warn: "#fabd2f",
            err: "#fb4934",
            info: "#83a598",
            purple: "#d3869b",
            cyan: "#8ec07c",
        },
    ),
    makeTheme(
        "gruvbox-dark-soft",
        "Gruvbox Dark Soft",
        "Gruvbox",
        "dark",
        "Pavel Pertsev (morhetz)",
        "MIT",
        "Gentler contrast Gruvbox dark canvas (#32302f).",
        {
            bgCanvas: "#32302f",
            bgSurface: "#3c3836",
            bgSubtle: "#45403d",
            bgElevated: "#504945",
            bgHover: "#5a524c",
            borderSubtle: "#504945",
            borderStrong: "#7c6f64",
            textPrimary: "#ebdbb2",
            textSecondary: "#d5c4a1",
            textMuted: "#a89984",
            accent: "#fe8019",
            accentHover: "#fabd2f",
            accentFg: "#282828",
            accentSecondary: "#8ec07c",
            ok: "#b8bb26",
            warn: "#fabd2f",
            err: "#fb4934",
            info: "#83a598",
            purple: "#d3869b",
            cyan: "#8ec07c",
        },
    ),
    makeTheme(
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
            textMuted: "#7c6f64",
            accent: "#af3a03",
            accentHover: "#d65d0e",
            accentFg: "#fbf1c7",
            accentSecondary: "#b57614",
            ok: "#79740e",
            warn: "#b57614",
            err: "#9d0006",
            info: "#076678",
            purple: "#8f3f71",
            cyan: "#427b58",
        },
    ),
    makeTheme(
        "gruvbox-light-soft",
        "Gruvbox Light Soft",
        "Gruvbox",
        "light",
        "Pavel Pertsev (morhetz)",
        "MIT",
        "Muted cream Gruvbox light (#f2e5bc).",
        {
            bgCanvas: "#f2e5bc",
            bgSurface: "#f9f5d7",
            bgSubtle: "#ebdbb2",
            bgElevated: "#fbf1c7",
            bgHover: "#e2d2a7",
            borderSubtle: "#d5c4a1",
            borderStrong: "#a89984",
            textPrimary: "#3c3836",
            textSecondary: "#504945",
            textMuted: "#665c54",
            accent: "#af3a03",
            accentHover: "#d65d0e",
            accentFg: "#fbf1c7",
            accentSecondary: "#427b58",
            ok: "#79740e",
            warn: "#b57614",
            err: "#9d0006",
            info: "#076678",
            purple: "#8f3f71",
            cyan: "#427b58",
        },
    ),
    makeTheme(
        "gruvbox-light-hard",
        "Gruvbox Light Hard",
        "Gruvbox",
        "light",
        "Pavel Pertsev (morhetz)",
        "MIT",
        "Bright high-contrast Gruvbox light (#f9f5d7).",
        {
            bgCanvas: "#f9f5d7",
            bgSurface: "#ffffff",
            bgSubtle: "#f2e5bc",
            bgElevated: "#ffffff",
            bgHover: "#ebdbb2",
            borderSubtle: "#d5c4a1",
            borderStrong: "#928374",
            textPrimary: "#282828",
            textSecondary: "#3c3836",
            textMuted: "#665c54",
            accent: "#af3a03",
            accentHover: "#9d0006",
            accentFg: "#ffffff",
            accentSecondary: "#076678",
            ok: "#79740e",
            warn: "#b57614",
            err: "#9d0006",
            info: "#076678",
            purple: "#8f3f71",
            cyan: "#427b58",
        },
    ),

    // ── Catppuccin Family ──────────────────────────────────────────────────
    makeTheme(
        "catppuccin-mocha",
        "Catppuccin Mocha",
        "Catppuccin",
        "dark",
        "Catppuccin Org",
        "MIT",
        "Soothing pastel dark theme with deep mauve & sapphire accents.",
        {
            bgCanvas: "#1e1e2e",
            bgSurface: "#181825",
            bgSubtle: "#313244",
            bgElevated: "#242437",
            bgHover: "#45475a",
            borderSubtle: "#313244",
            borderStrong: "#585b70",
            textPrimary: "#cdd6f4",
            textSecondary: "#bac2de",
            textMuted: "#a6adc8",
            accent: "#cba6f7",
            accentHover: "#b4befe",
            accentFg: "#11111b",
            accentSecondary: "#89b4fa",
            ok: "#a6e3a1",
            warn: "#f9e2af",
            err: "#f38ba8",
            info: "#89b4fa",
            purple: "#cba6f7",
            cyan: "#94e2d5",
        },
    ),
    makeTheme(
        "catppuccin-macchiato",
        "Catppuccin Macchiato",
        "Catppuccin",
        "dark",
        "Catppuccin Org",
        "MIT",
        "Balanced medium-dark pastel Catppuccin flavor.",
        {
            bgCanvas: "#24273a",
            bgSurface: "#1e2030",
            bgSubtle: "#363a4f",
            bgElevated: "#2a2e42",
            bgHover: "#494d64",
            borderSubtle: "#363a4f",
            borderStrong: "#5b6078",
            textPrimary: "#cad3f5",
            textSecondary: "#b8c0e0",
            textMuted: "#a5adcb",
            accent: "#c6a0f6",
            accentHover: "#8aadf4",
            accentFg: "#181926",
            accentSecondary: "#8aadf4",
            ok: "#a6da95",
            warn: "#eed49f",
            err: "#ed8796",
            info: "#8aadf4",
            purple: "#c6a0f6",
            cyan: "#8bd5ca",
        },
    ),
    makeTheme(
        "catppuccin-frappe",
        "Catppuccin Frappé",
        "Catppuccin",
        "dark",
        "Catppuccin Org",
        "MIT",
        "Subdued dusk Catppuccin palette for low-glare daylight rooms.",
        {
            bgCanvas: "#303446",
            bgSurface: "#292c3c",
            bgSubtle: "#414559",
            bgElevated: "#373b4f",
            bgHover: "#51576d",
            borderSubtle: "#414559",
            borderStrong: "#626880",
            textPrimary: "#c6d0f5",
            textSecondary: "#b5bfe2",
            textMuted: "#a5adce",
            accent: "#ca9ee6",
            accentHover: "#8caaee",
            accentFg: "#232634",
            accentSecondary: "#8caaee",
            ok: "#a6d189",
            warn: "#e5c890",
            err: "#e78284",
            info: "#8caaee",
            purple: "#ca9ee6",
            cyan: "#81c8be",
        },
    ),
    makeTheme(
        "catppuccin-latte",
        "Catppuccin Latte",
        "Catppuccin",
        "light",
        "Catppuccin Org",
        "MIT",
        "Crisp warm-gray light Catppuccin flavor.",
        {
            bgCanvas: "#eff1f5",
            bgSurface: "#e6e9ef",
            bgSubtle: "#dce0e8",
            bgElevated: "#ffffff",
            bgHover: "#ccd0da",
            borderSubtle: "#ccd0da",
            borderStrong: "#bcc0cc",
            textPrimary: "#4c4f69",
            textSecondary: "#5c5f77",
            textMuted: "#6c6f85",
            accent: "#8839ef",
            accentHover: "#7287fd",
            accentFg: "#ffffff",
            accentSecondary: "#1e66f5",
            ok: "#40a02b",
            warn: "#df8e1d",
            err: "#d20f39",
            info: "#1e66f5",
            purple: "#8839ef",
            cyan: "#179299",
        },
    ),

    // ── Tokyo Night Family ─────────────────────────────────────────────────
    makeTheme(
        "tokyo-night",
        "Tokyo Night",
        "Tokyo Night",
        "dark",
        "enkia / folke",
        "MIT",
        "Clean indigo night inspired by downtown Tokyo neon.",
        {
            bgCanvas: "#1a1b26",
            bgSurface: "#16161e",
            bgSubtle: "#24283b",
            bgElevated: "#1f2335",
            bgHover: "#292e42",
            borderSubtle: "#292e42",
            borderStrong: "#414868",
            textPrimary: "#c0caf5",
            textSecondary: "#a9b1d6",
            textMuted: "#737aa2",
            accent: "#7aa2f7",
            accentHover: "#89ddff",
            accentFg: "#15161e",
            accentSecondary: "#bb9af7",
            ok: "#9ece6a",
            warn: "#e0af68",
            err: "#f7768e",
            info: "#7dcfff",
            purple: "#bb9af7",
            cyan: "#73daca",
        },
    ),
    makeTheme(
        "tokyo-night-storm",
        "Tokyo Night Storm",
        "Tokyo Night",
        "dark",
        "enkia / folke",
        "MIT",
        "Stormy slate-blue Tokyo Night variant.",
        {
            bgCanvas: "#24283b",
            bgSurface: "#1f2335",
            bgSubtle: "#292e42",
            bgElevated: "#292e42",
            bgHover: "#363d59",
            borderSubtle: "#363d59",
            borderStrong: "#545c7e",
            textPrimary: "#c0caf5",
            textSecondary: "#a9b1d6",
            textMuted: "#737aa2",
            accent: "#7aa2f7",
            accentHover: "#bb9af7",
            accentFg: "#1a1b26",
            accentSecondary: "#7dcfff",
            ok: "#9ece6a",
            warn: "#e0af68",
            err: "#f7768e",
            info: "#7dcfff",
            purple: "#bb9af7",
            cyan: "#73daca",
        },
    ),
    makeTheme(
        "tokyo-night-moon",
        "Tokyo Night Moon",
        "Tokyo Night",
        "dark",
        "folke",
        "MIT",
        "Soft twilight variant of Tokyo Night.",
        {
            bgCanvas: "#222436",
            bgSurface: "#1e2030",
            bgSubtle: "#2f334d",
            bgElevated: "#2a2d44",
            bgHover: "#3b4261",
            borderSubtle: "#3b4261",
            borderStrong: "#545c7e",
            textPrimary: "#c8d3f5",
            textSecondary: "#a9b1d6",
            textMuted: "#828bb8",
            accent: "#82aaff",
            accentHover: "#c099ff",
            accentFg: "#1b1d2b",
            accentSecondary: "#c099ff",
            ok: "#c3e88d",
            warn: "#ffc777",
            err: "#ff757f",
            info: "#86e1fc",
            purple: "#c099ff",
            cyan: "#4fd6be",
        },
    ),
    makeTheme(
        "tokyo-night-day",
        "Tokyo Night Day",
        "Tokyo Night",
        "light",
        "folke",
        "MIT",
        "Cool daylight companion to Tokyo Night.",
        {
            bgCanvas: "#e1e2e7",
            bgSurface: "#ebeef5",
            bgSubtle: "#d5d6db",
            bgElevated: "#f7f8fb",
            bgHover: "#c8cad4",
            borderSubtle: "#c4c8da",
            borderStrong: "#9699a3",
            textPrimary: "#3760bf",
            textSecondary: "#343b58",
            textMuted: "#6172b0",
            accent: "#2e7de9",
            accentHover: "#007197",
            accentFg: "#ffffff",
            accentSecondary: "#9854f1",
            ok: "#587539",
            warn: "#8c6c3e",
            err: "#f52a65",
            info: "#007197",
            purple: "#9854f1",
            cyan: "#118c74",
        },
    ),

    // ── Classics: Dracula, Nord, One Dark/Light ────────────────────────────
    makeTheme(
        "dracula",
        "Dracula",
        "Dracula",
        "dark",
        "Zeno Rocha",
        "MIT",
        "Iconic dark vampire theme with crisp violet and cyan highlights.",
        {
            bgCanvas: "#282a36",
            bgSurface: "#21222c",
            bgSubtle: "#343746",
            bgElevated: "#303344",
            bgHover: "#44475a",
            borderSubtle: "#44475a",
            borderStrong: "#6272a4",
            textPrimary: "#f8f8f2",
            textSecondary: "#e2e2dc",
            textMuted: "#9aa5ce",
            accent: "#bd93f9",
            accentHover: "#ff79c6",
            accentFg: "#191a21",
            accentSecondary: "#8be9fd",
            ok: "#50fa7b",
            warn: "#f1fa8c",
            err: "#ff5555",
            info: "#8be9fd",
            purple: "#bd93f9",
            cyan: "#8be9fd",
        },
    ),
    makeTheme(
        "nord",
        "Nord",
        "Nord",
        "dark",
        "Arctic Ice Studio",
        "MIT",
        "Arctic, north-bluish clean and elegant palette.",
        {
            bgCanvas: "#2e3440",
            bgSurface: "#272c36",
            bgSubtle: "#3b4252",
            bgElevated: "#353b49",
            bgHover: "#434c5e",
            borderSubtle: "#434c5e",
            borderStrong: "#4c566a",
            textPrimary: "#eceff4",
            textSecondary: "#d8dee9",
            textMuted: "#9aa5b8",
            accent: "#88c0d0",
            accentHover: "#8fbcbb",
            accentFg: "#242933",
            accentSecondary: "#81a1c1",
            ok: "#a3be8c",
            warn: "#ebcb8b",
            err: "#bf616a",
            info: "#81a1c1",
            purple: "#b48ead",
            cyan: "#88c0d0",
        },
    ),
    makeTheme(
        "one-dark",
        "One Dark Pro",
        "One",
        "dark",
        "Atom / Binaryify",
        "MIT",
        "Balanced Atom-inspired dark theme built for long coding sessions.",
        {
            bgCanvas: "#282c34",
            bgSurface: "#21252b",
            bgSubtle: "#2c313a",
            bgElevated: "#2f343f",
            bgHover: "#3a404c",
            borderSubtle: "#353b45",
            borderStrong: "#4b5263",
            textPrimary: "#abb2bf",
            textSecondary: "#9da5b4",
            textMuted: "#7f848e",
            accent: "#61afef",
            accentHover: "#56b6c2",
            accentFg: "#181a1f",
            accentSecondary: "#c678dd",
            ok: "#98c379",
            warn: "#e5c07b",
            err: "#e06c75",
            info: "#61afef",
            purple: "#c678dd",
            cyan: "#56b6c2",
        },
    ),
    makeTheme(
        "one-light",
        "One Light",
        "One",
        "light",
        "Atom",
        "MIT",
        "Clean neutral light partner to One Dark.",
        {
            bgCanvas: "#fafafa",
            bgSurface: "#ffffff",
            bgSubtle: "#f0f0f1",
            bgElevated: "#ffffff",
            bgHover: "#e5e5e6",
            borderSubtle: "#e0e0e2",
            borderStrong: "#c5c6ca",
            textPrimary: "#383a42",
            textSecondary: "#4f525e",
            textMuted: "#696c77",
            accent: "#4078f2",
            accentHover: "#0184bc",
            accentFg: "#ffffff",
            accentSecondary: "#a626a4",
            ok: "#50a14f",
            warn: "#c18401",
            err: "#e45649",
            info: "#4078f2",
            purple: "#a626a4",
            cyan: "#0184bc",
        },
    ),

    // ── Rosé Pine Family ───────────────────────────────────────────────────
    makeTheme(
        "rose-pine",
        "Rosé Pine",
        "Rosé Pine",
        "dark",
        "Rosé Pine",
        "MIT",
        "All natural pine, faux fur and a bit of soho vibes.",
        {
            bgCanvas: "#191724",
            bgSurface: "#1f1d2e",
            bgSubtle: "#26233a",
            bgElevated: "#2a273f",
            bgHover: "#393552",
            borderSubtle: "#2a273f",
            borderStrong: "#403d52",
            textPrimary: "#e0def4",
            textSecondary: "#c4c1d9",
            textMuted: "#908caa",
            accent: "#ebbcba",
            accentHover: "#f6c177",
            accentFg: "#191724",
            accentSecondary: "#c4a7e7",
            ok: "#9ccfd8",
            warn: "#f6c177",
            err: "#eb6f92",
            info: "#31748f",
            purple: "#c4a7e7",
            cyan: "#9ccfd8",
        },
    ),
    makeTheme(
        "rose-pine-moon",
        "Rosé Pine Moon",
        "Rosé Pine",
        "dark",
        "Rosé Pine",
        "MIT",
        "Softer moonlit variant of Rosé Pine.",
        {
            bgCanvas: "#232136",
            bgSurface: "#2a273f",
            bgSubtle: "#393552",
            bgElevated: "#322e4a",
            bgHover: "#44415a",
            borderSubtle: "#393552",
            borderStrong: "#56526e",
            textPrimary: "#e0def4",
            textSecondary: "#c4c1d9",
            textMuted: "#908caa",
            accent: "#ea9a97",
            accentHover: "#f6c177",
            accentFg: "#232136",
            accentSecondary: "#c4a7e7",
            ok: "#9ccfd8",
            warn: "#f6c177",
            err: "#eb6f92",
            info: "#3e8fb0",
            purple: "#c4a7e7",
            cyan: "#9ccfd8",
        },
    ),
    makeTheme(
        "rose-pine-dawn",
        "Rosé Pine Dawn",
        "Rosé Pine",
        "light",
        "Rosé Pine",
        "MIT",
        "Warm alabaster morning light variant of Rosé Pine.",
        {
            bgCanvas: "#faf4ed",
            bgSurface: "#fffaf3",
            bgSubtle: "#f2e9e1",
            bgElevated: "#ffffff",
            bgHover: "#dfdad9",
            borderSubtle: "#dfdad9",
            borderStrong: "#cecacd",
            textPrimary: "#575279",
            textSecondary: "#6e6a86",
            textMuted: "#797593",
            accent: "#d7827e",
            accentHover: "#b4637a",
            accentFg: "#ffffff",
            accentSecondary: "#907aa9",
            ok: "#286983",
            warn: "#ea9d34",
            err: "#b4637a",
            info: "#56949f",
            purple: "#907aa9",
            cyan: "#56949f",
        },
    ),

    // ── Solarized, Everforest, Kanagawa ────────────────────────────────────
    makeTheme(
        "solarized-dark",
        "Solarized Dark",
        "Solarized",
        "dark",
        "Ethan Schoonover",
        "MIT",
        "Precision CIELAB teal-base palette designed for eye comfort.",
        {
            bgCanvas: "#002b36",
            bgSurface: "#073642",
            bgSubtle: "#0c3f4d",
            bgElevated: "#0d4352",
            bgHover: "#134e5e",
            borderSubtle: "#124957",
            borderStrong: "#586e75",
            textPrimary: "#eee8d5",
            textSecondary: "#93a1a1",
            textMuted: "#839496",
            accent: "#268bd2",
            accentHover: "#2aa198",
            accentFg: "#fdf6e3",
            accentSecondary: "#b58900",
            ok: "#859900",
            warn: "#b58900",
            err: "#dc322f",
            info: "#268bd2",
            purple: "#6c71c4",
            cyan: "#2aa198",
        },
    ),
    makeTheme(
        "solarized-light",
        "Solarized Light",
        "Solarized",
        "light",
        "Ethan Schoonover",
        "MIT",
        "Precision warm-ivory Solarized light mode.",
        {
            bgCanvas: "#fdf6e3",
            bgSurface: "#f7efdb",
            bgSubtle: "#eee8d5",
            bgElevated: "#fffdf6",
            bgHover: "#e4dec9",
            borderSubtle: "#dfd7be",
            borderStrong: "#93a1a1",
            textPrimary: "#073642",
            textSecondary: "#586e75",
            textMuted: "#657b83",
            accent: "#268bd2",
            accentHover: "#2aa198",
            accentFg: "#ffffff",
            accentSecondary: "#cb4b16",
            ok: "#859900",
            warn: "#b58900",
            err: "#dc322f",
            info: "#268bd2",
            purple: "#6c71c4",
            cyan: "#2aa198",
        },
    ),
    makeTheme(
        "everforest-dark",
        "Everforest Dark",
        "Everforest",
        "dark",
        "Sainnhe Park",
        "MIT",
        "Comfortable green-tinted dark forest palette.",
        {
            bgCanvas: "#2d353b",
            bgSurface: "#272e33",
            bgSubtle: "#343f44",
            bgElevated: "#374145",
            bgHover: "#414b50",
            borderSubtle: "#414b50",
            borderStrong: "#4f585e",
            textPrimary: "#d3c6aa",
            textSecondary: "#b9b098",
            textMuted: "#859289",
            accent: "#a7c080",
            accentHover: "#83c092",
            accentFg: "#1e2326",
            accentSecondary: "#dbbc7f",
            ok: "#a7c080",
            warn: "#dbbc7f",
            err: "#e67e80",
            info: "#7fbbb3",
            purple: "#d699b6",
            cyan: "#83c092",
        },
    ),
    makeTheme(
        "everforest-light",
        "Everforest Light",
        "Everforest",
        "light",
        "Sainnhe Park",
        "MIT",
        "Warm sage and parchment Everforest light theme.",
        {
            bgCanvas: "#fdf6e3",
            bgSurface: "#f4f0d9",
            bgSubtle: "#efebd4",
            bgElevated: "#fffbef",
            bgHover: "#e6e2cc",
            borderSubtle: "#e0dcc7",
            borderStrong: "#bdc3af",
            textPrimary: "#5c6a72",
            textSecondary: "#6f7d85",
            textMuted: "#829181",
            accent: "#8da101",
            accentHover: "#35a77c",
            accentFg: "#ffffff",
            accentSecondary: "#dfa000",
            ok: "#8da101",
            warn: "#dfa000",
            err: "#f85552",
            info: "#3a94c5",
            purple: "#df69ba",
            cyan: "#35a77c",
        },
    ),
    makeTheme(
        "kanagawa-wave",
        "Kanagawa Wave",
        "Kanagawa",
        "dark",
        "rebelot",
        "MIT",
        "Inspired by Hokusai's Great Wave off Kanagawa.",
        {
            bgCanvas: "#1f1f28",
            bgSurface: "#16161d",
            bgSubtle: "#2a2a37",
            bgElevated: "#252535",
            bgHover: "#363646",
            borderSubtle: "#363646",
            borderStrong: "#54546d",
            textPrimary: "#dcd7ba",
            textSecondary: "#c8c093",
            textMuted: "#938aa9",
            accent: "#7e9cd8",
            accentHover: "#957fb8",
            accentFg: "#16161d",
            accentSecondary: "#ffa066",
            ok: "#98bb6c",
            warn: "#e6c384",
            err: "#e82424",
            info: "#7fb4ca",
            purple: "#957fb8",
            cyan: "#6a9589",
        },
    ),
    makeTheme(
        "kanagawa-dragon",
        "Kanagawa Dragon",
        "Kanagawa",
        "dark",
        "rebelot",
        "MIT",
        "Deep smoky sumi-ink Kanagawa variant for late nights.",
        {
            bgCanvas: "#181616",
            bgSurface: "#12120f",
            bgSubtle: "#282727",
            bgElevated: "#222121",
            bgHover: "#393836",
            borderSubtle: "#393836",
            borderStrong: "#625e5a",
            textPrimary: "#c5c9c5",
            textSecondary: "#a6a69c",
            textMuted: "#8a8980",
            accent: "#c4746e",
            accentHover: "#e46876",
            accentFg: "#12120f",
            accentSecondary: "#8ba4b0",
            ok: "#87a987",
            warn: "#c4b28a",
            err: "#e46876",
            info: "#8ba4b0",
            purple: "#8992a7",
            cyan: "#8ea4a2",
        },
    ),
    makeTheme(
        "kanagawa-lotus",
        "Kanagawa Lotus",
        "Kanagawa",
        "light",
        "rebelot",
        "MIT",
        "Warm washi-paper light variant of Kanagawa.",
        {
            bgCanvas: "#f2ecbc",
            bgSurface: "#f7f3d4",
            bgSubtle: "#e7dba0",
            bgElevated: "#fbf8e6",
            bgHover: "#e4d794",
            borderSubtle: "#dcd094",
            borderStrong: "#8a8980",
            textPrimary: "#545464",
            textSecondary: "#43436c",
            textMuted: "#716e61",
            accent: "#4d699b",
            accentHover: "#624c83",
            accentFg: "#ffffff",
            accentSecondary: "#cc6d00",
            ok: "#6f894e",
            warn: "#77713f",
            err: "#c84053",
            info: "#4d699b",
            purple: "#624c83",
            cyan: "#597b75",
        },
    ),

    // ── GitHub, Monokai, Material, Ayu, High Contrast ──────────────────────
    makeTheme(
        "github-dark",
        "GitHub Dark",
        "GitHub",
        "dark",
        "GitHub Primer",
        "MIT",
        "Familiar neutral charcoal developer palette.",
        {
            bgCanvas: "#0d1117",
            bgSurface: "#161b22",
            bgSubtle: "#21262d",
            bgElevated: "#1c2128",
            bgHover: "#30363d",
            borderSubtle: "#30363d",
            borderStrong: "#484f58",
            textPrimary: "#e6edf3",
            textSecondary: "#b1bac4",
            textMuted: "#8b949e",
            accent: "#58a6ff",
            accentHover: "#79c0ff",
            accentFg: "#0d1117",
            accentSecondary: "#bc8cff",
            ok: "#3fb950",
            warn: "#d29922",
            err: "#f85149",
            info: "#58a6ff",
            purple: "#bc8cff",
            cyan: "#39c5cf",
        },
    ),
    makeTheme(
        "github-light",
        "GitHub Light",
        "GitHub",
        "light",
        "GitHub Primer",
        "MIT",
        "Crisp white and cool-gray developer UI.",
        {
            bgCanvas: "#f6f8fa",
            bgSurface: "#ffffff",
            bgSubtle: "#eff2f5",
            bgElevated: "#ffffff",
            bgHover: "#eaeef2",
            borderSubtle: "#d0d7de",
            borderStrong: "#afb8c1",
            textPrimary: "#1f2328",
            textSecondary: "#424a53",
            textMuted: "#656d76",
            accent: "#0969da",
            accentHover: "#0550ae",
            accentFg: "#ffffff",
            accentSecondary: "#8250df",
            ok: "#1a7f37",
            warn: "#9a6700",
            err: "#cf222e",
            info: "#0969da",
            purple: "#8250df",
            cyan: "#1b7c83",
        },
    ),
    makeTheme(
        "monokai-pro",
        "Monokai Pro",
        "Monokai",
        "dark",
        "Wimer Hazenberg",
        "Custom",
        "Warm obsidian classic with vibrant amber, mint, and magenta highlights.",
        {
            bgCanvas: "#2d2a2e",
            bgSurface: "#221f22",
            bgSubtle: "#383539",
            bgElevated: "#333034",
            bgHover: "#49464b",
            borderSubtle: "#403e41",
            borderStrong: "#5b595c",
            textPrimary: "#fcfcfa",
            textSecondary: "#c1c0c0",
            textMuted: "#939293",
            accent: "#ffd866",
            accentHover: "#fc9867",
            accentFg: "#221f22",
            accentSecondary: "#ab9df2",
            ok: "#a9dc76",
            warn: "#ffd866",
            err: "#ff6188",
            info: "#78dce8",
            purple: "#ab9df2",
            cyan: "#78dce8",
        },
    ),
    makeTheme(
        "material-palenight",
        "Material Palenight",
        "Material",
        "dark",
        "Mattia Astorino",
        "MIT",
        "Deep purple-slate Material editor aesthetic.",
        {
            bgCanvas: "#292d3e",
            bgSurface: "#232635",
            bgSubtle: "#34394e",
            bgElevated: "#2f3447",
            bgHover: "#434963",
            borderSubtle: "#3a3f58",
            borderStrong: "#545b7c",
            textPrimary: "#a6accd",
            textSecondary: "#959dcb",
            textMuted: "#676e95",
            accent: "#82aaff",
            accentHover: "#c792ea",
            accentFg: "#1b1e2b",
            accentSecondary: "#c792ea",
            ok: "#c3e88d",
            warn: "#ffcb6b",
            err: "#f07178",
            info: "#89ddff",
            purple: "#c792ea",
            cyan: "#89ddff",
        },
    ),
    makeTheme(
        "ayu-dark",
        "Ayu Dark",
        "Ayu",
        "dark",
        "Ike Ku",
        "MIT",
        "Minimal deep-ink dark theme with luminous golden accents.",
        {
            bgCanvas: "#0b0e14",
            bgSurface: "#0f131a",
            bgSubtle: "#171c26",
            bgElevated: "#151a24",
            bgHover: "#1f2633",
            borderSubtle: "#1c222d",
            borderStrong: "#313a4a",
            textPrimary: "#bfbdb6",
            textSecondary: "#9e9c95",
            textMuted: "#6c7380",
            accent: "#e6b450",
            accentHover: "#ffb454",
            accentFg: "#0b0e14",
            accentSecondary: "#59c2ff",
            ok: "#aad94c",
            warn: "#ffb454",
            err: "#f07178",
            info: "#59c2ff",
            purple: "#d2a6ff",
            cyan: "#95e6cb",
        },
    ),
    makeTheme(
        "ayu-mirage",
        "Ayu Mirage",
        "Ayu",
        "dark",
        "Ike Ku",
        "MIT",
        "Mid-tone navy Ayu variant with soft tangerine highlights.",
        {
            bgCanvas: "#1f2430",
            bgSurface: "#1a1e29",
            bgSubtle: "#282e3d",
            bgElevated: "#252b39",
            bgHover: "#333b4d",
            borderSubtle: "#2e3546",
            borderStrong: "#475266",
            textPrimary: "#cccac2",
            textSecondary: "#adaaa0",
            textMuted: "#707a8c",
            accent: "#ffcc66",
            accentHover: "#ffad66",
            accentFg: "#171b24",
            accentSecondary: "#73d0ff",
            ok: "#d5ff80",
            warn: "#ffd173",
            err: "#f28779",
            info: "#73d0ff",
            purple: "#dfbfff",
            cyan: "#95e6cb",
        },
    ),
    makeTheme(
        "ayu-light",
        "Ayu Light",
        "Ayu",
        "light",
        "Ike Ku",
        "MIT",
        "Crisp bright daylight Ayu theme with burnt-orange accent.",
        {
            bgCanvas: "#f8f9fa",
            bgSurface: "#ffffff",
            bgSubtle: "#eff0f2",
            bgElevated: "#ffffff",
            bgHover: "#e5e7eb",
            borderSubtle: "#e0e3e7",
            borderStrong: "#c5cad1",
            textPrimary: "#5c6166",
            textSecondary: "#6c7278",
            textMuted: "#8a9199",
            accent: "#ff9940",
            accentHover: "#fa8d3e",
            accentFg: "#1f2430",
            accentSecondary: "#399ee6",
            ok: "#86b300",
            warn: "#f2ae49",
            err: "#f07171",
            info: "#399ee6",
            purple: "#a37acc",
            cyan: "#4cbf99",
        },
    ),
    makeTheme(
        "high-contrast-dark",
        "High Contrast Dark",
        "Accessibility",
        "dark",
        "Sentinel Accessibility",
        "MIT",
        "WCAG AAA pure-black dark surface with maximum edge clarity.",
        {
            bgCanvas: "#000000",
            bgSurface: "#0b0b0c",
            bgSubtle: "#161618",
            bgElevated: "#121214",
            bgHover: "#222226",
            borderSubtle: "#52525b",
            borderStrong: "#e4e4e7",
            textPrimary: "#ffffff",
            textSecondary: "#f4f4f5",
            textMuted: "#c4c4cc",
            accent: "#60a5fa",
            accentHover: "#93c5fd",
            accentFg: "#000000",
            accentSecondary: "#facc15",
            ok: "#4ade80",
            warn: "#facc15",
            err: "#f87171",
            info: "#60a5fa",
            purple: "#d8b4fe",
            cyan: "#22d3ee",
        },
    ),
    makeTheme(
        "high-contrast-light",
        "High Contrast Light",
        "Accessibility",
        "light",
        "Sentinel Accessibility",
        "MIT",
        "WCAG AAA crisp white surface with bold black dividers.",
        {
            bgCanvas: "#ffffff",
            bgSurface: "#ffffff",
            bgSubtle: "#f4f4f5",
            bgElevated: "#ffffff",
            bgHover: "#e4e4e7",
            borderSubtle: "#27272a",
            borderStrong: "#000000",
            textPrimary: "#000000",
            textSecondary: "#18181b",
            textMuted: "#3f3f46",
            accent: "#0038d1",
            accentHover: "#002699",
            accentFg: "#ffffff",
            accentSecondary: "#7e22ce",
            ok: "#14532d",
            warn: "#854d0e",
            err: "#991b1b",
            info: "#1d4ed8",
            purple: "#6b21a8",
            cyan: "#0e7490",
        },
    ),
];

// ── Color Math & WCAG Contrast Utilities ─────────────────────────────────────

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

export const DEFAULT_THEME: ThemeDefinition = BUILTIN_THEMES[0] as ThemeDefinition;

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
