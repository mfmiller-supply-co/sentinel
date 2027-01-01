import type { components } from "./generated";
import type { CameraBookmark } from "./typesCore";

export type AppContextEntityKind = components["schemas"]["AppContextEntityKind"];
export type AppContextEntity = components["schemas"]["AppContextEntity"];
export type AppContextPayload = components["schemas"]["AppContextPayload"];

export type MemoryKind = components["schemas"]["MemoryKind"];
export type MemoryStatus = components["schemas"]["MemoryStatus"];
export type TrustTier = components["schemas"]["TrustTier"];
export type EdgeRelation = components["schemas"]["EdgeRelation"];
export type NoteLink = components["schemas"]["NoteLink"];
export type SmartPointer = components["schemas"]["SmartPointer"];
export type MemoryNoteSummary = components["schemas"]["MemoryNoteSummary"];
export type MemoryBankNoteDetail = components["schemas"]["MemoryBankNoteDetail"];
export type MemoryBankListResponse = components["schemas"]["MemoryBankListResponse"];
export type MemoryBankArchiveResponse = components["schemas"]["MemoryBankArchiveResponse"];
export type GraphNode = components["schemas"]["GraphNode"];
export type MemoryEdge = components["schemas"]["MemoryEdge"];
export type MemoryBankGraphResponse = components["schemas"]["MemoryBankGraphResponse"];
export type MemoryBankHealthDto = components["schemas"]["MemoryBankHealthDto"];
export type MemoryBankPinRequest = components["schemas"]["MemoryBankPinRequest"];
export type MemoryBankRestoreRequest = components["schemas"]["MemoryBankRestoreRequest"];
export type MemoryBankSleepCycleRequest = components["schemas"]["MemoryBankSleepCycleRequest"];
export type MemoryBankSleepCycleReport = components["schemas"]["MemoryBankSleepCycleReport"];
export type ArchivedItemSummary = components["schemas"]["ArchivedItemSummary"];
export type MaintenanceRunRecord = components["schemas"]["MaintenanceRunRecord"];
export type MemoryBankSleepRunsResponse = components["schemas"]["MemoryBankSleepRunsResponse"];
export type MemoryBankReindexRequest = components["schemas"]["MemoryBankReindexRequest"];
export type MemoryBankReindexReport = components["schemas"]["MemoryBankReindexReport"];
export type MemoryBankCitation = components["schemas"]["MemoryBankCitation"];

export interface MemoryBankAssembledMeta {
    memories_count: number;
    pointers_count: number;
    source: string;
    citations: MemoryBankCitation[];
}

export type SetupFlowDescriptor = components["schemas"]["SetupFlowDescriptor"];

export interface UiFieldSchema {
    key?: string;
    widget?:
        | "text"
        | "password"
        | "number"
        | "select"
        | "toggle"
        | "boolean"
        | "array"
        | "string_list"
        | "json_array"
        | "host"
        | "url"
        | "email"
        | "textarea"
        | string;
    type?: string;
    label?: string;
    placeholder?: string;
    help?: string;
    description?: string;
    order?: number;
    group?: string;
    sensitive?: boolean;
    required?: boolean;
    default?: unknown;
    options?: Array<string | { value: string; label: string }>;
    visible_when?: { field: string; equals: unknown };
}

export interface IntegrationUiSchema {
    category?: string;
    submit_label?: string;
    supports_test_connection?: boolean;
    fields?: UiFieldSchema[] | Record<string, UiFieldSchema>;
}

export type ArchitectureTopologyDto = components["schemas"]["ArchitectureTopologyDto"];
export type ArchitectureProviderNodeDto = components["schemas"]["ArchitectureProviderNodeDto"];
export type ArchitectureBusLaneDto = components["schemas"]["ArchitectureBusLaneDto"];
export type ArchitectureConsumerNodeDto = components["schemas"]["ArchitectureConsumerNodeDto"];
export type ArchitectureEdgeDto = components["schemas"]["ArchitectureEdgeDto"];
export type ArchitectureMetricSummaryDto = components["schemas"]["ArchitectureMetricSummaryDto"];

export type NormalizedLanClient = components["schemas"]["NormalizedLanClient"];
export type NetworkClientsResponse = components["schemas"]["NetworkClientsResponse"];

