import type {
    CreateMaintenanceEntryInput,
    HouseAsset,
    HouseAssetDetail,
    HouseAssetSpecification,
    HouseAttachment,
    HouseCircuit,
    HouseDocument,
    HouseDocumentPageHit,
    HouseImportRunSummary,
    HouseMaintenanceEntry,
    HouseMaintenanceTask,
    HouseObservation,
    HouseOverview,
    HouseRelationship,
    HouseSearchResult,
    HouseVerificationQuestion,
    ResolveQuestionInput,
    StageImportPreview,
    UpdateHouseAssetInput,
    UpdateHouseCircuitInput,
    UpsertHouseRelationshipInput,
    UpsertHouseSpecInput,
    UpsertMaintenanceTaskInput,
} from "./houseTypes";
import { apiFetch, getCsrfToken } from "./http";
import type {
    CameraBookmark,
    DiscoveredNetworkDevice,
    GuestPassRecord,
    IntegrationInstance,
    LinkedDeviceSummary,
    NasBackupConfigView,
    NasManualsSyncResult,
} from "./typesCore";
import type {
    AdaptiveLightingConfig,
    AdaptiveLightingStatus,
    AdaptivePassReport,
    AgentChatTurnResponse,
    AgentStreamEvent,
    AiChatMessage,
    AiChatSession,
    AiConfigView,
    AiMemoryModule,
    AiMemoryRecord,
    AiModelProfileView,
    AiProviderTestResult,
    AppContextPayload,
    AppHealthHistoryPoint,
    AppHealthStatus,
    ArticleHighlight,
    ArticleNoteRecord,
    AudioTranscriptionResult,
    BriefingScheduleConfig,
    CachedAssetRecord,
    CameraEventCaption,
    ClimateRuntimeReport,
    CommandSafetyPreview,
    CustomThemeRecord,
    DailyBriefAiNarrative,
    DailyHomeBriefing,
    EnergyInsightsReport,
    EnergySettings,
    FeedArticle,
    FeedSubscription,
    FtsSearchHit,
    HouseBinderResponse,
    LauncherApp,
    LauncherDiscoverySuggestion,
    NotificationCenterFeed,
    SaveAiMemoryModuleRequest,
    SaveAiMemoryRequest,
    SaveAiModelProfileRequest,
    SentinelConfigBundle,
    ShortcutActionResult,
    ShortcutAskResult,
    TelemetryIngestRequest,
    TelemetryIngestResponse,
    TelemetrySeriesQueryParams,
    TelemetrySeriesReport,
    TelemetrySeriesResponse,
    UnifiedScene,
    UnifiedSceneActivationReport,
    UpdateAiConfigRequest,
    Workspace,
} from "./typesDomain";
import type {
    AccessMatrixSummary,
    AccessPolicyRecord,
    AccessRequestRecord,
    ActionApprovalRecord,
    BabysitterProfile,
    CreatePolicyInput,
    CurrentDeviceTrustStatus,
    DeviceEnrollmentRecord,
    EnrollmentPublicInfo,
    FirewallFlowEntry,
    GuestPortalConfig,
    GuestPortalPublicResponse,
    HouseholdStatsReport,
    PolicyDecision,
    RadarFieldResponse,
    RadarWarningsGeoJson,
    RedeemEnrollmentResponse,
    StatsRangeKey,
    UpdatePolicyInput,
    WeatherForecastResponse,
    WeatherRadarMetaResponse,
} from "./typesExtended";

