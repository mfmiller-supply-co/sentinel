//! Axum HTTP router for all `/v1/*` REST endpoints, Bearer authentication (`SENTINEL_MEMORY_TOKEN`),
//! and the mounted Streamable HTTP `/mcp` service.

use axum::extract::{Path, Query, Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{any_service, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use subtle::ConstantTimeEq;
use tower_http::trace::TraceLayer;

use crate::MemoryBankEngine;
use crate::mcp::build_streamable_mcp_service;
use crate::types::{
    AssembleRequest, IngestRequest, MemoryBankError, MemoryKind, MemoryListQuery, MemoryStatus,
    PinRequest, ReindexRequest, RestoreRequest, SleepCycleRequest,
};

#[derive(Clone)]
struct ApiState {
    engine: MemoryBankEngine,
}

/// Builds the full Axum [`Router`] for `sentinel-memoryd` including `/v1/*` REST endpoints
/// and Streamable HTTP `/mcp`.
///
/// When `SENTINEL_MEMORY_TOKEN` (`engine.config().auth_token`) is configured and non-empty,
/// every endpoint except `GET /v1/health` requires `Authorization: Bearer <token>` validated
/// using constant-time comparison (`subtle::ConstantTimeEq`).
pub fn build_router(engine: MemoryBankEngine) -> Router {
    let state = ApiState {
        engine: engine.clone(),
    };

    // Instantiate StreamableHttpService ONCE at router build time so LocalSessionManager persists
    // across initialize, tools/list, tools/call, GET SSE, and DELETE session requests.
    let mcp_service = build_streamable_mcp_service(engine);

    let protected_routes = Router::new()
        .route("/v1/assemble", post(post_assemble))
        .route("/v1/ingest", post(post_ingest))
        .route("/v1/memories", get(get_memories))
        .route("/v1/memories/{id}", get(get_memory_by_id))
        .route("/v1/memories/{id}/pin", post(post_pin_memory))
        .route("/v1/memories/{id}/restore", post(post_restore_memory))
        .route("/v1/archive", get(get_archive))
        .route("/v1/graph", get(get_graph))
        .route("/v1/graph/neighborhood/{id}", get(get_graph_neighborhood))
        .route("/v1/maintenance/sleep-cycle", post(post_sleep_cycle))
        .route("/v1/maintenance/runs", get(get_maintenance_runs))
        .route("/v1/reindex", post(post_reindex))
        .route("/mcp", any_service(mcp_service))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_bearer_auth,
        ));

    Router::new()
        .route("/v1/health", get(get_health))
        .merge(protected_routes)
        .with_state(state)
        .layer(TraceLayer::new_for_http())
}

async fn require_bearer_auth(State(state): State<ApiState>, req: Request, next: Next) -> Response {
    let Some(expected) = state
        .engine
        .config()
        .auth_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return next.run(req).await;
    };

    let provided = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(str::trim);

    let authorized = provided.is_some_and(|tok| {
        let a = tok.as_bytes();
        let b = expected.as_bytes();
        a.len() == b.len() && bool::from(a.ct_eq(b))
    });

    if !authorized {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "missing or invalid bearer token" })),
        )
            .into_response();
    }

    next.run(req).await
}

async fn get_health(State(state): State<ApiState>) -> Result<impl IntoResponse, ApiError> {
    let health = state.engine.health().await?;
    Ok(Json(health))
}

async fn post_assemble(
    State(state): State<ApiState>,
    Json(req): Json<AssembleRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let resp = state.engine.assemble(&req).await?;
    Ok(Json(resp))
}

async fn post_ingest(
    State(state): State<ApiState>,
    Json(req): Json<IngestRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let resp = state.engine.ingest(&req).await?;
    Ok(Json(resp))
}

#[derive(Debug, Deserialize)]
struct ListMemoriesParams {
    status: Option<String>,
    kind: Option<String>,
    q: Option<String>,
    scope: Option<String>,
    limit: Option<usize>,
}

