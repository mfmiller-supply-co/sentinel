//! Authenticated HTTP API for Sentinel 3D Digital Twin (`.stwin` runtime bundles).
//!
//! Releases are stored under `{data_dir}/twin/releases/{release_id}/` with an atomic
//! active pointer at `{data_dir}/twin/current.txt`. Compatible with Sentinel Studio's
//! Settings → Test & Push client (`GET /twin/health` + `PUT /twin/releases/{id}/files`).

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path as StdPath, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration as StdDuration, Instant, UNIX_EPOCH};

use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use sentinel_core::{DomainEvent, PermissionScope};

use crate::{ApiError, ApiState, authenticate};

const MAX_RELEASE_ID_LEN: usize = 128;
const MAX_TWIN_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
const MAX_LIBRARY_GLB_BYTES: usize = 32 * 1024 * 1024;
const MAX_LIBRARY_THUMB_BYTES: usize = 4 * 1024 * 1024;
const FLIGHTS_CACHE_TTL: StdDuration = StdDuration::from_secs(12);

pub fn twin_router() -> Router<ApiState> {
    Router::new()
        .route("/twin/health", get(get_twin_health))
        .route("/twin/bootstrap", get(get_twin_bootstrap))
        .route("/twin/pack", get(get_twin_pack))
        .route("/twin/manifest", get(get_twin_manifest))
        .route("/twin/scene", get(get_twin_scene))
        .route("/twin/service-pages", get(get_twin_service_pages))
        .route("/twin/walls", get(get_twin_walls))
        .route("/twin/wiring", get(get_twin_wiring))
        .route("/twin/catalog", get(get_twin_catalog))
        .route("/twin/materials", get(get_twin_materials))
        .route("/twin/events", get(get_twin_events))
        .route("/twin/assets/{*path}", get(get_twin_asset))
        .route("/twin/motion-events", get(get_twin_motion_events))
        .route("/twin/flights", get(get_twin_flights))
        .route("/twin/library", get(list_twin_library_assets))
        .route("/twin/library/nas-folder", put(put_twin_library_nas_folder))
        .route("/twin/library/sync-nas", post(post_twin_library_sync_nas))
        .route("/twin/library/{id}", delete(delete_twin_library_asset))
        .route(
            "/twin/library/{id}/model.glb",
            get(get_twin_library_model_glb),
        )
        .route("/twin/library/{id}/thumb", get(get_twin_library_thumb))
}

