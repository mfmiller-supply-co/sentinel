//! Native Weather, Doppler Radar, NWS Alerts & Local Weather Station Integration Provider.
//!
//! 100% free, zero-API-key upstream sources:
//! - Open-Meteo 10-day + 48h Hourly Forecast, 15-min Nowcast & Air Quality (US AQI, PM2.5, PM10, Ozone)
//! - NOAA / National Weather Service Active Alerts (`api.weather.gov`)
//! - NOAA WSR-88D NEXRAD Doppler Radar, HRRR, GOES-East & IEM Storm Warnings
//! - RainViewer Global 2-hour Composite Radar
//! - Local Personal Weather Station (Ecowitt / Ambient Weather / JSON PWS) & Sentinel Outdoor Sensor Aggregation

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc};
use tokio_util::sync::CancellationToken;
use utoipa::ToSchema;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, MetricValue, NativeAppleHomeSupport, NetworkRequirement, Resource,
    ResourceHealth, ResourceKind, SetupFlowDescriptor, TelemetrySample, metrics,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

use super::weather_radar::{
    AlertsCacheEntry, FieldCacheMap, RAINVIEWER_TTL, RainViewerCacheEntry, WarningsCacheEntry,
    fetch_nws_alerts, fetch_storm_warnings_geojson, fetch_surface_field, refresh_rainviewer_cache,
};
pub use super::weather_radar::{
    HRRR_FORECAST_STEPS, NEXRAD_STEPS, RAINVIEWER_API_URL, RadarFieldPoint, RadarFieldResponse,
    RadarFrame, WEATHER_USER_AGENT, WeatherAlertItem, WeatherRadarMetaResponse,
    assemble_radar_meta, build_hrrr_forecast_frames, build_nexrad_frames, is_in_conus_bounds,
    is_in_us_nws_bounds, is_safe_rv_path, parse_nws_alerts, tile_to_mercator_bbox,
};

pub const LOCAL_STATION_PREF_KEY: &str = "weather.local_station_latest_v1";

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
pub struct PersistedLocalStation {
    pub station_name: String,
    pub station_type: String,
    pub observed_at: String,
    pub temp_f: Option<f64>,
    pub humidity_pct: Option<f64>,
    pub pressure_inhg: Option<f64>,
    pub wind_speed_mph: Option<f64>,
    pub wind_gust_mph: Option<f64>,
    pub wind_dir_deg: Option<f64>,
    pub rain_rate_in: Option<f64>,
    pub rain_daily_in: Option<f64>,
    pub uv_index: Option<f64>,
    pub solar_radiation_wm2: Option<f64>,
    #[serde(default)]
    pub pressure_history: Vec<(i64, f64)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WeatherForecastResponse {
    pub fetched_at: String,
    pub timezone: String,
    pub latitude: f64,
    pub longitude: f64,
    pub current: WeatherCurrentConditions,
    /// When a fresh local PWS or outdoor sensor is present, overrides current measurements
    /// with local data while preserving regional values in `regional_current`.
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WeatherConfig {
    pub latitude: f64,
    pub longitude: f64,
    pub station_name: Option<String>,
    pub poll_interval_secs: u64,
    pub use_local_station: bool,
    /// Optional upstream base URL overrides (used for self-hosted proxies or integration testing).
    pub forecast_base_url: Option<String>,
    pub aqi_base_url: Option<String>,
    pub alerts_base_url: Option<String>,
}

fn default_lat() -> f64 {
    std::env::var("SENTINEL_WEATHER_LAT")
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && (-90.0..=90.0).contains(v))
        .unwrap_or(45.5152)
}

fn default_lon() -> f64 {
    std::env::var("SENTINEL_WEATHER_LON")
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && (-180.0..=180.0).contains(v))
        .unwrap_or(-122.6784)
}