export type MetricValue = components["schemas"]["MetricValue"];
export type TelemetrySample = components["schemas"]["TelemetrySample"];
export type TelemetryIngestItem = components["schemas"]["TelemetryIngestItem"];
export type TelemetryIngestRequest = components["schemas"]["TelemetryIngestRequest"];
export type TelemetryIngestResponse = components["schemas"]["TelemetryIngestResponse"];
export type TelemetrySeriesPoint = components["schemas"]["TelemetrySeriesPoint"];
export type TelemetrySeriesResponse = components["schemas"]["TelemetrySeriesResponse"];

export interface TelemetrySeriesQueryParams {
    metric?: string;
    metrics?: string | string[];
    resource_id?: string;
    asset_id?: string;
    provider_key?: string;
    from?: string;
    to?: string;
    resolution?: "auto" | "raw" | "5m" | "1h";
    bucket_minutes?: number;
    limit?: number;
}

export interface AiConfigView {
    provider: "local" | "ollama" | "openai" | "anthropic" | "gemini";
    base_url: string;
    chat_model: string;
    vision_model: string;
    has_api_key: boolean;
    auto_caption_cameras: boolean;
    caption_cooldown_secs: number;
    allow_safe_auto_actions: boolean;
    custom_instructions: string;
    temperature?: number;
    max_tool_rounds?: number;
}

export interface UpdateAiConfigRequest {
    provider: string;
    base_url: string;
    chat_model: string;
    vision_model: string;
    api_key?: string | null;
    auto_caption_cameras: boolean;
    caption_cooldown_secs: number;
    allow_safe_auto_actions: boolean;
    custom_instructions: string;
    temperature?: number;
    max_tool_rounds?: number;
}

export interface AiModelProfileView {
    id: string;
    name: string;
    provider: "local" | "ollama" | "openai" | "anthropic" | "gemini";
    base_url: string;
    chat_model: string;
    vision_model: string;
    has_api_key: boolean;
    system_prompt: string;
    temperature: number;
    max_tool_rounds: number;
    is_default: boolean;
}

export interface SaveAiModelProfileRequest {
    id?: string | null;
    name: string;
    provider: string;
    base_url: string;
    chat_model: string;
    vision_model: string;
    api_key?: string | null;
    system_prompt: string;
    temperature: number;
    max_tool_rounds: number;
    is_default: boolean;
}

export interface AiMemoryRecord {
    id: string;
    actor_id?: string | null;
    category: string;
    memory_key: string;
    content: string;
    confidence: number;
    source: string;
    evidence_count: number;
    last_used_at?: string | null;
    created_at: string;
    updated_at: string;
}

export interface SaveAiMemoryRequest {
    category: string;
    memory_key: string;
    content: string;
    household_wide?: boolean;
}

export interface AiMemoryModule {
    id: string;
    slug: string;
    name: string;
    description: string;
    icon: string;
    kind: "builtin_live" | "custom" | "markdown_file" | string;
    activation_mode: "always" | "auto" | "schedule" | "manual" | string;
    trigger_keywords: string[];
    schedule_window?: string | null;
    source_path?: string | null;
    content: string;
    token_estimate: number;
    enabled: boolean;
    priority: number;
    last_synced_at?: string | null;
    created_at: string;
    updated_at: string;
}

export interface SaveAiMemoryModuleRequest {
    id?: string | null;
    slug?: string | null;
    name: string;
    description?: string;
    icon?: string;
    kind?: string;
    activation_mode?: string;
    trigger_keywords?: string[];
    schedule_window?: string | null;
    source_path?: string | null;
    content?: string;
    enabled?: boolean;
    priority?: number;
}

export interface LoadedModuleBadge {
    id: string;
    slug: string;
    name: string;
    icon: string;
    reason: string;
    token_estimate: number;
}

export type AgentStreamEvent =
    | { type: "status"; message: string }
    | { type: "thinking"; text: string; elapsed_ms: number }
    | { type: "plan"; title: string; steps: Array<{ label: string; status: string }> }
    | { type: "modules_loaded"; modules: LoadedModuleBadge[]; total_tokens: number }
    | ({ type: "memory_bank_assembled" } & MemoryBankAssembledMeta)
    | { type: "tool_start"; tool: string; label: string }
    | {
          type: "tool_done";
          tool: string;
          status: string;
          duration_ms: number;
          trace: AiToolTrace;
      }
    | { type: "memory_learned"; memory: AiMemoryRecord }
    | { type: "delta"; text: string }
    | { type: "done"; response: AgentChatTurnResponse }
    | { type: "error"; message: string };

export type AiChatStreamEvent = AgentStreamEvent;

