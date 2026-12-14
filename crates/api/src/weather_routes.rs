//! Thin HTTP adapter for Live Weather, Doppler Radar, NWS Alerts & Local Weather Station APIs:
//! - `GET /api/v1/weather/forecast?lat=..&lon=..`
//! - `POST /api/v1/weather/station/ingest` (JSON or Ecowitt/Ambient Weather form-encoded push)
//! - `DELETE /api/v1/weather/station`
//! - `GET /api/v1/weather/radar/meta?lat=..&lon=..`
//! - `GET /api/v1/weather/radar/warnings`
//! - `GET /api/v1/weather/radar/field?south=..&west=..&north=..&east=..`
//! - `GET /api/v1/weather/radar/tile/{layer}/{z}/{x}/{y}`

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_application::RadarFieldResponse;

use crate::{ApiError, ApiState, authenticate};

const USER_AGENT: &str = "SentinelHomeHub/1.0 (https://github.com/mfmiller-supply-co/sentinel)";

/// Valid 1x1 fully-transparent PNG returned when an upstream radar tile has no echoes (204/404).
const TRANSPARENT_1X1_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

const NEXRAD_STEPS: &[(&str, &str)] = &[
    ("nexrad-m50m", "nexrad-n0q-900913-m50m"),
    ("nexrad-m45m", "nexrad-n0q-900913-m45m"),
    ("nexrad-m40m", "nexrad-n0q-900913-m40m"),
    ("nexrad-m35m", "nexrad-n0q-900913-m35m"),
    ("nexrad-m30m", "nexrad-n0q-900913-m30m"),
    ("nexrad-m25m", "nexrad-n0q-900913-m25m"),
    ("nexrad-m20m", "nexrad-n0q-900913-m20m"),
    ("nexrad-m15m", "nexrad-n0q-900913-m15m"),
    ("nexrad-m10m", "nexrad-n0q-900913-m10m"),
    ("nexrad-m05m", "nexrad-n0q-900913-m05m"),
    ("nexrad-current", "nexrad-n0q-900913"),
];

const HRRR_FORECAST_STEPS: &[(&str, &str)] = &[
    ("hrrr-f0015", "hrrr::refd-F0015-0"),
    ("hrrr-f0030", "hrrr::refd-F0030-0"),
    ("hrrr-f0045", "hrrr::refd-F0045-0"),
    ("hrrr-f0060", "hrrr::refd-F0060-0"),
    ("hrrr-f0120", "hrrr::refd-F0120-0"),
    ("hrrr-f0180", "hrrr::refd-F0180-0"),
    ("hrrr-f0240", "hrrr::refd-F0240-0"),
    ("hrrr-f0360", "hrrr::refd-F0360-0"),
    ("hrrr-f0480", "hrrr::refd-F0480-0"),
    ("hrrr-f0720", "hrrr::refd-F0720-0"),
];

