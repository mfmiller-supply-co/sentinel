//! Authenticated REST endpoints for TV rooms, profiles, manual overrides, and ad training.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use tv_protocol::{ShowProfileConfig, TvOverrideAction};

use sentinel_application::{SaveTvShowProfileRequest, TvRoomSummary};
use sentinel_core::{DomainError, PermissionScope};

use crate::{ApiError, ApiState, authenticate};

pub(super) async fn list_tv_rooms_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<TvRoomSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rooms = state
        .app
        .list_tv_rooms(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(rooms))
}

pub(super) async fn list_tv_profiles_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<ShowProfileConfig>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let profiles = state
        .app
        .list_tv_profiles_api(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(profiles))
}

pub(super) async fn save_tv_profile_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveTvShowProfileRequest>,
) -> Result<(StatusCode, Json<ShowProfileConfig>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_tv_profile_api(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(saved)))
}

pub(super) async fn delete_tv_profile_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_tv_profile_api(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": deleted })))
}

#[derive(Debug, Deserialize)]
pub(super) struct AssignProfileBody {
    profile: String,
}

pub(super) async fn assign_tv_room_profile_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
    Json(body): Json<AssignProfileBody>,
) -> Result<Json<ShowProfileConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let prof = state
        .app
        .assign_tv_room_profile(&actor, &slug, &body.profile)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(prof))
}

pub(super) async fn trigger_tv_override_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
    Json(action): Json<TvOverrideAction>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .trigger_tv_override(&actor, &slug, action)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct MarkCommercialBody {
    #[serde(default = "default_five_secs")]
    seconds: u32,
    #[serde(default)]
    label: Option<String>,
}

const fn default_five_secs() -> u32 {
    5
}

pub(super) async fn mark_tv_commercial_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
    body: Option<Json<MarkCommercialBody>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let params = body.map(|Json(b)| b).unwrap_or(MarkCommercialBody {
        seconds: 5,
        label: None,
    });
    let out = state
        .app
        .trigger_tv_override(
            &actor,
            &slug,
            TvOverrideAction::MarkLastSecondsAsCommercial {
                seconds: params.seconds.clamp(2, 15),
                label: params.label,
            },
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

pub(super) async fn mark_tv_false_positive_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .trigger_tv_override(&actor, &slug, TvOverrideAction::MarkFalsePositive)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct TvEventsQuery {
    #[serde(default)]
    room: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
}

pub(super) async fn list_tv_events_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<TvEventsQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
        return Err(ApiError::from_domain(
            DomainError::Forbidden("Observe scope required".into()),
            corr,
        ));
    }
    let rows = state
        .app
        .store()
        .list_tv_events(q.room.as_deref(), q.limit.unwrap_or(50))
        .await
        .map_err(|e| ApiError::from_domain(DomainError::Internal(e.to_string()), corr))?;
    Ok(Json(json!({ "events": rows })))
}
