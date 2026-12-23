import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Resource } from "../api/client";

export const LIGHT_FLOORS_PREF_KEY = "light_room_floors";
export const LIGHT_FIXTURES_PREF_KEY = "light_room_fixtures";
export const LIGHT_FLOORS_QUERY_KEY = ["preference", LIGHT_FLOORS_PREF_KEY] as const;
export const LIGHT_FIXTURES_QUERY_KEY = ["preference", LIGHT_FIXTURES_PREF_KEY] as const;

export const DEFAULT_FLOOR_PRESETS = ["Main Floor", "Upstairs", "Basement", "Outside"] as const;

export interface LightFixtureGroup {
    id: string;
    name: string;
    light_ids: string[];
}

export interface SuggestedFixtureGroup {
    name: string;
    light_ids: string[];
}

function unwrapPreferenceValue(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== "object") return {};
    const obj = raw as Record<string, unknown>;
    if (obj.value && typeof obj.value === "object") {
        return obj.value as Record<string, unknown>;
    }
    return obj;
}

export function parseRoomFloorMap(raw: unknown): Record<string, string> {
    const container = unwrapPreferenceValue(raw);
    const mapRaw =
        container.floors && typeof container.floors === "object"
            ? (container.floors as Record<string, unknown>)
            : container;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(mapRaw)) {
        if (typeof v !== "string") continue;
        const cleanKey = k.trim().toLowerCase();
        const cleanVal = v.trim();
        if (cleanKey && cleanVal) {
            out[cleanKey] = cleanVal;
        }
    }
    return out;
}

export function parseRoomFixturesMap(raw: unknown): Record<string, LightFixtureGroup[]> {
    const container = unwrapPreferenceValue(raw);
    const mapRaw =
        container.fixtures && typeof container.fixtures === "object"
            ? (container.fixtures as Record<string, unknown>)
            : container;
    const out: Record<string, LightFixtureGroup[]> = {};
    for (const [k, v] of Object.entries(mapRaw)) {
        if (!Array.isArray(v)) continue;
        const cleanKey = k.trim().toLowerCase();
        if (!cleanKey) continue;
        const groups: LightFixtureGroup[] = [];
        for (const item of v) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const id = typeof rec.id === "string" ? rec.id.trim() : "";
            const name = typeof rec.name === "string" ? rec.name.trim() : "";
            const ids = Array.isArray(rec.light_ids)
                ? rec.light_ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
                : [];
            if (id && name && ids.length >= 2) {
                groups.push({ id, name, light_ids: Array.from(new Set(ids)) });
            }
        }
        if (groups.length > 0) {
            out[cleanKey] = groups;
        }
    }
    return out;
}

/**
 * Lightweight heuristic floor suggestion used only when a room has no saved floor yet.
 */
export function inferDefaultFloorForRoom(roomName: string): string {
    const n = roomName.trim().toLowerCase();
    if (
        n.includes("porch") ||
        n.includes("patio") ||
        n.includes("deck") ||
        n.includes("yard") ||
        n.includes("driveway") ||
        n.includes("outside") ||
        n.includes("exterior") ||
        n.includes("garage")
    ) {
        return "Outside";
    }
    if (n.includes("basement") || n.includes("gym") || n.includes("theater") || n.includes("cellar")) {
        return "Basement";
    }
    if (
        n.includes("master") ||
        n.includes("bedroom") ||
        n.includes("nursery") ||
        n.includes("guest") ||
        n.includes("upstairs") ||
        n.includes("loft")
    ) {
        return "Upstairs";
    }
    return "Main Floor";
}

/**
 * Detects 2+ ungrouped lights inside a room that share a clear numbering/directional prefix
 * (e.g., "Can 1", "Can 2", "Can 3" or "Island Pendant L", "Island Pendant R") so users can
 * bundle them into a single fixture slider in 1 tap.
 */
