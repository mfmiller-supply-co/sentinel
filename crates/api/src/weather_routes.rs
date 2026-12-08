//! Live Weather App, Doppler Radar, Satellite, NWS Alerts & Local Weather Station Aggregation APIs:
//! - `GET /api/v1/weather/forecast?lat=..&lon=..`
//! - `POST /api/v1/weather/station/ingest` (JSON or Ecowitt/Ambient Weather form-encoded push)
//! - `DELETE /api/v1/weather/station`
//! - `GET /api/v1/weather/radar/meta?lat=..&lon=..`
//! - `GET /api/v1/weather/radar/tile/{layer}/{z}/{x}/{y}`
//!
//! 100% free, zero-API-key upstream sources:
//! - NOAA WSR-88D NEXRAD Doppler Radar (via Iowa Environmental Mesonet)
//! - NOAA GOES-East Infrared Satellite Cloud Cover (via IEM)
//! - RainViewer Global 2-hour Composite Radar (native zoom capped at 7)
//! - Esri / ArcGIS World Dark & Light Gray Canvas (split base + labels-above-radar)
//! - NOAA / National Weather Service Active Alerts (`api.weather.gov`)
//! - Open-Meteo 10-day + 48h Hourly Forecast & Air Quality (US AQI, PM2.5, PM10, Ozone)
//! - Local Personal Weather Station (PWS) & Sentinel Outdoor Sensor Aggregation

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
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use sentinel_core::ResourceKind;

use crate::{ApiError, ApiState, authenticate};

const USER_AGENT: &str = "SentinelHomeHub/1.0 (https://github.com/mfmiller-supply-co/sentinel)";
const RAINVIEWER_API_URL: &str = "https://api.rainviewer.com/public/weather-maps.json";
const LOCAL_STATION_PREF_KEY: &str = "weather.local_station_latest_v1";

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

