mod ai_routes;
mod camera_hub;
mod guest_routes;
mod house_routes;
mod intelligence_routes;
mod launcher_routes;
mod lighting_routes;
mod policy_routes;
mod stats_routes;
mod weather_routes;

pub use guest_routes::GuestListenerInfo;
mod ws;

use std::collections::{BTreeMap, HashMap};
use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Extension, Path, Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;
use tower::limit::ConcurrencyLimitLayer;
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::{NotForContentType, Predicate, SizeAbove};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;
use utoipa::{OpenApi, ToSchema};

use crate::camera_hub::CameraStreamHub;

use sentinel_application::{
    AppService, AuthSessionInfo, CameraTimelineEvent, CreatedToken, DatabaseHealthSummary,
    FinishPasskeyLoginRequest, FinishPasskeyRegisterRequest, HouseholdMemberSummary,
    NasBackupConfigView, NasBackupRunResult, NasBackupTestResult, PasskeyChallengeResponse,
    PasskeySummary, PushDispatchReport, PushSubscriptionSummary, RoleSummary,
    SaveHouseholdMemberRequest, SaveNasBackupRequest, SaveRoleRequest, SecurityPosture,
    SendDeviceCommandRequest, SendDeviceCommandResponse, StartPasskeyLoginRequest,
    SubscribePushRequest, SystemDiagnostics, UpdateLinkedDeviceRequest,
    UpdateResourceAssignmentRequest, UpdateUserProfileRequest, UserAccountSummary,
    VapidPublicKeyResponse, hash_session_token,
};
use sentinel_core::{
    AccessTokenSummary, ActorContext, ActorId, AppleHomeMode, AutomationAction,
    AutomationCondition, AutomationDefinition, AutomationId, AutomationRun, AutomationRunStatus,
    AutomationStatsSummary, AutomationTrigger, Capability, CapabilityKind, CommandDescriptor,
    CommandExecution, CommandExecutionId, CommandRequest, CommandStatus, CompareOp, CorrelationId,
    DiscoveredNetworkDevice, DomainError, DomainEvent, DryRunIssue, DryRunResult, EventSeverity,
    ExecutionLocality, ExecutionPolicy, FailurePolicy, IntegrationDescriptor,
    IntegrationHealthStatus, IntegrationInstance, IntegrationInstanceId, LatencyDistribution,
    LinkedDeviceSummary, LiveResourceState, NativeAppleHomeSupport, NetworkRequirement,
    PermissionScope, Relationship, RelationshipKind, Resource, ResourceFreshnessSummary,
    ResourceHealth, ResourceId, ResourceKind, RuntimeErrorEntry, RuntimeIntrospection, Space,
    SpaceId, SpaceKind, StateFreshness, SubscriptionFilter, SupervisedTaskInfo, TaskLifecycleState,
    TokenId, TransportKind, TrustState, WsClientMessage, WsServerMessage,
};
use sentinel_homekit::HomeKitStatus;

const SESSION_COOKIE: &str = "sentinel_session";
const LOGIN_RATE_WINDOW: Duration = Duration::from_secs(300);
const LOGIN_MAX_FAILURES: usize = 8;
const LOGIN_IP_MAX_FAILURES: usize = 15;

/// In-memory sliding-window login brute-force limiter keyed by both
/// `ip:username` (account targeting) and `ip` alone (username spraying).
#[derive(Default)]
struct LoginRateLimiter {
    failures: Mutex<HashMap<String, Vec<Instant>>>,
}

impl LoginRateLimiter {
    fn check_with_limit(&self, key: &str, max_failures: usize) -> Result<(), u64> {
        let now = Instant::now();
        let mut map = self
            .failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, list| {
            list.retain(|ts| now.saturating_duration_since(*ts) < LOGIN_RATE_WINDOW);
            !list.is_empty()
        });
        if let Some(attempts) = map.get(key)
            && attempts.len() >= max_failures
            && let Some(oldest) = attempts.first()
        {
            let elapsed = now.saturating_duration_since(*oldest);
            let wait = LOGIN_RATE_WINDOW.saturating_sub(elapsed).as_secs().max(1);
            return Err(wait);
        }
        Ok(())
    }

    fn check(&self, key: &str) -> Result<(), u64> {
        self.check_with_limit(key, LOGIN_MAX_FAILURES)
    }

    fn check_login(&self, ip_key: &str, user_key: &str) -> Result<(), u64> {
        self.check_with_limit(ip_key, LOGIN_IP_MAX_FAILURES)?;
        self.check_with_limit(user_key, LOGIN_MAX_FAILURES)
    }

    fn record_failure(&self, key: String) {
        let now = Instant::now();
        let mut map = self
            .failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = map.entry(key).or_default();
        entry.retain(|ts| now.saturating_duration_since(*ts) < LOGIN_RATE_WINDOW);
        entry.push(now);
    }

    fn clear(&self, key: &str) {
        let mut map = self
            .failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.remove(key);
    }
}

fn login_rate_key(headers: &HeaderMap, username: &str) -> String {
    let client = extract_client_ip(headers).unwrap_or_else(|| "lan".to_string());
    format!("{client}:{}", username.trim().to_ascii_lowercase())
}

fn login_rate_keys(headers: &HeaderMap, username: &str) -> (String, String) {
    let client = extract_client_ip(headers).unwrap_or_else(|| "lan".to_string());
    let ip_key = format!("ip:{client}");
    let user_key = format!("user:{client}:{}", username.trim().to_ascii_lowercase());
    (ip_key, user_key)
}

struct ClipCacheEntry {
    cell: Arc<tokio::sync::OnceCell<Result<axum::body::Bytes, String>>>,
    touched: Instant,
}

/// In-memory single-flight LRU/TTL cache for exported camera MP4 clips.
/// Prevents Safari/Chrome `<video>` Range probes (`bytes=0-1`, `bytes=0-65535`, seeks)
/// from re-exporting the entire MP4 from UniFi Protect on every HTTP Range request.
#[derive(Default)]
struct ClipCache {
    entries: tokio::sync::Mutex<HashMap<(ResourceId, i64, i64), ClipCacheEntry>>,
}

impl ClipCache {
    const TTL: Duration = Duration::from_secs(600);
    const MAX_ENTRIES: usize = 24;

    /// Returns a cached MP4 clip covering `ts_ms` (along with its `start_ms`), if already decoded in RAM.
    async fn find_covering(&self, id: ResourceId, ts_ms: i64) -> Option<(i64, axum::body::Bytes)> {
        let map = self.entries.lock().await;
        let now = Instant::now();
        for ((res_id, start, end), entry) in map.iter() {
            if *res_id == id
                && ts_ms >= *start
                && ts_ms <= *end
                && now.saturating_duration_since(entry.touched) < Self::TTL
                && let Some(Ok(bytes)) = entry.cell.get()
                && !bytes.is_empty()
            {
                return Some((*start, bytes.clone()));
            }
        }
        None
    }