/// Dedicated upload router for `.stwin` release artifacts & 3D Asset Library GLB uploads (up to 64 MiB).
pub fn twin_upload_router() -> Router<ApiState> {
    Router::new()
        .route(
            "/twin/releases/{release_id}/files",
            put(put_twin_release_file),
        )
        .route("/twin/library/upload", post(upload_twin_library_asset))
        .route(
            "/twin/library/{id}/thumbnail",
            put(put_twin_library_thumbnail),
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
struct PackQuery {
    floors: String,
    r: Option<String>,
}

const SPACK_MAGIC: &[u8; 4] = b"STPK";
const SPACK_VERSION: u32 = 1;
const MAX_PACK_FLOORS: usize = 16;
const MAX_PACK_CACHE_ENTRIES: usize = 16;
const MAX_BOOTSTRAP_CACHE_ENTRIES: usize = 4;

fn bootstrap_cache() -> &'static Mutex<HashMap<String, Bytes>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Bytes>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn pack_cache() -> &'static Mutex<HashMap<String, (usize, Bytes)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (usize, Bytes)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn invalidate_twin_memory_caches() {
    if let Ok(mut guard) = bootstrap_cache().lock() {
        guard.clear();
    }
    if let Ok(mut guard) = pack_cache().lock() {
        guard.clear();
    }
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
        invalidate_twin_memory_caches();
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

async fn read_optional_release_json(release_dir: &StdPath, rel_path: &str) -> Option<Value> {
    let bytes = tokio::fs::read(release_dir.join(rel_path)).await.ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Single-request bootstrap returning manifest, scene, service pages, walls, wiring, catalog,
/// materials, and seasonal events in one Brotli-compressed response (replaces 8 serial/parallel
/// metadata round trips on initial 3D Digital Twin load).
async fn get_twin_bootstrap(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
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
    let root = twin_root_dir(&state);
    let Some(release_id) = read_active_release_id(&root).await else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "twin_not_published",
            "No 3D Digital Twin release has been published yet. Push a .stwin bundle from Sentinel Studio.".into(),
            corr,
        ));
    };

    let etag = format!("\"{release_id}-bootstrap\"");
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
                HeaderValue::from_static("private, no-cache"),
            )
            .body(Body::empty())
            .map_err(|e| ApiError::internal(e.to_string(), corr));
    }

    let cache_key = format!("{}::{release_id}", root.display());
    if let Ok(guard) = bootstrap_cache().lock()
        && let Some(cached) = guard.get(&cache_key)
    {
        return Response::builder()
            .status(StatusCode::OK)
            .header(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            )
            .header(header::ETAG, etag)
            .header(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-cache"),
            )
            .body(Body::from(cached.clone()))
            .map_err(|e| ApiError::internal(e.to_string(), corr));
    }

    let release_dir = root.join("releases").join(&release_id);
    let (
        manifest_bytes,
        scene_bytes,
        service_pages_opt,
        walls_opt,
        wiring_opt,
        catalog_opt,
        materials_opt,
        events_opt,
    ) = tokio::join!(
        tokio::fs::read(release_dir.join("release_manifest.json")),
        tokio::fs::read(release_dir.join("graph/scene.json")),
        read_optional_release_json(&release_dir, "graph/service_pages.json"),
        read_optional_release_json(&release_dir, "graph/walls.json"),
        read_optional_release_json(&release_dir, "graph/wiring.json"),
        read_optional_release_json(&release_dir, "graph/catalog.json"),
        read_optional_release_json(&release_dir, "graph/materials.json"),
        read_optional_release_json(&release_dir, "graph/events.json"),
    );

    let manifest_raw = manifest_bytes.map_err(|_| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "twin_artifact_missing",
            format!("Active release '{release_id}' is missing 'release_manifest.json'"),
            corr.clone(),
        )
    })?;
    let manifest: Value = serde_json::from_slice(&manifest_raw)
        .map_err(|e| ApiError::internal(format!("Corrupt twin manifest: {e}"), corr.clone()))?;

    let scene_raw = scene_bytes.map_err(|_| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "twin_artifact_missing",
            format!("Active release '{release_id}' is missing 'graph/scene.json'"),
            corr.clone(),
        )
    })?;
    let mut scene: Value = serde_json::from_slice(&scene_raw)
        .map_err(|e| ApiError::internal(format!("Corrupt twin scene: {e}"), corr.clone()))?;
    rewrite_scene_asset_urls(&mut scene, &release_id);

    let service_pages = service_pages_opt.unwrap_or_else(|| json!({}));

    let walls = match walls_opt {
        Some(mut val) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("release_id".into(), Value::String(release_id.clone()));
                obj.insert("present".into(), Value::Bool(true));
            }
            val
        }
        None => json!({ "present": false, "walls": [] }),
    };

    let wiring = match wiring_opt {
        Some(mut val) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("release_id".into(), Value::String(release_id.clone()));
                obj.insert("present".into(), Value::Bool(true));
            }
            val
        }
        None => json!({ "present": false, "wires": [] }),
    };

    let catalog = match catalog_opt {
        Some(mut val) => {
            rewrite_catalog_asset_urls(&mut val, &release_id);
            val
        }
        None => json!({ "present": false, "items": [] }),
    };

    let materials = match materials_opt {
        Some(mut val) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("release_id".into(), Value::String(release_id.clone()));
                obj.insert("present".into(), Value::Bool(true));
            }
            val
        }
        None => json!({
            "present": false,
            "materials": {},
            "room_surfaces": [],
            "horizontal_barriers": [],
            "rf_emitters": [],
            "lighting_fixtures": []
        }),
    };

    let events = match events_opt {
        Some(mut val) => {
            rewrite_events_asset_urls(&mut val, &release_id);
            val
        }
        None => json!({ "present": false, "events": [] }),
    };

    let payload = json!({
        "release_id": release_id,
        "manifest": manifest,
        "scene": scene,
        "service_pages": service_pages,
        "walls": walls,
        "wiring": wiring,
        "catalog": catalog,
        "materials": materials,
        "events": events,
    });
    let serialized = Bytes::from(serde_json::to_vec(&payload).map_err(|e| {
        ApiError::internal(
            format!("Failed serializing twin bootstrap: {e}"),
            corr.clone(),
        )
    })?);

    if let Ok(mut guard) = bootstrap_cache().lock() {
        if guard.len() >= MAX_BOOTSTRAP_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(cache_key, serialized.clone());
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )
        .header(header::ETAG, etag)
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-cache"),
        )
        .body(Body::from(serialized))
        .map_err(|e| ApiError::internal(e.to_string(), corr))
}

