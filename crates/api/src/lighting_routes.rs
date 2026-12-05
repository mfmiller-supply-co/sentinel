//! HTTP routes for Circadian Adaptive Lighting & Cross-Brand Unified Scenes:
//! - `GET/PUT /api/v1/lights/adaptive`
//! - `POST /api/v1/lights/adaptive/apply-now`
//! - `POST /api/v1/lights/adaptive/resume/{id}`
//! - `GET/POST /api/v1/scenes/unified`
//! - `DELETE /api/v1/scenes/unified/{id}`
//! - `POST /api/v1/scenes/unified/{id}/activate`

use axum::extract::{Path, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::routing::{delete, get, post};
use axum::{Json, Router};

use sentinel_application::{
    AdaptiveLightingConfig, AdaptiveLightingStatus, AdaptivePassReport, UnifiedScene,
    UnifiedSceneActivationReport,
};
use sentinel_core::ResourceId;

use crate::{ApiError, ApiState, authenticate};

pub fn lighting_router() -> Router<ApiState> {
    Router::new()
        .route(
            "/lights/adaptive",
            get(get_adaptive_lighting).put(put_adaptive_lighting),
        )
        .route("/lights/adaptive/apply-now", post(post_adaptive_apply_now))
        .route(
            "/lights/adaptive/resume/{id}",
            post(post_adaptive_resume_bulb),
        )
        .route(
            "/scenes/unified",
            get(list_unified_scenes).post(upsert_unified_scene),
        )
        .route("/scenes/unified/{id}", delete(delete_unified_scene))
        .route(
            "/scenes/unified/{id}/activate",
            post(activate_unified_scene),
        )
}

async fn get_adaptive_lighting(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<AdaptiveLightingStatus>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .get_adaptive_lighting_status()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

async fn put_adaptive_lighting(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(cfg): Json<AdaptiveLightingConfig>,
) -> Result<Json<AdaptiveLightingStatus>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .save_adaptive_lighting_config(&actor, cfg)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

async fn post_adaptive_apply_now(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<AdaptivePassReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(sentinel_core::PermissionScope::Control) {
        return Err(ApiError::forbidden(
            "Control scope required to apply adaptive lighting",
            corr,
        ));
    }
    let report = state.app.run_adaptive_lighting_pass(true).await;
    Ok(Json(report))
}

async fn post_adaptive_resume_bulb(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
) -> Result<Json<AdaptiveLightingStatus>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .resume_adaptive_bulb(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

async fn list_unified_scenes(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<UnifiedScene>>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let scenes = state
        .app
        .list_unified_scenes()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(scenes))
}

async fn upsert_unified_scene(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(scene): Json<UnifiedScene>,
) -> Result<Json<UnifiedScene>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .upsert_unified_scene(&actor, scene)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_unified_scene(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_unified_scene(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found(format!("scene {id} not found"), corr))
    }
}

async fn activate_unified_scene(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<UnifiedSceneActivationReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let report = state
        .app
        .activate_unified_scene(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(report))
}
