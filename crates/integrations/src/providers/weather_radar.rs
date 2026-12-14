//! Weather radar frame generation, NWS alert parsing, Storm-Based Warnings (IEM),
//! and surface wind/temperature field interpolation for `WeatherProvider`.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

pub const WEATHER_USER_AGENT: &str =
    "SentinelHomeHub/1.0 (https://github.com/mfmiller-supply-co/sentinel)";
pub const RAINVIEWER_API_URL: &str = "https://api.rainviewer.com/public/weather-maps.json";

pub const NEXRAD_STEPS: &[(&str, &str, i64)] = &[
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
pub const HRRR_FORECAST_STEPS: &[(&str, &str, i64, &str)] = &[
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

pub(crate) struct RainViewerCacheEntry {
    pub fetched_at: Instant,
    pub host: String,
    pub frames: Vec<RadarFrame>,
    pub path_by_id: HashMap<String, String>,
}

pub(crate) struct AlertsCacheEntry {
    pub fetched_at: Instant,
    pub alerts: Vec<WeatherAlertItem>,
}

pub(crate) struct WarningsCacheEntry {
    pub fetched_at: Instant,
    pub geojson: Value,
}

pub(crate) struct FieldCacheEntry {
    pub fetched_at: Instant,
    pub response: RadarFieldResponse,
}

pub(crate) type FieldCacheMap = HashMap<(i32, i32, i32, i32), FieldCacheEntry>;

pub(crate) const RAINVIEWER_TTL: Duration = Duration::from_secs(120);
pub(crate) const ALERTS_TTL: Duration = Duration::from_secs(180);
pub(crate) const WARNINGS_TTL: Duration = Duration::from_secs(90);
pub(crate) const FIELD_TTL: Duration = Duration::from_secs(300);
pub(crate) const MAX_ALERT_CELLS: usize = 32;
pub(crate) const MAX_FIELD_CELLS: usize = 16;

#[must_use]
pub fn is_safe_rv_path(path: &str) -> bool {
    path.starts_with("/v2/radar/")
        && path.len() <= 64
        && !path.contains("..")
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_'))
}

#[must_use]
pub fn is_in_conus_bounds(lat: f64, lon: f64) -> bool {
    (22.0..=52.0).contains(&lat) && (-128.0..=-65.0).contains(&lon)
}

#[must_use]
pub fn is_in_us_nws_bounds(lat: f64, lon: f64) -> bool {
    (17.5..=72.0).contains(&lat) && (-180.0..=-64.0).contains(&lon)
}

#[must_use]
pub fn parse_nws_alerts(json: &Value) -> Vec<WeatherAlertItem> {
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

#[must_use]
pub fn build_nexrad_frames(now_sec: i64) -> Vec<RadarFrame> {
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

#[must_use]
pub fn build_hrrr_forecast_frames(now_sec: i64) -> Vec<RadarFrame> {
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
#[must_use]
pub fn tile_to_mercator_bbox(z: u8, x: u32, y: u32) -> (f64, f64, f64, f64) {
    const ORIGIN_SHIFT: f64 = 20_037_508.342789244;
    let n = f64::from(1u32 << z);
    let tile_span = (2.0 * ORIGIN_SHIFT) / n;
    let minx = -ORIGIN_SHIFT + f64::from(x) * tile_span;
    let maxx = minx + tile_span;
    let maxy = ORIGIN_SHIFT - f64::from(y) * tile_span;
    let miny = maxy - tile_span;
    (minx, miny, maxx, maxy)
}

pub(crate) async fn refresh_rainviewer_cache(
    client: &reqwest::Client,
    cache: &tokio::sync::Mutex<Option<RainViewerCacheEntry>>,
) -> Vec<RadarFrame> {
    let Ok(resp) = client.get(RAINVIEWER_API_URL).send().await else {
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

    let mut guard = cache.lock().await;
    *guard = Some(RainViewerCacheEntry {
        fetched_at: Instant::now(),
        host,
        frames: frames.clone(),
        path_by_id,
    });
    frames
}

pub(crate) async fn fetch_storm_warnings_geojson(
    client: &reqwest::Client,
    cache: &tokio::sync::Mutex<Option<WarningsCacheEntry>>,
) -> Value {
    {
        let guard = cache.lock().await;
        if let Some(entry) = guard.as_ref()
            && entry.fetched_at.elapsed() < WARNINGS_TTL
        {
            return entry.geojson.clone();
        }
    }
    let empty = json!({ "type": "FeatureCollection", "features": [] });
    let geojson = match client
        .get("https://mesonet.agron.iastate.edu/geojson/sbw.geojson")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.unwrap_or(empty),
        _ => empty,
    };
    let mut guard = cache.lock().await;
    *guard = Some(WarningsCacheEntry {
        fetched_at: Instant::now(),
        geojson: geojson.clone(),
    });
    geojson
}

pub(crate) async fn fetch_nws_alerts(
    client: &reqwest::Client,
    cache: &tokio::sync::Mutex<HashMap<(i32, i32), AlertsCacheEntry>>,
    alerts_base_url: Option<&str>,
    lat: f64,
    lon: f64,
) -> Vec<WeatherAlertItem> {
    if !is_in_us_nws_bounds(lat, lon) {
        return Vec::new();
    }
    let cell_key = ((lat * 10.0).round() as i32, (lon * 10.0).round() as i32);
    {
        let guard = cache.lock().await;
        if let Some(entry) = guard.get(&cell_key)
            && entry.fetched_at.elapsed() < ALERTS_TTL
        {
            return entry.alerts.clone();
        }
    }

    let base = alerts_base_url
        .map(|s| s.trim_end_matches('/'))
        .unwrap_or("https://api.weather.gov");
    let url = format!("{base}/alerts/active?point={lat:.4},{lon:.4}");
    let alerts = match client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/geo+json")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
            Ok(json) => parse_nws_alerts(&json),
            Err(_) => Vec::new(),
        },
        _ => Vec::new(),
    };

    let mut guard = cache.lock().await;
    if guard.len() >= MAX_ALERT_CELLS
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

pub(crate) async fn fetch_surface_field(
    client: &reqwest::Client,
    cache: &tokio::sync::Mutex<FieldCacheMap>,
    forecast_base_url: Option<&str>,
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
        let guard = cache.lock().await;
        if let Some(entry) = guard.get(&key)
            && entry.fetched_at.elapsed() < FIELD_TTL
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

    let base = forecast_base_url
        .map(|u| u.trim_end_matches('/'))
        .unwrap_or("https://api.open-meteo.com");
    let url = format!(
        "{base}/v1/forecast?latitude={}&longitude={}\
         &current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code\
         &temperature_unit=fahrenheit&wind_speed_unit=mph",
        lats.join(","),
        lons.join(",")
    );

    let resp = client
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

    let mut guard = cache.lock().await;
    if guard.len() >= MAX_FIELD_CELLS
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

#[must_use]
pub fn assemble_radar_meta(
    now_sec: i64,
    lat: Option<f64>,
    lon: Option<f64>,
    rainviewer_frames: Vec<RadarFrame>,
    alerts: Vec<WeatherAlertItem>,
) -> WeatherRadarMetaResponse {
    let nexrad_frames = build_nexrad_frames(now_sec);
    let forecast_frames = build_hrrr_forecast_frames(now_sec);
    let in_conus = match (lat, lon) {
        (Some(la), Some(lo)) => is_in_conus_bounds(la, lo),
        _ => true,
    };
    let default_source = if in_conus || rainviewer_frames.is_empty() {
        "nexrad"
    } else {
        "rainviewer"
    }
    .to_string();

    WeatherRadarMetaResponse {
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
    }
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
