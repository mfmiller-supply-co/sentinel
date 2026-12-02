//! Authenticated HTTP API and Range-streaming file endpoints for Sentinel House.

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::Response;
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use sentinel_application::{
    CreateHouseCircuitInput, CreateMaintenanceEntryInput, ImportManualUrlInput,
    RecordObservationInput, ResolveAttachmentInput, ResolveQuestionInput, StageImportPreview,
    UpdateHouseAssetInput, UpdateHouseCircuitInput, UpsertHouseRelationshipInput,
    UpsertHouseSpecInput, UpsertMaintenanceTaskInput,
};
use sentinel_core::{
    HouseAsset, HouseAssetDetail, HouseAssetSpecification, HouseAttachment, HouseCircuit,
    HouseDocument, HouseDocumentPageHit, HouseImportRunSummary, HouseMaintenanceEntry,
    HouseMaintenanceTask, HouseObservation, HouseOverview, HouseRelationship, HouseSearchResult,
    HouseVerificationQuestion,
};

use crate::{ApiError, ApiState, authenticate};

pub fn house_router() -> Router<ApiState> {
    Router::new()
        .route("/house/overview", get(get_house_overview))
        .route("/house/search", get(search_house))
        .route("/house/assets", get(list_house_assets))
        .route(
            "/house/assets/{id}",
            get(get_house_asset_detail).patch(update_house_asset),
        )
        .route(
            "/house/assets/{id}/specifications",
            put(upsert_house_asset_spec),
        )
        .route(
            "/house/assets/{id}/observations",
            post(record_house_observation),
        )
        .route(
            "/house/circuits",
            get(list_house_circuits).post(create_house_circuit),
        )
        .route(
            "/house/circuits/{id}",
            patch(update_house_circuit).delete(delete_house_circuit),
        )
        .route(
            "/house/relationships",
            get(list_house_relationships).post(upsert_house_relationship),
        )
        .route(
            "/house/relationships/{id}",
            delete(delete_house_relationship),
        )
        .route("/house/documents", get(list_house_documents))
        .route("/house/documents/search", get(search_house_manual_pages))
        .route("/house/documents/import-url", post(import_house_manual_url))
        .route(
            "/house/manuals/nas-folder",
            put(put_house_manuals_nas_folder),
        )
        .route("/house/manuals/sync-nas", post(post_house_manuals_sync_nas))
        .route(
            "/house/documents/ai-index",
            get(export_house_manuals_ai_index),
        )
        .route("/house/documents/{id}", delete(delete_house_document))
        .route("/house/documents/{id}/pages", get(get_house_document_pages))
        .route(
            "/house/documents/{id}/reindex",
            post(reindex_house_document),
        )
        .route("/house/attachments", get(list_house_attachments))
        .route(
            "/house/attachments/{id}/resolve",
            post(resolve_house_attachment),
        )
        .route(
            "/house/attachments/{id}/content",
            get(stream_house_attachment_content),
        )
        .route(
            "/house/attachments/{id}/download",
            get(download_house_attachment),
        )
        .route(
            "/house/attachments/{id}/thumbnail",
            get(stream_house_attachment_thumbnail),
        )
        .route(
            "/house/maintenance/entries",
            get(list_house_maintenance_entries).post(create_house_maintenance_entry),
        )
        .route(
            "/house/maintenance/tasks",
            get(list_house_maintenance_tasks).post(upsert_house_maintenance_task),
        )
        .route(
            "/house/maintenance/tasks/{id}",
            delete(delete_house_maintenance_task),
        )
        .route(
            "/house/maintenance/tasks/{id}/complete",
            post(complete_house_maintenance_task),
        )
        .route("/house/questions", get(list_house_questions))
        .route(
            "/house/questions/{id}/resolve",
            post(resolve_house_question),
        )
        .route("/house/imports", get(list_house_imports))
        .route("/house/import/stage", post(stage_house_import))
        .route("/house/import/{id}/commit", post(commit_house_import))
        .route("/house/nas/rescan", post(rescan_house_nas))
}

