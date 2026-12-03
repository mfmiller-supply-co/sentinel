//! Household Stats & Annual Wrapped HTTP APIs:
//! - `GET /api/v1/stats/overview?range=24h|7d|30d|90d|year|all`
//! - `GET /api/v1/stats/wrapped?year=2026`
//! - `POST /api/v1/stats/refresh`

use axum::extract::{Query, State};
use axum::http::{HeaderMap, Method};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Datelike, Duration, Utc};
use serde::Deserialize;
use serde_json::{Value, json};

use sentinel_storage::HouseholdStatsReport;

use crate::{ApiError, ApiState, authenticate};

#[derive(Debug, Deserialize)]
pub struct StatsOverviewQuery {
    pub range: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct StatsWrappedQuery {
    pub year: Option<i32>,
}

pub fn stats_router() -> Router<ApiState> {
    Router::new()
        .route("/stats/overview", get(get_stats_overview))
        .route("/stats/wrapped", get(get_stats_wrapped))
        .route("/stats/refresh", post(post_stats_refresh))
}

async fn get_stats_overview(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<StatsOverviewQuery>,
) -> Result<Json<HouseholdStatsReport>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let now = Utc::now();
    let end_day = now.format("%Y-%m-%d").to_string();
    let range_raw = q.range.unwrap_or_else(|| "30d".into()).to_ascii_lowercase();

    let (range_norm, start_day) = match range_raw.as_str() {
        "24h" | "1d" | "today" => (
            "24h".to_string(),
            (now - Duration::days(1)).format("%Y-%m-%d").to_string(),
        ),
        "7d" | "week" => (
            "7d".to_string(),
            (now - Duration::days(6)).format("%Y-%m-%d").to_string(),
        ),
        "30d" | "month" => (
            "30d".to_string(),
            (now - Duration::days(29)).format("%Y-%m-%d").to_string(),
        ),
        "90d" | "quarter" => (
            "90d".to_string(),
            (now - Duration::days(89)).format("%Y-%m-%d").to_string(),
        ),
        "year" | "ytd" | "365d" => ("year".to_string(), format!("{}-01-01", now.year())),
        "all" => ("all".to_string(), "2000-01-01".to_string()),
        _ => (
            "30d".to_string(),
            (now - Duration::days(29)).format("%Y-%m-%d").to_string(),
        ),
    };

    let report = state
        .app
        .store()
        .query_household_stats(range_norm, start_day, end_day, now.year())
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(report))
}

async fn get_stats_wrapped(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<StatsWrappedQuery>,
) -> Result<Json<HouseholdStatsReport>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let now = Utc::now();
    let year = q.year.unwrap_or_else(|| now.year()).clamp(2020, 2100);
    let start_day = format!("{year}-01-01");
    let end_day = if year == now.year() {
        now.format("%Y-%m-%d").to_string()
    } else {
        format!("{year}-12-31")
    };

    let report = state
        .app
        .store()
        .query_household_stats(format!("wrapped-{year}"), start_day, end_day, year)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(report))
}

async fn post_stats_refresh(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let days_updated = state
        .app
        .store()
        .refresh_stats_rollups(true)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(json!({
        "refreshed": true,
        "days_updated": days_updated,
    })))
}