#[derive(Debug, Deserialize)]
struct RadarMetaQuery {
    lat: Option<f64>,
    lon: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct ForecastQuery {
    lat: f64,
    lon: f64,
    #[serde(default)]
    use_local_station: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct RadarFieldQuery {
    south: f64,
    west: f64,
    north: f64,
    east: f64,
}

#[derive(Debug, Deserialize)]
struct TilePathParams {
    layer: String,
    z: u8,
    x: u32,
    y: u32,
}

struct TileCacheEntry {
    cell: Arc<tokio::sync::OnceCell<Result<Bytes, String>>>,
    touched: Instant,
    ttl: Duration,
}

pub struct WeatherRadarCache {
    client: reqwest::Client,
    tiles: tokio::sync::Mutex<HashMap<String, TileCacheEntry>>,
}

impl Default for WeatherRadarCache {
    fn default() -> Self {
        Self::new()
    }
}

impl WeatherRadarCache {
    const RADAR_TILE_TTL: Duration = Duration::from_secs(180);
    const BASEMAP_TILE_TTL: Duration = Duration::from_secs(3600);
    const MAX_TILE_ENTRIES: usize = 1600;

    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            tiles: tokio::sync::Mutex::new(HashMap::new()),
        }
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

fn tile_to_mercator_bbox(z: u8, x: u32, y: u32) -> (f64, f64, f64, f64) {
    const ORIGIN_SHIFT: f64 = 20_037_508.342789244;
    let n = f64::from(1u32 << z);
    let tile_span = (2.0 * ORIGIN_SHIFT) / n;
    let minx = -ORIGIN_SHIFT + f64::from(x) * tile_span;
    let maxx = minx + tile_span;
    let maxy = ORIGIN_SHIFT - f64::from(y) * tile_span;
    let miny = maxy - tile_span;
    (minx, miny, maxx, maxy)
}

pub fn weather_router() -> Router<ApiState> {
    Router::new()
        .route("/weather/forecast", get(get_weather_forecast))
        .route("/weather/station/ingest", post(post_weather_station_ingest))
        .route("/weather/station", delete(delete_weather_station))
        .route("/weather/radar/meta", get(get_weather_radar_meta))
        .route("/weather/radar/warnings", get(get_weather_radar_warnings))
        .route("/weather/radar/field", get(get_weather_radar_field))
        .route(
            "/weather/radar/tile/{layer}/{z}/{x}/{y}",
            get(get_weather_radar_tile),
        )
}

async fn get_weather_forecast(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(query): Query<ForecastQuery>,
) -> Result<Response, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;
    let forecast = state
        .app
        .weather_forecast(
            &actor,
            query.lat,
            query.lon,
            query.use_local_station.unwrap_or(true),
        )
        .await
        .map_err(|e| ApiError::from_domain(e, correlation_id))?;

    let mut resp = Json(forecast).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=180, stale-while-revalidate=300"),
    );
    Ok(resp)
}

async fn post_weather_station_ingest(
    State(state): State<ApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::POST).await?;
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json");

    let reading = state
        .app
        .weather_ingest_station(&actor, content_type, &body)
        .await
        .map_err(|e| ApiError::from_domain(e, correlation_id))?;

    Ok(Json(json!({
        "ok": true,
        "station_name": reading.station_name,
        "observed_at": reading.observed_at,
    })))
}

async fn delete_weather_station(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::DELETE).await?;
    state
        .app
        .weather_clear_station(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, correlation_id))?;
    Ok(Json(json!({ "cleared": true })))
}

async fn get_weather_radar_meta(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(query): Query<RadarMetaQuery>,
) -> Result<Response, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;
    let meta = state
        .app
        .weather_radar_meta(&actor, query.lat, query.lon)
        .await
        .map_err(|e| ApiError::from_domain(e, correlation_id))?;

    let mut resp = Json(meta).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=120, stale-while-revalidate=240"),
    );
    Ok(resp)
}

async fn get_weather_radar_warnings(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;
    let warnings = state
        .app
        .weather_radar_warnings(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, correlation_id))?;
    let mut resp = Json(warnings).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=60, stale-while-revalidate=120"),
    );
    Ok(resp)
}

async fn get_weather_radar_field(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(query): Query<RadarFieldQuery>,
) -> Result<Json<RadarFieldResponse>, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;
    let field = state
        .app
        .weather_radar_field(&actor, query.south, query.west, query.north, query.east)
        .await
        .map_err(|e| ApiError::from_domain(e, correlation_id))?;
    Ok(Json(field))
}