impl Default for WeatherConfig {
    fn default() -> Self {
        Self {
            latitude: default_lat(),
            longitude: default_lon(),
            station_name: Some("Outdoor Weather".into()),
            poll_interval_secs: 300,
            use_local_station: true,
            forecast_base_url: None,
            aqi_base_url: None,
            alerts_base_url: None,
        }
    }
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

const FORECAST_TTL: Duration = Duration::from_secs(300);
const MAX_FORECAST_CELLS: usize = 24;

#[derive(Clone)]
pub struct WeatherProvider {
    client: reqwest::Client,
    forecasts: Arc<tokio::sync::Mutex<HashMap<(i32, i32), ForecastCacheEntry>>>,
    alerts: Arc<tokio::sync::Mutex<HashMap<(i32, i32), AlertsCacheEntry>>>,
    rainviewer: Arc<tokio::sync::Mutex<Option<RainViewerCacheEntry>>>,
    warnings: Arc<tokio::sync::Mutex<Option<WarningsCacheEntry>>>,
    fields: Arc<tokio::sync::Mutex<FieldCacheMap>>,
    latest_station: Arc<RwLock<Option<PersistedLocalStation>>>,
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
}

impl Default for WeatherProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl WeatherProvider {
    #[must_use]
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .user_agent(WEATHER_USER_AGENT)
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            forecasts: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
            alerts: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
            rainviewer: Arc::new(tokio::sync::Mutex::new(None)),
            warnings: Arc::new(tokio::sync::Mutex::new(None)),
            fields: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
            latest_station: Arc::new(RwLock::new(None)),
            telemetry_sink: Arc::new(std::sync::RwLock::new(None)),
        }
    }

    fn emit_telemetry(&self, sample: TelemetrySample) {
        if let Ok(guard) = self.telemetry_sink.read()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.try_send(sample);
        }
    }

    fn parse_config(config: &Value) -> IntegrationResult<WeatherConfig> {
        let cfg: WeatherConfig = if config.is_null() {
            WeatherConfig::default()
        } else {
            serde_json::from_value(config.clone()).map_err(|e| {
                IntegrationError::InvalidConfig(format!("invalid weather config: {e}"))
            })?
        };
        if !cfg.latitude.is_finite()
            || !cfg.longitude.is_finite()
            || !(-90.0..=90.0).contains(&cfg.latitude)
            || !(-180.0..=180.0).contains(&cfg.longitude)
        {
            return Err(IntegrationError::InvalidConfig(
                "latitude must be in [-90, 90] and longitude in [-180, 180]".into(),
            ));
        }
        Ok(cfg)
    }

    async fn get_forecast_bundle_with_urls(
        &self,
        lat: f64,
        lon: f64,
        forecast_base_url: Option<&str>,
        aqi_base_url: Option<&str>,
    ) -> Result<ForecastBundle, String> {
        let cell_key = ((lat * 20.0).round() as i32, (lon * 20.0).round() as i32);
        if forecast_base_url.is_none() && aqi_base_url.is_none() {
            let guard = self.forecasts.lock().await;
            if let Some(entry) = guard.get(&cell_key)
                && entry.fetched_at.elapsed() < FORECAST_TTL
            {
                return Ok(entry.bundle.clone());
            }
        }

        let f_base = forecast_base_url
            .map(|u| u.trim_end_matches('/'))
            .unwrap_or("https://api.open-meteo.com");
        let a_base = aqi_base_url
            .map(|u| u.trim_end_matches('/'))
            .unwrap_or("https://air-quality-api.open-meteo.com");

        let forecast_url = format!(
            "{f_base}/v1/forecast?latitude={lat:.4}&longitude={lon:.4}\
             &current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,dew_point_2m,visibility,uv_index\
             &minutely_15=precipitation,rain,snowfall,weather_code&forecast_minutely_15=12\
             &hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,relative_humidity_2m,dew_point_2m,cloud_cover,pressure_msl,uv_index,is_day\
             &daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,daylight_duration,sunshine_duration,uv_index_max,precipitation_sum,snowfall_sum,precipitation_hours,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant\
             &temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto&forecast_days=10"
        );
        let aqi_url = format!(
            "{a_base}/v1/air-quality?latitude={lat:.4}&longitude={lon:.4}\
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

        if forecast_base_url.is_none() && aqi_base_url.is_none() {
            let mut guard = self.forecasts.lock().await;
            if guard.len() >= MAX_FORECAST_CELLS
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
        }

        Ok(bundle)
    }

    pub async fn get_forecast(
        &self,
        lat: f64,
        lon: f64,
        persisted_station: Option<PersistedLocalStation>,
        resources: &[Resource],
        use_local_station: bool,
    ) -> Result<WeatherForecastResponse, String> {
        if !lat.is_finite()
            || !lon.is_finite()
            || !(-90.0..=90.0).contains(&lat)
            || !(-180.0..=180.0).contains(&lon)
        {
            return Err("Invalid latitude/longitude coordinates".to_string());
        }

        let (forecast_res, alerts) = tokio::join!(
            self.get_forecast_bundle_with_urls(lat, lon, None, None),
            fetch_nws_alerts(&self.client, &self.alerts, None, lat, lon)
        );

        let bundle = forecast_res?;
        let regional_current = bundle.current.clone();

        let effective_persisted = if let Some(p) = persisted_station {
            Some(p)
        } else {
            self.latest_station.read().await.clone()
        };

        let (local_station, outdoor_sensor_count) = if use_local_station {
            resolve_local_station_and_sensors(
                effective_persisted,
                resources,
                regional_current.temp_f,
            )
        } else {
            (None, 0)
        };

        let mut current = regional_current.clone();
        if let Some(st) = local_station.as_ref()
            && st.is_fresh
        {
            blend_station_into_conditions(&mut current, st);
        }

        Ok(WeatherForecastResponse {
            fetched_at: Utc::now().to_rfc3339(),
            timezone: bundle.timezone,
            latitude: lat,
            longitude: lon,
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
    }

    pub async fn ingest_station(
        &self,
        content_type: &str,
        body: &[u8],
        prev_persisted: Option<PersistedLocalStation>,
    ) -> Result<(PersistedLocalStation, Vec<TelemetrySample>), String> {
        let mut reading = parse_station_ingest_payload(content_type, body)?;
        let prev = match prev_persisted {
            Some(p) => Some(p),
            None => self.latest_station.read().await.clone(),
        };
        let mut history = prev.map(|p| p.pressure_history).unwrap_or_default();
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

        {
            let mut guard = self.latest_station.write().await;
            *guard = Some(reading.clone());
        }

        let samples = telemetry_samples_from_persisted_station(None, &reading);
        for s in &samples {
            self.emit_telemetry(s.clone());
        }
        Ok((reading, samples))
    }

    pub async fn clear_station(&self) {
        let mut guard = self.latest_station.write().await;
        *guard = None;
    }

    pub async fn get_radar_meta(
        &self,
        lat: Option<f64>,
        lon: Option<f64>,
    ) -> WeatherRadarMetaResponse {
        let now_sec = Utc::now().timestamp();
        let get_rv = async {
            {
                let guard = self.rainviewer.lock().await;
                if let Some(entry) = guard.as_ref()
                    && entry.fetched_at.elapsed() < RAINVIEWER_TTL
                {
                    return entry.frames.clone();
                }
            }
            refresh_rainviewer_cache(&self.client, &self.rainviewer).await
        };

        let (rainviewer_frames, alerts) = match (lat, lon) {
            (Some(la), Some(lo))
                if la.is_finite()
                    && lo.is_finite()
                    && (-90.0..=90.0).contains(&la)
                    && (-180.0..=180.0).contains(&lo) =>
            {
                tokio::join!(
                    get_rv,
                    fetch_nws_alerts(&self.client, &self.alerts, None, la, lo)
                )
            }
            _ => (get_rv.await, Vec::new()),
        };

        assemble_radar_meta(now_sec, lat, lon, rainviewer_frames, alerts)
    }

    pub async fn get_storm_warnings_geojson(&self) -> Value {
        fetch_storm_warnings_geojson(&self.client, &self.warnings).await
    }

    pub async fn get_surface_field(
        &self,
        south: f64,
        west: f64,
        north: f64,
        east: f64,
    ) -> Result<RadarFieldResponse, String> {
        fetch_surface_field(&self.client, &self.fields, None, south, west, north, east).await
    }

    pub async fn resolve_rainviewer_tile_url(
        &self,
        id: &str,
        z: u8,
        x: u32,
        y: u32,
    ) -> Option<String> {
        {
            let guard = self.rainviewer.lock().await;
            if let Some(entry) = guard.as_ref()
                && let Some(path) = entry.path_by_id.get(id)
            {
                return Some(format!("{}{path}/256/{z}/{x}/{y}/6/1_1.png", entry.host));
            }
        }
        let _ = refresh_rainviewer_cache(&self.client, &self.rainviewer).await;
        let guard = self.rainviewer.lock().await;
        let entry = guard.as_ref()?;
        let path = entry.path_by_id.get(id)?;
        Some(format!("{}{path}/256/{z}/{x}/{y}/6/1_1.png", entry.host))
    }

    #[must_use]
    pub fn build_telemetry_samples_for_conditions(
        &self,
        instance_id: Option<IntegrationInstanceId>,
        current: &WeatherCurrentConditions,
        aqi: Option<&WeatherAirQuality>,
    ) -> Vec<TelemetrySample> {
        telemetry_samples_from_conditions(instance_id, current, aqi)
    }

    async fn sync_weather_resource(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &WeatherConfig,
    ) -> DiscoveredResource {
        let bundle_res = self
            .get_forecast_bundle_with_urls(
                cfg.latitude,
                cfg.longitude,
                cfg.forecast_base_url.as_deref(),
                cfg.aqi_base_url.as_deref(),
            )
            .await;

        let persisted = self.latest_station.read().await.clone();
        let name = cfg
            .station_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Outdoor Weather")
            .to_string();

        let (health, state_val, samples) = match bundle_res {
            Ok(bundle) => {
                let mut current = bundle.current.clone();
                let mut source = "open_meteo";
                if cfg.use_local_station
                    && let Some(ref st) = persisted
                {
                    let reading = build_local_station_reading_from_persisted(st, current.temp_f);
                    if reading.is_fresh {
                        blend_station_into_conditions(&mut current, &reading);
                        source = "local_pws";
                    }
                }
                let aqi_val = bundle.air_quality.as_ref().and_then(|a| a.us_aqi);
                let mut map = serde_json::Map::new();
                map.insert("online".into(), json!(true));
                map.insert("source".into(), json!(source));
                map.insert("latitude".into(), json!(cfg.latitude));
                map.insert("longitude".into(), json!(cfg.longitude));
                map.insert("timezone".into(), json!(bundle.timezone));
                map.insert("outdoor_temp_f".into(), json!(current.temp_f));
                map.insert("temp_f".into(), json!(current.temp_f));
                map.insert("feels_like_f".into(), json!(current.feels_like_f));
                map.insert("outdoor_humidity_pct".into(), json!(current.humidity_pct));
                map.insert("humidity_pct".into(), json!(current.humidity_pct));
                map.insert("weather_code".into(), json!(current.weather_code));
                map.insert("is_day".into(), json!(current.is_day));
                map.insert("wind_speed_mph".into(), json!(current.wind_speed_mph));
                if let Some(wg) = current.wind_gust_mph {
                    map.insert("wind_gust_mph".into(), json!(wg));
                }
                if let Some(wd) = current.wind_dir_deg {
                    map.insert("wind_dir_deg".into(), json!(wd));
                }
                if let Some(hpa) = current.pressure_hpa {
                    map.insert("barometer_hpa".into(), json!(hpa));
                    map.insert("pressure_hpa".into(), json!(hpa));
                }
                if let Some(inhg) = current.pressure_inhg {
                    map.insert("pressure_inhg".into(), json!(inhg));
                }
                if let Some(dp) = current.dew_point_f {
                    map.insert("dew_point_f".into(), json!(dp));
                }
                if let Some(uv) = current.uv_index {
                    map.insert("uv_index".into(), json!(uv));
                }
                if let Some(pr) = current.precip_in {
                    map.insert("precip_in".into(), json!(pr));
                }
                if let Some(aqi) = aqi_val {
                    map.insert("aqi".into(), json!(aqi));
                }
                let samples = telemetry_samples_from_conditions(
                    Some(instance_id),
                    &current,
                    bundle.air_quality.as_ref(),
                );
                (ResourceHealth::Healthy, Value::Object(map), samples)
            }
            Err(err) => {
                if let Some(ref st) = persisted {
                    let reading = build_local_station_reading_from_persisted(st, 0.0);
                    let mut map = serde_json::Map::new();
                    map.insert("online".into(), json!(true));
                    map.insert("source".into(), json!("local_pws"));
                    map.insert("latitude".into(), json!(cfg.latitude));
                    map.insert("longitude".into(), json!(cfg.longitude));
                    if let Some(t) = reading.temp_f {
                        map.insert("outdoor_temp_f".into(), json!(t));
                        map.insert("temp_f".into(), json!(t));
                    }
                    if let Some(h) = reading.humidity_pct {
                        map.insert("outdoor_humidity_pct".into(), json!(h));
                        map.insert("humidity_pct".into(), json!(h));
                    }
                    if let Some(hpa) = reading.pressure_hpa {
                        map.insert("barometer_hpa".into(), json!(hpa));
                        map.insert("pressure_hpa".into(), json!(hpa));
                    }
                    if let Some(inhg) = reading.pressure_inhg {
                        map.insert("pressure_inhg".into(), json!(inhg));
                    }
                    if let Some(ws) = reading.wind_speed_mph {
                        map.insert("wind_speed_mph".into(), json!(ws));
                    }
                    if let Some(wg) = reading.wind_gust_mph {
                        map.insert("wind_gust_mph".into(), json!(wg));
                    }
                    if let Some(dp) = reading.dew_point_f {
                        map.insert("dew_point_f".into(), json!(dp));
                    }
                    if let Some(uv) = reading.uv_index {
                        map.insert("uv_index".into(), json!(uv));
                    }
                    if let Some(rr) = reading.rain_rate_in {
                        map.insert("precip_in".into(), json!(rr));
                    }
                    let samples = telemetry_samples_from_persisted_station(Some(instance_id), st);
                    (ResourceHealth::Healthy, Value::Object(map), samples)
                } else {
                    (
                        ResourceHealth::Degraded,
                        json!({
                            "online": false,
                            "source": "offline",
                            "latitude": cfg.latitude,
                            "longitude": cfg.longitude,
                            "last_error": err,
                        }),
                        Vec::new(),
                    )
                }
            }
        };

        for sample in samples {
            self.emit_telemetry(sample);
        }

        let mut metadata = BTreeMap::new();
        metadata.insert("provider".into(), json!("weather"));
        metadata.insert("role".into(), json!("weather_station"));
        metadata.insert("latitude".into(), json!(cfg.latitude));
        metadata.insert("longitude".into(), json!(cfg.longitude));

        DiscoveredResource {
            external_id: "weather:station".to_string(),
            name,
            kind: ResourceKind::Sensor,
            manufacturer: Some("NOAA / Open-Meteo / PWS".into()),
            model: Some("Weather Station".into()),
            firmware_version: None,
            health,
            default_apple_home_mode: AppleHomeMode::NotApplicable,
            capabilities: vec![
                Capability::new(CapabilityKind::TemperatureSensing),
                Capability::new(CapabilityKind::HumiditySensing),
                Capability::new(CapabilityKind::BarometricPressure),
                Capability::new(CapabilityKind::HealthReporting)
                    .with_commands(["weather.refresh", "weather.clear_station"]),
            ],
            state: state_val,
            metadata,
        }
    }
}

#[async_trait]
impl IntegrationProvider for WeatherProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "weather".into(),
            display_name: "Weather, Doppler Radar & Local PWS".into(),
            description: "Hyper-local weather forecast, NOAA NEXRAD/HRRR Doppler radar, NWS severe alerts, US Air Quality, and local Personal Weather Station (Ecowitt/Ambient/JSON) telemetry.".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "latitude": {
                        "type": "number",
                        "minimum": -90.0,
                        "maximum": 90.0,
                        "default": 45.5152,
                        "title": "Latitude"
                    },
                    "longitude": {
                        "type": "number",
                        "minimum": -180.0,
                        "maximum": 180.0,
                        "default": -122.6784,
                        "title": "Longitude"
                    },
                    "station_name": {
                        "type": "string",
                        "default": "Outdoor Weather",
                        "title": "Weather Station Name"
                    },
                    "poll_interval_secs": {
                        "type": "integer",
                        "minimum": 60,
                        "maximum": 3600,
                        "default": 300,
                        "title": "Poll Interval (seconds)"
                    },
                    "use_local_station": {
                        "type": "boolean",
                        "default": true,
                        "title": "Blend Local PWS / Outdoor Sensors"
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HumiditySensing,
                CapabilityKind::BarometricPressure,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec![
                "weather.refresh".into(),
                "weather.clear_station".into(),
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "10-day + 48h Open-Meteo forecast & US AQI (zero API keys)".into(),
                "NOAA WSR-88D NEXRAD Doppler, HRRR forecast & NWS active alerts".into(),
                "Local Personal Weather Station (Ecowitt / Ambient Weather / JSON) telemetry ingestion".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec![
                "None — zero-API-key NOAA, NWS & Open-Meteo feeds; optionally point Ecowitt/Ambient Weather PWS to /api/v1/weather/station/ingest.".into(),
            ],
            execution_locality: ExecutionLocality::LocalPreferredCloudOptional,
            parity_and_limitations: vec![
                "Local PWS readings stay 100% on-LAN; regional forecasts and radar tiles are cached in-memory.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "HTTPS".into(),
                port: "443".into(),
                multicast: false,
                target: "api.open-meteo.com / api.weather.gov / mesonet.agron.iastate.edu".into(),
                purpose: "Regional forecasts, NWS alerts, AQI, and Doppler radar metadata".into(),
            }],
            ui_schema: json!({
                "category": "weather",
                "submit_label": "Save Weather Location",
                "supports_test_connection": true,
                "fields": {
                    "latitude": { "widget": "number", "placeholder": "45.5152", "order": 1, "group": "Location" },
                    "longitude": { "widget": "number", "placeholder": "-122.6784", "order": 2, "group": "Location" },
                    "station_name": { "widget": "text", "placeholder": "Outdoor Weather", "order": 3, "group": "Station" },
                    "poll_interval_secs": { "widget": "number", "order": 4, "group": "Polling" },
                    "use_local_station": { "widget": "toggle", "order": 5, "group": "Station" }
                }
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "weather_location_form".into(),
                title: "Configure Weather Location".into(),
                description: "Set household latitude/longitude for NOAA/Open-Meteo forecasts and Telemetry Bus updates.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "latitude": { "type": "number", "minimum": -90.0, "maximum": 90.0 },
                        "longitude": { "type": "number", "minimum": -180.0, "maximum": 180.0 },
                        "station_name": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Save Location" }),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let _ = Self::parse_config(config)?;
        Ok(())
    }

    fn attach_telemetry_sink(&self, tx: mpsc::Sender<TelemetrySample>) {
        if let Ok(mut guard) = self.telemetry_sink.write() {
            *guard = Some(tx);
        }
    }

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg = Self::parse_config(config)?;
        let res = self.sync_weather_resource(instance_id, &cfg).await;
        Ok(vec![res])
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg = Self::parse_config(config)?;
        let poll_secs = cfg.poll_interval_secs.clamp(60, 3600);
        let mut tick = tokio::time::interval(Duration::from_secs(poll_secs));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        tick.tick().await;

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tick.tick() => {
                    let res = self.sync_weather_resource(instance_id, &cfg).await;
                    let _ = tx.send(ProviderEvent {
                        external_resource_id: Some(res.external_id),
                        event_type: "weather.updated".into(),
                        state_patch: Some(res.state.clone()),
                        health: Some(res.health),
                        payload: res.state,
                    }).await;
                }
            }
        }
        Ok(())
    }

    async fn execute_command(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        _external_resource_id: &str,
        command_name: &str,
        _input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg = Self::parse_config(config)?;
        match command_name {
            "weather.refresh" => {
                let cell_key = (
                    (cfg.latitude * 20.0).round() as i32,
                    (cfg.longitude * 20.0).round() as i32,
                );
                self.forecasts.lock().await.remove(&cell_key);
                let res = self.sync_weather_resource(instance_id, &cfg).await;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(res.state.clone()),
                    output: res.state,
                })
            }
            "weather.clear_station" => {
                self.clear_station().await;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({ "cleared": true }),
                })
            }
            other => Err(IntegrationError::UnsupportedCommand(other.to_string())),
        }
    }
}