export interface AiProviderTestResult {
    ok: boolean;
    provider: string;
    latency_ms: number;
    message: string;
    available_models: string[];
}

export interface CameraEventCaption {
    id: string;
    resource_id: string;
    camera_name: string;
    event_id?: string | null;
    timestamp_ms: number;
    detection_type: string;
    caption: string;
    tags: string[];
    provider: string;
    model: string;
    created_at: string;
}

export interface AiChatSession {
    id: string;
    actor_id: string;
    title: string;
    created_at: string;
    updated_at: string;
}

export interface AiToolTrace {
    tool: string;
    status: "ok" | "warn" | "error" | "pending_approval";
    duration_ms?: number;
    summary?: string;
    arguments?: Record<string, unknown>;
    result?: Record<string, unknown>;
}

export interface AiChatMessage {
    id: string;
    session_id: string;
    role: "user" | "assistant" | "tool";
    content: string;
    tool_calls: AiToolTrace[];
    created_at: string;
    pinned?: boolean;
}

export interface AgentChatTurnResponse {
    session: AiChatSession;
    user_message: AiChatMessage;
    assistant_message: AiChatMessage;
}

export interface EnergySettings {
    rate_per_kwh: number;
    currency: string;
    hvac_heat_kw: number;
    hvac_cool_kw: number;
    always_on_overhead_watts: number;
}

export interface HvacRuntimeSegment {
    state: "heating" | "cooling" | "idle" | string;
    start: string;
    end: string;
    duration_minutes: number;
}

export interface ThermostatRuntimeTimeline {
    resource_id: string;
    name: string;
    current_hvac_state: string;
    mode: string;
    current_temp_f: number | null;
    min_temp_f: number | null;
    max_temp_f: number | null;
    heating_minutes: number;
    cooling_minutes: number;
    idle_minutes: number;
    heating_cycles: number;
    cooling_cycles: number;
    last_heated_start: string | null;
    last_heated_end: string | null;
    last_cooled_start: string | null;
    last_cooled_end: string | null;
    segments: HvacRuntimeSegment[];
}

export interface ClimateRuntimeReport {
    hours: number;
    window_start: string;
    window_end: string;
    total_heating_minutes: number;
    total_cooling_minutes: number;
    thermostats: ThermostatRuntimeTimeline[];
}

export interface ClimateSeriesPoint {
    timestamp: string;
    temp_f: number;
    target_f: number | null;
    humidity_pct: number | null;
    hvac_state: string;
}

export interface ThermostatTelemetrySeries {
    resource_id: string;
    name: string;
    current_temp_f: number | null;
    points: ClimateSeriesPoint[];
}

export interface WanProbePoint {
    timestamp: string;
    status: string;
    cloudflare_ms: number | null;
    google_ms: number | null;
    avg_latency_ms: number | null;
    dns_ms: number | null;
    jitter_ms: number | null;
    packet_loss_pct: number;
    clients: number;
    poe_watts: number;
}

export interface WanHealthSummary {
    current_status: string;
    uptime_pct: number;
    probe_count: number;
    latest_latency_ms: number | null;
    avg_latency_ms: number | null;
    min_latency_ms: number | null;
    max_latency_ms: number | null;
    latest_dns_ms: number | null;
    avg_dns_ms: number | null;
    latest_jitter_ms: number | null;
    points: WanProbePoint[];
}

export interface TelemetrySeriesReport {
    hours: number;
    window_start: string;
    window_end: string;
    thermostats: ThermostatTelemetrySeries[];
    active_bands: HvacRuntimeSegment[];
    wan: WanHealthSummary;
}

export interface DailyBriefAiNarrative {
    day: string;
    generated_at: string;
    source: "ai" | "local" | string;
    model: string;
    headline: string;
    greeting_note: string;
    focus_points: string[];
    day_prep_tip: string;
    evening_outlook: string;
}

export interface NotificationItem {
    id: string;
    category: "security" | "home" | "system" | "maintenance" | string;
    severity: "info" | "warn" | "err" | "ok" | string;
    title: string;
    subtitle: string;
    timestamp: string;
    route: string;
    unread: boolean;
    resource_id?: string | null;
}

export interface NotificationCenterFeed {
    unread_count: number;
    last_read_at?: string | null;
    items: NotificationItem[];
}

export interface FtsSearchHit {
    kind: "manual" | "asset" | "maintenance" | "chat" | "memory" | "article" | string;
    item_id: string;
    title: string;
    subtitle: string;
    snippet: string;
    route: string;
    score: number;
    updated_at: string;
}

