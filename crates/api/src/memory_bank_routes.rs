//! HTTP management & inspection proxy routes for the Living Memory Bank
//! under `/api/v1/ai/memory-bank/*`.

use std::collections::BTreeMap;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method};
use axum::{Json, Router, routing::get, routing::post};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use sentinel_core::{ActorContext, PermissionScope};
use sentinel_memory_bank::{
    ArchivedItemSummary, GraphNode, MaintenanceRunRecord, MemoryEdge, MemoryKind, MemoryListQuery,
    MemoryNote, MemoryNoteSummary, MemoryStatus, NoteLink, ReindexReport, SleepCycleReport,
    SmartPointer, TrustTier,
};

use crate::{ApiError, ApiState, authenticate};

/// Mounts `/ai/memory-bank/*` management routes into `ai_router`.
pub(crate) fn memory_bank_router() -> Router<ApiState> {
    Router::new()
        .route("/ai/memory-bank/health", get(get_memory_bank_health))
        .route("/ai/memory-bank/memories", get(list_memory_bank_memories))
        .route("/ai/memory-bank/memories/{id}", get(get_memory_bank_memory))
        .route(
            "/ai/memory-bank/memories/{id}/pin",
            post(post_pin_memory_bank_memory),
        )
        .route(
            "/ai/memory-bank/memories/{id}/restore",
            post(post_restore_memory_bank_memory),
        )
        .route("/ai/memory-bank/archive", get(list_memory_bank_archive))
        .route("/ai/memory-bank/graph", get(get_memory_bank_graph))
        .route(
            "/ai/memory-bank/graph/neighborhood/{id}",
            get(get_memory_bank_graph_neighborhood),
        )
        .route(
            "/ai/memory-bank/sleep-cycles",
            get(list_memory_bank_sleep_cycles),
        )
        .route(
            "/ai/memory-bank/sleep-cycle",
            post(post_memory_bank_sleep_cycle),
        )
        .route("/ai/memory-bank/reindex", post(post_memory_bank_reindex))
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankHealthDto {
    pub ok: bool,
    pub mode: String,
    pub sidecar_url_configured: bool,
    pub version: String,
    pub vault_dir: String,
    pub fallback_active: bool,
    pub auth_required: bool,
    pub active_count: usize,
    pub pinned_count: usize,
    pub archived_count: usize,
    pub superseded_count: usize,
    pub edge_count: usize,
    pub last_sleep_cycle_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankListResponse {
    pub memories: Vec<MemoryNoteSummary>,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankNoteDetail {
    pub id: String,
    pub rel_path: String,
    pub title: String,
    pub kind: MemoryKind,
    pub status: MemoryStatus,
    pub trust_tier: TrustTier,
    pub salience: f64,
    pub confidence: f64,
    pub access_count: i64,
    pub pinned: bool,
    pub authoritative: bool,
    pub scope: String,
    pub tags: Vec<String>,
    pub entities: Vec<String>,
    pub routes: Vec<String>,
    pub pointer_uri: Option<String>,
    pub superseded_by: Option<String>,
    pub archive_reason: Option<String>,
    pub archived_at: Option<String>,
    pub last_accessed_at: Option<String>,
    pub last_decayed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub links: Vec<NoteLink>,
    pub body: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_pointer: Option<SmartPointer>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankArchiveResponse {
    pub items: Vec<MemoryNoteSummary>,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankGraphResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub center_id: Option<String>,
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<MemoryEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankSleepRunsResponse {
    pub runs: Vec<MaintenanceRunRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankSleepCycleReport {
    pub run_id: String,
    pub run_date: String,
    pub trigger_source: String,
    pub dry_run: bool,
    pub reviewed_count: usize,
    pub strengthened_count: usize,
    pub decayed_count: usize,
    pub archived_count: usize,
    pub edges_reinforced: usize,
    pub digest_rel_path: String,
    pub summary_markdown: String,
    pub archived_items: Vec<ArchivedItemSummary>,
}

impl From<SleepCycleReport> for MemoryBankSleepCycleReport {
    fn from(r: SleepCycleReport) -> Self {
        Self {
            run_id: r.run_id,
            run_date: r.run_date,
            trigger_source: r.trigger_source,
            dry_run: r.dry_run,
            reviewed_count: r.reviewed_count,
            strengthened_count: r.strengthened_count,
            decayed_count: r.decayed_count,
            archived_count: r.archived_count,
            edges_reinforced: r.edges_reinforced,
            digest_rel_path: r.digest_rel_path,
            summary_markdown: r.summary_markdown,
            archived_items: r.archived_items,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MemoryBankReindexReport {
    pub scanned_files: usize,
    pub inserted: usize,
    pub updated: usize,
    pub moved: usize,
    pub pruned: usize,
    pub unchanged: usize,
    pub duration_ms: u64,
}

impl From<ReindexReport> for MemoryBankReindexReport {
    fn from(r: ReindexReport) -> Self {
        Self {
            scanned_files: r.scanned_files,
            inserted: r.inserted,
            updated: r.updated,
            moved: r.moved,
            pruned: r.pruned,
            unchanged: r.unchanged,
            duration_ms: r.duration_ms,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct MemoryBankPinRequest {
    pub pinned: bool,
}

#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
pub struct MemoryBankRestoreRequest {
    #[serde(default)]
    pub pin: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
pub struct MemoryBankSleepCycleRequest {
    #[serde(default)]
    pub dry_run: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
pub struct MemoryBankReindexRequest {
    #[serde(default)]
    pub force: Option<bool>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub(crate) struct ListMemoryBankParams {
    status: Option<String>,
    kind: Option<String>,
    q: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub(crate) struct MemoryBankGraphParams {
    include_archived: Option<bool>,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub(crate) struct MemoryBankNeighborhoodParams {
    hops: Option<u8>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub(crate) struct MemoryBankSleepRunsParams {
    limit: Option<usize>,
}

fn caller_scope_for_actor(actor: &ActorContext) -> Option<String> {
    if actor.scopes.contains(&PermissionScope::Admin) {
        None
    } else {
        Some(format!("actor:{}", actor.actor_id))
    }
}

fn can_mutate_note(actor: &ActorContext, note_scope: &str) -> bool {
    actor.scopes.contains(&PermissionScope::Admin)
        || note_scope == format!("actor:{}", actor.actor_id)
        || (note_scope == "household" && actor.has_scope(PermissionScope::Control))
}

async fn to_note_detail(
    state: &ApiState,
    note: MemoryNote,
    caller_scope: Option<&str>,
) -> MemoryBankNoteDetail {
    let resolved_pointer = if let Some(uri) = note.pointer_uri.as_deref() {
        state
            .app
            .memory_bank()
            .resolve_pointer(uri, caller_scope)
            .await
            .ok()
    } else {
        None
    };

    let extra: BTreeMap<String, serde_json::Value> = note
        .extra
        .into_iter()
        .filter_map(|(k, v)| serde_json::to_value(v).ok().map(|jv| (k, jv)))
        .collect();

    MemoryBankNoteDetail {
        id: note.id,
        rel_path: note.rel_path,
        title: note.title,
        kind: note.kind,
        status: note.status,
        trust_tier: note.trust_tier,
        salience: note.salience,
        confidence: note.confidence,
        access_count: note.access_count,
        pinned: note.pinned,
        authoritative: note.authoritative,
        scope: note.scope,
        tags: note.tags,
        entities: note.entities,
        routes: note.routes,
        pointer_uri: note.pointer_uri,
        superseded_by: note.superseded_by,
        archive_reason: note.archive_reason,
        archived_at: note.archived_at,
        last_accessed_at: note.last_accessed_at,
        last_decayed_at: note.last_decayed_at,
        created_at: note.created_at,
        updated_at: note.updated_at,
        links: note.links,
        body: note.body,
        extra,
        resolved_pointer,
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/ai/memory-bank/health",
    responses((status = 200, body = MemoryBankHealthDto))
)]
pub(crate) async fn get_memory_bank_health(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<MemoryBankHealthDto>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let (h, mode) = state
        .app
        .memory_bank()
        .health()
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(MemoryBankHealthDto {
        ok: h.ok,
        mode,
        sidecar_url_configured: state.app.memory_bank().is_sidecar_configured(),
        version: h.version,
        vault_dir: h.vault_dir,
        fallback_active: h.fallback_active,
        auth_required: h.auth_required,
        active_count: h.active_count,
        pinned_count: h.pinned_count,
        archived_count: h.archived_count,
        superseded_count: h.superseded_count,
        edge_count: h.edge_count,
        last_sleep_cycle_at: h.last_sleep_cycle_at,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/ai/memory-bank/memories",
    params(ListMemoryBankParams),
    responses((status = 200, body = MemoryBankListResponse))
)]
pub(crate) async fn list_memory_bank_memories(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(params): Query<ListMemoryBankParams>,
) -> Result<Json<MemoryBankListResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = params
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::parse::<MemoryStatus>)
        .transpose()
        .map_err(|e| ApiError::bad_request(e.to_string(), corr.clone()))?;
    let kind = params
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::parse::<MemoryKind>)
        .transpose()
        .map_err(|e| ApiError::bad_request(e.to_string(), corr.clone()))?;

    let resp = state
        .app
        .memory_bank()
        .list_memories(&MemoryListQuery {
            status,
            kind,
            q: params.q,
            scope: caller_scope_for_actor(&actor),
            limit: params.limit,
        })
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(MemoryBankListResponse {
        memories: resp.memories,
        total: resp.total,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/ai/memory-bank/memories/{id}",
    params(("id" = String, Path)),
    responses((status = 200, body = MemoryBankNoteDetail))
)]
pub(crate) async fn get_memory_bank_memory(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<MemoryBankNoteDetail>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let scope = caller_scope_for_actor(&actor);
    let note = state
        .app
        .memory_bank()
        .get_memory(&id, scope.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(to_note_detail(&state, note, scope.as_deref()).await))
}

#[utoipa::path(
    post,
    path = "/api/v1/ai/memory-bank/memories/{id}/pin",
    params(("id" = String, Path)),
    request_body = MemoryBankPinRequest,
    responses((status = 200, body = MemoryBankNoteDetail))
)]
pub(crate) async fn post_pin_memory_bank_memory(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<MemoryBankPinRequest>,
) -> Result<Json<MemoryBankNoteDetail>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let scope = caller_scope_for_actor(&actor);
    let existing = state
        .app
        .memory_bank()
        .get_memory(&id, scope.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if !can_mutate_note(&actor, &existing.scope) {
        return Err(ApiError::forbidden(
            "Admin, Control (for household notes), or note owner scope required to pin memory",
            corr,
        ));
    }

    let updated = state
        .app
        .memory_bank()
        .pin_memory(&id, body.pinned, scope.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(
        to_note_detail(&state, updated, scope.as_deref()).await,
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/ai/memory-bank/memories/{id}/restore",
    params(("id" = String, Path)),
    request_body = MemoryBankRestoreRequest,
    responses((status = 200, body = MemoryBankNoteDetail))
)]
pub(crate) async fn post_restore_memory_bank_memory(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    body: Option<Json<MemoryBankRestoreRequest>>,
) -> Result<Json<MemoryBankNoteDetail>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let scope = caller_scope_for_actor(&actor);
    let existing = state
        .app
        .memory_bank()
        .get_memory(&id, scope.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    if !can_mutate_note(&actor, &existing.scope) {
        return Err(ApiError::forbidden(
            "Admin, Control (for household notes), or note owner scope required to restore memory",
            corr,
        ));
    }

    let pin = body.and_then(|Json(b)| b.pin).unwrap_or(false);
    let updated = state
        .app
        .memory_bank()
        .restore_memory(&id, pin, scope.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(
        to_note_detail(&state, updated, scope.as_deref()).await,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/ai/memory-bank/archive",
    responses((status = 200, body = MemoryBankArchiveResponse))
)]
pub(crate) async fn list_memory_bank_archive(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<MemoryBankArchiveResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let scope = caller_scope_for_actor(&actor);
    let resp = state
        .app
        .memory_bank()
        .list_archive(scope.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(MemoryBankArchiveResponse {
        items: resp.items,
        total: resp.total,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/ai/memory-bank/graph",
    params(MemoryBankGraphParams),
    responses((status = 200, body = MemoryBankGraphResponse))
)]
pub(crate) async fn get_memory_bank_graph(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(params): Query<MemoryBankGraphParams>,
) -> Result<Json<MemoryBankGraphResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let scope = caller_scope_for_actor(&actor);
    let resp = state
        .app
        .memory_bank()
        .graph(
            params.include_archived.unwrap_or(false),
            scope.as_deref(),
            params.limit.unwrap_or(150).clamp(1, 500),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(MemoryBankGraphResponse {
        center_id: None,
        nodes: resp.nodes,
        edges: resp.edges,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/ai/memory-bank/graph/neighborhood/{id}",
    params(("id" = String, Path), MemoryBankNeighborhoodParams),
    responses((status = 200, body = MemoryBankGraphResponse))
)]
pub(crate) async fn get_memory_bank_graph_neighborhood(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Query(params): Query<MemoryBankNeighborhoodParams>,
) -> Result<Json<MemoryBankGraphResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let scope = caller_scope_for_actor(&actor);
    let resp = state
        .app
        .memory_bank()
        .graph_neighborhood(&id, params.hops.unwrap_or(1), scope.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(MemoryBankGraphResponse {
        center_id: Some(resp.center_id),
        nodes: resp.nodes,
        edges: resp.edges,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/ai/memory-bank/sleep-cycles",
    params(MemoryBankSleepRunsParams),
    responses((status = 200, body = MemoryBankSleepRunsResponse))
)]
pub(crate) async fn list_memory_bank_sleep_cycles(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(params): Query<MemoryBankSleepRunsParams>,
) -> Result<Json<MemoryBankSleepRunsResponse>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let resp = state
        .app
        .memory_bank()
        .maintenance_runs(params.limit.unwrap_or(30).clamp(1, 100))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(MemoryBankSleepRunsResponse { runs: resp.runs }))
}

#[utoipa::path(
    post,
    path = "/api/v1/ai/memory-bank/sleep-cycle",
    request_body = MemoryBankSleepCycleRequest,
    responses((status = 200, body = MemoryBankSleepCycleReport))
)]
pub(crate) async fn post_memory_bank_sleep_cycle(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<MemoryBankSleepCycleRequest>>,
) -> Result<Json<MemoryBankSleepCycleReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
        return Err(ApiError::forbidden(
            "Control or Admin scope required to run memory bank sleep cycle",
            corr,
        ));
    }
    let dry_run = body.and_then(|Json(b)| b.dry_run).unwrap_or(false);
    let report = state
        .app
        .memory_bank()
        .sleep_cycle(dry_run)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(report.into()))
}

#[utoipa::path(
    post,
    path = "/api/v1/ai/memory-bank/reindex",
    request_body = MemoryBankReindexRequest,
    responses((status = 200, body = MemoryBankReindexReport))
)]
pub(crate) async fn post_memory_bank_reindex(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<MemoryBankReindexRequest>>,
) -> Result<Json<MemoryBankReindexReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
        return Err(ApiError::forbidden(
            "Control or Admin scope required to reindex memory bank",
            corr,
        ));
    }
    let force = body.and_then(|Json(b)| b.force).unwrap_or(false);
    let report = state
        .app
        .memory_bank()
        .reindex(force)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(report.into()))
}
