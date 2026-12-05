//! Axum HTTP routes for Sentinel Personal Workspace, Launcher Apps, Workspaces,
//! IDE Themes, Content-Addressed Icon Assets, Native RSS/Atom Feeds, and Portability.

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_core::{
    CustomThemeRecord, FeedSubscription, LauncherApp, SentinelConfigBundle, Workspace,
};

use crate::{ApiError, ApiState, authenticate};

pub fn launcher_router() -> Router<ApiState> {
    Router::new()
        // Applications & Bookmarks
        .route(
            "/launcher/apps",
            get(list_launcher_apps).post(upsert_launcher_app),
        )
        .route("/launcher/apps/reorder", post(reorder_launcher_apps))
        .route("/launcher/apps/{id}", delete(delete_launcher_app))
        .route("/launcher/apps/{id}/launch", post(record_app_launch))
        .route(
            "/launcher/apps/{id}/health",
            get(list_app_health_history).post(check_app_health_now),
        )
        .route("/launcher/suggestions", get(list_discovery_suggestions))
        // Workspaces
        .route("/workspaces", get(list_workspaces).post(upsert_workspace))
        .route(
            "/workspaces/{id}",
            get(get_workspace).delete(delete_workspace),
        )
        // Custom Themes & Winamp-style Full-Layout Skins
        .route("/themes", get(list_custom_themes).post(upsert_custom_theme))
        .route("/themes/{id}", delete(delete_custom_theme))
        .route("/skins", get(list_custom_skins).post(upsert_custom_skin))
        .route("/skins/import-url", post(import_remote_skin_url))
        .route("/skins/{id}", delete(delete_custom_skin))
        // Local Content-Addressed Icon & Asset Pipeline
        .route("/assets/upload", post(upload_asset))
        .route("/assets/fetch", post(fetch_remote_icon))
        .route("/assets/{hash}", get(get_cached_asset))
        // Native RSS / Atom Aggregation
        .route("/feeds", get(list_feeds).post(subscribe_feed))
        .route("/feeds/{id}", delete(delete_feed))
        .route("/feeds/{id}/refresh", post(refresh_feed))
        .route("/feeds/refresh-all", post(refresh_all_feeds))
        .route("/feeds/articles", get(list_feed_articles))
        .route("/feeds/clip", post(clip_url_article))
        .route("/feeds/articles/{id}", post(mark_article_state))
        .route("/feeds/articles/{id}/fetch-full", post(fetch_full_article))
        .route(
            "/feeds/articles/{id}/notes",
            get(get_article_note).put(put_article_note),
        )
        .route("/feeds/mark-all-read", post(mark_all_read))
        .route("/feeds/opml", get(export_opml).post(import_opml))
        // Portability (JSON Bundle + Browser Bookmark HTML)
        .route("/config/export", get(export_config_bundle))
        .route("/config/import", post(import_config_bundle))
        .route("/config/import-bookmarks", post(import_browser_bookmarks))
}

#[derive(Deserialize)]
struct ListAppsQuery {
    #[serde(default)]
    include_archived: bool,
}

async fn list_launcher_apps(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<ListAppsQuery>,
) -> Result<Json<Vec<LauncherApp>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let apps = state
        .app
        .list_launcher_apps(&actor, q.include_archived)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(apps))
}

async fn upsert_launcher_app(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(app): Json<LauncherApp>,
) -> Result<Json<LauncherApp>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .upsert_launcher_app(&actor, app)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_launcher_app(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_launcher_app(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ReorderItem {
    id: String,
    group_name: Option<String>,
    display_order: i32,
}

#[derive(Deserialize)]
struct ReorderRequest {
    items: Vec<ReorderItem>,
}

async fn reorder_launcher_apps(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<ReorderRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let tuples = req
        .items
        .into_iter()
        .map(|i| (i.id, i.group_name, i.display_order))
        .collect();
    state
        .app
        .reorder_launcher_apps(&actor, tuples)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"reordered": true})))
}

async fn record_app_launch(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<LauncherApp>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let updated = state
        .app
        .record_app_launch(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(updated))
}

async fn list_app_health_history(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let points = state
        .app
        .list_app_health_history(&actor, &id, 50)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(points)))
}

