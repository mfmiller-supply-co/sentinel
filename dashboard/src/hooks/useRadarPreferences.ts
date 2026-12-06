import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type { RadarBasemapStyle } from "../components/radarMapStyles";

export type RadarPrimaryLayerMode = "radar" | "echo_tops" | "precip_1h" | "precip_24h";
export type RadarTimelineMode = "combined" | "live" | "forecast" | "global";

export interface RadarLayerPreferences {
    basemap: RadarBasemapStyle;
    primaryMode: RadarPrimaryLayerMode;
    timelineMode: RadarTimelineMode;
    radarOpacity: number;
    playing: boolean;
    fastSpeed: boolean;
    showWarnings: boolean;
    showWindFlow: boolean;
    showTemps: boolean;
    showGoesIr: boolean;
    showGoesVis: boolean;
    showRangeRings: boolean;
    updatedAt?: number;
}

const PREF_KEY = "radar_layer_prefs";
const LOCAL_STORAGE_KEY = "sentinel.radar.layer_prefs.v1";

function defaultBasemapFromDom(): RadarBasemapStyle {
    if (typeof document !== "undefined" && document.documentElement.dataset.theme === "light") {
        return "light";
    }
    return "dark";
}

export function getDefaultRadarPreferences(): RadarLayerPreferences {
    return {
        basemap: defaultBasemapFromDom(),
        primaryMode: "radar",
        timelineMode: "combined",
        radarOpacity: 0.8,
        playing: true,
        fastSpeed: false,
        showWarnings: false,
        showWindFlow: false,
        showTemps: false,
        showGoesIr: false,
        showGoesVis: false,
        showRangeRings: true,
    };
}

function sanitizeRadarPreferences(raw: unknown, fallback: RadarLayerPreferences): RadarLayerPreferences {
    if (!raw || typeof raw !== "object") return fallback;
    const obj = raw as Record<string, unknown>;
    const basemap: RadarBasemapStyle =
        obj.basemap === "dark" ||
        obj.basemap === "light" ||
        obj.basemap === "streets" ||
        obj.basemap === "satellite"
            ? obj.basemap
            : fallback.basemap;
    const primaryMode: RadarPrimaryLayerMode =
        obj.primaryMode === "radar" ||
        obj.primaryMode === "echo_tops" ||
        obj.primaryMode === "precip_1h" ||
        obj.primaryMode === "precip_24h"
            ? obj.primaryMode
            : fallback.primaryMode;
    const timelineMode: RadarTimelineMode =
        obj.timelineMode === "combined" ||
        obj.timelineMode === "live" ||
        obj.timelineMode === "forecast" ||
        obj.timelineMode === "global"
            ? obj.timelineMode
            : fallback.timelineMode;
    const rawOpacity = typeof obj.radarOpacity === "number" ? obj.radarOpacity : fallback.radarOpacity;
    const radarOpacity = Number.isFinite(rawOpacity)
        ? Math.max(0.25, Math.min(1, Math.round(rawOpacity * 100) / 100))
        : fallback.radarOpacity;

    return {
        basemap,
        primaryMode,
        timelineMode,
        radarOpacity,
        playing: typeof obj.playing === "boolean" ? obj.playing : fallback.playing,
        fastSpeed: typeof obj.fastSpeed === "boolean" ? obj.fastSpeed : fallback.fastSpeed,
        showWarnings: typeof obj.showWarnings === "boolean" ? obj.showWarnings : fallback.showWarnings,
        showWindFlow: typeof obj.showWindFlow === "boolean" ? obj.showWindFlow : fallback.showWindFlow,
        showTemps: typeof obj.showTemps === "boolean" ? obj.showTemps : fallback.showTemps,
        showGoesIr: typeof obj.showGoesIr === "boolean" ? obj.showGoesIr : fallback.showGoesIr,
        showGoesVis: typeof obj.showGoesVis === "boolean" ? obj.showGoesVis : fallback.showGoesVis,
        showRangeRings:
            typeof obj.showRangeRings === "boolean" ? obj.showRangeRings : fallback.showRangeRings,
        updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : fallback.updatedAt,
    };
}

