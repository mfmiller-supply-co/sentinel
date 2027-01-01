mod ai_routes;
mod api_types;
mod auth_helpers;
mod auth_routes;
mod camera_hub;
mod core_routes;
mod guest_routes;
mod host_resources;
mod house_routes;
mod intelligence_routes;
mod launcher_routes;
mod lifx_hue_routes;
mod lighting_routes;
mod matter_routes;
mod media_cache;
mod media_routes;
mod memory_bank_routes;
mod policy_routes;
mod runbook_routes;
mod static_assets;
mod stats_routes;
mod system_routes;
mod telemetry_routes;
mod tv_routes;
mod twin_routes;
mod uptime_routes;
mod vision_routes;
mod weather_routes;
mod ws;

pub use api_types::*;
pub use guest_routes::GuestListenerInfo;
pub use memory_bank_routes::{
    MemoryBankArchiveResponse, MemoryBankGraphResponse, MemoryBankHealthDto,
    MemoryBankListResponse, MemoryBankNoteDetail, MemoryBankPinRequest, MemoryBankReindexReport,
    MemoryBankReindexRequest, MemoryBankRestoreRequest, MemoryBankSleepCycleReport,
    MemoryBankSleepCycleRequest, MemoryBankSleepRunsResponse,
};

#[allow(unused_imports)]
pub(crate) use auth_helpers::{
    LOGIN_RATE_WINDOW, LoginRateLimiter, SESSION_COOKIE, authenticate, extract_client_ip,
    extract_cookie, is_https_request, login_rate_key, login_rate_keys, session_cookie_header,
};
pub(crate) use static_assets::{serve_embedded_dashboard, serve_guest_only_assets};
pub(crate) use {
    auth_routes::*, core_routes::*, lifx_hue_routes::*, matter_routes::*, media_routes::*,
    memory_bank_routes::*, system_routes::*, telemetry_routes::*, vision_routes::*,
};