fn collect_floor_glb_paths(scene: &Value, requested_floors: &HashSet<String>) -> Vec<String> {
    let mut room_floor: HashMap<&str, &str> = HashMap::new();
    if let Some(rooms) = scene.get("rooms").and_then(Value::as_array) {
        for r in rooms {
            if let Some(id) = r.get("id").and_then(Value::as_str) {
                let fl = r
                    .get("parent_id")
                    .or_else(|| r.get("floor_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("fl_main");
                room_floor.insert(id, fl);
            }
        }
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut ordered: Vec<String> = Vec::new();

    // 1. Structural room shells first so the client can render the house & yard immediately
    if let Some(shells) = scene.get("room_shells").and_then(Value::as_array) {
        for shell in shells {
            let room_id = shell.get("room_id").and_then(Value::as_str).unwrap_or("");
            let floor_id = shell
                .get("floor_id")
                .and_then(Value::as_str)
                .or_else(|| room_floor.get(room_id).copied())
                .unwrap_or("fl_main");
            if !requested_floors.contains(floor_id) {
                continue;
            }
            if let Some(raw) = shell.get("glb_url").and_then(Value::as_str) {
                let rel = raw
                    .split('?')
                    .next()
                    .unwrap_or(raw)
                    .trim_start_matches("/api/v1/twin/assets/")
                    .trim_start_matches("/assets/")
                    .trim_start_matches('/');
                if validate_relative_path(rel).is_ok() && seen.insert(rel.to_string()) {
                    ordered.push(rel.to_string());
                }
            }
        }
    }

    // 2. Equipment & landscape props second
    if let Some(equipment) = scene.get("equipment").and_then(Value::as_array) {
        for entry in equipment {
            let room_id = entry
                .get("asset")
                .and_then(|a| a.get("room_id"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let floor_id = room_floor.get(room_id).copied().unwrap_or("fl_main");
            if !requested_floors.contains(floor_id) {
                continue;
            }
            let raw_opt = entry.get("model").and_then(|m| {
                m.get("glb_relative_path")
                    .or_else(|| m.get("glb_url"))
                    .and_then(Value::as_str)
            });
            if let Some(raw) = raw_opt {
                let rel = raw
                    .split('?')
                    .next()
                    .unwrap_or(raw)
                    .trim_start_matches("/api/v1/twin/assets/")
                    .trim_start_matches("/assets/")
                    .trim_start_matches('/');
                if validate_relative_path(rel).is_ok() && seen.insert(rel.to_string()) {
                    ordered.push(rel.to_string());
                }
            }
        }
    }

    ordered
}

fn encode_spack_v1(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let total_bytes: usize = 12
        + entries
            .iter()
            .map(|(p, b)| 2 + p.len() + 4 + b.len())
            .sum::<usize>();
    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(SPACK_MAGIC);
    out.extend_from_slice(&SPACK_VERSION.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u32).to_le_bytes());
    for (rel_path, bytes) in entries {
        let path_bytes = rel_path.as_bytes();
        let path_len = u16::try_from(path_bytes.len()).unwrap_or(u16::MAX);
        out.extend_from_slice(&path_len.to_le_bytes());
        out.extend_from_slice(&path_bytes[..usize::from(path_len)]);
        let body_len = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        out.extend_from_slice(&body_len.to_le_bytes());
        out.extend_from_slice(&bytes[..body_len as usize]);
    }
    out
}

/// Binary floor pack endpoint (`STPK` v1): bundles every GLB belonging to the requested floor(s)
/// into a single immutable, shared-dictionary Brotli-compressed binary response so the browser
/// fetches 1 request instead of 30–100+ individual GLB requests.
async fn get_twin_pack(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<PackQuery>,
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

    let mut floor_list: Vec<String> = Vec::new();
    let mut floor_set: HashSet<String> = HashSet::new();
    for raw in q.floors.split(',') {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        validate_release_id(trimmed).map_err(|_| {
            ApiError::bad_request(format!("Invalid floor id '{trimmed}'"), corr.clone())
        })?;
        if floor_set.insert(trimmed.to_string()) {
            floor_list.push(trimmed.to_string());
        }
    }
    if floor_list.is_empty() || floor_list.len() > MAX_PACK_FLOORS {
        return Err(ApiError::bad_request(
            "floors query must specify between 1 and 16 floor IDs",
            corr,
        ));
    }
    floor_list.sort();
    let floors_key = floor_list.join(",");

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

    let etag = format!("\"{release_id}-pack-{floors_key}\"");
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

    let cache_key = format!("{}::{release_id}::{floors_key}", root.display());
    if let Ok(guard) = pack_cache().lock()
        && let Some((count, cached)) = guard.get(&cache_key)
    {
        return Response::builder()
            .status(StatusCode::OK)
            .header(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/vnd.sentinel.twin-pack"),
            )
            .header(header::ETAG, etag)
            .header(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            )
            .header("x-twin-pack-entries", count.to_string())
            .body(Body::from(cached.clone()))
            .map_err(|e| ApiError::internal(e.to_string(), corr));
    }

    let release_dir = root.join("releases").join(&release_id);
    let scene_bytes = tokio::fs::read(release_dir.join("graph/scene.json"))
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "twin_artifact_missing",
                format!("Release '{release_id}' is missing 'graph/scene.json'"),
                corr.clone(),
            )
        })?;
    let scene: Value = serde_json::from_slice(&scene_bytes)
        .map_err(|e| ApiError::internal(format!("Corrupt twin scene.json: {e}"), corr.clone()))?;

    let rel_paths = collect_floor_glb_paths(&scene, &floor_set);
    let mut entries: Vec<(String, Vec<u8>)> = Vec::with_capacity(rel_paths.len());
    for rel in rel_paths {
        if let Ok(clean_rel) = validate_relative_path(&rel)
            && let Ok(bytes) = tokio::fs::read(release_dir.join(&clean_rel)).await
        {
            entries.push((rel, bytes));
        }
    }

    let entry_count = entries.len();
    let packed = Bytes::from(encode_spack_v1(&entries));
    if let Ok(mut guard) = pack_cache().lock() {
        if guard.len() >= MAX_PACK_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(cache_key, (entry_count, packed.clone()));
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/vnd.sentinel.twin-pack"),
        )
        .header(header::ETAG, etag)
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        )
        .header("x-twin-pack-entries", entry_count.to_string())
        .body(Body::from(packed))
        .map_err(|e| ApiError::internal(e.to_string(), corr))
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

async fn load_optional_active_json(
    state: &ApiState,
    rel_path: &str,
    corr: &str,
) -> Result<Option<(String, Value)>, ApiError> {
    let root = twin_root_dir(state);
    let Some(release_id) = read_active_release_id(&root).await else {
        return Ok(None);
    };
    let disk_path = root.join("releases").join(&release_id).join(rel_path);
    let bytes = match tokio::fs::read(&disk_path).await {
        Ok(b) => b,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(ApiError::internal(
                format!("Failed reading twin JSON '{rel_path}': {err}"),
                corr.to_string(),
            ));
        }
    };
    let val: Value = serde_json::from_slice(&bytes).map_err(|e| {
        ApiError::internal(
            format!("Corrupt twin JSON '{rel_path}': {e}"),
            corr.to_string(),
        )
    })?;
    Ok(Some((release_id, val)))
}