    async fn get_or_fetch<F, Fut>(
        &self,
        key: (ResourceId, i64, i64),
        fetch: F,
    ) -> Result<axum::body::Bytes, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
    {
        let cell = {
            let mut map = self.entries.lock().await;
            let now = Instant::now();
            map.retain(|_, v| now.saturating_duration_since(v.touched) < Self::TTL);
            if let Some(existing) = map.get_mut(&key) {
                existing.touched = now;
                existing.cell.clone()
            } else {
                while map.len() >= Self::MAX_ENTRIES {
                    if let Some(oldest_key) =
                        map.iter().min_by_key(|(_, v)| v.touched).map(|(k, _)| *k)
                    {
                        map.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
                let cell = Arc::new(tokio::sync::OnceCell::new());
                map.insert(
                    key,
                    ClipCacheEntry {
                        cell: cell.clone(),
                        touched: now,
                    },
                );
                cell
            }
        };

        let result = cell
            .get_or_init(|| async move { fetch().await.map(axum::body::Bytes::from) })
            .await
            .clone();

        // Don't permanently cache transient upstream errors
        if result.is_err() {
            let mut map = self.entries.lock().await;
            if let Some(cur) = map.get(&key)
                && Arc::ptr_eq(&cur.cell, &cell)
            {
                map.remove(&key);
            }
        }
        result
    }
}

/// In-memory single-flight LRU/TTL cache for extracted historical timeline JPEG frames.
/// Keyed by `(resource_id, quantized_ts_ms)` so scrubbing back and forth across timelines
/// hits RAM in milliseconds without repeatedly asking UniFi Protect to export segments.
#[derive(Default)]
struct SnapshotFrameCache {
    entries: tokio::sync::Mutex<HashMap<(ResourceId, i64), ClipCacheEntry>>,
}

impl SnapshotFrameCache {
    const TTL: Duration = Duration::from_secs(600);
    const MAX_ENTRIES: usize = 160;

    async fn get_or_fetch<F, Fut>(
        &self,
        key: (ResourceId, i64),
        fetch: F,
    ) -> Result<axum::body::Bytes, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
    {
        let cell = {
            let mut map = self.entries.lock().await;
            let now = Instant::now();
            map.retain(|_, v| now.saturating_duration_since(v.touched) < Self::TTL);
            if let Some(existing) = map.get_mut(&key) {
                existing.touched = now;
                existing.cell.clone()
            } else {
                while map.len() >= Self::MAX_ENTRIES {
                    if let Some(oldest_key) =
                        map.iter().min_by_key(|(_, v)| v.touched).map(|(k, _)| *k)
                    {
                        map.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
                let cell = Arc::new(tokio::sync::OnceCell::new());
                map.insert(
                    key,
                    ClipCacheEntry {
                        cell: cell.clone(),
                        touched: now,
                    },
                );
                cell
            }
        };

        let result = cell
            .get_or_init(|| async move { fetch().await.map(axum::body::Bytes::from) })
            .await
            .clone();

        if result.is_err() {
            let mut map = self.entries.lock().await;
            if let Some(cur) = map.get(&key)
                && Arc::ptr_eq(&cur.cell, &cell)
            {
                map.remove(&key);
            }
        }
        result
    }
}

struct TempFileGuard(PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

async fn run_ffmpeg_jpeg_extract(
    path: &std::path::Path,
    seek_secs: Option<f64>,
) -> Option<Vec<u8>> {
    let mut cmd = tokio::process::Command::new("ffmpeg");
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    if let Some(s) = seek_secs
        && s > 0.05
    {
        cmd.args(["-ss", &format!("{s:.2}")]);
    }
    cmd.arg("-i")
        .arg(path)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale=960:-2",
            "-q:v",
            "4",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);

    let output = tokio::time::timeout(Duration::from_secs(6), cmd.output())
        .await
        .ok()?
        .ok()?;
    if output.status.success()
        && output.stdout.len() > 2
        && output.stdout[0] == 0xFF
        && output.stdout[1] == 0xD8
    {
        Some(output.stdout)
    } else {
        None
    }
}

async fn extract_jpeg_frame_from_mp4(mp4: &[u8], seek_secs: f64) -> Result<Vec<u8>, String> {
    if mp4.is_empty() {
        return Err("empty_clip".into());
    }
    let tmp_path = std::env::temp_dir().join(format!("sentinel-snap-{}.mp4", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp_path, mp4)
        .await
        .map_err(|e| format!("temp write failed: {e}"))?;
    let _guard = TempFileGuard(tmp_path.clone());

    if let Some(jpeg) = run_ffmpeg_jpeg_extract(&tmp_path, Some(seek_secs)).await {
        return Ok(jpeg);
    }
    if let Some(jpeg) = run_ffmpeg_jpeg_extract(&tmp_path, None).await {
        return Ok(jpeg);
    }
    Err("ffmpeg_frame_extract_failed".into())
}

#[derive(Embed)]
#[folder = "../../dashboard/dist"]
struct DashboardAssets;

#[derive(Clone)]
pub struct ApiState {
    pub app: AppService,
    pub backup_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ApiErrorEnvelope {
    pub code: String,
    pub message: String,
    pub correlation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmation_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

pub struct ApiError {
    status: StatusCode,
    envelope: Box<ApiErrorEnvelope>,
}

impl ApiError {
    fn from_domain(err: DomainError, correlation_id: String) -> Self {
        match err {
            DomainError::NotFound(m) => {
                Self::new(StatusCode::NOT_FOUND, "not_found", m, correlation_id)
            }
            DomainError::Validation(m) => Self::new(
                StatusCode::BAD_REQUEST,
                "validation_error",
                m,
                correlation_id,
            ),
            DomainError::Unauthorized(m) => {
                Self::new(StatusCode::UNAUTHORIZED, "unauthorized", m, correlation_id)
            }
            DomainError::Forbidden(m) => {
                Self::new(StatusCode::FORBIDDEN, "forbidden", m, correlation_id)
            }
            DomainError::ConfirmationRequired {
                command,
                confirmation_token,
                reason,
            } => Self {
                status: StatusCode::CONFLICT,
                envelope: Box::new(ApiErrorEnvelope {
                    code: "confirmation_required".into(),
                    message: format!("Confirmation required for {command}"),
                    correlation_id,
                    confirmation_token: Some(confirmation_token),
                    reason: Some(reason),
                }),
            },
            DomainError::Conflict(m) => {
                Self::new(StatusCode::CONFLICT, "conflict", m, correlation_id)
            }
            DomainError::CapabilityMissing(m) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "capability_missing",
                m,
                correlation_id,
            ),
            DomainError::Timeout(ms) => Self::new(
                StatusCode::GATEWAY_TIMEOUT,
                "timeout",
                format!("Command timed out after {ms}ms"),
                correlation_id,
            ),
            DomainError::IntegrationUnavailable(m) => Self::new(
                StatusCode::BAD_GATEWAY,
                "integration_unavailable",
                m,
                correlation_id,
            ),
            DomainError::Internal(m) => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                m,
                correlation_id,
            ),
        }
    }

    fn new(status: StatusCode, code: &str, message: String, correlation_id: String) -> Self {
        Self {
            status,
            envelope: Box::new(ApiErrorEnvelope {
                code: code.to_string(),
                message,
                correlation_id,
                confirmation_token: None,
                reason: None,
            }),
        }
    }

    pub(crate) fn bad_request(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "bad_request",
            message.into(),
            correlation_id,
        )
    }

    pub(crate) fn forbidden(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            message.into(),
            correlation_id,
        )
    }

    pub(crate) fn not_found(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "not_found",
            message.into(),
            correlation_id,
        )
    }

    pub(crate) fn internal(message: impl Into<String>, correlation_id: String) -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            message.into(),
            correlation_id,
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(*self.envelope)).into_response()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuthStatusResponse {
    pub setup_required: bool,
    pub authenticated: bool,
    pub has_passkeys: bool,
    pub session: Option<AuthSessionInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UnsubscribePushRequest {
    pub endpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuthCredentialsRequest {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateUserRequest {
    pub username: String,
    pub password: String,
    pub role_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateUserRoleRequest {
    pub role_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImpersonateRoleRequest {
    pub role_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateUserPasswordRequest {
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateIntegrationRequest {
    pub provider_key: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub config: Value,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ToggleIntegrationRequest {
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PairHapIntegrationRequest {
    pub host: String,
    pub port: u16,
    pub setup_code: String,
    pub name: Option<String>,
    pub provider_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PairHueIntegrationRequest {
    pub host: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ConnectUniFiNetworkFromProtectRequest {
    pub name: Option<String>,
    pub site: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateSpaceRequest {
    pub name: String,
    pub kind: SpaceKind,
    pub parent_id: Option<SpaceId>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateRelationshipRequest {
    pub source_id: String,
    pub target_id: String,
    pub kind: RelationshipKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateTokenRequest {
    pub name: String,
    pub agent_type: String,
    pub scopes: Vec<PermissionScope>,
    pub expires_in_days: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BackupResponse {
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuditRecordDto {
    pub id: String,
    pub actor_label: String,
    pub transport: TransportKind,
    pub action: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub outcome: String,
    pub correlation_id: CorrelationId,
    pub detail: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HomeKitPairingDto {
    pub controller_id: String,
    pub permissions: i32,
    pub paired_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HomeKitPublishedDto {
    pub resource_id: ResourceId,
    pub aid: i32,
    pub category: i32,
    pub published: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EventsQuery {
    pub resource_id: Option<ResourceId>,
    pub correlation_id: Option<CorrelationId>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LimitQuery {
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SetTrustStateRequest {
    pub trust_state: TrustState,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SetPreferenceRequest {
    pub value: Value,
}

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
        post_system_backup,
        list_preferences,
        put_preference,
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
        .route("/integrations/lifx/discover", post(discover_lifx_bulbs_api))
        .route("/integrations/lifx/connect", post(connect_lifx_api))
        .route(
            "/integrations/lifx/configure-bulb",
            post(configure_lifx_bulb_api),
        )
        .route(
            "/integrations/lifx/provision-wifi",
            post(provision_lifx_wifi_api),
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
        .route("/system/backup", post(post_system_backup))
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
    {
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
                for r in resources
                    .into_iter()
                    .filter(|r| {
                        r.health == ResourceHealth::Healthy
                            && (r.kind == ResourceKind::Camera
                                || r.kind == ResourceKind::Doorbell
                                || r.capabilities
                                    .iter()
                                    .any(|c| c.kind == CapabilityKind::Streamable))
                    })
                    .take(6)
                {
                    if !warm_hub.has_live_channel(r.id, false).await {
                        let app_c = warm_app.clone();
                        let actor_c = sys_actor.clone();
                        let hub_c = warm_hub.clone();
                        tokio::spawn(async move {
                            if let Ok(rtsp_url) =
                                app_c.resolve_resource_stream_url(&actor_c, r.id).await
                            {
                                hub_c.warm_persistent(r.id, rtsp_url).await;
                            }
                        });
                    }
                    let has_pkg = r
                        .state
                        .get("has_package_camera")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                        || r.metadata
                            .get("has_package_camera")
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                        || r.model
                            .as_deref()
                            .is_some_and(|m| m.to_ascii_lowercase().contains("doorbell pro"));
                    if has_pkg && !warm_hub.has_live_channel(r.id, true).await {
                        let app_c = warm_app.clone();
                        let actor_c = sys_actor.clone();
                        let hub_c = warm_hub.clone();
                        tokio::spawn(async move {
                            if let Ok(rtsp_url) = app_c
                                .resolve_resource_stream_url_lens(&actor_c, r.id, true)
                                .await
                            {
                                hub_c.warm_persistent_lens(r.id, true, rtsp_url).await;
                            }
                        });
                    }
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

    let mut router = Router::new()
        .route("/skill.md", get(get_agent_skill_md))
        .nest("/api/v1", api_v1.merge(house_uploads));
    if mcp_http_enabled {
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
                "default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:; child-src 'self' blob:; manifest-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' blob: data: ws: wss: https://api.open-meteo.com https://geocoding-api.open-meteo.com https://tiles.openfreemap.org; font-src 'self' data:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
            ),
        ))
        .layer(TraceLayer::new_for_http())
}

// ==================== AUTH HELPER ====================

async fn authenticate(
    state: &ApiState,
    headers: &HeaderMap,
    method: &Method,
) -> Result<(ActorContext, String), ApiError> {
    let corr = headers
        .get("X-Correlation-Id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .unwrap_or_else(|| CorrelationId::new().to_string());

    if let Some(bearer) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
    {
        let mut actor = state
            .app
            .authenticate_bearer(bearer, TransportKind::HttpApi)
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        actor.client_ip = extract_client_ip(headers);
        return Ok((actor, corr));
    }

    if let Some(raw_sess) = extract_cookie(headers, SESSION_COOKIE) {
        let (mut actor, info) = state
            .app
            .authenticate_session(&raw_sess)
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        actor.client_ip = extract_client_ip(headers);
        let is_mutating = matches!(
            *method,
            Method::POST | Method::PUT | Method::PATCH | Method::DELETE
        );
        if is_mutating {
            let csrf = headers
                .get("X-CSRF-Token")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if csrf != info.csrf_token {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    "csrf_mismatch",
                    "Missing or invalid X-CSRF-Token header".into(),
                    corr,
                ));
            }
        }
        return Ok((actor, corr));
    }

    Err(ApiError::new(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "Authentication required (session cookie or Bearer token)".into(),
        corr,
    ))
}

pub(crate) fn extract_client_ip(headers: &HeaderMap) -> Option<String> {
    // Prefer Cloudflare's authoritative client IP header when behind Cloudflare Tunnel
    // so callers cannot spoof X-Forwarded-For to bypass per-IP rate limiting.
    if let Some(v) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(v) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(v) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok())
        && let Some(first) = v.split(',').next()
    {
        let trimmed = first.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

fn is_https_request(headers: &HeaderMap) -> bool {
    if std::env::var("SENTINEL_COOKIE_SECURE")
        .ok()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
    {
        return true;
    }
    if headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("https"))
    {
        return true;
    }
    if headers
        .get("cf-visitor")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("\"https\""))
    {
        return true;
    }
    false
}

pub(crate) fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=')
            && k.trim() == name
        {
            return Some(v.trim().to_string());
        }
    }
    None
}

pub(crate) fn session_cookie_header(
    headers: &HeaderMap,
    raw_token: &str,
    max_age_secs: i64,
) -> HeaderValue {
    let domain_attr = std::env::var("SENTINEL_COOKIE_DOMAIN")
        .ok()
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
        .map(|d| format!("; Domain={d}"))
        .unwrap_or_default();
    let secure_attr = if is_https_request(headers) {
        "; Secure"
    } else {
        ""
    };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={raw_token}; Path=/{domain_attr}; HttpOnly; SameSite=Lax{secure_attr}; Max-Age={max_age_secs}"
    ))
    .unwrap_or_else(|_| HeaderValue::from_static(""))
}

// ==================== HANDLERS ====================

#[utoipa::path(get, path = "/api/v1/health", responses((status = 200, body = HealthResponse)))]
async fn get_health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        timestamp: Utc::now(),
    })
}

#[utoipa::path(get, path = "/api/v1/ready", responses((status = 200, body = HealthResponse)))]
async fn get_ready(State(state): State<ApiState>) -> Result<Json<HealthResponse>, ApiError> {
    let _ = state
        .app
        .store()
        .database()
        .diagnostics()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "not_ready",
                e.to_string(),
                CorrelationId::new().to_string(),
            )
        })?;
    Ok(Json(HealthResponse {
        status: "ready".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        timestamp: Utc::now(),
    }))
}

async fn get_openapi(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<utoipa::openapi::OpenApi>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(openapi_spec()))
}

const EMBEDDED_AGENT_SKILL_MD: &str = include_str!("../../../skills/sentinel/SKILL.md");

async fn get_agent_skill_md() -> impl IntoResponse {
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/markdown; charset=utf-8"),
        )],
        EMBEDDED_AGENT_SKILL_MD,
    )
}

#[utoipa::path(get, path = "/api/v1/auth/status", responses((status = 200, body = AuthStatusResponse)))]
async fn get_auth_status(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<AuthStatusResponse>, ApiError> {
    let corr = CorrelationId::new().to_string();
    let has_admin = state
        .app
        .has_admin_user()
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    let session = if let Some(raw) = extract_cookie(&headers, SESSION_COOKIE) {
        state
            .app
            .authenticate_session(&raw)
            .await
            .ok()
            .map(|(_, info)| info)
    } else {
        None
    };
    let has_passkeys = state.app.has_any_passkeys().await.unwrap_or(false);
    Ok(Json(AuthStatusResponse {
        setup_required: !has_admin,
        authenticated: session.is_some(),
        has_passkeys,
        session,
    }))
}

fn extract_webauthn_rp_and_origin(headers: &HeaderMap) -> Result<(String, String), String> {
    if let Some(origin_raw) = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        && let Ok(uri) = origin_raw.parse::<Uri>()
        && let (Some(scheme), Some(host)) = (uri.scheme_str(), uri.host())
    {
        let origin = match uri.port_u16() {
            Some(port) => format!("{scheme}://{host}:{port}"),
            None => format!("{scheme}://{host}"),
        };
        return Ok((host.to_string(), origin));
    }
    let host_raw = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing Origin or Host header".to_string())?;
    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("https");
    let rp_id = host_raw.split(':').next().unwrap_or(host_raw).to_string();
    Ok((rp_id, format!("{scheme}://{host_raw}")))
}

async fn get_vapid_public_key(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<VapidPublicKeyResponse>, ApiError> {
    let (_, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .vapid_public_key()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn list_my_push_subscriptions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<PushSubscriptionSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let subs = state
        .app
        .list_my_push_subscriptions(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(subs))
}

async fn post_push_subscribe(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SubscribePushRequest>,
) -> Result<Json<PushSubscriptionSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let sub = state
        .app
        .subscribe_push(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(sub))
}

async fn post_push_unsubscribe(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<UnsubscribePushRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .unsubscribe_push(&actor, &req.endpoint)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "unsubscribed": true })))
}

async fn post_push_test(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<PushDispatchReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let report = state
        .app
        .send_test_push(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(report))
}

#[derive(Debug, Deserialize)]
struct UpdatePasskeyPolicyRequest {
    passkey_only: bool,
}

async fn get_my_passkey_policy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (passkey_only, passkey_count) = state
        .app
        .get_my_passkey_policy(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({
        "passkey_only": passkey_only,
        "passkey_count": passkey_count,
    })))
}

async fn put_my_passkey_policy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<UpdatePasskeyPolicyRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (passkey_only, passkey_count) = state
        .app
        .set_my_passkey_policy(&actor, req.passkey_only)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({
        "passkey_only": passkey_only,
        "passkey_count": passkey_count,
    })))
}

async fn list_my_passkeys(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<PasskeySummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_my_passkeys(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

async fn post_passkey_register_start(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<PasskeyChallengeResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (rp_id, origin) = extract_webauthn_rp_and_origin(&headers)
        .map_err(|m| ApiError::new(StatusCode::BAD_REQUEST, "validation_error", m, corr.clone()))?;
    let resp = state
        .app
        .start_passkey_registration(&actor, &rp_id, &origin)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(resp))
}

async fn post_passkey_register_finish(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<FinishPasskeyRegisterRequest>,
) -> Result<Json<PasskeySummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let summary = state
        .app
        .finish_passkey_registration(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(summary))
}

async fn delete_my_passkey(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_my_passkey(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": true })))
}

#[derive(Debug, Deserialize, Default)]
struct LinkedDevicesQuery {
    #[serde(default)]
    scope: Option<String>,
}

async fn list_linked_devices(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(query): Query<LinkedDevicesQuery>,
) -> Result<Json<Vec<LinkedDeviceSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let include_household = query
        .scope
        .as_deref()
        .is_some_and(|s| s.eq_ignore_ascii_case("household") || s.eq_ignore_ascii_case("all"));
    let devices = state
        .app
        .list_linked_devices(&actor, include_household)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(devices))
}

