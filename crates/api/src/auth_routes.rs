use std::sync::Arc;

use axum::Json;
use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_application::{
    AuthSessionInfo, FinishPasskeyLoginRequest, FinishPasskeyRegisterRequest,
    PasskeyChallengeResponse, PasskeySummary, PushDispatchReport, PushSubscriptionSummary,
    RoleSummary, SaveRoleRequest, SendDeviceCommandRequest, SendDeviceCommandResponse,
    StartPasskeyLoginRequest, SubscribePushRequest, UpdateLinkedDeviceRequest,
    UpdateUserProfileRequest, UserAccountSummary, VapidPublicKeyResponse,
};
use sentinel_core::{ActorId, CorrelationId, LinkedDeviceSummary, PermissionScope};

use crate::{
    ApiError, ApiErrorEnvelope, ApiState, AuthCredentialsRequest, AuthStatusResponse,
    CreateUserRequest, ImpersonateRoleRequest, LoginRateLimiter, SESSION_COOKIE,
    UnsubscribePushRequest, UpdateUserPasswordRequest, UpdateUserRoleRequest, authenticate,
    extract_client_ip, extract_cookie, login_rate_keys, session_cookie_header,
};

#[utoipa::path(get, path = "/api/v1/auth/status", responses((status = 200, body = AuthStatusResponse)))]
pub(crate) async fn get_auth_status(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<AuthStatusResponse>, ApiError> {
    let corr = CorrelationId::new().to_string();
    if state.demo_mode {
        let (_, demo_session) = state
            .app
            .demo_sandbox_actor_and_session()
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        return Ok(Json(AuthStatusResponse {
            setup_required: false,
            authenticated: true,
            has_passkeys: false,
            demo_mode: true,
            session: Some(demo_session),
        }));
    }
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
        demo_mode: false,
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

pub(crate) async fn get_vapid_public_key(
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

pub(crate) async fn list_my_push_subscriptions(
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

pub(crate) async fn post_push_subscribe(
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

pub(crate) async fn post_push_unsubscribe(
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

pub(crate) async fn post_push_test(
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
pub(crate) struct UpdatePasskeyPolicyRequest {
    passkey_only: bool,
}

pub(crate) async fn get_my_passkey_policy(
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

pub(crate) async fn put_my_passkey_policy(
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

pub(crate) async fn list_my_passkeys(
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

pub(crate) async fn post_passkey_register_start(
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

pub(crate) async fn post_passkey_register_finish(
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

pub(crate) async fn delete_my_passkey(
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
pub(crate) struct LinkedDevicesQuery {
    #[serde(default)]
    scope: Option<String>,
}

pub(crate) async fn list_linked_devices(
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

pub(crate) async fn patch_linked_device(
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

pub(crate) async fn post_linked_device_command(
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

pub(crate) async fn post_revoke_linked_device(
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

pub(crate) async fn delete_linked_device(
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

pub(crate) async fn post_passkey_login_start(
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

pub(crate) async fn post_passkey_login_finish(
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
pub(crate) async fn post_auth_setup(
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
pub(crate) async fn post_auth_login(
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
pub(crate) async fn post_auth_logout(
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
pub(crate) async fn post_auth_impersonate(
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
pub(crate) async fn put_auth_profile(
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
pub(crate) async fn list_users(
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
pub(crate) async fn create_user(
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
pub(crate) async fn update_user_role(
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
pub(crate) async fn update_user_profile(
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
pub(crate) async fn list_roles(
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
pub(crate) async fn create_role(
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
pub(crate) async fn update_role(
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
pub(crate) async fn delete_role(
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
pub(crate) async fn reset_user_password(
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
pub(crate) async fn revoke_user_sessions(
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
pub(crate) async fn delete_user(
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