fn rewrite_catalog_asset_urls(catalog: &mut Value, release_id: &str) {
    let Some(root) = catalog.as_object_mut() else {
        return;
    };
    root.insert("release_id".into(), Value::String(release_id.to_string()));
    root.insert("present".into(), Value::Bool(true));

    let key = if root.contains_key("items") {
        "items"
    } else {
        "prefabs"
    };
    let Some(entries) = root.get_mut(key).and_then(Value::as_array_mut) else {
        return;
    };
    for item in entries {
        let Some(obj) = item.as_object_mut() else {
            continue;
        };
        if let Some(rel_raw) = obj
            .get("glb_relative_path")
            .or_else(|| obj.get("glb_path"))
            .and_then(Value::as_str)
        {
            let rel = rel_raw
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

async fn get_twin_walls(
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
    match load_optional_active_json(&state, "graph/walls.json", &corr).await? {
        Some((release_id, mut val)) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("release_id".into(), Value::String(release_id));
                obj.insert("present".into(), Value::Bool(true));
            }
            Ok(Json(val))
        }
        None => Ok(Json(json!({ "present": false, "walls": [] }))),
    }
}

async fn get_twin_wiring(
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
    match load_optional_active_json(&state, "graph/wiring.json", &corr).await? {
        Some((release_id, mut val)) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("release_id".into(), Value::String(release_id));
                obj.insert("present".into(), Value::Bool(true));
            }
            Ok(Json(val))
        }
        None => Ok(Json(json!({ "present": false, "wires": [] }))),
    }
}

async fn get_twin_catalog(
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
    match load_optional_active_json(&state, "graph/catalog.json", &corr).await? {
        Some((release_id, mut val)) => {
            rewrite_catalog_asset_urls(&mut val, &release_id);
            Ok(Json(val))
        }
        None => Ok(Json(json!({ "present": false, "items": [] }))),
    }
}

fn rewrite_events_asset_urls(events_doc: &mut Value, release_id: &str) {
    let Some(root) = events_doc.as_object_mut() else {
        return;
    };
    root.insert("release_id".into(), Value::String(release_id.to_string()));
    root.insert("present".into(), Value::Bool(true));

    let Some(events) = root.get_mut("events").and_then(Value::as_array_mut) else {
        return;
    };
    for ev in events {
        let Some(actors) = ev.get_mut("actors").and_then(Value::as_array_mut) else {
            continue;
        };
        for actor in actors {
            let Some(obj) = actor.as_object_mut() else {
                continue;
            };
            if let Some(rel_raw) = obj
                .get("glb_relative_path")
                .or_else(|| obj.get("glb_path"))
                .and_then(Value::as_str)
            {
                let rel = rel_raw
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
}

async fn get_twin_materials(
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
    match load_optional_active_json(&state, "graph/materials.json", &corr).await? {
        Some((release_id, mut val)) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("release_id".into(), Value::String(release_id));
                obj.insert("present".into(), Value::Bool(true));
            }
            Ok(Json(val))
        }
        None => Ok(Json(json!({
            "present": false,
            "materials": {},
            "room_surfaces": [],
            "horizontal_barriers": [],
            "rf_emitters": [],
            "lighting_fixtures": []
        }))),
    }
}

async fn get_twin_events(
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
    match load_optional_active_json(&state, "graph/events.json", &corr).await? {
        Some((release_id, mut val)) => {
            rewrite_events_asset_urls(&mut val, &release_id);
            Ok(Json(val))
        }
        None => Ok(Json(json!({ "present": false, "events": [] }))),
    }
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

#[derive(Debug, Deserialize)]
struct TwinMotionEventsQuery {
    hours: Option<i64>,
    limit: Option<usize>,
}

/// Lossless camera motion & smart-detection history for 3D House Replay (not crowded out by
/// high-volume light/climate/network events).
async fn get_twin_motion_events(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(query): Query<TwinMotionEventsQuery>,
) -> Result<Json<Vec<DomainEvent>>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;

    let hours = query.hours.unwrap_or(24).clamp(1, 72);
    let limit = query.limit.unwrap_or(800).clamp(1, 1_000);
    let since = Utc::now() - ChronoDuration::hours(hours);
    let per_type_limit = (limit as i64).min(600);
    let store = state.app.store();

    let mut merged = Vec::with_capacity(limit.min(512));
    let mut seen_ids = HashSet::new();
    for ev_type in ["smart.detected", "doorbell.ring", "motion.detected"] {
        let rows = store
            .list_events_by_type_since(ev_type, since, per_type_limit)
            .await
            .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;
        for ev in rows {
            if seen_ids.insert(ev.id) {
                merged.push(ev);
            }
        }
    }

    merged.sort_by_key(|a| std::cmp::Reverse(a.timestamp));
    merged.truncate(limit);
    Ok(Json(merged))
}

#[derive(Debug, Deserialize)]
struct TwinFlightsQuery {
    lat: Option<f64>,
    lon: Option<f64>,
    radius_nm: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TwinFlight {
    pub hex: String,
    pub callsign: String,
    pub registration: Option<String>,
    pub aircraft_type: Option<String>,
    pub lat: f64,
    pub lon: f64,
    pub alt_ft: i32,
    pub ground_speed_kt: f64,
    pub track_deg: f64,
    pub vertical_rate_fpm: i32,
    pub distance_nm: f64,
    pub bearing_deg: f64,
}

#[derive(Debug, Clone, Serialize)]
struct TwinFlightsResponse {
    source: &'static str,
    fetched_at_ms: i64,
    flights: Vec<TwinFlight>,
}

struct CachedFlightsEntry {
    fetched_at: Instant,
    response: TwinFlightsResponse,
}

fn flights_cache() -> &'static Mutex<HashMap<String, CachedFlightsEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CachedFlightsEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn flights_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(StdDuration::from_secs(6))
            .user_agent("Sentinel-Home-Control/1.0")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn haversine_nm_and_bearing(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> (f64, f64) {
    let r_nm = 3440.065;
    let phi1 = lat1.to_radians();
    let phi2 = lat2.to_radians();
    let dphi = (lat2 - lat1).to_radians();
    let dlam = (lon2 - lon1).to_radians();

    let a = (dphi / 2.0).sin().powi(2) + phi1.cos() * phi2.cos() * (dlam / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().atan2((1.0 - a).max(0.0).sqrt());
    let dist_nm = r_nm * c;

    let y = dlam.sin() * phi2.cos();
    let x = phi1.cos() * phi2.sin() - phi1.sin() * phi2.cos() * dlam.cos();
    let bearing = (y.atan2(x).to_degrees() + 360.0) % 360.0;
    (dist_nm, bearing)
}

fn parse_adsb_flights(
    body: &Value,
    home_lat: f64,
    home_lon: f64,
    radius_nm: f64,
) -> Vec<TwinFlight> {
    let Some(list) = body.get("ac").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for ac in list {
        let Some(hex) = ac.get("hex").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if hex.is_empty() {
            continue;
        }
        let (Some(lat), Some(lon)) = (
            ac.get("lat").and_then(Value::as_f64),
            ac.get("lon").and_then(Value::as_f64),
        ) else {
            continue;
        };
        if !lat.is_finite() || !lon.is_finite() {
            continue;
        }

        // Skip ground traffic; keep airborne aircraft with usable altitude
        let alt_val = ac.get("alt_baro").or_else(|| ac.get("alt_geom"));
        if alt_val.and_then(Value::as_str) == Some("ground") {
            continue;
        }
        let alt_ft = alt_val
            .and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|n| n as f64)))
            .unwrap_or(0.0)
            .round() as i32;
        if alt_ft < 150 {
            continue;
        }

        let (distance_nm, bearing_deg) = haversine_nm_and_bearing(home_lat, home_lon, lat, lon);
        if distance_nm > radius_nm * 1.15 {
            continue;
        }

        let callsign = ac
            .get("flight")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| hex.to_uppercase());
        let registration = ac
            .get("r")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let aircraft_type = ac
            .get("t")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let ground_speed_kt = ac.get("gs").and_then(Value::as_f64).unwrap_or(0.0);
        let track_deg = ac.get("track").and_then(Value::as_f64).unwrap_or(0.0);
        let vertical_rate_fpm = ac
            .get("baro_rate")
            .or_else(|| ac.get("geom_rate"))
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .round() as i32;

        out.push(TwinFlight {
            hex: hex.to_string(),
            callsign,
            registration,
            aircraft_type,
            lat,
            lon,
            alt_ft,
            ground_speed_kt,
            track_deg,
            vertical_rate_fpm,
            distance_nm: (distance_nm * 100.0).round() / 100.0,
            bearing_deg: (bearing_deg * 10.0).round() / 10.0,
        });
    }

    out.sort_by(|a, b| a.distance_nm.total_cmp(&b.distance_nm));
    out.truncate(24);
    out
}

