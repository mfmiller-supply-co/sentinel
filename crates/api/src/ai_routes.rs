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

use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, HeaderName};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::IntoResponse;
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::UnboundedReceiverStream;

use sentinel_application::{
    AgentChatTurnResponse, AiConfigView, AiModelProfileView, AiProviderTestResult,
    AudioTranscriptionResult, ChatUploadMeta, ConversationalBriefingConfig,
    ExecuteAgentActionRequest, ImportMarkdownModuleRequest, PromptShortcut, SaveAiMemoryRequest,
    SaveAiModelProfileRequest, SaveMemoryModuleRequest, UpdateAiConfigRequest,
    strip_markdown_for_speech,
};
use sentinel_core::{AppContextPayload, CommandRequest, CorrelationId, ResourceId, ResourceKind};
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
        .route(
            "/ai/chat/sessions/{id}",
            delete(delete_chat_session).patch(rename_chat_session),
        )
        .route(
            "/ai/chat/sessions/{id}/messages",
            get(list_chat_messages).post(post_chat_message),
        )
        .route(
            "/ai/chat/sessions/{id}/stream",
            post(post_chat_message_stream),
        )
        .route(
            "/ai/chat/sessions/{id}/truncate-from/{message_id}",
            post(post_truncate_chat_from_message),
        )
        .route(
            "/ai/chat/sessions/{id}/fork/{message_id}",
            post(post_fork_chat_from_message),
        )
        .route(
            "/ai/chat/sessions/{id}/compact",
            post(post_compact_chat_session),
        )
        .route("/ai/chat/search", get(get_chat_search_api))
        .route("/ai/chat/pinned", get(get_chat_pinned_api))
        .route(
            "/ai/chat/messages/{id}/pin",
            post(post_pin_chat_message_api),
        )
        .route(
            "/ai/chat/uploads",
            post(post_chat_upload).layer(DefaultBodyLimit::max(30 * 1024 * 1024)),
        )
        .route("/ai/chat/uploads/{upload_id}", get(get_chat_upload))
        .route("/ai/chat/execute-action", post(post_execute_agent_action))
        .route("/ai/pending-actions", get(list_pending_agent_actions_api))
        .route(
            "/ai/pending-actions/{id}/approve",
            post(approve_pending_agent_action_api),
        )
        .route(
            "/ai/pending-actions/{id}/deny",
            post(deny_pending_agent_action_api),
        )
        .route("/ai/triage-briefs", get(list_triage_briefs_api))
        .route("/ai/triage-briefs/{id}", patch(patch_triage_brief_api))
        .route("/ai/runbook-revisions", get(list_runbook_revisions_api))
        .route(
            "/ai/runbook-revisions/{id}/promote",
            post(promote_runbook_revision_api),
        )
        .route(
            "/ai/runbook-revisions/{id}/rollback",
            post(rollback_runbook_revision_api),
        )
        .route("/ai/timers", get(list_ai_timers_api))
        .route("/ai/timers/{id}/cancel", post(cancel_ai_timer_api))
        .route("/ai/timers/{id}/extend", post(extend_ai_timer_api))
        .route("/ai/timers/{id}/run-now", post(run_ai_timer_now_api))
        .route(
            "/ai/routines",
            get(list_ai_routines_api).post(save_ai_routine_api),
        )
        .route(
            "/ai/routines/suggestions",
            get(list_ai_routine_suggestions_api),
        )
        .route("/ai/routines/{id}", delete(delete_ai_routine_api))
        .route("/ai/routines/{id}/run", post(run_ai_routine_api))
        .route(
            "/ai/prompt-shortcuts",
            get(get_prompt_shortcuts_api).put(put_prompt_shortcuts_api),
        )
        .route("/ai/speak", post(post_speak_text_api))
        .route(
            "/ai/briefing/schedule",
            get(get_briefing_schedule_api).put(put_briefing_schedule_api),
        )
        .route("/ai/briefing/run-now", post(run_briefing_now_api))
        .route(
            "/ai/preferences",
            get(get_ai_actor_preferences_api).put(put_ai_actor_preferences_api),
        )
        .route("/ai/transcribe", post(post_transcribe_audio))
        .route("/ai/knowledge/stats", get(get_ai_knowledge_stats))
        .route("/ai/usage", get(get_ai_usage))
        .route("/ai/knowledge/reindex", post(post_ai_knowledge_reindex))
        .route("/ai/knowledge/search", get(get_ai_knowledge_search))
        .route(
            "/ai/knowledge/prompt-preview",
            get(get_ai_knowledge_prompt_preview),
        )
        .route("/shortcuts/ask", post(post_shortcut_ask))
        .route("/shortcuts/action", post(post_shortcut_action))
        .merge(crate::memory_bank_routes::memory_bank_router())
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