fn telemetry_samples_from_conditions(
    instance_id: Option<IntegrationInstanceId>,
    current: &WeatherCurrentConditions,
    aqi: Option<&WeatherAirQuality>,
) -> Vec<TelemetrySample> {
    let mut out = Vec::new();
    let mut push_num = |metric: &str, val: f64, unit: &str| {
        if !val.is_finite() {
            return;
        }
        let mut s = TelemetrySample::new("weather", metric, MetricValue::Number(val))
            .with_unit(unit)
            .with_tag("external_id", "weather:station");
        if let Some(iid) = instance_id {
            s = s.with_integration_instance_id(iid.as_uuid());
        }
        out.push(s);
    };

    push_num(metrics::OUTDOOR_TEMP_F, current.temp_f, "°F");
    push_num(metrics::OUTDOOR_HUMIDITY_PCT, current.humidity_pct, "%");
    push_num(metrics::WIND_SPEED_MPH, current.wind_speed_mph, "mph");
    if let Some(hpa) = current.pressure_hpa {
        push_num(metrics::BAROMETER_HPA, hpa, "hPa");
    }
    if let Some(wg) = current.wind_gust_mph {
        push_num(metrics::WIND_GUST_MPH, wg, "mph");
    }
    if let Some(pr) = current.precip_in {
        push_num(metrics::PRECIP_IN, pr, "in");
    }
    if let Some(uv) = current.uv_index {
        push_num(metrics::UV_INDEX, uv, "uv");
    }
    if let Some(dp) = current.dew_point_f {
        push_num(metrics::DEW_POINT_F, dp, "°F");
    }
    if let Some(a) = aqi.and_then(|q| q.us_aqi) {
        push_num(metrics::AQI, f64::from(a), "aqi");
    }
    out
}

