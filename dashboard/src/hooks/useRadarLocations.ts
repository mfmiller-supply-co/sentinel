import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";

export type SavedRadarLocationKind = "location" | "station";

export interface SavedRadarLocation {
    id: string;
    name: string;
    label: string;
    latitude: number;
    longitude: number;
    kind: SavedRadarLocationKind;
    stationId?: string;
    icon: string;
}

const PREF_KEY = "radar_locations";

function parseSavedLocations(raw: unknown): SavedRadarLocation[] {
    if (!raw || typeof raw !== "object") return [];
    const list = Array.isArray(raw)
        ? raw
        : Array.isArray((raw as { locations?: unknown }).locations)
          ? (raw as { locations: unknown[] }).locations
          : [];
    const out: SavedRadarLocation[] = [];
    for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        if (
            typeof obj.id !== "string" ||
            !obj.id.trim() ||
            typeof obj.latitude !== "number" ||
            typeof obj.longitude !== "number" ||
            !Number.isFinite(obj.latitude) ||
            !Number.isFinite(obj.longitude)
        ) {
            continue;
        }
        out.push({
            id: obj.id,
            name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "Saved Pin",
            label: typeof obj.label === "string" ? obj.label : "",
            latitude: obj.latitude,
            longitude: obj.longitude,
            kind: obj.kind === "station" ? "station" : "location",
            stationId:
                typeof obj.stationId === "string" && obj.stationId.trim() ? obj.stationId.trim() : undefined,
            icon: typeof obj.icon === "string" && obj.icon.trim() ? obj.icon : "📍",
        });
    }
    return out;
}

/**
 * Household-synced saved radar locations & future Personal Weather Station pins.
 * Persisted in Sentinel's server preferences (`radar_locations`) so locations added
 * on mobile immediately sync across desktop, tablet, and wall kiosks.
 */
export function useRadarLocations() {
    const qc = useQueryClient();

    const query = useQuery({
        queryKey: ["preference", PREF_KEY],
        queryFn: () => api.getPreference(PREF_KEY),
        staleTime: 5 * 60_000,
        retry: false,
    });

    const locations = useMemo(() => parseSavedLocations(query.data), [query.data]);

    const saveMutation = useMutation({
        mutationFn: (next: SavedRadarLocation[]) => api.putPreference(PREF_KEY, { locations: next }),
        onMutate: async (next) => {
            await qc.cancelQueries({ queryKey: ["preference", PREF_KEY] });
            const prev = qc.getQueryData(["preference", PREF_KEY]);
            qc.setQueryData(["preference", PREF_KEY], { locations: next });
            return { prev };
        },
        onError: (_err, _next, ctx) => {
            if (ctx?.prev !== undefined) {
                qc.setQueryData(["preference", PREF_KEY], ctx.prev);
            }
        },
        onSettled: () => {
            void qc.invalidateQueries({ queryKey: ["preference", PREF_KEY] });
        },
    });

    const addLocation = useCallback(
        (input: Omit<SavedRadarLocation, "id">) => {
            const id =
                typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                    ? crypto.randomUUID()
                    : `loc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const entry: SavedRadarLocation = { ...input, id };
            saveMutation.mutate([...locations, entry]);
            return entry;
        },
        [locations, saveMutation],
    );

    const updateLocation = useCallback(
        (id: string, patch: Partial<Omit<SavedRadarLocation, "id">>) => {
            saveMutation.mutate(locations.map((loc) => (loc.id === id ? { ...loc, ...patch } : loc)));
        },
        [locations, saveMutation],
    );

    const removeLocation = useCallback(
        (id: string) => {
            saveMutation.mutate(locations.filter((loc) => loc.id !== id));
        },
        [locations, saveMutation],
    );

    return {
        locations,
        isLoading: query.isLoading,
        isSaving: saveMutation.isPending,
        addLocation,
        updateLocation,
        removeLocation,
    };
}
