use std::collections::BTreeMap;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, Method};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use sentinel_application::TelemetrySeriesQuery;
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
