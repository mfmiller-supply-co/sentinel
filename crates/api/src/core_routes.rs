use std::convert::Infallible;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde_json::{Value, json};
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;

use sentinel_application::hash_session_token;
use sentinel_core::{
    AutomationDefinition, AutomationId, AutomationRun, CommandDescriptor, CommandExecution,
    CommandExecutionId, CommandRequest, CorrelationId, DiscoveredNetworkDevice, DomainEvent,
    DryRunResult, IntegrationDescriptor, IntegrationInstance, IntegrationInstanceId,
    LiveResourceState, Relationship, RuntimeIntrospection, Space,
};
use sentinel_homekit::HomeKitStatus;

use crate::{
    ApiError, ApiErrorEnvelope, ApiState, AuditRecordDto, CreateIntegrationRequest,
    CreateRelationshipRequest, CreateSpaceRequest, EventsQuery, HealthResponse, HomeKitPairingDto,
    HomeKitPublishedDto, LimitQuery, PairHapIntegrationRequest, PairHueIntegrationRequest,
    SESSION_COOKIE, ToggleIntegrationRequest, authenticate, extract_client_ip, extract_cookie, ws,
};

fn current_build_sha() -> Option<String> {
    option_env!("SENTINEL_BUILD_SHA")
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "dev")
        .map(ToOwned::to_owned)
}

fn current_build_time() -> Option<String> {
    option_env!("SENTINEL_BUILD_TIME")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

#[utoipa::path(get, path = "/api/v1/health", responses((status = 200, body = HealthResponse)))]
pub(crate) async fn get_health() -> impl IntoResponse {
    (
        [(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store, no-cache, must-revalidate"),
        )],
        Json(HealthResponse {
            status: "ok".into(),
            version: env!("CARGO_PKG_VERSION").into(),
            build_sha: current_build_sha(),
            build_time: current_build_time(),
            timestamp: Utc::now(),
        }),
    )
}

#[utoipa::path(get, path = "/api/v1/ready", responses((status = 200, body = HealthResponse)))]
pub(crate) async fn get_ready(
    State(state): State<ApiState>,
) -> Result<impl IntoResponse, ApiError> {
    let _ = state
        .app
        .store()
        .database()
        .diagnostics()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "not_ready",
                e.to_string(),
                CorrelationId::new().to_string(),
            )
        })?;
    Ok((
        [(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store, no-cache, must-revalidate"),
        )],
        Json(HealthResponse {
            status: "ready".into(),
            version: env!("CARGO_PKG_VERSION").into(),
            build_sha: current_build_sha(),
            build_time: current_build_time(),
            timestamp: Utc::now(),
        }),
    ))
}

pub(crate) async fn get_openapi(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<utoipa::openapi::OpenApi>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(crate::openapi_spec()))
}

const EMBEDDED_AGENT_SKILL_MD: &str = include_str!("../../../skills/sentinel/SKILL.md");

pub(crate) async fn get_agent_skill_md() -> impl IntoResponse {
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/markdown; charset=utf-8"),
        )],
        EMBEDDED_AGENT_SKILL_MD,
    )
}

#[utoipa::path(get, path = "/api/v1/spaces", responses((status = 200, body = Vec<Space>)))]
pub(crate) async fn list_spaces(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Space>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_spaces(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/spaces", request_body = CreateSpaceRequest, responses((status = 201, body = Space)))]
pub(crate) async fn create_space(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateSpaceRequest>,
) -> Result<(StatusCode, Json<Space>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_space(&actor, req.name, req.kind, req.parent_id, req.description)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(get, path = "/api/v1/relationships", responses((status = 200, body = Vec<Relationship>)))]
pub(crate) async fn list_relationships(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Relationship>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_relationships(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/relationships", request_body = CreateRelationshipRequest, responses((status = 201, body = Relationship)))]
pub(crate) async fn create_relationship(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateRelationshipRequest>,
) -> Result<(StatusCode, Json<Relationship>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_relationship(&actor, req.source_id, req.target_id, req.kind)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(get, path = "/api/v1/integrations/descriptors", responses((status = 200, body = Vec<IntegrationDescriptor>)))]
pub(crate) async fn list_integration_descriptors(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<IntegrationDescriptor>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.list_integration_descriptors()))
}

#[utoipa::path(get, path = "/api/v1/integrations", responses((status = 200, body = Vec<IntegrationInstance>)))]
pub(crate) async fn list_integrations(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<IntegrationInstance>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_integrations(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/integrations", request_body = CreateIntegrationRequest, responses((status = 201, body = IntegrationInstance)))]
pub(crate) async fn create_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateIntegrationRequest>,
) -> Result<(StatusCode, Json<IntegrationInstance>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_integration(&actor, req.provider_key, req.name, req.enabled, req.config)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(post, path = "/api/v1/integrations/{id}/toggle", params(("id" = IntegrationInstanceId, Path)), request_body = ToggleIntegrationRequest, responses((status = 200)))]
pub(crate) async fn toggle_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<IntegrationInstanceId>,
    Json(req): Json<ToggleIntegrationRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .set_integration_enabled(&actor, id, req.enabled)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"id": id, "enabled": req.enabled})))
}