/// Live nearby ADS-B aircraft feed for the 3D House sky airspace overlay (cached 12s per location).
async fn get_twin_flights(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(query): Query<TwinFlightsQuery>,
) -> Result<Json<TwinFlightsResponse>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;

    let (lat, lon) = match (query.lat, query.lon) {
        (Some(la), Some(lo))
            if la.is_finite()
                && lo.is_finite()
                && (-90.0..=90.0).contains(&la)
                && (-180.0..=180.0).contains(&lo)
                && !(la.abs() < 0.001 && lo.abs() < 0.001) =>
        {
            (la, lo)
        }
        _ => {
            let pref = state
                .app
                .store()
                .get_preference("home_location")
                .await
                .ok()
                .flatten();
            let parsed = pref.as_ref().and_then(|v| {
                let la = v.get("latitude").and_then(Value::as_f64)?;
                let lo = v.get("longitude").and_then(Value::as_f64)?;
                if (-90.0..=90.0).contains(&la)
                    && (-180.0..=180.0).contains(&lo)
                    && !(la.abs() < 0.001 && lo.abs() < 0.001)
                {
                    Some((la, lo))
                } else {
                    None
                }
            });
            match parsed {
                Some(coords) => coords,
                None => {
                    return Ok(Json(TwinFlightsResponse {
                        source: "unconfigured",
                        fetched_at_ms: Utc::now().timestamp_millis(),
                        flights: Vec::new(),
                    }));
                }
            }
        }
    };

    let radius_nm = query.radius_nm.unwrap_or(18.0).clamp(5.0, 40.0);
    let cache_key = format!("{lat:.2}:{lon:.2}:{}", radius_nm.round() as i32);
    if let Ok(guard) = flights_cache().lock()
        && let Some(entry) = guard.get(&cache_key)
        && entry.fetched_at.elapsed() < FLIGHTS_CACHE_TTL
    {
        return Ok(Json(entry.response.clone()));
    }

    let url = format!(
        "https://api.adsb.lol/v2/lat/{lat:.4}/lon/{lon:.4}/dist/{}",
        radius_nm.round() as i32
    );
    let fetched_at_ms = Utc::now().timestamp_millis();
    let flights = match flights_http_client().get(&url).send().await {
        Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
            Ok(body) => parse_adsb_flights(&body, lat, lon, radius_nm),
            Err(_) => Vec::new(),
        },
        _ => Vec::new(),
    };

    let response = TwinFlightsResponse {
        source: "adsb.lol",
        fetched_at_ms,
        flights,
    };
    if let Ok(mut guard) = flights_cache().lock() {
        if guard.len() > 16 {
            guard.clear();
        }
        guard.insert(
            cache_key,
            CachedFlightsEntry {
                fetched_at: Instant::now(),
                response: response.clone(),
            },
        );
    }

    Ok(Json(response))
}

// ── 3D Asset Library (Uploaded GLBs + Future iOS Object Capture Pipeline) ─────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwinLibraryAsset {
    pub id: String,
    pub name: String,
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub source: String,
    pub glb_url: String,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    pub size_bytes: u64,
    pub sha256: String,
    #[serde(default = "default_library_scale")]
    pub default_scale: f64,
    pub created_at: String,
}