async fn patch_linked_device(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<UpdateLinkedDeviceRequest>,
) -> Result<Json<LinkedDeviceSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_linked_device(&actor, &id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn post_linked_device_command(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<SendDeviceCommandRequest>,
) -> Result<Json<SendDeviceCommandResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let resp = state
        .app
        .send_linked_device_command(&actor, &id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(resp))
}

async fn post_revoke_linked_device(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .revoke_linked_device(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "device_id": id, "revoked": true })))
}

async fn delete_linked_device(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_linked_device(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "device_id": id, "deleted": true })))
}

async fn post_passkey_login_start(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<StartPasskeyLoginRequest>,
) -> Result<Json<PasskeyChallengeResponse>, ApiError> {
    let corr = CorrelationId::new().to_string();
    let (rp_id, origin) = extract_webauthn_rp_and_origin(&headers)
        .map_err(|m| ApiError::new(StatusCode::BAD_REQUEST, "validation_error", m, corr.clone()))?;
    let resp = state
        .app
        .start_passkey_login(&rp_id, &origin, req.username.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(resp))
}

async fn post_passkey_login_finish(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<FinishPasskeyLoginRequest>,
) -> Result<Response, ApiError> {
    let corr = CorrelationId::new().to_string();
    let (raw, info) = state
        .app
        .finish_passkey_login(req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let max_age = (info.expires_at - Utc::now()).num_seconds().max(3_600);
    let mut resp = Json(info).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        session_cookie_header(&headers, &raw, max_age),
    );
    Ok(resp)
}