use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::extract::{Extension, Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use serde_json::Value;
use tower::limit::ConcurrencyLimitLayer;
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::{NotForContentType, Predicate, SizeAbove};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;
use utoipa::OpenApi;

use crate::camera_hub::CameraStreamHub;
use crate::media_cache::{ClipCache, SnapshotFrameCache};

use sentinel_application::{
    AuthSessionInfo, CreatedToken, DatabaseHealthSummary, HouseholdMemberSummary,
    MemoryBankCitation, RoleSummary, SaveHouseholdMemberRequest, SaveRoleRequest, SecurityPosture,
    SystemDiagnostics, UpdateResourceAssignmentRequest, UpdateUserProfileRequest,
    UserAccountSummary,
};
use sentinel_core::{
    AccessTokenSummary, ActorContext, AppContextEntity, AppContextEntityKind, AppContextPayload,
    AppleHomeMode, AutomationAction, AutomationCondition, AutomationDefinition, AutomationRun,
    AutomationRunStatus, AutomationStatsSummary, AutomationTrigger, Capability, CapabilityKind,
    CommandDescriptor, CommandExecution, CommandRequest, CommandStatus, CompareOp, DetectionKind,
    DiscoveredNetworkDevice, DomainEvent, DryRunIssue, DryRunResult, EventSeverity,
    ExecutionLocality, ExecutionPolicy, FailurePolicy, IntegrationDescriptor,
    IntegrationHealthStatus, IntegrationInstance, LatencyDistribution, LiveResourceState,
    MetricValue, NativeAppleHomeSupport, NetworkRequirement, NormalizedLanClient, PermissionScope,
    Relationship, RelationshipKind, Resource, ResourceFreshnessSummary, ResourceHealth,
    ResourceKind, RuntimeErrorEntry, RuntimeIntrospection, SetupFlowDescriptor, Space, SpaceKind,
    StateFreshness, StreamEndpoint, StreamSource, SubscriptionFilter, SupervisedTaskInfo,
    TaskLifecycleState, TelemetrySample, TransportKind, TrustState, WsClientMessage,
    WsServerMessage,
};
use sentinel_homekit::HomeKitStatus;
use sentinel_memory_bank::{
    ArchivedItemSummary, EdgeRelation, GraphNode, MaintenanceRunRecord, MemoryEdge, MemoryKind,
    MemoryNoteSummary, MemoryStatus, NoteLink, SmartPointer, TrustTier,
};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Sentinel Household Control Plane API",
        version = "0.1.0",
        description = "Versioned canonical API for Sentinel — unifying household infrastructure, UniFi Protect, native Apple HomeKit bridge, automation, and scoped MCP agent governance."
    ),
    paths(
        get_health,
        get_ready,
        get_auth_status,
        post_auth_setup,
        post_auth_login,
        post_auth_logout,
        post_auth_impersonate,
        put_auth_profile,
        list_resources,
        get_resource,
        list_spaces,
        create_space,
        list_relationships,
        create_relationship,
        list_integration_descriptors,
        list_integrations,
        create_integration,
        toggle_integration,
        delete_integration,
        list_discovered_devices,
        trigger_discovery_scan,
        pair_hap_integration,
        pair_hue_integration,
        list_commands,
        list_command_executions,
        execute_command,
        cancel_command,
        list_events,
        list_audit,
        list_automations,
        save_automation,
        dry_run_automation,
        delete_automation,
        list_automation_runs,
        get_homekit_status,
        list_homekit_pairings,
        remove_homekit_pairing,
        list_homekit_published,
        list_tokens,
        create_token,
        revoke_token,
        list_users,
        create_user,
        reset_user_password,
        update_user_role,
        update_user_profile,
        delete_user,
        list_roles,
        create_role,
        update_role,
        delete_role,
        get_system_diagnostics,
        get_system_architecture,
        get_security_posture,
        update_resource_trust_state,
        update_resource_assignment,
        list_household_members,
        create_household_member,
        update_household_member,
        delete_household_member,
        get_runtime_introspection,
        list_live_state,
        restart_integration_runtime,
        post_telemetry_ingest,
        get_telemetry_series,
        get_network_clients,
        post_system_backup,
        list_preferences,
        put_preference,
        get_memory_bank_health,
        list_memory_bank_memories,
        get_memory_bank_memory,
        post_pin_memory_bank_memory,
        post_restore_memory_bank_memory,
        list_memory_bank_archive,
        get_memory_bank_graph,
        get_memory_bank_graph_neighborhood,
        list_memory_bank_sleep_cycles,
        post_memory_bank_sleep_cycle,
        post_memory_bank_reindex,
    ),
    components(schemas(
        ApiErrorEnvelope,
        HealthResponse,
        AuthStatusResponse,
        AuthSessionInfo,
        AuthCredentialsRequest,
        CreateUserRequest,
        UpdateUserRoleRequest,
        UpdateUserProfileRequest,
        UpdateResourceAssignmentRequest,
        HouseholdMemberSummary,
        SaveHouseholdMemberRequest,
        ImpersonateRoleRequest,
        UpdateUserPasswordRequest,
        UserAccountSummary,
        RoleSummary,
        SaveRoleRequest,
        CreateIntegrationRequest,
        ToggleIntegrationRequest,
        CreateSpaceRequest,
        CreateRelationshipRequest,
        CreateTokenRequest,
        CreatedToken,
        AccessTokenSummary,
        BackupResponse,
        AuditRecordDto,
        HomeKitStatus,
        HomeKitPairingDto,
        HomeKitPublishedDto,
        SystemDiagnostics,
        SecurityPosture,
        SetTrustStateRequest,
        TrustState,
        NetworkRequirement,
        DatabaseHealthSummary,
        SetPreferenceRequest,
        Resource,
        ResourceKind,
        ResourceHealth,
        AppleHomeMode,
        Capability,
        CapabilityKind,
        Space,
        SpaceKind,
        Relationship,
        RelationshipKind,
        IntegrationDescriptor,
        SetupFlowDescriptor,
        IntegrationInstance,
        DiscoveredNetworkDevice,
        PairHapIntegrationRequest,
        PairHueIntegrationRequest,
        IntegrationHealthStatus,
        NativeAppleHomeSupport,
        ExecutionLocality,
        CommandDescriptor,
        CommandRequest,
        CommandExecution,
        CommandStatus,
        DomainEvent,
        DetectionKind,
        EventSeverity,
        AutomationDefinition,
        AutomationTrigger,
        AutomationCondition,
        CompareOp,
        AutomationAction,
        ExecutionPolicy,
        FailurePolicy,
        AutomationRun,
        AutomationRunStatus,
        DryRunResult,
        DryRunIssue,
        PermissionScope,
        TransportKind,
        LiveResourceState,
        StateFreshness,
        RuntimeIntrospection,
        SupervisedTaskInfo,
        TaskLifecycleState,
        LatencyDistribution,
        ResourceFreshnessSummary,
        AutomationStatsSummary,
        RuntimeErrorEntry,
        SubscriptionFilter,
        WsClientMessage,
        WsServerMessage,
        TelemetrySample,
        MetricValue,
        StreamSource,
        StreamEndpoint,
        NormalizedLanClient,
        TelemetryIngestRequest,
        TelemetryIngestItem,
        TelemetryIngestValue,
        TelemetryIngestResponse,
        TelemetrySeriesResponse,
        TelemetrySeriesPoint,
        NetworkClientsResponse,
        ArchitectureTopologyDto,
        ArchitectureProviderNodeDto,
        ArchitectureBusLaneDto,
        ArchitectureMetricSummaryDto,
        ArchitectureConsumerNodeDto,
        ArchitectureEdgeDto,
        AppContextEntityKind,
        AppContextEntity,
        AppContextPayload,
        MemoryBankCitation,
        MemoryKind,
        MemoryStatus,
        TrustTier,
        EdgeRelation,
        NoteLink,
        MemoryNoteSummary,
        MemoryEdge,
        GraphNode,
        SmartPointer,
        ArchivedItemSummary,
        MaintenanceRunRecord,
        MemoryBankHealthDto,
        MemoryBankListResponse,
        MemoryBankNoteDetail,
        MemoryBankArchiveResponse,
        MemoryBankGraphResponse,
        MemoryBankSleepRunsResponse,
        MemoryBankSleepCycleReport,
        MemoryBankReindexReport,
        MemoryBankPinRequest,
        MemoryBankRestoreRequest,
        MemoryBankSleepCycleRequest,
        MemoryBankReindexRequest,
    ))
)]
pub struct ApiDoc;