fn default_library_scale() -> f64 {
    1.0
}

#[derive(Debug, Serialize)]
struct TwinLibraryListResponse {
    assets: Vec<TwinLibraryAsset>,
    nas_configured: bool,
    nas_folder_path: Option<String>,
    last_nas_sync_at: Option<String>,
    last_nas_sync_summary: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TwinLibraryNasFolderBody {
    folder_path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UploadLibraryQuery {
    name: Option<String>,
    category: Option<String>,
    tags: Option<String>,
    source: Option<String>,
    default_scale: Option<f64>,
}

fn twin_library_dir(state: &ApiState) -> PathBuf {
    twin_root_dir(state).join("library")
}

fn validate_library_asset_id(raw: &str) -> Result<&str, &'static str> {
    if raw.is_empty() || raw.len() > 96 {
        return Err("asset id must be between 1 and 96 characters");
    }
    if !raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("asset id may only contain ASCII letters, digits, '_' and '-'");
    }
    Ok(raw)
}

fn validate_glb_header(bytes: &[u8]) -> Result<(), &'static str> {
    if bytes.len() < 12 {
        return Err("GLB file is too small (minimum 12-byte glTF header required)");
    }
    if &bytes[0..4] != b"glTF" {
        return Err("Invalid GLB file: missing binary glTF magic header");
    }
    Ok(())
}

fn sanitize_library_category(raw: Option<&str>) -> String {
    match raw
        .map(str::trim)
        .unwrap_or("custom")
        .to_ascii_lowercase()
        .as_str()
    {
        "seasonal" => "seasonal".to_string(),
        "furniture" => "furniture".to_string(),
        "lighting" => "lighting".to_string(),
        "yard" => "yard".to_string(),
        "appliance" => "appliance".to_string(),
        "decor" => "decor".to_string(),
        _ => "custom".to_string(),
    }
}

fn sanitize_library_source(raw: Option<&str>) -> String {
    match raw
        .map(str::trim)
        .unwrap_or("upload")
        .to_ascii_lowercase()
        .as_str()
    {
        "ios_scan" | "ios" | "scan" => "ios_scan".to_string(),
        "studio" => "studio".to_string(),
        _ => "upload".to_string(),
    }
}

fn library_catalog_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn read_library_catalog_sync(lib_dir: &StdPath) -> Vec<TwinLibraryAsset> {
    let path = lib_dir.join("catalog.json");
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<TwinLibraryAsset>>(&raw).unwrap_or_default()
}

fn write_library_catalog_sync(
    lib_dir: &StdPath,
    assets: &[TwinLibraryAsset],
) -> Result<(), String> {
    std::fs::create_dir_all(lib_dir).map_err(|e| format!("create library dir: {e}"))?;
    let path = lib_dir.join("catalog.json");
    let tmp = lib_dir.join("catalog.json.tmp");
    let data = serde_json::to_vec_pretty(assets).map_err(|e| format!("encode catalog: {e}"))?;
    std::fs::write(&tmp, data).map_err(|e| format!("write catalog tmp: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("commit catalog: {e}"))?;
    Ok(())
}

async fn list_twin_library_assets(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<TwinLibraryListResponse>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let lib_dir = twin_library_dir(&state);
    let assets = tokio::task::spawn_blocking(move || {
        let _guard = library_catalog_lock().lock().ok();
        read_library_catalog_sync(&lib_dir)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    let nas = state.app.get_nas_twin_library_status().await;
    Ok(Json(TwinLibraryListResponse {
        assets,
        nas_configured: nas.nas_configured,
        nas_folder_path: nas.folder_path,
        last_nas_sync_at: nas.last_sync_at,
        last_nas_sync_summary: nas.last_sync_summary,
    }))
}

async fn put_twin_library_nas_folder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(body): Json<TwinLibraryNasFolderBody>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let status = state
        .app
        .set_nas_twin_library_folder(&actor, body.folder_path)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(status)))
}

async fn post_twin_library_sync_nas(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    body: Option<Json<TwinLibraryNasFolderBody>>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let override_folder = body.and_then(|Json(b)| b.folder_path);
    let res = state
        .app
        .sync_twin_library_with_nas(&actor, override_folder)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(json!(res)))
}

