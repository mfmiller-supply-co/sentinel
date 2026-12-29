use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};
use tower_http::limit::RequestBodyLimitLayer;

use sentinel_application::{
    RunbookListResponse, RunbookPageDetail, RunbookUploadItem, RunbookUploadResponse,
    UpsertRunbookPageRequest,
};

use crate::{ApiError, ApiState, authenticate};

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct ListRunbookQuery {
    q: Option<String>,
    category: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct DeleteRunbookQuery {
    force: Option<bool>,
}

pub(crate) async fn list_runbook_pages_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<ListRunbookQuery>,
) -> Result<Json<RunbookListResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .runbook_list_pages(&actor, q.q.as_deref(), q.category.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

pub(crate) async fn get_runbook_page_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
) -> Result<Json<RunbookPageDetail>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let page = state
        .app
        .runbook_get_page(&actor, &slug)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(page))
}

pub(crate) async fn create_runbook_page_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<UpsertRunbookPageRequest>,
) -> Result<Json<RunbookPageDetail>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let page = state
        .app
        .runbook_upsert_page(&actor, None, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(page))
}

pub(crate) async fn update_runbook_page_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
    Json(req): Json<UpsertRunbookPageRequest>,
) -> Result<Json<RunbookPageDetail>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let page = state
        .app
        .runbook_upsert_page(&actor, Some(&slug), req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(page))
}

pub(crate) async fn delete_runbook_page_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(slug): Path<String>,
    Query(q): Query<DeleteRunbookQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let filename = state
        .app
        .runbook_delete_page(&actor, &slug, q.force.unwrap_or(false))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({
        "deleted": true,
        "slug": slug,
        "filename": filename,
    })))
}

pub(crate) async fn upload_runbook_files_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    mut multipart: Multipart,
) -> Result<Json<RunbookUploadResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;

    let mut overwrite = false;
    let mut staged_files: Vec<(String, Option<String>, Vec<u8>)> = Vec::new();

    while let Some(field) = multipart.next_field().await.map_err(|e| {
        ApiError::from_domain(
            sentinel_core::DomainError::Validation(format!("invalid multipart payload: {e}")),
            corr.clone(),
        )
    })? {
        let field_name = field.name().unwrap_or_default().to_string();
        if field_name == "overwrite" {
            let text = field.text().await.unwrap_or_default();
            overwrite = matches!(
                text.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes"
            );
            continue;
        }
        let Some(filename) = field.file_name().map(str::to_string) else {
            continue;
        };
        let content_type = field.content_type().map(str::to_string);
        let bytes = field
            .bytes()
            .await
            .map_err(|e| {
                ApiError::from_domain(
                    sentinel_core::DomainError::Validation(format!(
                        "failed reading uploaded file '{filename}': {e}"
                    )),
                    corr.clone(),
                )
            })?
            .to_vec();
        staged_files.push((filename, content_type, bytes));
    }

    if staged_files.is_empty() {
        return Err(ApiError::from_domain(
            sentinel_core::DomainError::Validation("no files provided in multipart upload".into()),
            corr,
        ));
    }

    let mut uploaded = Vec::with_capacity(staged_files.len());
    for (filename, content_type, bytes) in staged_files {
        let lower = filename.to_ascii_lowercase();
        if lower.ends_with(".md") {
            let size_bytes = bytes.len();
            let page = state
                .app
                .runbook_upload_markdown(&actor, &filename, bytes, overwrite)
                .await
                .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
            uploaded.push(RunbookUploadItem {
                kind: "page".to_string(),
                filename: page.filename,
                slug: Some(page.slug),
                title: Some(page.title),
                url: None,
                markdown: None,
                size_bytes,
                content_type: "text/markdown; charset=utf-8".to_string(),
            });
        } else {
            let asset = state
                .app
                .runbook_upload_asset(&actor, &filename, bytes, content_type.as_deref())
                .await
                .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
            uploaded.push(RunbookUploadItem {
                kind: "asset".to_string(),
                filename: asset.filename,
                slug: None,
                title: None,
                url: Some(asset.url),
                markdown: Some(asset.markdown),
                size_bytes: asset.size_bytes,
                content_type: asset.content_type,
            });
        }
    }

    Ok(Json(RunbookUploadResponse { uploaded }))
}

pub(crate) async fn get_runbook_asset_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(filename): Path<String>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (bytes, content_type) = state
        .app
        .runbook_read_asset(&actor, &filename)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_str(&content_type)
                .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
        )
        .header(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        )
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, max-age=300"),
        );

    if content_type == "image/svg+xml" {
        builder = builder.header(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
        );
    }

    let resp = builder
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    Ok(resp)
}

pub(crate) fn runbook_router() -> Router<ApiState> {
    let json_routes = Router::new()
        .route(
            "/pages",
            get(list_runbook_pages_api).post(create_runbook_page_api),
        )
        .route(
            "/pages/{slug}",
            get(get_runbook_page_api)
                .put(update_runbook_page_api)
                .delete(delete_runbook_page_api),
        )
        .route("/assets/{filename}", get(get_runbook_asset_api))
        .layer(RequestBodyLimitLayer::new(6 * 1024 * 1024));

    let upload_routes = Router::new()
        .route("/upload", post(upload_runbook_files_api))
        .layer(RequestBodyLimitLayer::new(26 * 1024 * 1024));

    json_routes.merge(upload_routes)
}