async fn check_app_health_now(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .check_app_health_now(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(status)))
}

async fn list_discovery_suggestions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_discovery_suggestions(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(list)))
}

async fn list_workspaces(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Workspace>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_workspaces(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

async fn get_workspace(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Workspace>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let ws = state
        .app
        .get_workspace(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(ws))
}

#[derive(Deserialize)]
struct UpsertWorkspaceBody {
    #[serde(flatten)]
    workspace: Workspace,
    #[serde(default)]
    expected_revision: Option<i64>,
}

async fn upsert_workspace(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<UpsertWorkspaceBody>,
) -> Result<Json<Workspace>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .upsert_workspace(&actor, body.workspace, body.expected_revision)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_workspace(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_workspace(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_custom_themes(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<CustomThemeRecord>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let list = state
        .app
        .list_custom_themes(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(list))
}

async fn upsert_custom_theme(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(theme): Json<CustomThemeRecord>,
) -> Result<Json<CustomThemeRecord>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .upsert_custom_theme(&actor, theme)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_custom_theme(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_custom_theme(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct UploadAssetBody {
    mime_type: String,
    data_base64: String,
}

async fn upload_asset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<UploadAssetBody>,
) -> Result<Json<Value>, ApiError> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;

    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let raw = STANDARD.decode(body.data_base64.trim()).map_err(|e| {
        ApiError::from_domain(
            sentinel_core::DomainError::Validation(format!("invalid base64 payload: {e}")),
            corr.clone(),
        )
    })?;
    let rec = state
        .app
        .upload_asset(&actor, &body.mime_type, raw)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(rec)))
}

#[derive(Deserialize)]
struct FetchRemoteIconBody {
    url: String,
    #[serde(default)]
    allow_local_lan: bool,
}

async fn fetch_remote_icon(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<FetchRemoteIconBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rec = state
        .app
        .fetch_and_cache_remote_icon(&actor, &body.url, body.allow_local_lan)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(rec)))
}

async fn get_cached_asset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(hash): Path<String>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let (mime, bytes) = state
        .app
        .read_cached_asset(&actor, &hash)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".to_string(),
            ),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox".to_string(),
            ),
        ],
        bytes,
    )
        .into_response())
}

async fn list_feeds(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<FeedSubscription>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let feeds = state
        .app
        .list_feeds(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(feeds))
}

#[derive(Deserialize)]
struct SubscribeFeedBody {
    url: String,
    title: Option<String>,
    category: Option<String>,
    collection: Option<String>,
    refresh_interval_secs: Option<i64>,
}

async fn subscribe_feed(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<SubscribeFeedBody>,
) -> Result<Json<FeedSubscription>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let saved = state
        .app
        .subscribe_feed(
            &actor,
            body.url,
            body.title,
            body.category,
            body.collection,
            body.refresh_interval_secs,
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(saved))
}

async fn delete_feed(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .delete_feed(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn refresh_feed(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let inserted = state
        .app
        .refresh_feed_by_id(&id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"feed_id": id, "inserted": inserted})))
}

async fn refresh_all_feeds(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let feeds = state
        .app
        .list_feeds(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let mut join_set = tokio::task::JoinSet::new();
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(6));
    for f in feeds {
        let app = state.app.clone();
        let permit_sem = sem.clone();
        join_set.spawn(async move {
            let _permit = permit_sem.acquire_owned().await.ok()?;
            app.refresh_feed_by_id(&f.id).await.ok()
        });
    }
    let mut total = 0usize;
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some(n)) = res {
            total += n;
        }
    }
    Ok(Json(json!({"inserted": total})))
}

#[derive(Deserialize)]
struct ArticlesQuery {
    feed_id: Option<String>,
    #[serde(default)]
    unread_only: bool,
    #[serde(default)]
    saved_only: bool,
    q: Option<String>,
    limit: Option<i64>,
}

async fn list_feed_articles(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<ArticlesQuery>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let articles = state
        .app
        .list_feed_articles(
            &actor,
            q.feed_id,
            q.unread_only,
            q.saved_only,
            q.q,
            q.limit.unwrap_or(100),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(articles)))
}

#[derive(Deserialize)]
struct MarkArticleBody {
    is_read: Option<bool>,
    is_saved: Option<bool>,
}

