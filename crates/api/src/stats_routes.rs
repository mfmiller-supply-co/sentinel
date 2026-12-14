//! Household Stats, Energy/Cost Insights & Annual Wrapped HTTP APIs:
//! - `GET /api/v1/stats/overview?range=24h|7d|30d|90d|year|all`
//! - `GET /api/v1/stats/wrapped?year=2026`
//! - `POST /api/v1/stats/refresh`
//! - `GET /api/v1/stats/energy`
//! - `PUT /api/v1/stats/energy/settings`

use axum::extract::{Query, State};
use axum::http::{HeaderMap, Method};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use utoipa::ToSchema;

use sentinel_application::{AppService, TelemetrySeriesQuery};
use sentinel_core::{ActorContext, DomainEvent, PermissionScope, ResourceId, ResourceKind};
use sentinel_storage::{FtsSearchHit, HouseholdStatsReport, Store, TelemetryPointRow};

use crate::{ApiError, ApiState, authenticate};

pub const ENERGY_SETTINGS_PREF_KEY: &str = "energy.settings_v1";

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct EnergySettings {
    #[serde(default = "default_rate")]
    pub rate_per_kwh: f64,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default = "default_hvac_heat_kw")]
    pub hvac_heat_kw: f64,
    #[serde(default = "default_hvac_cool_kw")]
    pub hvac_cool_kw: f64,
    #[serde(default)]
    pub always_on_overhead_watts: f64,
}

fn default_rate() -> f64 {
    0.16
}
fn default_currency() -> String {
    "$".to_string()
}
fn default_hvac_heat_kw() -> f64 {
    3.5
}
fn default_hvac_cool_kw() -> f64 {
    3.2
}

impl Default for EnergySettings {
    fn default() -> Self {
        Self {
            rate_per_kwh: default_rate(),
            currency: default_currency(),
            hvac_heat_kw: default_hvac_heat_kw(),
            hvac_cool_kw: default_hvac_cool_kw(),
            always_on_overhead_watts: 0.0,
        }
    }
}