export const endpointsDomain = {
    // ── Personal Workspace & Launcher APIs ───────────────────────────────────
    listLauncherApps: (includeArchived = false) =>
        apiFetch<LauncherApp[]>(`/api/v1/launcher/apps${includeArchived ? "?include_archived=true" : ""}`),
    upsertLauncherApp: (app: LauncherApp) =>
        apiFetch<LauncherApp>("/api/v1/launcher/apps", {
            method: "POST",
            body: JSON.stringify(app),
        }),
    deleteLauncherApp: (id: string) =>
        apiFetch<void>(`/api/v1/launcher/apps/${encodeURIComponent(id)}`, { method: "DELETE" }),
    reorderLauncherApps: (items: Array<{ id: string; group_name?: string | null; display_order: number }>) =>
        apiFetch<{ reordered: boolean }>("/api/v1/launcher/apps/reorder", {
            method: "POST",
            body: JSON.stringify({ items }),
        }),
    recordAppLaunch: (id: string) =>
        apiFetch<LauncherApp>(`/api/v1/launcher/apps/${encodeURIComponent(id)}/launch`, {
            method: "POST",
        }),
    listAppHealthHistory: (id: string) =>
        apiFetch<AppHealthHistoryPoint[]>(`/api/v1/launcher/apps/${encodeURIComponent(id)}/health`),
    checkAppHealthNow: (id: string) =>
        apiFetch<AppHealthStatus>(`/api/v1/launcher/apps/${encodeURIComponent(id)}/health`, {
            method: "POST",
        }),
    listDiscoverySuggestions: () => apiFetch<LauncherDiscoverySuggestion[]>("/api/v1/launcher/suggestions"),

    // ── Workspaces ───────────────────────────────────────────────────────────
    listWorkspaces: () => apiFetch<Workspace[]>("/api/v1/workspaces"),
    getWorkspace: (id: string) => apiFetch<Workspace>(`/api/v1/workspaces/${encodeURIComponent(id)}`),
    upsertWorkspace: (workspace: Workspace, expectedRevision?: number) =>
        apiFetch<Workspace>("/api/v1/workspaces", {
            method: "POST",
            body: JSON.stringify({
                ...workspace,
                expected_revision: expectedRevision ?? null,
            }),
        }),
    deleteWorkspace: (id: string) =>
        apiFetch<void>(`/api/v1/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" }),

    // ── IDE Themes ───────────────────────────────────────────────────────────
    listCustomThemes: () => apiFetch<CustomThemeRecord[]>("/api/v1/themes"),
    upsertCustomTheme: (theme: CustomThemeRecord) =>
        apiFetch<CustomThemeRecord>("/api/v1/themes", {
            method: "POST",
            body: JSON.stringify(theme),
        }),
    deleteCustomTheme: (id: string) =>
        apiFetch<void>(`/api/v1/themes/${encodeURIComponent(id)}`, { method: "DELETE" }),

    // ── Local Content-Addressed Icon & Asset Pipeline ────────────────────────
    uploadAsset: (mime_type: string, data_base64: string) =>
        apiFetch<CachedAssetRecord>("/api/v1/assets/upload", {
            method: "POST",
            body: JSON.stringify({ mime_type, data_base64 }),
        }),
    fetchRemoteIcon: (url: string, allow_local_lan = false) =>
        apiFetch<CachedAssetRecord>("/api/v1/assets/fetch", {
            method: "POST",
            body: JSON.stringify({ url, allow_local_lan }),
        }),

    // ── Native RSS / Atom Aggregation ────────────────────────────────────────
    listFeeds: () => apiFetch<FeedSubscription[]>("/api/v1/feeds"),
    subscribeFeed: (payload: {
        url: string;
        title?: string | null;
        category?: string | null;
        collection?: string | null;
        refresh_interval_secs?: number | null;
    }) =>
        apiFetch<FeedSubscription>("/api/v1/feeds", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    deleteFeed: (id: string) =>
        apiFetch<void>(`/api/v1/feeds/${encodeURIComponent(id)}`, { method: "DELETE" }),
    refreshFeed: (id: string) =>
        apiFetch<{ feed_id: string; inserted: number }>(`/api/v1/feeds/${encodeURIComponent(id)}/refresh`, {
            method: "POST",
        }),
    refreshAllFeeds: () => apiFetch<{ inserted: number }>("/api/v1/feeds/refresh-all", { method: "POST" }),
    listFeedArticles: (params?: {
        feed_id?: string | null;
        unread_only?: boolean;
        saved_only?: boolean;
        q?: string;
        limit?: number;
    }) => {
        const q = new URLSearchParams();
        if (params?.feed_id) q.set("feed_id", params.feed_id);
        if (params?.unread_only) q.set("unread_only", "true");
        if (params?.saved_only) q.set("saved_only", "true");
        if (params?.q) q.set("q", params.q);
        if (params?.limit) q.set("limit", String(params.limit));
        const suffix = q.toString() ? `?${q.toString()}` : "";
        return apiFetch<FeedArticle[]>(`/api/v1/feeds/articles${suffix}`);
    },
    markArticleState: (id: string, patch: { is_read?: boolean; is_saved?: boolean }) =>
        apiFetch<void>(`/api/v1/feeds/articles/${encodeURIComponent(id)}`, {
            method: "POST",
            body: JSON.stringify(patch),
        }),
    fetchFullArticle: (id: string) =>
        apiFetch<FeedArticle>(`/api/v1/feeds/articles/${encodeURIComponent(id)}/fetch-full`, {
            method: "POST",
        }),
    markAllFeedsRead: (feed_id?: string | null) =>
        apiFetch<{ marked_read: number }>("/api/v1/feeds/mark-all-read", {
            method: "POST",
            body: JSON.stringify({ feed_id: feed_id ?? null }),
        }),
    importOpml: (opml_xml: string) =>
        apiFetch<{ imported_feeds: number }>("/api/v1/feeds/opml", {
            method: "POST",
            body: JSON.stringify({ opml_xml }),
        }),

    // ── Configuration Portability ────────────────────────────────────────────
    exportConfigBundle: () => apiFetch<SentinelConfigBundle>("/api/v1/config/export"),
    importConfigBundle: (bundle: SentinelConfigBundle) =>
        apiFetch<Record<string, number>>("/api/v1/config/import", {
            method: "POST",
            body: JSON.stringify(bundle),
        }),
    importBrowserBookmarks: (html: string, group_name?: string | null) =>
        apiFetch<{ imported_bookmarks: number }>("/api/v1/config/import-bookmarks", {
            method: "POST",
            body: JSON.stringify({ html, group_name: group_name ?? null }),
        }),

    // ── House Equipment Registry, Circuits, Manuals & Maintenance ────────────
    houseOverview: () => apiFetch<HouseOverview>("/api/v1/house/overview"),
    houseSearch: (q: string) =>
        apiFetch<HouseSearchResult>(`/api/v1/house/search?q=${encodeURIComponent(q)}`),
    houseListAssets: (systemId?: string | null) => {
        const qs = systemId ? `?system=${encodeURIComponent(systemId)}` : "";
        return apiFetch<HouseAsset[]>(`/api/v1/house/assets${qs}`);
    },
    houseGetAssetDetail: (assetId: string) =>
        apiFetch<HouseAssetDetail>(`/api/v1/house/assets/${encodeURIComponent(assetId)}`),
    houseUpdateAsset: (assetId: string, input: UpdateHouseAssetInput) =>
        apiFetch<HouseAsset>(`/api/v1/house/assets/${encodeURIComponent(assetId)}`, {
            method: "PATCH",
            body: JSON.stringify(input),
        }),
    houseUpsertAssetSpec: (assetId: string, input: UpsertHouseSpecInput) =>
        apiFetch<HouseAssetSpecification>(
            `/api/v1/house/assets/${encodeURIComponent(assetId)}/specifications`,
            {
                method: "PUT",
                body: JSON.stringify(input),
            },
        ),
    houseRecordObservation: (
        assetId: string,
        input: {
            metric: string;
            value: unknown;
            unit?: string | null;
            source: string;
            quality?: string | null;
            metadata?: Record<string, unknown> | null;
        },
    ) =>
        apiFetch<HouseObservation>(`/api/v1/house/assets/${encodeURIComponent(assetId)}/observations`, {
            method: "POST",
            body: JSON.stringify(input),
        }),
    houseListCircuits: (panelAssetId?: string | null) => {
        const qs = panelAssetId ? `?panel_asset_id=${encodeURIComponent(panelAssetId)}` : "";
        return apiFetch<HouseCircuit[]>(`/api/v1/house/circuits${qs}`);
    },
    houseCreateCircuit: (input: {
        panel_asset_id: string;
        positions: number[];
        pole_count?: number;
        label_verbatim: string;
        amperes?: number | null;
        verification_status?: string;
        note?: string | null;
        load_notes?: string | null;
    }) =>
        apiFetch<HouseCircuit>("/api/v1/house/circuits", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    houseUpdateCircuit: (
        circuitId: string,
        input: UpdateHouseCircuitInput & { positions?: number[]; pole_count?: number },
    ) =>
        apiFetch<HouseCircuit>(`/api/v1/house/circuits/${encodeURIComponent(circuitId)}`, {
            method: "PATCH",
            body: JSON.stringify(input),
        }),
    houseDeleteCircuit: (circuitId: string) =>
        apiFetch<{ deleted: boolean; id: string }>(
            `/api/v1/house/circuits/${encodeURIComponent(circuitId)}`,
            { method: "DELETE" },
        ),
    houseListRelationships: (assetId?: string | null) => {
        const qs = assetId ? `?asset_id=${encodeURIComponent(assetId)}` : "";
        return apiFetch<HouseRelationship[]>(`/api/v1/house/relationships${qs}`);
    },
    houseUpsertRelationship: (input: UpsertHouseRelationshipInput) =>
        apiFetch<HouseRelationship>("/api/v1/house/relationships", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    houseDeleteRelationship: (id: string) =>
        apiFetch<{ deleted: string }>(`/api/v1/house/relationships/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    houseListDocuments: () => apiFetch<HouseDocument[]>("/api/v1/house/documents"),
    houseSearchManualPages: (q: string, documentId?: string | null) => {
        const params = new URLSearchParams({ q });
        if (documentId) params.set("document_id", documentId);
        return apiFetch<HouseDocumentPageHit[]>(`/api/v1/house/documents/search?${params.toString()}`);
    },
    houseImportManualUrl: (input: {
        url: string;
        title?: string | null;
        asset_id?: string | null;
        description?: string | null;
        document_id?: string | null;
        download_pdf?: boolean;
    }) =>
        apiFetch<HouseDocument>("/api/v1/house/documents/import-url", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    houseSetNasManualsFolder: (manuals_folder_path: string | null) =>
        apiFetch<NasBackupConfigView>("/api/v1/house/manuals/nas-folder", {
            method: "PUT",
            body: JSON.stringify({ manuals_folder_path }),
        }),
    houseSyncManualsWithNas: (manuals_folder_path?: string | null) =>
        apiFetch<NasManualsSyncResult>("/api/v1/house/manuals/sync-nas", {
            method: "POST",
            body: JSON.stringify({ manuals_folder_path: manuals_folder_path ?? null }),
        }),
    houseGetDocumentPages: (documentId: string, startPage?: number, endPage?: number) => {
        const params = new URLSearchParams();
        if (startPage !== undefined) params.set("start_page", String(startPage));
        if (endPage !== undefined) params.set("end_page", String(endPage));
        const qs = params.toString() ? `?${params.toString()}` : "";
        return apiFetch<{
            document: HouseDocument;
            returned_pages: number;
            pages: Array<{ page_number: number; text_content: string }>;
            markdown: string;
        }>(`/api/v1/house/documents/${encodeURIComponent(documentId)}/pages${qs}`);
    },
    houseReindexDocument: (documentId: string) =>
        apiFetch<HouseDocument>(`/api/v1/house/documents/${encodeURIComponent(documentId)}/reindex`, {
            method: "POST",
        }),
    houseDeleteDocument: (documentId: string) =>
        apiFetch<void>(`/api/v1/house/documents/${encodeURIComponent(documentId)}`, {
            method: "DELETE",
        }),
    houseExportManualsAiIndex: (documentId?: string | null) => {
        const qs = documentId ? `?document_id=${encodeURIComponent(documentId)}` : "";
        return apiFetch<{
            total_documents: number;
            indexed_documents: number;
            total_indexed_pages: number;
            mcp_tools: string[];
            documents: Array<{
                id: string;
                title: string;
                archive_status: string;
                extracted_text_status: string;
                page_count: number | null;
                indexed_page_count: number;
                linked_equipment: string[];
                covered_models: string[];
                url: string | null;
            }>;
            markdown: string;
        }>(`/api/v1/house/documents/ai-index${qs}`);
    },
    houseListAttachments: () => apiFetch<HouseAttachment[]>("/api/v1/house/attachments"),
    houseResolveAttachment: (
        attachmentId: string,
        input: { storage_root_id: string; root_relative_path: string },
    ) =>
        apiFetch<HouseAttachment>(`/api/v1/house/attachments/${encodeURIComponent(attachmentId)}/resolve`, {
            method: "POST",
            body: JSON.stringify(input),
        }),
    houseUploadAttachment: (form: FormData) =>
        apiFetch<HouseAttachment>("/api/v1/house/attachments/upload", {
            method: "POST",
            body: form,
        }),
    houseListMaintenanceEntries: (assetId?: string | null) => {
        const qs = assetId ? `?asset_id=${encodeURIComponent(assetId)}` : "";
        return apiFetch<HouseMaintenanceEntry[]>(`/api/v1/house/maintenance/entries${qs}`);
    },
    houseCreateMaintenanceEntry: (input: CreateMaintenanceEntryInput) =>
        apiFetch<HouseMaintenanceEntry>("/api/v1/house/maintenance/entries", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    houseListMaintenanceTasks: (assetId?: string | null) => {
        const qs = assetId ? `?asset_id=${encodeURIComponent(assetId)}` : "";
        return apiFetch<HouseMaintenanceTask[]>(`/api/v1/house/maintenance/tasks${qs}`);
    },
    houseUpsertMaintenanceTask: (input: UpsertMaintenanceTaskInput) =>
        apiFetch<HouseMaintenanceTask>("/api/v1/house/maintenance/tasks", {
            method: "POST",
            body: JSON.stringify(input),
        }),
    houseCompleteMaintenanceTask: (
        taskId: string,
        input?: {
            service_date?: string | null;
            notes?: string | null;
            provider?: string | null;
            cost_cents?: number | null;
        },
    ) =>
        apiFetch<{ task: HouseMaintenanceTask; entry: HouseMaintenanceEntry }>(
            `/api/v1/house/maintenance/tasks/${encodeURIComponent(taskId)}/complete`,
            {
                method: "POST",
                body: JSON.stringify(input ?? {}),
            },
        ),
    houseDeleteMaintenanceTask: (taskId: string) =>
        apiFetch<void>(`/api/v1/house/maintenance/tasks/${encodeURIComponent(taskId)}`, {
            method: "DELETE",
        }),
    houseListQuestions: (params?: { status?: string | null; asset_id?: string | null }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.asset_id) qs.set("asset_id", params.asset_id);
        const s = qs.toString();
        return apiFetch<HouseVerificationQuestion[]>(`/api/v1/house/questions${s ? `?${s}` : ""}`);
    },
    houseResolveQuestion: (questionId: string, input: ResolveQuestionInput) =>
        apiFetch<HouseVerificationQuestion>(
            `/api/v1/house/questions/${encodeURIComponent(questionId)}/resolve`,
            {
                method: "POST",
                body: JSON.stringify(input),
            },
        ),
    houseListImports: () => apiFetch<HouseImportRunSummary[]>("/api/v1/house/imports"),
    houseStageImport: (rawJson: string, filename?: string | null) =>
        apiFetch<StageImportPreview>("/api/v1/house/import/stage", {
            method: "POST",
            body: JSON.stringify({ raw_json: rawJson, filename: filename ?? null }),
        }),
    houseCommitImport: (importRunId: string) =>
        apiFetch<HouseImportRunSummary>(`/api/v1/house/import/${encodeURIComponent(importRunId)}/commit`, {
            method: "POST",
        }),
    houseImportZipBundle: (file: File, commit = true) => {
        const form = new FormData();
        form.append("file", file);
        form.append("commit", commit ? "true" : "false");
        return apiFetch<HouseImportRunSummary>("/api/v1/house/import/bundle", {
            method: "POST",
            body: form,
        });
    },
    houseRescanNas: () =>
        apiFetch<Record<string, unknown>>("/api/v1/house/nas/rescan", {
            method: "POST",
        }),

    // ── Intelligent LAN Auto-Discovery & Guided Pairing ──
    listDiscoveredDevices: () => apiFetch<DiscoveredNetworkDevice[]>("/api/v1/discovery/devices"),
    triggerDiscoveryScan: () =>
        apiFetch<DiscoveredNetworkDevice[]>("/api/v1/discovery/scan", {
            method: "POST",
        }),
    pairHapIntegration: (body: {
        host: string;
        port: number;
        setup_code: string;
        name?: string;
        provider_key?: string;
    }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations/hap/pair", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    pairHueIntegration: (body: { host: string; name?: string }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations/hue/pair", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    connectUniFiNetworkFromProtect: (body?: { name?: string; site?: string }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations/unifi-network/from-protect", {
            method: "POST",
            body: JSON.stringify(body ?? {}),
        }),
    // Winamp-Style Full-Layout Community Skins
    listCustomSkins: () => apiFetch<unknown[]>("/api/v1/skins"),
    saveCustomSkin: (skin: unknown) =>
        apiFetch<unknown>("/api/v1/skins", {
            method: "POST",
            body: JSON.stringify(skin),
        }),
    deleteCustomSkin: (id: string) =>
        apiFetch<{ deleted: boolean; id: string }>(`/api/v1/skins/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    importSkinFromUrl: (url: string) =>
        apiFetch<
            | { kind: "skin"; source_url: string; skin: unknown }
            | { kind: "directory"; source_url: string; skins: unknown[] }
        >("/api/v1/skins/import-url", {
            method: "POST",
            body: JSON.stringify({ url }),
        }),
    // Sandboxed Guest Portal (Public & Admin)
    getGuestPortal: (creds?: { pass?: string; pin?: string }) => {
        const headers: Record<string, string> = {};
        if (creds?.pass) headers["X-Guest-Pass"] = creds.pass;
        if (creds?.pin) headers["X-Guest-Pin"] = creds.pin;
        return apiFetch<GuestPortalPublicResponse>("/api/v1/guest/portal", { headers });
    },
    executeGuestCommand: (body: {
        resource_id: string;
        command_name: string;
        input: Record<string, unknown>;
        pass?: string;
        pin?: string;
    }) =>
        apiFetch<{ status: string; command_name: string; resource_id: string }>("/api/v1/guest/command", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    authorizeGuestWifi: (body: { mac: string; ap_mac?: string; pass?: string; pin?: string }) =>
        apiFetch<{ authorized: boolean; mac: string; minutes: number }>("/api/v1/guest/unifi-authorize", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getAdminGuestPortal: () =>
        apiFetch<{ config: GuestPortalConfig; dedicated_guest_listen_addr: string | null }>(
            "/api/v1/admin/guest-portal",
        ),
    saveAdminGuestPortal: (config: GuestPortalConfig) =>
        apiFetch<{ config: GuestPortalConfig; dedicated_guest_listen_addr: string | null }>(
            "/api/v1/admin/guest-portal",
            {
                method: "PUT",
                body: JSON.stringify(config),
            },
        ),
    rotateGuestPass: () =>
        apiFetch<{ pass_token: string }>("/api/v1/admin/guest-portal/rotate-pass", {
            method: "POST",
        }),
    listGuestPasses: () => apiFetch<GuestPassRecord[]>("/api/v1/admin/guest-passes"),
    createGuestPass: (body: {
        label: string;
        pass_type?: "guest" | "sitter" | "contractor";
        expires_in_hours?: number;
        expires_at?: string;
        include_wifi?: boolean;
        include_binder?: boolean;
    }) =>
        apiFetch<GuestPassRecord>("/api/v1/admin/guest-passes", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    revokeGuestPass: (id: string) =>
        apiFetch<void>(`/api/v1/admin/guest-passes/${encodeURIComponent(id)}/revoke`, {
            method: "POST",
        }),
    deleteGuestPass: (id: string) =>
        apiFetch<void>(`/api/v1/admin/guest-passes/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    listCameraBookmarks: (params?: { resource_id?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.resource_id) qs.set("resource_id", params.resource_id);
        if (params?.limit) qs.set("limit", String(params.limit));
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return apiFetch<CameraBookmark[]>(`/api/v1/cameras/bookmarks${suffix}`);
    },
    createCameraBookmark: (body: {
        resource_id: string;
        timestamp_ms: number;
        clip_start_ms?: number;
        clip_end_ms?: number;
        tag?: string;
        title: string;
        note?: string;
        event_id?: string | null;
    }) =>
        apiFetch<CameraBookmark>("/api/v1/cameras/bookmarks", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    deleteCameraBookmark: (id: string) =>
        apiFetch<void>(`/api/v1/cameras/bookmarks/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    getDailyBriefing: (hours = 24) =>
        apiFetch<DailyHomeBriefing>(`/api/v1/briefing?hours=${encodeURIComponent(String(hours))}`),
    getBriefingSchedule: () => apiFetch<BriefingScheduleConfig>("/api/v1/briefing/schedule"),
    updateBriefingSchedule: (body: BriefingScheduleConfig) =>
        apiFetch<BriefingScheduleConfig>("/api/v1/briefing/schedule", {
            method: "PUT",
            body: JSON.stringify(body),
        }),
    sendBriefingNow: () =>
        apiFetch<{ sent: boolean; delivered: number; summary: string }>("/api/v1/briefing/send-test", {
            method: "POST",
        }),
    getDailyBriefAiStory: (body: { weather_summary?: string; force_refresh?: boolean } = {}) =>
        apiFetch<DailyBriefAiNarrative>("/api/v1/briefing/ai-story", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    listNotifications: (limit = 60) =>
        apiFetch<NotificationCenterFeed>(`/api/v1/notifications?limit=${encodeURIComponent(String(limit))}`),
    markNotificationsRead: (body: { id?: string; mark_all?: boolean }) =>
        apiFetch<{ ok: boolean }>("/api/v1/notifications/read", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    dismissNotifications: (body: { id?: string; clear_all?: boolean }) =>
        apiFetch<{ ok: boolean }>("/api/v1/notifications/dismiss", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getCameraSnoozes: () => apiFetch<Record<string, number>>("/api/v1/cameras/snoozes"),
    snoozeCamera: (id: string, minutes: number) =>
        apiFetch<{ resource_id: string; minutes: number; snoozed_until_ms?: number | null }>(
            `/api/v1/cameras/${encodeURIComponent(id)}/snooze`,
            {
                method: "POST",
                body: JSON.stringify({ minutes }),
            },
        ),
    getAdaptiveLighting: () => apiFetch<AdaptiveLightingStatus>("/api/v1/lights/adaptive"),
    updateAdaptiveLighting: (body: AdaptiveLightingConfig) =>
        apiFetch<AdaptiveLightingStatus>("/api/v1/lights/adaptive", {
            method: "PUT",
            body: JSON.stringify(body),
        }),
    applyAdaptiveLightingNow: () =>
        apiFetch<AdaptivePassReport>("/api/v1/lights/adaptive/apply-now", {
            method: "POST",
        }),
    resumeAdaptiveBulb: (id: string) =>
        apiFetch<AdaptiveLightingStatus>(`/api/v1/lights/adaptive/resume/${encodeURIComponent(id)}`, {
            method: "POST",
        }),
    listUnifiedScenes: () => apiFetch<UnifiedScene[]>("/api/v1/scenes/unified"),
    saveUnifiedScene: (scene: UnifiedScene) =>
        apiFetch<UnifiedScene>("/api/v1/scenes/unified", {
            method: "POST",
            body: JSON.stringify(scene),
        }),
    deleteUnifiedScene: (id: string) =>
        apiFetch<void>(`/api/v1/scenes/unified/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    activateUnifiedScene: (id: string) =>
        apiFetch<UnifiedSceneActivationReport>(`/api/v1/scenes/unified/${encodeURIComponent(id)}/activate`, {
            method: "POST",
        }),
    getEnergyInsights: () => apiFetch<EnergyInsightsReport>("/api/v1/stats/energy"),
    getClimateRuntime: (hours = 24) =>
        apiFetch<ClimateRuntimeReport>(`/api/v1/stats/climate-runtime?hours=${encodeURIComponent(hours)}`),
    getTelemetrySeries: (hours = 24) =>
        apiFetch<TelemetrySeriesReport>(`/api/v1/stats/telemetry-series?hours=${encodeURIComponent(hours)}`),
    queryTelemetrySeries: (params: TelemetrySeriesQueryParams) => {
        const sp = new URLSearchParams();
        if (params.metric) sp.set("metric", params.metric);
        if (params.metrics) {
            sp.set("metrics", Array.isArray(params.metrics) ? params.metrics.join(",") : params.metrics);
        }
        if (params.resource_id) sp.set("resource_id", params.resource_id);
        if (params.asset_id) sp.set("asset_id", params.asset_id);
        if (params.provider_key) sp.set("provider_key", params.provider_key);
        if (params.from) sp.set("from", params.from);
        if (params.to) sp.set("to", params.to);
        if (params.resolution) sp.set("resolution", params.resolution);
        if (params.bucket_minutes !== undefined) sp.set("bucket_minutes", String(params.bucket_minutes));
        if (params.limit !== undefined) sp.set("limit", String(params.limit));
        const qs = sp.toString();
        return apiFetch<TelemetrySeriesResponse>(`/api/v1/telemetry/series${qs ? `?${qs}` : ""}`);
    },
    ingestTelemetry: (payload: TelemetryIngestRequest) =>
        apiFetch<TelemetryIngestResponse>("/api/v1/telemetry/ingest", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    getWeatherRadarMeta: (lat?: number, lon?: number) => {
        const sp = new URLSearchParams();
        if (typeof lat === "number" && Number.isFinite(lat)) sp.set("lat", lat.toFixed(4));
        if (typeof lon === "number" && Number.isFinite(lon)) sp.set("lon", lon.toFixed(4));
        const qs = sp.toString();
        return apiFetch<WeatherRadarMetaResponse>(`/api/v1/weather/radar/meta${qs ? `?${qs}` : ""}`);
    },
    getWeatherRadarWarnings: () => apiFetch<RadarWarningsGeoJson>("/api/v1/weather/radar/warnings"),
    getWeatherRadarField: (bounds: { south: number; west: number; north: number; east: number }) =>
        apiFetch<RadarFieldResponse>(
            `/api/v1/weather/radar/field?south=${bounds.south.toFixed(3)}&west=${bounds.west.toFixed(3)}&north=${bounds.north.toFixed(3)}&east=${bounds.east.toFixed(3)}`,
        ),
    getWeatherForecast: (lat: number, lon: number, useLocalStation = true) =>
        apiFetch<WeatherForecastResponse>(
            `/api/v1/weather/forecast?lat=${encodeURIComponent(lat.toFixed(4))}&lon=${encodeURIComponent(lon.toFixed(4))}${useLocalStation ? "" : "&use_local_station=false"}`,
        ),
    ingestWeatherStation: (payload: Record<string, unknown>) =>
        apiFetch<{ ok: boolean; station_name: string; observed_at: string }>(
            "/api/v1/weather/station/ingest",
            {
                method: "POST",
                body: JSON.stringify(payload),
            },
        ),
    clearWeatherStation: () =>
        apiFetch<{ cleared: boolean }>("/api/v1/weather/station", {
            method: "DELETE",
        }),
    ftsSearch: (q: string, limit = 16) =>
        apiFetch<FtsSearchHit[]>(
            `/api/v1/search/fts?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(limit)}`,
        ),
    updateEnergySettings: (body: EnergySettings) =>
        apiFetch<EnergySettings>("/api/v1/stats/energy/settings", {
            method: "PUT",
            body: JSON.stringify(body),
        }),
    clipUrlToReader: (body: { url: string; title?: string; note?: string }) =>
        apiFetch<FeedArticle>("/api/v1/feeds/clip", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getArticleNote: (articleId: string) =>
        apiFetch<ArticleNoteRecord>(`/api/v1/feeds/articles/${encodeURIComponent(articleId)}/notes`),
    saveArticleNote: (articleId: string, body: { note: string; highlights: ArticleHighlight[] }) =>
        apiFetch<ArticleNoteRecord>(`/api/v1/feeds/articles/${encodeURIComponent(articleId)}/notes`, {
            method: "PUT",
            body: JSON.stringify(body),
        }),
    getAiConfig: () => apiFetch<AiConfigView>("/api/v1/ai/config"),
    updateAiConfig: (body: UpdateAiConfigRequest) =>
        apiFetch<AiConfigView>("/api/v1/ai/config", {
            method: "PUT",
            body: JSON.stringify(body),
        }),
    testAiProvider: () => apiFetch<AiProviderTestResult>("/api/v1/ai/test", { method: "POST" }),
    searchCameraCaptions: (params?: { q?: string; resource_id?: string; hours?: number; limit?: number }) => {
        const sp = new URLSearchParams();
        if (params?.q) sp.set("q", params.q);
        if (params?.resource_id) sp.set("resource_id", params.resource_id);
        if (params?.hours) sp.set("hours", String(params.hours));
        if (params?.limit) sp.set("limit", String(params.limit));
        const qs = sp.toString();
        return apiFetch<CameraEventCaption[]>(`/api/v1/ai/captions${qs ? `?${qs}` : ""}`);
    },
    analyzeCameraSnapshot: (body: {
        resource_id: string;
        event_id?: string | null;
        timestamp_ms?: number;
        detection_type?: string;
        question?: string;
    }) =>
        apiFetch<CameraEventCaption>("/api/v1/ai/captions/analyze", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    listAiChatSessions: () => apiFetch<AiChatSession[]>("/api/v1/ai/chat/sessions"),
    createAiChatSession: (title?: string) =>
        apiFetch<AiChatSession>("/api/v1/ai/chat/sessions", {
            method: "POST",
            body: JSON.stringify(title ? { title } : {}),
        }),
    deleteAiChatSession: (id: string) =>
        apiFetch<void>(`/api/v1/ai/chat/sessions/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    renameAiChatSession: (id: string, title: string) =>
        apiFetch<AiChatSession>(`/api/v1/ai/chat/sessions/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify({ title }),
        }),
    listAiChatMessages: (sessionId: string) =>
        apiFetch<AiChatMessage[]>(`/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/messages`),
    sendAiChatMessage: (
        sessionId: string,
        message: string,
        profileId?: string | null,
        taskMode?: boolean,
        appContext?: AppContextPayload | null,
    ) =>
        apiFetch<AgentChatTurnResponse>(
            `/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
            {
                method: "POST",
                body: JSON.stringify({
                    message,
                    ...(profileId ? { profile_id: profileId } : {}),
                    ...(taskMode ? { task_mode: true } : {}),
                    ...(appContext ? { app_context: appContext } : {}),
                }),
            },
        ),
    uploadAiChatFile: async (
        file: File,
    ): Promise<{
        upload_id: string;
        filename: string;
        mime_type: string;
        kind: "image" | "pdf" | "text";
        byte_size: number;
        preview_url: string;
        text_excerpt?: string | null;
        created_at: string;
    }> => {
        const form = new FormData();
        form.append("file", file, file.name);
        const headers = new Headers();
        const csrfToken = getCsrfToken();
        if (csrfToken) {
            headers.set("X-CSRF-Token", csrfToken);
        }
        const resp = await fetch("/api/v1/ai/chat/uploads", {
            method: "POST",
            credentials: "same-origin",
            headers,
            body: form,
        });
        if (!resp.ok) {
            const errTxt = await resp.text().catch(() => "");
            throw new Error(errTxt || `Upload failed (HTTP ${resp.status})`);
        }
        return (await resp.json()) as {
            upload_id: string;
            filename: string;
            mime_type: string;
            kind: "image" | "pdf" | "text";
            byte_size: number;
            preview_url: string;
            text_excerpt?: string | null;
            created_at: string;
        };
    },
    streamAiChatMessage: async (
        sessionId: string,
        message: string,
        profileId: string | null | undefined,
        onEvent: (event: AgentStreamEvent) => void,
        signal?: AbortSignal,
        pinnedModules?: string[],
        taskMode?: boolean,
        attachmentIds?: string[],
        appContext?: AppContextPayload | null,
    ): Promise<void> => {
        const headers = new Headers({
            "Content-Type": "application/json",
            Accept: "text/event-stream",
        });
        const csrfToken = getCsrfToken();
        if (csrfToken) {
            headers.set("X-CSRF-Token", csrfToken);
        }
        const resp = await fetch(`/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/stream`, {
            method: "POST",
            credentials: "same-origin",
            headers,
            signal,
            body: JSON.stringify({
                message,
                ...(profileId ? { profile_id: profileId } : {}),
                ...(pinnedModules && pinnedModules.length > 0 ? { pinned_modules: pinnedModules } : {}),
                ...(taskMode ? { task_mode: true } : {}),
                ...(attachmentIds && attachmentIds.length > 0 ? { attachment_ids: attachmentIds } : {}),
                ...(appContext ? { app_context: appContext } : {}),
            }),
        });
        if (!resp.ok || !resp.body) {
            throw new Error(`Stream failed (HTTP ${resp.status})`);
        }
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const emitBlocks = (blocks: string[]) => {
            for (const block of blocks) {
                const lines = block.split("\n");
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed.startsWith("data:")) continue;
                    const jsonStr = trimmed.slice(5).trim();
                    if (!jsonStr) continue;
                    try {
                        const parsed = JSON.parse(jsonStr) as AgentStreamEvent;
                        onEvent(parsed);
                    } catch {
                        // ignore malformed SSE chunk
                    }
                }
            }
        };
        while (true) {
            const { value, done } = await reader.read();
            if (done) {
                buffer += decoder.decode();
                if (buffer.trim()) {
                    emitBlocks(buffer.split("\n\n"));
                }
                break;
            }
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split("\n\n");
            buffer = blocks.pop() ?? "";
            emitBlocks(blocks);
        }
    },
    listAiProfiles: () => apiFetch<AiModelProfileView[]>("/api/v1/ai/profiles"),
    saveAiProfile: (body: SaveAiModelProfileRequest) =>
        apiFetch<AiModelProfileView>("/api/v1/ai/profiles", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    setDefaultAiProfile: (id: string) =>
        apiFetch<AiModelProfileView>(`/api/v1/ai/profiles/${encodeURIComponent(id)}/default`, {
            method: "POST",
        }),
    deleteAiProfile: (id: string) =>
        apiFetch<void>(`/api/v1/ai/profiles/${encodeURIComponent(id)}`, { method: "DELETE" }),
    listAiMemories: () => apiFetch<AiMemoryRecord[]>("/api/v1/ai/memories"),
    saveAiMemory: (body: SaveAiMemoryRequest) =>
        apiFetch<AiMemoryRecord>("/api/v1/ai/memories", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    learnAiHabitsNow: () =>
        apiFetch<{ learned_count: number; learned: AiMemoryRecord[] }>("/api/v1/ai/memories/learn", {
            method: "POST",
        }),
    deleteAiMemory: (id: string) =>
        apiFetch<void>(`/api/v1/ai/memories/${encodeURIComponent(id)}`, { method: "DELETE" }),
    listAiModules: () => apiFetch<AiMemoryModule[]>("/api/v1/ai/modules"),
    saveAiModule: (body: SaveAiMemoryModuleRequest) =>
        apiFetch<AiMemoryModule>("/api/v1/ai/modules", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    toggleAiModule: (id: string, enabled: boolean) =>
        apiFetch<AiMemoryModule>(`/api/v1/ai/modules/${encodeURIComponent(id)}/toggle`, {
            method: "POST",
            body: JSON.stringify({ enabled }),
        }),
    syncAiModule: (id: string) =>
        apiFetch<AiMemoryModule>(`/api/v1/ai/modules/${encodeURIComponent(id)}/sync`, {
            method: "POST",
        }),
    syncAllAiModules: () => apiFetch<AiMemoryModule[]>("/api/v1/ai/modules/sync-all", { method: "POST" }),
    importAiModuleMarkdown: (markdown: string, filename?: string) =>
        apiFetch<AiMemoryModule>("/api/v1/ai/modules/import", {
            method: "POST",
            body: JSON.stringify({ markdown, filename }),
        }),
    exportAiModuleMarkdown: (id: string) =>
        apiFetch<{ filename: string; markdown: string }>(
            `/api/v1/ai/modules/${encodeURIComponent(id)}/export`,
        ),
    deleteAiModule: (id: string) =>
        apiFetch<void>(`/api/v1/ai/modules/${encodeURIComponent(id)}`, { method: "DELETE" }),
    executeAgentAction: (
        tool_name: string,
        args: Record<string, unknown>,
        opts?: { messageId?: string; traceIndex?: number },
    ) =>
        apiFetch<Record<string, unknown>>("/api/v1/ai/chat/execute-action", {
            method: "POST",
            body: JSON.stringify({
                tool_name,
                arguments: args,
                ...(opts?.messageId ? { message_id: opts.messageId } : {}),
                ...(opts?.traceIndex !== undefined ? { trace_index: opts.traceIndex } : {}),
            }),
        }),
    transcribeAudio: (body: { audio_base64: string; mime_type: string; profile_id?: string | null }) =>
        apiFetch<AudioTranscriptionResult>("/api/v1/ai/transcribe", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    shortcutAsk: (body: {
        prompt: string;
        task_mode?: boolean;
        profile_id?: string | null;
        session_title?: string;
    }) =>
        apiFetch<ShortcutAskResult>("/api/v1/shortcuts/ask", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    shortcutAction: (body: {
        action: "run_scene" | "all_lights_off" | "toggle_resource" | "command";
        scene_id?: string;
        resource_id?: string;
        command?: string;
        input?: Record<string, unknown>;
        include_exterior?: boolean;
    }) =>
        apiFetch<ShortcutActionResult>("/api/v1/shortcuts/action", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getHouseBinder: () => apiFetch<HouseBinderResponse>("/api/v1/house/binder"),
    previewCommandSafety: (body: {
        command_name: string;
        resource_id?: string | null;
        input?: Record<string, unknown>;
    }) =>
        apiFetch<CommandSafetyPreview>("/api/v1/commands/preview", {
            method: "POST",
            body: JSON.stringify(body),
        }),

    // ── Layer-7 Household Policy Firewall, 1-Tap Device Enrollment & Access Requests ──
    listPolicies: () => apiFetch<AccessPolicyRecord[]>("/api/v1/policies"),
    createPolicy: (body: CreatePolicyInput) =>
        apiFetch<AccessPolicyRecord>("/api/v1/policies", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    updatePolicy: (id: string, body: UpdatePolicyInput) =>
        apiFetch<AccessPolicyRecord>(`/api/v1/policies/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify(body),
        }),
    deletePolicy: (id: string) =>
        apiFetch<void>(`/api/v1/policies/${encodeURIComponent(id)}`, { method: "DELETE" }),
    evaluatePolicy: (body: {
        user_id?: string | null;
        device_id?: string | null;
        client_ip?: string | null;
        target_type: string;
        target_id?: string | null;
        action?: string;
        subject_type?: string | null;
        ai_provider?: string | null;
        token_id?: string | null;
        source_zone?: string | null;
    }) =>
        apiFetch<PolicyDecision>("/api/v1/policies/evaluate", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getAccessMatrix: () => apiFetch<AccessMatrixSummary>("/api/v1/policies/matrix"),
    listActionApprovals: () => apiFetch<ActionApprovalRecord[]>("/api/v1/policies/approvals"),
    sendTestPushApproval: () =>
        apiFetch<ActionApprovalRecord>("/api/v1/policies/approvals/test", { method: "POST" }),
    resolveActionApproval: (id: string, body: { approve: boolean; create_block_rule?: boolean }) =>
        apiFetch<ActionApprovalRecord>(`/api/v1/policies/approvals/${encodeURIComponent(id)}/resolve`, {
            method: "POST",
            body: JSON.stringify(body),
        }),
    listFirewallFlows: () => apiFetch<FirewallFlowEntry[]>("/api/v1/policies/flows"),
    createQuickBabysitterPass: (body: {
        label?: string;
        expires_in_hours?: number;
        include_wifi?: boolean;
        babysitter?: BabysitterProfile;
    }) =>
        apiFetch<{ pass: GuestPassRecord; babysitter: BabysitterProfile; portal_enabled: boolean }>(
            "/api/v1/admin/babysitter-pass/quick",
            {
                method: "POST",
                body: JSON.stringify(body),
            },
        ),

    listEnrollments: () => apiFetch<DeviceEnrollmentRecord[]>("/api/v1/enrollments"),
    createEnrollment: (body: {
        label: string;
        target_user_id: string;
        auto_approve?: boolean;
        lan_only?: boolean;
        invite_hours?: number;
        trust_days?: number | null;
        max_uses?: number;
    }) =>
        apiFetch<DeviceEnrollmentRecord>("/api/v1/enrollments", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    revokeEnrollment: (id: string) =>
        apiFetch<void>(`/api/v1/enrollments/${encodeURIComponent(id)}`, { method: "DELETE" }),
    lookupEnrollment: (code: string) =>
        apiFetch<EnrollmentPublicInfo>(`/api/v1/auth/enroll/${encodeURIComponent(code)}`),
    redeemEnrollment: (body: {
        code: string;
        device_name?: string;
        device_kind?: string;
        platform?: string;
        browser?: string;
    }) =>
        apiFetch<RedeemEnrollmentResponse>("/api/v1/auth/enroll/redeem", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getMyDeviceTrustStatus: () => apiFetch<CurrentDeviceTrustStatus>("/api/v1/auth/device-trust/me"),

    updateDeviceTrust: (
        deviceId: string,
        body: {
            trust_status?: "approved" | "pending" | "blocked";
            trust_expires_at?: string | null;
            lan_only?: boolean;
        },
    ) =>
        apiFetch<LinkedDeviceSummary>(`/api/v1/auth/devices/${encodeURIComponent(deviceId)}/trust`, {
            method: "PATCH",
            body: JSON.stringify(body),
        }),

    listAccessRequests: () => apiFetch<AccessRequestRecord[]>("/api/v1/access-requests"),
    createAccessRequest: (body: {
        request_type?: string;
        target_type?: string | null;
        target_id?: string | null;
        target_label?: string | null;
        reason?: string;
    }) =>
        apiFetch<AccessRequestRecord>("/api/v1/access-requests", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    decideAccessRequest: (
        id: string,
        body: { approve: boolean; create_policy?: boolean; scope_to_device?: boolean },
    ) =>
        apiFetch<AccessRequestRecord>(`/api/v1/access-requests/${encodeURIComponent(id)}/decide`, {
            method: "POST",
            body: JSON.stringify(body),
        }),

    // ── Household Stats & Annual Home Wrapped ────────────────────────────────
    getStatsOverview: (range: StatsRangeKey = "30d") =>
        apiFetch<HouseholdStatsReport>(`/api/v1/stats/overview?range=${encodeURIComponent(range)}`),
    getStatsWrapped: (year?: number) =>
        apiFetch<HouseholdStatsReport>(
            year ? `/api/v1/stats/wrapped?year=${encodeURIComponent(String(year))}` : "/api/v1/stats/wrapped",
        ),
    refreshStats: () =>
        apiFetch<{ refreshed: boolean; days_updated: number }>("/api/v1/stats/refresh", {
            method: "POST",
        }),
};