#[derive(Debug, Deserialize)]
struct RenameChatSessionBody {
    title: String,
}

async fn rename_chat_session(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<RenameChatSessionBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let title = body.title.trim();
    if title.is_empty() || title.chars().count() > 120 {
        return Err(ApiError::bad_request(
            "session title must be 1–120 characters",
            corr,
        ));
    }
    let mut session = state
        .app
        .store()
        .get_ai_chat_session(id.clone())
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
        .ok_or_else(|| ApiError::not_found("chat session not found", corr.clone()))?;
    if session.actor_id != actor.actor_id {
        return Err(ApiError::forbidden("session belongs to another user", corr));
    }
    state
        .app
        .store()
        .update_ai_chat_session_title(id, title.to_string())
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    session.title = title.to_string();
    Ok(Json(json!(session)))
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
    #[serde(default)]
    attachment_ids: Vec<String>,
    #[serde(default)]
    app_context: Option<AppContextPayload>,
}

async fn post_chat_upload(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    mut multipart: Multipart,
) -> Result<Json<ChatUploadMeta>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let mut filename = "upload.bin".to_string();
    let mut mime_type = "application/octet-stream".to_string();
    let mut bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("multipart error: {e}"), corr.clone()))?
    {
        if field.name() == Some("file") {
            if let Some(fn_str) = field.file_name() {
                filename = fn_str.to_string();
            }
            if let Some(ct) = field.content_type() {
                mime_type = ct.to_string();
            }
            let data = field.bytes().await.map_err(|e| {
                ApiError::bad_request(format!("read upload failed: {e}"), corr.clone())
            })?;
            bytes = Some(data.to_vec());
            break;
        }
    }

    let raw = bytes.ok_or_else(|| {
        ApiError::bad_request("missing 'file' field in multipart upload", corr.clone())
    })?;
    let saved = state
        .app
        .save_chat_upload(&actor, &filename, &mime_type, raw)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn get_chat_upload(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(upload_id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let att = state
        .app
        .read_chat_upload(&actor, &upload_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let mut resp_headers = HeaderMap::new();
    if let Ok(ct) = HeaderValue::from_str(&att.meta.mime_type) {
        resp_headers.insert(CONTENT_TYPE, ct);
    }
    resp_headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    resp_headers.insert(
        CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    Ok((resp_headers, att.bytes))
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
            &body.attachment_ids,
            body.app_context.as_ref(),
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
) -> Result<impl IntoResponse, ApiError> {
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
            &body.attachment_ids,
            body.app_context.as_ref(),
            tx,
        )
        .await;
    });

    let stream = UnboundedReceiverStream::new(rx).map(|ev| {
        let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
        Ok::<SseEvent, Infallible>(SseEvent::default().data(data))
    });

    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(std::time::Duration::from_secs(10))
            .text("ping"),
    );

    let mut resp_headers = HeaderMap::new();
    resp_headers.insert(
        CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    resp_headers.insert(
        HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );

    Ok((resp_headers, sse))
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

// ── Mobile Voice Transcription (iOS PWA MediaRecorder → OpenAI / Gemini) ─────

#[derive(Debug, Deserialize)]
struct TranscribeAudioBody {
    audio_base64: String,
    #[serde(default = "default_audio_mime")]
    mime_type: String,
    #[serde(default)]
    profile_id: Option<String>,
}

fn default_audio_mime() -> String {
    "audio/mp4".to_string()
}

async fn post_transcribe_audio(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<TranscribeAudioBody>,
) -> Result<Json<AudioTranscriptionResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .transcribe_audio(
            &actor,
            &body.audio_base64,
            &body.mime_type,
            body.profile_id.as_deref(),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

// ── iOS Shortcuts, Siri & Action Button Endpoints ────────────────────────────

#[derive(Debug, Deserialize)]
struct ShortcutAskBody {
    prompt: String,
    #[serde(default)]
    task_mode: bool,
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    session_title: Option<String>,
}

async fn post_shortcut_ask(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ShortcutAskBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let prompt = body.prompt.trim();
    if prompt.is_empty() {
        return Err(ApiError::bad_request("prompt cannot be empty", corr));
    }

    let desired_title = body
        .session_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("iPhone Shortcuts");

    let sessions = state
        .app
        .store()
        .list_ai_chat_sessions(actor.actor_id, 40)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;

    let session_id = if let Some(existing) = sessions
        .into_iter()
        .find(|s| s.title.eq_ignore_ascii_case(desired_title))
    {
        existing.id
    } else {
        state
            .app
            .store()
            .create_ai_chat_session(actor.actor_id, desired_title.to_string())
            .await
            .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
            .id
    };

    let turn = state
        .app
        .run_agent_chat_turn(
            &actor,
            &session_id,
            prompt,
            body.profile_id.as_deref(),
            &[],
            body.task_mode,
            &[],
            None,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    let reply = turn.assistant_message.content.clone();
    let spoken_reply = strip_markdown_for_speech(&reply);
    let actions_count = turn.assistant_message.tool_calls.len();

    Ok(Json(json!({
        "ok": true,
        "reply": reply,
        "spoken_reply": spoken_reply,
        "session_id": session_id,
        "actions_count": actions_count,
    })))
}

#[derive(Debug, Deserialize)]
struct ShortcutActionBody {
    action: String,
    #[serde(default)]
    scene_id: Option<String>,
    #[serde(default)]
    resource_id: Option<String>,
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    input: Option<Value>,
    #[serde(default)]
    include_exterior: bool,
}

async fn post_shortcut_action(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ShortcutActionBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let action_key = body.action.trim().to_ascii_lowercase();

    match action_key.as_str() {
        "run_scene" | "scene" => {
            let scene_ref = body
                .scene_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiError::bad_request("scene_id is required", corr.clone()))?;
            let report = state
                .app
                .activate_unified_scene(&actor, scene_ref)
                .await
                .map_err(|e| ApiError::from_domain(e, corr))?;
            let summary = format!(
                "Activated {} ({}/{} actions succeeded).",
                report.scene_name, report.succeeded, report.total_actions
            );
            Ok(Json(json!({
                "ok": report.failed == 0,
                "summary": summary,
                "spoken_reply": format!("Activated {}.", report.scene_name),
                "affected_count": report.succeeded,
            })))
        }
        "all_lights_off" | "lights_off" => {
            let resources = state
                .app
                .list_resources(&actor)
                .await
                .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
            let mut count = 0usize;
            for res in resources {
                if !matches!(res.kind, ResourceKind::Light | ResourceKind::Switch) {
                    continue;
                }
                let lower = res.name.to_ascii_lowercase();
                if !body.include_exterior
                    && (lower.contains("porch")
                        || lower.contains("exterior")
                        || lower.contains("outside")
                        || lower.contains("driveway")
                        || lower.contains("patio")
                        || lower.contains("deck")
                        || lower.contains("yard"))
                {
                    continue;
                }
                let is_on = res
                    .state
                    .get("on")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if !is_on {
                    continue;
                }
                let req = CommandRequest {
                    resource_id: Some(res.id),
                    command_name: "switch.set_state".into(),
                    input: json!({ "on": false }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::default(),
                    deadline_ms: None,
                    confirmation_token: None,
                };
                if state.app.execute_command(&actor, req).await.is_ok() {
                    count += 1;
                }
            }
            let summary = if count == 0 {
                "All indoor lights are already off.".to_string()
            } else {
                format!(
                    "Turned off {count} indoor light{}.",
                    if count == 1 { "" } else { "s" }
                )
            };
            Ok(Json(json!({
                "ok": true,
                "summary": summary,
                "spoken_reply": summary,
                "affected_count": count,
            })))
        }
        "toggle_resource" | "toggle" => {
            let raw_id = body
                .resource_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiError::bad_request("resource_id is required", corr.clone()))?;
            let res_id = raw_id
                .parse::<ResourceId>()
                .map_err(|_| ApiError::bad_request("invalid resource_id", corr.clone()))?;
            let resources = state
                .app
                .list_resources(&actor)
                .await
                .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
            let res = resources
                .into_iter()
                .find(|r| r.id == res_id)
                .ok_or_else(|| ApiError::not_found("resource not found", corr.clone()))?;
            let currently_on = res
                .state
                .get("on")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let next_on = !currently_on;
            let req = CommandRequest {
                resource_id: Some(res_id),
                command_name: "switch.set_state".into(),
                input: json!({ "on": next_on }),
                idempotency_key: None,
                correlation_id: CorrelationId::default(),
                deadline_ms: None,
                confirmation_token: None,
            };
            state
                .app
                .execute_command(&actor, req)
                .await
                .map_err(|e| ApiError::from_domain(e, corr))?;
            let verb = if next_on { "on" } else { "off" };
            let summary = format!("Turned {} {}.", res.name, verb);
            Ok(Json(json!({
                "ok": true,
                "summary": summary,
                "spoken_reply": summary,
                "affected_count": 1,
                "state": next_on,
            })))
        }
        "command" => {
            let raw_id = body
                .resource_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiError::bad_request("resource_id is required", corr.clone()))?;
            let res_id = raw_id
                .parse::<ResourceId>()
                .map_err(|_| ApiError::bad_request("invalid resource_id", corr.clone()))?;
            let cmd = body
                .command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiError::bad_request("command is required", corr.clone()))?;
            let req = CommandRequest {
                resource_id: Some(res_id),
                command_name: cmd.to_string(),
                input: body.input.unwrap_or_else(|| json!({})),
                idempotency_key: None,
                correlation_id: CorrelationId::default(),
                deadline_ms: None,
                confirmation_token: None,
            };
            let exec = state
                .app
                .execute_command(&actor, req)
                .await
                .map_err(|e| ApiError::from_domain(e, corr))?;
            let summary = format!("Executed {cmd} successfully.");
            Ok(Json(json!({
                "ok": true,
                "summary": summary,
                "spoken_reply": summary,
                "execution_id": exec.id,
            })))
        }
        _ => Err(ApiError::bad_request(
            format!(
                "unsupported shortcut action '{action_key}'. Expected run_scene, all_lights_off, toggle_resource, or command."
            ),
            corr,
        )),
    }
}