#[utoipa::path(post, path = "/api/v1/auth/setup", request_body = AuthCredentialsRequest, responses((status = 200, body = AuthSessionInfo)))]
async fn post_auth_setup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<AuthCredentialsRequest>,
) -> Result<Response, ApiError> {
    let corr = CorrelationId::new().to_string();
    let client_ip = extract_client_ip(&headers);
    state
        .app
        .bootstrap_admin(&req.username, &req.password)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    let (raw, info) = state
        .app
        .login_admin_with_ip(&req.username, &req.password, client_ip)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let max_age = (info.expires_at - Utc::now()).num_seconds().max(3_600);
    let mut resp = Json(info).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        session_cookie_header(&headers, &raw, max_age),
    );
    Ok(resp)
}

#[utoipa::path(post, path = "/api/v1/auth/login", request_body = AuthCredentialsRequest, responses((status = 200, body = AuthSessionInfo)))]
async fn post_auth_login(
    State(state): State<ApiState>,
    Extension(limiter): Extension<Arc<LoginRateLimiter>>,
    headers: HeaderMap,
    Json(req): Json<AuthCredentialsRequest>,
) -> Result<Response, ApiError> {
    let corr = CorrelationId::new().to_string();
    let client_ip = extract_client_ip(&headers);
    let (ip_key, user_key) = login_rate_keys(&headers, &req.username);
    if let Err(retry_after) = limiter.check_login(&ip_key, &user_key) {
        let app = state.app.clone();
        let uname = req.username.clone();
        let ip_copy = client_ip.clone();
        tokio::spawn(async move {
            app.notify_admin_failed_login(&uname, ip_copy.as_deref(), true)
                .await;
        });
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(ApiErrorEnvelope {
                code: "rate_limited".into(),
                message: format!(
                    "Too many failed login attempts. Try again in {retry_after} seconds."
                ),
                correlation_id: corr,
                confirmation_token: None,
                reason: None,
            }),
        )
            .into_response();
        if let Ok(val) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
        return Ok(resp);
    }

    match state
        .app
        .login_admin_with_ip(&req.username, &req.password, client_ip.clone())
        .await
    {
        Ok((raw, info)) => {
            limiter.clear(&user_key);
            let max_age = (info.expires_at - Utc::now()).num_seconds().max(3_600);
            let mut resp = Json(info).into_response();
            resp.headers_mut().insert(
                header::SET_COOKIE,
                session_cookie_header(&headers, &raw, max_age),
            );
            Ok(resp)
        }
        Err(err) => {
            limiter.record_failure(user_key);
            limiter.record_failure(ip_key);
            let app = state.app.clone();
            let uname = req.username.clone();
            let ip_copy = client_ip.clone();
            tokio::spawn(async move {
                app.notify_admin_failed_login(&uname, ip_copy.as_deref(), false)
                    .await;
            });
            Err(ApiError::from_domain(err, corr))
        }
    }
}

#[utoipa::path(post, path = "/api/v1/auth/logout", responses((status = 200)))]
async fn post_auth_logout(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if let Some(raw) = extract_cookie(&headers, SESSION_COOKIE) {
        let _ = state.app.logout_session(&raw).await;
    }
    let mut resp = Json(json!({"logged_out": true})).into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, session_cookie_header(&headers, "", 0));
    Ok(resp)
}

#[utoipa::path(post, path = "/api/v1/auth/impersonate", request_body = ImpersonateRoleRequest, responses((status = 200, body = AuthSessionInfo)))]
async fn post_auth_impersonate(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<ImpersonateRoleRequest>,
) -> Result<Json<AuthSessionInfo>, ApiError> {
    let corr = CorrelationId::new().to_string();
    let Some(raw) = extract_cookie(&headers, SESSION_COOKIE) else {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "Session cookie required to inspect roles".into(),
            corr,
        ));
    };
    let csrf = headers
        .get("X-CSRF-Token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let info = state
        .app
        .set_session_impersonation(&raw, csrf, req.role_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(info))
}

#[utoipa::path(put, path = "/api/v1/auth/profile", request_body = UpdateUserProfileRequest, responses((status = 200, body = AuthSessionInfo)))]
async fn put_auth_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<UpdateUserProfileRequest>,
) -> Result<Json<AuthSessionInfo>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .update_user_profile(&actor, actor.actor_id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    let Some(raw) = extract_cookie(&headers, SESSION_COOKIE) else {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "Session cookie required".into(),
            corr,
        ));
    };
    let (_, info) = state
        .app
        .authenticate_session(&raw)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(info))
}

#[utoipa::path(get, path = "/api/v1/users", responses((status = 200, body = Vec<UserAccountSummary>)))]
async fn list_users(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<UserAccountSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let users = state
        .app
        .list_users(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(users))
}

#[utoipa::path(post, path = "/api/v1/users", request_body = CreateUserRequest, responses((status = 200, body = UserAccountSummary)))]
async fn create_user(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateUserRequest>,
) -> Result<Json<UserAccountSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let user = state
        .app
        .create_user(&actor, &req.username, &req.password, req.role_id.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(user))
}

#[utoipa::path(put, path = "/api/v1/users/{id}/role", params(("id" = ActorId, Path)), request_body = UpdateUserRoleRequest, responses((status = 200, body = UserAccountSummary)))]
async fn update_user_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ActorId>,
    Json(req): Json<UpdateUserRoleRequest>,
) -> Result<Json<UserAccountSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_user_role(&actor, id, &req.role_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(put, path = "/api/v1/users/{id}/profile", params(("id" = ActorId, Path)), request_body = UpdateUserProfileRequest, responses((status = 200, body = UserAccountSummary)))]
async fn update_user_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ActorId>,
    Json(req): Json<UpdateUserProfileRequest>,
) -> Result<Json<UserAccountSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_user_profile(&actor, id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(get, path = "/api/v1/roles", responses((status = 200, body = Vec<RoleSummary>)))]
async fn list_roles(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<RoleSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    // Allow listing roles for any Observe actor OR a real admin currently inspecting a role
    if actor.has_scope(PermissionScope::Observe) {
        let roles = state
            .app
            .list_roles(&actor)
            .await
            .map_err(|e| ApiError::from_domain(e, corr))?;
        return Ok(Json(roles));
    }
    if let Some(raw) = extract_cookie(&headers, SESSION_COOKIE)
        && let Ok((_, info)) = state.app.authenticate_session(&raw).await
        && info.can_impersonate
    {
        let roles = state
            .app
            .list_roles_unchecked()
            .await
            .map_err(|e| ApiError::from_domain(e, corr))?;
        return Ok(Json(roles));
    }
    Err(ApiError::new(
        StatusCode::FORBIDDEN,
        "forbidden",
        "Insufficient permission scope to list roles".into(),
        corr,
    ))
}