fn telemetry_samples_from_persisted_station(
    instance_id: Option<IntegrationInstanceId>,
    st: &PersistedLocalStation,
) -> Vec<TelemetrySample> {
    let mut out = Vec::new();
    let mut push_num = |metric: &str, val: f64, unit: &str| {
        if !val.is_finite() {
            return;
        }
        let mut s = TelemetrySample::new("weather", metric, MetricValue::Number(val))
            .with_unit(unit)
            .with_tag("external_id", "weather:station")
            .with_tag("source", "local_pws");
        if let Some(iid) = instance_id {
            s = s.with_integration_instance_id(iid.as_uuid());
        }
        out.push(s);
    };
    if let Some(t) = st.temp_f {
        push_num(metrics::OUTDOOR_TEMP_F, t, "°F");
    }
    if let Some(h) = st.humidity_pct {
        push_num(metrics::OUTDOOR_HUMIDITY_PCT, h, "%");
    }
    if let Some(inhg) = st.pressure_inhg {
        let hpa = (inhg / 0.0295299830714 * 10.0).round() / 10.0;
        push_num(metrics::BAROMETER_HPA, hpa, "hPa");
    }
    if let Some(ws) = st.wind_speed_mph {
        push_num(metrics::WIND_SPEED_MPH, ws, "mph");
    }
    if let Some(wg) = st.wind_gust_mph {
        push_num(metrics::WIND_GUST_MPH, wg, "mph");
    }
    if let Some(rr) = st.rain_rate_in {
        push_num(metrics::PRECIP_IN, rr, "in");
    }
    if let Some(uv) = st.uv_index {
        push_num(metrics::UV_INDEX, uv, "uv");
    }
    if let (Some(t), Some(h)) = (st.temp_f, st.humidity_pct)
        && let Some(dp) = compute_dew_point_f(t, h)
    {
        push_num(metrics::DEW_POINT_F, dp, "°F");
    }
    out
}