async fn get_weather_radar_tile(
    State(state): State<ApiState>,
    Extension(radar_cache): Extension<Arc<WeatherRadarCache>>,
    headers: HeaderMap,
    Path(params): Path<TilePathParams>,
) -> Result<Response, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;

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

    let (upstream_url, ttl, cache_max_age, transparent_on_missing, content_type) = match params
        .layer
        .as_str()
    {
        "basemap-dark" => (
            format!(
                "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            false,
            "image/jpeg",
        ),
        "basemap-labels-dark" => (
            format!(
                "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            true,
            "image/png",
        ),
        "basemap-light" => (
            format!(
                "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            false,
            "image/jpeg",
        ),
        "basemap-labels-light" => (
            format!(
                "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            true,
            "image/png",
        ),
        "basemap-satellite" => (
            format!(
                "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            false,
            "image/jpeg",
        ),
        "basemap-topo" => (
            format!(
                "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"
            ),
            WeatherRadarCache::BASEMAP_TILE_TTL,
            3600u32,
            false,
            "image/jpeg",
        ),
        "goes-ir" => (
            format!(
                "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/goes-ir-4km-900913/{z}/{x}/{y}.png"
            ),
            WeatherRadarCache::RADAR_TILE_TTL,
            180u32,
            true,
            "image/png",
        ),
        "goes-vis" => (
            format!(
                "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/goes-vis-1km-900913/{z}/{x}/{y}.png"
            ),
            WeatherRadarCache::RADAR_TILE_TTL,
            180u32,
            true,
            "image/png",
        ),
        "nexrad-eet" => (
            format!(
                "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-eet-900913/{z}/{x}/{y}.png"
            ),
            WeatherRadarCache::RADAR_TILE_TTL,
            180u32,
            true,
            "image/png",
        ),
        "mrms-p1h" => (
            format!(
                "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/q2-n1p-900913/{z}/{x}/{y}.png"
            ),
            WeatherRadarCache::RADAR_TILE_TTL,
            180u32,
            true,
            "image/png",
        ),
        "mrms-p24h" => (
            format!(
                "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/q2-p24h-900913/{z}/{x}/{y}.png"
            ),
            WeatherRadarCache::RADAR_TILE_TTL,
            180u32,
            true,
            "image/png",
        ),
        "nws-hazards" => {
            let (minx, miny, maxx, maxy) = tile_to_mercator_bbox(z, x, y);
            (
                format!(
                    "https://mapservices.weather.noaa.gov/eventdriven/rest/services/WWA/watch_warn_adv/MapServer/export?bbox={minx:.2},{miny:.2},{maxx:.2},{maxy:.2}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&f=image"
                ),
                WeatherRadarCache::RADAR_TILE_TTL,
                180u32,
                true,
                "image/png",
            )
        }
        layer if layer.starts_with("hrrr-") => {
            let Some((_, iem_layer)) = HRRR_FORECAST_STEPS.iter().find(|(id, _)| *id == layer)
            else {
                return Err(ApiError::not_found(
                    format!("Unknown HRRR forecast layer: {layer}"),
                    correlation_id,
                ));
            };
            (
                format!(
                    "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/{iem_layer}/{z}/{x}/{y}.png"
                ),
                WeatherRadarCache::RADAR_TILE_TTL,
                300u32,
                true,
                "image/png",
            )
        }
        layer if layer.starts_with("nexrad-") => {
            let Some((_, iem_layer)) = NEXRAD_STEPS.iter().find(|(id, _)| *id == layer) else {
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
                "image/png",
            )
        }
        layer if layer.starts_with("rv-") => {
            let url = state
                .app
                .weather_radar_tile_url(&actor, layer, z, x, y)
                .await
                .map_err(|e| ApiError::from_domain(e, correlation_id.clone()))?
                .ok_or_else(|| {
                    ApiError::not_found(
                        format!("Unknown or expired RainViewer frame: {layer}"),
                        correlation_id.clone(),
                    )
                })?;
            (
                url,
                WeatherRadarCache::RADAR_TILE_TTL,
                180u32,
                true,
                "image/png",
            )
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
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    if let Ok(cc) = HeaderValue::from_str(&format!(
        "private, max-age={cache_max_age}, stale-while-revalidate=180"
    )) {
        hdrs.insert(header::CACHE_CONTROL, cc);
    }
    Ok(resp)
}