#[utoipa::path(post, path = "/api/v1/roles", request_body = SaveRoleRequest, responses((status = 200, body = RoleSummary)))]
async fn create_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveRoleRequest>,
) -> Result<Json<RoleSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_role(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[utoipa::path(put, path = "/api/v1/roles/{id}", params(("id" = String, Path)), request_body = SaveRoleRequest, responses((status = 200, body = RoleSummary)))]
async fn update_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(mut req): Json<SaveRoleRequest>,
) -> Result<Json<RoleSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    req.id = Some(id);
    let saved = state
        .app
        .save_role(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[utoipa::path(delete, path = "/api/v1/roles/{id}", params(("id" = String, Path)), responses((status = 200)))]
async fn delete_role(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_role(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": true })))
}

#[utoipa::path(post, path = "/api/v1/users/{id}/password", params(("id" = ActorId, Path)), request_body = UpdateUserPasswordRequest, responses((status = 200)))]
async fn reset_user_password(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ActorId>,
    Json(req): Json<UpdateUserPasswordRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .reset_user_password(&actor, id, &req.password)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"updated": true})))
}

#[utoipa::path(post, path = "/api/v1/users/{id}/revoke-sessions", params(("id" = ActorId, Path)), responses((status = 200)))]
async fn revoke_user_sessions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ActorId>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .revoke_user_sessions(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "revoked": true })))
}

#[utoipa::path(delete, path = "/api/v1/users/{id}", params(("id" = ActorId, Path)), responses((status = 200)))]
async fn delete_user(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ActorId>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_user(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"deleted": true})))
}

#[utoipa::path(get, path = "/api/v1/resources", responses((status = 200, body = Vec<Resource>)))]
async fn list_resources(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Resource>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_resources(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(get, path = "/api/v1/resources/{id}", params(("id" = ResourceId, Path)), responses((status = 200, body = Resource)))]
async fn get_resource(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
) -> Result<Json<Resource>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let item = state
        .app
        .get_resource(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(item))
}

#[derive(Debug, Clone, Deserialize, Default)]
struct CameraLensQuery {
    #[serde(default)]
    lens: Option<String>,
}

impl CameraLensQuery {
    fn is_package(&self) -> bool {
        self.lens
            .as_deref()
            .is_some_and(|l| l.eq_ignore_ascii_case("package"))
    }
}

async fn get_resource_snapshot(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<CameraLensQuery>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let jpeg = state
        .app
        .fetch_resource_snapshot_lens(&actor, id, q.is_package())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, no-store, max-age=0"),
        ],
        jpeg,
    )
        .into_response())
}

#[derive(Debug, Clone, Deserialize)]
struct TimelineRangeQuery {
    start: i64,
    end: i64,
}

#[derive(Debug, Clone, Deserialize)]
struct SnapshotAtQuery {
    ts: i64,
}

async fn get_resource_timeline(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<TimelineRangeQuery>,
) -> Result<Json<Vec<CameraTimelineEvent>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let events = state
        .app
        .list_camera_timeline(&actor, id, q.start, q.end)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(events))
}

async fn get_resource_snapshot_at(
    State(state): State<ApiState>,
    Extension(clip_cache): Extension<Arc<ClipCache>>,
    Extension(snapshot_cache): Extension<Arc<SnapshotFrameCache>>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<SnapshotAtQuery>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let now_ms = Utc::now().timestamp_millis();

    // Near-live timestamps (within 8s of now) use the fast live snapshot endpoint.
    if q.ts >= now_ms - 8_000 {
        let jpeg = state
            .app
            .fetch_resource_snapshot(&actor, id)
            .await
            .map_err(|e| ApiError::from_domain(e, corr))?;
        return Ok((
            [
                (header::CONTENT_TYPE, "image/jpeg"),
                (header::CACHE_CONTROL, "private, max-age=2"),
            ],
            jpeg,
        )
            .into_response());
    }

    // UniFi Protect's `/cameras/{id}/snapshot?ts=...` ignores historical timestamps and returns
    // the live image. Extract a true historical frame from recorded footage (reusing cached MP4s
    // when available) and cache the decoded JPEG in 2-second buckets for instant scrubbing.
    let bucket_ts = (q.ts / 2_000) * 2_000;
    let app = state.app.clone();
    let clip_cache_c = clip_cache.clone();
    let actor_c = actor.clone();
    let jpeg = snapshot_cache
        .get_or_fetch((id, bucket_ts), || async move {
            if let Some((clip_start, mp4)) = clip_cache_c.find_covering(id, bucket_ts).await {
                let offset_secs = ((bucket_ts - clip_start).max(0) as f64) / 1000.0;
                if let Ok(frame) = extract_jpeg_frame_from_mp4(&mp4, offset_secs).await {
                    return Ok(frame);
                }
            }
            let slice_start = bucket_ts - 1_500;
            let slice_end = (bucket_ts + 2_500).min(Utc::now().timestamp_millis() - 500);
            let mp4 = app
                .export_camera_clip(&actor_c, id, slice_start, slice_end)
                .await
                .map_err(|e| format!("no_recording:{e}"))?;
            extract_jpeg_frame_from_mp4(&mp4, 1.5).await
        })
        .await
        .map_err(|msg| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "no_recording_at_timestamp",
                format!("No recorded frame available at requested timestamp ({msg})"),
                corr,
            )
        })?;

    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=300"),
        ],
        jpeg,
    )
        .into_response())
}

async fn get_resource_event_thumbnail(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path((id, event_id)): Path<(ResourceId, String)>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let jpeg = state
        .app
        .fetch_camera_event_thumbnail(&actor, id, &event_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=600"),
        ],
        jpeg,
    )
        .into_response())
}

#[derive(Debug, Clone, Deserialize)]
struct PushImageQuery {
    exp: i64,
    sig: String,
    #[serde(default)]
    event_id: Option<String>,
}

async fn get_pwa_push_image(
    State(state): State<ApiState>,
    Path(id): Path<ResourceId>,
    Query(q): Query<PushImageQuery>,
) -> Result<Response, ApiError> {
    let corr = CorrelationId::new().to_string();
    let jpeg = state
        .app
        .fetch_signed_push_image(id, q.event_id.as_deref(), q.exp, &q.sig)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=300"),
        ],
        jpeg,
    )
        .into_response())
}

async fn get_resource_clip(
    State(state): State<ApiState>,
    Extension(clip_cache): Extension<Arc<ClipCache>>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<TimelineRangeQuery>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let app = state.app.clone();
    let start_ms = q.start;
    let end_ms = q.end;
    let mp4 = clip_cache
        .get_or_fetch((id, start_ms, end_ms), || async move {
            app.export_camera_clip(&actor, id, start_ms, end_ms)
                .await
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|msg| ApiError::new(StatusCode::BAD_GATEWAY, "clip_export_failed", msg, corr))?;
    let total = mp4.len();
    if total == 0 {
        return Ok((StatusCode::NO_CONTENT, Vec::<u8>::new()).into_response());
    }

    if let Some(range_str) = headers.get(header::RANGE).and_then(|v| v.to_str().ok())
        && let Some(spec) = range_str.strip_prefix("bytes=")
        && let Some((start_s, end_s)) = spec.split_once('-')
    {
        let start = start_s.trim().parse::<usize>().unwrap_or(0);
        let end = end_s
            .trim()
            .parse::<usize>()
            .unwrap_or(total.saturating_sub(1))
            .min(total.saturating_sub(1));
        if start < total && start <= end {
            let slice = mp4.slice(start..=end);
            let slice_len = slice.len();
            let mut resp = (StatusCode::PARTIAL_CONTENT, slice).into_response();
            let h = resp.headers_mut();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
            h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            if let Ok(cl) = HeaderValue::from_str(&slice_len.to_string()) {
                h.insert(header::CONTENT_LENGTH, cl);
            }
            if let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")) {
                h.insert(header::CONTENT_RANGE, cr);
            }
            h.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=300"),
            );
            return Ok(resp);
        }
    }

    let mut resp = (StatusCode::OK, mp4).into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if let Ok(cl) = HeaderValue::from_str(&total.to_string()) {
        h.insert(header::CONTENT_LENGTH, cl);
    }
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=300"),
    );
    Ok(resp)
}

#[derive(Debug, Clone, Deserialize, Default)]
struct WarmCamerasRequest {
    #[serde(default)]
    resource_ids: Vec<ResourceId>,
}