// ── Hybrid Vector Knowledge Store & Layered System Instruction Inspector ─────

#[derive(Deserialize)]
struct ReindexKnowledgeBody {
    #[serde(default)]
    force: bool,
}

#[derive(Deserialize)]
struct SearchKnowledgeQuery {
    q: String,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    sources: Option<String>,
}

#[derive(Deserialize)]
struct PromptPreviewQuery {
    #[serde(default)]
    q: Option<String>,
}

async fn get_ai_usage(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let snap = state.app.get_ai_usage_snapshot().await;
    Ok(Json(json!(snap)))
}

async fn get_ai_knowledge_stats(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let stats = state
        .app
        .get_vector_knowledge_stats()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(stats)))
}

async fn post_ai_knowledge_reindex(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<ReindexKnowledgeBody>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(sentinel_core::PermissionScope::Control)
        && !actor.has_scope(sentinel_core::PermissionScope::Admin)
    {
        return Err(ApiError::forbidden(
            "Control or Admin scope required to reindex vector knowledge",
            corr,
        ));
    }
    let force = body.map(|Json(b)| b.force).unwrap_or(false);
    let report = state
        .app
        .reindex_vector_knowledge(force)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(report)))
}

async fn get_ai_knowledge_search(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<SearchKnowledgeQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let sources = q
        .sources
        .as_deref()
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty());
    let hits = state
        .app
        .semantic_search_knowledge(
            actor.actor_id,
            &q.q,
            sources,
            None,
            q.limit.unwrap_or(8).clamp(1, 20),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        json!({ "query": q.q, "count": hits.len(), "hits": hits }),
    ))
}

