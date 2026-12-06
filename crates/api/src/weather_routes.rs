//! Live Weather Radar, Satellite & NWS Alerts Proxy APIs:
//! - `GET /api/v1/weather/radar/meta?lat=..&lon=..`
//! - `GET /api/v1/weather/radar/tile/{layer}/{z}/{x}/{y}`
//!
//! Proxying radar metadata, basemap tiles, NOAA NEXRAD WSR-88D Doppler tiles,
//! GOES-East IR satellite tiles, and RainViewer composite tiles through Sentinel's
//! Rust backend guarantees:
//! 1. Strict `'self'` Content-Security-Policy compliance (zero third-party browser CORS/CSP issues)
//! 2. Sub-millisecond RAM LRU tile caching so looping 10+ radar frames never hammers upstream
//! 3. Zero SSRF via strict allowlisted tile layers and bounded integer `(z, x, y)` coordinates
//! 4. Client IP privacy (upstream tile servers never see household devices)

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{ApiError, ApiState, authenticate};

const USER_AGENT: &str = "SentinelHomeHub/1.0 (https://github.com/thesandybridge/sentinel)";
const RAINVIEWER_API_URL: &str = "https://api.rainviewer.com/public/weather-maps.json";

/// Valid 1x1 fully-transparent PNG returned when an upstream radar tile has no echoes (204/404).
const TRANSPARENT_1X1_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

