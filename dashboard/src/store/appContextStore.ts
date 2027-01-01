import { create } from "zustand";

export type AppContextEntityKind =
    | "room"
    | "device"
    | "camera"
    | "telemetry_section"
    | "house_asset"
    | "runbook_page"
    | "space"
    | "none";

export interface AppContextEntity {
    kind: AppContextEntityKind;
    id: string;
    label: string;
    subtitle?: string;
    metadata?: Record<string, string>;
}

export interface AppContextPayload {
    route: string;
    page_label: string;
    entity?: AppContextEntity | null;
}

export function buildContextFingerprint(spatialRoute: string, entity: AppContextEntity | null): string {
    return `${spatialRoute}::${entity?.kind ?? "none"}:${entity?.id ?? ""}`;
}

export function isAssistantOrApiRoute(pathname: string): boolean {
    return pathname.startsWith("/assistant") || pathname.startsWith("/ai-api");
}

function entityMatchesRoute(entity: AppContextEntity | null, pathname: string): boolean {
    if (!entity || !pathname) return false;
    switch (entity.kind) {
        case "room":
            return (
                pathname.startsWith("/lights") ||
                pathname.startsWith("/climate") ||
                pathname.startsWith("/spaces")
            );
        case "space":
            return pathname.startsWith("/spaces");
        case "device":
            if (pathname.startsWith("/resources/")) {
                return pathname === `/resources/${entity.id}`;
            }
            return pathname === "/resources";
        case "camera":
            return pathname.startsWith("/security");
        case "telemetry_section":
            return pathname.startsWith("/telemetry");
        case "house_asset":
            if (pathname.startsWith("/house/assets/")) {
                return pathname === `/house/assets/${entity.id}`;
            }
            return pathname === "/house" || pathname.startsWith("/house/");
        case "runbook_page":
            if (pathname.startsWith("/runbook/")) {
                return pathname === `/runbook/${entity.id}`;
            }
            return pathname === "/runbook";
        case "none":
            return false;
    }
}

interface AppContextState {
    currentRoute: string;
    spatialRoute: string;
    pageLabel: string;
    entity: AppContextEntity | null;
    dismissedContextKey: string | null;
    syncRoute: (pathname: string, pageLabel: string) => void;
    setEntity: (entity: AppContextEntity | null, routeOverride?: string, pageLabelOverride?: string) => void;
    dismissChip: () => void;
    restoreChip: () => void;
    getActivePayload: () => AppContextPayload | null;
    getDockPayload: (fallbackPathname: string, fallbackLabel: string) => AppContextPayload;
}

export const useAppContextStore = create<AppContextState>((set, get) => ({
    currentRoute: "",
    spatialRoute: "",
    pageLabel: "",
    entity: null,
    dismissedContextKey: null,

    syncRoute: (pathname, pageLabel) =>
        set((state) => {
            if (isAssistantOrApiRoute(pathname)) {
                return { currentRoute: pathname };
            }
            const routeChanged = pathname !== state.spatialRoute;
            const preserveChildEmittedEntity =
                routeChanged &&
                state.entity !== null &&
                !entityMatchesRoute(state.entity, state.spatialRoute) &&
                entityMatchesRoute(state.entity, pathname);
            const nextEntity = routeChanged && !preserveChildEmittedEntity ? null : state.entity;
            const nextFingerprint = buildContextFingerprint(pathname, nextEntity);
            const prevFingerprint = buildContextFingerprint(state.spatialRoute, state.entity);
            return {
                currentRoute: pathname,
                spatialRoute: pathname,
                pageLabel,
                entity: nextEntity,
                dismissedContextKey: nextFingerprint === prevFingerprint ? state.dismissedContextKey : null,
            };
        }),

    setEntity: (entity, routeOverride, pageLabelOverride) =>
        set((state) => {
            const nextRoute = routeOverride ?? state.spatialRoute;
            const nextPageLabel = pageLabelOverride ?? state.pageLabel;
            const prevFingerprint = buildContextFingerprint(state.spatialRoute, state.entity);
            const nextFingerprint = buildContextFingerprint(nextRoute, entity);
            return {
                spatialRoute: nextRoute,
                pageLabel: nextPageLabel,
                entity,
                dismissedContextKey: nextFingerprint === prevFingerprint ? state.dismissedContextKey : null,
            };
        }),

    dismissChip: () =>
        set((state) => ({
            dismissedContextKey: buildContextFingerprint(state.spatialRoute, state.entity),
        })),

    restoreChip: () => set({ dismissedContextKey: null }),

    getActivePayload: () => {
        const state = get();
        if (!state.spatialRoute) return null;
        const fingerprint = buildContextFingerprint(state.spatialRoute, state.entity);
        if (state.dismissedContextKey === fingerprint) return null;
        return {
            route: state.spatialRoute,
            page_label: state.pageLabel,
            entity: state.entity ?? undefined,
        };
    },

    getDockPayload: (fallbackPathname, fallbackLabel) => {
        const state = get();
        return {
            route: state.spatialRoute || fallbackPathname,
            page_label: state.pageLabel || fallbackLabel,
            entity: state.entity ?? undefined,
        };
    },
}));