#[utoipa::path(delete, path = "/api/v1/integrations/{id}", params(("id" = IntegrationInstanceId, Path)), responses((status = 204)))]
pub(crate) async fn delete_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<IntegrationInstanceId>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_integration(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get, path = "/api/v1/commands", responses((status = 200, body = Vec<CommandDescriptor>)))]
pub(crate) async fn list_commands(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<CommandDescriptor>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(state.app.list_command_descriptors()))
}

#[utoipa::path(get, path = "/api/v1/commands/executions", responses((status = 200, body = Vec<CommandExecution>)))]
pub(crate) async fn list_command_executions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<LimitQuery>,
) -> Result<Json<Vec<CommandExecution>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_command_executions(&actor, q.limit.unwrap_or(50))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/commands/execute", request_body = CommandRequest, responses((status = 200, body = CommandExecution), (status = 409, body = ApiErrorEnvelope)))]
pub(crate) async fn execute_command(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CommandRequest>,
) -> Result<Json<CommandExecution>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let exec = state
        .app
        .execute_command(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(exec))
}

#[utoipa::path(post, path = "/api/v1/commands/{id}/cancel", params(("id" = CommandExecutionId, Path)), responses((status = 200)))]
pub(crate) async fn cancel_command(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<CommandExecutionId>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cancelled = state
        .app
        .cancel_command(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"execution_id": id, "cancelled": cancelled})))
}

pub(crate) async fn ws_upgrade(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let meta = ws::WsClientMeta {
        client_ip: extract_client_ip(&headers),
        user_agent: headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string),
        session_token_hash: extract_cookie(&headers, SESSION_COOKIE)
            .map(|raw| hash_session_token(&raw)),
    };
    let app = state.app.clone();
    Ok(ws.on_upgrade(move |socket| ws::handle_ws_session(socket, app, actor, meta)))
}

#[utoipa::path(get, path = "/api/v1/runtime/introspection", responses((status = 200, body = RuntimeIntrospection)))]
pub(crate) async fn get_runtime_introspection(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<RuntimeIntrospection>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let info = state
        .app
        .runtime_introspection(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(info))
}

#[utoipa::path(get, path = "/api/v1/runtime/live-state", responses((status = 200, body = Vec<LiveResourceState>)))]
pub(crate) async fn list_live_state(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<LiveResourceState>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_live_states(&actor, &[])
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/runtime/integrations/{id}/restart", params(("id" = IntegrationInstanceId, Path)), responses((status = 200)))]
pub(crate) async fn restart_integration_runtime(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<IntegrationInstanceId>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .restart_integration(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"integration_id": id, "restarted": true})))
}

#[utoipa::path(get, path = "/api/v1/discovery/devices", responses((status = 200, body = Vec<DiscoveredNetworkDevice>)))]
pub(crate) async fn list_discovered_devices(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<DiscoveredNetworkDevice>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let devices = state
        .app
        .list_discovered_devices(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(devices))
}

#[utoipa::path(post, path = "/api/v1/discovery/scan", responses((status = 200, body = Vec<DiscoveredNetworkDevice>)))]
pub(crate) async fn trigger_discovery_scan(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<DiscoveredNetworkDevice>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let devices = state
        .app
        .trigger_discovery_scan(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(devices))
}

#[utoipa::path(post, path = "/api/v1/integrations/hap/pair", request_body = PairHapIntegrationRequest, responses((status = 200, body = IntegrationInstance)))]
pub(crate) async fn pair_hap_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<PairHapIntegrationRequest>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let inst = state
        .app
        .pair_hap_integration(
            &actor,
            req.host,
            req.port,
            req.setup_code,
            req.name,
            req.provider_key,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[utoipa::path(post, path = "/api/v1/integrations/hue/pair", request_body = PairHueIntegrationRequest, responses((status = 200, body = IntegrationInstance)))]
pub(crate) async fn pair_hue_integration(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<PairHueIntegrationRequest>,
) -> Result<Json<IntegrationInstance>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let inst = state
        .app
        .pair_hue_integration(&actor, req.host, req.name)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(inst))
}

