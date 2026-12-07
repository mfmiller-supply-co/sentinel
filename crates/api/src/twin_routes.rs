//! Authenticated HTTP API for Sentinel 3D Digital Twin (`.stwin` runtime bundles).
//!
//! Releases are stored under `{data_dir}/twin/releases/{release_id}/` with an atomic
//! active pointer at `{data_dir}/twin/current.txt`. Compatible with Sentinel Studio's
//! Settings → Test & Push client (`GET /twin/health` + `PUT /twin/releases/{id}/files`).

use std::path::{Component, Path as StdPath, PathBuf};
use std::time::UNIX_EPOCH;

use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::Response;
use axum::routing::{get, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use sentinel_core::PermissionScope;

use crate::{ApiError, ApiState, authenticate};

const MAX_RELEASE_ID_LEN: usize = 128;
const MAX_TWIN_UPLOAD_BYTES: usize = 64 * 1024 * 1024;

pub fn twin_router() -> Router<ApiState> {
    Router::new()
        .route("/twin/health", get(get_twin_health))
        .route("/twin/manifest", get(get_twin_manifest))
        .route("/twin/scene", get(get_twin_scene))
        .route("/twin/service-pages", get(get_twin_service_pages))
        .route("/twin/assets/{*path}", get(get_twin_asset))
}

/// Dedicated upload router for `.stwin` release artifacts (allows payloads up to 64 MiB).
pub fn twin_upload_router() -> Router<ApiState> {
    Router::new()
        .route(
            "/twin/releases/{release_id}/files",
            put(put_twin_release_file),
        )
        .layer(DefaultBodyLimit::max(MAX_TWIN_UPLOAD_BYTES))
}

#[derive(Debug, Serialize)]
struct TwinHealthResponse {
    ok: bool,
    active_release_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PutFileQuery {
    path: String,
    sha256: String,
}

#[derive(Debug, Deserialize)]
struct AssetQuery {
    r: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ReleaseManifestCheck {
    #[serde(default)]
    artifacts: Vec<ReleaseArtifactCheck>,
}

#[derive(Debug, Deserialize)]
struct ReleaseArtifactCheck {
    relative_path: String,
}

fn twin_root_dir(state: &ApiState) -> PathBuf {
    state.app.store().database().data_dir().join("twin")
}

fn validate_release_id(raw: &str) -> Result<&str, &'static str> {
    if raw.is_empty() || raw.len() > MAX_RELEASE_ID_LEN {
        return Err("release_id must be between 1 and 128 characters");
    }
    if !raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("release_id may only contain ASCII letters, digits, '_' and '-'");
    }
    Ok(raw)
}

fn validate_relative_path(raw: &str) -> Result<PathBuf, &'static str> {
    if raw.is_empty() || raw.len() > 512 {
        return Err("path must be between 1 and 512 characters");
    }
    if raw.starts_with('/') || raw.starts_with('\\') || raw.contains('\\') || raw.contains('\0') {
        return Err("path must be a clean forward-slash relative path");
    }
    let mut clean = PathBuf::new();
    let mut component_count = 0usize;
    for comp in StdPath::new(raw).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_str().ok_or("path must be valid UTF-8")?;
                if s.is_empty() || s == "." || s == ".." {
                    return Err("path contains invalid traversal segment");
                }
                clean.push(s);
                component_count += 1;
            }
            _ => return Err("path must not contain parent or root traversal"),
        }
    }
    if component_count == 0 {
        return Err("path must reference a file");
    }
    Ok(clean)
}

fn validate_sha256_hex(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("sha256 must be a 64-character hex digest");
    }
    Ok(trimmed.to_ascii_lowercase())
}

async fn read_active_release_id(twin_root: &StdPath) -> Option<String> {
    let pointer_path = twin_root.join("current.txt");
    let raw = tokio::fs::read_to_string(&pointer_path).await.ok()?;
    let trimmed = raw.trim();
    validate_release_id(trimmed).ok().map(str::to_string)
}

async fn write_file_atomic(target: &StdPath, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let tmp_name = format!(
        ".{}.tmp-{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file"),
        uuid::Uuid::new_v4()
    );
    let tmp_path = target.with_file_name(tmp_name);
    if let Err(err) = tokio::fs::write(&tmp_path, bytes).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(err);
    }
    if let Err(err) = tokio::fs::rename(&tmp_path, target).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(err);
    }
    Ok(())
}

