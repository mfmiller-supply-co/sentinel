//! HTTP & SSE routes for Sentinel Pluggable AI, Adaptive Memory, Swappable Model Profiles,
//! Camera Event Captioning, Semantic Timeline Search & Full Agentic Home Chat:
//! - `GET/PUT /api/v1/ai/config`
//! - `POST /api/v1/ai/test`
//! - `GET/POST /api/v1/ai/profiles`, `DELETE /api/v1/ai/profiles/{id}`, `POST /api/v1/ai/profiles/{id}/default`
//! - `GET/POST /api/v1/ai/memories`, `DELETE /api/v1/ai/memories/{id}`, `POST /api/v1/ai/memories/learn`
//! - `GET /api/v1/ai/captions`, `POST /api/v1/ai/captions/analyze`
//! - `GET/POST /api/v1/ai/chat/sessions`, `DELETE /api/v1/ai/chat/sessions/{id}`
//! - `GET/POST /api/v1/ai/chat/sessions/{id}/messages`
//! - `POST /api/v1/ai/chat/sessions/{id}/stream` (live SSE streaming!)
//! - `POST /api/v1/ai/chat/execute-action`

use std::collections::HashMap;
use std::convert::Infallible;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::UnboundedReceiverStream;

use sentinel_application::{
    AgentChatTurnResponse, AiConfigView, AiModelProfileView, AiProviderTestResult,
    ExecuteAgentActionRequest, ImportMarkdownModuleRequest, SaveAiMemoryRequest,
    SaveAiModelProfileRequest, SaveMemoryModuleRequest, UpdateAiConfigRequest,
};
use sentinel_core::ResourceId;
use sentinel_storage::{
    AiChatMessageRecord, AiChatSessionRecord, AiMemoryModuleRecord, AiMemoryRecord,
};

use crate::{ApiError, ApiState, authenticate};

pub fn ai_router() -> Router<ApiState> {
    Router::new()
        .route("/ai/config", get(get_ai_config).put(put_ai_config))
        .route("/ai/test", post(post_test_ai_provider))
        .route("/ai/profiles", get(list_ai_profiles).post(save_ai_profile))
        .route("/ai/profiles/{id}", delete(delete_ai_profile))
        .route("/ai/profiles/{id}/default", post(set_default_ai_profile))
        .route("/ai/memories", get(list_ai_memories).post(save_ai_memory))
        .route("/ai/memories/learn", post(learn_ai_habits_now))
        .route("/ai/memories/{id}", delete(delete_ai_memory))
        .route("/ai/modules", get(list_ai_modules).post(save_ai_module))
        .route("/ai/modules/sync-all", post(sync_all_ai_modules))
        .route("/ai/modules/import", post(import_ai_module_markdown))
        .route("/ai/modules/{id}", delete(delete_ai_module))
        .route("/ai/modules/{id}/toggle", post(toggle_ai_module))
        .route("/ai/modules/{id}/sync", post(sync_ai_module))
        .route("/ai/modules/{id}/export", get(export_ai_module_markdown))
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
        .route(
            "/ai/chat/sessions/{id}/stream",
            post(post_chat_message_stream),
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

// ── Swappable Model Profiles ─────────────────────────────────────────────────

async fn list_ai_profiles(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AiModelProfileView>>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_ai_model_profiles()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

async fn save_ai_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveAiModelProfileRequest>,
) -> Result<Json<AiModelProfileView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_ai_model_profile(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn set_default_ai_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<AiModelProfileView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .activate_default_ai_model_profile(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn delete_ai_profile(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_ai_model_profile(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("model profile not found", corr))
    }
}

// ── Adaptive Household Memory & Habit Learning ───────────────────────────────

async fn list_ai_memories(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AiMemoryRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_actor_memories(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

async fn save_ai_memory(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveAiMemoryRequest>,
) -> Result<Json<AiMemoryRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_explicit_memory(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn learn_ai_habits_now(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let learned = state
        .app
        .learn_household_habits(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({
        "learned_count": learned.len(),
        "learned": learned,
    })))
}

async fn delete_ai_memory(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_actor_memory(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("memory not found", corr))
    }
}

// ── Camera Vision Captions ───────────────────────────────────────────────────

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

// ── Chat Sessions, Messages & Real-Time SSE Streaming ────────────────────────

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
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    pinned_modules: Vec<String>,
    #[serde(default)]
    task_mode: bool,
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
        .run_agent_chat_turn(
            &actor,
            &id,
            &body.message,
            body.profile_id.as_deref(),
            &body.pinned_modules,
            body.task_mode,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn post_chat_message_stream(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<SendChatMessageBody>,
) -> Result<Sse<impl tokio_stream::Stream<Item = Result<SseEvent, Infallible>>>, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let (tx, rx) = mpsc::unbounded_channel();
    let app = state.app.clone();
    tokio::spawn(async move {
        app.run_agent_chat_turn_streaming(
            &actor,
            &id,
            &body.message,
            body.profile_id.as_deref(),
            &body.pinned_modules,
            body.task_mode,
            tx,
        )
        .await;
    });

    let stream = UnboundedReceiverStream::new(rx).map(|ev| {
        let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
        Ok(SseEvent::default().data(data))
    });

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

// ── Memory Modules ("Brain Cartridges") ──────────────────────────────────────

async fn list_ai_modules(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AiMemoryModuleRecord>>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let modules = state
        .app
        .list_ai_memory_modules()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(modules))
}

async fn save_ai_module(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<SaveMemoryModuleRequest>,
) -> Result<Json<AiMemoryModuleRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_ai_memory_module(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[derive(Debug, Deserialize)]
struct ToggleModuleBody {
    enabled: bool,
}

async fn toggle_ai_module(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<ToggleModuleBody>,
) -> Result<Json<AiMemoryModuleRecord>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .toggle_ai_memory_module(&id, body.enabled)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn sync_ai_module(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<AiMemoryModuleRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .sync_memory_module(Some(&actor), &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn sync_all_ai_modules(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AiMemoryModuleRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let modules = state
        .app
        .sync_all_live_memory_modules(Some(&actor))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(modules))
}

async fn import_ai_module_markdown(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ImportMarkdownModuleRequest>,
) -> Result<Json<AiMemoryModuleRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .import_ai_memory_module_markdown(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn export_ai_module_markdown(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let (filename, markdown) = state
        .app
        .export_ai_memory_module_markdown(&id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "filename": filename, "markdown": markdown })))
}

async fn delete_ai_module(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_ai_memory_module(&id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("memory module not found", corr))
    }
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