async fn ws_resource_live(
    State(state): State<ApiState>,
    Extension(hub): Extension<Arc<CameraStreamHub>>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<CameraLensQuery>,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let package_lens = q.is_package();
    let rtsp_url = if hub.has_live_channel(id, package_lens).await {
        None
    } else {
        Some(
            state
                .app
                .resolve_resource_stream_url_lens(&actor, id, package_lens)
                .await
                .map_err(|e| ApiError::from_domain(e, corr))?,
        )
    };

    Ok(ws.on_upgrade(move |socket| async move {
        hub.serve_websocket(id, package_lens, rtsp_url, socket)
            .await;
    }))
}

async fn post_cameras_warm(
    State(state): State<ApiState>,
    Extension(hub): Extension<Arc<CameraStreamHub>>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<WarmCamerasRequest>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let requested = body.map(|Json(req)| req.resource_ids).unwrap_or_default();

    let target_ids: Vec<ResourceId> = if requested.is_empty() {
        let resources = state
            .app
            .list_resources(&actor)
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        resources
            .into_iter()
            .filter(|r| {
                let is_camera = r.kind == ResourceKind::Camera
                    || r.kind == ResourceKind::Doorbell
                    || r.capabilities
                        .iter()
                        .any(|c| c.kind == CapabilityKind::Streamable);
                let is_battery = r
                    .metadata
                    .get("is_battery")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                is_camera && !is_battery
            })
            .take(6)
            .map(|r| r.id)
            .collect()
    } else {
        requested.into_iter().take(6).collect()
    };

    let warming = target_ids.len();
    for id in target_ids {
        let app = state.app.clone();
        let actor = actor.clone();
        let hub = hub.clone();
        tokio::spawn(async move {
            if let Ok(rtsp_url) = app.resolve_resource_stream_url(&actor, id).await {
                hub.warm(id, rtsp_url).await;
            }
        });
    }

    Ok(Json(json!({ "warming": warming })))
}

#[derive(Debug, Clone, Deserialize)]
struct StreamQualityQuery {
    quality: Option<String>,
    #[serde(default)]
    lens: Option<String>,
}

async fn get_resource_stream(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Query(q): Query<StreamQualityQuery>,
) -> Result<Response, ApiError> {
    use tokio::io::AsyncReadExt;

    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let package_lens = q
        .lens
        .as_deref()
        .is_some_and(|l| l.eq_ignore_ascii_case("package"));
    let rtsp_url = state
        .app
        .resolve_resource_stream_url_lens(&actor, id, package_lens)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;

    // Tune resolution, FPS, and JPEG quantizer for fast, smooth mobile Wi-Fi playback
    // (cuts bandwidth ~10x from 37 Mbps down to ~3 Mbps while keeping crisp clarity)
    let (scale_vf, fps, qv) = match q.quality.as_deref() {
        Some("hd") => ("scale=min(1280\\,iw):-2", "18", "6"),
        _ => ("scale=min(960\\,iw):-2", "15", "8"),
    };

    let mut cmd = tokio::process::Command::new("ffmpeg");
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-timeout",
        "10000000",
        "-fflags",
        "nobuffer+discardcorrupt",
        "-flags",
        "low_delay",
        "-rtsp_transport",
        "tcp",
        "-i",
        &rtsp_url,
        "-an",
        "-vf",
        scale_vf,
    ]);
    if !package_lens {
        cmd.args(["-r", fps]);
    }
    let mut child = cmd
        .args(["-q:v", qv, "-f", "mpjpeg", "-boundary_tag", "frame", "-"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| {
            ApiError::from_domain(
                sentinel_core::DomainError::Internal(format!("ffmpeg stream failed: {e}")),
                corr.clone(),
            )
        })?;

    let mut stdout = child.stdout.take().ok_or_else(|| {
        ApiError::from_domain(
            sentinel_core::DomainError::Internal("ffmpeg stdout unavailable".into()),
            corr,
        )
    })?;

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(8);
    tokio::spawn(async move {
        let _guard = child;
        let mut buf = vec![0u8; 32 * 1024];
        loop {
            match stdout.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx
                        .send(Ok(axum::body::Bytes::copy_from_slice(&buf[..n])))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });

    Ok((
        [
            (
                header::CONTENT_TYPE,
                "multipart/x-mixed-replace; boundary=frame",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        axum::body::Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx)),
    )
        .into_response())
}

#[utoipa::path(get, path = "/api/v1/spaces", responses((status = 200, body = Vec<Space>)))]
async fn list_spaces(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Space>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_spaces(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/spaces", request_body = CreateSpaceRequest, responses((status = 201, body = Space)))]
async fn create_space(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateSpaceRequest>,
) -> Result<(StatusCode, Json<Space>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_space(&actor, req.name, req.kind, req.parent_id, req.description)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(get, path = "/api/v1/relationships", responses((status = 200, body = Vec<Relationship>)))]
async fn list_relationships(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Relationship>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_relationships(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/relationships", request_body = CreateRelationshipRequest, responses((status = 201, body = Relationship)))]
async fn create_relationship(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateRelationshipRequest>,
) -> Result<(StatusCode, Json<Relationship>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_relationship(&actor, req.source_id, req.target_id, req.kind)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(get, path = "/api/v1/integrations/descriptors", responses((status = 200, body = Vec<IntegrationDescriptor>)))]
async fn list_integration_descriptors(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<IntegrationDescriptor>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.list_integration_descriptors()))
}

#[utoipa::path(get, path = "/api/v1/integrations", responses((status = 200, body = Vec<IntegrationInstance>)))]
async fn list_integrations(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<IntegrationInstance>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_integrations(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/integrations", request_body = CreateIntegrationRequest, responses((status = 201, body = IntegrationInstance)))]
async fn create_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateIntegrationRequest>,
) -> Result<(StatusCode, Json<IntegrationInstance>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_integration(&actor, req.provider_key, req.name, req.enabled, req.config)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(post, path = "/api/v1/integrations/{id}/toggle", params(("id" = IntegrationInstanceId, Path)), request_body = ToggleIntegrationRequest, responses((status = 200)))]
async fn toggle_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<IntegrationInstanceId>,
    Json(req): Json<ToggleIntegrationRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .set_integration_enabled(&actor, id, req.enabled)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"id": id, "enabled": req.enabled})))
}

#[utoipa::path(delete, path = "/api/v1/integrations/{id}", params(("id" = IntegrationInstanceId, Path)), responses((status = 204)))]
async fn delete_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<IntegrationInstanceId>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_integration(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get, path = "/api/v1/commands", responses((status = 200, body = Vec<CommandDescriptor>)))]
async fn list_commands(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<CommandDescriptor>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.list_command_descriptors()))
}

#[utoipa::path(get, path = "/api/v1/commands/executions", responses((status = 200, body = Vec<CommandExecution>)))]
async fn list_command_executions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<LimitQuery>,
) -> Result<Json<Vec<CommandExecution>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_command_executions(&actor, q.limit.unwrap_or(50))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/commands/execute", request_body = CommandRequest, responses((status = 200, body = CommandExecution), (status = 409, body = ApiErrorEnvelope)))]
async fn execute_command(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CommandRequest>,
) -> Result<Json<CommandExecution>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let exec = state
        .app
        .execute_command(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(exec))
}

#[utoipa::path(post, path = "/api/v1/commands/{id}/cancel", params(("id" = CommandExecutionId, Path)), responses((status = 200)))]
async fn cancel_command(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<CommandExecutionId>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cancelled = state
        .app
        .cancel_command(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"execution_id": id, "cancelled": cancelled})))
}

async fn ws_upgrade(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let meta = ws::WsClientMeta {
        client_ip: extract_client_ip(&headers),
        user_agent: headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string),
        session_token_hash: extract_cookie(&headers, SESSION_COOKIE)
            .map(|raw| hash_session_token(&raw)),
    };
    let app = state.app.clone();
    Ok(ws.on_upgrade(move |socket| ws::handle_ws_session(socket, app, actor, meta)))
}

#[utoipa::path(get, path = "/api/v1/runtime/introspection", responses((status = 200, body = RuntimeIntrospection)))]
async fn get_runtime_introspection(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<RuntimeIntrospection>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let info = state
        .app
        .runtime_introspection(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(info))
}

#[utoipa::path(get, path = "/api/v1/runtime/live-state", responses((status = 200, body = Vec<LiveResourceState>)))]
async fn list_live_state(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<LiveResourceState>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_live_states(&actor, &[])
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/runtime/integrations/{id}/restart", params(("id" = IntegrationInstanceId, Path)), responses((status = 200)))]
async fn restart_integration_runtime(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<IntegrationInstanceId>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .restart_integration(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"integration_id": id, "restarted": true})))
}

#[utoipa::path(get, path = "/api/v1/discovery/devices", responses((status = 200, body = Vec<DiscoveredNetworkDevice>)))]
async fn list_discovered_devices(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<DiscoveredNetworkDevice>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let devices = state
        .app
        .list_discovered_devices(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(devices))
}