/// NOAA HRRR (3km High-Resolution Rapid Refresh) simulated future composite reflectivity steps.
const HRRR_FORECAST_STEPS: &[(&str, &str, i64, &str)] = &[
    ("hrrr-f0015", "hrrr::refd-F0015-0", 15, "+15m"),
    ("hrrr-f0030", "hrrr::refd-F0030-0", 30, "+30m"),
    ("hrrr-f0045", "hrrr::refd-F0045-0", 45, "+45m"),
    ("hrrr-f0060", "hrrr::refd-F0060-0", 60, "+1h"),
    ("hrrr-f0120", "hrrr::refd-F0120-0", 120, "+2h"),
    ("hrrr-f0180", "hrrr::refd-F0180-0", 180, "+3h"),
    ("hrrr-f0240", "hrrr::refd-F0240-0", 240, "+4h"),
    ("hrrr-f0360", "hrrr::refd-F0360-0", 360, "+6h"),
    ("hrrr-f0480", "hrrr::refd-F0480-0", 480, "+8h"),
    ("hrrr-f0720", "hrrr::refd-F0720-0", 720, "+12h"),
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
    pub forecast_frames: Vec<RadarFrame>,
    pub rainviewer_frames: Vec<RadarFrame>,
    pub satellite_tile_url: String,
    pub satellite_vis_tile_url: String,
    pub echo_tops_tile_url: String,
    pub precip_1h_tile_url: String,
    pub precip_24h_tile_url: String,
    pub nws_hazards_tile_url: String,
    pub basemap_dark_url: String,
    pub basemap_dark_labels_url: String,
    pub basemap_light_url: String,
    pub basemap_light_labels_url: String,
    pub basemap_satellite_url: String,
    pub basemap_topo_url: String,
    pub alerts: Vec<WeatherAlertItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RadarFieldPoint {
    pub lat: f64,
    pub lon: f64,
    pub temp_f: f64,
    pub wind_speed_mph: f64,
    pub wind_dir_deg: f64,
    pub wind_gust_mph: Option<f64>,
    pub weather_code: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RadarFieldResponse {
    pub south: f64,
    pub west: f64,
    pub north: f64,
    pub east: f64,
    pub rows: usize,
    pub cols: usize,
    pub points: Vec<RadarFieldPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherCurrentConditions {
    pub temp_f: f64,
    pub feels_like_f: f64,
    pub humidity_pct: f64,
    pub dew_point_f: Option<f64>,
    pub weather_code: i32,
    pub is_day: bool,
    pub wind_speed_mph: f64,
    pub wind_gust_mph: Option<f64>,
    pub wind_dir_deg: Option<f64>,
    pub pressure_hpa: Option<f64>,
    pub pressure_inhg: Option<f64>,
    pub visibility_mi: Option<f64>,
    pub cloud_cover_pct: Option<f64>,
    pub uv_index: Option<f64>,
    pub precip_in: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherMinutelyPoint {
    pub time: String,
    pub precip_in: f64,
    pub rain_in: Option<f64>,
    pub snowfall_in: Option<f64>,
    pub weather_code: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherHourlyPoint {
    pub time: String,
    pub temp_f: f64,
    pub feels_like_f: Option<f64>,
    pub weather_code: i32,
    pub is_day: bool,
    pub precip_prob_pct: Option<f64>,
    pub precip_in: Option<f64>,
    pub snowfall_in: Option<f64>,
    pub wind_speed_mph: Option<f64>,
    pub wind_gust_mph: Option<f64>,
    pub wind_dir_deg: Option<f64>,
    pub humidity_pct: Option<f64>,
    pub dew_point_f: Option<f64>,
    pub cloud_cover_pct: Option<f64>,
    pub pressure_hpa: Option<f64>,
    pub uv_index: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherDailyPoint {
    pub date: String,
    pub weather_code: i32,
    pub temp_max_f: f64,
    pub temp_min_f: f64,
    pub feels_like_max_f: Option<f64>,
    pub feels_like_min_f: Option<f64>,
    pub sunrise: Option<String>,
    pub sunset: Option<String>,
    pub daylight_seconds: Option<f64>,
    pub sunshine_seconds: Option<f64>,
    pub uv_index_max: Option<f64>,
    pub precip_sum_in: Option<f64>,
    pub snowfall_sum_in: Option<f64>,
    pub precip_hours: Option<f64>,
    pub precip_prob_max_pct: Option<f64>,
    pub wind_speed_max_mph: Option<f64>,
    pub wind_gust_max_mph: Option<f64>,
    pub wind_dir_dominant_deg: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherAqiHourlyPoint {
    pub time: String,
    pub us_aqi: Option<i32>,
    pub pm2_5: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherAirQuality {
    pub us_aqi: Option<i32>,
    pub european_aqi: Option<i32>,
    pub pm2_5: Option<f64>,
    pub pm10: Option<f64>,
    pub ozone: Option<f64>,
    pub nitrogen_dioxide: Option<f64>,
    pub sulphur_dioxide: Option<f64>,
    pub carbon_monoxide: Option<f64>,
    #[serde(default)]
    pub hourly_aqi: Vec<WeatherAqiHourlyPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LocalWeatherStationReading {
    pub station_name: String,
    pub station_type: String,
    pub source_kind: String, // "pws_ingest" | "sentinel_sensor"
    pub is_fresh: bool,
    pub observed_at: String,
    pub age_seconds: i64,
    pub temp_f: Option<f64>,
    pub humidity_pct: Option<f64>,
    pub dew_point_f: Option<f64>,
    pub pressure_inhg: Option<f64>,
    pub pressure_hpa: Option<f64>,
    pub pressure_trend: Option<String>, // "rising" | "steady" | "falling"
    pub wind_speed_mph: Option<f64>,
    pub wind_gust_mph: Option<f64>,
    pub wind_dir_deg: Option<f64>,
    pub rain_rate_in: Option<f64>,
    pub rain_daily_in: Option<f64>,
    pub uv_index: Option<f64>,
    pub solar_radiation_wm2: Option<f64>,
    pub regional_temp_delta_f: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct PersistedLocalStation {
    station_name: String,
    station_type: String,
    observed_at: String,
    temp_f: Option<f64>,
    humidity_pct: Option<f64>,
    pressure_inhg: Option<f64>,
    wind_speed_mph: Option<f64>,
    wind_gust_mph: Option<f64>,
    wind_dir_deg: Option<f64>,
    rain_rate_in: Option<f64>,
    rain_daily_in: Option<f64>,
    uv_index: Option<f64>,
    solar_radiation_wm2: Option<f64>,
    #[serde(default)]
    pressure_history: Vec<(i64, f64)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherForecastResponse {
    pub fetched_at: String,
    pub timezone: String,
    pub latitude: f64,
    pub longitude: f64,
    pub current: WeatherCurrentConditions,
    /// When a fresh local PWS or outdoor sensor is present, overrides current measurements
    /// with your backyard data while preserving regional values in `regional_current`.
    pub regional_current: WeatherCurrentConditions,
    /// Hyperlocal 15-minute precipitation nowcast buckets for the next 2 hours.
    #[serde(default)]
    pub minutely_15: Vec<WeatherMinutelyPoint>,
    /// Regional 3-hour barometric tendency (`"rising"` | `"steady"` | `"falling"`).
    pub regional_pressure_trend: Option<String>,
    pub hourly: Vec<WeatherHourlyPoint>,
    pub daily: Vec<WeatherDailyPoint>,
    pub air_quality: Option<WeatherAirQuality>,
    pub alerts: Vec<WeatherAlertItem>,
    pub local_station: Option<LocalWeatherStationReading>,
    pub outdoor_sensor_count: usize,
}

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

#[derive(Clone)]
struct ForecastBundle {
    timezone: String,
    current: WeatherCurrentConditions,
    minutely_15: Vec<WeatherMinutelyPoint>,
    regional_pressure_trend: Option<String>,
    hourly: Vec<WeatherHourlyPoint>,
    daily: Vec<WeatherDailyPoint>,
    air_quality: Option<WeatherAirQuality>,
}

struct ForecastCacheEntry {
    fetched_at: Instant,
    bundle: ForecastBundle,
}

struct TileCacheEntry {
    cell: Arc<tokio::sync::OnceCell<Result<Bytes, String>>>,
    touched: Instant,
    ttl: Duration,
}

struct WarningsCacheEntry {
    fetched_at: Instant,
    geojson: Value,
}

struct FieldCacheEntry {
    fetched_at: Instant,
    response: RadarFieldResponse,
}

pub struct WeatherRadarCache {
    client: reqwest::Client,
    rainviewer: tokio::sync::Mutex<Option<RainViewerCacheEntry>>,
    alerts: tokio::sync::Mutex<HashMap<(i32, i32), AlertsCacheEntry>>,
    forecasts: tokio::sync::Mutex<HashMap<(i32, i32), ForecastCacheEntry>>,
    warnings: tokio::sync::Mutex<Option<WarningsCacheEntry>>,
    fields: tokio::sync::Mutex<HashMap<(i32, i32, i32, i32), FieldCacheEntry>>,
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
    const FORECAST_TTL: Duration = Duration::from_secs(300);
    const WARNINGS_TTL: Duration = Duration::from_secs(90);
    const FIELD_TTL: Duration = Duration::from_secs(300);
    const RADAR_TILE_TTL: Duration = Duration::from_secs(180);
    const BASEMAP_TILE_TTL: Duration = Duration::from_secs(3600);
    const MAX_TILE_ENTRIES: usize = 1600;
    const MAX_ALERT_CELLS: usize = 32;
    const MAX_FORECAST_CELLS: usize = 24;
    const MAX_FIELD_CELLS: usize = 16;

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
            forecasts: tokio::sync::Mutex::new(HashMap::new()),
            warnings: tokio::sync::Mutex::new(None),
            fields: tokio::sync::Mutex::new(HashMap::new()),
            tiles: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    async fn get_storm_warnings_geojson(&self) -> Value {
        {
            let guard = self.warnings.lock().await;
            if let Some(entry) = guard.as_ref()
                && entry.fetched_at.elapsed() < Self::WARNINGS_TTL
            {
                return entry.geojson.clone();
            }
        }
        let empty = json!({ "type": "FeatureCollection", "features": [] });
        let geojson = match self
            .client
            .get("https://mesonet.agron.iastate.edu/geojson/sbw.geojson")
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.unwrap_or(empty),
            _ => empty,
        };
        let mut guard = self.warnings.lock().await;
        *guard = Some(WarningsCacheEntry {
            fetched_at: Instant::now(),
            geojson: geojson.clone(),
        });
        geojson
    }

    async fn get_surface_field(
        &self,
        south: f64,
        west: f64,
        north: f64,
        east: f64,
    ) -> Result<RadarFieldResponse, String> {
        let s = south.clamp(-80.0, 80.0);
        let n = north.clamp(-80.0, 80.0);
        let w = west.clamp(-179.5, 179.5);
        let e = east.clamp(-179.5, 179.5);
        if n <= s || e <= w {
            return Err("invalid_bounds".to_string());
        }

        let key = (
            (s * 2.0).round() as i32,
            (w * 2.0).round() as i32,
            (n * 2.0).round() as i32,
            (e * 2.0).round() as i32,
        );
        {
            let guard = self.fields.lock().await;
            if let Some(entry) = guard.get(&key)
                && entry.fetched_at.elapsed() < Self::FIELD_TTL
            {
                return Ok(entry.response.clone());
            }
        }

        const ROWS: usize = 5;
        const COLS: usize = 5;
        let mut lats = Vec::with_capacity(ROWS * COLS);
        let mut lons = Vec::with_capacity(ROWS * COLS);
        let mut coords = Vec::with_capacity(ROWS * COLS);

        for r in 0..ROWS {
            let lat = s + (n - s) * (r as f64 / (ROWS - 1) as f64);
            for c in 0..COLS {
                let lon = w + (e - w) * (c as f64 / (COLS - 1) as f64);
                lats.push(format!("{lat:.3}"));
                lons.push(format!("{lon:.3}"));
                coords.push((lat, lon));
            }
        }

        let url = format!(
            "https://api.open-meteo.com/v1/forecast?latitude={}&longitude={}\
             &current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code\
             &temperature_unit=fahrenheit&wind_speed_unit=mph",
            lats.join(","),
            lons.join(",")
        );

        let resp = self
            .client
            .get(&url)
            .send()
            .await
            .map_err(|err| format!("field_request_failed: {err}"))?;
        if !resp.status().is_success() {
            return Err(format!("field_status_{}", resp.status().as_u16()));
        }
        let body = resp
            .json::<Value>()
            .await
            .map_err(|err| format!("field_json_failed: {err}"))?;

        let arr = body
            .as_array()
            .ok_or_else(|| "field_expected_array".to_string())?;
        let mut points = Vec::with_capacity(coords.len());
        for (idx, (lat, lon)) in coords.into_iter().enumerate() {
            let item = arr.get(idx);
            let cur = item.and_then(|v| v.get("current"));
            points.push(RadarFieldPoint {
                lat,
                lon,
                temp_f: cur
                    .and_then(|c| c.get("temperature_2m"))
                    .and_then(Value::as_f64)
                    .unwrap_or(50.0),
                wind_speed_mph: cur
                    .and_then(|c| c.get("wind_speed_10m"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                wind_dir_deg: cur
                    .and_then(|c| c.get("wind_direction_10m"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                wind_gust_mph: cur
                    .and_then(|c| c.get("wind_gusts_10m"))
                    .and_then(Value::as_f64),
                weather_code: cur
                    .and_then(|c| c.get("weather_code"))
                    .and_then(Value::as_i64)
                    .unwrap_or(0) as i32,
            });
        }

        let response = RadarFieldResponse {
            south: s,
            west: w,
            north: n,
            east: e,
            rows: ROWS,
            cols: COLS,
            points,
        };

        let mut guard = self.fields.lock().await;
        if guard.len() >= Self::MAX_FIELD_CELLS
            && let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| *k)
        {
            guard.remove(&oldest);
        }
        guard.insert(
            key,
            FieldCacheEntry {
                fetched_at: Instant::now(),
                response: response.clone(),
            },
        );
        Ok(response)
    }

    async fn get_forecast_bundle(&self, lat: f64, lon: f64) -> Result<ForecastBundle, String> {
        let cell_key = ((lat * 20.0).round() as i32, (lon * 20.0).round() as i32);
        {
            let guard = self.forecasts.lock().await;
            if let Some(entry) = guard.get(&cell_key)
                && entry.fetched_at.elapsed() < Self::FORECAST_TTL
            {
                return Ok(entry.bundle.clone());
            }
        }

        let forecast_url = format!(
            "https://api.open-meteo.com/v1/forecast?latitude={lat:.4}&longitude={lon:.4}\
             &current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,dew_point_2m,visibility,uv_index\
             &minutely_15=precipitation,rain,snowfall,weather_code&forecast_minutely_15=12\
             &hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,relative_humidity_2m,dew_point_2m,cloud_cover,pressure_msl,uv_index,is_day\
             &daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,daylight_duration,sunshine_duration,uv_index_max,precipitation_sum,snowfall_sum,precipitation_hours,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant\
             &temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto&forecast_days=10"
        );
        let aqi_url = format!(
            "https://air-quality-api.open-meteo.com/v1/air-quality?latitude={lat:.4}&longitude={lon:.4}\
             &current=us_aqi,european_aqi,pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone\
             &hourly=us_aqi,pm2_5&forecast_days=2&timezone=auto"
        );

        let (forecast_res, aqi_res) = tokio::join!(
            self.client.get(&forecast_url).send(),
            self.client.get(&aqi_url).send()
        );

        let resp = forecast_res.map_err(|e| format!("open_meteo_request_failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("open_meteo_status_{}", resp.status().as_u16()));
        }
        let forecast_json = resp
            .json::<Value>()
            .await
            .map_err(|e| format!("open_meteo_json_failed: {e}"))?;

        let mut bundle = parse_open_meteo_forecast(&forecast_json)?;

        bundle.air_quality = match aqi_res {
            Ok(r) if r.status().is_success() => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| parse_open_meteo_aqi(&v)),
            _ => None,
        };

        let mut guard = self.forecasts.lock().await;
        if guard.len() >= Self::MAX_FORECAST_CELLS
            && let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| *k)
        {
            guard.remove(&oldest);
        }
        guard.insert(
            cell_key,
            ForecastCacheEntry {
                fetched_at: Instant::now(),
                bundle: bundle.clone(),
            },
        );

        Ok(bundle)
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
                return Some(format!("{}{path}/256/{z}/{x}/{y}/6/1_1.png", entry.host));
            }
        }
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
            Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                Ok(json) => parse_nws_alerts(&json),
                Err(_) => Vec::new(),
            },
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

fn parse_open_meteo_forecast(json: &Value) -> Result<ForecastBundle, String> {
    let timezone = json
        .get("timezone")
        .and_then(Value::as_str)
        .unwrap_or("UTC")
        .to_string();

    let cur = json
        .get("current")
        .ok_or_else(|| "open_meteo_missing_current".to_string())?;
    let pressure_hpa = cur.get("pressure_msl").and_then(Value::as_f64);
    let pressure_inhg = pressure_hpa.map(|hpa| (hpa * 0.0295299830714 * 100.0).round() / 100.0);
    let visibility_mi = cur
        .get("visibility")
        .and_then(Value::as_f64)
        .map(|m| ((m / 1609.344) * 10.0).round() / 10.0);

    let current = WeatherCurrentConditions {
        temp_f: cur
            .get("temperature_2m")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        feels_like_f: cur
            .get("apparent_temperature")
            .and_then(Value::as_f64)
            .unwrap_or_else(|| {
                cur.get("temperature_2m")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
            }),
        humidity_pct: cur
            .get("relative_humidity_2m")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        dew_point_f: cur.get("dew_point_2m").and_then(Value::as_f64),
        weather_code: cur.get("weather_code").and_then(Value::as_i64).unwrap_or(0) as i32,
        is_day: cur.get("is_day").and_then(Value::as_i64).unwrap_or(1) == 1,
        wind_speed_mph: cur
            .get("wind_speed_10m")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        wind_gust_mph: cur.get("wind_gusts_10m").and_then(Value::as_f64),
        wind_dir_deg: cur.get("wind_direction_10m").and_then(Value::as_f64),
        pressure_hpa,
        pressure_inhg,
        visibility_mi,
        cloud_cover_pct: cur.get("cloud_cover").and_then(Value::as_f64),
        uv_index: cur.get("uv_index").and_then(Value::as_f64),
        precip_in: cur.get("precipitation").and_then(Value::as_f64),
    };

    let current_time_str = cur.get("time").and_then(Value::as_str).unwrap_or("");
    let mut hourly = Vec::new();
    if let Some(h) = json.get("hourly")
        && let Some(times) = h.get("time").and_then(Value::as_array)
    {
        let arr_f64 = |key: &str, idx: usize| -> Option<f64> {
            h.get(key)
                .and_then(Value::as_array)
                .and_then(|a| a.get(idx))
                .and_then(Value::as_f64)
        };
        let arr_i64 = |key: &str, idx: usize| -> Option<i64> {
            h.get(key)
                .and_then(Value::as_array)
                .and_then(|a| a.get(idx))
                .and_then(Value::as_i64)
        };

        // Start from the current local hour prefix (YYYY-MM-DDTHH)
        let cur_hour_prefix = if current_time_str.len() >= 13 {
            &current_time_str[..13]
        } else {
            ""
        };
        let start_idx = if !cur_hour_prefix.is_empty() {
            times
                .iter()
                .position(|t| {
                    t.as_str()
                        .is_some_and(|s| s.len() >= 13 && &s[..13] >= cur_hour_prefix)
                })
                .unwrap_or(0)
        } else {
            0
        };

        for idx in start_idx..(start_idx + 48).min(times.len()) {
            let Some(t_str) = times.get(idx).and_then(Value::as_str) else {
                continue;
            };
            hourly.push(WeatherHourlyPoint {
                time: t_str.to_string(),
                temp_f: arr_f64("temperature_2m", idx).unwrap_or(current.temp_f),
                feels_like_f: arr_f64("apparent_temperature", idx),
                weather_code: arr_i64("weather_code", idx).unwrap_or(0) as i32,
                is_day: arr_i64("is_day", idx).unwrap_or(1) == 1,
                precip_prob_pct: arr_f64("precipitation_probability", idx),
                precip_in: arr_f64("precipitation", idx),
                snowfall_in: arr_f64("snowfall", idx),
                wind_speed_mph: arr_f64("wind_speed_10m", idx),
                wind_gust_mph: arr_f64("wind_gusts_10m", idx),
                wind_dir_deg: arr_f64("wind_direction_10m", idx),
                humidity_pct: arr_f64("relative_humidity_2m", idx),
                dew_point_f: arr_f64("dew_point_2m", idx),
                cloud_cover_pct: arr_f64("cloud_cover", idx),
                pressure_hpa: arr_f64("pressure_msl", idx),
                uv_index: arr_f64("uv_index", idx),
            });
        }
    }

    let mut minutely_15 = Vec::new();
    if let Some(m) = json.get("minutely_15")
        && let Some(times) = m.get("time").and_then(Value::as_array)
    {
        let arr_f64 = |key: &str, idx: usize| -> Option<f64> {
            m.get(key)
                .and_then(Value::as_array)
                .and_then(|a| a.get(idx))
                .and_then(Value::as_f64)
        };
        let arr_i64 = |key: &str, idx: usize| -> Option<i64> {
            m.get(key)
                .and_then(Value::as_array)
                .and_then(|a| a.get(idx))
                .and_then(Value::as_i64)
        };
        let start_idx = if current_time_str.len() >= 16 {
            let prefix = &current_time_str[..16];
            times
                .iter()
                .position(|t| {
                    t.as_str()
                        .is_some_and(|s| s.len() >= 16 && &s[..16] >= prefix)
                })
                .unwrap_or(0)
        } else {
            0
        };
        for idx in start_idx..(start_idx + 8).min(times.len()) {
            let Some(t_str) = times.get(idx).and_then(Value::as_str) else {
                continue;
            };
            minutely_15.push(WeatherMinutelyPoint {
                time: t_str.to_string(),
                precip_in: arr_f64("precipitation", idx).unwrap_or(0.0).max(0.0),
                rain_in: arr_f64("rain", idx),
                snowfall_in: arr_f64("snowfall", idx),
                weather_code: arr_i64("weather_code", idx).map(|v| v as i32),
            });
        }
    }

    // Compute 3-hour regional barometric tendency from hourly pressure_msl
    let regional_pressure_trend = match (
        current
            .pressure_hpa
            .or_else(|| hourly.first().and_then(|h| h.pressure_hpa)),
        hourly.get(3).and_then(|h| h.pressure_hpa),
    ) {
        (Some(now_hpa), Some(later_hpa)) => {
            let delta = later_hpa - now_hpa;
            if delta >= 1.2 {
                Some("rising".to_string())
            } else if delta <= -1.2 {
                Some("falling".to_string())
            } else {
                Some("steady".to_string())
            }
        }
        _ => None,
    };

    let mut daily = Vec::new();
    if let Some(d) = json.get("daily")
        && let Some(dates) = d.get("time").and_then(Value::as_array)
    {
        let arr_f64 = |key: &str, idx: usize| -> Option<f64> {
            d.get(key)
                .and_then(Value::as_array)
                .and_then(|a| a.get(idx))
                .and_then(Value::as_f64)
        };
        let arr_i64 = |key: &str, idx: usize| -> Option<i64> {
            d.get(key)
                .and_then(Value::as_array)
                .and_then(|a| a.get(idx))
                .and_then(Value::as_i64)
        };
        let arr_str = |key: &str, idx: usize| -> Option<String> {
            d.get(key)
                .and_then(Value::as_array)
                .and_then(|a| a.get(idx))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        };

        for idx in 0..dates.len() {
            let Some(date_str) = dates.get(idx).and_then(Value::as_str) else {
                continue;
            };
            daily.push(WeatherDailyPoint {
                date: date_str.to_string(),
                weather_code: arr_i64("weather_code", idx).unwrap_or(0) as i32,
                temp_max_f: arr_f64("temperature_2m_max", idx).unwrap_or(current.temp_f),
                temp_min_f: arr_f64("temperature_2m_min", idx).unwrap_or(current.temp_f),
                feels_like_max_f: arr_f64("apparent_temperature_max", idx),
                feels_like_min_f: arr_f64("apparent_temperature_min", idx),
                sunrise: arr_str("sunrise", idx),
                sunset: arr_str("sunset", idx),
                daylight_seconds: arr_f64("daylight_duration", idx),
                sunshine_seconds: arr_f64("sunshine_duration", idx),
                uv_index_max: arr_f64("uv_index_max", idx),
                precip_sum_in: arr_f64("precipitation_sum", idx),
                snowfall_sum_in: arr_f64("snowfall_sum", idx),
                precip_hours: arr_f64("precipitation_hours", idx),
                precip_prob_max_pct: arr_f64("precipitation_probability_max", idx),
                wind_speed_max_mph: arr_f64("wind_speed_10m_max", idx),
                wind_gust_max_mph: arr_f64("wind_gusts_10m_max", idx),
                wind_dir_dominant_deg: arr_f64("wind_direction_10m_dominant", idx),
            });
        }
    }

    Ok(ForecastBundle {
        timezone,
        current,
        minutely_15,
        regional_pressure_trend,
        hourly,
        daily,
        air_quality: None,
    })
}

fn parse_open_meteo_aqi(json: &Value) -> Option<WeatherAirQuality> {
    let cur = json.get("current")?;
    let cur_time = cur.get("time").and_then(Value::as_str).unwrap_or("");
    let mut hourly_aqi = Vec::new();
    if let Some(h) = json.get("hourly")
        && let Some(times) = h.get("time").and_then(Value::as_array)
    {
        let start_idx = if cur_time.len() >= 13 {
            let prefix = &cur_time[..13];
            times
                .iter()
                .position(|t| {
                    t.as_str()
                        .is_some_and(|s| s.len() >= 13 && &s[..13] >= prefix)
                })
                .unwrap_or(0)
        } else {
            0
        };
        let aqi_arr = h.get("us_aqi").and_then(Value::as_array);
        let pm25_arr = h.get("pm2_5").and_then(Value::as_array);
        for idx in start_idx..(start_idx + 24).min(times.len()) {
            let Some(t_str) = times.get(idx).and_then(Value::as_str) else {
                continue;
            };
            hourly_aqi.push(WeatherAqiHourlyPoint {
                time: t_str.to_string(),
                us_aqi: aqi_arr
                    .and_then(|a| a.get(idx))
                    .and_then(Value::as_i64)
                    .map(|v| v as i32),
                pm2_5: pm25_arr.and_then(|a| a.get(idx)).and_then(Value::as_f64),
            });
        }
    }
    Some(WeatherAirQuality {
        us_aqi: cur.get("us_aqi").and_then(Value::as_i64).map(|v| v as i32),
        european_aqi: cur
            .get("european_aqi")
            .and_then(Value::as_i64)
            .map(|v| v as i32),
        pm2_5: cur.get("pm2_5").and_then(Value::as_f64),
        pm10: cur.get("pm10").and_then(Value::as_f64),
        ozone: cur.get("ozone").and_then(Value::as_f64),
        nitrogen_dioxide: cur.get("nitrogen_dioxide").and_then(Value::as_f64),
        sulphur_dioxide: cur.get("sulphur_dioxide").and_then(Value::as_f64),
        carbon_monoxide: cur.get("carbon_monoxide").and_then(Value::as_f64),
        hourly_aqi,
    })
}

fn compute_dew_point_f(temp_f: f64, rh_pct: f64) -> Option<f64> {
    if !(1.0..=100.0).contains(&rh_pct) {
        return None;
    }
    let temp_c = (temp_f - 32.0) * 5.0 / 9.0;
    let a = 17.625;
    let b = 243.04;
    let gamma = (rh_pct / 100.0).ln() + (a * temp_c) / (b + temp_c);
    let dp_c = (b * gamma) / (a - gamma);
    let dp_f = dp_c * 9.0 / 5.0 + 32.0;
    Some((dp_f * 10.0).round() / 10.0)
}

fn compute_pressure_trend(history: &[(i64, f64)]) -> Option<String> {
    if history.len() < 2 {
        return Some("steady".to_string());
    }
    let first = history.first()?.1;
    let last = history.last()?.1;
    let delta = last - first;
    if delta >= 0.03 {
        Some("rising".to_string())
    } else if delta <= -0.03 {
        Some("falling".to_string())
    } else {
        Some("steady".to_string())
    }
}

fn parse_station_ingest_payload(
    content_type: &str,
    body: &[u8],
) -> Result<PersistedLocalStation, String> {
    let mut map: HashMap<String, String> = HashMap::new();
    let mut json_obj: Option<serde_json::Map<String, Value>> = None;

    if content_type.contains("application/x-www-form-urlencoded")
        || (!body.is_empty() && body[0] != b'{' && body.contains(&b'='))
    {
        let raw = std::str::from_utf8(body).map_err(|_| "invalid_utf8_form_body".to_string())?;
        for pair in raw.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                let key = percent_decode_form(k).to_ascii_lowercase();
                let val = percent_decode_form(v);
                map.insert(key, val);
            }
        }
    } else {
        let parsed: Value =
            serde_json::from_slice(body).map_err(|e| format!("invalid_json_body: {e}"))?;
        let obj = parsed
            .as_object()
            .ok_or_else(|| "expected_json_object".to_string())?
            .clone();
        json_obj = Some(obj);
    }

    let get_f64 = |keys: &[&str]| -> Option<f64> {
        for &k in keys {
            if let Some(obj) = json_obj.as_ref()
                && let Some(v) = obj.get(k)
            {
                if let Some(n) = v.as_f64()
                    && n.is_finite()
                {
                    return Some(n);
                }
                if let Some(s) = v.as_str()
                    && let Ok(n) = s.trim().parse::<f64>()
                    && n.is_finite()
                {
                    return Some(n);
                }
            }
            if let Some(s) = map.get(k)
                && let Ok(n) = s.trim().parse::<f64>()
                && n.is_finite()
            {
                return Some(n);
            }
        }
        None
    };

    let get_str = |keys: &[&str]| -> Option<String> {
        for &k in keys {
            if let Some(obj) = json_obj.as_ref()
                && let Some(s) = obj.get(k).and_then(Value::as_str)
            {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
            if let Some(s) = map.get(k) {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        None
    };

    let temp_f = get_f64(&["temp_f", "tempf", "temperature_f"])
        .or_else(|| get_f64(&["temp_c", "tempc", "temperature_c"]).map(|c| c * 9.0 / 5.0 + 32.0));
    let humidity_pct = get_f64(&["humidity_pct", "humidity", "relative_humidity"]);
    let pressure_inhg = get_f64(&["pressure_inhg", "baromrelin", "baromabsin"]).or_else(|| {
        get_f64(&["pressure_hpa", "pressure_mb"])
            .map(|hpa| (hpa * 0.0295299830714 * 100.0).round() / 100.0)
    });
    let wind_speed_mph = get_f64(&["wind_speed_mph", "windspeedmph"])
        .or_else(|| get_f64(&["wind_speed_ms"]).map(|ms| (ms * 2.236936 * 10.0).round() / 10.0));
    let wind_gust_mph = get_f64(&["wind_gust_mph", "windgustmph"])
        .or_else(|| get_f64(&["wind_gust_ms"]).map(|ms| (ms * 2.236936 * 10.0).round() / 10.0));
    let wind_dir_deg = get_f64(&["wind_dir_deg", "winddir", "wind_direction"]);
    let rain_rate_in = get_f64(&["rain_rate_in", "rainratein", "hourlyrainin"]);
    let rain_daily_in = get_f64(&["rain_daily_in", "dailyrainin"]);
    let uv_index = get_f64(&["uv_index", "uv"]);
    let solar_radiation_wm2 = get_f64(&["solar_radiation_wm2", "solarradiation"]);

    if temp_f.is_none()
        && humidity_pct.is_none()
        && pressure_inhg.is_none()
        && wind_speed_mph.is_none()
        && rain_rate_in.is_none()
    {
        return Err(
            "Provide at least one measurement (e.g. temp_f/tempf, humidity, pressure_inhg/baromrelin, wind_speed_mph/windspeedmph)"
                .to_string(),
        );
    }

    let station_type = get_str(&["station_type", "stationtype", "model"])
        .unwrap_or_else(|| "Personal Weather Station".to_string());
    let station_name = get_str(&["station_name", "name", "passkey_label"])
        .unwrap_or_else(|| "Backyard Station".to_string());

    Ok(PersistedLocalStation {
        station_name,
        station_type,
        observed_at: Utc::now().to_rfc3339(),
        temp_f: temp_f.map(|v| (v * 10.0).round() / 10.0),
        humidity_pct: humidity_pct.map(|v| (v * 10.0).round() / 10.0),
        pressure_inhg: pressure_inhg.map(|v| (v * 100.0).round() / 100.0),
        wind_speed_mph: wind_speed_mph.map(|v| (v * 10.0).round() / 10.0),
        wind_gust_mph: wind_gust_mph.map(|v| (v * 10.0).round() / 10.0),
        wind_dir_deg,
        rain_rate_in,
        rain_daily_in,
        uv_index,
        solar_radiation_wm2,
        pressure_history: Vec::new(),
    })
}

fn percent_decode_form(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3])
                    && let Ok(val) = u8::from_str_radix(hex_str, 16)
                {
                    out.push(val);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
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

fn parse_nws_alerts(json: &Value) -> Vec<WeatherAlertItem> {
    let Some(features) = json.get("features").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for feat in features.iter().take(6) {
        let Some(props) = feat.get("properties") else {
            continue;
        };
        let event = props
            .get("event")
            .and_then(Value::as_str)
            .unwrap_or("Weather Alert")
            .trim()
            .to_string();
        if event.is_empty() {
            continue;
        }
        let id = props
            .get("id")
            .and_then(Value::as_str)
            .or_else(|| feat.get("id").and_then(Value::as_str))
            .unwrap_or(&event)
            .to_string();
        let severity = props
            .get("severity")
            .and_then(Value::as_str)
            .unwrap_or("Moderate")
            .to_string();
        let urgency = props
            .get("urgency")
            .and_then(Value::as_str)
            .unwrap_or("Expected")
            .to_string();
        let headline = props
            .get("headline")
            .and_then(Value::as_str)
            .unwrap_or(&event)
            .trim()
            .to_string();
        let description = props
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let instruction = props
            .get("instruction")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let area_desc = props
            .get("areaDesc")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let effective = props
            .get("effective")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let expires = props
            .get("expires")
            .and_then(Value::as_str)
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

fn build_hrrr_forecast_frames(now_sec: i64) -> Vec<RadarFrame> {
    let snapped = (now_sec / 900) * 900;
    HRRR_FORECAST_STEPS
        .iter()
        .map(|(id, _iem_layer, mins_ahead, label)| RadarFrame {
            id: (*id).to_string(),
            timestamp: snapped + mins_ahead * 60,
            kind: "forecast".to_string(),
            label: (*label).to_string(),
            tile_url: format!("/api/v1/weather/radar/tile/{id}/{{z}}/{{x}}/{{y}}"),
        })
        .collect()
}

/// Convert Web Mercator XYZ tile indices into an EPSG:3857 `(minx, miny, maxx, maxy)` bounding box.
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

async fn resolve_local_station_and_sensors(
    state: &ApiState,
    actor: &sentinel_core::ActorContext,
    regional_temp_f: f64,
) -> (Option<LocalWeatherStationReading>, usize) {
    let now = Utc::now();

    // 1. Check persisted PWS ingest reading first
    let persisted = state
        .app
        .store()
        .get_preference(LOCAL_STATION_PREF_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value::<PersistedLocalStation>(v).ok());

    // 2. Scan Sentinel resources for paired outdoor weather sensors (HomeKit/Matter/Tempest/etc.)
    let mut outdoor_sensors = Vec::new();
    if let Ok(resources) = state.app.list_resources(actor).await {
        for r in resources {
            if r.kind != ResourceKind::Sensor {
                continue;
            }
            let lower = r.name.to_ascii_lowercase();
            let is_outdoor_named = lower.contains("outdoor")
                || lower.contains("outside")
                || lower.contains("backyard")
                || lower.contains("weather")
                || lower.contains("patio")
                || lower.contains("deck")
                || lower.contains("porch")
                || lower.contains("tempest")
                || lower.contains("ecowitt")
                || lower.contains("ambient");
            let has_weather_field = r.state.get("barometric_pressure").is_some()
                || r.state.get("pressure_inhg").is_some()
                || r.state.get("wind_speed_mph").is_some()
                || r.state.get("rain_rate_in").is_some()
                || r.state.get("uv_index").is_some();
            if (is_outdoor_named || has_weather_field)
                && (r.state.get("current_temp_f").is_some()
                    || r.state.get("temp_f").is_some()
                    || r.state.get("humidity").is_some()
                    || has_weather_field)
            {
                outdoor_sensors.push(r);
            }
        }
    }
    let outdoor_sensor_count = outdoor_sensors.len();

    if let Some(st) = persisted {
        let observed_dt = DateTime::parse_from_rfc3339(&st.observed_at)
            .map(|dt| dt.with_timezone(&Utc))
            .unwrap_or(now);
        let age_seconds = (now - observed_dt).num_seconds().max(0);
        let is_fresh = age_seconds <= 1200; // 20 minutes
        let dew_point_f = match (st.temp_f, st.humidity_pct) {
            (Some(t), Some(h)) => compute_dew_point_f(t, h),
            _ => None,
        };
        let pressure_hpa = st
            .pressure_inhg
            .map(|inhg| (inhg / 0.0295299830714 * 10.0).round() / 10.0);
        let regional_temp_delta_f = st
            .temp_f
            .map(|t| ((t - regional_temp_f) * 10.0).round() / 10.0);
        let reading = LocalWeatherStationReading {
            station_name: st.station_name,
            station_type: st.station_type,
            source_kind: "pws_ingest".to_string(),
            is_fresh,
            observed_at: st.observed_at,
            age_seconds,
            temp_f: st.temp_f,
            humidity_pct: st.humidity_pct,
            dew_point_f,
            pressure_inhg: st.pressure_inhg,
            pressure_hpa,
            pressure_trend: compute_pressure_trend(&st.pressure_history),
            wind_speed_mph: st.wind_speed_mph,
            wind_gust_mph: st.wind_gust_mph,
            wind_dir_deg: st.wind_dir_deg,
            rain_rate_in: st.rain_rate_in,
            rain_daily_in: st.rain_daily_in,
            uv_index: st.uv_index,
            solar_radiation_wm2: st.solar_radiation_wm2,
            regional_temp_delta_f,
        };
        return (Some(reading), outdoor_sensor_count);
    }

    if let Some(sensor) = outdoor_sensors.first() {
        let temp_f = sensor
            .state
            .get("current_temp_f")
            .or_else(|| sensor.state.get("temp_f"))
            .and_then(Value::as_f64);
        let humidity_pct = sensor
            .state
            .get("humidity")
            .or_else(|| sensor.state.get("humidity_pct"))
            .and_then(Value::as_f64);
        let pressure_inhg = sensor.state.get("pressure_inhg").and_then(Value::as_f64);
        let wind_speed_mph = sensor.state.get("wind_speed_mph").and_then(Value::as_f64);
        let wind_gust_mph = sensor.state.get("wind_gust_mph").and_then(Value::as_f64);
        let wind_dir_deg = sensor.state.get("wind_dir_deg").and_then(Value::as_f64);
        let rain_rate_in = sensor.state.get("rain_rate_in").and_then(Value::as_f64);
        let rain_daily_in = sensor.state.get("rain_daily_in").and_then(Value::as_f64);
        let uv_index = sensor.state.get("uv_index").and_then(Value::as_f64);
        let observed_dt = sensor.last_seen_at.unwrap_or(now);
        let age_seconds = (now - observed_dt).num_seconds().max(0);
        let reading = LocalWeatherStationReading {
            station_name: sensor.name.clone(),
            station_type: sensor
                .model
                .clone()
                .unwrap_or_else(|| "Outdoor Sensor".to_string()),
            source_kind: "sentinel_sensor".to_string(),
            is_fresh: age_seconds <= 1200,
            observed_at: observed_dt.to_rfc3339(),
            age_seconds,
            temp_f,
            humidity_pct,
            dew_point_f: match (temp_f, humidity_pct) {
                (Some(t), Some(h)) => compute_dew_point_f(t, h),
                _ => None,
            },
            pressure_inhg,
            pressure_hpa: pressure_inhg.map(|inhg| (inhg / 0.0295299830714 * 10.0).round() / 10.0),
            pressure_trend: Some("steady".to_string()),
            wind_speed_mph,
            wind_gust_mph,
            wind_dir_deg,
            rain_rate_in,
            rain_daily_in,
            uv_index,
            solar_radiation_wm2: None,
            regional_temp_delta_f: temp_f.map(|t| ((t - regional_temp_f) * 10.0).round() / 10.0),
        };
        return (Some(reading), outdoor_sensor_count);
    }

    (None, 0)
}

async fn get_weather_forecast(
    State(state): State<ApiState>,
    Extension(radar_cache): Extension<Arc<WeatherRadarCache>>,
    headers: HeaderMap,
    Query(query): Query<ForecastQuery>,
) -> Result<Response, ApiError> {
    let (actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;

    if !query.lat.is_finite()
        || !query.lon.is_finite()
        || !(-90.0..=90.0).contains(&query.lat)
        || !(-180.0..=180.0).contains(&query.lon)
    {
        return Err(ApiError::bad_request(
            "Invalid latitude/longitude coordinates",
            correlation_id,
        ));
    }

    let (forecast_res, alerts) = tokio::join!(
        radar_cache.get_forecast_bundle(query.lat, query.lon),
        radar_cache.get_nws_alerts(query.lat, query.lon)
    );

    let bundle = forecast_res.map_err(|e| ApiError::internal(e, correlation_id))?;
    let regional_current = bundle.current.clone();

    let allow_local = query.use_local_station.unwrap_or(true);
    let (local_station, outdoor_sensor_count) = if allow_local {
        resolve_local_station_and_sensors(&state, &actor, regional_current.temp_f).await
    } else {
        (None, 0)
    };

    // Blend hyper-local station telemetry into `current` whenever the local station is fresh
    let mut current = regional_current.clone();
    if let Some(st) = local_station.as_ref()
        && st.is_fresh
    {
        if let Some(t) = st.temp_f {
            current.temp_f = t;
        }
        if let Some(h) = st.humidity_pct {
            current.humidity_pct = h;
        }
        if let Some(dp) = st.dew_point_f {
            current.dew_point_f = Some(dp);
        }
        if let Some(p_inhg) = st.pressure_inhg {
            current.pressure_inhg = Some(p_inhg);
            current.pressure_hpa = st.pressure_hpa;
        }
        if let Some(ws) = st.wind_speed_mph {
            current.wind_speed_mph = ws;
        }
        if let Some(wg) = st.wind_gust_mph {
            current.wind_gust_mph = Some(wg);
        }
        if let Some(wd) = st.wind_dir_deg {
            current.wind_dir_deg = Some(wd);
        }
        if let Some(uv) = st.uv_index {
            current.uv_index = Some(uv);
        }
        if let Some(rr) = st.rain_rate_in {
            current.precip_in = Some(rr);
        }
    }

    let mut resp = Json(WeatherForecastResponse {
        fetched_at: Utc::now().to_rfc3339(),
        timezone: bundle.timezone,
        latitude: query.lat,
        longitude: query.lon,
        current,
        regional_current,
        minutely_15: bundle.minutely_15,
        regional_pressure_trend: bundle.regional_pressure_trend,
        hourly: bundle.hourly,
        daily: bundle.daily,
        air_quality: bundle.air_quality,
        alerts,
        local_station,
        outdoor_sensor_count,
    })
    .into_response();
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
    let (_actor, correlation_id) = authenticate(&state, &headers, &Method::POST).await?;

    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json");

    let mut reading = parse_station_ingest_payload(content_type, &body)
        .map_err(|msg| ApiError::bad_request(msg, correlation_id.clone()))?;

    // Preserve rolling 24-sample pressure history (last 3 hours) for barometric trend
    let mut history: Vec<(i64, f64)> = state
        .app
        .store()
        .get_preference(LOCAL_STATION_PREF_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value::<PersistedLocalStation>(v).ok())
        .map(|prev| prev.pressure_history)
        .unwrap_or_default();

    let now_ts = Utc::now().timestamp();
    history.retain(|(ts, _)| now_ts - *ts <= 3 * 3600);
    if let Some(p) = reading.pressure_inhg {
        history.push((now_ts, p));
        if history.len() > 36 {
            let drain = history.len() - 36;
            history.drain(0..drain);
        }
    }
    reading.pressure_history = history;

    let serialized = serde_json::to_value(&reading).map_err(|e| {
        ApiError::internal(format!("serialize_failed: {e}"), correlation_id.clone())
    })?;

    state
        .app
        .store()
        .set_preference(LOCAL_STATION_PREF_KEY.to_string(), serialized)
        .await
        .map_err(|e| ApiError::internal(format!("save_failed: {e}"), correlation_id))?;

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
    let (_actor, correlation_id) = authenticate(&state, &headers, &Method::DELETE).await?;
    state
        .app
        .store()
        .set_preference(LOCAL_STATION_PREF_KEY.to_string(), Value::Null)
        .await
        .map_err(|e| ApiError::internal(format!("clear_failed: {e}"), correlation_id))?;
    Ok(Json(json!({ "cleared": true })))
}

async fn get_weather_radar_meta(
    State(state): State<ApiState>,
    Extension(radar_cache): Extension<Arc<WeatherRadarCache>>,
    headers: HeaderMap,
    Query(query): Query<RadarMetaQuery>,
) -> Result<Response, ApiError> {
    let (_actor, _correlation_id) = authenticate(&state, &headers, &Method::GET).await?;

    let now_sec = Utc::now().timestamp();
    let nexrad_frames = build_nexrad_frames(now_sec);
    let forecast_frames = build_hrrr_forecast_frames(now_sec);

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

    let mut resp = Json(WeatherRadarMetaResponse {
        generated_at: now_sec,
        default_source,
        nexrad_available: in_conus,
        nexrad_frames,
        forecast_frames,
        rainviewer_frames,
        satellite_tile_url: "/api/v1/weather/radar/tile/goes-ir/{z}/{x}/{y}?v=2".to_string(),
        satellite_vis_tile_url: "/api/v1/weather/radar/tile/goes-vis/{z}/{x}/{y}".to_string(),
        echo_tops_tile_url: "/api/v1/weather/radar/tile/nexrad-eet/{z}/{x}/{y}".to_string(),
        precip_1h_tile_url: "/api/v1/weather/radar/tile/mrms-p1h/{z}/{x}/{y}".to_string(),
        precip_24h_tile_url: "/api/v1/weather/radar/tile/mrms-p24h/{z}/{x}/{y}".to_string(),
        nws_hazards_tile_url: "/api/v1/weather/radar/tile/nws-hazards/{z}/{x}/{y}".to_string(),
        basemap_dark_url: "/api/v1/weather/radar/tile/basemap-dark/{z}/{x}/{y}?v=2".to_string(),
        basemap_dark_labels_url: "/api/v1/weather/radar/tile/basemap-labels-dark/{z}/{x}/{y}?v=2"
            .to_string(),
        basemap_light_url: "/api/v1/weather/radar/tile/basemap-light/{z}/{x}/{y}?v=2".to_string(),
        basemap_light_labels_url: "/api/v1/weather/radar/tile/basemap-labels-light/{z}/{x}/{y}?v=2"
            .to_string(),
        basemap_satellite_url: "/api/v1/weather/radar/tile/basemap-satellite/{z}/{x}/{y}"
            .to_string(),
        basemap_topo_url: "/api/v1/weather/radar/tile/basemap-topo/{z}/{x}/{y}".to_string(),
        alerts,
    })
    .into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=120, stale-while-revalidate=240"),
    );
    Ok(resp)
}

async fn get_weather_radar_warnings(
    State(state): State<ApiState>,
    Extension(radar_cache): Extension<Arc<WeatherRadarCache>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let (_actor, _correlation_id) = authenticate(&state, &headers, &Method::GET).await?;
    let mut resp = Json(radar_cache.get_storm_warnings_geojson().await).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=60, stale-while-revalidate=120"),
    );
    Ok(resp)
}

async fn get_weather_radar_field(
    State(state): State<ApiState>,
    Extension(radar_cache): Extension<Arc<WeatherRadarCache>>,
    headers: HeaderMap,
    Query(query): Query<RadarFieldQuery>,
) -> Result<Json<RadarFieldResponse>, ApiError> {
    let (_actor, correlation_id) = authenticate(&state, &headers, &Method::GET).await?;
    if !query.south.is_finite()
        || !query.west.is_finite()
        || !query.north.is_finite()
        || !query.east.is_finite()
    {
        return Err(ApiError::bad_request(
            "Invalid viewport bounds",
            correlation_id,
        ));
    }
    let field = radar_cache
        .get_surface_field(query.south, query.west, query.north, query.east)
        .await
        .map_err(|e| ApiError::internal(e, correlation_id))?;
    Ok(Json(field))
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

    let (upstream_url, ttl, cache_max_age, transparent_on_missing, content_type) = match params
        .layer
        .as_str()
    {
        // Esri / ArcGIS World Dark & Light Gray Canvas (100% free, zero API key, split base + labels-above-radar)
        // Note: ArcGIS MapServer REST tile order is {z}/{y}/{x}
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
            let Some((_, iem_layer, _, _)) = HRRR_FORECAST_STEPS
                .iter()
                .find(|(id, _, _, _)| *id == layer)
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
                "image/png",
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

    #[test]
    fn parses_ecowitt_form_and_json_pws_payloads() -> Result<(), String> {
        let form = b"stationtype=GW2000A&tempf=42.6&humidity=68&baromrelin=30.12&windspeedmph=6.4&windgustmph=11.2&winddir=245&rainratein=0.04&dailyrainin=0.18&uv=2";
        let parsed = parse_station_ingest_payload("application/x-www-form-urlencoded", form)?;
        assert_eq!(parsed.station_type, "GW2000A");
        assert_eq!(parsed.temp_f, Some(42.6));
        assert_eq!(parsed.humidity_pct, Some(68.0));
        assert_eq!(parsed.pressure_inhg, Some(30.12));
        assert_eq!(parsed.wind_speed_mph, Some(6.4));

        let json_body = br#"{"station_name":"Backyard Tempest","station_type":"WeatherFlow Tempest","temp_f":44.1,"humidity_pct":61,"pressure_hpa":1018.5,"wind_speed_mph":8.2}"#;
        let parsed_json = parse_station_ingest_payload("application/json", json_body)?;
        assert_eq!(parsed_json.station_name, "Backyard Tempest");
        assert_eq!(parsed_json.temp_f, Some(44.1));
        assert_eq!(parsed_json.pressure_inhg, Some(30.08));
        Ok(())
    }
}