export interface EnergyInsightsReport {
    generated_at: string;
    settings: EnergySettings;
    live: {
        rack_poe_watts: number;
        smart_plug_watts: number;
        hvac_active_kw: number;
        overhead_watts: number;
        total_live_watts: number;
        live_cost_per_hour: number;
        devices: Array<{
            resource_id?: string | null;
            name: string;
            category: string;
            watts: number;
        }>;
    };
    periods: {
        today_kwh: number;
        today_cost: number;
        last_7d_kwh: number;
        last_7d_cost: number;
        last_30d_kwh: number;
        last_30d_cost: number;
        projected_monthly_kwh: number;
        projected_monthly_cost: number;
        hvac_today_hours: number;
        hvac_7d_avg_hours: number;
        hvac_monthly_est_cost: number;
        rack_poe_avg_watts_7d: number;
        rack_poe_monthly_est_cost: number;
    };
    daily_series: Array<{
        day: string;
        base_kwh: number;
        hvac_kwh: number;
        total_kwh: number;
        cost: number;
        hvac_hours: number;
    }>;
    anomalies: Array<{
        severity: "ok" | "info" | "warn";
        title: string;
        detail: string;
        delta_pct?: number | null;
    }>;
}

export interface ArticleHighlight {
    id: string;
    text: string;
    note: string;
    color: string;
    created_at: string;
}

export interface ArticleNoteRecord {
    article_id: string;
    note: string;
    highlights: ArticleHighlight[];
    updated_at: string;
}

export interface AdaptiveLightingConfig {
    enabled: boolean;
    bulb_ids: string[];
    min_kelvin: number;
    max_kelvin: number;
    min_brightness: number;
    max_brightness: number;
    wake_hour: number;
    sleep_hour: number;
    adapt_brightness: boolean;
    resume_on_power_cycle: boolean;
}

export interface AdaptiveLightingStatus {
    config: AdaptiveLightingConfig;
    current: {
        local_hour: number;
        kelvin: number;
        brightness: number;
        phase: string;
        solar_factor: number;
    };
    curve_24h: Array<{ hour: number; kelvin: number; brightness: number }>;
    overridden_ids: string[];
    eligible_light_count: number;
}

export interface AdaptivePassReport {
    enabled: boolean;
    kelvin: number;
    brightness: number;
    updated: number;
    skipped_off: number;
    skipped_overridden: number;
    skipped_unchanged: number;
}

export interface UnifiedSceneAction {
    resource_id: string;
    command_name: string;
    input: Record<string, unknown>;
    label?: string | null;
}

export interface UnifiedScene {
    id: string;
    name: string;
    description: string;
    icon: string;
    color: string;
    actions: UnifiedSceneAction[];
}

export interface UnifiedSceneActivationReport {
    scene_id: string;
    scene_name: string;
    total_actions: number;
    succeeded: number;
    failed: number;
    duration_ms: number;
    errors: string[];
}

export interface BriefingScheduleConfig {
    enabled: boolean;
    morning_hour: number;
    evening_hour: number;
    morning_enabled: boolean;
    evening_enabled: boolean;
    last_sent_slot?: string | null;
}