/// Separate router for large ZIP bundle and PDF/photo uploads (bounded at 160 MiB instead of 2 MiB).
pub fn house_upload_router() -> Router<ApiState> {
    Router::new()
        .route("/house/import/bundle", post(upload_house_zip_bundle))
        .route("/house/attachments/upload", post(upload_house_attachment))
        .layer(DefaultBodyLimit::max(160 * 1024 * 1024))
}

async fn get_house_overview(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<HouseOverview>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let ov = state
        .app
        .get_house_overview(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(ov))
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
}

async fn search_house(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<SearchQuery>,
) -> Result<Json<HouseSearchResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .search_house(&actor, q.q.as_deref().unwrap_or(""))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct AssetsQuery {
    #[serde(alias = "system_id")]
    system: Option<String>,
    q: Option<String>,
}

async fn list_house_assets(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<AssetsQuery>,
) -> Result<Json<Vec<HouseAsset>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_house_assets(&actor, q.system, q.q)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

async fn get_house_asset_detail(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<HouseAssetDetail>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let detail = state
        .app
        .get_house_asset_detail(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(detail))
}

async fn update_house_asset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<UpdateHouseAssetInput>,
) -> Result<Json<HouseAsset>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .update_house_asset(&actor, &id, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn upsert_house_asset_spec(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<UpsertHouseSpecInput>,
) -> Result<Json<HouseAssetSpecification>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .upsert_house_asset_spec(&actor, &id, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn record_house_observation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<RecordObservationInput>,
) -> Result<Json<HouseObservation>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .record_house_observation(&actor, &id, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[derive(Deserialize)]
struct CircuitsQuery {
    panel_id: Option<String>,
}

async fn list_house_circuits(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<CircuitsQuery>,
) -> Result<Json<Vec<HouseCircuit>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_house_circuits(&actor, q.panel_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

async fn create_house_circuit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<CreateHouseCircuitInput>,
) -> Result<Json<HouseCircuit>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let created = state
        .app
        .create_house_circuit(&actor, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(created))
}

async fn update_house_circuit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<UpdateHouseCircuitInput>,
) -> Result<Json<HouseCircuit>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .update_house_circuit(&actor, &id, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_house_circuit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .delete_house_circuit(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": deleted, "id": id })))
}

#[derive(Deserialize)]
struct RelationshipsQuery {
    entity_id: Option<String>,
    relationship_type: Option<String>,
}

async fn list_house_relationships(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<RelationshipsQuery>,
) -> Result<Json<Vec<HouseRelationship>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_house_relationships(&actor, q.entity_id, q.relationship_type)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

async fn upsert_house_relationship(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<UpsertHouseRelationshipInput>,
) -> Result<Json<HouseRelationship>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .upsert_house_relationship(&actor, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_house_relationship(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_house_relationship(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_house_documents(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HouseDocument>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let docs = state
        .app
        .list_house_documents(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(docs))
}

#[derive(Deserialize)]
struct DocSearchQuery {
    q: Option<String>,
    document_id: Option<String>,
}

async fn search_house_manual_pages(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<DocSearchQuery>,
) -> Result<Json<Vec<HouseDocumentPageHit>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let hits = state
        .app
        .search_house_manual_pages(&actor, q.q.as_deref().unwrap_or(""), q.document_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(hits))
}

async fn import_house_manual_url(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ImportManualUrlInput>,
) -> Result<Json<HouseDocument>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .import_house_manual_url(&actor, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

#[derive(Deserialize)]
struct DocPagesQuery {
    start_page: Option<i32>,
    end_page: Option<i32>,
}

async fn get_house_document_pages(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Query(q): Query<DocPagesQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .get_house_document_pages(&actor, &id, q.start_page, q.end_page)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn reindex_house_document(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<HouseDocument>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .reindex_house_document(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn delete_house_document(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_house_document(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct NasManualsFolderPayload {
    #[serde(default)]
    manuals_folder_path: Option<String>,
}

async fn put_house_manuals_nas_folder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<NasManualsFolderPayload>,
) -> Result<Json<sentinel_application::NasBackupConfigView>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let view = state
        .app
        .set_nas_manuals_folder(&actor, body.manuals_folder_path)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(view))
}

async fn post_house_manuals_sync_nas(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<NasManualsFolderPayload>>,
) -> Result<Json<sentinel_application::NasManualsSyncResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let override_folder = body.and_then(|Json(p)| p.manuals_folder_path);
    let app = state.app.clone();
    let folder_hint = override_folder.clone().unwrap_or_default();

    // Run in a detached Tokio task so transferring large (40MB+) manuals cannot be
    // cancelled if a mobile browser drops the connection or hits a proxy timeout.
    let handle = tokio::spawn(async move {
        app.sync_house_manuals_with_nas(&actor, override_folder)
            .await
    });

    match tokio::time::timeout(std::time::Duration::from_secs(25), handle).await {
        Ok(Ok(Ok(result))) => Ok(Json(result)),
        Ok(Ok(Err(e))) => Err(ApiError::from_domain(e, corr)),
        Ok(Err(join_err)) => Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "sync_task_failed",
            format!("Manuals sync task panicked: {join_err}"),
            corr,
        )),
        Err(_elapsed) => Ok(Json(sentinel_application::NasManualsSyncResult {
            ok: true,
            folder_path: folder_hint,
            imported_from_nas: 0,
            uploaded_to_nas: 0,
            skipped_existing: 0,
            total_remote_pdfs: 0,
            completed_at: chrono::Utc::now().to_rfc3339(),
            message: "Large manuals sync is continuing in the background — refresh in ~15 seconds to see completed totals.".into(),
        })),
    }
}

#[derive(Deserialize)]
struct AiIndexQuery {
    document_id: Option<String>,
}

async fn export_house_manuals_ai_index(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<AiIndexQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let bundle = state
        .app
        .export_house_manuals_ai_bundle(&actor, q.document_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(bundle))
}

#[derive(Deserialize)]
struct AttachmentsQuery {
    kind: Option<String>,
}

async fn list_house_attachments(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<AttachmentsQuery>,
) -> Result<Json<Vec<HouseAttachment>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_house_attachments(&actor, q.kind)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

async fn resolve_house_attachment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<ResolveAttachmentInput>,
) -> Result<Json<HouseAttachment>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .resolve_house_attachment_choice(&actor, &id, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn stream_house_attachment_content(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (att, path) = state
        .app
        .resolve_house_attachment_file(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    stream_file_response(&path, &att.mime_type, &att.filename, false, &headers, corr).await
}

async fn download_house_attachment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (att, path) = state
        .app
        .resolve_house_attachment_file(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    stream_file_response(&path, &att.mime_type, &att.filename, true, &headers, corr).await
}

async fn stream_house_attachment_thumbnail(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let thumb_path = state
        .app
        .resolve_house_attachment_thumbnail(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    stream_file_response(
        &thumb_path,
        "image/jpeg",
        &format!("{id}.jpg"),
        false,
        &headers,
        corr,
    )
    .await
}

async fn stream_file_response(
    path: &std::path::Path,
    mime_type: &str,
    filename: &str,
    as_attachment: bool,
    req_headers: &HeaderMap,
    corr: String,
) -> Result<Response, ApiError> {
    let mut file = tokio::fs::File::open(path).await.map_err(|e| {
        ApiError::from_domain(
            sentinel_core::DomainError::NotFound(format!("file unavailable: {e}")),
            corr.clone(),
        )
    })?;
    let meta = file.metadata().await.map_err(|e| {
        ApiError::from_domain(
            sentinel_core::DomainError::Internal(format!("stat failed: {e}")),
            corr.clone(),
        )
    })?;
    let total_len = meta.len();

    let safe_fname: String = filename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' '))
        .collect();
    let disposition = if as_attachment {
        format!("attachment; filename=\"{safe_fname}\"")
    } else {
        format!("inline; filename=\"{safe_fname}\"")
    };

    // Parse HTTP Range header for efficient streaming of large PDFs (e.g. 40 MB Trane manual)
    if let Some(range_val) = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok())
        && let Some((start, end)) = parse_byte_range(range_val, total_len)
    {
        let chunk_len = end - start + 1;
        file.seek(std::io::SeekFrom::Start(start))
            .await
            .map_err(|e| {
                ApiError::from_domain(
                    sentinel_core::DomainError::Internal(format!("seek failed: {e}")),
                    corr.clone(),
                )
            })?;
        let limited = file.take(chunk_len);
        let stream = ReaderStream::with_capacity(limited, 64 * 1024);
        let mut resp = Response::new(Body::from_stream(stream));
        *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
        let hdrs = resp.headers_mut();
        if let Ok(v) = HeaderValue::from_str(mime_type) {
            hdrs.insert(header::CONTENT_TYPE, v);
        }
        hdrs.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        if let Ok(v) = HeaderValue::from_str(&chunk_len.to_string()) {
            hdrs.insert(header::CONTENT_LENGTH, v);
        }
        if let Ok(v) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total_len}")) {
            hdrs.insert(header::CONTENT_RANGE, v);
        }
        if let Ok(v) = HeaderValue::from_str(&disposition) {
            hdrs.insert(header::CONTENT_DISPOSITION, v);
        }
        hdrs.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, max-age=3600"),
        );
        return Ok(resp);
    }

    let stream = ReaderStream::with_capacity(file, 64 * 1024);
    let mut resp = Response::new(Body::from_stream(stream));
    let hdrs = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(mime_type) {
        hdrs.insert(header::CONTENT_TYPE, v);
    }
    hdrs.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if let Ok(v) = HeaderValue::from_str(&total_len.to_string()) {
        hdrs.insert(header::CONTENT_LENGTH, v);
    }
    if let Ok(v) = HeaderValue::from_str(&disposition) {
        hdrs.insert(header::CONTENT_DISPOSITION, v);
    }
    hdrs.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    Ok(resp)
}

