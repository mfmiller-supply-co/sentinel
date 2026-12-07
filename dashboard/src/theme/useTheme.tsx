import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { shellApi } from "../api/shellApi";
import type { CustomThemeRecord } from "../api/typesDomain";
import {
    CORE_SKINS,
    DEFAULT_SKIN,
    DEFAULT_SKIN_ID,
    applySkinToDocument,
    normalizeSkinDefinition,
    type SentinelSkinDefinition,
} from "../skins/skinCore";
import {
    CORE_THEMES,
    DEFAULT_APPEARANCE,
    DEFAULT_LIGHT_THEME,
    DEFAULT_THEME,
    applyThemeToDocument,
    type AppearanceConfig,
    type BackgroundPattern,
    type ThemeDefinition,
    type ThemePaletteCore,
} from "./themeCore";

const APPEARANCE_STORAGE_KEY = "sentinel.appearance.v1";

function appearanceStorageKey(userId?: string | null): string {
    return userId ? `sentinel.appearance.v2.${userId}` : APPEARANCE_STORAGE_KEY;
}

function loadLocalAppearance(userId?: string | null): AppearanceConfig {
    try {
        const raw =
            localStorage.getItem(appearanceStorageKey(userId)) ??
            (!userId ? localStorage.getItem(APPEARANCE_STORAGE_KEY) : null);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<AppearanceConfig>;
            return { ...DEFAULT_APPEARANCE, ...parsed };
        }
    } catch {
        // ignore
    }
    return DEFAULT_APPEARANCE;
}

function customRecordToTheme(rec: CustomThemeRecord): ThemeDefinition {
    const base = rec.base_mode === "light" ? DEFAULT_LIGHT_THEME : DEFAULT_THEME;
    const p = rec.palette ?? {};
    const palette: ThemePaletteCore = {
        bgCanvas: p.bgCanvas ?? p.bg0 ?? base.palette.bgCanvas,
        bgSurface: p.bgSurface ?? p.bg1 ?? base.palette.bgSurface,
        bgSubtle: p.bgSubtle ?? p.bg2 ?? base.palette.bgSubtle,
        bgElevated: p.bgElevated ?? p.bg2 ?? base.palette.bgElevated,
        bgHover: p.bgHover ?? p.bg3 ?? base.palette.bgHover,
        borderSubtle: p.borderSubtle ?? p.border ?? base.palette.borderSubtle,
        borderStrong: p.borderStrong ?? base.palette.borderStrong,
        textPrimary: p.textPrimary ?? p.fg ?? base.palette.textPrimary,
        textSecondary: p.textSecondary ?? base.palette.textSecondary,
        textMuted: p.textMuted ?? base.palette.textMuted,
        accent: p.accent ?? base.palette.accent,
        accentHover: p.accentHover ?? base.palette.accentHover,
        accentFg: p.accentFg ?? base.palette.accentFg,
        accentSecondary: p.accentSecondary ?? base.palette.accentSecondary,
        ok: p.ok ?? base.palette.ok,
        warn: p.warn ?? base.palette.warn,
        err: p.err ?? base.palette.err,
        info: p.info ?? base.palette.info,
        purple: p.purple ?? base.palette.purple,
        cyan: p.cyan ?? base.palette.cyan,
    };

    return {
        id: rec.id,
        name: rec.name,
        family: "Custom",
        mode: rec.base_mode === "light" ? "light" : "dark",
        author: rec.author ?? "Personal",
        license: rec.license ?? "Custom",
        description: "User-defined custom Sentinel theme.",
        builtin: false,
        palette,
        customTokens: rec.tokens,
    };
}