fn blend_station_into_conditions(
    current: &mut WeatherCurrentConditions,
    st: &LocalWeatherStationReading,
) {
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

#[must_use]
pub fn build_local_station_reading_from_persisted(
    st: &PersistedLocalStation,
    regional_temp_f: f64,
) -> LocalWeatherStationReading {
    let now = Utc::now();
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

    LocalWeatherStationReading {
        station_name: st.station_name.clone(),
        station_type: st.station_type.clone(),
        source_kind: "pws_ingest".to_string(),
        is_fresh,
        observed_at: st.observed_at.clone(),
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
    }
}

#[must_use]
pub fn resolve_local_station_and_sensors(
    persisted: Option<PersistedLocalStation>,
    resources: &[Resource],
    regional_temp_f: f64,
) -> (Option<LocalWeatherStationReading>, usize) {
    let now = Utc::now();

    let mut outdoor_sensors = Vec::new();
    for r in resources {
        if r.kind != ResourceKind::Sensor || r.external_id == "weather:station" {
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
    let outdoor_sensor_count = outdoor_sensors.len();

    if let Some(ref st) = persisted {
        let reading = build_local_station_reading_from_persisted(st, regional_temp_f);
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

#[must_use]
pub fn compute_dew_point_f(temp_f: f64, rh_pct: f64) -> Option<f64> {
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

#[must_use]
pub fn compute_pressure_trend(history: &[(i64, f64)]) -> Option<String> {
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

pub fn parse_station_ingest_payload(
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

#[cfg(test)]
mod tests {
    use super::*;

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

    #[tokio::test]
    async fn weather_provider_ingests_station_and_emits_telemetry() {
        let provider = WeatherProvider::new();
        let (tx, mut rx) = mpsc::channel(32);
        provider.attach_telemetry_sink(tx);

        let body = br#"{"station_name":"Garden Station","temp_f":58.4,"humidity_pct":65,"pressure_hpa":1016.2,"wind_speed_mph":5.5}"#;
        let result = provider
            .ingest_station("application/json", body, None)
            .await;
        assert!(result.is_ok());

        let mut metrics_seen = Vec::new();
        while let Ok(sample) = rx.try_recv() {
            metrics_seen.push(sample.metric);
        }
        assert!(metrics_seen.contains(&metrics::OUTDOOR_TEMP_F.to_string()));
        assert!(metrics_seen.contains(&metrics::OUTDOOR_HUMIDITY_PCT.to_string()));
        assert!(metrics_seen.contains(&metrics::BAROMETER_HPA.to_string()));
        assert!(metrics_seen.contains(&metrics::WIND_SPEED_MPH.to_string()));
    }
}