#[must_use]
pub fn openapi_spec() -> utoipa::openapi::OpenApi {
    ApiDoc::openapi()
}

pub fn build_router(
    state: ApiState,
    max_concurrent_requests: usize,
    mcp_http_enabled: bool,
) -> Router {
    build_router_with_guest_info(state, max_concurrent_requests, mcp_http_enabled, None)
}

pub fn build_router_with_guest_info(
    state: ApiState,
    max_concurrent_requests: usize,
    mcp_http_enabled: bool,
    guest_listen_addr: Option<String>,
) -> Router {
    let api_v1 = Router::new()
        .route("/health", get(get_health))
        .route("/ready", get(get_ready))
        .route("/openapi.json", get(get_openapi))
        .route("/auth/status", get(get_auth_status))
        .route("/auth/setup", post(post_auth_setup))
        .route("/auth/login", post(post_auth_login))
        .route("/auth/logout", post(post_auth_logout))
        .route("/auth/impersonate", post(post_auth_impersonate))
        .route("/auth/profile", put(put_auth_profile))
        .route("/auth/passkeys", get(list_my_passkeys))
        .route(
            "/auth/passkeys/policy",
            get(get_my_passkey_policy).put(put_my_passkey_policy),
        )
        .route(
            "/auth/passkeys/register/start",
            post(post_passkey_register_start),
        )
        .route(
            "/auth/passkeys/register/finish",
            post(post_passkey_register_finish),
        )
        .route("/auth/passkeys/{id}", delete(delete_my_passkey))
        .route("/auth/passkey/login/start", post(post_passkey_login_start))
        .route(
            "/auth/passkey/login/finish",
            post(post_passkey_login_finish),
        )
        .route("/auth/devices", get(list_linked_devices))
        .route(
            "/auth/devices/{id}",
            patch(patch_linked_device).delete(delete_linked_device),
        )
        .route(
            "/auth/devices/{id}/command",
            post(post_linked_device_command),
        )
        .route("/auth/devices/{id}/revoke", post(post_revoke_linked_device))
        .route("/pwa/vapid-key", get(get_vapid_public_key))
        .route("/pwa/push/subscriptions", get(list_my_push_subscriptions))
        .route("/pwa/push/subscribe", post(post_push_subscribe))
        .route("/pwa/push/unsubscribe", post(post_push_unsubscribe))
        .route("/pwa/push/test", post(post_push_test))
        .route("/pwa/push-image/{id}", get(get_pwa_push_image))
        .route("/resources", get(list_resources))
        .route("/resources/{id}", get(get_resource))
        .route("/resources/{id}/snapshot", get(get_resource_snapshot))
        .route("/resources/{id}/snapshot-at", get(get_resource_snapshot_at))
        .route("/resources/{id}/stream", get(get_resource_stream))
        .route("/resources/{id}/live-ws", get(ws_resource_live))
        .route("/cameras/warm", post(post_cameras_warm))
        .route("/resources/{id}/timeline", get(get_resource_timeline))
        .route("/resources/{id}/clip", get(get_resource_clip))
        .route(
            "/resources/{id}/events/{event_id}/thumbnail",
            get(get_resource_event_thumbnail),
        )
        .route("/resources/{id}/trust", post(update_resource_trust_state))
        .route(
            "/resources/{id}/assignment",
            put(update_resource_assignment),
        )
        .route("/security/posture", get(get_security_posture))
        .route("/spaces", get(list_spaces).post(create_space))
        .route(
            "/relationships",
            get(list_relationships).post(create_relationship),
        )
        .route(
            "/integrations/descriptors",
            get(list_integration_descriptors),
        )
        .route("/integrations/hap/pair", post(pair_hap_integration))
        .route("/integrations/hue/pair", post(pair_hue_integration))
        .route("/integrations/lifx/parse-qr", post(parse_lifx_matter_qr))
        .route("/matter/status", get(get_matter_status_api))
        .route(
            "/matter/wifi-credentials",
            put(put_matter_wifi_credentials_api),
        )
        .route("/matter/commission", post(post_matter_commission_api))
        .route(
            "/matter/commission/{job_id}",
            get(get_matter_commission_job_api),
        )
        .route("/matter/ble-proxy", get(ws_matter_ble_proxy))
        .route("/vision/status", get(get_vision_status_api))
        .route(
            "/vision/subjects",
            get(list_vision_subjects_api).post(save_vision_subject_api),
        )
        .route(
            "/vision/subjects/sync-household",
            post(sync_household_vision_subjects_api),
        )
        .route("/vision/subjects/{id}", delete(delete_vision_subject_api))
        .route(
            "/vision/subjects/{id}/samples",
            get(list_vision_subject_samples_api),
        )
        .route("/vision/samples/{id}", delete(delete_vision_sample_api))
        .route("/vision/matches", get(list_vision_matches_api))
        .route("/vision/matches/{id}", delete(delete_vision_match_api))
        .route("/vision/events/{event_id}/tag", post(tag_vision_event_api))
        .route("/vision/reindex", post(reindex_vision_samples_api))
        .route("/integrations/lifx/discover", post(discover_lifx_bulbs_api))
        .route("/integrations/lifx/connect", post(connect_lifx_api))
        .route(
            "/integrations/govee/discover",
            post(discover_govee_lights_api),
        )
        .route("/integrations/govee/connect", post(connect_govee_api))
        .route(
            "/integrations/lifx/configure-bulb",
            post(configure_lifx_bulb_api),
        )
        .route(
            "/integrations/lifx/migrate-wifi",
            post(provision_lifx_wifi_api),
        )
        .route(
            "/integrations/lifx/wifi-profile",
            get(get_lifx_wifi_profile_api).post(save_lifx_wifi_profile_api),
        )
        .route(
            "/integrations/lifx/move-vlan",
            post(move_lifx_bulb_vlan_api),
        )
        .route(
            "/integrations/hue/configure-bulb",
            post(configure_hue_bulb_api),
        )
        .route(
            "/integrations/unifi-network/from-protect",
            post(connect_unifi_network_from_protect),
        )
        .route("/discovery/devices", get(list_discovered_devices))
        .route("/discovery/scan", post(trigger_discovery_scan))
        .route(
            "/integrations",
            get(list_integrations).post(create_integration),
        )
        .route("/integrations/{id}/toggle", post(toggle_integration))
        .route("/integrations/{id}", delete(delete_integration))
        .route("/commands", get(list_commands))
        .route("/commands/executions", get(list_command_executions))
        .route("/commands/execute", post(execute_command))
        .route("/commands/{id}/cancel", post(cancel_command))
        .route("/ws", get(ws_upgrade))
        .route("/runtime/introspection", get(get_runtime_introspection))
        .route("/runtime/live-state", get(list_live_state))
        .route(
            "/runtime/integrations/{id}/restart",
            post(restart_integration_runtime),
        )
        .route("/events", get(list_events))
        .route("/events/stream", get(stream_events))
        .route("/audit", get(list_audit))
        .route("/automations", get(list_automations).post(save_automation))
        .route("/automations/dry-run", post(dry_run_automation))
        .route("/automations/runs", get(list_automation_runs))
        .route("/automations/{id}", delete(delete_automation))
        .route("/homekit/status", get(get_homekit_status))
        .route("/homekit/pairings", get(list_homekit_pairings))
        .route(
            "/homekit/pairings/{controller_id}",
            delete(remove_homekit_pairing),
        )
        .route("/homekit/published", get(list_homekit_published))
        .route("/tokens", get(list_tokens).post(create_token))
        .route("/tokens/{id}", delete(revoke_token))
        .route("/users", get(list_users).post(create_user))
        .route("/users/{id}", delete(delete_user))
        .route("/users/{id}/password", post(reset_user_password))
        .route("/users/{id}/role", put(update_user_role))
        .route("/users/{id}/profile", put(update_user_profile))
        .route("/users/{id}/revoke-sessions", post(revoke_user_sessions))
        .route(
            "/household/members",
            get(list_household_members).post(create_household_member),
        )
        .route(
            "/household/members/{id}",
            put(update_household_member).delete(delete_household_member),
        )
        .route("/roles", get(list_roles).post(create_role))
        .route("/roles/{id}", put(update_role).delete(delete_role))
        .route("/system/diagnostics", get(get_system_diagnostics))
        .route("/system/architecture", get(get_system_architecture))
        .route("/telemetry/ingest", post(post_telemetry_ingest))
        .route("/telemetry/overview", get(get_telemetry_overview_api))
        .route(
            "/telemetry/observability/config",
            get(get_telemetry_obs_config_api).put(put_telemetry_obs_config_api),
        )
        .route(
            "/telemetry/weather-station",
            get(get_local_weather_stations).post(post_weather_station_ingest),
        )
        .route("/telemetry/series", get(get_telemetry_series))
        .route("/network/clients", get(get_network_clients))
        .route(
            "/system/host-resources",
            get(host_resources::get_host_resources),
        )
        .route("/system/homelab-pulse", get(get_homelab_pulse))
        .route(
            "/system/homelab-pulse/config",
            get(get_homelab_pulse_config).put(put_homelab_pulse_config),
        )
        .route("/system/poe/power-cycle", post(post_poe_power_cycle))
        .route("/system/update/status", get(get_system_update_status))
        .route("/system/update/apply", post(post_system_update_apply))
        .route("/system/backup", post(post_system_backup))
        .route("/system/backup/verify", post(post_system_backup_verify))
        .route(
            "/system/nas-backup",
            get(get_nas_backup)
                .put(put_nas_backup)
                .delete(delete_nas_backup),
        )
        .route("/system/nas-backup/test", post(post_nas_backup_test))
        .route("/system/nas-backup/run", post(post_nas_backup_run))
        .route("/preferences", get(list_preferences))
        .route(
            "/preferences/{key}",
            get(get_preference_by_key).put(put_preference),
        );
    let camera_hub = Arc::new(CameraStreamHub::new());
    let clip_cache = Arc::new(ClipCache::default());
    let snapshot_cache = Arc::new(SnapshotFrameCache::default());
    let login_limiter = Arc::new(LoginRateLimiter::default());
    let weather_radar_cache = Arc::new(weather_routes::WeatherRadarCache::new());

    // Always-warm primary camera fMP4 keeper: keeps up to 6 healthy cameras hot in RAM
    // (-c:v copy uses <0.5% CPU/camera) so opening Cameras or Wall View plays live video in <200ms.
    {
        let push_app = state.app.clone();
        tokio::spawn(async move {
            let mut rx = push_app.events().subscribe();
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        let app_c = push_app.clone();
                        tokio::spawn(async move {
                            app_c.dispatch_push_for_event(&ev).await;
                        });
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }
    if !state.demo_mode {
        let bg_app = std::sync::Arc::new(state.app.clone());
        sentinel_application::AppService::spawn_uptime_scheduler(bg_app.clone());
        sentinel_application::AppService::spawn_timer_scheduler(bg_app.clone());
        sentinel_application::AppService::spawn_briefing_scheduler(bg_app.clone());
        sentinel_application::AppService::spawn_vector_indexer(bg_app);
        let warm_app = state.app.clone();
        let warm_hub = camera_hub.clone();
        tokio::spawn(async move {
            let sys_actor = ActorContext::system("camera-hub-keeper");
            tokio::time::sleep(Duration::from_secs(5)).await;
            let mut tick = tokio::time::interval(Duration::from_secs(30));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tick.tick().await;
                let Ok(resources) = warm_app.list_resources(&sys_actor).await else {
                    continue;
                };
                let cameras: Vec<_> = resources
                    .into_iter()
                    .filter(|r| {
                        r.health == ResourceHealth::Healthy
                            && (r.kind == ResourceKind::Camera
                                || r.kind == ResourceKind::Doorbell
                                || r.capabilities
                                    .iter()
                                    .any(|c| c.kind == CapabilityKind::Streamable))
                    })
                    .take(12)
                    .collect();
                for (idx, r) in cameras.into_iter().enumerate() {
                    if !warm_hub.has_live_channel(r.id, false).await {
                        let app_c = warm_app.clone();
                        let actor_c = sys_actor.clone();
                        let hub_c = warm_hub.clone();
                        let stagger_ms = (idx as u64) * 250;
                        tokio::spawn(async move {
                            if stagger_ms > 0 {
                                tokio::time::sleep(Duration::from_millis(stagger_ms)).await;
                            }
                            if let Ok(ep) = app_c
                                .provision_resource_stream(
                                    &actor_c,
                                    r.id,
                                    Some("main"),
                                    Some("high"),
                                )
                                .await
                            {
                                let rtsp_url = ep
                                    .source
                                    .rtsp_url()
                                    .unwrap_or_else(|| ep.source.url())
                                    .to_string();
                                hub_c.warm_persistent(r.id, rtsp_url).await;
                            }
                        });
                    }
                    let has_pkg = r.has_capability(CapabilityKind::MultiLens)
                        || r.state
                            .get("has_package_camera")
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                        || r.metadata
                            .get("has_package_camera")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                    if has_pkg && !warm_hub.has_live_channel(r.id, true).await {
                        let app_c = warm_app.clone();
                        let actor_c = sys_actor.clone();
                        let hub_c = warm_hub.clone();
                        let stagger_ms = (idx as u64) * 250 + 150;
                        tokio::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(stagger_ms)).await;
                            if let Ok(ep) = app_c
                                .provision_resource_stream(
                                    &actor_c,
                                    r.id,
                                    Some("package"),
                                    Some("high"),
                                )
                                .await
                            {
                                let rtsp_url = ep
                                    .source
                                    .rtsp_url()
                                    .unwrap_or_else(|| ep.source.url())
                                    .to_string();
                                hub_c.warm_persistent_lens(r.id, true, rtsp_url).await;
                            }
                        });
                    }
                    // Gently pre-warm main (& package) JPEG snapshots in RAM so opening /security
                    // or Home serves cached posters in <1ms without cold NVR stampedes.
                    let snap_app = warm_app.clone();
                    let snap_actor = sys_actor.clone();
                    let cam_id = r.id;
                    tokio::spawn(async move {
                        if idx > 0 {
                            tokio::time::sleep(Duration::from_millis((idx as u64) * 120)).await;
                        }
                        let _ = snap_app
                            .fetch_resource_snapshot(&snap_actor, cam_id, Some("main"))
                            .await;
                        if has_pkg {
                            let _ = snap_app
                                .fetch_resource_snapshot(&snap_actor, cam_id, Some("package"))
                                .await;
                        }
                    });
                }
            }
        });
    }

    // Periodic stats daily rollup refresher (backfills existing history on boot, then refreshes every 30m)
    {
        let stats_store = state.app.store().clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(12)).await;
            let _ = stats_store.refresh_stats_rollups(false).await;
            let mut tick = tokio::time::interval(Duration::from_secs(1800));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tick.tick().await;
                let _ = stats_store.refresh_stats_rollups(false).await;
            }
        });
    }

    let api_v1 = api_v1
        .merge(launcher_routes::launcher_router())
        .merge(house_routes::house_router())
        .merge(twin_routes::twin_router())
        .merge(intelligence_routes::intelligence_router())
        .merge(ai_routes::ai_router())
        .merge(lighting_routes::lighting_router())
        .merge(policy_routes::policy_router())
        .merge(stats_routes::stats_router())
        .merge(weather_routes::weather_router())
        .merge(guest_routes::guest_public_router())
        .merge(guest_routes::guest_admin_router())
        .layer(Extension(camera_hub))
        .layer(Extension(clip_cache))
        .layer(Extension(snapshot_cache))
        .layer(Extension(login_limiter))
        .layer(Extension(weather_radar_cache))
        .layer(Extension(GuestListenerInfo {
            listen_addr: guest_listen_addr,
        }))
        .layer(RequestBodyLimitLayer::new(2 * 1024 * 1024))
        .with_state(state.clone());

    let house_uploads = house_routes::house_upload_router()
        .layer(RequestBodyLimitLayer::new(160 * 1024 * 1024))
        .with_state(state.clone());

    let twin_uploads = twin_routes::twin_upload_router()
        .layer(RequestBodyLimitLayer::new(64 * 1024 * 1024))
        .with_state(state.clone());

    let nested_api = api_v1
        .merge(uptime_routes::uptime_router().with_state(state.clone()))
        .merge(tv_routes::tv_router().with_state(state.clone()))
        .merge(house_uploads)
        .merge(twin_uploads)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            demo_sandbox_guard,
        ));

    let runbook_api = runbook_routes::runbook_router()
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(
            state.clone(),
            demo_sandbox_guard,
        ));

    let telemetry_api = telemetry_routes::telemetry_obs_router()
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(
            state.clone(),
            demo_sandbox_guard,
        ));

    let mut router = Router::new()
        .route("/skill.md", get(get_agent_skill_md))
        .route("/api/health", get(uptime_routes::get_lightweight_health))
        .nest("/api/runbook", runbook_api)
        .nest("/api/telemetry", telemetry_api)
        .nest("/api/v1", nested_api);
    if mcp_http_enabled && !state.demo_mode {
        router = router.merge(
            sentinel_mcp::build_streamable_http_handler(state.app)
                .layer(RequestBodyLimitLayer::new(2 * 1024 * 1024)),
        );
    }

    // Compress JS/CSS/HTML/JSON with brotli or gzip, skipping already-compressed
    // media and live streams (SSE, MJPEG, MP4 clips, JPEGs, PDFs).
    let compress_predicate = SizeAbove::new(512)
        .and(NotForContentType::IMAGES)
        .and(NotForContentType::const_new("video/"))
        .and(NotForContentType::const_new("multipart/"))
        .and(NotForContentType::const_new("text/event-stream"))
        .and(NotForContentType::const_new("application/pdf"))
        .and(NotForContentType::const_new("application/octet-stream"));

    router
        .fallback(serve_embedded_dashboard)
        .layer(CompressionLayer::new().compress_when(compress_predicate))
        .layer(ConcurrencyLimitLayer::new(max_concurrent_requests.max(16)))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("SAMEORIGIN"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::HeaderName::from_static("permissions-policy"),
            HeaderValue::from_static("camera=(), microphone=(self), geolocation=(), payment=()"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval' https://cdn.jsdelivr.net; worker-src 'self' blob:; child-src 'self' blob:; manifest-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' blob: data: ws: wss: https://api.open-meteo.com https://geocoding-api.open-meteo.com https://tiles.openfreemap.org https://cdn.jsdelivr.net https://storage.googleapis.com; font-src 'self' data:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
            ),
        ))
        .layer(TraceLayer::new_for_http())
}

