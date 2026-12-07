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
use axum::routing::{get, put};
use axum::{Json, Router};
use chrono::{Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use sentinel_core::{DomainEvent, PermissionScope};

use crate::{ApiError, ApiState, authenticate};

const MAX_RELEASE_ID_LEN: usize = 128;
const MAX_TWIN_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
const FLIGHTS_CACHE_TTL: StdDuration = StdDuration::from_secs(12);

pub fn twin_router() -> Router<ApiState> {
    Router::new()
        .route("/twin/health", get(get_twin_health))
        .route("/twin/manifest", get(get_twin_manifest))
        .route("/twin/scene", get(get_twin_scene))
        .route("/twin/service-pages", get(get_twin_service_pages))
        .route("/twin/assets/{*path}", get(get_twin_asset))
        .route("/twin/motion-events", get(get_twin_motion_events))
        .route("/twin/flights", get(get_twin_flights))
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
}