async fn get_memories(
    State(state): State<ApiState>,
    Query(params): Query<ListMemoriesParams>,
) -> Result<impl IntoResponse, ApiError> {
    let status = params
        .status
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(str::parse::<MemoryStatus>)
        .transpose()?;
    let kind = params
        .kind
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(str::parse::<MemoryKind>)
        .transpose()?;

    let resp = state
        .engine
        .list_memories(&MemoryListQuery {
            status,
            kind,
            q: params.q,
            scope: params.scope,
            limit: params.limit,
        })
        .await?;
    Ok(Json(resp))
}

#[derive(Debug, Deserialize)]
struct ScopeParam {
    scope: Option<String>,
}

async fn get_memory_by_id(
    State(state): State<ApiState>,
    Path(id): Path<String>,
    Query(params): Query<ScopeParam>,
) -> Result<impl IntoResponse, ApiError> {
    let note = state
        .engine
        .get_memory(&id, params.scope.as_deref())
        .await?;
    Ok(Json(note))
}

async fn post_pin_memory(
    State(state): State<ApiState>,
    Path(id): Path<String>,
    Json(body): Json<PinRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let note = state
        .engine
        .pin_memory(&id, body.pinned, body.caller_scope.as_deref())
        .await?;
    Ok(Json(note))
}

async fn post_restore_memory(
    State(state): State<ApiState>,
    Path(id): Path<String>,
    Json(body): Json<RestoreRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let note = state
        .engine
        .restore_memory(&id, body.pin.unwrap_or(false), body.caller_scope.as_deref())
        .await?;
    Ok(Json(note))
}

async fn get_archive(
    State(state): State<ApiState>,
    Query(params): Query<ScopeParam>,
) -> Result<impl IntoResponse, ApiError> {
    let resp = state.engine.list_archive(params.scope.as_deref()).await?;
    Ok(Json(resp))
}

#[derive(Debug, Deserialize)]
struct GraphParams {
    include_archived: Option<bool>,
    scope: Option<String>,
    limit: Option<usize>,
}

async fn get_graph(
    State(state): State<ApiState>,
    Query(params): Query<GraphParams>,
) -> Result<impl IntoResponse, ApiError> {
    let resp = state
        .engine
        .graph(
            params.include_archived.unwrap_or(false),
            params.scope.as_deref(),
            params.limit.unwrap_or(150),
        )
        .await?;
    Ok(Json(resp))
}

#[derive(Debug, Deserialize)]
struct NeighborhoodParams {
    hops: Option<u8>,
    scope: Option<String>,
}

async fn get_graph_neighborhood(
    State(state): State<ApiState>,
    Path(id): Path<String>,
    Query(params): Query<NeighborhoodParams>,
) -> Result<impl IntoResponse, ApiError> {
    let resp = state
        .engine
        .graph_neighborhood(&id, params.hops.unwrap_or(1), params.scope.as_deref())
        .await?;
    Ok(Json(resp))
}

async fn post_sleep_cycle(
    State(state): State<ApiState>,
    Json(body): Json<SleepCycleRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let report = state.engine.sleep_cycle(&body).await?;
    Ok(Json(report))
}

#[derive(Debug, Deserialize)]
struct RunsParams {
    limit: Option<usize>,
}

async fn get_maintenance_runs(
    State(state): State<ApiState>,
    Query(params): Query<RunsParams>,
) -> Result<impl IntoResponse, ApiError> {
    let resp = state
        .engine
        .maintenance_runs(params.limit.unwrap_or(30))
        .await?;
    Ok(Json(resp))
}

async fn post_reindex(
    State(state): State<ApiState>,
    Json(body): Json<ReindexRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let report = state.engine.reindex(body.force.unwrap_or(false)).await?;
    Ok(Json(report))
}

struct ApiError(MemoryBankError);

impl From<MemoryBankError> for ApiError {
    fn from(value: MemoryBankError) -> Self {
        Self(value)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, msg) = match &self.0 {
            MemoryBankError::InvalidInput(m) | MemoryBankError::InvalidPath(m) => {
                (StatusCode::BAD_REQUEST, m.clone())
            }
            MemoryBankError::NotFound(m) => (StatusCode::NOT_FOUND, m.clone()),
            MemoryBankError::Forbidden(m) => (StatusCode::FORBIDDEN, m.clone()),
            other => (StatusCode::INTERNAL_SERVER_ERROR, other.to_string()),
        };
        (status, Json(json!({ "error": msg }))).into_response()
    }
}