fn rewrite_scene_asset_urls(scene: &mut Value, release_id: &str) {
    let Some(root) = scene.as_object_mut() else {
        return;
    };
    root.insert("release_id".into(), Value::String(release_id.to_string()));

    if let Some(shells) = root.get_mut("room_shells").and_then(Value::as_array_mut) {
        for shell in shells {
            let Some(obj) = shell.as_object_mut() else {
                continue;
            };
            if let Some(raw_url) = obj.get("glb_url").and_then(Value::as_str) {
                let rel = raw_url
                    .trim_start_matches("/api/v1/twin/assets/")
                    .trim_start_matches("/assets/")
                    .trim_start_matches('/');
                if validate_relative_path(rel).is_ok() {
                    obj.insert(
                        "glb_url".into(),
                        Value::String(format!("/api/v1/twin/assets/{rel}?r={release_id}")),
                    );
                }
            }
        }
    }

    if let Some(equipment) = root.get_mut("equipment").and_then(Value::as_array_mut) {
        for entry in equipment {
            let Some(model) = entry.get_mut("model").and_then(Value::as_object_mut) else {
                continue;
            };
            if let Some(rel_raw) = model.get("glb_relative_path").and_then(Value::as_str) {
                let rel = rel_raw.trim_start_matches('/');
                if validate_relative_path(rel).is_ok() {
                    model.insert(
                        "glb_url".into(),
                        Value::String(format!("/api/v1/twin/assets/{rel}?r={release_id}")),
                    );
                }
            }
        }
    }
}

async fn get_twin_health(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<TwinHealthResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Observe) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Observe scope required".into(),
            corr,
        ));
    }
    let root = twin_root_dir(&state);
    let active_release_id = read_active_release_id(&root).await;
    Ok(Json(TwinHealthResponse {
        ok: true,
        active_release_id,
    }))
}

async fn put_twin_release_file(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(release_id): Path<String>,
    Query(q): Query<PutFileQuery>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Admin) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Admin scope required to upload Digital Twin releases".into(),
            corr,
        ));
    }

    let clean_release_id =
        validate_release_id(&release_id).map_err(|m| ApiError::bad_request(m, corr.clone()))?;
    let clean_rel_path =
        validate_relative_path(&q.path).map_err(|m| ApiError::bad_request(m, corr.clone()))?;
    let expected_sha =
        validate_sha256_hex(&q.sha256).map_err(|m| ApiError::bad_request(m, corr.clone()))?;

    let actual_sha = hex::encode(Sha256::digest(&body));
    if actual_sha != expected_sha {
        return Err(ApiError::bad_request(
            format!("SHA-256 mismatch: expected {expected_sha}, got {actual_sha}"),
            corr,
        ));
    }

    let root = twin_root_dir(&state);
    let release_dir = root.join("releases").join(clean_release_id);
    let target_path = release_dir.join(&clean_rel_path);

    let is_manifest = q.path == "release_manifest.json";
    if is_manifest {
        let parsed: ReleaseManifestCheck = serde_json::from_slice(&body).map_err(|e| {
            ApiError::bad_request(format!("Invalid release_manifest.json: {e}"), corr.clone())
        })?;
        for art in &parsed.artifacts {
            let art_rel = validate_relative_path(&art.relative_path).map_err(|m| {
                ApiError::bad_request(
                    format!("Invalid artifact path '{}': {m}", art.relative_path),
                    corr.clone(),
                )
            })?;
            if art.relative_path == "release_manifest.json" {
                continue;
            }
            let art_disk = release_dir.join(&art_rel);
            if !tokio::fs::try_exists(&art_disk).await.unwrap_or(false) {
                return Err(ApiError::bad_request(
                    format!(
                        "Cannot activate release '{clean_release_id}': missing referenced artifact '{}'",
                        art.relative_path
                    ),
                    corr,
                ));
            }
        }
    }

    write_file_atomic(&target_path, &body).await.map_err(|e| {
        ApiError::internal(format!("Failed writing twin artifact: {e}"), corr.clone())
    })?;

    let mut activated = false;
    if is_manifest {
        let pointer_path = root.join("current.txt");
        write_file_atomic(&pointer_path, format!("{clean_release_id}\n").as_bytes())
            .await
            .map_err(|e| {
                ApiError::internal(
                    format!("Failed activating twin release pointer: {e}"),
                    corr.clone(),
                )
            })?;
        activated = true;
    }

    Ok(Json(json!({
        "ok": true,
        "release_id": clean_release_id,
        "path": q.path,
        "size_bytes": body.len(),
        "sha256": actual_sha,
        "activated": activated,
    })))
}

async fn load_active_json(
    state: &ApiState,
    rel_path: &str,
    corr: &str,
) -> Result<(String, Value), ApiError> {
    let root = twin_root_dir(state);
    let Some(release_id) = read_active_release_id(&root).await else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "twin_not_published",
            "No 3D Digital Twin release has been published yet. Push a .stwin bundle from Sentinel Studio.".into(),
            corr.to_string(),
        ));
    };
    let disk_path = root.join("releases").join(&release_id).join(rel_path);
    let bytes = tokio::fs::read(&disk_path).await.map_err(|_| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "twin_artifact_missing",
            format!("Active release '{release_id}' is missing '{rel_path}'"),
            corr.to_string(),
        )
    })?;
    let val: Value = serde_json::from_slice(&bytes).map_err(|e| {
        ApiError::internal(
            format!("Corrupt twin JSON '{rel_path}': {e}"),
            corr.to_string(),
        )
    })?;
    Ok((release_id, val))
}