async fn mark_article_state(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<MarkArticleBody>,
) -> Result<StatusCode, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    state
        .app
        .mark_article_state(&actor, &id, body.is_read, body.is_saved)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn fetch_full_article(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let article = state
        .app
        .fetch_full_article(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(article)))
}

#[derive(Deserialize)]
struct ClipArticleBody {
    url: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    note: Option<String>,
}

async fn clip_url_article(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ClipArticleBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let article = state
        .app
        .clip_url_to_reading_list(&actor, &body.url, body.title, body.note)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(article)))
}

async fn get_article_note(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rec = state
        .app
        .get_article_note(&actor, &id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(rec)))
}

#[derive(Deserialize)]
struct SaveArticleNoteBody {
    #[serde(default)]
    note: String,
    #[serde(default)]
    highlights: Vec<sentinel_storage::ArticleHighlight>,
}

async fn put_article_note(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    Json(body): Json<SaveArticleNoteBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let rec = state
        .app
        .save_article_note(&actor, &id, body.note, body.highlights)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(rec)))
}

#[derive(Deserialize)]
struct MarkAllReadBody {
    feed_id: Option<String>,
}

async fn mark_all_read(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<MarkAllReadBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let count = state
        .app
        .mark_feed_all_read(&actor, body.feed_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"marked_read": count})))
}

async fn export_opml(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let xml = state
        .app
        .export_opml(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/xml; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"sentinel-feeds.opml\"",
            ),
        ],
        xml,
    )
        .into_response())
}

#[derive(Deserialize)]
struct ImportOpmlBody {
    opml_xml: String,
}

async fn import_opml(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ImportOpmlBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let count = state
        .app
        .import_opml(&actor, &body.opml_xml)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"imported_feeds": count})))
}

async fn export_config_bundle(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<SentinelConfigBundle>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let bundle = state
        .app
        .export_config_bundle(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(bundle))
}

async fn import_config_bundle(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(bundle): Json<SentinelConfigBundle>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .import_config_bundle(&actor, bundle)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct ImportBookmarksBody {
    html: String,
    group_name: Option<String>,
}

async fn import_browser_bookmarks(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ImportBookmarksBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let count = state
        .app
        .import_browser_bookmarks_html(&actor, &body.html, body.group_name)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({"imported_bookmarks": count})))
}

// ── Winamp-Style Full-Layout Community Skins ─────────────────────────────────

const INSTALLED_SKINS_PREF_KEY: &str = "installed_skins";

fn skins_dropin_dir(state: &ApiState) -> Option<std::path::PathBuf> {
    state.backup_dir.parent().map(|p| p.join("skins"))
}

fn validate_skin_payload(raw: &Value) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "Skin bundle must be a JSON object".to_string())?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80)
        .ok_or_else(|| "Skin bundle must include a valid 'id' string".to_string())?;
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Skin 'id' may only contain letters, digits, '-' and '_'".into());
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80)
        .ok_or_else(|| "Skin bundle must include a 'name' string".to_string())?;
    let layout = obj
        .get("layout")
        .and_then(Value::as_object)
        .ok_or_else(|| "Skin bundle must include a 'layout' object".to_string())?;
    let shell = layout
        .get("shell")
        .and_then(Value::as_str)
        .unwrap_or("sidebar");
    if !matches!(
        shell,
        "sidebar" | "sidebar-right" | "topbar" | "dock-bottom" | "compact-strip"
    ) {
        return Err(format!("Unsupported layout.shell '{shell}'"));
    }
    if let Some(css) = obj.get("customCss").and_then(Value::as_str)
        && css.len() > 32 * 1024
    {
        return Err("Skin customCss exceeds 32 KiB limit".into());
    }
    let serialized = serde_json::to_vec(raw).map_err(|e| e.to_string())?;
    if serialized.len() > 128 * 1024 {
        return Err("Skin bundle exceeds 128 KiB limit".into());
    }
    let mut normalized = obj.clone();
    normalized.insert("id".into(), Value::String(id.to_string()));
    normalized.insert("name".into(), Value::String(name.to_string()));
    normalized
        .entry("schema_version")
        .or_insert_with(|| json!(1));
    Ok(Value::Object(normalized))
}