/// Builds a strictly isolated router for an optional dedicated Guest VLAN port (`SENTINEL_GUEST_PORT`).
/// Mounts ONLY `/guest`, `/api/v1/health`, `/api/v1/guest/portal`, `/api/v1/guest/command`, and
/// static dashboard assets. All admin, auth, camera, House Registry, WebSocket, and MCP routes
/// return 404 on this listener.
pub fn build_guest_only_router(state: ApiState, max_concurrent_requests: usize) -> Router {
    let login_limiter = Arc::new(LoginRateLimiter::default());
    let guest_api = Router::new()
        .route("/health", get(get_health))
        .merge(guest_routes::guest_public_router())
        .layer(Extension(login_limiter))
        .layer(RequestBodyLimitLayer::new(256 * 1024))
        .with_state(state);

    let compress_predicate = SizeAbove::new(512)
        .and(NotForContentType::IMAGES)
        .and(NotForContentType::const_new("video/"));

    Router::new()
        .route(
            "/",
            get(|| async { axum::response::Redirect::temporary("/guest") }),
        )
        .nest("/api/v1", guest_api)
        .fallback(serve_guest_only_assets)
        .layer(CompressionLayer::new().compress_when(compress_predicate))
        .layer(ConcurrencyLimitLayer::new(max_concurrent_requests.max(16)))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("SAMEORIGIN"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
}

/// Strict public sandbox guardrail active ONLY when `SENTINEL_DEMO_MODE=1`.
/// Permits read access plus safe interactive simulations (toggling simulated lights,
/// thermostat setpoints, EV charger, Moen Flo water shutoff, Flow Studio dry-runs,
/// and UI skin/theme/layer preferences) while blocking administrative, external,
/// credential, upload, and backup mutations.
async fn demo_sandbox_guard(State(state): State<ApiState>, req: Request, next: Next) -> Response {
    if !state.demo_mode {
        return next.run(req).await;
    }
    let method = req.method();
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return next.run(req).await;
    }

    let path = req.uri().path();
    let allowed = matches!(
        path,
        "/commands/execute"
            | "/api/v1/commands/execute"
            | "/automations/dry-run"
            | "/api/v1/automations/dry-run"
            | "/cameras/warm"
            | "/api/v1/cameras/warm"
            | "/energy/settings"
            | "/api/v1/energy/settings"
            | "/auth/logout"
            | "/api/v1/auth/logout"
    ) || path.starts_with("/preferences/")
        || path.starts_with("/api/v1/preferences/");

    if allowed {
        return next.run(req).await;
    }

    ApiError::new(
        StatusCode::FORBIDDEN,
        "demo_mode_restricted",
        "This administrative action is disabled in the live public Alder Ridge House sandbox."
            .to_string(),
        sentinel_core::CorrelationId::new().to_string(),
    )
    .into_response()
}
