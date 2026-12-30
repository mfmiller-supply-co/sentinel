//! HTTP endpoints for Sentinel's native Uptime Monitor, Push Heartbeat Receiver,
//! LAN/Tailscale-only Household Status Board (`/api/v1/uptime/public-status`),
//! and lightweight external dead-man's-switch health check (`GET /api/health`).

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_application::{
    CreateUptimeMonitorRequest, CreateUptimeMonitorResponse, PublicStatusResponse,
    PushHeartbeatResult, RotatePushTokenResponse, UpdateUptimeMonitorRequest, UptimeAlertsConfig,
    UptimeMonitorView, UptimeSummaryResponse,
};

use crate::{ApiError, ApiState, authenticate, extract_client_ip};

pub fn uptime_router() -> Router<ApiState> {
    Router::new()
        .route("/uptime/summary", get(get_uptime_summary_api))
        .route("/uptime/public-status", get(get_public_status_api))
        .route("/uptime/monitors", post(create_uptime_monitor_api))
        .route(
            "/uptime/monitors/{id}",
            patch(update_uptime_monitor_api).delete(delete_uptime_monitor_api),
        )
        .route("/uptime/monitors/{id}/test", post(test_uptime_monitor_api))
        .route(
            "/uptime/monitors/{id}/rotate-push-token",
            post(rotate_push_token_api),
        )
        .route(
            "/uptime/alerts",
            get(get_uptime_alerts_api).put(put_uptime_alerts_api),
        )
        .route(
            "/uptime/push/{token}",
            get(push_heartbeat_api).post(push_heartbeat_api),
        )
}

/// Lightweight public health check for external dead-man's-switch monitoring (`GET /api/health`).
/// Deliberately exposes zero internal hostnames, IPs, versions, or counts.
pub async fn get_lightweight_health() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

fn is_lan_or_tailscale_request(headers: &HeaderMap) -> bool {
    // Any request arriving via Cloudflare Tunnel carries CF-Connecting-IP and must NEVER
    // be treated as unauthenticated LAN access.
    if headers.contains_key("cf-connecting-ip") {
        return false;
    }
    match extract_client_ip(headers) {
        Some(ip) => sentinel_application::policy_engine::is_lan_or_tailscale_ip(&ip),
        // Direct LAN / loopback HTTP without a reverse proxy header
        None => true,
    }
}

async fn get_public_status_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<PublicStatusResponse>, ApiError> {
    if !is_lan_or_tailscale_request(&headers) {
        // Externally (e.g. Cloudflare Tunnel): require full authenticated Sentinel session
        let _ = authenticate(&state, &headers, &method).await?;
    }
    let resp =
        state.app.get_public_household_status().await.map_err(|e| {
            ApiError::from_domain(e, sentinel_core::CorrelationId::new().to_string())
        })?;
    Ok(Json(resp))
}

async fn get_uptime_summary_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<UptimeSummaryResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let resp = state
        .app
        .get_uptime_summary(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(resp))
}

async fn create_uptime_monitor_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateUptimeMonitorRequest>,
) -> Result<(StatusCode, Json<CreateUptimeMonitorResponse>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_uptime_monitor(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn update_uptime_monitor_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<UpdateUptimeMonitorRequest>,
) -> Result<Json<UptimeMonitorView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_uptime_monitor(&actor, &id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn delete_uptime_monitor_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_uptime_monitor(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("uptime monitor not found", corr))
    }
}

async fn test_uptime_monitor_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<UptimeMonitorView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let view = state
        .app
        .test_uptime_monitor_now(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(view))
}

async fn rotate_push_token_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<RotatePushTokenResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rotated = state
        .app
        .rotate_uptime_push_token(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(rotated))
}

async fn get_uptime_alerts_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<UptimeAlertsConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cfg = state
        .app
        .get_uptime_alerts_config(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(cfg))
}

async fn put_uptime_alerts_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(cfg): Json<UptimeAlertsConfig>,
) -> Result<Json<UptimeAlertsConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_uptime_alerts_config(&actor, cfg)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[derive(Debug, Deserialize)]
struct PushHeartbeatQuery {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    msg: Option<String>,
    #[serde(default)]
    ping: Option<i32>,
}

/// Uptime Kuma-compatible Push Heartbeat ingest endpoint:
/// `GET` or `POST /api/v1/uptime/push/:token?status=up|down&msg=...&ping=...`
/// Authenticated strictly by high-entropy SHA-256 token (and also allows LAN/Tailscale callers).
async fn push_heartbeat_api(
    State(state): State<ApiState>,
    Path(token): Path<String>,
    Query(q): Query<PushHeartbeatQuery>,
) -> Result<Json<PushHeartbeatResult>, ApiError> {
    let res = state
        .app
        .record_push_heartbeat(&token, q.status.as_deref(), q.msg.as_deref(), q.ping)
        .await
        .map_err(|e| ApiError::from_domain(e, sentinel_core::CorrelationId::new().to_string()))?;
    Ok(Json(res))
}