export interface DailyHomeBriefing {
    generated_at: string;
    window_hours: number;
    summary_line?: string;
    security: {
        doorbell_rings: number;
        detection_counts: Record<string, number>;
        total_detections: number;
        recent_highlights: Array<{
            id: string;
            kind: string;
            label: string;
            camera_name: string;
            resource_id?: string | null;
            event_id?: string | null;
            timestamp: string;
            timestamp_ms: number;
        }>;
        ai_captions?: Array<{
            id: string;
            resource_id: string;
            camera_name: string;
            event_id?: string | null;
            timestamp_ms: number;
            detection_type: string;
            caption: string;
            tags: string[];
            model: string;
        }>;
        bookmarks: CameraBookmark[];
        total_bookmarks: number;
    };
    resilience: {
        offline_count: number;
        offline_resources: Array<{
            id: string;
            name: string;
            kind: string;
            health: string;
            reason: string;
        }>;
        degraded_integrations: Array<{
            id: string;
            name: string;
            status: string;
            reconnect_attempts: number;
            last_error?: string | null;
        }>;
        automation_runs: number;
        failed_automations: number;
        recent_events: Array<{
            id: string;
            event_type: string;
            device_name: string;
            resource_id?: string | null;
            timestamp: string;
        }>;
    };
    climate: {
        thermostats: Array<{
            id: string;
            name: string;
            current_temp_f?: number | null;
            target_heat_f?: number | null;
            target_cool_f?: number | null;
            humidity?: number | null;
            hvac_mode: string;
            hold_active: boolean;
        }>;
        hvac_runtime_pct?: number | null;
        tips: string[];
    };
    presence?: {
        active_count: number;
        active_devices: Array<{
            id: string;
            device_name: string;
            device_kind: string;
            last_seen_at: string;
        }>;
    };
    reading?: {
        unread_count: number;
        top_unread: Array<{
            id: string;
            feed_id: string;
            feed_title: string;
            title: string;
            url: string;
            published_at?: string | null;
        }>;
    };
    house: {
        overdue_maintenance: Array<{
            id: string;
            asset_id: string;
            asset_name?: string | null;
            title: string;
            next_due_at?: string | null;
            overdue: boolean;
        }>;
        upcoming_maintenance: Array<{
            id: string;
            asset_id: string;
            asset_name?: string | null;
            title: string;
            next_due_at?: string | null;
            overdue: boolean;
        }>;
        linked_asset_alerts: Array<{
            asset_id: string;
            asset_name: string;
            resource_id: string;
            resource_name: string;
            health: string;
        }>;
    };
}

export interface GuestNote {
    id: string;
    title: string;
    body: string;
    icon: string;
    span?: "half" | "full";
}

export interface HouseBinderAsset {
    id: string;
    name: string;
    category: string;
    location?: string | null;
    purpose?: string | null;
    manufacturer?: string | null;
    model?: string | null;
    serial?: string | null;
    notes: string[];
    specs: Array<{ key: string; value: unknown; unit?: string | null }>;
    live_telemetry?: {
        resource_id?: string | null;
        name: string;
        health: string;
        offline: boolean;
        power_watts?: number | null;
    } | null;
}

export interface HouseBinderBreaker {
    id: string;
    positions: number[];
    pole_count: number;
    label: string;
    amperes?: number | null;
    note?: string | null;
    load_notes?: string | null;
    fed_assets: Array<{
        asset_id: string;
        name: string;
        location?: string | null;
        live_health?: string | null;
        offline: boolean;
    }>;
    has_offline_device: boolean;
    live_watts?: number | null;
}

export interface HouseBinderResponse {
    generated_at: string;
    guest_safe: boolean;
    summary: {
        emergency_count: number;
        circuit_count: number;
        equipment_count: number;
        offline_linked_devices: number;
    };
    emergency_shutoffs: HouseBinderAsset[];
    breakers: HouseBinderBreaker[];
    equipment: HouseBinderAsset[];
    upcoming_maintenance: Array<{
        id: string;
        asset_id: string;
        asset_name?: string | null;
        title: string;
        next_due_at?: string | null;
        recurrence_days?: number | null;
    }>;
    guest_wifi?: {
        ssid: string;
        password: string;
        security: string;
    } | null;
    house_notes: GuestNote[];
}

export interface CommandSafetyPreview {
    command_name: string;
    safety_tier: "read_only" | "comfort" | "security_critical" | string;
    safety_label: string;
    requires_confirmation: boolean;
    allowed_for_actor: boolean;
    required_scope: string;
    summary: string;
    warnings: string[];
    affected_resources: Array<{
        id: string;
        name: string;
        kind: string;
        health: string;
        reachable: boolean;
        via_group?: string;
    }>;
}

export interface SendDeviceCommandRequest {
    action: "navigate" | "wall_mode" | "reload" | "ping";
    path?: string;
    enabled?: boolean;
    from_device_name?: string;
}

export interface SendDeviceCommandResponse {
    device_id: string;
    action: string;
    delivered_live: boolean;
}

// ── Personal Workspace, Launcher, Theme Engine & RSS Types ───────────────────

export type IconRef =
    | { kind: "catalog"; source: string; slug: string; variant?: string | null }
    | { kind: "asset"; hash: string }
    | { kind: "favicon"; site_url: string; cached_hash?: string | null }
    | { kind: "monogram"; text: string; color?: string | null }
    | { kind: "emoji"; value: string };

export type AppOpenMode = "new_tab" | "same_tab" | "popup";
export type HealthCheckKind = "http" | "tcp";
export type AppHealthState = "unknown" | "online" | "degraded" | "offline";