#[utoipa::path(post, path = "/api/v1/discovery/scan", responses((status = 200, body = Vec<DiscoveredNetworkDevice>)))]
async fn trigger_discovery_scan(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<DiscoveredNetworkDevice>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let devices = state
        .app
        .trigger_discovery_scan(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(devices))
}

#[utoipa::path(post, path = "/api/v1/integrations/hap/pair", request_body = PairHapIntegrationRequest, responses((status = 200, body = IntegrationInstance)))]
async fn pair_hap_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<PairHapIntegrationRequest>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let inst = state
        .app
        .pair_hap_integration(
            &actor,
            req.host,
            req.port,
            req.setup_code,
            req.name,
            req.provider_key,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[utoipa::path(post, path = "/api/v1/integrations/hue/pair", request_body = PairHueIntegrationRequest, responses((status = 200, body = IntegrationInstance)))]
async fn pair_hue_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<PairHueIntegrationRequest>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let inst = state
        .app
        .pair_hue_integration(&actor, req.host, req.name)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[derive(Debug, Deserialize)]
struct ParseMatterQrRequest {
    raw: String,
}

async fn parse_lifx_matter_qr(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ParseMatterQrRequest>,
) -> Result<Json<sentinel_application::ParsedMatterQr>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(sentinel_application::parse_matter_qr_payload(
        &req.raw,
    )))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct DiscoverLifxRequest {
    target_ips: Vec<String>,
    scan_subnets: Vec<String>,
}

async fn discover_lifx_bulbs_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<DiscoverLifxRequest>>,
) -> Result<Json<Vec<sentinel_application::DiscoveredLifxBulb>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let bulbs = state
        .app
        .discover_lifx_bulbs(&actor, req.target_ips, req.scan_subnets)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(bulbs))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct ConnectLifxRequest {
    name: Option<String>,
    target_ips: Vec<String>,
    scan_subnets: Vec<String>,
    bulb_matter_codes: std::collections::BTreeMap<String, String>,
}

async fn connect_lifx_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<ConnectLifxRequest>>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let inst = state
        .app
        .connect_lifx_integration(
            &actor,
            req.name,
            req.target_ips,
            req.scan_subnets,
            req.bulb_matter_codes,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct ConfigureLifxBulbRequest {
    resource_id: Option<ResourceId>,
    serial: Option<String>,
    ip: Option<String>,
    name: Option<String>,
    room_name: Option<String>,
    matter_code: Option<String>,
    identify: bool,
    clear_room: bool,
}

async fn configure_lifx_bulb_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ConfigureLifxBulbRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .configure_lifx_bulb(
            &actor,
            req.resource_id,
            req.serial,
            req.ip,
            req.name,
            req.room_name,
            req.matter_code,
            req.identify,
            req.clear_room,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct ProvisionLifxWifiRequest {
    resource_id: Option<ResourceId>,
    serial: Option<String>,
    bulb_ip: Option<String>,
    bulb_ap_ip: Option<String>,
    ssid: String,
    password: Option<String>,
    security: u8,
    target_subnet: Option<String>,
}

async fn provision_lifx_wifi_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ProvisionLifxWifiRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let ip = req.bulb_ip.or(req.bulb_ap_ip);
    let out = state
        .app
        .migrate_lifx_bulb_wifi(
            &actor,
            req.resource_id,
            req.serial,
            ip,
            req.ssid,
            req.password,
            req.security,
            req.target_subnet,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

async fn get_lifx_wifi_profile_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .get_lifx_wifi_profile(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
struct SaveLifxWifiProfileRequest {
    ssid: String,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    target_subnet: Option<String>,
}

async fn save_lifx_wifi_profile_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveLifxWifiProfileRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .save_lifx_wifi_profile(&actor, req.ssid, req.password, req.target_subnet)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct MoveLifxBulbVlanRequest {
    resource_id: Option<ResourceId>,
    serial: Option<String>,
    mac: Option<String>,
    network_id: Option<String>,
    network_name: Option<String>,
    clear: bool,
}

async fn move_lifx_bulb_vlan_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<MoveLifxBulbVlanRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .move_bulb_to_unifi_vlan(
            &actor,
            req.resource_id,
            req.serial,
            req.mac,
            req.network_id,
            req.network_name,
            req.clear,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    // Kick off non-blocking background DHCP + IP reconciliation so the button returns in ~1.5s
    if let Some(unifi_id) = out
        .get("unifi_instance_id")
        .and_then(Value::as_str)
        .and_then(|s| s.parse().ok())
    {
        let lifx_id = out
            .get("lifx_instance_id")
            .and_then(Value::as_str)
            .and_then(|s| s.parse().ok());
        let target_ext = out
            .get("target_light_ext")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let prev_ip = out
            .get("previous_ip")
            .and_then(Value::as_str)
            .map(str::to_string);
        let app = state.app.clone();
        tokio::spawn(async move {
            app.reconcile_lifx_vlan_move(unifi_id, lifx_id, target_ext, prev_ip)
                .await;
        });
    }

    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
struct ConfigureHueBulbRequest {
    resource_id: ResourceId,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    room_name: Option<String>,
    #[serde(default)]
    identify: bool,
    #[serde(default)]
    clear_room: bool,
}

async fn configure_hue_bulb_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ConfigureHueBulbRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .configure_hue_bulb(
            &actor,
            req.resource_id,
            req.name,
            req.room_name,
            req.identify,
            req.clear_room,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

async fn connect_unifi_network_from_protect(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<ConnectUniFiNetworkFromProtectRequest>>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let req = body.map(|Json(v)| v).unwrap_or_default();
    let inst = state
        .app
        .connect_unifi_network_from_protect(&actor, req.name, req.site)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[utoipa::path(get, path = "/api/v1/events", responses((status = 200, body = Vec<DomainEvent>)))]
async fn list_events(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<EventsQuery>,
) -> Result<Json<Vec<DomainEvent>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_events(
            &actor,
            q.resource_id,
            q.correlation_id,
            q.limit.unwrap_or(100),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

async fn stream_events(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Sse<impl futures_util::Stream<Item = Result<SseEvent, Infallible>>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let rx = state.app.events().subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(ev) => {
            let data = serde_json::to_string(&ev).unwrap_or_default();
            Some(Ok(SseEvent::default()
                .id(ev.id.to_string())
                .event(ev.event_type)
                .data(data)))
        }
        Err(_) => None,
    });
    Ok(Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    ))
}

#[utoipa::path(get, path = "/api/v1/audit", responses((status = 200, body = Vec<AuditRecordDto>)))]
async fn list_audit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<LimitQuery>,
) -> Result<Json<Vec<AuditRecordDto>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_audit_records(&actor, q.limit.unwrap_or(100))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        items
            .into_iter()
            .map(|r| AuditRecordDto {
                id: r.id,
                actor_label: r.actor_label,
                transport: r.transport,
                action: r.action,
                target_type: r.target_type,
                target_id: r.target_id,
                outcome: r.outcome,
                correlation_id: r.correlation_id,
                detail: r.detail,
                created_at: r.created_at,
            })
            .collect(),
    ))
}

#[utoipa::path(get, path = "/api/v1/automations", responses((status = 200, body = Vec<AutomationDefinition>)))]
async fn list_automations(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AutomationDefinition>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_automations(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/automations", request_body = AutomationDefinition, responses((status = 200, body = AutomationDefinition)))]
async fn save_automation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(def): Json<AutomationDefinition>,
) -> Result<Json<AutomationDefinition>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_automation(&actor, def)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[utoipa::path(post, path = "/api/v1/automations/dry-run", request_body = AutomationDefinition, responses((status = 200, body = DryRunResult)))]
async fn dry_run_automation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(def): Json<AutomationDefinition>,
) -> Result<Json<DryRunResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .dry_run_automation(&actor, &def)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[utoipa::path(delete, path = "/api/v1/automations/{id}", params(("id" = AutomationId, Path)), responses((status = 204)))]
async fn delete_automation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<AutomationId>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_automation(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get, path = "/api/v1/automations/runs", responses((status = 200, body = Vec<AutomationRun>)))]
async fn list_automation_runs(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<LimitQuery>,
) -> Result<Json<Vec<AutomationRun>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_automation_runs(&actor, q.limit.unwrap_or(50))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(get, path = "/api/v1/homekit/status", responses((status = 200, body = HomeKitStatus)))]
async fn get_homekit_status(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<HomeKitStatus>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .homekit_status(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

#[utoipa::path(get, path = "/api/v1/homekit/pairings", responses((status = 200, body = Vec<HomeKitPairingDto>)))]
async fn list_homekit_pairings(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HomeKitPairingDto>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .homekit_pairings(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        items
            .into_iter()
            .map(|p| HomeKitPairingDto {
                controller_id: p.controller_id,
                permissions: p.permissions,
                paired_at: p.paired_at,
            })
            .collect(),
    ))
}

#[utoipa::path(delete, path = "/api/v1/homekit/pairings/{controller_id}", params(("controller_id" = String, Path)), responses((status = 204)))]
async fn remove_homekit_pairing(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(controller_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .remove_homekit_pairing(&actor, controller_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get, path = "/api/v1/homekit/published", responses((status = 200, body = Vec<HomeKitPublishedDto>)))]
async fn list_homekit_published(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HomeKitPublishedDto>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .homekit_published(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        items
            .into_iter()
            .map(|p| HomeKitPublishedDto {
                resource_id: p.resource_id,
                aid: p.aid,
                category: p.category,
                published: p.published,
                created_at: p.created_at,
            })
            .collect(),
    ))
}

#[utoipa::path(get, path = "/api/v1/tokens", responses((status = 200, body = Vec<AccessTokenSummary>)))]
async fn list_tokens(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AccessTokenSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_access_tokens(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/tokens", request_body = CreateTokenRequest, responses((status = 201, body = CreatedToken)))]
async fn create_token(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateTokenRequest>,
) -> Result<(StatusCode, Json<CreatedToken>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_access_token(
            &actor,
            req.name,
            req.agent_type,
            req.scopes,
            req.expires_in_days,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(delete, path = "/api/v1/tokens/{id}", params(("id" = TokenId, Path)), responses((status = 204)))]
async fn revoke_token(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<TokenId>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .revoke_access_token(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(post, path = "/api/v1/resources/{id}/trust", params(("id" = ResourceId, Path)), request_body = SetTrustStateRequest, responses((status = 200, body = Resource)))]
async fn update_resource_trust_state(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Json(req): Json<SetTrustStateRequest>,
) -> Result<Json<Resource>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .set_resource_trust_state(&actor, id, req.trust_state)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(put, path = "/api/v1/resources/{id}/assignment", params(("id" = ResourceId, Path)), request_body = UpdateResourceAssignmentRequest, responses((status = 200, body = Resource)))]
async fn update_resource_assignment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Json(req): Json<UpdateResourceAssignmentRequest>,
) -> Result<Json<Resource>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_resource_assignment(&actor, id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(get, path = "/api/v1/household/members", responses((status = 200, body = [HouseholdMemberSummary])))]
async fn list_household_members(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HouseholdMemberSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let members = state
        .app
        .list_household_members(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(members))
}

#[utoipa::path(post, path = "/api/v1/household/members", request_body = SaveHouseholdMemberRequest, responses((status = 200, body = HouseholdMemberSummary)))]
async fn create_household_member(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveHouseholdMemberRequest>,
) -> Result<Json<HouseholdMemberSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_household_member(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(created))
}

#[utoipa::path(put, path = "/api/v1/household/members/{id}", params(("id" = String, Path)), request_body = SaveHouseholdMemberRequest, responses((status = 200, body = HouseholdMemberSummary)))]
async fn update_household_member(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<SaveHouseholdMemberRequest>,
) -> Result<Json<HouseholdMemberSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_household_member(&actor, &id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

#[utoipa::path(delete, path = "/api/v1/household/members/{id}", params(("id" = String, Path)), responses((status = 200, body = Value)))]
async fn delete_household_member(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_household_member(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": deleted })))
}

#[utoipa::path(get, path = "/api/v1/security/posture", responses((status = 200, body = SecurityPosture)))]
async fn get_security_posture(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<SecurityPosture>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let posture = state
        .app
        .security_posture(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(posture))
}

#[utoipa::path(get, path = "/api/v1/system/diagnostics", responses((status = 200, body = SystemDiagnostics)))]
async fn get_system_diagnostics(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<SystemDiagnostics>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let diag = state
        .app
        .system_diagnostics(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(diag))
}

#[utoipa::path(post, path = "/api/v1/system/backup", responses((status = 200, body = BackupResponse)))]
async fn post_system_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<BackupResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (path, size_bytes) = state
        .app
        .create_backup(&actor, state.backup_dir.clone())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(BackupResponse {
        path: path.to_string_lossy().to_string(),
        size_bytes,
    }))
}

async fn get_nas_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<NasBackupConfigView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let view = state
        .app
        .get_nas_backup_config(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(view))
}

async fn put_nas_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveNasBackupRequest>,
) -> Result<Json<NasBackupConfigView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let view = state
        .app
        .save_nas_backup_config(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(view))
}

