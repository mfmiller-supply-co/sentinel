import { queryOptions } from "@tanstack/react-query";
import { endpointsCore } from "./endpointsCore";
import { endpointsDomain } from "./endpointsDomain";

// ── Shared TanStack Query Option Factories ───────────────────────────────────

export const sentinelQueries = {
    workspaces: () =>
        queryOptions({
            queryKey: ["workspaces"] as const,
            queryFn: endpointsDomain.listWorkspaces,
            staleTime: 30_000,
        }),
    launcherApps: (includeArchived = false) =>
        queryOptions({
            queryKey: ["launcher-apps", includeArchived] as const,
            queryFn: () => endpointsDomain.listLauncherApps(includeArchived),
            staleTime: 30_000,
        }),
    discoverySuggestions: () =>
        queryOptions({
            queryKey: ["launcher-suggestions"] as const,
            queryFn: endpointsDomain.listDiscoverySuggestions,
            staleTime: 60_000,
        }),
    feeds: () =>
        queryOptions({
            queryKey: ["feeds"] as const,
            queryFn: endpointsDomain.listFeeds,
            staleTime: 30_000,
        }),
    feedArticles: (params: {
        feed_id?: string | null;
        unread_only?: boolean;
        saved_only?: boolean;
        q?: string;
        limit?: number;
    }) =>
        queryOptions({
            queryKey: ["feed-articles", params] as const,
            queryFn: () => endpointsDomain.listFeedArticles(params),
            staleTime: 20_000,
        }),
    resources: () =>
        queryOptions({
            queryKey: ["resources"] as const,
            queryFn: endpointsCore.listResources,
            staleTime: 15_000,
        }),
    discoveredDevices: () =>
        queryOptions({
            queryKey: ["discovered-devices"] as const,
            queryFn: endpointsDomain.listDiscoveredDevices,
            staleTime: 20_000,
        }),
    commands: () =>
        queryOptions({
            queryKey: ["commands"] as const,
            queryFn: endpointsCore.listCommands,
            staleTime: 60_000,
        }),
    automations: () =>
        queryOptions({
            queryKey: ["automations"] as const,
            queryFn: endpointsCore.listAutomations,
            staleTime: 30_000,
        }),
    events: (limit = 40) =>
        queryOptions({
            queryKey: ["events"] as const,
            queryFn: () => endpointsCore.listEvents({ limit }),
            staleTime: 15_000,
        }),
    runtimeIntrospection: () =>
        queryOptions({
            queryKey: ["runtime-introspection"] as const,
            queryFn: endpointsCore.runtimeIntrospection,
            staleTime: 15_000,
        }),
    searchEngines: () =>
        queryOptions({
            queryKey: ["preference", "search_engines"] as const,
            queryFn: () => endpointsCore.getPreference("search_engines"),
            staleTime: 60_000,
        }),
    houseOverview: () =>
        queryOptions({
            queryKey: ["house-overview"] as const,
            queryFn: endpointsDomain.houseOverview,
            staleTime: 20_000,
        }),
    houseAssets: (systemId?: string | null) =>
        queryOptions({
            queryKey: ["house-assets", systemId ?? "all"] as const,
            queryFn: () => endpointsDomain.houseListAssets(systemId),
            staleTime: 20_000,
        }),
    houseAssetDetail: (assetId: string) =>
        queryOptions({
            queryKey: ["house-asset", assetId] as const,
            queryFn: () => endpointsDomain.houseGetAssetDetail(assetId),
            staleTime: 15_000,
        }),
    houseCircuits: (panelAssetId?: string | null) =>
        queryOptions({
            queryKey: ["house-circuits", panelAssetId ?? "all"] as const,
            queryFn: () => endpointsDomain.houseListCircuits(panelAssetId),
            staleTime: 20_000,
        }),
    houseRelationships: (assetId?: string | null) =>
        queryOptions({
            queryKey: ["house-relationships", assetId ?? "all"] as const,
            queryFn: () => endpointsDomain.houseListRelationships(assetId),
            staleTime: 20_000,
        }),
    houseDocuments: () =>
        queryOptions({
            queryKey: ["house-documents"] as const,
            queryFn: endpointsDomain.houseListDocuments,
            staleTime: 20_000,
        }),
    houseMaintenanceEntries: (assetId?: string | null) =>
        queryOptions({
            queryKey: ["house-maintenance-entries", assetId ?? "all"] as const,
            queryFn: () => endpointsDomain.houseListMaintenanceEntries(assetId),
            staleTime: 20_000,
        }),
    houseMaintenanceTasks: (assetId?: string | null) =>
        queryOptions({
            queryKey: ["house-maintenance-tasks", assetId ?? "all"] as const,
            queryFn: () => endpointsDomain.houseListMaintenanceTasks(assetId),
            staleTime: 20_000,
        }),
    houseQuestions: (status?: string | null) =>
        queryOptions({
            queryKey: ["house-questions", status ?? "all"] as const,
            queryFn: () => endpointsDomain.houseListQuestions({ status }),
            staleTime: 20_000,
        }),
};