export function suggestFixtureGroups(
    lights: Resource[],
    existingFixtures: LightFixtureGroup[] = [],
): SuggestedFixtureGroup[] {
    const alreadyGrouped = new Set(existingFixtures.flatMap((f) => f.light_ids));
    const candidates = lights.filter((l) => !alreadyGrouped.has(l.id));
    if (candidates.length < 2) return [];

    const byPrefix = new Map<string, { label: string; ids: string[] }>();
    const suffixPattern =
        /[\s\-_]+(?:#?\d+|[lr]|left|right|north|south|east|west|nw|ne|sw|se|center|front|back|rear|top|bottom|a|b|c|d)$/i;

    for (const light of candidates) {
        let base = light.name.trim();
        // Strip up to 2 trailing directional/numeric tokens (e.g. "Can Center W" -> "Can")
        for (let pass = 0; pass < 2; pass++) {
            const stripped = base.replace(suffixPattern, "").trim();
            if (stripped.length >= 2 && stripped !== base) {
                base = stripped;
            } else {
                break;
            }
        }
        if (base === light.name.trim() || base.length < 2) continue;
        const key = base.toLowerCase();
        const entry = byPrefix.get(key) ?? { label: base, ids: [] };
        entry.ids.push(light.id);
        byPrefix.set(key, entry);
    }

    const suggestions: SuggestedFixtureGroup[] = [];
    for (const entry of byPrefix.values()) {
        if (entry.ids.length >= 2) {
            suggestions.push({
                name: entry.label,
                light_ids: entry.ids,
            });
        }
    }
    return suggestions.sort((a, b) => b.light_ids.length - a.light_ids.length);
}

export function useRoomFloors() {
    const qc = useQueryClient();
    const { data } = useQuery({
        queryKey: LIGHT_FLOORS_QUERY_KEY,
        queryFn: () => api.getPreference(LIGHT_FLOORS_PREF_KEY),
        staleTime: 60_000,
    });
    const floorMap = parseRoomFloorMap(data);

    const persistMutation = useMutation({
        mutationFn: async (next: Record<string, string>) => {
            await api.putPreference(LIGHT_FLOORS_PREF_KEY, { floors: next });
            return next;
        },
        onSuccess: (next) => {
            qc.setQueryData(LIGHT_FLOORS_QUERY_KEY, {
                key: LIGHT_FLOORS_PREF_KEY,
                value: { floors: next },
            });
        },
    });

    const setRoomFloor = async (roomKey: string, floorName: string) => {
        const cleanKey = roomKey.trim().toLowerCase();
        const cleanFloor = floorName.trim();
        if (!cleanKey) return;
        const next = { ...floorMap };
        if (!cleanFloor) {
            delete next[cleanKey];
        } else {
            next[cleanKey] = cleanFloor;
        }
        await persistMutation.mutateAsync(next);
    };

    return {
        floorMap,
        setRoomFloor,
        saving: persistMutation.isPending,
    };
}

export function useRoomFixtures() {
    const qc = useQueryClient();
    const { data } = useQuery({
        queryKey: LIGHT_FIXTURES_QUERY_KEY,
        queryFn: () => api.getPreference(LIGHT_FIXTURES_PREF_KEY),
        staleTime: 60_000,
    });
    const fixturesMap = parseRoomFixturesMap(data);

    const persistMutation = useMutation({
        mutationFn: async (next: Record<string, LightFixtureGroup[]>) => {
            await api.putPreference(LIGHT_FIXTURES_PREF_KEY, { fixtures: next });
            return next;
        },
        onSuccess: (next) => {
            qc.setQueryData(LIGHT_FIXTURES_QUERY_KEY, {
                key: LIGHT_FIXTURES_PREF_KEY,
                value: { fixtures: next },
            });
        },
    });

    const saveFixture = async (roomKey: string, name: string, lightIds: string[]) => {
        const cleanKey = roomKey.trim().toLowerCase();
        const cleanName = name.trim();
        const uniqueIds = Array.from(new Set(lightIds));
        if (!cleanKey || !cleanName || uniqueIds.length < 2) return;
        const existing = fixturesMap[cleanKey] ?? [];
        const idSet = new Set(uniqueIds);
        // Remove any overlapping light IDs from previous fixtures in this room
        const pruned = existing
            .map((f) => ({
                ...f,
                light_ids: f.light_ids.filter((id) => !idSet.has(id)),
            }))
            .filter((f) => f.light_ids.length >= 2);
        const created: LightFixtureGroup = {
            id: `fix-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: cleanName,
            light_ids: uniqueIds,
        };
        const next = {
            ...fixturesMap,
            [cleanKey]: [created, ...pruned],
        };
        await persistMutation.mutateAsync(next);
    };

    const removeFixture = async (roomKey: string, fixtureId: string) => {
        const cleanKey = roomKey.trim().toLowerCase();
        const existing = fixturesMap[cleanKey] ?? [];
        const filtered = existing.filter((f) => f.id !== fixtureId);
        const next = { ...fixturesMap };
        if (filtered.length === 0) {
            delete next[cleanKey];
        } else {
            next[cleanKey] = filtered;
        }
        await persistMutation.mutateAsync(next);
    };

    return {
        fixturesMap,
        saveFixture,
        removeFixture,
        saving: persistMutation.isPending,
    };
}