impl EnergySettings {
    fn sanitize(&mut self) {
        self.rate_per_kwh = self.rate_per_kwh.clamp(0.01, 5.0);
        self.hvac_heat_kw = self.hvac_heat_kw.clamp(0.2, 25.0);
        self.hvac_cool_kw = self.hvac_cool_kw.clamp(0.2, 25.0);
        self.always_on_overhead_watts = self.always_on_overhead_watts.clamp(0.0, 20_000.0);
        if self.currency.trim().is_empty() || self.currency.len() > 6 {
            self.currency = "$".to_string();
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct StatsOverviewQuery {
    pub range: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct StatsWrappedQuery {
    pub year: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct ClimateRuntimeQuery {
    pub hours: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct FtsSearchQuery {
    pub q: String,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ClimateSeriesPoint {
    pub timestamp: DateTime<Utc>,
    pub temp_f: f64,
    pub target_f: Option<f64>,
    pub humidity_pct: Option<f64>,
    pub hvac_state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ThermostatTelemetrySeries {
    pub resource_id: String,
    pub name: String,
    pub current_temp_f: Option<f64>,
    pub points: Vec<ClimateSeriesPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WanProbePoint {
    pub timestamp: DateTime<Utc>,
    pub status: String,
    pub cloudflare_ms: Option<f64>,
    pub google_ms: Option<f64>,
    pub avg_latency_ms: Option<f64>,
    pub dns_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub packet_loss_pct: f64,
    pub clients: i64,
    pub poe_watts: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct WanHealthSummary {
    pub current_status: String,
    pub uptime_pct: f64,
    pub probe_count: usize,
    pub latest_latency_ms: Option<f64>,
    pub avg_latency_ms: Option<f64>,
    pub min_latency_ms: Option<f64>,
    pub max_latency_ms: Option<f64>,
    pub latest_dns_ms: Option<f64>,
    pub avg_dns_ms: Option<f64>,
    pub latest_jitter_ms: Option<f64>,
    pub points: Vec<WanProbePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TelemetrySeriesReport {
    pub hours: i64,
    pub window_start: DateTime<Utc>,
    pub window_end: DateTime<Utc>,
    pub thermostats: Vec<ThermostatTelemetrySeries>,
    pub active_bands: Vec<HvacRuntimeSegment>,
    pub wan: WanHealthSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct HvacRuntimeSegment {
    pub state: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub duration_minutes: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ThermostatRuntimeTimeline {
    pub resource_id: String,
    pub name: String,
    pub current_hvac_state: String,
    pub mode: String,
    pub current_temp_f: Option<f64>,
    pub min_temp_f: Option<f64>,
    pub max_temp_f: Option<f64>,
    pub heating_minutes: f64,
    pub cooling_minutes: f64,
    pub idle_minutes: f64,
    pub heating_cycles: u32,
    pub cooling_cycles: u32,
    pub last_heated_start: Option<DateTime<Utc>>,
    pub last_heated_end: Option<DateTime<Utc>>,
    pub last_cooled_start: Option<DateTime<Utc>>,
    pub last_cooled_end: Option<DateTime<Utc>>,
    pub segments: Vec<HvacRuntimeSegment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ClimateRuntimeReport {
    pub hours: i64,
    pub window_start: DateTime<Utc>,
    pub window_end: DateTime<Utc>,
    pub total_heating_minutes: f64,
    pub total_cooling_minutes: f64,
    pub thermostats: Vec<ThermostatRuntimeTimeline>,
}

pub fn stats_router() -> Router<ApiState> {
    Router::new()
        .route("/stats/overview", get(get_stats_overview))
        .route("/stats/wrapped", get(get_stats_wrapped))
        .route("/stats/refresh", post(post_stats_refresh))
        .route("/stats/energy", get(get_energy_insights))
        .route("/stats/circuit-loads", get(get_circuit_loads))
        .route("/stats/climate-runtime", get(get_climate_runtime))
        .route("/stats/telemetry-series", get(get_telemetry_series))
        .route("/search/fts", get(get_fts_search))
        .route(
            "/stats/energy/settings",
            get(get_energy_settings).put(put_energy_settings),
        )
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

pub async fn load_energy_settings(store: &Store) -> EnergySettings {
    let mut cfg = store
        .get_preference(ENERGY_SETTINGS_PREF_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value::<EnergySettings>(v).ok())
        .unwrap_or_default();
    cfg.sanitize();
    cfg
}

async fn get_energy_settings(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<EnergySettings>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    Ok(Json(load_energy_settings(state.app.store()).await))
}

async fn put_energy_settings(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(mut cfg): Json<EnergySettings>,
) -> Result<Json<EnergySettings>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Control) {
        return Err(ApiError::forbidden(
            "Write scope required to update energy settings",
            corr,
        ));
    }
    cfg.sanitize();
    let val =
        serde_json::to_value(&cfg).map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;
    state
        .app
        .store()
        .set_preference(ENERGY_SETTINGS_PREF_KEY.to_string(), val)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(cfg))
}

async fn get_energy_insights(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let report = build_energy_insights_with_app(&state.app, &actor)
        .await
        .map_err(|e| ApiError::internal(e, corr))?;
    Ok(Json(report))
}

async fn build_energy_insights_with_app(
    app: &AppService,
    actor: &ActorContext,
) -> Result<Value, String> {
    let now = Utc::now();
    let telemetry_rows = app
        .query_telemetry_series(
            actor,
            TelemetrySeriesQuery {
                metrics: vec![
                    "power_w".into(),
                    "poe_power_w".into(),
                    "energy_kwh".into(),
                    "hvac_heat_run_min".into(),
                    "hvac_cool_run_min".into(),
                ],
                from: now - Duration::days(30),
                to: now,
                resolution: Some("auto".into()),
                bucket_minutes: Some(1440),
                limit: Some(5000),
                ..Default::default()
            },
        )
        .await
        .unwrap_or_default();
    build_energy_insights_inner(app.store(), &telemetry_rows).await
}

/// Computes whole-home live watt draw, Rack PoE + Smart Plug + HVAC estimated kWh & dollar cost,
/// 14-day stacked series, and statistical baseline anomaly alerts.
async fn build_energy_insights_inner(
    store: &Store,
    telemetry_rows: &[TelemetryPointRow],
) -> Result<Value, String> {
    let settings = load_energy_settings(store).await;
    let now = Utc::now();
    let resources = store.list_resources().await.unwrap_or_default();

    let mut rack_poe_watts = 0.0_f64;
    let mut smart_plug_watts = 0.0_f64;
    let mut hvac_active_kw = 0.0_f64;
    let mut live_devices: Vec<Value> = Vec::new();
    let mut thermostat_holds: Vec<String> = Vec::new();
    let mut network_resource_ids: std::collections::HashSet<uuid::Uuid> =
        std::collections::HashSet::new();

    for r in &resources {
        if r.kind == ResourceKind::NetworkDevice {
            network_resource_ids.insert(r.id.as_uuid());
        }
        let poe = r
            .state
            .get("poe_power_w")
            .or_else(|| r.state.get("poe_watts"))
            .or_else(|| r.state.get("total_poe_watts"))
            .and_then(Value::as_f64)
            .filter(|w| *w > 0.0);
        if let Some(w) = poe {
            rack_poe_watts += w;
            live_devices.push(json!({
                "resource_id": r.id,
                "name": r.name,
                "category": "poe",
                "watts": (w * 10.0).round() / 10.0,
            }));
        }

        let plug_w = r
            .state
            .get("power_w")
            .or_else(|| r.state.get("power_watts"))
            .or_else(|| r.state.get("current_power_w"))
            .or_else(|| r.state.get("watts"))
            .and_then(Value::as_f64)
            .filter(|w| *w > 0.0 && poe.is_none());
        if let Some(w) = plug_w {
            smart_plug_watts += w;
            live_devices.push(json!({
                "resource_id": r.id,
                "name": r.name,
                "category": "plug",
                "watts": (w * 10.0).round() / 10.0,
            }));
        }

        if r.kind == ResourceKind::Thermostat {
            let mode = r
                .state
                .get("hvac_mode")
                .and_then(Value::as_str)
                .unwrap_or("off");
            let action = r
                .state
                .get("hvac_action")
                .or_else(|| r.state.get("equipment_status"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let cur = r
                .state
                .get("temp_f")
                .or_else(|| r.state.get("current_temp_f"))
                .and_then(Value::as_f64);
            let heat = r.state.get("target_heat_f").and_then(Value::as_f64);
            let cool = r.state.get("target_cool_f").and_then(Value::as_f64);
            let is_heating = action.contains("heat")
                || (mode == "heat" && cur.zip(heat).is_some_and(|(c, h)| h - c >= 0.8));
            let is_cooling = action.contains("cool")
                || (mode == "cool" && cur.zip(cool).is_some_and(|(c, cl)| c - cl >= 0.8));
            if is_heating {
                hvac_active_kw += settings.hvac_heat_kw;
                live_devices.push(json!({
                    "resource_id": r.id,
                    "name": format!("{} (Heating)", r.name),
                    "category": "hvac",
                    "watts": (settings.hvac_heat_kw * 1000.0).round(),
                }));
            } else if is_cooling {
                hvac_active_kw += settings.hvac_cool_kw;
                live_devices.push(json!({
                    "resource_id": r.id,
                    "name": format!("{} (Cooling)", r.name),
                    "category": "hvac",
                    "watts": (settings.hvac_cool_kw * 1000.0).round(),
                }));
            }
            if r.state
                .get("hold_active")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                thermostat_holds.push(r.name.clone());
            }
        }
    }

    if settings.always_on_overhead_watts > 0.0 {
        live_devices.push(json!({
            "resource_id": null,
            "name": "Configured Always-On Overhead",
            "category": "overhead",
            "watts": settings.always_on_overhead_watts.round(),
        }));
    }
    live_devices.sort_by(|a, b| {
        let wa = a.get("watts").and_then(Value::as_f64).unwrap_or(0.0);
        let wb = b.get("watts").and_then(Value::as_f64).unwrap_or(0.0);
        wb.partial_cmp(&wa).unwrap_or(std::cmp::Ordering::Equal)
    });

    let total_live_watts = rack_poe_watts
        + smart_plug_watts
        + settings.always_on_overhead_watts
        + hvac_active_kw * 1000.0;
    let live_cost_per_hour = (total_live_watts / 1000.0) * settings.rate_per_kwh;

    // Query last 30 days from pre-aggregated daily rollups
    let end_day = now.format("%Y-%m-%d").to_string();
    let start_day = (now - Duration::days(29)).format("%Y-%m-%d").to_string();
    let stats_30d = store
        .query_household_stats("30d".into(), start_day, end_day.clone(), now.year())
        .await
        .map_err(|e| e.to_string())?;

    // Index daily aggregates from `telemetry_points` primarily, falling back to `stats_daily_rollups`
    let mut tp_poe_w_by_day: HashMap<String, (f64, usize)> = HashMap::new();
    let mut tp_power_w_by_day: HashMap<String, (f64, usize)> = HashMap::new();
    let mut tp_hvac_min_by_day: HashMap<String, f64> = HashMap::new();
    for row in telemetry_rows {
        let Some(val) = row.value_num else {
            continue;
        };
        if !val.is_finite() {
            continue;
        }
        let day = row.ts.format("%Y-%m-%d").to_string();
        match row.metric.as_str() {
            "poe_power_w" if val > 0.0 => {
                let e = tp_poe_w_by_day.entry(day).or_insert((0.0, 0));
                e.0 += val;
                e.1 += 1;
            }
            "power_w" if val > 0.0 => {
                if row
                    .resource_id
                    .is_some_and(|rid| network_resource_ids.contains(&rid))
                {
                    let e = tp_poe_w_by_day.entry(day).or_insert((0.0, 0));
                    e.0 += val;
                    e.1 += 1;
                } else {
                    let e = tp_power_w_by_day.entry(day).or_insert((0.0, 0));
                    e.0 += val;
                    e.1 += 1;
                }
            }
            "hvac_heat_run_min" | "hvac_cool_run_min" if val > 0.0 => {
                *tp_hvac_min_by_day.entry(day).or_insert(0.0) +=
                    val * (row.sample_count.max(1) as f64);
            }
            _ => {}
        }
    }

    // Compute per-day estimated kWh from `telemetry_points` first, falling back to pre-aggregated daily rollups
    let avg_hvac_kw = (settings.hvac_heat_kw + settings.hvac_cool_kw) / 2.0;
    let fallback_poe_w = if rack_poe_watts > 0.0 {
        rack_poe_watts
    } else {
        stats_30d.network.avg_poe_watts.unwrap_or(0.0)
    };

    let mut daily_rows: Vec<(String, f64, f64, f64, f64)> = Vec::new();
    for pt in &stats_30d.days {
        let poe_w = tp_poe_w_by_day
            .get(&pt.day)
            .filter(|(_, n)| *n > 0)
            .map(|(sum, n)| sum / (*n as f64))
            .or(pt.avg_poe_watts)
            .unwrap_or(fallback_poe_w);
        let plug_w = tp_power_w_by_day
            .get(&pt.day)
            .filter(|(_, n)| *n > 0)
            .map(|(sum, n)| sum / (*n as f64))
            .unwrap_or(smart_plug_watts);
        let base_kwh = ((poe_w + plug_w + settings.always_on_overhead_watts) * 24.0) / 1000.0;
        let hvac_hours = if let Some(&mins) = tp_hvac_min_by_day.get(&pt.day) {
            (mins / 60.0).min(24.0)
        } else if pt.climate_events > 0 {
            // Heuristic runtime estimate from thermostat telemetry cycles (~0.25h per event, capped at 12h/day)
            ((pt.climate_events as f64) * 0.25).min(12.0)
        } else {
            0.0
        };
        let hvac_kwh = hvac_hours * avg_hvac_kw;
        let total_kwh = base_kwh + hvac_kwh;
        daily_rows.push((pt.day.clone(), base_kwh, hvac_kwh, total_kwh, hvac_hours));
    }

    // Ensure today is represented even if rollup hasn't ticked yet
    if daily_rows.last().map(|r| r.0.as_str()) != Some(end_day.as_str()) {
        let base_kwh = ((rack_poe_watts + smart_plug_watts + settings.always_on_overhead_watts)
            * 24.0)
            / 1000.0;
        let hvac_hours = if hvac_active_kw > 0.0 { 2.0 } else { 0.0 };
        let hvac_kwh = hvac_hours * avg_hvac_kw;
        daily_rows.push((
            end_day.clone(),
            base_kwh,
            hvac_kwh,
            base_kwh + hvac_kwh,
            hvac_hours,
        ));
    }

    let today_row = daily_rows
        .last()
        .cloned()
        .unwrap_or((end_day, 0.0, 0.0, 0.0, 0.0));
    let last_7: Vec<_> = daily_rows.iter().rev().take(7).collect();
    let last_7d_kwh: f64 = last_7.iter().map(|r| r.3).sum();
    let last_30d_kwh: f64 = daily_rows.iter().map(|r| r.3).sum();
    let avg_daily_kwh = if last_7.is_empty() {
        today_row.3
    } else {
        last_7d_kwh / (last_7.len() as f64)
    };
    let projected_monthly_kwh = avg_daily_kwh * 30.0;

    let prior_7: Vec<_> = daily_rows.iter().rev().skip(1).take(7).collect();
    let hvac_7d_avg_hours = if prior_7.is_empty() {
        today_row.4
    } else {
        prior_7.iter().map(|r| r.4).sum::<f64>() / (prior_7.len() as f64)
    };
    let poe_avg_7d_w = stats_30d.network.avg_poe_watts.unwrap_or(rack_poe_watts);
    let poe_monthly_kwh = ((poe_avg_7d_w.max(rack_poe_watts)) * 24.0 * 30.0) / 1000.0;
    let hvac_monthly_kwh = hvac_7d_avg_hours * avg_hvac_kw * 30.0;

    // Statistical baseline anomaly detection
    let mut anomalies: Vec<Value> = Vec::new();
    if poe_avg_7d_w > 1.0 && rack_poe_watts > 0.0 {
        let delta_pct = ((rack_poe_watts - poe_avg_7d_w) / poe_avg_7d_w) * 100.0;
        if delta_pct >= 15.0 {
            anomalies.push(json!({
                "severity": "warn",
                "title": format!("Rack PoE draw +{:.0}% above 7d baseline", delta_pct),
                "detail": format!("Drawing {:.1}W now vs {:.1}W 7-day average.", rack_poe_watts, poe_avg_7d_w),
                "delta_pct": delta_pct.round(),
            }));
        }
    }
    if hvac_7d_avg_hours > 0.5 && today_row.4 > hvac_7d_avg_hours * 1.25 {
        let delta_pct = ((today_row.4 - hvac_7d_avg_hours) / hvac_7d_avg_hours) * 100.0;
        anomalies.push(json!({
            "severity": "warn",
            "title": format!("HVAC ran {:.0}% longer than baseline today", delta_pct),
            "detail": format!("Estimated {:.1}h runtime today vs {:.1}h 7-day average.", today_row.4, hvac_7d_avg_hours),
            "delta_pct": delta_pct.round(),
        }));
    }
    for hold_name in thermostat_holds {
        anomalies.push(json!({
            "severity": "info",
            "title": format!("{hold_name} has a manual hold active"),
            "detail": "Resuming your schedule can cut idle heating/cooling cost.",
            "delta_pct": null,
        }));
    }
    if anomalies.is_empty() {
        anomalies.push(json!({
            "severity": "ok",
            "title": "Energy draw tracking normal 7-day baseline",
            "detail": format!(
                "Live draw is {:.0}W (~{}{:.2}/hr at {}{:.2}/kWh).",
                total_live_watts, settings.currency, live_cost_per_hour, settings.currency, settings.rate_per_kwh
            ),
            "delta_pct": 0,
        }));
    }

    let daily_series: Vec<Value> = daily_rows
        .iter()
        .rev()
        .take(14)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|(day, base_kwh, hvac_kwh, tot_kwh, hvac_h)| {
            json!({
                "day": day,
                "base_kwh": (base_kwh * 100.0).round() / 100.0,
                "hvac_kwh": (hvac_kwh * 100.0).round() / 100.0,
                "total_kwh": (tot_kwh * 100.0).round() / 100.0,
                "cost": (tot_kwh * settings.rate_per_kwh * 100.0).round() / 100.0,
                "hvac_hours": (hvac_h * 10.0).round() / 10.0,
            })
        })
        .collect();

    Ok(json!({
        "generated_at": now,
        "settings": settings,
        "live": {
            "rack_poe_watts": (rack_poe_watts * 10.0).round() / 10.0,
            "smart_plug_watts": (smart_plug_watts * 10.0).round() / 10.0,
            "hvac_active_kw": (hvac_active_kw * 100.0).round() / 100.0,
            "overhead_watts": settings.always_on_overhead_watts.round(),
            "total_live_watts": (total_live_watts * 10.0).round() / 10.0,
            "live_cost_per_hour": (live_cost_per_hour * 1000.0).round() / 1000.0,
            "devices": live_devices,
        },
        "periods": {
            "today_kwh": (today_row.3 * 100.0).round() / 100.0,
            "today_cost": (today_row.3 * settings.rate_per_kwh * 100.0).round() / 100.0,
            "last_7d_kwh": (last_7d_kwh * 100.0).round() / 100.0,
            "last_7d_cost": (last_7d_kwh * settings.rate_per_kwh * 100.0).round() / 100.0,
            "last_30d_kwh": (last_30d_kwh * 100.0).round() / 100.0,
            "last_30d_cost": (last_30d_kwh * settings.rate_per_kwh * 100.0).round() / 100.0,
            "projected_monthly_kwh": (projected_monthly_kwh * 10.0).round() / 10.0,
            "projected_monthly_cost": (projected_monthly_kwh * settings.rate_per_kwh * 100.0).round() / 100.0,
            "hvac_today_hours": (today_row.4 * 10.0).round() / 10.0,
            "hvac_7d_avg_hours": (hvac_7d_avg_hours * 10.0).round() / 10.0,
            "hvac_monthly_est_cost": (hvac_monthly_kwh * settings.rate_per_kwh * 100.0).round() / 100.0,
            "rack_poe_avg_watts_7d": (poe_avg_7d_w * 10.0).round() / 10.0,
            "rack_poe_monthly_est_cost": (poe_monthly_kwh * settings.rate_per_kwh * 100.0).round() / 100.0,
        },
        "daily_series": daily_series,
        "anomalies": anomalies,
    }))
}

fn normalize_hvac_state(raw: Option<&str>) -> &'static str {
    match raw
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "heating" | "heat" | "aux_heat" => "heating",
        "cooling" | "cool" => "cooling",
        _ => "idle",
    }
}

fn extract_event_hvac_state(payload: &Value) -> Option<&'static str> {
    let raw = payload
        .get("state_patch")
        .and_then(|v| v.get("hvac_state"))
        .and_then(Value::as_str)
        .or_else(|| {
            payload
                .get("raw")
                .and_then(|v| v.get("hvac_state"))
                .and_then(Value::as_str)
        })
        .or_else(|| payload.get("hvac_state").and_then(Value::as_str))?;
    Some(normalize_hvac_state(Some(raw)))
}

fn extract_event_prev_hvac_state(payload: &Value) -> Option<&'static str> {
    let raw = payload
        .get("previous_state")
        .and_then(|v| v.get("hvac_state"))
        .and_then(Value::as_str)?;
    Some(normalize_hvac_state(Some(raw)))
}

fn extract_event_temp_f(payload: &Value) -> Option<f64> {
    payload
        .get("state_patch")
        .and_then(|v| v.get("current_temp_f"))
        .and_then(Value::as_f64)
        .or_else(|| {
            payload
                .get("raw")
                .and_then(|v| v.get("current_temp_f"))
                .and_then(Value::as_f64)
        })
        .or_else(|| payload.get("current_temp_f").and_then(Value::as_f64))
}

fn build_thermostat_runtime_timeline(
    resource_id: String,
    name: String,
    live_hvac_state: &str,
    live_mode: String,
    live_temp_f: Option<f64>,
    events: &[&DomainEvent],
    window: (DateTime<Utc>, DateTime<Utc>),
) -> ThermostatRuntimeTimeline {
    let (window_start, window_end) = window;
    let live_state = normalize_hvac_state(Some(live_hvac_state));
    let mut min_temp = live_temp_f;
    let mut max_temp = live_temp_f;

    let initial_state = events
        .first()
        .and_then(|ev| extract_event_prev_hvac_state(&ev.payload))
        .unwrap_or(live_state);

    let mut raw_segments: Vec<(&'static str, DateTime<Utc>, DateTime<Utc>)> = Vec::new();
    let mut cur_state = initial_state;
    let mut cur_start = window_start;

    for ev in events {
        if let Some(tf) = extract_event_temp_f(&ev.payload) {
            min_temp = Some(min_temp.map_or(tf, |m| m.min(tf)));
            max_temp = Some(max_temp.map_or(tf, |m| m.max(tf)));
        }
        let ts = ev.timestamp.clamp(window_start, window_end);
        if let Some(next_state) = extract_event_hvac_state(&ev.payload)
            && next_state != cur_state
        {
            if ts > cur_start {
                raw_segments.push((cur_state, cur_start, ts));
            }
            cur_state = next_state;
            cur_start = ts;
        }
    }

    if window_end > cur_start {
        raw_segments.push((cur_state, cur_start, window_end));
    }

    // Merge adjacent segments with identical state (e.g. clamped zero-length boundaries)
    let mut merged: Vec<HvacRuntimeSegment> = Vec::with_capacity(raw_segments.len());
    for (st, start, end) in raw_segments {
        if let Some(last) = merged.last_mut()
            && last.state == st
        {
            last.end = end;
            last.duration_minutes =
                ((last.end - last.start).num_milliseconds() as f64 / 60_000.0).max(0.0);
            continue;
        }
        let mins = ((end - start).num_milliseconds() as f64 / 60_000.0).max(0.0);
        merged.push(HvacRuntimeSegment {
            state: st.to_string(),
            start,
            end,
            duration_minutes: (mins * 10.0).round() / 10.0,
        });
    }

    let mut heating_minutes = 0.0f64;
    let mut cooling_minutes = 0.0f64;
    let mut idle_minutes = 0.0f64;
    let mut heating_cycles = 0u32;
    let mut cooling_cycles = 0u32;
    let mut last_heated_start = None;
    let mut last_heated_end = None;
    let mut last_cooled_start = None;
    let mut last_cooled_end = None;

    for seg in &mut merged {
        let exact_mins = ((seg.end - seg.start).num_milliseconds() as f64 / 60_000.0).max(0.0);
        seg.duration_minutes = (exact_mins * 10.0).round() / 10.0;
        match seg.state.as_str() {
            "heating" => {
                heating_minutes += exact_mins;
                if exact_mins >= 0.2 {
                    heating_cycles += 1;
                    last_heated_start = Some(seg.start);
                    last_heated_end = Some(seg.end);
                }
            }
            "cooling" => {
                cooling_minutes += exact_mins;
                if exact_mins >= 0.2 {
                    cooling_cycles += 1;
                    last_cooled_start = Some(seg.start);
                    last_cooled_end = Some(seg.end);
                }
            }
            _ => {
                idle_minutes += exact_mins;
            }
        }
    }

    ThermostatRuntimeTimeline {
        resource_id,
        name,
        current_hvac_state: live_state.to_string(),
        mode: live_mode,
        current_temp_f: live_temp_f.map(|v| (v * 10.0).round() / 10.0),
        min_temp_f: min_temp.map(|v| (v * 10.0).round() / 10.0),
        max_temp_f: max_temp.map(|v| (v * 10.0).round() / 10.0),
        heating_minutes: (heating_minutes * 10.0).round() / 10.0,
        cooling_minutes: (cooling_minutes * 10.0).round() / 10.0,
        idle_minutes: (idle_minutes * 10.0).round() / 10.0,
        heating_cycles,
        cooling_cycles,
        last_heated_start,
        last_heated_end,
        last_cooled_start,
        last_cooled_end,
        segments: merged,
    }
}

async fn get_climate_runtime(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<ClimateRuntimeQuery>,
) -> Result<Json<ClimateRuntimeReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let hours = q.hours.unwrap_or(24).clamp(1, 168);
    let now = Utc::now();
    let window_start = now - Duration::hours(hours);

    let resources = state
        .app
        .store()
        .list_resources()
        .await
        .map_err(|e| ApiError::internal(corr.clone(), e.to_string()))?;
    let thermostats: Vec<_> = resources
        .into_iter()
        .filter(|r| r.kind == ResourceKind::Thermostat)
        .collect();

    let telemetry_rows = state
        .app
        .query_telemetry_series(
            &actor,
            TelemetrySeriesQuery {
                metrics: vec![
                    "temp_f".into(),
                    "hvac_heat_run_min".into(),
                    "hvac_cool_run_min".into(),
                ],
                from: window_start,
                to: now,
                resolution: Some("auto".into()),
                limit: Some(5000),
                ..Default::default()
            },
        )
        .await
        .unwrap_or_default();

    let events = state
        .app
        .store()
        .list_events_by_type_since("climate.updated", window_start, 8_000)
        .await
        .map_err(|e| ApiError::internal(corr, e.to_string()))?;

    let mut by_resource: HashMap<ResourceId, Vec<&DomainEvent>> = HashMap::new();
    for ev in &events {
        if let Some(rid) = ev.resource_id {
            by_resource.entry(rid).or_default().push(ev);
        }
    }

    let mut tp_temps: HashMap<uuid::Uuid, (Option<f64>, Option<f64>)> = HashMap::new();
    let mut tp_run_mins: HashMap<uuid::Uuid, (f64, f64)> = HashMap::new();
    for row in &telemetry_rows {
        let Some(rid) = row.resource_id else {
            continue;
        };
        match row.metric.as_str() {
            "temp_f" => {
                let lo = row.min_num.or(row.value_num);
                let hi = row.max_num.or(row.value_num);
                let entry = tp_temps.entry(rid).or_insert((None, None));
                if let Some(v) = lo
                    && v.is_finite()
                {
                    entry.0 = Some(entry.0.map_or(v, |cur| cur.min(v)));
                }
                if let Some(v) = hi
                    && v.is_finite()
                {
                    entry.1 = Some(entry.1.map_or(v, |cur| cur.max(v)));
                }
            }
            "hvac_heat_run_min" => {
                if let Some(v) = row.value_num
                    && v.is_finite()
                    && v > 0.0
                {
                    tp_run_mins.entry(rid).or_insert((0.0, 0.0)).0 +=
                        v * (row.sample_count.max(1) as f64);
                }
            }
            "hvac_cool_run_min" => {
                if let Some(v) = row.value_num
                    && v.is_finite()
                    && v > 0.0
                {
                    tp_run_mins.entry(rid).or_insert((0.0, 0.0)).1 +=
                        v * (row.sample_count.max(1) as f64);
                }
            }
            _ => {}
        }
    }

    let mut timelines = Vec::with_capacity(thermostats.len());
    let mut total_heating_minutes = 0.0f64;
    let mut total_cooling_minutes = 0.0f64;

    for t in thermostats {
        let live_hvac = t
            .state
            .get("hvac_state")
            .and_then(Value::as_str)
            .unwrap_or("idle");
        let live_mode = t
            .state
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("off")
            .to_string();
        let live_temp = t
            .state
            .get("temp_f")
            .or_else(|| t.state.get("current_temp_f"))
            .and_then(Value::as_f64);
        let evs = by_resource.get(&t.id).map(Vec::as_slice).unwrap_or(&[]);
        let mut tl = build_thermostat_runtime_timeline(
            t.id.to_string(),
            t.name,
            live_hvac,
            live_mode,
            live_temp,
            evs,
            (window_start, now),
        );
        if let Some((tp_min, tp_max)) = tp_temps.get(&t.id.as_uuid()) {
            if let Some(lo) = tp_min {
                let r = (*lo * 10.0).round() / 10.0;
                tl.min_temp_f = Some(tl.min_temp_f.map_or(r, |cur| cur.min(r)));
            }
            if let Some(hi) = tp_max {
                let r = (*hi * 10.0).round() / 10.0;
                tl.max_temp_f = Some(tl.max_temp_f.map_or(r, |cur| cur.max(r)));
            }
        }
        if evs.is_empty()
            && let Some((heat_m, cool_m)) = tp_run_mins.get(&t.id.as_uuid())
        {
            if *heat_m > 0.0 {
                tl.heating_minutes = (*heat_m * 10.0).round() / 10.0;
            }
            if *cool_m > 0.0 {
                tl.cooling_minutes = (*cool_m * 10.0).round() / 10.0;
            }
        }
        total_heating_minutes += tl.heating_minutes;
        total_cooling_minutes += tl.cooling_minutes;
        timelines.push(tl);
    }

    Ok(Json(ClimateRuntimeReport {
        hours,
        window_start,
        window_end: now,
        total_heating_minutes: (total_heating_minutes * 10.0).round() / 10.0,
        total_cooling_minutes: (total_cooling_minutes * 10.0).round() / 10.0,
        thermostats: timelines,
    }))
}

fn extract_event_target_f(payload: &Value) -> Option<f64> {
    payload
        .get("state_patch")
        .and_then(|v| v.get("target_temp_f"))
        .and_then(Value::as_f64)
        .or_else(|| {
            payload
                .get("raw")
                .and_then(|v| v.get("target_temp_f"))
                .and_then(Value::as_f64)
        })
        .or_else(|| payload.get("target_temp_f").and_then(Value::as_f64))
}

fn extract_event_humidity(payload: &Value) -> Option<f64> {
    payload
        .get("state_patch")
        .and_then(|v| v.get("humidity_pct"))
        .and_then(Value::as_f64)
        .or_else(|| {
            payload
                .get("raw")
                .and_then(|v| v.get("humidity_pct"))
                .and_then(Value::as_f64)
        })
        .or_else(|| payload.get("humidity_pct").and_then(Value::as_f64))
}

fn downsample_evenly<T: Clone>(items: &[T], max_points: usize) -> Vec<T> {
    if items.len() <= max_points || max_points < 2 {
        return items.to_vec();
    }
    let mut out = Vec::with_capacity(max_points);
    let last = items.len() - 1;
    for i in 0..max_points {
        let idx = (i * last) / (max_points - 1);
        out.push(items[idx].clone());
    }
    out
}

fn hvac_state_at_ts(segments: &[HvacRuntimeSegment], ts: DateTime<Utc>) -> String {
    for seg in segments {
        if ts >= seg.start && ts <= seg.end {
            return seg.state.clone();
        }
    }
    "idle".to_string()
}

async fn get_telemetry_series(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<ClimateRuntimeQuery>,
) -> Result<Json<TelemetrySeriesReport>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let hours = q.hours.unwrap_or(24).clamp(1, 168);
    let now = Utc::now();
    let window_start = now - Duration::hours(hours);

    let resources = state
        .app
        .store()
        .list_resources()
        .await
        .map_err(|e| ApiError::internal(corr.clone(), e.to_string()))?;
    let thermostats: Vec<_> = resources
        .iter()
        .filter(|r| r.kind == ResourceKind::Thermostat)
        .cloned()
        .collect();
    let network_resource_ids: std::collections::HashSet<uuid::Uuid> = resources
        .iter()
        .filter(|r| r.kind == ResourceKind::NetworkDevice)
        .map(|r| r.id.as_uuid())
        .collect();

    // Primary read from `telemetry_points` via `AppService::query_telemetry_series`
    let telemetry_rows = state
        .app
        .query_telemetry_series(
            &actor,
            TelemetrySeriesQuery {
                metrics: vec![
                    "temp_f".into(),
                    "target_temp_f".into(),
                    "humidity_pct".into(),
                    "latency_ms".into(),
                    "connected_clients".into(),
                    "power_w".into(),
                    "poe_power_w".into(),
                ],
                from: window_start,
                to: now,
                resolution: Some("auto".into()),
                limit: Some(5000),
                ..Default::default()
            },
        )
        .await
        .unwrap_or_default();

    let climate_events = state
        .app
        .store()
        .list_events_by_type_since("climate.updated", window_start, 8_000)
        .await
        .map_err(|e| ApiError::internal(corr.clone(), e.to_string()))?;

    let mut by_resource: HashMap<ResourceId, Vec<&DomainEvent>> = HashMap::new();
    for ev in &climate_events {
        if let Some(rid) = ev.resource_id {
            by_resource.entry(rid).or_default().push(ev);
        }
    }

    // Group thermostat telemetry_points by (resource_id, timestamp_sec)
    #[derive(Default)]
    struct ThermoTpBucket {
        ts: Option<DateTime<Utc>>,
        temp_f: Option<f64>,
        target_f: Option<f64>,
        humidity_pct: Option<f64>,
    }
    let mut thermo_tp_by_res: HashMap<uuid::Uuid, std::collections::BTreeMap<i64, ThermoTpBucket>> =
        HashMap::new();
    for row in &telemetry_rows {
        let Some(rid) = row.resource_id else {
            continue;
        };
        let Some(val) = row.value_num else {
            continue;
        };
        if !val.is_finite() {
            continue;
        }
        if !matches!(
            row.metric.as_str(),
            "temp_f" | "target_temp_f" | "humidity_pct"
        ) {
            continue;
        }
        let bucket_sec = row.ts.timestamp();
        let entry = thermo_tp_by_res
            .entry(rid)
            .or_default()
            .entry(bucket_sec)
            .or_default();
        entry.ts.get_or_insert(row.ts);
        match row.metric.as_str() {
            "temp_f" => entry.temp_f = Some(val),
            "target_temp_f" => entry.target_f = Some(val),
            "humidity_pct" => entry.humidity_pct = Some(val),
            _ => {}
        }
    }

    let mut thermo_series = Vec::with_capacity(thermostats.len());
    let mut active_bands = Vec::new();
    for t in thermostats {
        let live_hvac = t
            .state
            .get("hvac_state")
            .and_then(Value::as_str)
            .unwrap_or("idle");
        let live_mode = t
            .state
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("off")
            .to_string();
        let live_temp = t
            .state
            .get("temp_f")
            .or_else(|| t.state.get("current_temp_f"))
            .and_then(Value::as_f64);
        let live_target = t.state.get("target_temp_f").and_then(Value::as_f64);
        let live_hum = t
            .state
            .get("humidity_pct")
            .or_else(|| t.state.get("humidity"))
            .and_then(Value::as_f64);

        let evs = by_resource.get(&t.id).map(Vec::as_slice).unwrap_or(&[]);

        let tl = build_thermostat_runtime_timeline(
            t.id.to_string(),
            t.name.clone(),
            live_hvac,
            live_mode,
            live_temp,
            evs,
            (window_start, now),
        );
        for seg in &tl.segments {
            if seg.state == "heating" || seg.state == "cooling" {
                active_bands.push(seg.clone());
            }
        }

        let mut pts: Vec<ClimateSeriesPoint> = Vec::new();
        let tp_points = thermo_tp_by_res.get(&t.id.as_uuid());
        let earliest_tp_ts =
            tp_points.and_then(|m| m.values().find(|b| b.temp_f.is_some()).and_then(|b| b.ts));

        // Fallback to `climate.updated` domain_events for pre-migration historical gaps
        for ev in evs {
            if let Some(cutoff) = earliest_tp_ts
                && ev.timestamp >= cutoff
            {
                continue;
            }
            if let Some(tf) = extract_event_temp_f(&ev.payload) {
                pts.push(ClimateSeriesPoint {
                    timestamp: ev.timestamp,
                    temp_f: (tf * 10.0).round() / 10.0,
                    target_f: extract_event_target_f(&ev.payload)
                        .map(|v| (v * 10.0).round() / 10.0),
                    humidity_pct: extract_event_humidity(&ev.payload).map(f64::round),
                    hvac_state: extract_event_hvac_state(&ev.payload)
                        .unwrap_or("idle")
                        .to_string(),
                });
            }
        }

        if let Some(tp_map) = tp_points {
            let mut last_target = pts.last().and_then(|p| p.target_f).or(live_target);
            let mut last_hum = pts.last().and_then(|p| p.humidity_pct).or(live_hum);
            for bucket in tp_map.values() {
                if let Some(tg) = bucket.target_f {
                    last_target = Some(tg);
                }
                if let Some(hm) = bucket.humidity_pct {
                    last_hum = Some(hm);
                }
                if let (Some(ts), Some(tf)) = (bucket.ts, bucket.temp_f) {
                    pts.push(ClimateSeriesPoint {
                        timestamp: ts,
                        temp_f: (tf * 10.0).round() / 10.0,
                        target_f: last_target.map(|v| (v * 10.0).round() / 10.0),
                        humidity_pct: last_hum.map(f64::round),
                        hvac_state: hvac_state_at_ts(&tl.segments, ts),
                    });
                }
            }
        }

        if let Some(tf) = live_temp {
            pts.push(ClimateSeriesPoint {
                timestamp: now,
                temp_f: (tf * 10.0).round() / 10.0,
                target_f: live_target.map(|v| (v * 10.0).round() / 10.0),
                humidity_pct: live_hum.map(f64::round),
                hvac_state: normalize_hvac_state(Some(live_hvac)).to_string(),
            });
        }
        thermo_series.push(ThermostatTelemetrySeries {
            resource_id: t.id.to_string(),
            name: t.name,
            current_temp_f: live_temp.map(|v| (v * 10.0).round() / 10.0),
            points: downsample_evenly(&pts, 96),
        });
    }

    // WAN & ISP health history: read primarily from `telemetry_points` (`latency_ms`,
    // `connected_clients`, `poe_power_w`, `power_w`), with `network.wan_probe` domain_events fallback
    let wan_events = state
        .app
        .store()
        .list_events_by_type_since("network.wan_probe", window_start, 4_000)
        .await
        .map_err(|e| ApiError::internal(corr, e.to_string()))?;

    #[derive(Default)]
    struct WanTpBucket {
        ts: Option<DateTime<Utc>>,
        latency_ms: Option<f64>,
        clients: Option<i64>,
        poe_watts: Option<f64>,
    }
    let mut wan_tp_map: std::collections::BTreeMap<i64, WanTpBucket> =
        std::collections::BTreeMap::new();
    for row in &telemetry_rows {
        let Some(val) = row.value_num else {
            continue;
        };
        if !val.is_finite() {
            continue;
        }
        let bucket_sec = (row.ts.timestamp() / 30) * 30;
        match row.metric.as_str() {
            "latency_ms" => {
                let entry = wan_tp_map.entry(bucket_sec).or_default();
                entry.ts.get_or_insert(row.ts);
                entry.latency_ms = Some(val);
            }
            "connected_clients" => {
                let entry = wan_tp_map.entry(bucket_sec).or_default();
                entry.ts.get_or_insert(row.ts);
                entry.clients = Some(val.round() as i64);
            }
            "poe_power_w" => {
                let entry = wan_tp_map.entry(bucket_sec).or_default();
                entry.ts.get_or_insert(row.ts);
                entry.poe_watts = Some(val);
            }
            "power_w"
                if row
                    .resource_id
                    .is_some_and(|rid| network_resource_ids.contains(&rid)) =>
            {
                let entry = wan_tp_map.entry(bucket_sec).or_default();
                entry.ts.get_or_insert(row.ts);
                entry.poe_watts.get_or_insert(val);
            }
            _ => {}
        }
    }

    let tp_wan_points: Vec<_> = wan_tp_map
        .into_values()
        .filter(|b| b.latency_ms.is_some() && b.ts.is_some())
        .collect();
    let earliest_tp_wan = tp_wan_points.first().and_then(|b| b.ts);

    let mut raw_wan: Vec<WanProbePoint> = Vec::new();
    let mut up_count = 0usize;
    let mut lat_sum = 0.0f64;
    let mut lat_n = 0usize;
    let mut lat_min: Option<f64> = None;
    let mut lat_max: Option<f64> = None;
    let mut dns_sum = 0.0f64;
    let mut dns_n = 0usize;

    // Fallback to `network.wan_probe` domain_events for pre-migration historical gaps (or when telemetry_points has no latency rows)
    for ev in &wan_events {
        if let Some(cutoff) = earliest_tp_wan
            && ev.timestamp >= cutoff
        {
            continue;
        }
        let p = &ev.payload;
        let status = p
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("up")
            .to_string();
        if status != "down" {
            up_count += 1;
        }
        let avg_lat = p.get("avg_latency_ms").and_then(Value::as_f64);
        if let Some(l) = avg_lat {
            lat_sum += l;
            lat_n += 1;
            lat_min = Some(lat_min.map_or(l, |m| m.min(l)));
            lat_max = Some(lat_max.map_or(l, |m| m.max(l)));
        }
        let dns = p.get("dns_ms").and_then(Value::as_f64);
        if let Some(d) = dns {
            dns_sum += d;
            dns_n += 1;
        }
        raw_wan.push(WanProbePoint {
            timestamp: ev.timestamp,
            status,
            cloudflare_ms: p.get("cloudflare_ms").and_then(Value::as_f64),
            google_ms: p.get("google_ms").and_then(Value::as_f64),
            avg_latency_ms: avg_lat,
            dns_ms: dns,
            jitter_ms: p.get("jitter_ms").and_then(Value::as_f64),
            packet_loss_pct: p
                .get("packet_loss_pct")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            clients: p.get("clients").and_then(Value::as_i64).unwrap_or(0),
            poe_watts: p.get("poe_watts").and_then(Value::as_f64).unwrap_or(0.0),
        });
    }

    for bucket in tp_wan_points {
        let Some(ts) = bucket.ts else {
            continue;
        };
        let lat_opt = bucket.latency_ms;
        let clients_opt = bucket.clients;
        let poe_opt = bucket.poe_watts;
        // Enrich with nearest matching `network.wan_probe` event within ±30s if available
        let near_ev = wan_events
            .iter()
            .find(|ev| (ev.timestamp - ts).num_seconds().abs() <= 30);
        let status = near_ev
            .and_then(|ev| ev.payload.get("status").and_then(Value::as_str))
            .unwrap_or("up")
            .to_string();
        if status != "down" {
            up_count += 1;
        }
        if let Some(l) = lat_opt {
            lat_sum += l;
            lat_n += 1;
            lat_min = Some(lat_min.map_or(l, |m| m.min(l)));
            lat_max = Some(lat_max.map_or(l, |m| m.max(l)));
        }
        let dns = near_ev.and_then(|ev| ev.payload.get("dns_ms").and_then(Value::as_f64));
        if let Some(d) = dns {
            dns_sum += d;
            dns_n += 1;
        }
        raw_wan.push(WanProbePoint {
            timestamp: ts,
            status,
            cloudflare_ms: near_ev
                .and_then(|ev| ev.payload.get("cloudflare_ms").and_then(Value::as_f64)),
            google_ms: near_ev.and_then(|ev| ev.payload.get("google_ms").and_then(Value::as_f64)),
            avg_latency_ms: lat_opt.map(|v| (v * 10.0).round() / 10.0),
            dns_ms: dns,
            jitter_ms: near_ev.and_then(|ev| ev.payload.get("jitter_ms").and_then(Value::as_f64)),
            packet_loss_pct: near_ev
                .and_then(|ev| ev.payload.get("packet_loss_pct").and_then(Value::as_f64))
                .unwrap_or(0.0),
            clients: clients_opt
                .or_else(|| {
                    near_ev.and_then(|ev| ev.payload.get("clients").and_then(Value::as_i64))
                })
                .unwrap_or(0),
            poe_watts: poe_opt
                .or_else(|| {
                    near_ev.and_then(|ev| ev.payload.get("poe_watts").and_then(Value::as_f64))
                })
                .unwrap_or(0.0),
        });
    }

    let probe_count = raw_wan.len();
    let uptime_pct = if probe_count > 0 {
        ((up_count as f64 / probe_count as f64) * 1000.0).round() / 10.0
    } else {
        100.0
    };
    let latest = raw_wan.last();
    let wan = WanHealthSummary {
        current_status: latest
            .map(|p| p.status.clone())
            .unwrap_or_else(|| "up".into()),
        uptime_pct,
        probe_count,
        latest_latency_ms: latest.and_then(|p| p.avg_latency_ms),
        avg_latency_ms: (lat_n > 0).then(|| (lat_sum / lat_n as f64 * 10.0).round() / 10.0),
        min_latency_ms: lat_min.map(|v| (v * 10.0).round() / 10.0),
        max_latency_ms: lat_max.map(|v| (v * 10.0).round() / 10.0),
        latest_dns_ms: latest.and_then(|p| p.dns_ms),
        avg_dns_ms: (dns_n > 0).then(|| (dns_sum / dns_n as f64 * 10.0).round() / 10.0),
        latest_jitter_ms: latest.and_then(|p| p.jitter_ms),
        points: downsample_evenly(&raw_wan, 96),
    };

    Ok(Json(TelemetrySeriesReport {
        hours,
        window_start,
        window_end: now,
        thermostats: thermo_series,
        active_bands,
        wan,
    }))
}

async fn get_fts_search(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<FtsSearchQuery>,
) -> Result<Json<Vec<FtsSearchHit>>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let limit = q.limit.unwrap_or(20).clamp(1, 50);
    let hits = state
        .app
        .store()
        .universal_fts_search(&q.q, limit)
        .await
        .map_err(|e| ApiError::internal(corr, e.to_string()))?;
    Ok(Json(hits))
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CircuitLoadContributor {
    pub name: String,
    pub watts: f64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CircuitLiveLoad {
    pub circuit_id: String,
    pub panel_asset_id: String,
    pub label: String,
    pub positions: Vec<i32>,
    pub amperes: Option<i32>,
    pub voltage: i32,
    pub continuous_capacity_watts: Option<f64>,
    pub live_watts: f64,
    pub estimated_amps: f64,
    pub load_pct: Option<f64>,
    /// `"idle"` | `"nominal"` | `"elevated"` | `"high"`
    pub status: String,
    pub contributors: Vec<CircuitLoadContributor>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CircuitLoadsResponse {
    pub generated_at: DateTime<Utc>,
    pub total_live_watts: f64,
    pub live_cost_per_hour: f64,
    pub projected_monthly_usd: f64,
    pub rate_per_kwh: f64,
    pub currency: String,
    pub active_circuits_count: usize,
    pub circuits: Vec<CircuitLiveLoad>,
}

async fn get_circuit_loads(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<CircuitLoadsResponse>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let store = state.app.store();
    let settings = load_energy_settings(store).await;
    let circuits = store.list_house_circuits(None).await.unwrap_or_default();
    let assets = store.list_house_assets(None).await.unwrap_or_default();
    let relationships = store
        .list_house_relationships(None, None)
        .await
        .unwrap_or_default();
    let resources = store.list_resources().await.unwrap_or_default();

    let resp = compute_circuit_loads(
        Utc::now(),
        &settings,
        &circuits,
        &assets,
        &relationships,
        &resources,
    );
    Ok(Json(resp))
}

fn estimate_resource_live_watts(
    r: &sentinel_core::Resource,
    settings: &EnergySettings,
) -> Option<(f64, &'static str)> {
    if let Some(w) = r
        .state
        .get("poe_power_w")
        .or_else(|| r.state.get("poe_watts"))
        .or_else(|| r.state.get("total_poe_watts"))
        .and_then(Value::as_f64)
        .filter(|w| *w > 0.0)
    {
        return Some((w, "poe"));
    }
    if let Some(w) = r
        .state
        .get("power_w")
        .or_else(|| r.state.get("power_watts"))
        .or_else(|| r.state.get("current_power_w"))
        .or_else(|| r.state.get("watts"))
        .and_then(Value::as_f64)
        .filter(|w| *w > 0.0)
    {
        return Some((w, "plug"));
    }
    if r.kind == ResourceKind::Thermostat {
        let action = r
            .state
            .get("hvac_action")
            .or_else(|| r.state.get("hvac_state"))
            .or_else(|| r.state.get("equipment_status"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        if action.contains("heat") {
            return Some((settings.hvac_heat_kw * 1000.0, "hvac"));
        }
        if action.contains("cool") {
            return Some((settings.hvac_cool_kw * 1000.0, "hvac"));
        }
    }
    if matches!(r.kind, ResourceKind::Light | ResourceKind::LightGroup)
        && r.state.get("on").and_then(Value::as_bool).unwrap_or(false)
    {
        let bri = r
            .state
            .get("brightness")
            .or_else(|| r.state.get("brightness_pct"))
            .and_then(Value::as_f64)
            .unwrap_or(100.0)
            .clamp(5.0, 100.0)
            / 100.0;
        let base_w = if r.kind == ResourceKind::LightGroup {
            24.0
        } else {
            8.5
        };
        return Some((base_w * (0.2 + 0.8 * bri), "lighting"));
    }
    None
}

fn compute_circuit_loads(
    now: DateTime<Utc>,
    settings: &EnergySettings,
    circuits: &[sentinel_core::HouseCircuit],
    assets: &[sentinel_core::HouseAsset],
    relationships: &[sentinel_core::HouseRelationship],
    resources: &[sentinel_core::Resource],
) -> CircuitLoadsResponse {
    // Map resource_id -> house_asset_ids -> circuit_ids
    let mut asset_by_res: HashMap<String, Vec<&str>> = HashMap::new();
    for a in assets {
        if let Some(ref rid) = a.linked_resource_id {
            asset_by_res.entry(rid.clone()).or_default().push(&a.id);
        }
    }
    let mut circuits_by_asset: HashMap<&str, Vec<&str>> = HashMap::new();
    for rel in relationships {
        if rel.source_kind == "circuit" && rel.target_kind == "asset" {
            circuits_by_asset
                .entry(rel.target_id.as_str())
                .or_default()
                .push(rel.source_id.as_str());
        } else if rel.target_kind == "circuit" && rel.source_kind == "asset" {
            circuits_by_asset
                .entry(rel.source_id.as_str())
                .or_default()
                .push(rel.target_id.as_str());
        }
    }

    let mut contribs_by_circuit: HashMap<String, Vec<CircuitLoadContributor>> = HashMap::new();
    let mut total_live_watts = 0.0_f64;

    for r in resources {
        let Some((watts, kind)) = estimate_resource_live_watts(r, settings) else {
            continue;
        };
        total_live_watts += watts;

        // 1. Direct registry relationship link
        let rid_str = r.id.to_string();
        let mut target_circuit_id: Option<String> = None;
        if let Some(asset_ids) = asset_by_res.get(&rid_str) {
            for aid in asset_ids {
                if let Some(cids) = circuits_by_asset.get(aid)
                    && let Some(first) = cids.first()
                {
                    target_circuit_id = Some((*first).to_string());
                    break;
                }
            }
        }

        // 2. Smart fallback matching by category & room/label tokens
        if target_circuit_id.is_none() && !circuits.is_empty() {
            let name_lower = r.name.to_ascii_lowercase();
            let mut best: Option<(&str, i32)> = None;
            for c in circuits {
                let blob = format!(
                    "{} {} {}",
                    c.label_verbatim,
                    c.note.as_deref().unwrap_or(""),
                    c.load_notes.as_deref().unwrap_or("")
                )
                .to_ascii_lowercase();
                let mut score = 0;
                if kind == "hvac"
                    && (blob.contains("hvac")
                        || blob.contains("air handler")
                        || blob.contains("heat pump")
                        || blob.contains("furnace")
                        || blob.contains("a/c"))
                {
                    score += 10;
                } else if kind == "poe"
                    && (blob.contains("rack")
                        || blob.contains("network")
                        || blob.contains("office")
                        || blob.contains("server")
                        || blob.contains("unifi"))
                {
                    score += 9;
                }
                for tok in name_lower
                    .split(|ch: char| !ch.is_ascii_alphanumeric())
                    .filter(|t| t.len() >= 3)
                {
                    if matches!(
                        tok,
                        "the" | "and" | "light" | "lights" | "lamp" | "hue" | "lifx"
                    ) {
                        continue;
                    }
                    if blob.contains(tok) {
                        score += 4;
                    }
                }
                if score > best.map(|(_, s)| s).unwrap_or(0) {
                    best = Some((c.id.as_str(), score));
                }
            }
            if let Some((cid, score)) = best
                && score >= 4
            {
                target_circuit_id = Some(cid.to_string());
            }
        }

        if let Some(cid) = target_circuit_id {
            contribs_by_circuit
                .entry(cid)
                .or_default()
                .push(CircuitLoadContributor {
                    name: r.name.clone(),
                    watts: (watts * 10.0).round() / 10.0,
                    kind: kind.to_string(),
                });
        }
    }

    let mut circuit_rows: Vec<CircuitLiveLoad> = Vec::with_capacity(circuits.len());
    let mut active_circuits_count = 0usize;

    for c in circuits {
        let voltage = if c.pole_count >= 2 { 240 } else { 120 };
        let continuous_capacity_watts = c.amperes.map(|a| (a as f64) * (voltage as f64) * 0.8);
        let contributors = contribs_by_circuit.remove(&c.id).unwrap_or_default();
        let live_watts: f64 = contributors.iter().map(|d| d.watts).sum();
        if live_watts > 0.5 {
            active_circuits_count += 1;
        }
        let estimated_amps = ((live_watts / (voltage as f64)) * 100.0).round() / 100.0;
        let load_pct = continuous_capacity_watts
            .filter(|cap| *cap > 0.0)
            .map(|cap| ((live_watts / cap) * 1000.0).round() / 10.0);
        let status = match load_pct {
            Some(p) if p >= 80.0 => "high",
            Some(p) if p >= 50.0 => "elevated",
            _ if live_watts > 0.5 => "nominal",
            _ => "idle",
        }
        .to_string();

        circuit_rows.push(CircuitLiveLoad {
            circuit_id: c.id.clone(),
            panel_asset_id: c.panel_asset_id.clone(),
            label: c.label_verbatim.clone(),
            positions: c.positions.clone(),
            amperes: c.amperes,
            voltage,
            continuous_capacity_watts,
            live_watts: (live_watts * 10.0).round() / 10.0,
            estimated_amps,
            load_pct,
            status,
            contributors,
        });
    }

    let total_with_overhead = total_live_watts + settings.always_on_overhead_watts;
    let live_cost_per_hour =
        ((total_with_overhead / 1000.0) * settings.rate_per_kwh * 1000.0).round() / 1000.0;
    let projected_monthly_usd =
        ((total_with_overhead / 1000.0) * 24.0 * 30.0 * settings.rate_per_kwh * 100.0).round()
            / 100.0;

    CircuitLoadsResponse {
        generated_at: now,
        total_live_watts: (total_with_overhead * 10.0).round() / 10.0,
        live_cost_per_hour,
        projected_monthly_usd,
        rate_per_kwh: settings.rate_per_kwh,
        currency: settings.currency.clone(),
        active_circuits_count,
        circuits: circuit_rows,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sentinel_core::{CorrelationId, EventId, EventSeverity};

    #[test]
    fn builds_heating_and_idle_runtime_segments() {
        let now = Utc::now();
        let start = now - Duration::hours(2);
        let rid = ResourceId::new();
        let ev1 = DomainEvent {
            id: EventId::new(),
            event_type: "climate.updated".into(),
            schema_version: 1,
            source: "ecobee".into(),
            resource_id: Some(rid),
            timestamp: start + Duration::minutes(30),
            correlation_id: Some(CorrelationId::new()),
            causation_id: None,
            severity: EventSeverity::Info,
            payload: json!({
                "previous_state": { "hvac_state": "idle", "current_temp_f": 69.0 },
                "state_patch": { "hvac_state": "heating", "current_temp_f": 69.0 }
            }),
            persist: true,
        };
        let ev2 = DomainEvent {
            id: EventId::new(),
            event_type: "climate.updated".into(),
            schema_version: 1,
            source: "ecobee".into(),
            resource_id: Some(rid),
            timestamp: start + Duration::minutes(45),
            correlation_id: Some(CorrelationId::new()),
            causation_id: None,
            severity: EventSeverity::Info,
            payload: json!({
                "previous_state": { "hvac_state": "heating", "current_temp_f": 70.5 },
                "state_patch": { "hvac_state": "idle", "current_temp_f": 71.0 }
            }),
            persist: true,
        };
        let refs = vec![&ev1, &ev2];
        let tl = build_thermostat_runtime_timeline(
            rid.to_string(),
            "Main Floor".into(),
            "idle",
            "auto".into(),
            Some(71.0),
            &refs,
            (start, now),
        );
        assert_eq!(tl.heating_cycles, 1);
        assert!((tl.heating_minutes - 15.0).abs() < 0.2);
        assert_eq!(tl.segments.len(), 3);
        assert_eq!(tl.segments[1].state, "heating");
        assert_eq!(tl.min_temp_f, Some(69.0));
        assert_eq!(tl.max_temp_f, Some(71.0));
    }
}
