//! HTTP routes for Sentinel Pluggable AI, Camera Event Captioning, Semantic Timeline Search
//! and Full Agentic Home Chat:
//! - `GET/PUT /api/v1/ai/config`
//! - `POST /api/v1/ai/test`
//! - `GET /api/v1/ai/captions`
//! - `POST /api/v1/ai/captions/analyze`
//! - `GET/POST /api/v1/ai/chat/sessions`
//! - `DELETE /api/v1/ai/chat/sessions/{id}`
//! - `GET/POST /api/v1/ai/chat/sessions/{id}/messages`
//! - `POST /api/v1/ai/chat/execute-action`

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_application::{
    AgentChatTurnResponse, AiConfigView, AiProviderTestResult, ExecuteAgentActionRequest,
    UpdateAiConfigRequest,
};
use sentinel_core::ResourceId;
use sentinel_storage::{AiChatMessageRecord, AiChatSessionRecord};

use crate::{ApiError, ApiState, authenticate};

pub fn ai_router() -> Router<ApiState> {
    Router::new()
        .route("/ai/config", get(get_ai_config).put(put_ai_config))
        .route("/ai/test", post(post_test_ai_provider))
        .route("/ai/captions", get(list_camera_captions))
        .route("/ai/captions/analyze", post(post_analyze_camera_caption))
        .route(
            "/ai/chat/sessions",
            get(list_chat_sessions).post(create_chat_session),
        )
        .route("/ai/chat/sessions/{id}", delete(delete_chat_session))
        .route(
            "/ai/chat/sessions/{id}/messages",
            get(list_chat_messages).post(post_chat_message),
        )
        .route("/ai/chat/execute-action", post(post_execute_agent_action))
}

async fn get_ai_config(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<AiConfigView>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.get_ai_config_view().await))
}

async fn put_ai_config(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<UpdateAiConfigRequest>,
) -> Result<Json<AiConfigView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let view = state
        .app
        .update_ai_config(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(view))
}

async fn post_test_ai_provider(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<AiProviderTestResult>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.test_ai_provider().await))
}

#[derive(Debug, Deserialize)]
struct CaptionsQuery {
    q: Option<String>,
    resource_id: Option<ResourceId>,
    hours: Option<i64>,
    limit: Option<i64>,
}

async fn list_camera_captions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<CaptionsQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let since_ms = q
        .hours
        .map(|h| (Utc::now() - Duration::hours(h.clamp(1, 24 * 90))).timestamp_millis());
    let captions = state
        .app
        .store()
        .list_camera_event_captions(q.resource_id, since_ms, q.q, q.limit.unwrap_or(60))
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    let resources = state.app.store().list_resources().await.unwrap_or_default();
    let names: HashMap<ResourceId, String> =
        resources.into_iter().map(|r| (r.id, r.name)).collect();

    let out: Vec<Value> = captions
        .into_iter()
        .map(|c| {
            json!({
                "id": c.id,
                "resource_id": c.resource_id,
                "camera_name": names.get(&c.resource_id).cloned().unwrap_or_else(|| "Camera".into()),
                "event_id": c.event_id,
                "timestamp_ms": c.timestamp_ms,
                "detection_type": c.detection_type,
                "caption": c.caption,
                "tags": c.tags,
                "provider": c.provider,
                "model": c.model,
                "created_at": c.created_at,
            })
        })
        .collect();
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
struct AnalyzeCameraRequest {
    resource_id: ResourceId,
    #[serde(default)]
    event_id: Option<String>,
    #[serde(default)]
    timestamp_ms: Option<i64>,
    #[serde(default)]
    detection_type: Option<String>,
    #[serde(default)]
    question: Option<String>,
}

async fn post_analyze_camera_caption(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<AnalyzeCameraRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cap = state
        .app
        .analyze_and_save_camera_caption(
            &actor,
            req.resource_id,
            req.event_id,
            req.timestamp_ms,
            req.detection_type,
            req.question,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let cam_name = state
        .app
        .store()
        .get_resource(cap.resource_id)
        .await
        .map(|r| r.name)
        .unwrap_or_else(|_| "Camera".into());
    Ok(Json(json!({
        "id": cap.id,
        "resource_id": cap.resource_id,
        "camera_name": cam_name,
        "event_id": cap.event_id,
        "timestamp_ms": cap.timestamp_ms,
        "detection_type": cap.detection_type,
        "caption": cap.caption,
        "tags": cap.tags,
        "provider": cap.provider,
        "model": cap.model,
        "created_at": cap.created_at,
    })))
}

async fn list_chat_sessions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AiChatSessionRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let sessions = state
        .app
        .store()
        .list_ai_chat_sessions(actor.actor_id, 50)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(sessions))
}

#[derive(Debug, Default, Deserialize)]
struct CreateSessionBody {
    #[serde(default)]
    title: Option<String>,
}

async fn create_chat_session(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<CreateSessionBody>>,
) -> Result<Json<AiChatSessionRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let title = body
        .and_then(|Json(b)| b.title)
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "New Chat".to_string());
    let session = state
        .app
        .store()
        .create_ai_chat_session(actor.actor_id, title)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(session))
}

async fn delete_chat_session(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .store()
        .delete_ai_chat_session(actor.actor_id, id)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("chat session not found", corr))
    }
}

async fn list_chat_messages(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Vec<AiChatMessageRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let session = state
        .app
        .store()
        .get_ai_chat_session(id.clone())
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
        .ok_or_else(|| ApiError::not_found("chat session not found", corr.clone()))?;
    if session.actor_id != actor.actor_id {
        return Err(ApiError::forbidden("session belongs to another user", corr));
    }
    let msgs = state
        .app
        .store()
        .list_ai_chat_messages(id, 150)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(msgs))
}

#[derive(Debug, Deserialize)]
struct SendChatMessageBody {
    message: String,
}

async fn post_chat_message(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<SendChatMessageBody>,
) -> Result<Json<AgentChatTurnResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .run_agent_chat_turn(&actor, &id, &body.message)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn post_execute_agent_action(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ExecuteAgentActionRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .execute_approved_agent_action(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}
