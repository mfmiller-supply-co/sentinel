import { useSyncExternalStore } from "react";

export interface MobileExperiencePrefs {
    hapticsEnabled: boolean;
    pullToRefreshEnabled: boolean;
    edgeSwipeBackEnabled: boolean;
    voiceReadbackEnabled: boolean;
    dockPaths: string[];
    dockVersion?: number;
}

const STORAGE_KEY = "sentinel.mobile.prefs.v1";
const CURRENT_DOCK_VERSION = 2;

const LEGACY_DEFAULT_DOCK_PATHS: readonly string[] = ["/", "/security", "/assistant", "/lights"];
export const DEFAULT_DOCK_PATHS: readonly string[] = ["/", "/house/twin", "/security", "/lights"];

export const ALL_DOCK_CANDIDATES = [
    { path: "/", label: "Home", exact: true, description: "Household dashboard & quick controls" },
    {
        path: "/house/twin",
        label: "3D House",
        exact: false,
        description: "Interactive 3D home model, live cameras, lights & motion replay",
    },
    { path: "/security", label: "Cameras", exact: false, description: "Live cameras, timelines & doorbell" },
    { path: "/assistant", label: "AI", exact: false, description: "Sentinel AI chat, voice & task mode" },
    { path: "/lights", label: "Lights", exact: false, description: "Rooms, dimmers, color & scenes" },
    {
        path: "/climate",
        label: "Climate",
        exact: false,
        description: "Thermostats & room temperature sensors",
    },
    {
        path: "/weather",
        label: "Weather",
        exact: false,
        description: "10-day forecast, AQI, NWS alerts & local weather station",
    },
    {
        path: "/radar",
        label: "Radar",
        exact: false,
        description: "Full-screen NOAA NEXRAD + HRRR forecast radar & overlays",
    },
    {
        path: "/appliances",
        label: "Devices",
        exact: false,
        description: "Hatch sleep machine, plugs & purifiers",
    },
    {
        path: "/trust",
        label: "Firewall",
        exact: false,
        description: "UniFi Zone Policy Firewall & quarantine",
    },
    {
        path: "/automations",
        label: "Rules",
        exact: false,
        description: "Smart recipes, solar rules & schedules",
    },
    { path: "/reader", label: "Reader", exact: false, description: "RSS feeds & offline saved articles" },
    { path: "/house", label: "House", exact: false, description: "Breakers, manuals & maintenance" },
    { path: "/network", label: "Network", exact: false, description: "UniFi gear, clients & Guest Wi-Fi" },
    { path: "/stats", label: "Stats", exact: false, description: "Household pulse & Home Wrapped" },
] as const;

const ALLOWED_DOCK_PATH_SET = new Set<string>(ALL_DOCK_CANDIDATES.map((c) => c.path));

const DEFAULT_PREFS: MobileExperiencePrefs = {
    hapticsEnabled: true,
    pullToRefreshEnabled: true,
    edgeSwipeBackEnabled: true,
    voiceReadbackEnabled: false,
    dockPaths: [...DEFAULT_DOCK_PATHS],
    dockVersion: CURRENT_DOCK_VERSION,
};

function isExactLegacyDefaultDock(paths: string[]): boolean {
    return (
        paths.length === LEGACY_DEFAULT_DOCK_PATHS.length &&
        LEGACY_DEFAULT_DOCK_PATHS.every((p, idx) => paths[idx] === p)
    );
}

function sanitizeDockPaths(raw: unknown, dockVersion?: number): string[] {
    if (!Array.isArray(raw)) return [...DEFAULT_DOCK_PATHS];
    const deduped: string[] = [];
    for (const item of raw) {
        if (typeof item === "string" && ALLOWED_DOCK_PATH_SET.has(item) && !deduped.includes(item)) {
            deduped.push(item);
        }
        if (deduped.length >= 4) break;
    }
    // Auto-promote 3D House into the bottom dock for users still on the unmodified legacy default dock
    if ((dockVersion ?? 1) < CURRENT_DOCK_VERSION && isExactLegacyDefaultDock(deduped)) {
        return [...DEFAULT_DOCK_PATHS];
    }
    for (const fallback of DEFAULT_DOCK_PATHS) {
        if (deduped.length >= 4) break;
        if (!deduped.includes(fallback)) deduped.push(fallback);
    }
    return deduped;
}

function readStoredPrefs(): MobileExperiencePrefs {
    if (typeof window === "undefined") return DEFAULT_PREFS;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return DEFAULT_PREFS;
        const parsed = JSON.parse(raw) as Partial<MobileExperiencePrefs>;
        return {
            hapticsEnabled: parsed.hapticsEnabled !== false,
            pullToRefreshEnabled: parsed.pullToRefreshEnabled !== false,
            edgeSwipeBackEnabled: parsed.edgeSwipeBackEnabled !== false,
            voiceReadbackEnabled: Boolean(parsed.voiceReadbackEnabled),
            dockPaths: sanitizeDockPaths(parsed.dockPaths, parsed.dockVersion),
            dockVersion: CURRENT_DOCK_VERSION,
        };
    } catch {
        return DEFAULT_PREFS;
    }
}

let currentPrefs: MobileExperiencePrefs = readStoredPrefs();
const listeners = new Set<() => void>();

function notify() {
    for (const listener of listeners) {
        listener();
    }
}

export function getMobilePrefs(): MobileExperiencePrefs {
    return currentPrefs;
}

export function updateMobilePrefs(patch: Partial<MobileExperiencePrefs>): MobileExperiencePrefs {
    const next: MobileExperiencePrefs = {
        ...currentPrefs,
        ...patch,
        dockPaths:
            patch.dockPaths !== undefined
                ? sanitizeDockPaths(patch.dockPaths, patch.dockVersion ?? CURRENT_DOCK_VERSION)
                : currentPrefs.dockPaths,
        dockVersion: CURRENT_DOCK_VERSION,
    };
    currentPrefs = next;
    if (typeof window !== "undefined") {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
            // ignore storage quota errors
        }
    }
    notify();
    return next;
}

export function hydrateMobilePrefsFromServer(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const rec = raw as Partial<MobileExperiencePrefs>;
    updateMobilePrefs({
        ...(typeof rec.hapticsEnabled === "boolean" ? { hapticsEnabled: rec.hapticsEnabled } : {}),
        ...(typeof rec.pullToRefreshEnabled === "boolean"
            ? { pullToRefreshEnabled: rec.pullToRefreshEnabled }
            : {}),
        ...(typeof rec.edgeSwipeBackEnabled === "boolean"
            ? { edgeSwipeBackEnabled: rec.edgeSwipeBackEnabled }
            : {}),
        ...(typeof rec.voiceReadbackEnabled === "boolean"
            ? { voiceReadbackEnabled: rec.voiceReadbackEnabled }
            : {}),
        ...(Array.isArray(rec.dockPaths)
            ? { dockPaths: rec.dockPaths, dockVersion: rec.dockVersion ?? 1 }
            : {}),
    });
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function useMobilePrefs(): MobileExperiencePrefs {
    return useSyncExternalStore(subscribe, getMobilePrefs, () => DEFAULT_PREFS);
}