fn parse_byte_range(header_val: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let spec = header_val.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

#[derive(Deserialize)]
struct MaintQuery {
    asset_id: Option<String>,
}

async fn list_house_maintenance_entries(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<MaintQuery>,
) -> Result<Json<Vec<HouseMaintenanceEntry>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_house_maintenance_entries(&actor, q.asset_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

async fn create_house_maintenance_entry(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<CreateMaintenanceEntryInput>,
) -> Result<Json<HouseMaintenanceEntry>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .create_house_maintenance_entry(&actor, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn list_house_maintenance_tasks(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<MaintQuery>,
) -> Result<Json<Vec<HouseMaintenanceTask>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_house_maintenance_tasks(&actor, q.asset_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

async fn upsert_house_maintenance_task(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<UpsertMaintenanceTaskInput>,
) -> Result<Json<HouseMaintenanceTask>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .upsert_house_maintenance_task(&actor, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_house_maintenance_task(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_house_maintenance_task(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn complete_house_maintenance_task(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    body: Option<Json<sentinel_application::CompleteMaintenanceTaskInput>>,
) -> Result<Json<sentinel_application::CompleteMaintenanceTaskResult>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let input = body.map(|Json(v)| v).unwrap_or_default();
    let res = state
        .app
        .complete_house_maintenance_task(&actor, &id, input)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct QuestionsQuery {
    asset_id: Option<String>,
    system_id: Option<String>,
    status: Option<String>,
}

async fn list_house_questions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<QuestionsQuery>,
) -> Result<Json<Vec<HouseVerificationQuestion>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let items = state
        .app
        .list_house_questions(&actor, q.asset_id, q.system_id, q.status)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(items))
}

async fn resolve_house_question(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<ResolveQuestionInput>,
) -> Result<Json<HouseVerificationQuestion>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .resolve_house_question(&actor, &id, body)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn list_house_imports(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<HouseImportRunSummary>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let _ = actor;
    let runs = state
        .app
        .store()
        .list_house_import_runs()
        .await
        .map_err(|e| {
            ApiError::from_domain(sentinel_core::DomainError::Internal(e.to_string()), corr)
        })?;
    Ok(Json(runs))
}

#[derive(Deserialize)]
struct StageImportBody {
    raw_json: String,
    bundle_filename: Option<String>,
}

async fn stage_house_import(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<StageImportBody>,
) -> Result<Json<StageImportPreview>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let preview = state
        .app
        .stage_house_inventory_json(&actor, &body.raw_json, body.bundle_filename, None)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(preview))
}

async fn commit_house_import(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<HouseImportRunSummary>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let committed = state
        .app
        .commit_house_import(&actor, &id, None)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(committed))
}

async fn upload_house_zip_bundle(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    mut multipart: Multipart,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let mut filename = "sentinel-home-bundle.zip".to_string();
    let mut zip_bytes: Option<Vec<u8>> = None;
    let mut commit_immediately = true;

    while let Some(field) = multipart.next_field().await.map_err(|e| {
        ApiError::from_domain(
            sentinel_core::DomainError::Validation(format!("multipart error: {e}")),
            corr.clone(),
        )
    })? {
        let name = field.name().unwrap_or("").to_string();
        if name == "commit" {
            let text = field.text().await.unwrap_or_default();
            commit_immediately = !matches!(text.trim(), "false" | "0");
        } else if name == "file" || name == "bundle" {
            if let Some(fn_str) = field.file_name() {
                filename = fn_str.to_string();
            }
            let data = field.bytes().await.map_err(|e| {
                ApiError::from_domain(
                    sentinel_core::DomainError::Validation(format!("failed reading bundle: {e}")),
                    corr.clone(),
                )
            })?;
            zip_bytes = Some(data.to_vec());
        }
    }

    let bytes = zip_bytes.ok_or_else(|| {
        ApiError::from_domain(
            sentinel_core::DomainError::Validation(
                "missing 'file' field in multipart upload".into(),
            ),
            corr.clone(),
        )
    })?;

    let result = state
        .app
        .import_house_zip_bundle(&actor, filename, bytes, commit_immediately)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(result))
}

