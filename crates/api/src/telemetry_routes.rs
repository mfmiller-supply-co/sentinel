use std::collections::BTreeMap;

use axum::Json;
use axum::Router;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, Method};
use axum::routing::get;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use sentinel_application::{
    TelemetryObsConfig, TelemetryOverviewResponse, TelemetrySeriesQuery,
};
use sentinel_core::{
    DomainError, MetricValue, NormalizedLanClient, TelemetrySample, canonicalize_metric_name,
};

use crate::{ApiError, ApiState, authenticate};

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(untagged)]
pub enum TelemetryIngestValue {
    Metric(MetricValue),
    Number(f64),
    Bool(bool),
    Text(String),
}

impl TelemetryIngestValue {
    fn into_metric_value(self) -> MetricValue {
        match self {
            Self::Metric(m) => m,
            Self::Number(v) => MetricValue::Number(v),
            Self::Bool(b) => MetricValue::Bool(b),
            Self::Text(s) => MetricValue::Text(s),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TelemetryIngestItem {
    #[serde(default)]
    pub ts: Option<DateTime<Utc>>,
    #[serde(default)]
    pub resource_id: Option<Uuid>,
    #[serde(default)]
    pub asset_id: Option<String>,
    #[serde(default)]
    pub provider_key: Option<String>,
    pub metric: String,
    pub value: TelemetryIngestValue,
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub tags: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TelemetryIngestRequest {
    pub samples: Vec<TelemetryIngestItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TelemetryIngestResponse {
    pub accepted: usize,
    pub sample_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct TelemetrySeriesQueryParams {
    pub metric: Option<String>,
    pub metrics: Option<String>,
    pub resource_id: Option<Uuid>,
    pub asset_id: Option<String>,
    pub provider_key: Option<String>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub resolution: Option<String>,
    pub bucket_minutes: Option<i64>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TelemetrySeriesPoint {
    pub ts: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_num: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_bool: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_num: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_num: Option<f64>,
    pub sample_count: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub tags: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TelemetrySeriesResponse {
    pub metric: String,
    pub resolution: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub points: Vec<TelemetrySeriesPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NetworkClientsResponse {
    pub clients: Vec<NormalizedLanClient>,
    pub updated_at: DateTime<Utc>,
}

#[utoipa::path(
    post,
    path = "/api/v1/telemetry/ingest",
    request_body = TelemetryIngestRequest,
    responses((status = 200, body = TelemetryIngestResponse))
)]
pub(crate) async fn post_telemetry_ingest(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<TelemetryIngestRequest>,
) -> Result<Json<TelemetryIngestResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;

    if req.samples.len() > 500 {
        return Err(ApiError::from_domain(
            DomainError::Validation(
                "at most 500 telemetry samples may be ingested per request".into(),
            ),
            corr,
        ));
    }

    let now = Utc::now();
    let mut samples = Vec::with_capacity(req.samples.len());
    for item in req.samples {
        let metric = canonicalize_metric_name(&item.metric).into_owned();
        if metric.trim().is_empty() {
            return Err(ApiError::from_domain(
                DomainError::Validation("telemetry sample metric cannot be empty".into()),
                corr,
            ));
        }
        let value = item.value.into_metric_value();
        if let MetricValue::Number(v) = value
            && !v.is_finite()
        {
            return Err(ApiError::from_domain(
                DomainError::Validation(format!(
                    "telemetry metric '{metric}' value must be finite"
                )),
                corr,
            ));
        }
        let provider_key = item
            .provider_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("external")
            .to_string();

        let mut sample = TelemetrySample::new(provider_key, metric, value)
            .with_ts(item.ts.unwrap_or(now))
            .with_tags(item.tags);
        if let Some(rid) = item.resource_id {
            sample = sample.with_resource_id(rid);
        }
        if let Some(aid) = item.asset_id.filter(|s| !s.trim().is_empty()) {
            sample = sample.with_asset_id(aid);
        }
        if let Some(unit) = item.unit.filter(|s| !s.trim().is_empty()) {
            sample = sample.with_unit(unit);
        }
        samples.push(sample);
    }

    let sample_ids = state
        .app
        .ingest_telemetry(&actor, samples)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    Ok(Json(TelemetryIngestResponse {
        accepted: sample_ids.len(),
        sample_ids,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/telemetry/series",
    params(
        ("metric" = Option<String>, Query, description = "Canonical or legacy metric key"),
        ("metrics" = Option<String>, Query, description = "Comma-separated list of metric keys"),
        ("resource_id" = Option<Uuid>, Query, description = "Filter by resource UUID"),
        ("asset_id" = Option<String>, Query, description = "Filter by House asset ID"),
        ("provider_key" = Option<String>, Query, description = "Filter by integration provider key"),
        ("from" = Option<DateTime<Utc>>, Query, description = "Range start (RFC3339, default now-24h)"),
        ("to" = Option<DateTime<Utc>>, Query, description = "Range end (RFC3339, default now)"),
        ("resolution" = Option<String>, Query, description = "auto | raw | 5m | 1h"),
        ("bucket_minutes" = Option<i64>, Query, description = "Optional aggregation bucket size in minutes"),
        ("limit" = Option<usize>, Query, description = "Max points returned (default 1000, max 5000)")
    ),
    responses((status = 200, body = TelemetrySeriesResponse))
)]
pub(crate) async fn get_telemetry_series(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<TelemetrySeriesQueryParams>,
) -> Result<Json<TelemetrySeriesResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;

    let mut metrics_list = Vec::new();
    if let Some(m) = q.metric.as_deref() {
        let trimmed = m.trim();
        if !trimmed.is_empty() {
            let canon = canonicalize_metric_name(trimmed).into_owned();
            if !metrics_list.contains(&canon) {
                metrics_list.push(canon);
            }
        }
    }
    if let Some(csv) = q.metrics.as_deref() {
        for part in csv.split(',') {
            let trimmed = part.trim();
            if !trimmed.is_empty() {
                let canon = canonicalize_metric_name(trimmed).into_owned();
                if !metrics_list.contains(&canon) {
                    metrics_list.push(canon);
                }
            }
        }
    }
    if metrics_list.is_empty() {
        return Err(ApiError::from_domain(
            DomainError::Validation(
                "query parameter 'metric' or 'metrics' must specify at least one metric".into(),
            ),
            corr,
        ));
    }

    if let Some(bm) = q.bucket_minutes
        && bm <= 0
    {
        return Err(ApiError::from_domain(
            DomainError::Validation("bucket_minutes must be greater than 0".into()),
            corr,
        ));
    }

    let req_res = q
        .resolution
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    if !matches!(req_res.as_str(), "auto" | "raw" | "5m" | "1h") {
        return Err(ApiError::from_domain(
            DomainError::Validation("resolution must be one of: auto, raw, 5m, 1h".into()),
            corr,
        ));
    }

    let now = Utc::now();
    let from = q.from.unwrap_or_else(|| now - Duration::hours(24));
    let to = q.to.unwrap_or(now);
    let span = to - from;
    let default_effective_res = match req_res.as_str() {
        "raw" => "raw",
        "5m" => "5m",
        "1h" => "1h",
        _ => {
            if span <= Duration::hours(24) {
                "raw"
            } else if span <= Duration::days(14) {
                "5m"
            } else {
                "1h"
            }
        }
    };

    let query = TelemetrySeriesQuery {
        metric: None,
        metrics: metrics_list.clone(),
        resource_id: q.resource_id,
        asset_id: q.asset_id.filter(|s| !s.trim().is_empty()),
        provider_key: q.provider_key.filter(|s| !s.trim().is_empty()),
        from,
        to,
        resolution: Some(req_res),
        bucket_minutes: q.bucket_minutes,
        limit: Some(q.limit.unwrap_or(1000).clamp(1, 5000)),
    };

    let rows = state
        .app
        .query_telemetry_series(&actor, query)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;

    let resolution = rows
        .first()
        .map(|r| r.resolution.clone())
        .unwrap_or_else(|| default_effective_res.to_string());
    let unit = rows.iter().find_map(|r| r.unit.clone());
    let points = rows
        .into_iter()
        .map(|r| TelemetrySeriesPoint {
            ts: r.ts,
            value_num: r.value_num,
            value_text: r.value_text,
            value_bool: r.value_bool,
            min_num: r.min_num,
            max_num: r.max_num,
            sample_count: r.sample_count,
            resource_id: r.resource_id,
            unit: r.unit,
            tags: r.tags,
        })
        .collect();

    Ok(Json(TelemetrySeriesResponse {
        metric: metrics_list.join(","),
        resolution,
        unit,
        points,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/network/clients",
    responses((status = 200, body = NetworkClientsResponse))
)]
pub(crate) async fn get_network_clients(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<NetworkClientsResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let clients = state
        .app
        .list_lan_clients(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(NetworkClientsResponse {
        clients,
        updated_at: Utc::now(),
    }))
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LocalWeatherStationIngestRequest {
    pub station_id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub temperature_f: Option<f64>,
    #[serde(default)]
    pub humidity_pct: Option<f64>,
    #[serde(default)]
    pub pressure_hpa: Option<f64>,
    #[serde(default)]
    pub wind_mph: Option<f64>,
    #[serde(default)]
    pub wind_gust_mph: Option<f64>,
    #[serde(default)]
    pub wind_dir_deg: Option<f64>,
    #[serde(default)]
    pub rain_in_hr: Option<f64>,
    #[serde(default)]
    pub lux: Option<f64>,
    #[serde(default)]
    pub uv_index: Option<f64>,
    #[serde(default)]
    pub poe_watts: Option<f64>,
    #[serde(default)]
    pub battery_pct: Option<f64>,
    #[serde(default)]
    pub rssi_dbm: Option<f64>,
    #[serde(default)]
    pub firmware: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LocalWeatherStationRecord {
    pub station_id: String,
    pub name: String,
    #[serde(default)]
    pub location: Option<String>,
    pub last_seen_at: DateTime<Utc>,
    #[serde(default)]
    pub temperature_f: Option<f64>,
    #[serde(default)]
    pub humidity_pct: Option<f64>,
    #[serde(default)]
    pub pressure_hpa: Option<f64>,
    #[serde(default)]
    pub wind_mph: Option<f64>,
    #[serde(default)]
    pub wind_gust_mph: Option<f64>,
    #[serde(default)]
    pub wind_dir_deg: Option<f64>,
    #[serde(default)]
    pub rain_in_hr: Option<f64>,
    #[serde(default)]
    pub lux: Option<f64>,
    #[serde(default)]
    pub uv_index: Option<f64>,
    #[serde(default)]
    pub poe_watts: Option<f64>,
    #[serde(default)]
    pub battery_pct: Option<f64>,
    #[serde(default)]
    pub rssi_dbm: Option<f64>,
    #[serde(default)]
    pub firmware: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LocalWeatherStationIngestResponse {
    pub ok: bool,
    pub station_id: String,
    pub accepted_metrics: usize,
    pub received_at: DateTime<Utc>,
}

const LOCAL_WEATHER_STATIONS_PREF_KEY: &str = "local.weather_stations_v1";

pub(crate) async fn get_local_weather_stations(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Vec<LocalWeatherStationRecord>>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let stations = state
        .app
        .store()
        .get_preference(LOCAL_WEATHER_STATIONS_PREF_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value::<Vec<LocalWeatherStationRecord>>(v).ok())
        .unwrap_or_default();
    Ok(Json(stations))
}

pub(crate) async fn post_weather_station_ingest(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<LocalWeatherStationIngestRequest>,
) -> Result<Json<LocalWeatherStationIngestResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let station_id = req.station_id.trim().to_string();
    if station_id.is_empty() || station_id.len() > 64 {
        return Err(ApiError::from_domain(
            DomainError::Validation("station_id must be 1–64 characters".into()),
            corr,
        ));
    }

    let now = Utc::now();
    let station_name = req
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&station_id)
        .to_string();

    let mut base_tags = BTreeMap::new();
    base_tags.insert("station_id".into(), station_id.clone());
    base_tags.insert("station_name".into(), station_name.clone());
    base_tags.insert("station_type".into(), "sentinel_poe".into());
    if let Some(ref loc) = req.location
        && !loc.trim().is_empty()
    {
        base_tags.insert("location".into(), loc.trim().to_string());
    }

    let numeric_fields: [(&str, Option<f64>, &str); 12] = [
        ("weather.temperature_f", req.temperature_f, "°F"),
        ("weather.humidity_pct", req.humidity_pct, "%"),
        ("weather.pressure_hpa", req.pressure_hpa, "hPa"),
        ("weather.wind_mph", req.wind_mph, "mph"),
        ("weather.wind_gust_mph", req.wind_gust_mph, "mph"),
        ("weather.wind_dir_deg", req.wind_dir_deg, "deg"),
        ("weather.rain_in_hr", req.rain_in_hr, "in/hr"),
        ("weather.lux", req.lux, "lux"),
        ("weather.uv_index", req.uv_index, "uv"),
        ("power.poe_watts", req.poe_watts, "W"),
        ("device.battery_pct", req.battery_pct, "%"),
        ("network.rssi_dbm", req.rssi_dbm, "dBm"),
    ];

    let mut samples = Vec::new();
    for (metric, val_opt, unit) in numeric_fields {
        if let Some(v) = val_opt
            && v.is_finite()
        {
            samples.push(
                TelemetrySample::new(
                    "sentinel_poe_weather",
                    canonicalize_metric_name(metric),
                    MetricValue::Number(v),
                )
                .with_ts(now)
                .with_unit(unit)
                .with_tags(base_tags.clone()),
            );
        }
    }

    let accepted_metrics = if samples.is_empty() {
        0
    } else {
        state
            .app
            .ingest_telemetry(&actor, samples)
            .await
            .map_err(|e| ApiError::from_domain(e, corr))?
            .len()
    };

    let mut stations = state
        .app
        .store()
        .get_preference(LOCAL_WEATHER_STATIONS_PREF_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value::<Vec<LocalWeatherStationRecord>>(v).ok())
        .unwrap_or_default();

    let rec = LocalWeatherStationRecord {
        station_id: station_id.clone(),
        name: station_name,
        location: req
            .location
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        last_seen_at: now,
        temperature_f: req.temperature_f,
        humidity_pct: req.humidity_pct,
        pressure_hpa: req.pressure_hpa,
        wind_mph: req.wind_mph,
        wind_gust_mph: req.wind_gust_mph,
        wind_dir_deg: req.wind_dir_deg,
        rain_in_hr: req.rain_in_hr,
        lux: req.lux,
        uv_index: req.uv_index,
        poe_watts: req.poe_watts,
        battery_pct: req.battery_pct,
        rssi_dbm: req.rssi_dbm,
        firmware: req
            .firmware
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    };
    if let Some(existing) = stations.iter_mut().find(|s| s.station_id == station_id) {
        *existing = rec;
    } else {
        stations.push(rec);
    }
    if let Ok(val) = serde_json::to_value(&stations) {
        let _ = state
            .app
            .store()
            .set_preference(LOCAL_WEATHER_STATIONS_PREF_KEY.to_string(), val)
            .await;
    }

    Ok(Json(LocalWeatherStationIngestResponse {
        ok: true,
        station_id,
        accepted_metrics,
        received_at: now,
    }))
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct TelemetryOverviewQuery {
    pub range: Option<String>,
}

pub(crate) async fn get_telemetry_overview_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<TelemetryOverviewQuery>,
) -> Result<Json<TelemetryOverviewResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let resp = state
        .app
        .get_telemetry_overview(&actor, q.range.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(resp))
}

pub(crate) async fn get_telemetry_obs_config_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<TelemetryObsConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cfg = state
        .app
        .get_telemetry_obs_config(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(cfg))
}

pub(crate) async fn put_telemetry_obs_config_api(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<TelemetryObsConfig>,
) -> Result<Json<TelemetryObsConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let cfg = state
        .app
        .save_telemetry_obs_config(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(cfg))
}

pub(crate) fn telemetry_obs_router() -> Router<ApiState> {
    Router::new()
        .route("/overview", get(get_telemetry_overview_api))
        .route(
            "/config",
            get(get_telemetry_obs_config_api).put(put_telemetry_obs_config_api),
        )
}
