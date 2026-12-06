//! Layer-7 Household Access Policy Firewall, 1-Tap Device Enrollment,
//! Device Trust Controls, Access Requests, and Nginx Forward-Auth SSO routes.

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use sentinel_application::{
    AccessMatrixSummary, ActionApprovalRecord, CurrentDeviceTrustStatus, EnrollmentPublicInfo,
    FirewallFlowEntry, PolicyDecision,
};
use sentinel_core::ActorId;
use sentinel_storage::{
    AccessPolicyRecord, AccessRequestRecord, DeviceEnrollmentRecord, LinkedDeviceRecord,
    NewAccessPolicyRecord, PolicyConditions, UpdateAccessPolicyPatch, UpdateDeviceTrustPatch,
};

use crate::{
    ApiError, ApiState, SESSION_COOKIE, authenticate, extract_client_ip, extract_cookie,
    session_cookie_header,
};

#[derive(Debug, Deserialize)]
pub struct CreatePolicyRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_priority")]
    pub priority: i32,
    pub effect: String,
    pub subject_type: String,
    #[serde(default)]
    pub subject_id: Option<String>,
    pub target_type: String,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default)]
    pub actions: Vec<String>,
    #[serde(default)]
    pub conditions: PolicyConditions,
}

fn default_true() -> bool {
    true
}

fn default_priority() -> i32 {
    100
}

#[derive(Debug, Deserialize)]
pub struct UpdatePolicyRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub enabled: Option<bool>,
    pub priority: Option<i32>,
    pub effect: Option<String>,
    pub subject_type: Option<String>,
    pub subject_id: Option<Option<String>>,
    pub target_type: Option<String>,
    pub target_id: Option<Option<String>>,
    pub actions: Option<Vec<String>>,
    pub conditions: Option<PolicyConditions>,
}

#[derive(Debug, Deserialize)]
pub struct EvaluatePolicyRequest {
    #[serde(default)]
    pub user_id: Option<ActorId>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub client_ip: Option<String>,
    pub target_type: String,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default = "default_action")]
    pub action: String,
    #[serde(default)]
    pub subject_type: Option<String>,
    #[serde(default)]
    pub ai_provider: Option<String>,
    #[serde(default)]
    pub token_id: Option<String>,
    #[serde(default)]
    pub source_zone: Option<String>,
}

fn default_action() -> String {
    "access".into()
}

#[derive(Debug, Deserialize)]
pub struct CreateEnrollmentRequest {
    pub label: String,
    pub target_user_id: ActorId,
    #[serde(default)]
    pub auto_approve: bool,
    #[serde(default)]
    pub lan_only: bool,
    #[serde(default = "default_invite_hours")]
    pub invite_hours: i64,
    #[serde(default)]
    pub trust_days: Option<i64>,
    #[serde(default = "default_max_uses")]
    pub max_uses: i32,
}

fn default_invite_hours() -> i64 {
    24
}

fn default_max_uses() -> i32 {
    1
}