async fn upload_house_attachment(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    mut multipart: Multipart,
) -> Result<Json<HouseAttachment>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let mut filename = "attachment.bin".to_string();
    let mut mime_type = "application/octet-stream".to_string();
    let mut bytes: Option<Vec<u8>> = None;
    let mut asset_id: Option<String> = None;
    let mut role: Option<String> = None;
    let mut title: Option<String> = None;
    let mut description: Option<String> = None;

    while let Some(field) = multipart.next_field().await.map_err(|e| {
        ApiError::from_domain(
            sentinel_core::DomainError::Validation(format!("multipart error: {e}")),
            corr.clone(),
        )
    })? {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "file" => {
                if let Some(fn_str) = field.file_name() {
                    filename = fn_str.to_string();
                }
                if let Some(ct) = field.content_type() {
                    mime_type = ct.to_string();
                }
                let data = field.bytes().await.map_err(|e| {
                    ApiError::from_domain(
                        sentinel_core::DomainError::Validation(format!("read failed: {e}")),
                        corr.clone(),
                    )
                })?;
                bytes = Some(data.to_vec());
            }
            "asset_id" => asset_id = field.text().await.ok().filter(|s| !s.trim().is_empty()),
            "role" => role = field.text().await.ok().filter(|s| !s.trim().is_empty()),
            "title" => title = field.text().await.ok().filter(|s| !s.trim().is_empty()),
            "description" => description = field.text().await.ok().filter(|s| !s.trim().is_empty()),
            _ => {}
        }
    }

    let raw = bytes.ok_or_else(|| {
        ApiError::from_domain(
            sentinel_core::DomainError::Validation(
                "missing 'file' field in multipart upload".into(),
            ),
            corr.clone(),
        )
    })?;
    let saved = state
        .app
        .upload_house_attachment(
            &actor,
            &filename,
            &mime_type,
            raw,
            asset_id,
            role,
            title,
            description,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn rescan_house_nas(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .rescan_house_nas_photos(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[allow(dead_code)]
fn _unused_json_marker() -> Value {
    json!({})
}