#[utoipa::path(get, path = "/api/v1/events", responses((status = 200, body = Vec<DomainEvent>)))]
pub(crate) async fn list_events(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<EventsQuery>,
) -> Result<Json<Vec<DomainEvent>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_events(
            &actor,
            q.resource_id,
            q.correlation_id,
            q.limit.unwrap_or(100),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

pub(crate) async fn stream_events(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Sse<impl futures_util::Stream<Item = Result<SseEvent, Infallible>>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let rx = state.app.events().subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(ev) => {
            let data = serde_json::to_string(&ev).unwrap_or_default();
            Some(Ok(SseEvent::default()
                .id(ev.id.to_string())
                .event(ev.event_type)
                .data(data)))
        }
        Err(_) => None,
    });
    Ok(Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    ))
}

#[utoipa::path(get, path = "/api/v1/audit", responses((status = 200, body = Vec<AuditRecordDto>)))]
pub(crate) async fn list_audit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<LimitQuery>,
) -> Result<Json<Vec<AuditRecordDto>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_audit_records(&actor, q.limit.unwrap_or(100))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        items
            .into_iter()
            .map(|r| AuditRecordDto {
                id: r.id,
                actor_label: r.actor_label,
                transport: r.transport,
                action: r.action,
                target_type: r.target_type,
                target_id: r.target_id,
                outcome: r.outcome,
                correlation_id: r.correlation_id,
                detail: r.detail,
                created_at: r.created_at,
            })
            .collect(),
    ))
}

#[utoipa::path(get, path = "/api/v1/automations", responses((status = 200, body = Vec<AutomationDefinition>)))]
pub(crate) async fn list_automations(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<AutomationDefinition>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_automations(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(post, path = "/api/v1/automations", request_body = AutomationDefinition, responses((status = 200, body = AutomationDefinition)))]
pub(crate) async fn save_automation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(def): Json<AutomationDefinition>,
) -> Result<Json<AutomationDefinition>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .save_automation(&actor, def)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[utoipa::path(post, path = "/api/v1/automations/dry-run", request_body = AutomationDefinition, responses((status = 200, body = DryRunResult)))]
pub(crate) async fn dry_run_automation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(def): Json<AutomationDefinition>,
) -> Result<Json<DryRunResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .dry_run_automation(&actor, &def)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[utoipa::path(delete, path = "/api/v1/automations/{id}", params(("id" = AutomationId, Path)), responses((status = 204)))]
pub(crate) async fn delete_automation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<AutomationId>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_automation(&actor, id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get, path = "/api/v1/automations/runs", responses((status = 200, body = Vec<AutomationRun>)))]
pub(crate) async fn list_automation_runs(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<LimitQuery>,
) -> Result<Json<Vec<AutomationRun>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_automation_runs(&actor, q.limit.unwrap_or(50))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

#[utoipa::path(get, path = "/api/v1/homekit/status", responses((status = 200, body = HomeKitStatus)))]
pub(crate) async fn get_homekit_status(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<HomeKitStatus>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .homekit_status(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(status))
}

#[utoipa::path(get, path = "/api/v1/homekit/pairings", responses((status = 200, body = Vec<HomeKitPairingDto>)))]
pub(crate) async fn list_homekit_pairings(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HomeKitPairingDto>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .homekit_pairings(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        items
            .into_iter()
            .map(|p| HomeKitPairingDto {
                controller_id: p.controller_id,
                permissions: p.permissions,
                paired_at: p.paired_at,
            })
            .collect(),
    ))
}

#[utoipa::path(delete, path = "/api/v1/homekit/pairings/{controller_id}", params(("controller_id" = String, Path)), responses((status = 204)))]
pub(crate) async fn remove_homekit_pairing(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(controller_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .remove_homekit_pairing(&actor, controller_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get, path = "/api/v1/homekit/published", responses((status = 200, body = Vec<HomeKitPublishedDto>)))]
pub(crate) async fn list_homekit_published(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HomeKitPublishedDto>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .homekit_published(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(
        items
            .into_iter()
            .map(|p| HomeKitPublishedDto {
                resource_id: p.resource_id,
                aid: p.aid,
                category: p.category,
                published: p.published,
                created_at: p.created_at,
            })
            .collect(),
    ))
}
