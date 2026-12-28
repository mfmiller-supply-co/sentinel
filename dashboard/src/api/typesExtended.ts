import type { AuthSessionInfo } from "./typesCore";
import type {
    ArchitectureTopologyDto,
    GuestNote,
    HouseBinderResponse,
    NormalizedLanClient,
    TelemetrySeriesResponse,
} from "./typesDomain";

export type { ArchitectureTopologyDto, NormalizedLanClient, TelemetrySeriesResponse };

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

export interface MatterBleBridgeInfo {
    bridge_id?: string;
    bridgeId?: string;
    label: string;
    kind: "web_bluetooth" | "esp32" | "local" | string;
    connected_at?: string;
    connectedAt?: string;
    device_count?: number;
    deviceCount?: number;
}

export interface MatterStatusResponse {
    integration_id: string | null;
    controller_online: boolean;
    ready: boolean;
    controller_url: string;
    node_count: number;
    ble_bridges: MatterBleBridgeInfo[];
    wifi_ssid: string | null;
    has_wifi_password: boolean;
    default_vlan_id: string | null;
    default_vlan_name: string | null;
    error: string | null;
}

export interface MatterCommissionJob {
    job_id: string;
    step:
        | "decoding"
        | "waiting_ble"
        | "commissioning"
        | "joining_wifi"
        | "syncing"
        | "completed"
        | "failed"
        | string;
    progress_pct: number;
    message: string;
    done: boolean;
    error?: string | null;
    node_id?: string | null;
    resource_id?: string | null;
    updated_at: string;
}

export interface GuestSearchEngine {
    prefix: string;
    name: string;
    url: string;
}

export type GuestSectionId = "devices" | "links" | "notes" | "wifi";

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

export interface DiscoveredGoveeLight {
    device_id: string;
    sku: string;
    name: string;
    ip?: string | null;
    mac?: string | null;
    lan_control: boolean;
    cloud_connected: boolean;
    on: boolean;
    brightness?: number | null;
    color_temp_k?: number | null;
    hue?: number | null;
    saturation?: number | null;
    r?: number | null;
    g?: number | null;
    b?: number | null;
    wifi_version?: string | null;
    ble_version?: string | null;
}

export interface VisionStatusResponse {
    onnx_sidecar_url: string;
    onnx_sidecar_ready: boolean;
    onnx_models: string[];
    active_embedder: string;
    subject_count: number;
    sample_count: number;
    needs_reindex_count: number;
    untagged_count: number;
}

export interface NormalizedCropBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface VisionSubjectView {
    id: string;
    name: string;
    kind: "person" | "pet" | "wildlife" | "regular" | string;
    household_member_id?: string | null;
    notify_mode: "always" | "normal" | "quiet" | "mute" | string;
    notes?: string | null;
    sample_count: number;
    day_sample_count: number;
    night_ir_sample_count: number;
    negative_count: number;
    preview_crops: string[];
    created_at: string;
    updated_at: string;
}

export interface VisionSampleView {
    id: string;
    subject_id: string;
    resource_id?: string | null;
    event_id?: string | null;
    detection_kind: string;
    lighting: "day" | "night_ir" | string;
    embedder_id: string;
    crop_b64: string;
    is_negative: boolean;
    source: string;
    created_at: string;
}

export interface VisionEventMatchView {
    id: string;
    event_id: string;
    box_index: number;
    box_x?: number | null;
    box_y?: number | null;
    box_w?: number | null;
    box_h?: number | null;
    resource_id: string;
    camera_name: string;
    detection_kind: string;
    lighting: "day" | "night_ir" | string;
    subject_id?: string | null;
    subject_name?: string | null;
    subject_kind?: string | null;
    confidence: number;
    status: "auto_matched" | "suggested" | "confirmed" | "unknown" | "ignored" | string;
    crop_b64?: string | null;
    embedder_id: string;
    event_ts_ms: number;
    updated_at: string;
}

export interface VisionReindexReport {
    embedder_id: string;
    total_samples: number;
    reindexed: number;
    failed: number;
}