/// Uploads a binary `.glb` model into Sentinel's 3D Asset Library.
/// Accepts raw `model/gltf-binary` body with query metadata (`name`, `category`, `tags`, `source`, `default_scale`)
/// so both the Sentinel Web UI and external iOS Object Capture pipelines can publish assets with one POST.
async fn upload_twin_library_asset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<UploadLibraryQuery>,
    body: Bytes,
) -> Result<(StatusCode, Json<TwinLibraryAsset>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Control or Admin scope required to upload 3D library assets".into(),
            corr,
        ));
    }

    if body.len() > MAX_LIBRARY_GLB_BYTES {
        return Err(ApiError::bad_request(
            "GLB exceeds 32 MiB asset library limit",
            corr,
        ));
    }
    validate_glb_header(&body).map_err(|m| ApiError::bad_request(m, corr.clone()))?;

    let sha256 = hex::encode(Sha256::digest(&body));
    let short_hash = &sha256[..8];
    let now = Utc::now();
    let asset_id = format!("lib_{}_{}", now.format("%Y%m%dT%H%M%SZ"), short_hash);
    let name = q
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(80).collect::<String>())
        .unwrap_or_else(|| format!("Scanned Object {}", short_hash.to_uppercase()));
    let category = sanitize_library_category(q.category.as_deref());
    let source = sanitize_library_source(q.source.as_deref());
    let tags: Vec<String> = q
        .tags
        .as_deref()
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .take(10)
        .map(|s| s.chars().take(32).collect())
        .collect();
    let default_scale = q
        .default_scale
        .filter(|v| v.is_finite())
        .unwrap_or(1.0)
        .clamp(0.05, 10.0);

    let asset = TwinLibraryAsset {
        id: asset_id.clone(),
        name,
        category,
        tags,
        source,
        glb_url: format!("/api/v1/twin/library/{asset_id}/model.glb?h={short_hash}"),
        thumbnail_url: None,
        size_bytes: body.len() as u64,
        sha256,
        default_scale,
        created_at: now.to_rfc3339(),
    };

    let lib_dir = twin_library_dir(&state);
    let asset_for_write = asset.clone();
    let bytes_for_nas = body.to_vec();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _guard = library_catalog_lock()
            .lock()
            .map_err(|_| "catalog lock poisoned".to_string())?;
        let models_dir = lib_dir.join("models");
        std::fs::create_dir_all(&models_dir).map_err(|e| format!("create models dir: {e}"))?;
        let model_path = models_dir.join(format!("{}.glb", asset_for_write.id));
        let tmp_path = models_dir.join(format!("{}.glb.tmp", asset_for_write.id));
        std::fs::write(&tmp_path, &body).map_err(|e| format!("write glb: {e}"))?;
        std::fs::rename(&tmp_path, &model_path).map_err(|e| format!("commit glb: {e}"))?;

        let mut catalog = read_library_catalog_sync(&lib_dir);
        catalog.retain(|a| a.id != asset_for_write.id);
        catalog.insert(0, asset_for_write);
        write_library_catalog_sync(&lib_dir, &catalog)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
    .map_err(|e| ApiError::internal(e, corr))?;

    // Auto-mirror newly uploaded / iOS-scanned GLB to the configured NAS share in the background
    let app_for_nas = state.app.clone();
    let nas_filename = format!(
        "{}_{}.glb",
        asset
            .name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            })
            .collect::<String>(),
        &asset.id[asset.id.len().saturating_sub(8)..]
    );
    tokio::spawn(async move {
        app_for_nas
            .mirror_twin_library_file_to_nas(&nas_filename, bytes_for_nas)
            .await;
    });

    Ok((StatusCode::CREATED, Json(asset)))
}

async fn put_twin_library_thumbnail(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<TwinLibraryAsset>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Control or Admin scope required".into(),
            corr,
        ));
    }
    let clean_id = validate_library_asset_id(&id)
        .map_err(|m| ApiError::bad_request(m, corr.clone()))?
        .to_string();
    if body.is_empty() || body.len() > MAX_LIBRARY_THUMB_BYTES {
        return Err(ApiError::bad_request(
            "Thumbnail must be between 1 byte and 4 MiB",
            corr,
        ));
    }

    let lib_dir = twin_library_dir(&state);
    let updated =
        tokio::task::spawn_blocking(move || -> Result<Option<TwinLibraryAsset>, String> {
            let _guard = library_catalog_lock()
                .lock()
                .map_err(|_| "catalog lock poisoned".to_string())?;
            let mut catalog = read_library_catalog_sync(&lib_dir);
            let Some(entry) = catalog.iter_mut().find(|a| a.id == clean_id) else {
                return Ok(None);
            };
            let thumbs_dir = lib_dir.join("thumbs");
            std::fs::create_dir_all(&thumbs_dir).map_err(|e| format!("create thumbs dir: {e}"))?;
            let thumb_path = thumbs_dir.join(format!("{clean_id}.img"));
            std::fs::write(&thumb_path, &body).map_err(|e| format!("write thumb: {e}"))?;
            entry.thumbnail_url = Some(format!(
                "/api/v1/twin/library/{clean_id}/thumb?t={}",
                Utc::now().timestamp()
            ));
            let cloned = entry.clone();
            write_library_catalog_sync(&lib_dir, &catalog)?;
            Ok(Some(cloned))
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
        .map_err(|e| ApiError::internal(e, corr.clone()))?;

    let Some(asset) = updated else {
        return Err(ApiError::not_found("Library asset not found", corr));
    };
    Ok(Json(asset))
}

async fn get_twin_library_model_glb(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let clean_id = validate_library_asset_id(&id)
        .map_err(|m| ApiError::bad_request(m, corr.clone()))?
        .to_string();
    let model_path = twin_library_dir(&state)
        .join("models")
        .join(format!("{clean_id}.glb"));

    let bytes = tokio::fs::read(&model_path)
        .await
        .map_err(|_| ApiError::not_found("3D library model not found", corr.clone()))?;
    Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("model/gltf-binary"),
        )
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        )
        .body(Body::from(bytes))
        .map_err(|e| ApiError::internal(e.to_string(), corr))
}

async fn get_twin_library_thumb(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let clean_id = validate_library_asset_id(&id)
        .map_err(|m| ApiError::bad_request(m, corr.clone()))?
        .to_string();
    let thumb_path = twin_library_dir(&state)
        .join("thumbs")
        .join(format!("{clean_id}.img"));
    let bytes = tokio::fs::read(&thumb_path)
        .await
        .map_err(|_| ApiError::not_found("Thumbnail not found", corr.clone()))?;
    let ct = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if bytes.starts_with(b"RIFF") && bytes.len() > 12 && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, HeaderValue::from_static(ct))
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=86400"),
        )
        .body(Body::from(bytes))
        .map_err(|e| ApiError::internal(e.to_string(), corr))
}

