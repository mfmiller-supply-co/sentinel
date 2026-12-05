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
use chrono::{Datelike, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use sentinel_core::{PermissionScope, ResourceKind};
use sentinel_storage::{HouseholdStatsReport, Store};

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

pub fn stats_router() -> Router<ApiState> {
    Router::new()
        .route("/stats/overview", get(get_stats_overview))
        .route("/stats/wrapped", get(get_stats_wrapped))
        .route("/stats/refresh", post(post_stats_refresh))
        .route("/stats/energy", get(get_energy_insights))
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
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let report = build_energy_insights(state.app.store())
        .await
        .map_err(|e| ApiError::internal(e, corr))?;
    Ok(Json(report))
}

/// Computes whole-home live watt draw, Rack PoE + Smart Plug + HVAC estimated kWh & dollar cost,
/// 14-day stacked series, and statistical baseline anomaly alerts.
pub async fn build_energy_insights(store: &Store) -> Result<Value, String> {
    let settings = load_energy_settings(store).await;
    let now = Utc::now();
    let resources = store.list_resources().await.unwrap_or_default();

    let mut rack_poe_watts = 0.0_f64;
    let mut smart_plug_watts = 0.0_f64;
    let mut hvac_active_kw = 0.0_f64;
    let mut live_devices: Vec<Value> = Vec::new();
    let mut thermostat_holds: Vec<String> = Vec::new();

    for r in &resources {
        let poe = r
            .state
            .get("poe_watts")
            .or_else(|| r.state.get("total_poe_watts"))
            .or_else(|| r.state.get("poe_power_w"))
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
            .get("power_watts")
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
            let cur = r.state.get("current_temp_f").and_then(Value::as_f64);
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

    // Compute per-day estimated kWh from pre-aggregated daily rollups (`avg_poe_watts` + climate activity)
    let avg_hvac_kw = (settings.hvac_heat_kw + settings.hvac_cool_kw) / 2.0;
    let fallback_poe_w = if rack_poe_watts > 0.0 {
        rack_poe_watts
    } else {
        stats_30d.network.avg_poe_watts.unwrap_or(0.0)
    };

    let mut daily_rows: Vec<(String, f64, f64, f64, f64)> = Vec::new();
    for pt in &stats_30d.days {
        let poe_w = pt.avg_poe_watts.unwrap_or(fallback_poe_w);
        let base_kwh =
            ((poe_w + smart_plug_watts + settings.always_on_overhead_watts) * 24.0) / 1000.0;
        let hvac_hours = if pt.climate_events > 0 {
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
