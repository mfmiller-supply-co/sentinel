import type { components } from "./generated";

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

export interface SystemUpdateStatus {
    channel: string;
    repo: string;
    current_version: string;
    current_sha: string;
    current_short_sha: string;
    current_built_at?: string | null;
    latest_sha?: string | null;
    latest_short_sha?: string | null;
    latest_built_at?: string | null;
    latest_message?: string | null;
    update_available: boolean;
    updater_configured: boolean;
    check_error?: string | null;
}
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
    demo_mode?: boolean;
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

export interface CompiledAutomationResponse {
    definition: AutomationDefinition;
    dry_run: DryRunResult;
    explanation: string;
    engine_used: "ai" | "local_compiler" | string;
    warnings: string[];
}

export interface ProactiveInsightAction {
    label: string;
    kind: "navigate" | "command" | "compile_automation" | string;
    href?: string | null;
    command_name?: string | null;
    resource_id?: string | null;
    input?: Record<string, unknown> | null;
    prompt?: string | null;
}

export interface ProactiveInsight {
    id: string;
    severity: "critical" | "warning" | "info" | string;
    category: "maintenance" | "climate" | "lighting" | "security" | "automations" | "devices" | string;
    title: string;
    detail: string;
    detected_at: string;
    resource_id?: string | null;
    actions: ProactiveInsightAction[];
}

export interface ProactiveInsightsResponse {
    generated_at: string;
    summary: string;
    counts: {
        critical: number;
        warning: number;
        info: number;
    };
    insights: ProactiveInsight[];
}

export interface CircuitLoadContributor {
    name: string;
    watts: number;
    kind: string;
}

export interface CircuitLiveLoad {
    circuit_id: string;
    panel_asset_id: string;
    label: string;
    positions: number[];
    amperes?: number | null;
    voltage: number;
    continuous_capacity_watts?: number | null;
    live_watts: number;
    estimated_amps: number;
    load_pct?: number | null;
    status: "idle" | "nominal" | "elevated" | "high" | string;
    contributors: CircuitLoadContributor[];
}

export interface CircuitLoadsResponse {
    generated_at: string;
    total_live_watts: number;
    live_cost_per_hour: number;
    projected_monthly_usd: number;
    rate_per_kwh: number;
    currency: string;
    active_circuits_count: number;
    circuits: CircuitLiveLoad[];
}

export interface WatchdogCheck {
    id: string;
    label: string;
    status: "ok" | "warn" | "critical" | string;
    summary: string;
    detail?: string | null;
    healable: boolean;
}

export interface WatchdogStatusResponse {
    checked_at: string;
    overall_status: "healthy" | "attention" | "degraded" | string;
    uptime_seconds: number;
    db_size_bytes: number;
    wal_size_bytes: number;
    checks: WatchdogCheck[];
}

export interface WatchdogHealRequest {
    checkpoint_wal?: boolean;
    reconnect_degraded_integrations?: boolean;
    trigger_stale_backup?: boolean;
}

export interface WatchdogHealActionResult {
    action: string;
    succeeded: boolean;
    detail: string;
}

export interface WatchdogHealResponse {
    ran_at: string;
    actions: WatchdogHealActionResult[];
    status_after: WatchdogStatusResponse;
}

export interface HostResourcesSnapshot {
    hostname: string;
    os: string;
    arch: string;
    cpu_cores: number;
    cpu_used_pct: number;
    load_avg_1m: number | null;
    ram_used_bytes: number;
    ram_total_bytes: number;
    ram_used_pct: number;
    storage_used_bytes: number;
    storage_total_bytes: number;
    storage_used_pct: number;
    storage_mount: string;
    cpu_temp_c: number | null;
    host_uptime_seconds: number | null;
}