async fn get_ai_knowledge_prompt_preview(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<PromptPreviewQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let preview = state
        .app
        .preview_agent_system_prompt(&actor, q.q.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(preview)))
}

// ── Persisted Pending Actions, Autonomous Triage Briefs & Actor Persona ──────

#[derive(Debug, Deserialize)]
struct PendingActionsQuery {
    session_id: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
}

async fn list_pending_agent_actions_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<PendingActionsQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let actions = state
        .app
        .list_pending_agent_actions(
            &actor,
            q.session_id.as_deref(),
            q.status.as_deref(),
            q.limit.unwrap_or(25),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "actions": actions })))
}

async fn approve_pending_agent_action_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .approve_pending_agent_action(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

async fn deny_pending_agent_action_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    body: Option<Json<sentinel_application::DenyPendingActionRequest>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let reason = body.and_then(|b| b.0.reason);
    let out = state
        .app
        .deny_pending_agent_action(&actor, &id, reason)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
struct TriageBriefsQuery {
    status: Option<String>,
    limit: Option<i64>,
}

async fn list_triage_briefs_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<TriageBriefsQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let briefs = state
        .app
        .list_triage_briefs(&actor, q.status.as_deref(), q.limit.unwrap_or(20))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let open_count = briefs.iter().filter(|b| b.status == "open").count();
    Ok(Json(json!({ "briefs": briefs, "open_count": open_count })))
}

