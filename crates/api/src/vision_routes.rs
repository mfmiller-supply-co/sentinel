use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method};
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_application::{
    SaveVisionSubjectRequest, TagVisionEventRequest, VisionEventMatchView, VisionReindexReport,
    VisionSampleView, VisionStatusResponse, VisionSubjectView,
};

use crate::{ApiError, ApiState, authenticate};

pub(crate) async fn get_vision_status_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<VisionStatusResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .get_vision_status(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

pub(crate) async fn list_vision_subjects_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<VisionSubjectView>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_vision_subjects(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

pub(crate) async fn save_vision_subject_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveVisionSubjectRequest>,
) -> Result<Json<VisionSubjectView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_vision_subject(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

pub(crate) async fn delete_vision_subject_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_vision_subject(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": true, "id": id })))
}

pub(crate) async fn sync_household_vision_subjects_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<VisionSubjectView>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .sync_household_vision_subjects(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

pub(crate) async fn list_vision_subject_samples_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Vec<VisionSampleView>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_vision_samples(&actor, Some(id))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

pub(crate) async fn delete_vision_sample_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_vision_sample(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": true, "id": id })))
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct ListVisionMatchesQuery {
    event_ids: Option<String>,
    subject_id: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
}

pub(crate) async fn list_vision_matches_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<ListVisionMatchesQuery>,
) -> Result<Json<Vec<VisionEventMatchView>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let ids = q.event_ids.map(|raw| {
        raw.split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect::<Vec<_>>()
    });
    let list = state
        .app
        .list_vision_event_matches(
            &actor,
            ids,
            q.subject_id.filter(|s| !s.trim().is_empty()),
            q.status.filter(|s| !s.trim().is_empty()),
            q.limit.unwrap_or(60),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

pub(crate) async fn tag_vision_event_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(event_id): Path<String>,
    Json(req): Json<TagVisionEventRequest>,
) -> Result<Json<VisionEventMatchView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .tag_vision_event(&actor, &event_id, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

pub(crate) async fn delete_vision_match_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_vision_event_match(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": true, "id": id })))
}

pub(crate) async fn reindex_vision_samples_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<VisionReindexReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let report = state
        .app
        .reindex_vision_samples(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(report))
}