fn load_disk_dropin_skins(state: &ApiState) -> Vec<Value> {
    let Some(dir) = skins_dropin_dir(state) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten().take(64) {
        let path = entry.path();
        if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("json"))
            && let Ok(bytes) = std::fs::read(&path)
            && bytes.len() <= 128 * 1024
            && let Ok(parsed) = serde_json::from_slice::<Value>(&bytes)
            && let Ok(mut valid) = validate_skin_payload(&parsed)
        {
            if let Some(map) = valid.as_object_mut() {
                map.insert("source".into(), Value::String("disk".into()));
            }
            out.push(valid);
        }
    }
    out
}

async fn list_custom_skins(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<Value>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let stored = state
        .app
        .get_preference_or_default(&actor, INSTALLED_SKINS_PREF_KEY)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    let mut by_id: std::collections::BTreeMap<String, Value> = std::collections::BTreeMap::new();
    for skin in load_disk_dropin_skins(&state) {
        if let Some(id) = skin.get("id").and_then(Value::as_str) {
            by_id.insert(id.to_string(), skin);
        }
    }
    if let Some(arr) = stored.as_array() {
        for item in arr {
            if let Ok(mut valid) = validate_skin_payload(item) {
                if let Some(map) = valid.as_object_mut() {
                    map.entry("source")
                        .or_insert_with(|| Value::String("installed".into()));
                }
                if let Some(id) = valid.get("id").and_then(Value::as_str) {
                    by_id.insert(id.to_string(), valid);
                }
            }
        }
    }
    Ok(Json(by_id.into_values().collect()))
}

async fn upsert_custom_skin(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(raw): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let mut skin = validate_skin_payload(&raw)
        .map_err(|msg| ApiError::new(StatusCode::BAD_REQUEST, "invalid_skin", msg, corr.clone()))?;
    if let Some(map) = skin.as_object_mut() {
        map.insert("source".into(), Value::String("installed".into()));
        map.insert(
            "updated_at".into(),
            Value::String(chrono::Utc::now().to_rfc3339()),
        );
    }
    let skin_id = skin
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let existing = state
        .app
        .get_preference_or_default(&actor, INSTALLED_SKINS_PREF_KEY)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    let mut list: Vec<Value> = existing.as_array().cloned().unwrap_or_default();
    list.retain(|item| item.get("id").and_then(Value::as_str) != Some(skin_id.as_str()));
    list.push(skin.clone());

    state
        .app
        .set_preference(&actor, INSTALLED_SKINS_PREF_KEY.into(), Value::Array(list))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(skin))
}

async fn delete_custom_skin(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let existing = state
        .app
        .get_preference_or_default(&actor, INSTALLED_SKINS_PREF_KEY)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
    let mut list: Vec<Value> = existing.as_array().cloned().unwrap_or_default();
    let before = list.len();
    list.retain(|item| item.get("id").and_then(Value::as_str) != Some(id.as_str()));
    state
        .app
        .set_preference(&actor, INSTALLED_SKINS_PREF_KEY.into(), Value::Array(list))
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!({ "deleted": before > 0, "id": id })))
}

#[derive(Deserialize)]
struct ImportSkinUrlBody {
    url: String,
}

async fn import_remote_skin_url(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<ImportSkinUrlBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let fetched = state
        .app
        .fetch_remote_skin_json(&actor, &body.url)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;

    // Supports either a single `.sentinel-skin.json` OR a community registry `{ "skins": [...] }`
    if let Some(items) = fetched.get("skins").and_then(Value::as_array) {
        let mut valid_items = Vec::new();
        for item in items.iter().take(64) {
            if let Ok(v) = validate_skin_payload(item) {
                valid_items.push(v);
            }
        }
        return Ok(Json(json!({
            "kind": "directory",
            "source_url": body.url,
            "skins": valid_items,
        })));
    }

    let valid = validate_skin_payload(&fetched)
        .map_err(|msg| ApiError::new(StatusCode::BAD_REQUEST, "invalid_skin", msg, corr))?;
    Ok(Json(json!({
        "kind": "skin",
        "source_url": body.url,
        "skin": valid,
    })))
}
