import { useSyncExternalStore } from "react";
import type { LucideIcon } from "lucide-react";
import { NAV_ITEMS } from "../navigation/registry";

export interface MobileExperiencePrefs {
    hapticsEnabled: boolean;
    pullToRefreshEnabled: boolean;
    edgeSwipeBackEnabled: boolean;
    voiceReadbackEnabled: boolean;
    dockPaths: string[];
    dockVersion?: number;
    primaryThermostatId?: string | null;
}

export interface DockCandidate {
    path: string;
    label: string;
    exact: boolean;
    description: string;
    icon: LucideIcon;
}

const STORAGE_KEY = "sentinel.mobile.prefs.v1";
const CURRENT_DOCK_VERSION = 2;

const LEGACY_DEFAULT_DOCK_PATHS: readonly string[] = ["/", "/security", "/assistant", "/lights"];
export const DEFAULT_DOCK_PATHS: readonly string[] = ["/", "/house/twin", "/security", "/lights"];

export const ALL_DOCK_CANDIDATES: readonly DockCandidate[] = NAV_ITEMS.filter(
    (item) => item.dockable && (!item.devOnly || import.meta.env.DEV),
).map((item) => ({
    path: item.path,
    label: item.shortLabel,
    exact: item.path === "/",
    description: item.description,
    icon: item.icon,
}));

const ALLOWED_DOCK_PATH_SET = new Set<string>(ALL_DOCK_CANDIDATES.map((c) => c.path));

const DEFAULT_PREFS: MobileExperiencePrefs = {
    hapticsEnabled: true,
    pullToRefreshEnabled: true,
    edgeSwipeBackEnabled: true,
    voiceReadbackEnabled: false,
    dockPaths: [...DEFAULT_DOCK_PATHS],
    dockVersion: CURRENT_DOCK_VERSION,
    primaryThermostatId: null,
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
            primaryThermostatId:
                typeof parsed.primaryThermostatId === "string" && parsed.primaryThermostatId.length > 0
                    ? parsed.primaryThermostatId
                    : null,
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
        ...(typeof rec.primaryThermostatId === "string" || rec.primaryThermostatId === null
            ? { primaryThermostatId: rec.primaryThermostatId }
            : {}),
    });
}

/**
 * Picks which thermostat to feature on the Home screen:
 * 1. Explicit user-selected `preferredId` (if still present).
 * 2. Smart default preferring "main / first / 1st / living / primary" zones over downstairs/basement.
 * 3. First thermostat in list.
 */
export function pickPrimaryThermostat<T extends { id: string; name: string }>(
    thermostats: readonly T[],
    preferredId?: string | null,
): T | null {
    if (thermostats.length === 0) return null;
    if (preferredId) {
        const exact = thermostats.find((t) => t.id === preferredId);
        if (exact) return exact;
    }
    const score = (name: string): number => {
        const lower = name.toLowerCase();
        if (/\b(main|primary|living|first|1st)\b/.test(lower)) return 3;
        if (/\b(downstairs|basement|lower|garage|guest|attic)\b/.test(lower)) return 0;
        return 1;
    };
    let best = thermostats[0] ?? null;
    let bestScore = best ? score(best.name) : -1;
    for (let i = 1; i < thermostats.length; i++) {
        const candidate = thermostats[i];
        if (!candidate) continue;
        const s = score(candidate.name);
        if (s > bestScore) {
            best = candidate;
            bestScore = s;
        }
    }
    return best;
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