export interface AppHealthConfig {
    enabled: boolean;
    kind: HealthCheckKind;
    target_url?: string | null;
    interval_secs: number;
    timeout_ms: number;
    expected_status: number;
    allow_local_lan: boolean;
}

export interface AppHealthStatus {
    state: AppHealthState;
    status_code?: number | null;
    latency_ms?: number | null;
    last_checked_at?: string | null;
    last_ok_at?: string | null;
    error?: string | null;
}

export interface AppHealthHistoryPoint {
    app_id: string;
    state: AppHealthState;
    status_code?: number | null;
    latency_ms?: number | null;
    error?: string | null;
    checked_at: string;
}

export interface LauncherApp {
    id: string;
    name: string;
    description?: string | null;
    url: string;
    local_url?: string | null;
    external_url?: string | null;
    icon: IconRef;
    categories: string[];
    tags: string[];
    group_name?: string | null;
    favorite: boolean;
    open_mode: AppOpenMode;
    shortcut?: string | null;
    resource_id?: string | null;
    health_check?: AppHealthConfig | null;
    health_status: AppHealthStatus;
    launch_count: number;
    last_launched_at?: string | null;
    archived: boolean;
    display_order: number;
    display_prefs: Record<string, unknown>;
    created_at: string;
    updated_at: string;
}

export interface WidgetInstance {
    id: string;
    widget_type: string;
    title?: string | null;
    schema_version: number;
    col_span: number;
    row_span: number;
    order: number;
    presentation: "compact" | "medium" | "expanded" | string;
    config: Record<string, unknown>;
    mobile_override?: Record<string, unknown> | null;
}

export interface WorkspaceSection {
    id: string;
    title: string;
    collapsed: boolean;
    columns: number;
    order: number;
    widgets: WidgetInstance[];
}

export interface Workspace {
    id: string;
    name: string;
    slug: string;
    icon: IconRef;
    is_default: boolean;
    theme_override?: string | null;
    background: Record<string, unknown>;
    density: string;
    schema_version: number;
    revision: number;
    display_order: number;
    sections: WorkspaceSection[];
    created_at: string;
    updated_at: string;
}

export interface CustomThemeRecord {
    id: string;
    name: string;
    schema_version: number;
    base_mode: string;
    author?: string | null;
    license?: string | null;
    is_favorite: boolean;
    palette: Record<string, string>;
    tokens: Record<string, string>;
    created_at: string;
    updated_at: string;
}

export interface CachedAssetRecord {
    hash: string;
    source_url?: string | null;
    mime_type: string;
    size_bytes: number;
    etag?: string | null;
    last_modified?: string | null;
    created_at: string;
    last_accessed_at: string;
}

export interface FeedSubscription {
    id: string;
    title: string;
    feed_url: string;
    site_url?: string | null;
    category?: string | null;
    collection?: string | null;
    refresh_interval_secs: number;
    etag?: string | null;
    last_modified?: string | null;
    last_fetched_at?: string | null;
    last_error?: string | null;
    consecutive_errors: number;
    unread_count: number;
    created_at: string;
    updated_at: string;
}

export interface FeedArticle {
    id: string;
    feed_id: string;
    feed_title?: string | null;
    guid: string;
    title: string;
    url?: string | null;
    author?: string | null;
    summary?: string | null;
    sanitized_html?: string | null;
    published_at?: string | null;
    is_read: boolean;
    is_saved: boolean;
    created_at: string;
}

export interface LauncherDiscoverySuggestion {
    resource_id: string;
    name: string;
    kind: string;
    suggested_url: string;
    suggested_icon: IconRef;
    already_registered: boolean;
}

export interface SentinelConfigBundle {
    schema_version: number;
    exported_at: string;
    workspaces: Workspace[];
    apps: LauncherApp[];
    feeds: FeedSubscription[];
    custom_themes: CustomThemeRecord[];
    appearance: Record<string, unknown>;
    shortcuts: Record<string, unknown>;
}

export interface AudioTranscriptionResult {
    ok: boolean;
    text: string;
    provider: string;
    latency_ms: number;
    message?: string;
}

export interface ShortcutAskResult {
    ok: boolean;
    reply: string;
    spoken_reply: string;
    session_id: string;
    actions_count: number;
}

export interface ShortcutActionResult {
    ok: boolean;
    summary: string;
    spoken_reply: string;
    affected_count?: number;
    state?: boolean;
    execution_id?: string;
}