async fn delete_twin_library_asset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Control or Admin scope required".into(),
            corr,
        ));
    }
    let clean_id = validate_library_asset_id(&id)
        .map_err(|m| ApiError::bad_request(m, corr.clone()))?
        .to_string();
    let lib_dir = twin_library_dir(&state);
    let removed = tokio::task::spawn_blocking(move || -> Result<bool, String> {
        let _guard = library_catalog_lock()
            .lock()
            .map_err(|_| "catalog lock poisoned".to_string())?;
        let mut catalog = read_library_catalog_sync(&lib_dir);
        let before = catalog.len();
        catalog.retain(|a| a.id != clean_id);
        let did_remove = catalog.len() != before;
        let _ = std::fs::remove_file(lib_dir.join("models").join(format!("{clean_id}.glb")));
        let _ = std::fs::remove_file(lib_dir.join("thumbs").join(format!("{clean_id}.img")));
        if did_remove {
            write_library_catalog_sync(&lib_dir, &catalog)?;
        }
        Ok(did_remove)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?
    .map_err(|e| ApiError::internal(e, corr))?;

    Ok(Json(json!({ "deleted": removed, "id": id })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_haversine_distance_and_bearing_for_flights() {
        // 1 degree of latitude north is ~60 nautical miles at bearing 0°
        let (dist_n, bear_n) = haversine_nm_and_bearing(40.0, -75.0, 41.0, -75.0);
        assert!((dist_n - 60.0).abs() < 0.5);
        assert!(bear_n < 1.0 || bear_n > 359.0);

        // Due East should be ~90°
        let (_dist_e, bear_e) = haversine_nm_and_bearing(40.0, -75.0, 40.0, -74.5);
        assert!((bear_e - 90.0).abs() < 1.5);
    }

    #[test]
    fn parses_adsb_payload_and_filters_ground_traffic() {
        let sample = json!({
            "ac": [
                {
                    "hex": "a1b2c3",
                    "flight": "DAL142  ",
                    "r": "N142DL",
                    "t": "B738",
                    "lat": 40.08,
                    "lon": -74.92,
                    "alt_baro": 18500,
                    "gs": 395.4,
                    "track": 245.2,
                    "baro_rate": -1200
                },
                {
                    "hex": "dead01",
                    "flight": "GND01",
                    "lat": 40.01,
                    "lon": -75.01,
                    "alt_baro": "ground",
                    "gs": 12.0
                }
            ]
        });
        let flights = parse_adsb_flights(&sample, 40.0, -75.0, 18.0);
        assert_eq!(flights.len(), 1);
        assert_eq!(flights[0].callsign, "DAL142");
        assert_eq!(flights[0].aircraft_type.as_deref(), Some("B738"));
        assert_eq!(flights[0].alt_ft, 18500);
        assert!(flights[0].distance_nm > 1.0 && flights[0].distance_nm < 10.0);
    }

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

    #[test]
    fn validates_glb_magic_header_and_library_asset_ids() {
        let valid_glb = b"glTF\x02\x00\x00\x00\x20\x00\x00\x00";
        assert!(validate_glb_header(valid_glb).is_ok());
        assert!(validate_glb_header(b"NOT_A_GLB_FILE_1234").is_err());
        assert!(validate_glb_header(b"glTF").is_err());

        assert!(validate_library_asset_id("lib_20261207T201900Z_deadbeef").is_ok());
        assert!(validate_library_asset_id("../escape").is_err());
        assert!(validate_library_asset_id("").is_err());

        assert_eq!(sanitize_library_category(Some("Seasonal")), "seasonal");
        assert_eq!(sanitize_library_category(Some("unknown")), "custom");
        assert_eq!(sanitize_library_source(Some("ios_scan")), "ios_scan");
    }

    #[test]
    fn encodes_spack_v1_and_orders_shells_before_equipment() {
        let scene = json!({
            "rooms": [
                { "id": "rm_site", "parent_id": "fl_site" },
                { "id": "rm_ext", "parent_id": "fl_exterior" },
                { "id": "rm_kit", "parent_id": "fl_ground" }
            ],
            "room_shells": [
                { "room_id": "rm_site", "glb_url": "/api/v1/twin/assets/rooms/rm_site.glb?r=rel1" },
                { "room_id": "rm_ext", "glb_url": "/assets/rooms/rm_ext.glb" },
                { "room_id": "rm_kit", "glb_url": "/assets/rooms/rm_kit.glb" }
            ],
            "equipment": [
                { "asset": { "room_id": "rm_site" }, "model": { "glb_relative_path": "models/tree.glb" } },
                { "asset": { "room_id": "rm_kit" }, "model": { "glb_relative_path": "models/fridge.glb" } }
            ]
        });
        let floors: HashSet<String> = ["fl_site".to_string(), "fl_exterior".to_string()]
            .into_iter()
            .collect();
        let paths = collect_floor_glb_paths(&scene, &floors);
        assert_eq!(
            paths,
            vec![
                "rooms/rm_site.glb".to_string(),
                "rooms/rm_ext.glb".to_string(),
                "models/tree.glb".to_string()
            ]
        );

        let entries = vec![
            ("rooms/rm_site.glb".to_string(), b"glTF_SITE".to_vec()),
            ("models/tree.glb".to_string(), b"glTF_TREE".to_vec()),
        ];
        let packed = encode_spack_v1(&entries);
        assert_eq!(&packed[0..4], b"STPK");
        assert_eq!(
            u32::from_le_bytes([packed[4], packed[5], packed[6], packed[7]]),
            1
        );
        assert_eq!(
            u32::from_le_bytes([packed[8], packed[9], packed[10], packed[11]]),
            2
        );
        let p0_len = u16::from_le_bytes([packed[12], packed[13]]) as usize;
        assert_eq!(&packed[14..14 + p0_len], b"rooms/rm_site.glb");
    }
}
