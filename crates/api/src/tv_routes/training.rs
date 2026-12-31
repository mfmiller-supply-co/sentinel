//! REST endpoints for Sentinel TV switch history and online 👍/👎 precision training.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method};
use serde::Deserialize;
use tv_protocol::TvFeedbackVerdict;

use sentinel_application::{TvSwitchActivityItem, TvTrainingSummary};

use crate::{ApiError, ApiState, authenticate};

#[derive(Debug, Default, Deserialize)]
pub(super) struct TvActivityQuery {
    #[serde(default)]
    room: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
}

pub(super) async fn list_tv_activity_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<TvActivityQuery>,
) -> Result<Json<Vec<TvSwitchActivityItem>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_tv_activity(&actor, q.room.as_deref(), q.limit.unwrap_or(40))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[derive(Debug, Deserialize)]
pub(super) struct TvTrainingQuery {
    room: String,
}

pub(super) async fn get_tv_training_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<TvTrainingQuery>,
) -> Result<Json<TvTrainingSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let summary = state
        .app
        .get_tv_training_summary(&actor, &q.room)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(summary))
}

#[derive(Debug, Deserialize)]
pub(super) struct RateTvEventBody {
    verdict: TvFeedbackVerdict,
}

pub(super) async fn rate_tv_event_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<RateTvEventBody>,
) -> Result<Json<TvTrainingSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let summary = state
        .app
        .rate_tv_event(&actor, &id, body.verdict)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(summary))
}

#[derive(Debug, Deserialize)]
pub(super) struct ResetTvTrainingBody {
    room_slug: String,
}

pub(super) async fn reset_tv_training_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ResetTvTrainingBody>,
) -> Result<Json<TvTrainingSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let summary = state
        .app
        .reset_tv_model(&actor, &body.room_slug)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(summary))
}