interface ThemeContextValue {
    appearance: AppearanceConfig;
    allThemes: ThemeDefinition[];
    activeTheme: ThemeDefinition;
    allSkins: SentinelSkinDefinition[];
    activeSkin: SentinelSkinDefinition;
    workspaceOverrideThemeId: string | null;
    setWorkspaceOverrideThemeId: (id: string | null) => void;
    updateAppearance: (patch: Partial<AppearanceConfig>) => void;
    selectTheme: (themeId: string) => void;
    selectSkin: (skinId: string, useSkinPalette?: boolean) => void;
    toggleFavoriteTheme: (themeId: string) => void;
    saveCustomTheme: (rec: CustomThemeRecord) => Promise<CustomThemeRecord>;
    deleteCustomTheme: (id: string) => Promise<void>;
    saveCustomSkin: (skin: SentinelSkinDefinition) => Promise<SentinelSkinDefinition>;
    deleteCustomSkin: (id: string) => Promise<void>;
    isSaving: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function ThemeProviderInner({
    authenticated,
    userId,
    children,
}: {
    authenticated: boolean;
    userId: string | null;
    children: ReactNode;
}) {
    const queryClient = useQueryClient();
    const [localAppearance, setLocalAppearance] = useState<AppearanceConfig>(() =>
        loadLocalAppearance(userId),
    );
    const [workspaceOverrideThemeId, setWorkspaceOverrideThemeId] = useState<string | null>(null);
    const [builtinThemes, setBuiltinThemes] = useState<ThemeDefinition[]>(CORE_THEMES);
    const [builtinSkins, setBuiltinSkins] = useState<SentinelSkinDefinition[]>(CORE_SKINS);
    const [catalogsLoaded, setCatalogsLoaded] = useState(false);
    const [systemDark, setSystemDark] = useState<boolean>(() =>
        typeof window !== "undefined" && typeof window.matchMedia === "function"
            ? window.matchMedia("(prefers-color-scheme: dark)").matches
            : true,
    );

    // Load the full 36-theme & 6-skin built-in catalogs asynchronously right after mount
    // so they never bloat the cold-load entry chunk (public/theme-init.js already paints
    // the active theme synchronously before React mounts).
    useEffect(() => {
        let cancelled = false;
        void Promise.all([import("./themes"), import("../skins/skins")])
            .then(([themeMod, skinMod]) => {
                if (cancelled) return;
                setBuiltinThemes(themeMod.BUILTIN_THEMES);
                setBuiltinSkins(skinMod.BUILTIN_SKINS);
                setCatalogsLoaded(true);
            })
            .catch(() => {
                if (!cancelled) setCatalogsLoaded(true);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const appearanceQueryKey = useMemo(
        () => ["preference", "appearance", userId ?? "anon"] as const,
        [userId],
    );

    const { data: remoteAppearance } = useQuery({
        queryKey: appearanceQueryKey,
        queryFn: () => shellApi.getPreference("appearance") as Promise<Partial<AppearanceConfig>>,
        enabled: authenticated,
        staleTime: 60_000,
    });

    const { data: customThemeRecords = [] } = useQuery({
        queryKey: ["custom-themes"],
        queryFn: shellApi.listCustomThemes,
        enabled: authenticated,
        staleTime: 60_000,
    });

    const { data: customSkinRaw = [] } = useQuery({
        queryKey: ["custom-skins"],
        queryFn: shellApi.listCustomSkins,
        enabled: authenticated,
        staleTime: 60_000,
    });

    const appearance: AppearanceConfig = useMemo(
        () => ({
            ...DEFAULT_APPEARANCE,
            ...localAppearance,
            ...(remoteAppearance && Object.keys(remoteAppearance).length > 0 ? remoteAppearance : {}),
        }),
        [localAppearance, remoteAppearance],
    );

    const allThemes = useMemo<ThemeDefinition[]>(() => {
        const custom = customThemeRecords.map(customRecordToTheme);
        return [...builtinThemes, ...custom];
    }, [builtinThemes, customThemeRecords]);

    const allSkins = useMemo<SentinelSkinDefinition[]>(() => {
        const custom = customSkinRaw
            .map((item) => normalizeSkinDefinition(item))
            .filter((s): s is SentinelSkinDefinition => s !== null);
        const byId = new Map<string, SentinelSkinDefinition>();
        for (const s of builtinSkins) byId.set(s.id, s);
        for (const s of custom) byId.set(s.id, { ...s, builtin: false });
        return Array.from(byId.values());
    }, [builtinSkins, customSkinRaw]);

    const matchedSkin = useMemo<SentinelSkinDefinition | null>(() => {
        const wanted = appearance.skin_id ?? DEFAULT_SKIN_ID;
        return allSkins.find((s) => s.id === wanted) ?? null;
    }, [allSkins, appearance.skin_id]);

    const activeSkin = matchedSkin ?? DEFAULT_SKIN;

    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
            return;
        }
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
        media.addEventListener("change", onChange);
        return () => media.removeEventListener("change", onChange);
    }, []);

    const effectiveThemeId = useMemo(() => {
        if (workspaceOverrideThemeId) {
            return workspaceOverrideThemeId;
        }
        if (appearance.follow_system) {
            return systemDark ? appearance.dark_theme_id : appearance.light_theme_id;
        }
        return appearance.theme_id;
    }, [
        workspaceOverrideThemeId,
        appearance.follow_system,
        appearance.dark_theme_id,
        appearance.light_theme_id,
        appearance.theme_id,
        systemDark,
    ]);

    const matchedTheme = useMemo(
        () => allThemes.find((t) => t.id === effectiveThemeId) ?? null,
        [allThemes, effectiveThemeId],
    );

    const activeTheme = matchedTheme ?? DEFAULT_THEME;

    useEffect(() => {
        // Avoid overwriting CSS variables painted synchronously by public/theme-init.js
        // while a non-default built-in theme or skin is still loading asynchronously.
        if (!catalogsLoaded && (!matchedTheme || !matchedSkin)) {
            return;
        }
        const useSkinPalette = appearance.use_skin_palette !== false && Boolean(activeSkin.palette);
        const effectiveTheme: ThemeDefinition = useSkinPalette
            ? {
                  ...activeTheme,
                  mode: activeSkin.baseMode ?? activeTheme.mode,
                  palette: { ...activeTheme.palette, ...activeSkin.palette },
              }
            : activeTheme;

        const skinIsCustom = activeSkin.id !== DEFAULT_SKIN_ID;
        const standardPattern: BackgroundPattern =
            activeSkin.layout.pattern === "dot-matrix" ||
            activeSkin.layout.pattern === "grid" ||
            activeSkin.layout.pattern === "crosshatch" ||
            activeSkin.layout.pattern === "blueprint" ||
            activeSkin.layout.pattern === "diagonal" ||
            activeSkin.layout.pattern === "hex" ||
            activeSkin.layout.pattern === "scanlines" ||
            activeSkin.layout.pattern === "aura" ||
            activeSkin.layout.pattern === "none"
                ? activeSkin.layout.pattern
                : (appearance.background_pattern ?? "dot-matrix");

        const effectiveAppearance: AppearanceConfig = skinIsCustom
            ? {
                  ...appearance,
                  radius_scale: activeSkin.layout.radiusScale ?? appearance.radius_scale,
                  density: activeSkin.layout.density ?? appearance.density,
                  shadow_strength: activeSkin.layout.shadowStrength ?? appearance.shadow_strength,
                  border_width: activeSkin.layout.borderWidth ?? appearance.border_width,
                  font_family: activeSkin.layout.fontFamily ?? appearance.font_family,
                  mono_font_family: activeSkin.layout.monoFontFamily ?? appearance.mono_font_family,
                  background_pattern: standardPattern,
              }
            : appearance;

        applyThemeToDocument(effectiveTheme, effectiveAppearance);
        applySkinToDocument(activeSkin);
        try {
            const json = JSON.stringify(appearance);
            localStorage.setItem(appearanceStorageKey(userId), json);
            localStorage.setItem(APPEARANCE_STORAGE_KEY, json);
        } catch {
            // ignore
        }
    }, [activeSkin, activeTheme, appearance, catalogsLoaded, matchedSkin, matchedTheme, userId]);

    const persistMutation = useMutation({
        mutationFn: (next: AppearanceConfig) => shellApi.putPreference("appearance", next),
        onSuccess: (_data, next) => {
            queryClient.setQueryData(appearanceQueryKey, next);
        },
    });

    const updateAppearance = useCallback(
        (patch: Partial<AppearanceConfig>) => {
            const next: AppearanceConfig = { ...appearance, ...patch };
            setLocalAppearance(next);
            try {
                const json = JSON.stringify(next);
                localStorage.setItem(appearanceStorageKey(userId), json);
                localStorage.setItem(APPEARANCE_STORAGE_KEY, json);
            } catch {
                // ignore
            }
            if (authenticated) {
                queryClient.setQueryData(appearanceQueryKey, next);
                persistMutation.mutate(next);
            }
        },
        [appearance, appearanceQueryKey, authenticated, persistMutation, queryClient, userId],
    );

    const selectTheme = useCallback(
        (themeId: string) => {
            const chosen = allThemes.find((t) => t.id === themeId);
            if (!chosen) return;
            const patch: Partial<AppearanceConfig> = {
                theme_id: chosen.id,
                follow_system: false,
            };
            if (chosen.mode === "dark") {
                patch.dark_theme_id = chosen.id;
            } else {
                patch.light_theme_id = chosen.id;
            }
            updateAppearance(patch);
        },
        [allThemes, updateAppearance],
    );

    const selectSkin = useCallback(
        (skinId: string, useSkinPalette?: boolean) => {
            const chosen = allSkins.find((s) => s.id === skinId);
            if (!chosen) return;
            const patch: Partial<AppearanceConfig> = {
                skin_id: chosen.id,
            };
            if (typeof useSkinPalette === "boolean") {
                patch.use_skin_palette = useSkinPalette;
            } else if (chosen.palette) {
                patch.use_skin_palette = true;
            }
            updateAppearance(patch);
        },
        [allSkins, updateAppearance],
    );

    const toggleFavoriteTheme = useCallback(
        (themeId: string) => {
            const current = appearance.favorite_themes ?? [];
            const next = current.includes(themeId)
                ? current.filter((id) => id !== themeId)
                : [themeId, ...current];
            updateAppearance({ favorite_themes: next });
        },
        [appearance.favorite_themes, updateAppearance],
    );

    const saveCustomTheme = useCallback(
        async (rec: CustomThemeRecord) => {
            const saved = await shellApi.upsertCustomTheme(rec);
            await queryClient.invalidateQueries({ queryKey: ["custom-themes"] });
            return saved;
        },
        [queryClient],
    );

    const deleteCustomTheme = useCallback(
        async (id: string) => {
            await shellApi.deleteCustomTheme(id);
            await queryClient.invalidateQueries({ queryKey: ["custom-themes"] });
        },
        [queryClient],
    );

    const saveCustomSkin = useCallback(
        async (skin: SentinelSkinDefinition) => {
            const savedRaw = await shellApi.saveCustomSkin(skin);
            const saved = normalizeSkinDefinition(savedRaw) ?? skin;
            await queryClient.invalidateQueries({ queryKey: ["custom-skins"] });
            return saved;
        },
        [queryClient],
    );

    const deleteCustomSkin = useCallback(
        async (id: string) => {
            await shellApi.deleteCustomSkin(id);
            await queryClient.invalidateQueries({ queryKey: ["custom-skins"] });
            if (appearance.skin_id === id) {
                updateAppearance({ skin_id: DEFAULT_SKIN_ID });
            }
        },
        [appearance.skin_id, queryClient, updateAppearance],
    );

    const value = useMemo<ThemeContextValue>(
        () => ({
            appearance,
            allThemes,
            activeTheme,
            allSkins,
            activeSkin,
            workspaceOverrideThemeId,
            setWorkspaceOverrideThemeId,
            updateAppearance,
            selectTheme,
            selectSkin,
            toggleFavoriteTheme,
            saveCustomTheme,
            deleteCustomTheme,
            saveCustomSkin,
            deleteCustomSkin,
            isSaving: persistMutation.isPending,
        }),
        [
            appearance,
            allThemes,
            activeTheme,
            allSkins,
            activeSkin,
            workspaceOverrideThemeId,
            updateAppearance,
            selectTheme,
            selectSkin,
            toggleFavoriteTheme,
            saveCustomTheme,
            deleteCustomTheme,
            saveCustomSkin,
            deleteCustomSkin,
            persistMutation.isPending,
        ],
    );

    return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function ThemeProvider({
    authenticated,
    userId = null,
    children,
}: {
    authenticated: boolean;
    userId?: string | null;
    children: ReactNode;
}) {
    return (
        <ThemeProviderInner key={userId ?? "anon"} authenticated={authenticated} userId={userId}>
            {children}
        </ThemeProviderInner>
    );
}

export function useTheme(): ThemeContextValue {
    const ctx = use(ThemeContext);
    if (!ctx) {
        return {
            appearance: DEFAULT_APPEARANCE,
            allThemes: CORE_THEMES,
            activeTheme: DEFAULT_THEME,
            allSkins: CORE_SKINS,
            activeSkin: DEFAULT_SKIN,
            workspaceOverrideThemeId: null,
            setWorkspaceOverrideThemeId: () => undefined,
            updateAppearance: () => undefined,
            selectTheme: () => undefined,
            selectSkin: () => undefined,
            toggleFavoriteTheme: () => undefined,
            saveCustomTheme: async (r) => r,
            deleteCustomTheme: async () => undefined,
            saveCustomSkin: async (s) => s,
            deleteCustomSkin: async () => undefined,
            isSaving: false,
        };
    }
    return ctx;
}