async fn get_twin_manifest(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Observe) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Observe scope required".into(),
            corr,
        ));
    }
    let (_release_id, manifest) = load_active_json(&state, "release_manifest.json", &corr).await?;
    Ok(Json(manifest))
}

async fn get_twin_scene(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Observe) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Observe scope required".into(),
            corr,
        ));
    }
    let (release_id, mut scene) = load_active_json(&state, "graph/scene.json", &corr).await?;
    rewrite_scene_asset_urls(&mut scene, &release_id);
    Ok(Json(scene))
}

async fn get_twin_service_pages(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Observe) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Observe scope required".into(),
            corr,
        ));
    }
    let (_release_id, pages) = load_active_json(&state, "graph/service_pages.json", &corr).await?;
    Ok(Json(pages))
}

async fn get_twin_asset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(raw_path): Path<String>,
    Query(q): Query<AssetQuery>,
) -> Result<Response, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Observe) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Observe scope required".into(),
            corr,
        ));
    }

    let clean_rel = validate_relative_path(raw_path.trim_start_matches('/'))
        .map_err(|m| ApiError::bad_request(m, corr.clone()))?;

    let root = twin_root_dir(&state);
    let release_id = match q.r.as_deref() {
        Some(requested) => validate_release_id(requested)
            .map_err(|m| ApiError::bad_request(m, corr.clone()))?
            .to_string(),
        None => read_active_release_id(&root).await.ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "twin_not_published",
                "No active 3D Digital Twin release published".into(),
                corr.clone(),
            )
        })?,
    };

    let disk_path = root.join("releases").join(&release_id).join(&clean_rel);
    let meta = tokio::fs::metadata(&disk_path).await.map_err(|_| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "twin_asset_not_found",
            format!("Twin asset not found: {raw_path}"),
            corr.clone(),
        )
    })?;
    if !meta.is_file() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "twin_asset_not_found",
            format!("Twin asset not found: {raw_path}"),
            corr,
        ));
    }

    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = format!("\"{release_id}-{}-{mtime_secs}\"", meta.len());
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|inm| inm.trim() == etag)
    {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            )
            .body(Body::empty())
            .map_err(|e| ApiError::internal(e.to_string(), corr));
    }

    let bytes = tokio::fs::read(&disk_path)
        .await
        .map_err(|e| ApiError::internal(format!("Failed reading twin asset: {e}"), corr.clone()))?;

    let content_type = match disk_path.extension().and_then(|e| e.to_str()) {
        Some("glb") => "model/gltf-binary".to_string(),
        Some("gltf") => "model/gltf+json".to_string(),
        Some("json") => "application/json".to_string(),
        _ => mime_guess::from_path(&disk_path)
            .first_or_octet_stream()
            .essence_str()
            .to_string(),
    };

    let mut builder = Response::builder().status(StatusCode::OK).header(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=31536000, immutable"),
    );
    if let Ok(ct) = HeaderValue::from_str(&content_type) {
        builder = builder.header(header::CONTENT_TYPE, ct);
    }
    if let Ok(et) = HeaderValue::from_str(&etag) {
        builder = builder.header(header::ETAG, et);
    }

    builder
        .body(Body::from(bytes))
        .map_err(|e| ApiError::internal(e.to_string(), corr))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_release_id_and_blocks_traversal() {
        assert!(validate_release_id("stwin_20261207T180805Z_32bb3e").is_ok());
        assert!(validate_release_id("stwin-initial").is_ok());
        assert!(validate_release_id("").is_err());
        assert!(validate_release_id("../escape").is_err());
        assert!(validate_release_id("bad/slash").is_err());
        assert!(validate_release_id("bad.dot").is_err());
    }

    #[test]
    fn validates_relative_paths_and_rejects_escape() {
        assert!(validate_relative_path("release_manifest.json").is_ok());
        assert!(validate_relative_path("rooms/rm_kitchen.glb").is_ok());
        assert!(validate_relative_path("graph/scene.json").is_ok());
        assert!(validate_relative_path("../secret").is_err());
        assert!(validate_relative_path("rooms/../../etc/passwd").is_err());
        assert!(validate_relative_path("/etc/passwd").is_err());
        assert!(validate_relative_path("rooms\\evil.glb").is_err());
        assert!(validate_relative_path("").is_err());
    }

    #[test]
    fn rewrites_scene_glb_urls_with_release_id() {
        let mut scene = json!({
            "room_shells": [
                { "room_id": "rm_kitchen", "glb_url": "/assets/rooms/rm_kitchen.glb" }
            ],
            "equipment": [
                { "model": { "glb_relative_path": "models/hvac.glb" } }
            ]
        });
        rewrite_scene_asset_urls(&mut scene, "rel_01");
        assert_eq!(scene["release_id"], "rel_01");
        assert_eq!(
            scene["room_shells"][0]["glb_url"],
            "/api/v1/twin/assets/rooms/rm_kitchen.glb?r=rel_01"
        );
        assert_eq!(
            scene["equipment"][0]["model"]["glb_url"],
            "/api/v1/twin/assets/models/hvac.glb?r=rel_01"
        );
    }
}