async fn patch_triage_brief_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(req): Json<sentinel_application::UpdateTriageBriefStatusRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .update_triage_brief_status(&actor, &id, &req.status)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if !updated {
        return Err(ApiError::not_found("triage brief not found", corr));
    }
    Ok(Json(json!({ "ok": true, "id": id, "status": req.status })))
}

async fn get_ai_actor_preferences_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<sentinel_application::ActorPersonaResponse>, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.resolve_actor_persona(&actor).await))
}

async fn put_ai_actor_preferences_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<sentinel_application::UpdateActorPersonaRequest>,
) -> Result<Json<sentinel_application::ActorPersonaResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let _ = state
        .app
        .set_actor_persona(&actor, &req.persona)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(state.app.resolve_actor_persona(&actor).await))
}

#[derive(Debug, Deserialize)]
struct RunbookRevisionsQuery {
    slug: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
}

async fn list_runbook_revisions_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<RunbookRevisionsQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let revisions = state
        .app
        .list_runbook_patch_revisions(
            &actor,
            q.slug.as_deref(),
            q.status.as_deref(),
            q.limit.unwrap_or(25),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let pending_review_count = revisions
        .iter()
        .filter(|r| r.status == "applied_unpromoted" || r.status == "quarantined")
        .count();
    Ok(Json(json!({
        "revisions": revisions,
        "pending_review_count": pending_review_count,
    })))
}

async fn promote_runbook_revision_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .promote_runbook_patch_revision(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

async fn rollback_runbook_revision_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .rollback_runbook_patch_revision(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
struct ListTimersQuery {
    include_finished: Option<bool>,
}

async fn list_ai_timers_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<ListTimersQuery>,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let timers = state
        .app
        .list_scheduled_timers_api(q.include_finished.unwrap_or(true))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let active_count = timers
        .iter()
        .filter(|t| t.get("status").and_then(Value::as_str) == Some("scheduled"))
        .count();
    Ok(Json(json!({
        "timers": timers,
        "active_count": active_count,
    })))
}

async fn cancel_ai_timer_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rec = state
        .app
        .cancel_scheduled_timer_by_id(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?
        .ok_or_else(|| ApiError::not_found("timer not found", corr))?;
    Ok(Json(json!({ "ok": true, "timer": rec })))
}

#[derive(Debug, Default, Deserialize)]
struct ExtendTimerBody {
    add_seconds: Option<i32>,
}

async fn extend_ai_timer_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    body: Option<Json<ExtendTimerBody>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let add_secs = body.and_then(|b| b.0.add_seconds).unwrap_or(300);
    let rec = state
        .app
        .extend_scheduled_timer_by_id(&actor, &id, add_secs)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?
        .ok_or_else(|| ApiError::not_found("active timer not found", corr))?;
    Ok(Json(json!({ "ok": true, "timer": rec })))
}

async fn run_ai_timer_now_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rec = state
        .app
        .run_scheduled_timer_now(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?
        .ok_or_else(|| ApiError::not_found("timer not found", corr))?;
    Ok(Json(json!({ "ok": true, "timer": rec })))
}

// ── Household Routines ───────────────────────────────────────────────────────

async fn list_ai_routines_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let routines = state
        .app
        .list_routines_api()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        json!({ "routines": routines, "count": routines.len() }),
    ))
}

async fn save_ai_routine_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let out = state.app.ai_save_routine(&actor, &body).await;
    Ok(Json(out))
}

async fn delete_ai_routine_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .ai_delete_routine(&json!({ "routine_id": id }))
        .await;
    Ok(Json(out))
}

async fn run_ai_routine_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .ai_run_routine(&actor, &json!({ "routine_id": id }))
        .await;
    Ok(Json(out))
}

// ── Chat Deep Search, Pinning & Edit-Re-run Truncation ───────────────────────