const NEXRAD_STEPS: &[(&str, &str, i64)] = &[
    ("nexrad-m50m", "nexrad-n0q-900913-m50m", 50),
    ("nexrad-m45m", "nexrad-n0q-900913-m45m", 45),
    ("nexrad-m40m", "nexrad-n0q-900913-m40m", 40),
    ("nexrad-m35m", "nexrad-n0q-900913-m35m", 35),
    ("nexrad-m30m", "nexrad-n0q-900913-m30m", 30),
    ("nexrad-m25m", "nexrad-n0q-900913-m25m", 25),
    ("nexrad-m20m", "nexrad-n0q-900913-m20m", 20),
    ("nexrad-m15m", "nexrad-n0q-900913-m15m", 15),
    ("nexrad-m10m", "nexrad-n0q-900913-m10m", 10),
    ("nexrad-m05m", "nexrad-n0q-900913-m05m", 5),
    ("nexrad-current", "nexrad-n0q-900913", 0),
];

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RadarFrame {
    pub id: String,
    pub timestamp: i64,
    /// `"past"`, `"live"`, or `"nowcast"`
    pub kind: String,
    pub label: String,
    pub tile_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherAlertItem {
    pub id: String,
    pub event: String,
    pub severity: String,
    pub urgency: String,
    pub headline: String,
    pub description: String,
    pub instruction: Option<String>,
    pub area_desc: String,
    pub effective: Option<String>,
    pub expires: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherRadarMetaResponse {
    pub generated_at: i64,
    /// `"nexrad"` (US high-res 5m NOAA WSR-88D) or `"rainviewer"` (Global 2h composite)
    pub default_source: String,
    pub nexrad_available: bool,
    pub nexrad_frames: Vec<RadarFrame>,
    pub rainviewer_frames: Vec<RadarFrame>,
    pub satellite_tile_url: String,
    pub basemap_dark_url: String,
    pub basemap_dark_labels_url: String,
    pub basemap_light_url: String,
    pub basemap_light_labels_url: String,
    pub alerts: Vec<WeatherAlertItem>,
}

#[derive(Debug, Deserialize)]
struct RadarMetaQuery {
    lat: Option<f64>,
    lon: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct TilePathParams {
    layer: String,
    z: u8,
    x: u32,
    y: u32,
}

#[derive(Debug, Deserialize)]
struct RainViewerApiPayload {
    #[serde(default)]
    host: String,
    #[serde(default)]
    radar: RainViewerRadarSection,
}

#[derive(Debug, Default, Deserialize)]
struct RainViewerRadarSection {
    #[serde(default)]
    past: Vec<RainViewerRawFrame>,
    #[serde(default)]
    nowcast: Vec<RainViewerRawFrame>,
}

#[derive(Debug, Deserialize)]
struct RainViewerRawFrame {
    time: i64,
    path: String,
}

struct RainViewerCacheEntry {
    fetched_at: Instant,
    host: String,
    frames: Vec<RadarFrame>,
    path_by_id: HashMap<String, String>,
}

struct AlertsCacheEntry {
    fetched_at: Instant,
    alerts: Vec<WeatherAlertItem>,
}

struct TileCacheEntry {
    cell: Arc<tokio::sync::OnceCell<Result<Bytes, String>>>,
    touched: Instant,
    ttl: Duration,
}

pub struct WeatherRadarCache {
    client: reqwest::Client,
    rainviewer: tokio::sync::Mutex<Option<RainViewerCacheEntry>>,
    alerts: tokio::sync::Mutex<HashMap<(i32, i32), AlertsCacheEntry>>,
    tiles: tokio::sync::Mutex<HashMap<String, TileCacheEntry>>,
}

impl Default for WeatherRadarCache {
    fn default() -> Self {
        Self::new()
    }
}

impl WeatherRadarCache {
    const RAINVIEWER_TTL: Duration = Duration::from_secs(120);
    const ALERTS_TTL: Duration = Duration::from_secs(180);
    const RADAR_TILE_TTL: Duration = Duration::from_secs(180);
    const BASEMAP_TILE_TTL: Duration = Duration::from_secs(3600);
    const MAX_TILE_ENTRIES: usize = 1200;
    const MAX_ALERT_CELLS: usize = 32;

    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            rainviewer: tokio::sync::Mutex::new(None),
            alerts: tokio::sync::Mutex::new(HashMap::new()),
            tiles: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    async fn get_rainviewer_frames(&self) -> Vec<RadarFrame> {
        {
            let guard = self.rainviewer.lock().await;
            if let Some(entry) = guard.as_ref()
                && entry.fetched_at.elapsed() < Self::RAINVIEWER_TTL
            {
                return entry.frames.clone();
            }
        }
        self.refresh_rainviewer().await
    }

    async fn refresh_rainviewer(&self) -> Vec<RadarFrame> {
        let Ok(resp) = self.client.get(RAINVIEWER_API_URL).send().await else {
            return Vec::new();
        };
        if !resp.status().is_success() {
            return Vec::new();
        }
        let Ok(payload) = resp.json::<RainViewerApiPayload>().await else {
            return Vec::new();
        };

        // Strictly validate RainViewer host to prevent SSRF even if upstream payload were mutated
        let host = if payload.host == "https://tilecache.rainviewer.com" {
            payload.host
        } else {
            "https://tilecache.rainviewer.com".to_string()
        };

        let mut frames = Vec::new();
        let mut path_by_id = HashMap::new();
        let now_sec = Utc::now().timestamp();

        let past_len = payload.radar.past.len();
        for (idx, raw) in payload.radar.past.into_iter().enumerate() {
            if !is_safe_rv_path(&raw.path) {
                continue;
            }
            let id = format!("rv-{}", raw.time);
            let mins_ago = ((now_sec - raw.time) / 60).max(0);
            let is_latest = idx + 1 == past_len;
            let kind = if is_latest { "live" } else { "past" }.to_string();
            let label = if is_latest {
                "Live".to_string()
            } else if mins_ago >= 60 {
                let h = mins_ago / 60;
                let m = mins_ago % 60;
                if m == 0 {
                    format!("-{h}h")
                } else {
                    format!("-{h}h{m}m")
                }
            } else {
                format!("-{mins_ago}m")
            };
            path_by_id.insert(id.clone(), raw.path);
            frames.push(RadarFrame {
                tile_url: format!("/api/v1/weather/radar/tile/{id}/{{z}}/{{x}}/{{y}}"),
                id,
                timestamp: raw.time,
                kind,
                label,
            });
        }

        for raw in payload.radar.nowcast {
            if !is_safe_rv_path(&raw.path) {
                continue;
            }
            let id = format!("rv-{}", raw.time);
            let mins_ahead = ((raw.time - now_sec) / 60).max(1);
            path_by_id.insert(id.clone(), raw.path);
            frames.push(RadarFrame {
                tile_url: format!("/api/v1/weather/radar/tile/{id}/{{z}}/{{x}}/{{y}}"),
                id,
                timestamp: raw.time,
                kind: "nowcast".to_string(),
                label: format!("+{mins_ahead}m"),
            });
        }

        let mut guard = self.rainviewer.lock().await;
        *guard = Some(RainViewerCacheEntry {
            fetched_at: Instant::now(),
            host,
            frames: frames.clone(),
            path_by_id,
        });
        frames
    }

    async fn resolve_rainviewer_tile_url(&self, id: &str, z: u8, x: u32, y: u32) -> Option<String> {
        {
            let guard = self.rainviewer.lock().await;
            if let Some(entry) = guard.as_ref()
                && let Some(path) = entry.path_by_id.get(id)
            {
                // Color scheme 6 = NEXRAD Level-III reflectivity palette, smooth=1, snow=1
                return Some(format!("{}{path}/256/{z}/{x}/{y}/6/1_1.png", entry.host));
            }
        }
        // Cache miss on fresh startup: refresh once and retry lookup
        let _ = self.refresh_rainviewer().await;
        let guard = self.rainviewer.lock().await;
        let entry = guard.as_ref()?;
        let path = entry.path_by_id.get(id)?;
        Some(format!("{}{path}/256/{z}/{x}/{y}/6/1_1.png", entry.host))
    }

    async fn get_nws_alerts(&self, lat: f64, lon: f64) -> Vec<WeatherAlertItem> {
        if !is_in_us_nws_bounds(lat, lon) {
            return Vec::new();
        }
        let cell_key = ((lat * 10.0).round() as i32, (lon * 10.0).round() as i32);
        {
            let guard = self.alerts.lock().await;
            if let Some(entry) = guard.get(&cell_key)
                && entry.fetched_at.elapsed() < Self::ALERTS_TTL
            {
                return entry.alerts.clone();
            }
        }

        let url = format!("https://api.weather.gov/alerts/active?point={lat:.4},{lon:.4}");
        let alerts = match self
            .client
            .get(&url)
            .header(header::ACCEPT, "application/geo+json")
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                match resp.json::<serde_json::Value>().await {
                    Ok(json) => parse_nws_alerts(&json),
                    Err(_) => Vec::new(),
                }
            }
            _ => Vec::new(),
        };

        let mut guard = self.alerts.lock().await;
        if guard.len() >= Self::MAX_ALERT_CELLS
            && let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| *k)
        {
            guard.remove(&oldest);
        }
        guard.insert(
            cell_key,
            AlertsCacheEntry {
                fetched_at: Instant::now(),
                alerts: alerts.clone(),
            },
        );
        alerts
    }

    async fn get_or_fetch_tile(
        &self,
        cache_key: String,
        upstream_url: String,
        ttl: Duration,
        transparent_on_missing: bool,
    ) -> Result<Bytes, String> {
        let cell = {
            let mut map = self.tiles.lock().await;
            let now = Instant::now();
            map.retain(|_, v| now.saturating_duration_since(v.touched) < v.ttl);
            if let Some(existing) = map.get_mut(&cache_key) {
                existing.touched = now;
                existing.cell.clone()
            } else {
                while map.len() >= Self::MAX_TILE_ENTRIES {
                    if let Some(oldest_key) = map
                        .iter()
                        .min_by_key(|(_, v)| v.touched)
                        .map(|(k, _)| k.clone())
                    {
                        map.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
                let cell = Arc::new(tokio::sync::OnceCell::new());
                map.insert(
                    cache_key.clone(),
                    TileCacheEntry {
                        cell: cell.clone(),
                        touched: now,
                        ttl,
                    },
                );
                cell
            }
        };

        let client = self.client.clone();
        let result = cell
            .get_or_init(|| async move {
                let resp = client
                    .get(&upstream_url)
                    .send()
                    .await
                    .map_err(|e| format!("upstream_request_failed: {e}"))?;
                let status = resp.status();
                if status == StatusCode::NO_CONTENT
                    || (transparent_on_missing && status == StatusCode::NOT_FOUND)
                {
                    return Ok(Bytes::from_static(TRANSPARENT_1X1_PNG));
                }
                if !status.is_success() {
                    return Err(format!("upstream_status_{}", status.as_u16()));
                }
                let bytes = resp
                    .bytes()
                    .await
                    .map_err(|e| format!("upstream_body_failed: {e}"))?;
                if bytes.is_empty() && transparent_on_missing {
                    return Ok(Bytes::from_static(TRANSPARENT_1X1_PNG));
                }
                Ok(bytes)
            })
            .await
            .clone();

        if result.is_err() {
            let mut map = self.tiles.lock().await;
            if let Some(cur) = map.get(&cache_key)
                && Arc::ptr_eq(&cur.cell, &cell)
            {
                map.remove(&cache_key);
            }
        }
        result
    }
}

fn is_safe_rv_path(path: &str) -> bool {
    path.starts_with("/v2/radar/")
        && path.len() <= 64
        && !path.contains("..")
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_'))
}

fn is_in_conus_bounds(lat: f64, lon: f64) -> bool {
    (22.0..=52.0).contains(&lat) && (-128.0..=-65.0).contains(&lon)
}

fn is_in_us_nws_bounds(lat: f64, lon: f64) -> bool {
    (17.5..=72.0).contains(&lat) && (-180.0..=-64.0).contains(&lon)
}

fn parse_nws_alerts(json: &serde_json::Value) -> Vec<WeatherAlertItem> {
    let Some(features) = json.get("features").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for feat in features.iter().take(6) {
        let Some(props) = feat.get("properties") else {
            continue;
        };
        let event = props
            .get("event")
            .and_then(|v| v.as_str())
            .unwrap_or("Weather Alert")
            .trim()
            .to_string();
        if event.is_empty() {
            continue;
        }
        let id = props
            .get("id")
            .and_then(|v| v.as_str())
            .or_else(|| feat.get("id").and_then(|v| v.as_str()))
            .unwrap_or(&event)
            .to_string();
        let severity = props
            .get("severity")
            .and_then(|v| v.as_str())
            .unwrap_or("Moderate")
            .to_string();
        let urgency = props
            .get("urgency")
            .and_then(|v| v.as_str())
            .unwrap_or("Expected")
            .to_string();
        let headline = props
            .get("headline")
            .and_then(|v| v.as_str())
            .unwrap_or(&event)
            .trim()
            .to_string();
        let description = props
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let instruction = props
            .get("instruction")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let area_desc = props
            .get("areaDesc")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let effective = props
            .get("effective")
            .and_then(|v| v.as_str())
            .map(ToOwned::to_owned);
        let expires = props
            .get("expires")
            .and_then(|v| v.as_str())
            .map(ToOwned::to_owned);
        out.push(WeatherAlertItem {
            id,
            event,
            severity,
            urgency,
            headline,
            description,
            instruction,
            area_desc,
            effective,
            expires,
        });
    }
    out
}

fn build_nexrad_frames(now_sec: i64) -> Vec<RadarFrame> {
    // Snap to the most recent 5-minute UTC boundary matching IEM NEXRAD composite slices
    let snapped = (now_sec / 300) * 300;
    NEXRAD_STEPS
        .iter()
        .map(|(id, _iem_layer, mins_ago)| {
            let ts = snapped - mins_ago * 60;
            let is_live = *mins_ago == 0;
            RadarFrame {
                id: (*id).to_string(),
                timestamp: ts,
                kind: if is_live { "live" } else { "past" }.to_string(),
                label: if is_live {
                    "Live".to_string()
                } else {
                    format!("-{mins_ago}m")
                },
                tile_url: format!("/api/v1/weather/radar/tile/{id}/{{z}}/{{x}}/{{y}}"),
            }
        })
        .collect()
}

pub fn weather_router() -> Router<ApiState> {
    Router::new()
        .route("/weather/radar/meta", get(get_weather_radar_meta))
        .route(
            "/weather/radar/tile/{layer}/{z}/{x}/{y}",
            get(get_weather_radar_tile),
        )
}

async fn get_weather_radar_meta(
    State(state): State<ApiState>,
    Extension(radar_cache): Extension<Arc<WeatherRadarCache>>,
    headers: HeaderMap,
    Query(query): Query<RadarMetaQuery>,
) -> Result<Json<WeatherRadarMetaResponse>, ApiError> {
    let (_actor, _correlation_id) = authenticate(&state, &headers, &Method::GET).await?;

    let now_sec = Utc::now().timestamp();
    let nexrad_frames = build_nexrad_frames(now_sec);

    let (rainviewer_frames, alerts) = match (query.lat, query.lon) {
        (Some(lat), Some(lon))
            if lat.is_finite()
                && lon.is_finite()
                && (-90.0..=90.0).contains(&lat)
                && (-180.0..=180.0).contains(&lon) =>
        {
            tokio::join!(
                radar_cache.get_rainviewer_frames(),
                radar_cache.get_nws_alerts(lat, lon)
            )
        }
        _ => (radar_cache.get_rainviewer_frames().await, Vec::new()),
    };

    let in_conus = match (query.lat, query.lon) {
        (Some(lat), Some(lon)) => is_in_conus_bounds(lat, lon),
        _ => true,
    };
    let default_source = if in_conus || rainviewer_frames.is_empty() {
        "nexrad"
    } else {
        "rainviewer"
    }
    .to_string();

    Ok(Json(WeatherRadarMetaResponse {
        generated_at: now_sec,
        default_source,
        nexrad_available: in_conus,
        nexrad_frames,
        rainviewer_frames,
        satellite_tile_url: "/api/v1/weather/radar/tile/goes-ir/{z}/{x}/{y}".to_string(),
        basemap_dark_url: "/api/v1/weather/radar/tile/basemap-dark/{z}/{x}/{y}".to_string(),
        basemap_dark_labels_url: "/api/v1/weather/radar/tile/basemap-labels-dark/{z}/{x}/{y}"
            .to_string(),
        basemap_light_url: "/api/v1/weather/radar/tile/basemap-light/{z}/{x}/{y}".to_string(),
        basemap_light_labels_url: "/api/v1/weather/radar/tile/basemap-labels-light/{z}/{x}/{y}"
            .to_string(),
        alerts,
    }))
}

async fn get_weather_radar_tile(
    State(state): State<ApiState>,
    Extension(radar_cache): Extension<Arc<WeatherRadarCache>>,
    headers: HeaderMap,
    Path(params): Path<TilePathParams>,
) -> Result<Response, ApiError> {
    let (_actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;

    if !(2..=12).contains(&params.z) {
        return Err(ApiError::bad_request(
            "Tile zoom must be between 2 and 12",
            correlation_id,
        ));
    }
    let max_coord = 1u32 << params.z;
    if params.x >= max_coord || params.y >= max_coord {
        return Err(ApiError::bad_request(
            "Tile coordinates out of range for zoom level",
            correlation_id,
        ));
    }

    let z = params.z;
    let x = params.x;
    let y = params.y;
    let carto_sub = match (x.wrapping_add(y)) % 4 {
        0 => "a",
        1 => "b",
        2 => "c",
        _ => "d",
    };

    let (upstream_url, ttl, cache_max_age, transparent_on_missing) = match params.layer.as_str() {
        "basemap-dark" => (
            format!("https://{carto_sub}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}@2x.png"),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            false,
        ),
        "basemap-labels-dark" => (
            format!(
                "https://{carto_sub}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}@2x.png"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            true,
        ),
        "basemap-light" => (
            format!(
                "https://{carto_sub}.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}@2x.png"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            false,
        ),
        "basemap-labels-light" => (
            format!(
                "https://{carto_sub}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}@2x.png"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            true,
        ),
        "goes-ir" => (
            format!(
                "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/goes_east_ir/{z}/{x}/{y}.png"
            ),
            WeatherRadarCache::RADAR_TILE_TTL,
            180u32,
            true,
        ),
        layer if layer.starts_with("nexrad-") => {
            let Some((_, iem_layer, _)) = NEXRAD_STEPS.iter().find(|(id, _, _)| *id == layer)
            else {
                return Err(ApiError::not_found(
                    format!("Unknown NEXRAD layer: {layer}"),
                    correlation_id,
                ));
            };
            (
                format!(
                    "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/{iem_layer}/{z}/{x}/{y}.png"
                ),
                WeatherRadarCache::RADAR_TILE_TTL,
                180u32,
                true,
            )
        }
        layer if layer.starts_with("rv-") => {
            let Some(url) = radar_cache
                .resolve_rainviewer_tile_url(layer, z, x, y)
                .await
            else {
                return Err(ApiError::not_found(
                    format!("Unknown or expired RainViewer frame: {layer}"),
                    correlation_id,
                ));
            };
            (url, WeatherRadarCache::RADAR_TILE_TTL, 180u32, true)
        }
        other => {
            return Err(ApiError::bad_request(
                format!("Unsupported radar tile layer: {other}"),
                correlation_id,
            ));
        }
    };

    let cache_key = format!("{}:{z}:{x}:{y}", params.layer);
    let bytes = match radar_cache
        .get_or_fetch_tile(cache_key, upstream_url, ttl, transparent_on_missing)
        .await
    {
        Ok(b) => b,
        Err(err) => {
            tracing::debug!(layer = %params.layer, z, x, y, error = %err, "weather radar tile upstream miss");
            if transparent_on_missing {
                Bytes::from_static(TRANSPARENT_1X1_PNG)
            } else {
                return Err(ApiError::internal(
                    "Unable to fetch map tile",
                    correlation_id,
                ));
            }
        }
    };

    let mut resp = (StatusCode::OK, bytes).into_response();
    let hdrs = resp.headers_mut();
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    if let Ok(cc) = HeaderValue::from_str(&format!("private, max-age={cache_max_age}")) {
        hdrs.insert(header::CACHE_CONTROL, cc);
    }
    Ok(resp)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_rainviewer_paths_strictly() {
        assert!(is_safe_rv_path("/v2/radar/0e8d310ca3e2"));
        assert!(is_safe_rv_path("/v2/radar/1796569200_nowcast-1"));
        assert!(!is_safe_rv_path("https://evil.example/v2/radar/abc"));
        assert!(!is_safe_rv_path("/v2/radar/../../etc/passwd"));
        assert!(!is_safe_rv_path("/v2/radar/foo?bar=1"));
        assert!(!is_safe_rv_path("/v1/other/123"));
    }

    #[test]
    fn builds_eleven_ordered_nexrad_frames() {
        let frames = build_nexrad_frames(1_796_569_523);
        assert_eq!(frames.len(), 11);
        assert_eq!(frames[0].id, "nexrad-m50m");
        assert_eq!(frames[0].label, "-50m");
        assert_eq!(frames[10].id, "nexrad-current");
        assert_eq!(frames[10].kind, "live");
        assert_eq!(frames[10].label, "Live");
        assert_eq!(frames[10].timestamp - frames[0].timestamp, 50 * 60);
    }

    #[test]
    fn parses_nws_geojson_alerts() {
        let sample = serde_json::json!({
            "features": [
                {
                    "id": "urn:alert:1",
                    "properties": {
                        "id": "urn:alert:1",
                        "event": "Severe Thunderstorm Warning",
                        "severity": "Severe",
                        "urgency": "Immediate",
                        "headline": "Severe Thunderstorm Warning until 4:30 PM",
                        "description": "60 mph wind gusts and quarter size hail.",
                        "instruction": "Move to an interior room.",
                        "areaDesc": "Fairfield County",
                        "expires": "2026-12-06T21:30:00Z"
                    }
                }
            ]
        });
        let alerts = parse_nws_alerts(&sample);
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].event, "Severe Thunderstorm Warning");
        assert_eq!(alerts[0].severity, "Severe");
        assert_eq!(
            alerts[0].instruction.as_deref(),
            Some("Move to an interior room.")
        );
    }
}