export function readCachedRadarPreferences(): RadarLayerPreferences {
    const defaults = getDefaultRadarPreferences();
    if (typeof window === "undefined") return defaults;
    try {
        const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
        if (!raw) return defaults;
        return sanitizeRadarPreferences(JSON.parse(raw), defaults);
    } catch {
        return defaults;
    }
}

function writeCachedRadarPreferences(prefs: RadarLayerPreferences): void {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
        // ignore quota or private-mode errors
    }
}

/**
 * Household-synced radar layer & display preferences.
 * - Reads synchronously from localStorage on frame 0 so MapLibre initializes with your exact
 *   saved basemap & overlays (zero double style-load flicker).
 * - Debounces writes to Sentinel's server preferences (`radar_layer_prefs`) so layer choices
 *   persist across iPhone, iPad, and desktop.
 */
export function useRadarPreferences() {
    const qc = useQueryClient();
    const [prefs, setPrefs] = useState<RadarLayerPreferences>(readCachedRadarPreferences);
    const localEditAtRef = useRef<number>(prefs.updatedAt ?? 0);
    const syncTimerRef = useRef<number | null>(null);

    const serverQuery = useQuery({
        queryKey: ["preference", PREF_KEY],
        queryFn: () => api.getPreference(PREF_KEY),
        staleTime: 5 * 60_000,
        gcTime: 30 * 60_000,
        retry: false,
    });

    const saveMutation = useMutation({
        mutationFn: (next: RadarLayerPreferences) => api.putPreference(PREF_KEY, next),
        onSuccess: (_res, next) => {
            qc.setQueryData(["preference", PREF_KEY], next);
        },
    });
    const saveMutRef = useRef(saveMutation.mutate);
    useEffect(() => {
        saveMutRef.current = saveMutation.mutate;
    }, [saveMutation.mutate]);

    // Hydrate from server if server has a newer saved preference from another device
    useEffect(() => {
        if (!serverQuery.data || typeof serverQuery.data !== "object") return;
        const incoming = sanitizeRadarPreferences(serverQuery.data, getDefaultRadarPreferences());
        const incomingTs = incoming.updatedAt ?? 0;
        if (incomingTs > localEditAtRef.current) {
            localEditAtRef.current = incomingTs;
            writeCachedRadarPreferences(incoming);
            setPrefs(incoming);
        }
    }, [serverQuery.data]);

    useEffect(() => {
        return () => {
            if (syncTimerRef.current !== null) {
                window.clearTimeout(syncTimerRef.current);
            }
        };
    }, []);

    const updatePrefs = useCallback(
        (
            patch:
                | Partial<RadarLayerPreferences>
                | ((prev: RadarLayerPreferences) => Partial<RadarLayerPreferences>),
        ) => {
            setPrefs((prev) => {
                const resolvedPatch = typeof patch === "function" ? patch(prev) : patch;
                const now = Date.now();
                const next: RadarLayerPreferences = { ...prev, ...resolvedPatch, updatedAt: now };
                localEditAtRef.current = now;
                writeCachedRadarPreferences(next);

                if (syncTimerRef.current !== null) {
                    window.clearTimeout(syncTimerRef.current);
                }
                syncTimerRef.current = window.setTimeout(() => {
                    syncTimerRef.current = null;
                    saveMutRef.current(next);
                }, 350);

                return next;
            });
        },
        [],
    );

    const resetPrefs = useCallback(() => {
        const fresh = { ...getDefaultRadarPreferences(), updatedAt: Date.now() };
        localEditAtRef.current = fresh.updatedAt;
        writeCachedRadarPreferences(fresh);
        setPrefs(fresh);
        saveMutRef.current(fresh);
    }, []);

    return {
        prefs,
        updatePrefs,
        resetPrefs,
        isSaving: saveMutation.isPending,
    };
}