#[derive(Debug, Deserialize)]
struct ChatSearchQuery {
    q: Option<String>,
    limit: Option<i64>,
}

async fn get_chat_search_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(query): Query<ChatSearchQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let q = query.q.unwrap_or_default();
    let hits = state
        .app
        .store()
        .search_ai_chat_messages(actor.actor_id, &q, query.limit.unwrap_or(25))
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(json!({ "hits": hits, "count": hits.len() })))
}

async fn get_chat_pinned_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let hits = state
        .app
        .store()
        .list_pinned_ai_chat_messages(actor.actor_id, 50)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(json!({ "hits": hits, "count": hits.len() })))
}

#[derive(Debug, Deserialize)]
struct PinMessageBody {
    pinned: bool,
}

async fn post_pin_chat_message_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<PinMessageBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .store()
        .set_ai_chat_message_pinned(actor.actor_id, &id, body.pinned)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
        .ok_or_else(|| ApiError::not_found("chat message not found", corr))?;
    Ok(Json(json!({ "ok": true, "message": updated })))
}

async fn post_truncate_chat_from_message(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path((session_id, message_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .store()
        .truncate_ai_chat_session_from_message(actor.actor_id, &session_id, &message_id)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
        .ok_or_else(|| ApiError::not_found("chat session or message not found", corr))?;
    Ok(Json(json!({ "ok": true, "deleted_count": deleted })))
}

// ── Scheduled Conversational Briefings ───────────────────────────────────────

async fn get_briefing_schedule_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<ConversationalBriefingConfig>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.get_conversational_briefing_schedule().await))
}

async fn put_briefing_schedule_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(cfg): Json<ConversationalBriefingConfig>,
) -> Result<Json<ConversationalBriefingConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .update_conversational_briefing_schedule(&actor, cfg)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[derive(Debug, Default, Deserialize)]
struct RunBriefingBody {
    slot: Option<String>,
    send_push: Option<bool>,
}

async fn run_briefing_now_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<RunBriefingBody>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let slot = body
        .as_ref()
        .and_then(|b| b.0.slot.as_deref())
        .unwrap_or("morning");
    let send_push = body.as_ref().and_then(|b| b.0.send_push).unwrap_or(false);
    let out = state
        .app
        .run_conversational_briefing_now(&actor, slot, send_push)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

async fn list_ai_routine_suggestions_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let suggestions = state
        .app
        .detect_routine_suggestions(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({
        "suggestions": suggestions,
        "count": suggestions.len(),
    })))
}

async fn post_fork_chat_from_message(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path((session_id, message_id)): Path<(String, String)>,
) -> Result<Json<AiChatSessionRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let forked = state
        .app
        .store()
        .fork_ai_chat_session_from_message(actor.actor_id, &session_id, &message_id)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
        .ok_or_else(|| ApiError::not_found("chat session or message not found", corr))?;
    Ok(Json(forked))
}

async fn post_compact_chat_session(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(session_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let out = state
        .app
        .compact_chat_session_now(&actor, &session_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(out))
}

async fn get_prompt_shortcuts_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let shortcuts = state.app.list_prompt_shortcuts(&actor).await;
    Ok(Json(json!({ "shortcuts": shortcuts })))
}

#[derive(Debug, Deserialize)]
struct SavePromptShortcutsBody {
    shortcuts: Vec<PromptShortcut>,
}

async fn put_prompt_shortcuts_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<SavePromptShortcutsBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_prompt_shortcuts(&actor, body.shortcuts)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "shortcuts": saved })))
}

#[derive(Debug, Deserialize)]
struct SpeakTextBody {
    text: String,
    #[serde(default)]
    voice: Option<String>,
    #[serde(default)]
    profile_id: Option<String>,
}

async fn post_speak_text_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<SpeakTextBody>,
) -> Result<axum::response::Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    match state
        .app
        .synthesize_speech(
            &actor,
            &body.text,
            body.voice.as_deref(),
            body.profile_id.as_deref(),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?
    {
        Some((bytes, mime)) => {
            let mut resp = (StatusCode::OK, bytes).into_response();
            if let Ok(ct) = HeaderValue::from_str(&mime) {
                resp.headers_mut().insert(CONTENT_TYPE, ct);
            }
            resp.headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
            Ok(resp)
        }
        None => Ok(Json(json!({ "fallback": "browser" })).into_response()),
    }
}