#[derive(Debug, Deserialize)]
pub struct RedeemEnrollmentRequest {
    pub code: String,
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub device_kind: Option<String>,
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub browser: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateDeviceTrustRequest {
    pub trust_status: Option<String>,
    pub trust_expires_at: Option<Option<DateTime<Utc>>>,
    pub lan_only: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct CreateAccessRequestBody {
    #[serde(default = "default_req_type")]
    pub request_type: String,
    pub target_type: Option<String>,
    pub target_id: Option<String>,
    pub target_label: Option<String>,
    #[serde(default)]
    pub reason: String,
}

fn default_req_type() -> String {
    "service_access".into()
}

#[derive(Debug, Deserialize)]
pub struct DecideAccessRequestBody {
    pub approve: bool,
    #[serde(default = "default_true")]
    pub create_policy: bool,
    #[serde(default)]
    pub scope_to_device: bool,
}

#[derive(Debug, Deserialize)]
pub struct ForwardAuthQuery {
    pub service: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct RedeemEnrollmentResponse {
    pub device_id: String,
    pub trust_status: String,
    pub session: sentinel_application::AuthSessionInfo,
}

pub fn policy_router() -> Router<ApiState> {
    Router::new()
        // Custom Policy Firewall
        .route("/policies", get(list_policies).post(create_policy))
        .route("/policies/{id}", put(update_policy).delete(delete_policy))
        .route("/policies/evaluate", post(evaluate_policy))
        .route("/policies/matrix", get(get_access_matrix))
        .route("/policies/approvals", get(list_action_approvals))
        .route("/policies/approvals/test", post(send_test_push_approval))
        .route(
            "/policies/approvals/{id}/resolve",
            post(resolve_action_approval),
        )
        .route("/policies/flows", get(list_firewall_flows))
        // 1-Tap Device Enrollment
        .route(
            "/enrollments",
            get(list_enrollments).post(create_enrollment),
        )
        .route("/enrollments/{id}", delete(revoke_enrollment))
        .route("/auth/enroll/{code}", get(lookup_enrollment))
        .route("/auth/enroll/redeem", post(redeem_enrollment))
        .route("/auth/device-trust/me", get(get_my_device_trust))
        // Device Trust Firewall Controls
        .route("/auth/devices/{id}/trust", patch(update_device_trust))
        // Access Request Queue ("Ask for Access")
        .route(
            "/access-requests",
            get(list_access_requests).post(create_access_request),
        )
        .route("/access-requests/{id}/decide", post(decide_access_request))
        // Nginx Forward-Auth SSO Gatekeeper
        .route("/auth/forward-auth", get(forward_auth_check))
}

async fn list_policies(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AccessPolicyRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rows = state
        .app
        .list_access_policies(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(rows))
}

async fn create_policy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreatePolicyRequest>,
) -> Result<(StatusCode, Json<AccessPolicyRecord>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_access_policy(
            &actor,
            NewAccessPolicyRecord {
                name: req.name,
                description: req.description,
                enabled: req.enabled,
                priority: req.priority,
                effect: req.effect,
                subject_type: req.subject_type,
                subject_id: req.subject_id,
                target_type: req.target_type,
                target_id: req.target_id,
                actions: req.actions,
                conditions: req.conditions,
                created_by: actor.label.clone(),
            },
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn update_policy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<UpdatePolicyRequest>,
) -> Result<Json<AccessPolicyRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_access_policy(
            &actor,
            id,
            UpdateAccessPolicyPatch {
                name: req.name,
                description: req.description,
                enabled: req.enabled,
                priority: req.priority,
                effect: req.effect,
                subject_type: req.subject_type,
                subject_id: req.subject_id,
                target_type: req.target_type,
                target_id: req.target_id,
                actions: req.actions,
                conditions: req.conditions,
            },
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn delete_policy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_access_policy(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn evaluate_policy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<EvaluatePolicyRequest>,
) -> Result<Json<PolicyDecision>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let decision = state
        .app
        .simulate_policy_evaluation(
            &actor,
            req.user_id,
            req.device_id,
            req.client_ip,
            req.target_type,
            req.target_id,
            req.action,
            req.subject_type,
            req.ai_provider,
            req.token_id,
            req.source_zone,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(decision))
}

async fn get_access_matrix(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<AccessMatrixSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let matrix = state
        .app
        .build_access_matrix(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(matrix))
}

async fn list_enrollments(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<DeviceEnrollmentRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rows = state
        .app
        .list_device_enrollments(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(rows))
}

async fn create_enrollment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateEnrollmentRequest>,
) -> Result<(StatusCode, Json<DeviceEnrollmentRecord>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_device_enrollment(
            &actor,
            req.label,
            req.target_user_id,
            req.auto_approve,
            req.lan_only,
            req.invite_hours,
            req.trust_days,
            req.max_uses,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn revoke_enrollment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .revoke_device_enrollment(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn lookup_enrollment(
    State(state): State<ApiState>,
    Path(code): Path<String>,
) -> Result<Json<EnrollmentPublicInfo>, ApiError> {
    let info = state
        .app
        .lookup_device_enrollment(&code)
        .await
        .map_err(|e| ApiError::from_domain(e, "enroll-lookup".into()))?;
    Ok(Json(info))
}

async fn redeem_enrollment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<RedeemEnrollmentRequest>,
) -> Result<Response, ApiError> {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let ip = extract_client_ip(&headers);
    let res = state
        .app
        .redeem_device_enrollment(
            &req.code,
            req.device_name,
            req.device_kind,
            req.platform,
            req.browser,
            ua,
            ip,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, "enroll-redeem".into()))?;

    let cookie = session_cookie_header(&headers, &res.raw_session, 60 * 60 * 24 * 30);
    let body = Json(RedeemEnrollmentResponse {
        device_id: res.device_id,
        trust_status: res.trust_status,
        session: res.session,
    });
    let mut response = (StatusCode::OK, body).into_response();
    response.headers_mut().insert(header::SET_COOKIE, cookie);
    Ok(response)
}

async fn get_my_device_trust(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<CurrentDeviceTrustStatus>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .current_device_trust(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

async fn update_device_trust(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<UpdateDeviceTrustRequest>,
) -> Result<Json<LinkedDeviceRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_linked_device_trust(
            &actor,
            id,
            UpdateDeviceTrustPatch {
                trust_status: req.trust_status,
                trust_expires_at: req.trust_expires_at,
                lan_only: req.lan_only,
            },
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn list_access_requests(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AccessRequestRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rows = state
        .app
        .list_access_requests(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(rows))
}

async fn create_access_request(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateAccessRequestBody>,
) -> Result<(StatusCode, Json<AccessRequestRecord>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_access_request(
            &actor,
            req.request_type,
            req.target_type,
            req.target_id,
            req.target_label,
            req.reason,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn decide_access_request(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<DecideAccessRequestBody>,
) -> Result<Json<AccessRequestRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let decided = state
        .app
        .decide_access_request(
            &actor,
            id,
            req.approve,
            req.create_policy,
            req.scope_to_device,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(decided))
}

/// Nginx `auth_request` / Reverse-Proxy Forward-Auth SSO endpoint.
///
/// - Returns `401 Unauthorized` when not signed in (so nginx redirects to Sentinel login).
/// - Returns `403 Forbidden` when signed in but blocked by device trust or a firewall policy.
/// - Returns `200 OK` with `X-Sentinel-User`, `X-Sentinel-Role`, `X-Sentinel-Device-Id`,
///   and `X-Sentinel-Policy` headers when authorized.
async fn forward_auth_check(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(q): Query<ForwardAuthQuery>,
) -> Response {
    let Some(raw_sess) = extract_cookie(&headers, SESSION_COOKIE) else {
        return (
            StatusCode::UNAUTHORIZED,
            [(
                HeaderName::from_static("x-sentinel-reason"),
                HeaderValue::from_static("unauthenticated"),
            )],
            Json(json!({ "allowed": false, "reason": "Authentication required" })),
        )
            .into_response();
    };

    let Ok((mut actor, session_info)) = state.app.authenticate_session(&raw_sess).await else {
        return (
            StatusCode::UNAUTHORIZED,
            [(
                HeaderName::from_static("x-sentinel-reason"),
                HeaderValue::from_static("session_expired"),
            )],
            Json(json!({ "allowed": false, "reason": "Session invalid or expired" })),
        )
            .into_response();
    };
    actor.client_ip = extract_client_ip(&headers);

    let forwarded_host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get("x-original-host"))
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok());

    let Ok(res) = state
        .app
        .evaluate_forward_auth(&actor, &session_info, q.service.as_deref(), forwarded_host)
        .await
    else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "allowed": false, "reason": "Policy evaluation failed" })),
        )
            .into_response();
    };

