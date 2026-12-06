import { queryOptions } from "@tanstack/react-query";
import type { components } from "./generated";
import type {
    CameraTimelineEvent,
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

export * from "./houseTypes";

export type Resource = components["schemas"]["Resource"];
export type ResourceKind =
    | components["schemas"]["ResourceKind"]
    | "thermostat"
    | "light"
    | "light_group"
    | "appliance"
    | "outlet"
    | "lock"
    | "garage_door"
    | "media_player"
    | "vehicle"
    | "network_device";
export type ResourceHealth = components["schemas"]["ResourceHealth"];
export type TrustState = components["schemas"]["TrustState"];
export type AppleHomeMode = components["schemas"]["AppleHomeMode"];
export type Capability = components["schemas"]["Capability"];
export type CapabilityKind =
    | components["schemas"]["CapabilityKind"]
    | "climate_control"
    | "color_control"
    | "color_temp_control"
    | "scene_activatable"
    | "appliance_control"
    | "leak_sensing"
    | "lock_control"
    | "cover_control"
    | "media_playback"
    | "vehicle_control"
    | "air_quality_sensing";

export interface DiscoveredNetworkDevice {
    id: string;
    provider_key: string;
    display_name: string;
    host: string;
    port: number;
    manufacturer?: string | null;
    model?: string | null;
    protocol: string;
    mdns_type?: string | null;
    category: string;
    setup_flow: string;
    setup_hint: string;
    already_configured: boolean;
    paired_in_homekit?: boolean | null;
    txt_records: Record<string, string>;
    first_seen_at: string;
    last_seen_at: string;
}
export type Space = components["schemas"]["Space"];
export type SpaceKind = components["schemas"]["SpaceKind"];
export type Relationship = components["schemas"]["Relationship"];
export type RelationshipKind = components["schemas"]["RelationshipKind"];
export type IntegrationDescriptor = components["schemas"]["IntegrationDescriptor"];
export type IntegrationInstance = components["schemas"]["IntegrationInstance"];
export type CommandDescriptor = components["schemas"]["CommandDescriptor"];
export type CommandRequest = components["schemas"]["CommandRequest"];
export type CommandExecution = components["schemas"]["CommandExecution"];
export type DomainEvent = components["schemas"]["DomainEvent"];
export type AuditRecord = components["schemas"]["AuditRecordDto"];
export type AutomationCompareOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
export type AutomationCondition =
    | components["schemas"]["AutomationCondition"]
    | {
          type: "resource_state_compare";
          resource_id: string;
          field: string;
          op: AutomationCompareOp;
          value: unknown;
      };
export type AutomationDefinition = Omit<components["schemas"]["AutomationDefinition"], "conditions"> & {
    conditions: AutomationCondition[];
};
export type AutomationRun = components["schemas"]["AutomationRun"];
export type DryRunResult = components["schemas"]["DryRunResult"];
export type HomeKitStatus = components["schemas"]["HomeKitStatus"];
export type HomeKitPairing = components["schemas"]["HomeKitPairingDto"];
export type HomeKitPublished = components["schemas"]["HomeKitPublishedDto"];
export type AccessTokenSummary = components["schemas"]["AccessTokenSummary"];
export type CreatedToken = components["schemas"]["CreatedToken"];
export type PermissionScope = components["schemas"]["PermissionScope"];
export type SystemDiagnostics = components["schemas"]["SystemDiagnostics"];
export type SecurityPosture = components["schemas"]["SecurityPosture"];
export type RuntimeIntrospection = components["schemas"]["RuntimeIntrospection"];
export type LiveResourceState = components["schemas"]["LiveResourceState"];
export type RoleBadgeColor = "accent" | "ok" | "info" | "warn" | "neutral";

export type RoleSectionKey =
    | "home"
    | "cameras"
    | "doorbell_messages"
    | "climate"
    | "lights"
    | "appliances"
    | "automations"
    | "house"
    | "network"
    | "homekit"
    | "system"
    | "themes";

export interface AuthSessionInfo {
    user_id: string;
    username: string;
    display_name?: string | null;
    avatar_data_url?: string | null;
    csrf_token: string;
    scopes: PermissionScope[];
    expires_at: string;
    role_id: string;
    role_name: string;
    role_color: string;
    allowed_sections: string[];
    real_role_id: string;
    real_role_name: string;
    can_impersonate: boolean;
    impersonating_role_id?: string | null;
    impersonating_role_name?: string | null;
}

export interface AuthStatusResponse {
    setup_required: boolean;
    authenticated: boolean;
    has_passkeys?: boolean;
    session?: AuthSessionInfo | null;
}

export interface VapidPublicKeyResponse {
    public_key: string;
}

export interface SubscribePushRequest {
    endpoint: string;
    p256dh: string;
    auth: string;
    device_label?: string;
    notify_doorbell?: boolean;
    notify_detections?: boolean;
}

export interface PushSubscriptionSummary {
    id: string;
    endpoint: string;
    device_label: string;
    notify_doorbell: boolean;
    notify_detections: boolean;
    created_at: string;
    last_used_at?: string | null;
}

export interface PushDispatchReport {
    attempted: number;
    delivered: number;
    pruned: number;
}

export interface PasskeySummary {
    credential_id: string;
    label: string;
    transports: string[];
    created_at: string;
    last_used_at?: string | null;
}

export interface PasskeyChallengeResponse {
    challenge_id: string;
    options: Record<string, unknown>;
}

export interface FinishPasskeyRegisterRequest {
    challenge_id: string;
    credential_id: string;
    client_data_json: string;
    attestation_object: string;
    label?: string;
    transports?: string[];
}

export interface FinishPasskeyLoginRequest {
    challenge_id: string;
    credential_id: string;
    client_data_json: string;
    authenticator_data: string;
    signature: string;
}

export interface UserAccountSummary {
    id: string;
    username: string;
    display_name?: string | null;
    avatar_data_url?: string | null;
    role_id: string;
    role_name: string;
    role_color: string;
    created_at: string;
    updated_at: string;
    active_sessions: number;
    is_current_user: boolean;
}

export interface HouseholdMemberSummary {
    id: string;
    name: string;
    username?: string | null;
    member_kind: "account" | "child" | "family" | "pet" | "guest" | string;
    has_account: boolean;
    role_name?: string | null;
    avatar_data_url?: string | null;
    avatar_emoji?: string | null;
    nicknames: string[];
    room_hint?: string | null;
    assigned_resource_ids: string[];
}

export interface SaveHouseholdMemberRequest {
    name: string;
    member_kind?: "child" | "family" | "pet" | "guest";
    nicknames?: string[];
    avatar_emoji?: string | null;
    room_hint?: string | null;
}

export interface UpdateResourceAssignmentRequest {
    assigned_user_ids: string[];
    custom_aliases?: string[];
}

export interface RoleSummary {
    id: string;
    name: string;
    description: string;
    color: string;
    scopes: PermissionScope[];
    allowed_sections: string[];
    is_system: boolean;
    user_count: number;
    created_at: string;
    updated_at: string;
}

export interface SaveRoleRequest {
    id?: string | null;
    name: string;
    description: string;
    color: RoleBadgeColor;
    scopes: PermissionScope[];
    allowed_sections: string[];
}

export interface UpdateUserProfileRequest {
    username?: string;
    display_name?: string;
    avatar_data_url?: string;
}
export type NasBackupMode = "synology_dsm" | "webdav" | "local_mount";
export interface NasBackupConfigView {
    configured: boolean;
    enabled: boolean;
    mode: NasBackupMode;
    host_url: string;
    username: string;
    has_password: boolean;
    folder_path: string;
    manuals_folder_path?: string | null;
    accept_invalid_certs: boolean;
    auto_daily: boolean;
    keep_backups: number;
    last_backup_at?: string | null;
    last_backup_filename?: string | null;
    last_backup_bytes?: number | null;
    last_status?: string | null;
    last_error?: string | null;
    last_manuals_sync_at?: string | null;
    last_manuals_sync_summary?: string | null;
}
export interface SaveNasBackupRequest {
    enabled: boolean;
    mode: NasBackupMode;
    host_url: string;
    username: string;
    password?: string;
    folder_path: string;
    manuals_folder_path?: string | null;
    accept_invalid_certs: boolean;
    auto_daily: boolean;
    keep_backups: number;
}
export interface NasBackupTestResult {
    ok: boolean;
    message: string;
    shares: string[];
}
export interface NasBackupRunResult {
    ok: boolean;
    filename: string;
    destination: string;
    size_bytes: number;
    completed_at: string;
}
export interface NasManualsSyncResult {
    ok: boolean;
    folder_path: string;
    imported_from_nas: number;
    uploaded_to_nas: number;
    skipped_existing: number;
    total_remote_pdfs: number;
    completed_at: string;
    message: string;
}
export type ApiErrorEnvelope = components["schemas"]["ApiErrorEnvelope"];
export type SubscriptionFilter = components["schemas"]["SubscriptionFilter"];
export interface DevicePresenceWsMessage {
    type: "device_presence";
    device_id: string;
    device_name: string;
    device_kind: string;
    platform?: string | null;
    browser?: string | null;
    is_pwa: boolean;
    current_route: string;
    visibility: "visible" | "hidden";
    kiosk_mode?: boolean;
}
export interface DeviceCommandWsMessage {
    type: "device_command";
    target_device_id: string;
    action: string;
    payload: Record<string, unknown>;
    from_device_name?: string | null;
    timestamp: string;
}
export type WsClientMessage = components["schemas"]["WsClientMessage"] | DevicePresenceWsMessage;
export type WsServerMessage = components["schemas"]["WsServerMessage"] | DeviceCommandWsMessage;

export interface WallDeviceConfig {
    priority_camera_id?: string | null;
    ambient_dim_enabled?: boolean;
    quiet_start_hour?: number;
    quiet_end_hour?: number;
    wake_on_doorbell?: boolean;
    wake_on_person?: boolean;
}

export interface LinkedDeviceSummary {
    id: string;
    user_id: string;
    user_label: string;
    device_name: string;
    device_kind: string;
    platform?: string | null;
    browser?: string | null;
    is_pwa: boolean;
    last_ip?: string | null;
    push_muted: boolean;
    default_route?: string | null;
    room_context?: string | null;
    wall_config?: WallDeviceConfig;
    trust_status?: "approved" | "pending" | "blocked" | string;
    trust_expires_at?: string | null;
    lan_only?: boolean;
    online: boolean;
    visibility?: "visible" | "hidden" | string | null;
    current_route?: string | null;
    kiosk_mode: boolean;
    active_connections: number;
    connected_at?: string | null;
    last_seen_at: string;
    created_at: string;
}

export interface UpdateLinkedDeviceRequest {
    device_name?: string;
    device_kind?: string;
    push_muted?: boolean;
    default_route?: string;
    room_context?: string;
    wall_config?: WallDeviceConfig;
}

export interface CameraBookmark {
    id: string;
    resource_id: string;
    camera_name: string;
    timestamp_ms: number;
    clip_start_ms: number;
    clip_end_ms: number;
    tag: "delivery" | "package" | "contractor" | "animal" | "visitor" | "security" | "note" | string;
    title: string;
    note: string;
    event_id?: string | null;
    created_by: string;
    created_at: string;
}

export interface GuestPassRecord {
    id: string;
    label: string;
    pass_type: "guest" | "sitter" | "contractor" | string;
    token: string;
    expires_at?: string | null;
    include_wifi: boolean;
    include_binder: boolean;
    revoked: boolean;
    created_by: string;
    created_at: string;
    last_used_at?: string | null;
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
    | { type: "modules_loaded"; modules: LoadedModuleBadge[]; total_tokens: number }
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

let csrfToken = "";

export function setCsrfToken(token: string): void {
    csrfToken = token;
}

export class SentinelApiError extends Error {
    public readonly status: number;
    public readonly code: string;
    public readonly correlationId: string;
    public readonly confirmationToken?: string;
    public readonly reason?: string;

    public constructor(status: number, envelope: Partial<ApiErrorEnvelope>) {
        super(envelope.message ?? `Request failed with HTTP ${status}`);
        this.name = "SentinelApiError";
        this.status = status;
        this.code = envelope.code ?? "request_failed";
        this.correlationId = envelope.correlation_id ?? "";
        this.confirmationToken = envelope.confirmation_token ?? undefined;
        this.reason = envelope.reason ?? undefined;
    }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
    }
    const method = (init.method ?? "GET").toUpperCase();
    if (csrfToken && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        headers.set("X-CSRF-Token", csrfToken);
    }

    const resp = await fetch(path, {
        ...init,
        headers,
        credentials: "same-origin",
        redirect: "manual",
    });

    // When a Zero Trust edge proxy (e.g. Cloudflare Access) intercepts an API call from
    // an offline-cached PWA shell and returns a 302 redirect to the edge login portal,
    // follow it via top-level navigation bypassing the SW cache so the user lands cleanly
    // on the Access login prompt instead of seeing an "unreachable" network error.
    if (resp.type === "opaqueredirect" || (resp.status >= 300 && resp.status < 400)) {
        if (typeof window !== "undefined") {
            const now = Date.now();
            let lastTs = 0;
            try {
                lastTs = Number(window.sessionStorage.getItem("sentinel_edge_auth_ts") || "0");
            } catch {
                // ignore storage restrictions
            }
            if (!Number.isFinite(lastTs) || now - lastTs > 8_000) {
                try {
                    window.sessionStorage.setItem("sentinel_edge_auth_ts", String(now));
                } catch {
                    // ignore
                }
                const target = new URL(window.location.href);
                target.searchParams.set("cf_auth", "1");
                window.location.assign(target.toString());
            }
        }
        throw new SentinelApiError(401, {
            code: "edge_auth_required",
            message: "Redirecting to Zero Trust sign-in…",
        });
    }

    if (resp.status === 204) {
        return undefined as T;
    }

    const text = await resp.text();
    let parsed: unknown = undefined;
    if (text) {
        try {
            parsed = JSON.parse(text) as unknown;
        } catch {
            if (!resp.ok) {
                throw new SentinelApiError(resp.status, {
                    code: `http_${resp.status}`,
                    message: text.slice(0, 260),
                });
            }
            throw new SentinelApiError(resp.status, {
                code: "invalid_response",
                message: "Server returned a non-JSON response",
            });
        }
    }

    if (!resp.ok) {
        throw new SentinelApiError(resp.status, (parsed ?? {}) as Partial<ApiErrorEnvelope>);
    }

    return parsed as T;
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

export const api = {
    authStatus: () => apiFetch<AuthStatusResponse>("/api/v1/auth/status"),
    authSetup: (username: string, password: string) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/setup", {
            method: "POST",
            body: JSON.stringify({ username, password }),
        }),
    authLogin: (username: string, password: string) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/login", {
            method: "POST",
            body: JSON.stringify({ username, password }),
        }),
    authLogout: () => apiFetch<void>("/api/v1/auth/logout", { method: "POST" }),

    // ── PWA Web Push (RFC 8291/8292) & Face ID / WebAuthn Passkeys ──────────
    vapidPublicKey: () => apiFetch<VapidPublicKeyResponse>("/api/v1/pwa/vapid-key"),
    listPushSubscriptions: () => apiFetch<PushSubscriptionSummary[]>("/api/v1/pwa/push/subscriptions"),
    subscribePush: (payload: SubscribePushRequest) =>
        apiFetch<PushSubscriptionSummary>("/api/v1/pwa/push/subscribe", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    unsubscribePush: (endpoint: string) =>
        apiFetch<{ unsubscribed: boolean }>("/api/v1/pwa/push/unsubscribe", {
            method: "POST",
            body: JSON.stringify({ endpoint }),
        }),
    sendTestPush: () => apiFetch<PushDispatchReport>("/api/v1/pwa/push/test", { method: "POST" }),

    listPasskeys: () => apiFetch<PasskeySummary[]>("/api/v1/auth/passkeys"),
    getPasskeyPolicy: () =>
        apiFetch<{ passkey_only: boolean; passkey_count: number }>("/api/v1/auth/passkeys/policy"),
    setPasskeyPolicy: (passkey_only: boolean) =>
        apiFetch<{ passkey_only: boolean; passkey_count: number }>("/api/v1/auth/passkeys/policy", {
            method: "PUT",
            body: JSON.stringify({ passkey_only }),
        }),
    startPasskeyRegister: () =>
        apiFetch<PasskeyChallengeResponse>("/api/v1/auth/passkeys/register/start", {
            method: "POST",
        }),
    finishPasskeyRegister: (payload: FinishPasskeyRegisterRequest) =>
        apiFetch<PasskeySummary>("/api/v1/auth/passkeys/register/finish", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    deletePasskey: (credentialId: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/auth/passkeys/${encodeURIComponent(credentialId)}`, {
            method: "DELETE",
        }),
    startPasskeyLogin: (username?: string) =>
        apiFetch<PasskeyChallengeResponse>("/api/v1/auth/passkey/login/start", {
            method: "POST",
            body: JSON.stringify({ username: username?.trim() || null }),
        }),
    finishPasskeyLogin: (payload: FinishPasskeyLoginRequest) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/passkey/login/finish", {
            method: "POST",
            body: JSON.stringify(payload),
        }),

    listLinkedDevices: (scope: "mine" | "household" = "mine") =>
        apiFetch<LinkedDeviceSummary[]>(
            scope === "household" ? "/api/v1/auth/devices?scope=household" : "/api/v1/auth/devices",
        ),
    updateLinkedDevice: (deviceId: string, payload: UpdateLinkedDeviceRequest) =>
        apiFetch<LinkedDeviceSummary>(`/api/v1/auth/devices/${encodeURIComponent(deviceId)}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
        }),
    sendLinkedDeviceCommand: (deviceId: string, payload: SendDeviceCommandRequest) =>
        apiFetch<SendDeviceCommandResponse>(`/api/v1/auth/devices/${encodeURIComponent(deviceId)}/command`, {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    revokeLinkedDevice: (deviceId: string) =>
        apiFetch<{ device_id: string; revoked: boolean }>(
            `/api/v1/auth/devices/${encodeURIComponent(deviceId)}/revoke`,
            { method: "POST" },
        ),
    deleteLinkedDevice: (deviceId: string) =>
        apiFetch<{ device_id: string; deleted: boolean }>(
            `/api/v1/auth/devices/${encodeURIComponent(deviceId)}`,
            { method: "DELETE" },
        ),

    listResources: () => apiFetch<Resource[]>("/api/v1/resources"),
    getResource: (id: string) => apiFetch<Resource>(`/api/v1/resources/${encodeURIComponent(id)}`),
    cameraTimeline: (id: string, startMs: number, endMs: number) =>
        apiFetch<CameraTimelineEvent[]>(
            `/api/v1/resources/${encodeURIComponent(id)}/timeline?start=${Math.floor(startMs)}&end=${Math.floor(endMs)}`,
        ),
    warmCameras: (resource_ids?: string[]) =>
        apiFetch<{ warming: number }>("/api/v1/cameras/warm", {
            method: "POST",
            body: JSON.stringify({ resource_ids: resource_ids ?? [] }),
        }),
    updateResourceTrust: (id: string, trust_state: TrustState) =>
        apiFetch<Resource>(`/api/v1/resources/${encodeURIComponent(id)}/trust`, {
            method: "POST",
            body: JSON.stringify({ trust_state }),
        }),

    listSpaces: () => apiFetch<Space[]>("/api/v1/spaces"),
    createSpace: (payload: {
        name: string;
        kind: SpaceKind;
        parent_id?: string | null;
        description?: string | null;
    }) => apiFetch<Space>("/api/v1/spaces", { method: "POST", body: JSON.stringify(payload) }),
    listRelationships: () => apiFetch<Relationship[]>("/api/v1/relationships"),
    createRelationship: (payload: { source_id: string; target_id: string; kind: RelationshipKind }) =>
        apiFetch<Relationship>("/api/v1/relationships", { method: "POST", body: JSON.stringify(payload) }),

    listIntegrationDescriptors: () => apiFetch<IntegrationDescriptor[]>("/api/v1/integrations/descriptors"),
    listIntegrations: () => apiFetch<IntegrationInstance[]>("/api/v1/integrations"),
    createIntegration: (payload: {
        provider_key: string;
        name: string;
        enabled: boolean;
        config: Record<string, unknown>;
    }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    toggleIntegration: (id: string, enabled: boolean) =>
        apiFetch<{ id: string; enabled: boolean }>(`/api/v1/integrations/${encodeURIComponent(id)}/toggle`, {
            method: "POST",
            body: JSON.stringify({ enabled }),
        }),
    deleteIntegration: (id: string) =>
        apiFetch<void>(`/api/v1/integrations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    restartIntegration: (id: string) =>
        apiFetch<{ integration_id: string; restarted: boolean }>(
            `/api/v1/runtime/integrations/${encodeURIComponent(id)}/restart`,
            { method: "POST" },
        ),

    listCommands: () => apiFetch<CommandDescriptor[]>("/api/v1/commands"),
    listCommandExecutions: (limit = 50) =>
        apiFetch<CommandExecution[]>(`/api/v1/commands/executions?limit=${limit}`),
    executeCommand: (req: Partial<CommandRequest> & { command_name: string }) =>
        apiFetch<CommandExecution>("/api/v1/commands/execute", {
            method: "POST",
            body: JSON.stringify(req),
        }),
    cancelCommand: (id: string) =>
        apiFetch<{ execution_id: string; cancelled: boolean }>(
            `/api/v1/commands/${encodeURIComponent(id)}/cancel`,
            { method: "POST" },
        ),

    listEvents: (params?: { resource_id?: string; correlation_id?: string; limit?: number }) => {
        const q = new URLSearchParams();
        if (params?.resource_id) q.set("resource_id", params.resource_id);
        if (params?.correlation_id) q.set("correlation_id", params.correlation_id);
        if (params?.limit) q.set("limit", String(params.limit));
        const suffix = q.toString() ? `?${q.toString()}` : "";
        return apiFetch<DomainEvent[]>(`/api/v1/events${suffix}`);
    },
    listAudit: (limit = 100) => apiFetch<AuditRecord[]>(`/api/v1/audit?limit=${limit}`),

    listAutomations: () => apiFetch<AutomationDefinition[]>("/api/v1/automations"),
    saveAutomation: (def: AutomationDefinition) =>
        apiFetch<AutomationDefinition>("/api/v1/automations", {
            method: "POST",
            body: JSON.stringify(def),
        }),
    dryRunAutomation: (def: AutomationDefinition) =>
        apiFetch<DryRunResult>("/api/v1/automations/dry-run", {
            method: "POST",
            body: JSON.stringify(def),
        }),
    deleteAutomation: (id: string) =>
        apiFetch<void>(`/api/v1/automations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    listAutomationRuns: (limit = 50) => apiFetch<AutomationRun[]>(`/api/v1/automations/runs?limit=${limit}`),

    homekitStatus: () => apiFetch<HomeKitStatus>("/api/v1/homekit/status"),
    homekitPairings: () => apiFetch<HomeKitPairing[]>("/api/v1/homekit/pairings"),
    removeHomekitPairing: (controllerId: string) =>
        apiFetch<void>(`/api/v1/homekit/pairings/${encodeURIComponent(controllerId)}`, { method: "DELETE" }),
    homekitPublished: () => apiFetch<HomeKitPublished[]>("/api/v1/homekit/published"),

    listTokens: () => apiFetch<AccessTokenSummary[]>("/api/v1/tokens"),
    createToken: (payload: {
        name: string;
        agent_type: string;
        scopes: PermissionScope[];
        expires_in_days?: number | null;
    }) => apiFetch<CreatedToken>("/api/v1/tokens", { method: "POST", body: JSON.stringify(payload) }),
    revokeToken: (id: string) =>
        apiFetch<void>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),

    impersonateRole: (roleId: string | null) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/impersonate", {
            method: "POST",
            body: JSON.stringify({ role_id: roleId }),
        }),
    updateMyProfile: (payload: UpdateUserProfileRequest) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/profile", {
            method: "PUT",
            body: JSON.stringify(payload),
        }),

    listRoles: () => apiFetch<RoleSummary[]>("/api/v1/roles"),
    createRole: (payload: SaveRoleRequest) =>
        apiFetch<RoleSummary>("/api/v1/roles", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    updateRole: (id: string, payload: SaveRoleRequest) =>
        apiFetch<RoleSummary>(`/api/v1/roles/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    deleteRole: (id: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/roles/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),

    listUsers: () => apiFetch<UserAccountSummary[]>("/api/v1/users"),
    createUser: (payload: { username: string; password: string; role_id?: string }) =>
        apiFetch<UserAccountSummary>("/api/v1/users", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    updateUserRole: (id: string, roleId: string) =>
        apiFetch<UserAccountSummary>(`/api/v1/users/${encodeURIComponent(id)}/role`, {
            method: "PUT",
            body: JSON.stringify({ role_id: roleId }),
        }),
    updateUserProfile: (id: string, payload: UpdateUserProfileRequest) =>
        apiFetch<UserAccountSummary>(`/api/v1/users/${encodeURIComponent(id)}/profile`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    resetUserPassword: (id: string, password: string) =>
        apiFetch<{ updated: boolean }>(`/api/v1/users/${encodeURIComponent(id)}/password`, {
            method: "POST",
            body: JSON.stringify({ password }),
        }),
    revokeUserSessions: (id: string) =>
        apiFetch<{ revoked: boolean }>(`/api/v1/users/${encodeURIComponent(id)}/revoke-sessions`, {
            method: "POST",
        }),
    deleteUser: (id: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/users/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),

    listHouseholdMembers: () => apiFetch<HouseholdMemberSummary[]>("/api/v1/household/members"),
    createHouseholdMember: (payload: SaveHouseholdMemberRequest) =>
        apiFetch<HouseholdMemberSummary>("/api/v1/household/members", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    updateHouseholdMember: (id: string, payload: SaveHouseholdMemberRequest) =>
        apiFetch<HouseholdMemberSummary>(`/api/v1/household/members/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    deleteHouseholdMember: (id: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/household/members/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    updateResourceAssignment: (id: string, payload: UpdateResourceAssignmentRequest) =>
        apiFetch<Resource>(`/api/v1/resources/${encodeURIComponent(id)}/assignment`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),

    systemDiagnostics: () => apiFetch<SystemDiagnostics>("/api/v1/system/diagnostics"),
    securityPosture: () => apiFetch<SecurityPosture>("/api/v1/security/posture"),
    runtimeIntrospection: () => apiFetch<RuntimeIntrospection>("/api/v1/runtime/introspection"),
    listLiveState: () => apiFetch<LiveResourceState[]>("/api/v1/runtime/live-state"),
    createBackup: () =>
        apiFetch<{ path: string; size_bytes: number }>("/api/v1/system/backup", { method: "POST" }),
    getNasBackup: () => apiFetch<NasBackupConfigView>("/api/v1/system/nas-backup"),
    saveNasBackup: (payload: SaveNasBackupRequest) =>
        apiFetch<NasBackupConfigView>("/api/v1/system/nas-backup", {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    deleteNasBackup: () => apiFetch<{ deleted: boolean }>("/api/v1/system/nas-backup", { method: "DELETE" }),
    testNasBackup: (payload?: SaveNasBackupRequest) =>
        apiFetch<NasBackupTestResult>("/api/v1/system/nas-backup/test", {
            method: "POST",
            body: payload ? JSON.stringify(payload) : undefined,
        }),
    runNasBackupNow: () => apiFetch<NasBackupRunResult>("/api/v1/system/nas-backup/run", { method: "POST" }),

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

    // ── IDE Themes & Preferences ─────────────────────────────────────────────
    listCustomThemes: () => apiFetch<CustomThemeRecord[]>("/api/v1/themes"),
    upsertCustomTheme: (theme: CustomThemeRecord) =>
        apiFetch<CustomThemeRecord>("/api/v1/themes", {
            method: "POST",
            body: JSON.stringify(theme),
        }),
    deleteCustomTheme: (id: string) =>
        apiFetch<void>(`/api/v1/themes/${encodeURIComponent(id)}`, { method: "DELETE" }),
    getPreference: (key: string) =>
        apiFetch<Record<string, unknown>>(`/api/v1/preferences/${encodeURIComponent(key)}`),
    putPreference: (key: string, value: unknown) =>
        apiFetch<{ key: string; value: unknown }>(`/api/v1/preferences/${encodeURIComponent(key)}`, {
            method: "PUT",
            body: JSON.stringify({ value }),
        }),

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
    listAiChatMessages: (sessionId: string) =>
        apiFetch<AiChatMessage[]>(`/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/messages`),
    sendAiChatMessage: (sessionId: string, message: string, profileId?: string | null, taskMode?: boolean) =>
        apiFetch<AgentChatTurnResponse>(
            `/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
            {
                method: "POST",
                body: JSON.stringify({
                    message,
                    ...(profileId ? { profile_id: profileId } : {}),
                    ...(taskMode ? { task_mode: true } : {}),
                }),
            },
        ),
    streamAiChatMessage: async (
        sessionId: string,
        message: string,
        profileId: string | null | undefined,
        onEvent: (event: AgentStreamEvent) => void,
        signal?: AbortSignal,
        pinnedModules?: string[],
        taskMode?: boolean,
    ): Promise<void> => {
        const headers = new Headers({
            "Content-Type": "application/json",
            Accept: "text/event-stream",
        });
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
    executeAgentAction: (tool_name: string, args: Record<string, unknown>) =>
        apiFetch<Record<string, unknown>>("/api/v1/ai/chat/execute-action", {
            method: "POST",
            body: JSON.stringify({ tool_name, arguments: args }),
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

    // ── LIFX Native Wi-Fi LAN & Matter QR Setup ─────────────────────────────
    parseLifxMatterQr: (raw: string) =>
        apiFetch<ParsedMatterQr>("/api/v1/integrations/lifx/parse-qr", {
            method: "POST",
            body: JSON.stringify({ raw }),
        }),
    discoverLifxBulbs: (body?: { target_ips?: string[]; scan_subnets?: string[] }) =>
        apiFetch<DiscoveredLifxBulb[]>("/api/v1/integrations/lifx/discover", {
            method: "POST",
            body: JSON.stringify({
                target_ips: body?.target_ips ?? [],
                scan_subnets: body?.scan_subnets ?? [],
            }),
        }),
    connectLifx: (body?: {
        name?: string;
        target_ips?: string[];
        scan_subnets?: string[];
        bulb_matter_codes?: Record<string, string>;
    }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations/lifx/connect", {
            method: "POST",
            body: JSON.stringify({
                name: body?.name ?? null,
                target_ips: body?.target_ips ?? [],
                scan_subnets: body?.scan_subnets ?? [],
                bulb_matter_codes: body?.bulb_matter_codes ?? {},
            }),
        }),
    configureLifxBulb: (body: {
        resource_id?: string | null;
        serial?: string | null;
        ip?: string | null;
        name?: string | null;
        room_name?: string | null;
        matter_code?: string | null;
        identify?: boolean;
        clear_room?: boolean;
    }) =>
        apiFetch<{
            ok?: boolean;
            identified?: boolean;
            serial: string;
            ip?: string;
            name?: string | null;
            room_name?: string | null;
            integration_id: string;
            synced_resources?: number;
            homekit_published?: boolean;
        }>("/api/v1/integrations/lifx/configure-bulb", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    configureHueBulb: (body: {
        resource_id: string;
        name?: string | null;
        room_name?: string | null;
        identify?: boolean;
        clear_room?: boolean;
    }) =>
        apiFetch<{
            ok: boolean;
            identified?: boolean;
            resource_id: string;
            name?: string | null;
            room_name?: string | null;
            created_room?: boolean;
            synced_resources?: number;
        }>("/api/v1/integrations/hue/configure-bulb", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    provisionLifxWifi: (body: {
        resource_id?: string | null;
        serial?: string | null;
        bulb_ip?: string | null;
        bulb_ap_ip?: string | null;
        ssid: string;
        password?: string | null;
        security?: number;
        target_subnet?: string | null;
    }) =>
        apiFetch<{
            provisioned: boolean;
            acknowledged?: boolean;
            bulb_unreachable?: boolean;
            needs_softap?: boolean;
            ssid: string;
            bulb_ip: string;
            transport: string;
            saved_subnets?: string[];
            used_unifi_passphrase?: boolean;
            note: string;
        }>("/api/v1/integrations/lifx/migrate-wifi", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getLifxWifiProfile: () =>
        apiFetch<{
            default_ssid: string;
            passwords_by_ssid: Record<string, string>;
            saved_ssids: string[];
            scan_subnets: string[];
        }>("/api/v1/integrations/lifx/wifi-profile"),
    saveLifxWifiProfile: (body: { ssid: string; password?: string | null; target_subnet?: string | null }) =>
        apiFetch<{
            saved: boolean;
            ssid: string;
            password_saved: boolean;
            scan_subnets: string[];
        }>("/api/v1/integrations/lifx/wifi-profile", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    moveLifxBulbVlan: (body: {
        resource_id?: string | null;
        serial?: string | null;
        mac?: string | null;
        network_id?: string | null;
        network_name?: string | null;
        clear?: boolean;
    }) =>
        apiFetch<{
            ok: boolean;
            mac: string;
            override_enabled: boolean;
            network_id: string;
            network_name: string;
            vlan?: number | null;
            subnet?: string;
            bulb_ip?: string;
            reconnected: boolean;
        }>("/api/v1/integrations/lifx/move-vlan", {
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

export type StatsRangeKey = "24h" | "7d" | "30d" | "90d" | "year" | "all";

export interface StatsRankedEntity {
    id?: string | null;
    name: string;
    subtitle?: string | null;
    count: number;
    share_pct: number;
}

export interface DailyStatPoint {
    day: string;
    total_events: number;
    total_commands: number;
    automation_runs: number;
    motion_events: number;
    smart_detections: number;
    light_events: number;
    climate_events: number;
    avg_temp_f?: number | null;
    min_temp_f?: number | null;
    max_temp_f?: number | null;
    avg_humidity_pct?: number | null;
    avg_poe_watts?: number | null;
    peak_poe_watts?: number | null;
    peak_clients: number;
}

export interface HourlyRhythmPoint {
    hour: number;
    label: string;
    activity: number;
    detections: number;
    commands: number;
}

export interface DayHighlight {
    day: string;
    label: string;
    value: number;
    unit: string;
}

export interface SecurityStats {
    total_motion: number;
    total_smart_detections: number;
    person: number;
    vehicle: number;
    package: number;
    animal: number;
    doorbell_rings: number;
    other_smart: number;
    camera_bookmarks: number;
    top_cameras: StatsRankedEntity[];
}

export interface LightingStats {
    light_events: number;
    light_commands: number;
    switch_toggles: number;
    brightness_changes: number;
    color_changes: number;
    scene_activations: number;
    top_lights: StatsRankedEntity[];
}

export interface ClimateStats {
    climate_events: number;
    avg_temp_f?: number | null;
    min_temp_f?: number | null;
    max_temp_f?: number | null;
    avg_target_temp_f?: number | null;
    avg_humidity_pct?: number | null;
    hvac_heating_samples: number;
    hvac_cooling_samples: number;
    hvac_idle_samples: number;
    hvac_active_pct: number;
}

export interface NetworkStats {
    network_events: number;
    peak_clients: number;
    avg_poe_watts?: number | null;
    peak_poe_watts?: number | null;
    estimated_poe_kwh?: number | null;
    guest_passes_issued: number;
    top_apps: StatsRankedEntity[];
}

export interface WrappedHighlight {
    id: string;
    category: string;
    headline: string;
    stat_value: string;
    detail: string;
}

export interface WrappedSummary {
    year: number;
    is_december: boolean;
    days_tracked: number;
    persona_id: string;
    persona_title: string;
    persona_tagline: string;
    persona_traits: string[];
    signature_hour: number;
    signature_hour_label: string;
    night_owl_pct: number;
    highlights: WrappedHighlight[];
}

export interface HouseholdStatsReport {
    range: string;
    start_date: string;
    end_date: string;
    generated_at: string;
    first_recorded_at?: string | null;
    active_days: number;
    total_events: number;
    total_commands: number;
    automation_runs: number;
    tracked_resources: number;
    healthy_resources: number;
    maintenance_logged: number;
    available_years: number[];
    days: DailyStatPoint[];
    hourly_rhythm: HourlyRhythmPoint[];
    security: SecurityStats;
    lighting: LightingStats;
    climate: ClimateStats;
    network: NetworkStats;
    top_actors: StatsRankedEntity[];
    top_commands: StatsRankedEntity[];
    top_automations: StatsRankedEntity[];
    busiest_day?: DayHighlight | null;
    warmest_day?: DayHighlight | null;
    coolest_day?: DayHighlight | null;
    peak_power_day?: DayHighlight | null;
    wrapped: WrappedSummary;
}

export interface DiscoveredLifxBulb {
    serial: string;
    ip: string;
    port: number;
    label: string;
    group_id: string;
    group_label: string;
    on: boolean;
    brightness: number;
    hue_deg: number;
    saturation_pct: number;
    kelvin: number;
    product_id?: number | null;
    model: string;
    firmware_version?: string | null;
    supports_color: boolean;
}

export interface ParsedMatterQr {
    raw: string;
    kind: "matter_qr" | "matter_manual_code" | "homekit_code" | "unknown" | string;
    valid: boolean;
    vendor_id?: number | null;
    vendor_name?: string | null;
    product_id?: number | null;
    discriminator?: number | null;
    passcode?: number | null;
    formatted_manual_code?: string | null;
    notes: string;
}

export interface GuestSearchEngine {
    prefix: string;
    name: string;
    url: string;
}

export type GuestSectionId = "devices" | "links" | "notes" | "wifi";

export interface GuestNote {
    id: string;
    title: string;
    body: string;
    icon: string;
    span?: "half" | "full";
}

export interface GuestLink {
    id: string;
    name: string;
    url: string;
    description: string;
    category: string;
}

export interface ActionApprovalRecord {
    id: string;
    tool_name: string;
    arguments: Record<string, unknown>;
    ai_provider: string;
    summary: string;
    policy_id: string | null;
    policy_name: string | null;
    requested_by_actor_id: string;
    requested_by_label: string;
    status: "pending" | "approved" | "denied" | "expired" | string;
    created_at: string;
    expires_at: string;
    resolved_at: string | null;
    resolved_by: string | null;
    execution_result: Record<string, unknown> | null;
    push_delivered: number;
}

export interface FirewallFlowEntry {
    id: string;
    timestamp: string;
    subject: string;
    source_zone: string;
    dest_zone: string;
    target_type: string;
    target_id: string;
    action: string;
    effect: string;
    allowed: boolean;
    requires_approval: boolean;
    dry_run: boolean;
    simulated: boolean;
    policy_id: string | null;
    policy_name: string | null;
    reason: string;
}

export interface GuestAllowedDevice {
    resource_id: string;
    label?: string | null;
    allow_power: boolean;
    allow_brightness: boolean;
    allow_climate: boolean;
    allow_hatch?: boolean;
    read_only?: boolean;
    min_temp_f?: number | null;
    max_temp_f?: number | null;
}

export interface SitterContact {
    name: string;
    role: string;
    phone: string;
}

export interface BabysitterProfile {
    child_name: string;
    bedtime_hhmm: string;
    monitor_notes: string;
    bedtime_routine: string;
    allergies_notes: string;
    house_address: string;
    emergency_contacts: SitterContact[];
    allowed_devices: GuestAllowedDevice[];
}

export interface GuestPortalConfig {
    enabled: boolean;
    hero_badge?: string;
    title: string;
    subtitle: string;
    access_mode: "open" | "pass" | "pin";
    pass_token: string;
    pin_code: string;
    theme_id: string;
    show_clock?: boolean;
    show_weather: boolean;
    footer_text?: string;
    section_order?: GuestSectionId[];
    hidden_sections?: GuestSectionId[];
    wifi_ssid: string;
    wifi_password: string;
    wifi_security: "WPA" | "nopass";
    search_enabled: boolean;
    search_default_engine: string;
    search_engines: GuestSearchEngine[];
    house_notes: GuestNote[];
    links: GuestLink[];
    allowed_devices: GuestAllowedDevice[];
    public_url?: string;
    captive_auto_authorize?: boolean;
    captive_session_minutes?: number;
    babysitter?: BabysitterProfile;
}

export interface GuestDeviceView {
    id: string;
    name: string;
    kind: string;
    health: string;
    is_hatch?: boolean;
    allow_power: boolean;
    allow_brightness: boolean;
    allow_climate: boolean;
    allow_hatch?: boolean;
    read_only?: boolean;
    min_temp_f: number;
    max_temp_f: number;
    state: Record<string, unknown>;
}

export interface GuestPortalPublicResponse {
    enabled: boolean;
    unlocked: boolean;
    invalid_credential?: boolean;
    pass_expired?: boolean;
    expired_pass_label?: string | null;
    access_mode: "open" | "pass" | "pin";
    hero_badge?: string;
    title: string;
    subtitle: string;
    theme_id: string;
    show_clock?: boolean;
    footer_text?: string;
    section_order?: GuestSectionId[];
    hidden_sections?: GuestSectionId[];
    active_pass?: {
        label: string;
        pass_type: string;
        expires_at?: string | null;
        include_binder: boolean;
    } | null;
    babysitter?: BabysitterProfile | null;
    house_binder?: HouseBinderResponse | null;
    weather_location?: {
        label: string;
        latitude: number;
        longitude: number;
        unit: "F" | "C";
    } | null;
    wifi?: {
        ssid: string;
        password: string;
        security: string;
    } | null;
    search?: {
        enabled: boolean;
        default_engine: string;
        engines: GuestSearchEngine[];
    };
    house_notes?: GuestNote[];
    links?: GuestLink[];
    devices?: GuestDeviceView[];
    captive?: {
        auto_authorize: boolean;
        session_minutes: number;
    };
}

export interface PolicyTimeWindow {
    start_hhmm: string;
    end_hhmm: string;
    days?: number[] | null;
}

export interface PolicyConditions {
    lan_only?: boolean;
    allowed_cidrs?: string[];
    time_window?: PolicyTimeWindow | null;
    expires_at?: string | null;
    require_approved_device?: boolean;
    source_zone?: string | null;
    dest_zone?: string | null;
    log_matches?: boolean;
    ai_providers?: string[];
    max_calls_per_hour?: number | null;
    block_exterior?: boolean;
    dry_run?: boolean;
}

export type PolicyEffect = "allow" | "deny" | "require_approval" | "audit";
export type PolicySubjectType = "any" | "role" | "user" | "device" | "ai_agent" | "api_token" | "zone";
export type PolicyTargetType =
    | "all"
    | "service"
    | "resource"
    | "resource_kind"
    | "space"
    | "section"
    | "command"
    | "ai_tool"
    | "ai_risk"
    | "automation";

export interface AccessPolicyRecord {
    id: string;
    name: string;
    description: string;
    enabled: boolean;
    priority: number;
    effect: PolicyEffect;
    subject_type: PolicySubjectType;
    subject_id?: string | null;
    target_type: PolicyTargetType;
    target_id?: string | null;
    actions: string[];
    conditions: PolicyConditions;
    created_by: string;
    created_at: string;
    updated_at: string;
}

export interface CreatePolicyInput {
    name: string;
    description?: string;
    enabled?: boolean;
    priority?: number;
    effect: PolicyEffect;
    subject_type: PolicySubjectType;
    subject_id?: string | null;
    target_type: PolicyTargetType;
    target_id?: string | null;
    actions?: string[];
    conditions?: PolicyConditions;
}

export interface UpdatePolicyInput {
    name?: string;
    description?: string;
    enabled?: boolean;
    priority?: number;
    effect?: PolicyEffect;
    subject_type?: PolicySubjectType;
    subject_id?: string | null;
    target_type?: PolicyTargetType;
    target_id?: string | null;
    actions?: string[];
    conditions?: PolicyConditions;
}

export interface PolicyTraceEntry {
    policy_id: string;
    policy_name: string;
    priority: number;
    effect: string;
    matched: boolean;
    reason: string;
}

export interface PolicyDecision {
    allowed: boolean;
    effect: string;
    matched_policy_id?: string | null;
    matched_policy_name?: string | null;
    reason: string;
    trace: PolicyTraceEntry[];
    requires_approval?: boolean;
    audit_logged?: boolean;
    dry_run_matched?: boolean;
}

export interface DeviceEnrollmentRecord {
    id: string;
    code: string;
    label: string;
    target_user_id: string;
    auto_approve: boolean;
    trust_expires_at?: string | null;
    lan_only: boolean;
    max_uses: number;
    uses_count: number;
    expires_at: string;
    revoked: boolean;
    created_by: string;
    created_at: string;
}

export interface EnrollmentPublicInfo {
    valid: boolean;
    label: string;
    target_user_label: string;
    target_role_name: string;
    auto_approve: boolean;
    lan_only: boolean;
    expires_at: string;
    trust_expires_at?: string | null;
    reason?: string | null;
}

export interface RedeemEnrollmentResponse {
    device_id: string;
    trust_status: string;
    session: AuthSessionInfo;
}

export interface CurrentDeviceTrustStatus {
    device_id?: string | null;
    device_name?: string | null;
    trust_status: "approved" | "pending" | "blocked" | string;
    trust_expires_at?: string | null;
    lan_only: boolean;
}

export interface AccessRequestRecord {
    id: string;
    request_type: "device_approval" | "service_access" | "resource_access" | string;
    user_id: string;
    device_id?: string | null;
    device_name?: string | null;
    target_type?: string | null;
    target_id?: string | null;
    target_label?: string | null;
    reason: string;
    status: "pending" | "approved" | "denied" | string;
    decided_by?: string | null;
    decided_at?: string | null;
    created_at: string;
}

export interface AccessMatrixServiceEntry {
    service_id: string;
    name: string;
    url: string;
    has_allowlist: boolean;
    allowed_user_ids: string[];
    allowed_device_ids: string[];
    denied_user_ids: string[];
}

export interface AccessMatrixSummary {
    pending_requests_count: number;
    pending_devices_count: number;
    active_policies_count: number;
    services: AccessMatrixServiceEntry[];
}

export interface RadarFrame {
    id: string;
    timestamp: number;
    kind: "past" | "live" | "nowcast" | string;
    label: string;
    tile_url: string;
}

export interface WeatherAlertItem {
    id: string;
    event: string;
    severity: string;
    urgency: string;
    headline: string;
    description: string;
    instruction?: string | null;
    area_desc: string;
    effective?: string | null;
    expires?: string | null;
}

export interface WeatherRadarMetaResponse {
    generated_at: number;
    default_source: "nexrad" | "rainviewer" | string;
    nexrad_available: boolean;
    nexrad_frames: RadarFrame[];
    forecast_frames: RadarFrame[];
    rainviewer_frames: RadarFrame[];
    satellite_tile_url: string;
    satellite_vis_tile_url: string;
    echo_tops_tile_url: string;
    precip_1h_tile_url: string;
    precip_24h_tile_url: string;
    nws_hazards_tile_url: string;
    basemap_dark_url: string;
    basemap_dark_labels_url: string;
    basemap_light_url: string;
    basemap_light_labels_url: string;
    basemap_satellite_url: string;
    basemap_topo_url: string;
    alerts: WeatherAlertItem[];
}

export interface RadarFieldPoint {
    lat: number;
    lon: number;
    temp_f: number;
    wind_speed_mph: number;
    wind_dir_deg: number;
    wind_gust_mph?: number | null;
    weather_code: number;
}

export interface RadarFieldResponse {
    south: number;
    west: number;
    north: number;
    east: number;
    rows: number;
    cols: number;
    points: RadarFieldPoint[];
}

export interface RadarWarningFeature {
    id?: string;
    type: "Feature";
    geometry: {
        type: string;
        coordinates: unknown;
    };
    properties: {
        ps?: string;
        phenomena?: string;
        significance?: string;
        wfo?: string;
        expire?: string;
        issue?: string;
        [key: string]: unknown;
    };
}

export interface RadarWarningsGeoJson {
    type: "FeatureCollection";
    features: RadarWarningFeature[];
}

export interface WeatherCurrentConditions {
    temp_f: number;
    feels_like_f: number;
    humidity_pct: number;
    dew_point_f?: number | null;
    weather_code: number;
    is_day: boolean;
    wind_speed_mph: number;
    wind_gust_mph?: number | null;
    wind_dir_deg?: number | null;
    pressure_hpa?: number | null;
    pressure_inhg?: number | null;
    visibility_mi?: number | null;
    cloud_cover_pct?: number | null;
    uv_index?: number | null;
    precip_in?: number | null;
}

export interface WeatherMinutelyPoint {
    time: string;
    precip_in: number;
    rain_in?: number | null;
    snowfall_in?: number | null;
    weather_code?: number | null;
}

export interface WeatherHourlyPoint {
    time: string;
    temp_f: number;
    feels_like_f?: number | null;
    weather_code: number;
    is_day: boolean;
    precip_prob_pct?: number | null;
    precip_in?: number | null;
    snowfall_in?: number | null;
    wind_speed_mph?: number | null;
    wind_gust_mph?: number | null;
    wind_dir_deg?: number | null;
    humidity_pct?: number | null;
    dew_point_f?: number | null;
    cloud_cover_pct?: number | null;
    pressure_hpa?: number | null;
    uv_index?: number | null;
}

export interface WeatherDailyPoint {
    date: string;
    weather_code: number;
    temp_max_f: number;
    temp_min_f: number;
    feels_like_max_f?: number | null;
    feels_like_min_f?: number | null;
    sunrise?: string | null;
    sunset?: string | null;
    daylight_seconds?: number | null;
    sunshine_seconds?: number | null;
    uv_index_max?: number | null;
    precip_sum_in?: number | null;
    snowfall_sum_in?: number | null;
    precip_hours?: number | null;
    precip_prob_max_pct?: number | null;
    wind_speed_max_mph?: number | null;
    wind_gust_max_mph?: number | null;
    wind_dir_dominant_deg?: number | null;
}

export interface WeatherAqiHourlyPoint {
    time: string;
    us_aqi?: number | null;
    pm2_5?: number | null;
}

export interface WeatherAirQuality {
    us_aqi?: number | null;
    european_aqi?: number | null;
    pm2_5?: number | null;
    pm10?: number | null;
    ozone?: number | null;
    nitrogen_dioxide?: number | null;
    sulphur_dioxide?: number | null;
    carbon_monoxide?: number | null;
    hourly_aqi?: WeatherAqiHourlyPoint[];
}

export interface LocalWeatherStationReading {
    station_name: string;
    station_type: string;
    source_kind: "pws_ingest" | "sentinel_sensor" | string;
    is_fresh: boolean;
    observed_at: string;
    age_seconds: number;
    temp_f?: number | null;
    humidity_pct?: number | null;
    dew_point_f?: number | null;
    pressure_inhg?: number | null;
    pressure_hpa?: number | null;
    pressure_trend?: "rising" | "steady" | "falling" | string | null;
    wind_speed_mph?: number | null;
    wind_gust_mph?: number | null;
    wind_dir_deg?: number | null;
    rain_rate_in?: number | null;
    rain_daily_in?: number | null;
    uv_index?: number | null;
    solar_radiation_wm2?: number | null;
    regional_temp_delta_f?: number | null;
}

export interface WeatherForecastResponse {
    fetched_at: string;
    timezone: string;
    latitude: number;
    longitude: number;
    current: WeatherCurrentConditions;
    regional_current: WeatherCurrentConditions;
    minutely_15?: WeatherMinutelyPoint[];
    regional_pressure_trend?: "rising" | "steady" | "falling" | string | null;
    hourly: WeatherHourlyPoint[];
    daily: WeatherDailyPoint[];
    air_quality?: WeatherAirQuality | null;
    alerts: WeatherAlertItem[];
    local_station?: LocalWeatherStationReading | null;
    outdoor_sensor_count: number;
}

// ── Shared TanStack Query Option Factories ───────────────────────────────────

export const sentinelQueries = {
    workspaces: () =>
        queryOptions({
            queryKey: ["workspaces"] as const,
            queryFn: api.listWorkspaces,
            staleTime: 30_000,
        }),
    launcherApps: (includeArchived = false) =>
        queryOptions({
            queryKey: ["launcher-apps", includeArchived] as const,
            queryFn: () => api.listLauncherApps(includeArchived),
            staleTime: 30_000,
        }),
    discoverySuggestions: () =>
        queryOptions({
            queryKey: ["launcher-suggestions"] as const,
            queryFn: api.listDiscoverySuggestions,
            staleTime: 60_000,
        }),
    feeds: () =>
        queryOptions({
            queryKey: ["feeds"] as const,
            queryFn: api.listFeeds,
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
            queryFn: () => api.listFeedArticles(params),
            staleTime: 20_000,
        }),
    resources: () =>
        queryOptions({
            queryKey: ["resources"] as const,
            queryFn: api.listResources,
            staleTime: 15_000,
        }),
    discoveredDevices: () =>
        queryOptions({
            queryKey: ["discovered-devices"] as const,
            queryFn: api.listDiscoveredDevices,
            staleTime: 20_000,
        }),
    commands: () =>
        queryOptions({
            queryKey: ["commands"] as const,
            queryFn: api.listCommands,
            staleTime: 60_000,
        }),
    automations: () =>
        queryOptions({
            queryKey: ["automations"] as const,
            queryFn: api.listAutomations,
            staleTime: 30_000,
        }),
    events: (limit = 40) =>
        queryOptions({
            queryKey: ["events"] as const,
            queryFn: () => api.listEvents({ limit }),
            staleTime: 15_000,
        }),
    runtimeIntrospection: () =>
        queryOptions({
            queryKey: ["runtime-introspection"] as const,
            queryFn: api.runtimeIntrospection,
            staleTime: 15_000,
        }),
    searchEngines: () =>
        queryOptions({
            queryKey: ["preference", "search_engines"] as const,
            queryFn: () => api.getPreference("search_engines"),
            staleTime: 60_000,
        }),
    houseOverview: () =>
        queryOptions({
            queryKey: ["house-overview"] as const,
            queryFn: api.houseOverview,
            staleTime: 20_000,
        }),
    houseAssets: (systemId?: string | null) =>
        queryOptions({
            queryKey: ["house-assets", systemId ?? "all"] as const,
            queryFn: () => api.houseListAssets(systemId),
            staleTime: 20_000,
        }),
    houseAssetDetail: (assetId: string) =>
        queryOptions({
            queryKey: ["house-asset", assetId] as const,
            queryFn: () => api.houseGetAssetDetail(assetId),
            staleTime: 15_000,
        }),
    houseCircuits: (panelAssetId?: string | null) =>
        queryOptions({
            queryKey: ["house-circuits", panelAssetId ?? "all"] as const,
            queryFn: () => api.houseListCircuits(panelAssetId),
            staleTime: 20_000,
        }),
    houseRelationships: (assetId?: string | null) =>
        queryOptions({
            queryKey: ["house-relationships", assetId ?? "all"] as const,
            queryFn: () => api.houseListRelationships(assetId),
            staleTime: 20_000,
        }),
    houseDocuments: () =>
        queryOptions({
            queryKey: ["house-documents"] as const,
            queryFn: api.houseListDocuments,
            staleTime: 20_000,
        }),
    houseMaintenanceEntries: (assetId?: string | null) =>
        queryOptions({
            queryKey: ["house-maintenance-entries", assetId ?? "all"] as const,
            queryFn: () => api.houseListMaintenanceEntries(assetId),
            staleTime: 20_000,
        }),
    houseMaintenanceTasks: (assetId?: string | null) =>
        queryOptions({
            queryKey: ["house-maintenance-tasks", assetId ?? "all"] as const,
            queryFn: () => api.houseListMaintenanceTasks(assetId),
            staleTime: 20_000,
        }),
    houseQuestions: (status?: string | null) =>
        queryOptions({
            queryKey: ["house-questions", status ?? "all"] as const,
            queryFn: () => api.houseListQuestions({ status }),
            staleTime: 20_000,
        }),
};