async fn delete_nas_backup(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_nas_backup_config(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": true })))
}

async fn post_nas_backup_test(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<SaveNasBackupRequest>>,
) -> Result<Json<NasBackupTestResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .test_nas_backup_connection(&actor, body.map(|Json(req)| req))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn post_nas_backup_run(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<NasBackupRunResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .run_nas_backup_now(&actor, None)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[utoipa::path(get, path = "/api/v1/preferences", responses((status = 200, body = BTreeMap<String, Value>)))]
async fn list_preferences(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<BTreeMap<String, Value>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let prefs = state
        .app
        .list_preferences(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(prefs))
}

async fn get_preference_by_key(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let val = state
        .app
        .get_preference_or_default(&actor, &key)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(val))
}

#[utoipa::path(put, path = "/api/v1/preferences/{key}", params(("key" = String, Path)), request_body = SetPreferenceRequest, responses((status = 200)))]
async fn put_preference(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(key): Path<String>,
    Json(req): Json<SetPreferenceRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .set_preference(&actor, key.clone(), req.value.clone())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"key": key, "value": req.value})))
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

async fn serve_guest_only_assets(headers: HeaderMap, uri: Uri) -> Response {
    let path = uri.path();
    // Block all non-guest API, MCP, WebSocket, and skill paths with a hard 404
    if path.starts_with("/api/")
        || path.starts_with("/mcp")
        || path == "/skill.md"
        || path.starts_with("/ws")
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let trimmed = path.trim_start_matches('/');
    let is_static_asset = trimmed.starts_with("assets/")
        || trimmed.starts_with("splash/")
        || matches!(
            trimmed,
            "manifest.webmanifest"
                | "theme-init.js"
                | "logo.svg"
                | "icon.svg"
                | "icon-192.png"
                | "icon-512.png"
                | "apple-touch-icon.png"
                | "favicon-32.png"
                | "favicon.ico"
        );
    if is_static_asset || path == "/guest" || path.starts_with("/guest/") {
        return serve_embedded_dashboard(headers, uri).await;
    }
    axum::response::Redirect::temporary("/guest").into_response()
}

async fn serve_embedded_dashboard(headers: HeaderMap, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let candidate = if path.is_empty() { "index.html" } else { path };

    if let Some(asset) = DashboardAssets::get(candidate) {
        let content_type = if candidate == "manifest.webmanifest" {
            "application/manifest+json; charset=utf-8".to_string()
        } else if candidate == "sw.js" || candidate.ends_with(".mjs") || candidate.ends_with(".js")
        {
            "application/javascript; charset=utf-8".to_string()
        } else {
            mime_guess::from_path(candidate)
                .first_or_octet_stream()
                .as_ref()
                .to_string()
        };
        let hash = asset.metadata.sha256_hash();
        let etag = format!(
            "\"{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}\"",
            hash[0], hash[1], hash[2], hash[3], hash[4], hash[5], hash[6], hash[7]
        );
        let cache_control = if candidate.starts_with("assets/") {
            "public, max-age=31536000, immutable"
        } else if candidate == "sw.js" {
            "no-cache, no-store, must-revalidate"
        } else {
            "no-cache"
        };

        if candidate != "sw.js"
            && headers
                .get(header::IF_NONE_MATCH)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.trim() == etag)
        {
            return (
                StatusCode::NOT_MODIFIED,
                [
                    (header::ETAG, etag),
                    (header::CACHE_CONTROL, cache_control.to_string()),
                ],
            )
                .into_response();
        }

        let mut resp = (
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, cache_control.to_string()),
                (header::ETAG, etag),
            ],
            asset.data.into_owned(),
        )
            .into_response();
        if candidate == "sw.js" {
            resp.headers_mut().insert(
                header::HeaderName::from_static("service-worker-allowed"),
                HeaderValue::from_static("/"),
            );
        }
        return resp;
    }

    // SPA client-side route fallback — NEVER serve index.html for missing /api/* or /assets/* files!
    let looks_like_static_file = path.starts_with("assets/")
        || path.ends_with(".js")
        || path.ends_with(".css")
        || path.ends_with(".map")
        || path.ends_with(".svg")
        || path.ends_with(".png")
        || path.ends_with(".ico")
        || path.ends_with(".webmanifest")
        || path.ends_with(".woff2");

    if !path.starts_with("api/")
        && !looks_like_static_file
        && let Some(index) = DashboardAssets::get("index.html")
    {
        return (
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            index.data.into_owned(),
        )
            .into_response();
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}