    let status = if res.allowed {
        StatusCode::OK
    } else {
        StatusCode::FORBIDDEN
    };

    let mut resp = (
        status,
        Json(serde_json::to_value(&res).unwrap_or(Value::Null)),
    )
        .into_response();
    let h = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&res.username) {
        h.insert(HeaderName::from_static("x-sentinel-user"), v);
    }
    if let Ok(v) = HeaderValue::from_str(&res.user_id.to_string()) {
        h.insert(HeaderName::from_static("x-sentinel-user-id"), v);
    }
    if let Ok(v) = HeaderValue::from_str(&res.role_name) {
        h.insert(HeaderName::from_static("x-sentinel-role"), v);
    }
    if let Some(ref did) = res.device_id
        && let Ok(v) = HeaderValue::from_str(did)
    {
        h.insert(HeaderName::from_static("x-sentinel-device-id"), v);
    }
    if let Some(ref pol) = res.decision.matched_policy_name
        && let Ok(v) = HeaderValue::from_str(pol)
    {
        h.insert(HeaderName::from_static("x-sentinel-policy"), v);
    }
    if !res.allowed
        && let Ok(v) = HeaderValue::from_str(&res.decision.reason)
    {
        h.insert(HeaderName::from_static("x-sentinel-reason"), v);
    }
    resp
}

#[derive(Debug, Deserialize)]
struct ResolveApprovalBody {
    approve: bool,
    #[serde(default)]
    create_block_rule: bool,
}

async fn list_action_approvals(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<ActionApprovalRecord>>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_action_approvals()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

async fn send_test_push_approval(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<ActionApprovalRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rec = state
        .app
        .send_test_push_approval(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(rec))
}

async fn resolve_action_approval(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<ResolveApprovalBody>,
) -> Result<Json<ActionApprovalRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rec = state
        .app
        .resolve_action_approval(&actor, &id, body.approve, body.create_block_rule)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(rec))
}

async fn list_firewall_flows(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<FirewallFlowEntry>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.list_firewall_flows()))
}
