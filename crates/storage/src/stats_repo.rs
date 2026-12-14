//! High-performance household analytics, daily telemetry rollups, and Annual Wrapped engine.
//!
//! Pre-aggregates verbose raw `domain_events`, `house_observations`, `command_executions`, and
//! `automation_runs` into compact per-day rows (`stats_daily_rollups`) inside SQLite so
//! 24h / 7d / 30d / 90d / 365-day queries execute in milliseconds even across years of history.

use std::collections::{BTreeMap, HashMap};

use chrono::{Datelike, Duration, Utc};
use diesel::prelude::*;
use diesel::sql_types::{BigInt, Double, Nullable, Text};
use serde::{Deserialize, Serialize};

use crate::pool::StorageResult;
use crate::repositories::Store;
use crate::schema::stats_daily_rollups;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RankedEntity {
    pub id: Option<String>,
    pub name: String,
    pub subtitle: Option<String>,
    pub count: i64,
    pub share_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyStatPoint {
    pub day: String,
    pub total_events: i64,
    pub total_commands: i64,
    pub automation_runs: i64,
    pub motion_events: i64,
    pub smart_detections: i64,
    pub light_events: i64,
    pub climate_events: i64,
    pub avg_temp_f: Option<f64>,
    pub min_temp_f: Option<f64>,
    pub max_temp_f: Option<f64>,
    pub avg_humidity_pct: Option<f64>,
    pub avg_poe_watts: Option<f64>,
    pub peak_poe_watts: Option<f64>,
    pub peak_clients: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HourlyRhythmPoint {
    pub hour: u8,
    pub label: String,
    pub activity: i64,
    pub detections: i64,
    pub commands: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayHighlight {
    pub day: String,
    pub label: String,
    pub value: f64,
    pub unit: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecurityStats {
    pub total_motion: i64,
    pub total_smart_detections: i64,
    pub person: i64,
    pub vehicle: i64,
    pub package: i64,
    pub animal: i64,
    pub doorbell_rings: i64,
    pub other_smart: i64,
    pub camera_bookmarks: i64,
    pub top_cameras: Vec<RankedEntity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LightingStats {
    pub light_events: i64,
    pub light_commands: i64,
    pub switch_toggles: i64,
    pub brightness_changes: i64,
    pub color_changes: i64,
    pub scene_activations: i64,
    pub top_lights: Vec<RankedEntity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClimateStats {
    pub climate_events: i64,
    pub avg_temp_f: Option<f64>,
    pub min_temp_f: Option<f64>,
    pub max_temp_f: Option<f64>,
    pub avg_target_temp_f: Option<f64>,
    pub avg_humidity_pct: Option<f64>,
    pub hvac_heating_samples: i64,
    pub hvac_cooling_samples: i64,
    pub hvac_idle_samples: i64,
    pub hvac_active_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkStats {
    pub network_events: i64,
    pub peak_clients: i64,
    pub avg_poe_watts: Option<f64>,
    pub peak_poe_watts: Option<f64>,
    pub estimated_poe_kwh: Option<f64>,
    pub guest_passes_issued: i64,
    pub top_apps: Vec<RankedEntity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WrappedHighlight {
    pub id: String,
    pub category: String,
    pub headline: String,
    pub stat_value: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WrappedSummary {
    pub year: i32,
    pub is_december: bool,
    pub days_tracked: i64,
    pub persona_id: String,
    pub persona_title: String,
    pub persona_tagline: String,
    pub persona_traits: Vec<String>,
    pub signature_hour: u8,
    pub signature_hour_label: String,
    pub night_owl_pct: f64,
    pub highlights: Vec<WrappedHighlight>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HouseholdStatsReport {
    pub range: String,
    pub start_date: String,
    pub end_date: String,
    pub generated_at: String,
    pub first_recorded_at: Option<String>,
    pub active_days: i64,
    pub total_events: i64,
    pub total_commands: i64,
    pub automation_runs: i64,
    pub tracked_resources: i64,
    pub healthy_resources: i64,
    pub maintenance_logged: i64,
    pub available_years: Vec<i32>,
    pub days: Vec<DailyStatPoint>,
    pub hourly_rhythm: Vec<HourlyRhythmPoint>,
    pub security: SecurityStats,
    pub lighting: LightingStats,
    pub climate: ClimateStats,
    pub network: NetworkStats,
    pub top_actors: Vec<RankedEntity>,
    pub top_commands: Vec<RankedEntity>,
    pub top_automations: Vec<RankedEntity>,
    pub busiest_day: Option<DayHighlight>,
    pub warmest_day: Option<DayHighlight>,
    pub coolest_day: Option<DayHighlight>,
    pub peak_power_day: Option<DayHighlight>,
    pub wrapped: WrappedSummary,
}

// ── Internal SQLite Query Rows ──────────────────────────────────────────────

#[derive(QueryableByName)]
struct DayEventAggRow {
    #[diesel(sql_type = Text)]
    day: String,
    #[diesel(sql_type = BigInt)]
    total_events: i64,
    #[diesel(sql_type = BigInt)]
    motion_events: i64,
    #[diesel(sql_type = BigInt)]
    smart_detections: i64,
    #[diesel(sql_type = BigInt)]
    person_detections: i64,
    #[diesel(sql_type = BigInt)]
    vehicle_detections: i64,
    #[diesel(sql_type = BigInt)]
    package_detections: i64,
    #[diesel(sql_type = BigInt)]
    animal_detections: i64,
    #[diesel(sql_type = BigInt)]
    doorbell_rings: i64,
    #[diesel(sql_type = BigInt)]
    light_events: i64,
    #[diesel(sql_type = BigInt)]
    climate_events: i64,
    #[diesel(sql_type = BigInt)]
    network_events: i64,
}

#[derive(QueryableByName)]
struct DayCmdAggRow {
    #[diesel(sql_type = Text)]
    day: String,
    #[diesel(sql_type = BigInt)]
    total_commands: i64,
    #[diesel(sql_type = BigInt)]
    light_commands: i64,
}

#[derive(QueryableByName)]
struct DayCountRow {
    #[diesel(sql_type = Text)]
    day: String,
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

#[derive(QueryableByName)]
struct DayHourRow {
    #[diesel(sql_type = Text)]
    day: String,
    #[diesel(sql_type = BigInt)]
    hour: i64,
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

#[derive(QueryableByName)]
struct DayTpDetectionAggRow {
    #[diesel(sql_type = Text)]
    day: String,
    #[diesel(sql_type = BigInt)]
    total_detections: i64,
    #[diesel(sql_type = BigInt)]
    motion_detections: i64,
    #[diesel(sql_type = BigInt)]
    person_detections: i64,
    #[diesel(sql_type = BigInt)]
    vehicle_detections: i64,
    #[diesel(sql_type = BigInt)]
    package_detections: i64,
    #[diesel(sql_type = BigInt)]
    animal_detections: i64,
    #[diesel(sql_type = BigInt)]
    ring_detections: i64,
}

#[derive(QueryableByName)]
struct DayObsAggRow {
    #[diesel(sql_type = Text)]
    day: String,
    #[diesel(sql_type = Nullable<Double>)]
    avg_temp_f: Option<f64>,
    #[diesel(sql_type = Nullable<Double>)]
    min_temp_f: Option<f64>,
    #[diesel(sql_type = Nullable<Double>)]
    max_temp_f: Option<f64>,
    #[diesel(sql_type = Nullable<Double>)]
    avg_humidity_pct: Option<f64>,
    #[diesel(sql_type = Nullable<Double>)]
    avg_poe_watts: Option<f64>,
    #[diesel(sql_type = Nullable<Double>)]
    peak_poe_watts: Option<f64>,
    #[diesel(sql_type = BigInt)]
    peak_clients: i64,
    #[diesel(sql_type = BigInt)]
    network_obs_count: i64,
}

#[derive(QueryableByName)]
struct CountRow {
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

#[derive(QueryableByName)]
struct OptTextRow {
    #[diesel(sql_type = Nullable<Text>)]
    val: Option<String>,
}

#[derive(QueryableByName)]
struct OptDoubleRow {
    #[diesel(sql_type = Nullable<Double>)]
    val: Option<f64>,
}

#[derive(QueryableByName)]
struct RankedRow {
    #[diesel(sql_type = Nullable<Text>)]
    id: Option<String>,
    #[diesel(sql_type = Text)]
    name: String,
    #[diesel(sql_type = Nullable<Text>)]
    subtitle: Option<String>,
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

#[derive(QueryableByName)]
struct HourBucketRow {
    #[diesel(sql_type = BigInt)]
    hour: i64,
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

#[derive(QueryableByName)]
struct TextCountRow {
    #[diesel(sql_type = Text)]
    label: String,
    #[diesel(sql_type = BigInt)]
    cnt: i64,
}

#[derive(Queryable, Insertable)]
#[diesel(table_name = stats_daily_rollups)]
struct DailyRollupRow {
    day: String,
    total_events: i64,
    total_commands: i64,
    automation_runs: i64,
    motion_events: i64,
    smart_detections: i64,
    person_detections: i64,
    vehicle_detections: i64,
    package_detections: i64,
    animal_detections: i64,
    doorbell_rings: i64,
    light_events: i64,
    light_commands: i64,
    climate_events: i64,
    network_events: i64,
    avg_temp_f: Option<f64>,
    min_temp_f: Option<f64>,
    max_temp_f: Option<f64>,
    avg_humidity_pct: Option<f64>,
    avg_poe_watts: Option<f64>,
    peak_poe_watts: Option<f64>,
    peak_clients: i64,
    hourly_activity_json: String,
    updated_at: String,
}

fn format_hour_12(hour: u8) -> String {
    match hour % 24 {
        0 => "12 AM".into(),
        1..=11 => format!("{hour} AM"),
        12 => "12 PM".into(),
        h => format!("{} PM", h - 12),
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn to_ranked(rows: Vec<RankedRow>) -> Vec<RankedEntity> {
    let total: i64 = rows.iter().map(|r| r.cnt).sum();
    rows.into_iter()
        .map(|r| RankedEntity {
            id: r.id,
            name: r.name,
            subtitle: r.subtitle,
            count: r.cnt,
            share_pct: if total > 0 {
                round1((r.cnt as f64 / total as f64) * 100.0)
            } else {
                0.0
            },
        })
        .collect()
}

fn format_command_label(cmd: &str) -> String {
    match cmd {
        "switch.set_state" => "Power Toggles".into(),
        "light.set_brightness" => "Dimmer Changes".into(),
        "light.set_color" => "Color Moods".into(),
        "light.set_color_temp" => "White Temp Shifts".into(),
        "scene.activate" => "Scene Activations".into(),
        "climate.set_target_temperature" => "Thermostat Nudges".into(),
        "network.get_guest_wifi" => "Guest Wi-Fi Lookups".into(),
        "network.authorize_guest" => "Guest Authorizations".into(),
        "homekit.publish_resource" => "Apple Home Syncs".into(),
        other => other.replace(['.', '_'], " "),
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_wrapped_summary(
    year: i32,
    days_tracked: i64,
    total_events: i64,
    total_commands: i64,
    automation_runs: i64,
    hourly: &[HourlyRhythmPoint],
    security: &SecurityStats,
    lighting: &LightingStats,
    climate: &ClimateStats,
    network: &NetworkStats,
    busiest_day: Option<&DayHighlight>,
    top_actors: &[RankedEntity],
) -> WrappedSummary {
    let now = Utc::now();
    let is_december = now.month() == 12;

    let total_hourly: i64 = hourly.iter().map(|h| h.activity).sum();
    let night_hourly: i64 = hourly
        .iter()
        .filter(|h| h.hour >= 22 || h.hour <= 4)
        .map(|h| h.activity)
        .sum();
    let night_owl_pct = if total_hourly > 0 {
        round1((night_hourly as f64 / total_hourly as f64) * 100.0)
    } else {
        0.0
    };

    let sig = hourly
        .iter()
        .max_by_key(|h| h.activity + h.detections * 4 + h.commands * 6)
        .map(|h| h.hour)
        .unwrap_or(20);

    let total_detections = security.total_motion + security.total_smart_detections;

    // Determine household archetype from real behavior
    let (persona_id, persona_title, persona_tagline, persona_traits) = if night_owl_pct >= 28.0 {
        (
            "night_owl_sanctuary",
            "The Night Owl Sanctuary",
            "Your home comes alive after dark — moody lighting, quiet telemetry, and late-night automation.",
            vec![
                format!("{night_owl_pct:.0}% after-hours activity"),
                format!("Peak pulse at {}", format_hour_12(sig)),
                "100% Local-First".into(),
            ],
        )
    } else if total_detections >= 250 && security.top_cameras.len() >= 2 {
        (
            "cozy_fortress",
            "The Cozy Fortress",
            "Eyes on every perimeter, warm lights inside, and zero cloud subscriptions holding your data hostage.",
            vec![
                format!("{total_detections} camera moments"),
                climate
                    .avg_temp_f
                    .map(|t| format!("{t:.1}°F average comfort"))
                    .unwrap_or_else(|| "Climate Tuned".into()),
                "Self-Hosted Shield".into(),
            ],
        )
    } else if lighting.light_events + lighting.light_commands >= 200 {
        (
            "luminous_studio",
            "The Luminous Studio",
            "Dialed-in scenes, effortless dimmers, and room-by-room ambiance tailored to every hour.",
            vec![
                format!(
                    "{} light shifts",
                    lighting.light_events + lighting.light_commands
                ),
                format!("Peak hour {}", format_hour_12(sig)),
                "Atmosphere First".into(),
            ],
        )
    } else if automation_runs >= 25 {
        (
            "autopilot_haven",
            "The Autopilot Haven",
            "Schedules and rules do the heavy lifting silently while your house runs like clockwork.",
            vec![
                format!("{automation_runs} automated runs"),
                format!("{total_commands} manual overrides"),
                "Zero Friction".into(),
            ],
        )
    } else {
        (
            "command_deck",
            "The Sovereign Command Center",
            "Private hardware, local telemetry, and every room wired into one calm glass cockpit.",
            vec![
                format!("{total_events} local signals"),
                format!("{days_tracked} active days"),
                "Zero Cloud Lock-In".into(),
            ],
        )
    };

    let mut highlights = Vec::new();
    highlights.push(WrappedHighlight {
        id: "signals".into(),
        category: "Telemetry".into(),
        headline: "Local Signals Processed".into(),
        stat_value: format!("{total_events}"),
        detail: format!(
            "Tracked privately on your own hardware across {days_tracked} active {}.",
            if days_tracked == 1 { "day" } else { "days" }
        ),
    });

    if let Some(top_cam) = security.top_cameras.first() {
        highlights.push(WrappedHighlight {
            id: "top_camera".into(),
            category: "Perimeter".into(),
            headline: format!("{} Was Your MVP Camera", top_cam.name),
            stat_value: format!("{} alerts", top_cam.count),
            detail: format!(
                "Captured {:.0}% of all camera detections ({} people, {} vehicles, {} packages).",
                top_cam.share_pct, security.person, security.vehicle, security.package
            ),
        });
    }

    if let Some(avg_t) = climate.avg_temp_f {
        let range_txt = match (climate.min_temp_f, climate.max_temp_f) {
            (Some(lo), Some(hi)) => format!("Ranged from {lo:.1}°F to {hi:.1}°F indoors."),
            _ => "Steady indoor comfort all season.".into(),
        };
        highlights.push(WrappedHighlight {
            id: "climate".into(),
            category: "Comfort".into(),
            headline: "Your Sweet-Spot Climate".into(),
            stat_value: format!("{avg_t:.1}°F"),
            detail: format!(
                "{range_txt} Average humidity held at {:.0}%.",
                climate.avg_humidity_pct.unwrap_or(45.0)
            ),
        });
    }

    if lighting.light_events + lighting.light_commands > 0 {
        let top_room = lighting
            .top_lights
            .first()
            .map(|l| format!("Most tapped: {}.", l.name))
            .unwrap_or_else(|| "Every room tuned to perfection.".into());
        highlights.push(WrappedHighlight {
            id: "lighting".into(),
            category: "Lighting".into(),
            headline: "Lights Set the Mood".into(),
            stat_value: format!("{} shifts", lighting.light_events + lighting.light_commands),
            detail: format!(
                "{} toggles & {} dimmer adjustments. {top_room}",
                lighting.switch_toggles, lighting.brightness_changes
            ),
        });
    }

    if let Some(poe) = network.avg_poe_watts {
        highlights.push(WrappedHighlight {
            id: "network".into(),
            category: "Network".into(),
            headline: "Always-On Rack Pulse".into(),
            stat_value: format!("{poe:.1}W avg"),
            detail: format!(
                "Peaked at {:.1}W PoE and {} connected devices on your LAN.",
                network.peak_poe_watts.unwrap_or(poe),
                network.peak_clients
            ),
        });
    }

    if let Some(top_actor) = top_actors.first() {
        highlights.push(WrappedHighlight {
            id: "captain".into(),
            category: "Household".into(),
            headline: format!("{} Held the Controls", top_actor.name),
            stat_value: format!("{} cmds", top_actor.count),
            detail: format!(
                "Issued {:.0}% of household commands across Sentinel.",
                top_actor.share_pct
            ),
        });
    } else if let Some(peak) = busiest_day {
        highlights.push(WrappedHighlight {
            id: "peak_day".into(),
            category: "Milestone".into(),
            headline: "Your Busiest Day".into(),
            stat_value: peak.day.clone(),
            detail: format!(
                "Logged {:.0} {} in a single 24-hour stretch.",
                peak.value, peak.unit
            ),
        });
    }

    WrappedSummary {
        year,
        is_december,
        days_tracked,
        persona_id: persona_id.into(),
        persona_title: persona_title.into(),
        persona_tagline: persona_tagline.into(),
        persona_traits,
        signature_hour: sig,
        signature_hour_label: format_hour_12(sig),
        night_owl_pct,
        highlights,
    }
}

fn rollup_days_sync(conn: &mut SqliteConnection, min_day: Option<&str>) -> StorageResult<usize> {
    let day_filter_ev = min_day.map(|d| format!("{d}T00:00:00")).unwrap_or_default();

    let ev_rows: Vec<DayEventAggRow> = if let Some(start_ts) =
        (!day_filter_ev.is_empty()).then_some(&day_filter_ev)
    {
        diesel::sql_query(
            "SELECT
                substr(timestamp, 1, 10) AS day,
                COUNT(*) AS total_events,
                SUM(CASE WHEN event_type = 'motion.detected' THEN 1 ELSE 0 END) AS motion_events,
                SUM(CASE WHEN event_type = 'smart.detected' THEN 1 ELSE 0 END) AS smart_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'person'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"person\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%person%')
                ) THEN 1 ELSE 0 END) AS person_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'vehicle'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"vehicle\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%vehicle%')
                ) THEN 1 ELSE 0 END) AS vehicle_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'package'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"package\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%package%')
                ) THEN 1 ELSE 0 END) AS package_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'animal'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"animal\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%animal%')
                ) THEN 1 ELSE 0 END) AS animal_detections,
                SUM(CASE WHEN event_type IN ('doorbell.ring', 'ring.detected')
                    OR (event_type = 'smart.detected' AND (
                        lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'ring'
                        OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"ring\"%'
                        OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%ring%')
                    )) THEN 1 ELSE 0 END) AS doorbell_rings,
                SUM(CASE WHEN event_type LIKE 'light.%' THEN 1 ELSE 0 END) AS light_events,
                SUM(CASE WHEN event_type LIKE 'climate.%' THEN 1 ELSE 0 END) AS climate_events,
                SUM(CASE WHEN event_type LIKE 'network.%' THEN 1 ELSE 0 END) AS network_events
             FROM domain_events
             WHERE timestamp >= ?
             GROUP BY substr(timestamp, 1, 10)",
        )
        .bind::<Text, _>(start_ts)
        .load(conn)?
    } else {
        diesel::sql_query(
            "SELECT
                substr(timestamp, 1, 10) AS day,
                COUNT(*) AS total_events,
                SUM(CASE WHEN event_type = 'motion.detected' THEN 1 ELSE 0 END) AS motion_events,
                SUM(CASE WHEN event_type = 'smart.detected' THEN 1 ELSE 0 END) AS smart_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'person'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"person\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%person%')
                ) THEN 1 ELSE 0 END) AS person_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'vehicle'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"vehicle\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%vehicle%')
                ) THEN 1 ELSE 0 END) AS vehicle_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'package'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"package\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%package%')
                ) THEN 1 ELSE 0 END) AS package_detections,
                SUM(CASE WHEN event_type = 'smart.detected' AND (
                    lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'animal'
                    OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"animal\"%'
                    OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%animal%')
                ) THEN 1 ELSE 0 END) AS animal_detections,
                SUM(CASE WHEN event_type IN ('doorbell.ring', 'ring.detected')
                    OR (event_type = 'smart.detected' AND (
                        lower(COALESCE(json_extract(payload_json, '$.detection_kind'), '')) = 'ring'
                        OR lower(COALESCE(json_extract(payload_json, '$.detection_kinds'), '')) LIKE '%\"ring\"%'
                        OR (json_extract(payload_json, '$.detection_kind') IS NULL AND json_extract(payload_json, '$.detection_kinds') IS NULL AND lower(payload_json) LIKE '%ring%')
                    )) THEN 1 ELSE 0 END) AS doorbell_rings,
                SUM(CASE WHEN event_type LIKE 'light.%' THEN 1 ELSE 0 END) AS light_events,
                SUM(CASE WHEN event_type LIKE 'climate.%' THEN 1 ELSE 0 END) AS climate_events,
                SUM(CASE WHEN event_type LIKE 'network.%' THEN 1 ELSE 0 END) AS network_events
             FROM domain_events
             GROUP BY substr(timestamp, 1, 10)",
        )
        .load(conn)?
    };

    let tp_det_rows: Vec<DayTpDetectionAggRow> = if !day_filter_ev.is_empty() {
        diesel::sql_query(
            "SELECT
                substr(ts, 1, 10) AS day,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) != 'motion' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS total_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'motion' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS motion_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'person' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS person_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'vehicle' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS vehicle_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'package' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS package_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'animal' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS animal_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'ring' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS ring_detections
             FROM telemetry_points
             WHERE metric = 'camera_detection_count' AND ts >= ?
             GROUP BY substr(ts, 1, 10)",
        )
        .bind::<Text, _>(&day_filter_ev)
        .load(conn)?
    } else {
        diesel::sql_query(
            "SELECT
                substr(ts, 1, 10) AS day,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) != 'motion' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS total_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'motion' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS motion_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'person' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS person_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'vehicle' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS vehicle_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'package' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS package_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'animal' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS animal_detections,
                CAST(COALESCE(SUM(CASE WHEN lower(COALESCE(json_extract(tags_json, '$.detection_kind'), '')) = 'ring' THEN COALESCE(value_num, 1) ELSE 0 END), 0) AS INTEGER) AS ring_detections
             FROM telemetry_points
             WHERE metric = 'camera_detection_count'
             GROUP BY substr(ts, 1, 10)",
        )
        .load(conn)?
    };

    let cmd_rows: Vec<DayCmdAggRow> = if !day_filter_ev.is_empty() {
        diesel::sql_query(
            "SELECT
                substr(created_at, 1, 10) AS day,
                COUNT(*) AS total_commands,
                SUM(CASE WHEN command_name LIKE 'light.%' OR command_name IN ('switch.set_state', 'scene.activate') THEN 1 ELSE 0 END) AS light_commands
             FROM command_executions
             WHERE created_at >= ?
             GROUP BY substr(created_at, 1, 10)",
        )
        .bind::<Text, _>(&day_filter_ev)
        .load(conn)?
    } else {
        diesel::sql_query(
            "SELECT
                substr(created_at, 1, 10) AS day,
                COUNT(*) AS total_commands,
                SUM(CASE WHEN command_name LIKE 'light.%' OR command_name IN ('switch.set_state', 'scene.activate') THEN 1 ELSE 0 END) AS light_commands
             FROM command_executions
             GROUP BY substr(created_at, 1, 10)",
        )
        .load(conn)?
    };

    let auto_rows: Vec<DayCountRow> = if !day_filter_ev.is_empty() {
        diesel::sql_query(
            "SELECT substr(started_at, 1, 10) AS day, COUNT(*) AS cnt
             FROM automation_runs
             WHERE started_at >= ?
             GROUP BY substr(started_at, 1, 10)",
        )
        .bind::<Text, _>(&day_filter_ev)
        .load(conn)?
    } else {
        diesel::sql_query(
            "SELECT substr(started_at, 1, 10) AS day, COUNT(*) AS cnt
             FROM automation_runs
             GROUP BY substr(started_at, 1, 10)",
        )
        .load(conn)?
    };

    let tp_obs_rows: Vec<DayObsAggRow> = if !day_filter_ev.is_empty() {
        diesel::sql_query(
            "SELECT
                substr(ts, 1, 10) AS day,
                AVG(CASE WHEN metric IN ('temp_f', 'current_temp_f') THEN value_num END) AS avg_temp_f,
                MIN(CASE WHEN metric IN ('temp_f', 'current_temp_f') THEN value_num END) AS min_temp_f,
                MAX(CASE WHEN metric IN ('temp_f', 'current_temp_f') THEN value_num END) AS max_temp_f,
                AVG(CASE WHEN metric IN ('humidity_pct', 'humidity') THEN value_num END) AS avg_humidity_pct,
                AVG(CASE WHEN metric IN ('power_w', 'poe_power_w', 'poe_watts', 'power_watts') AND value_num > 0 THEN value_num END) AS avg_poe_watts,
                MAX(CASE WHEN metric IN ('power_w', 'poe_power_w', 'poe_watts', 'power_watts') THEN value_num END) AS peak_poe_watts,
                COALESCE(MAX(CASE WHEN metric = 'connected_clients' THEN CAST(value_num AS INTEGER) END), 0) AS peak_clients,
                SUM(CASE WHEN metric IN ('connected_clients', 'power_w', 'poe_power_w', 'poe_watts', 'power_watts', 'wan_down_mbps', 'wan_up_mbps', 'latency_ms') THEN 1 ELSE 0 END) AS network_obs_count
             FROM telemetry_points
             WHERE ts >= ?
             GROUP BY substr(ts, 1, 10)",
        )
        .bind::<Text, _>(&day_filter_ev)
        .load(conn)?
    } else {
        diesel::sql_query(
            "SELECT
                substr(ts, 1, 10) AS day,
                AVG(CASE WHEN metric IN ('temp_f', 'current_temp_f') THEN value_num END) AS avg_temp_f,
                MIN(CASE WHEN metric IN ('temp_f', 'current_temp_f') THEN value_num END) AS min_temp_f,
                MAX(CASE WHEN metric IN ('temp_f', 'current_temp_f') THEN value_num END) AS max_temp_f,
                AVG(CASE WHEN metric IN ('humidity_pct', 'humidity') THEN value_num END) AS avg_humidity_pct,
                AVG(CASE WHEN metric IN ('power_w', 'poe_power_w', 'poe_watts', 'power_watts') AND value_num > 0 THEN value_num END) AS avg_poe_watts,
                MAX(CASE WHEN metric IN ('power_w', 'poe_power_w', 'poe_watts', 'power_watts') THEN value_num END) AS peak_poe_watts,
                COALESCE(MAX(CASE WHEN metric = 'connected_clients' THEN CAST(value_num AS INTEGER) END), 0) AS peak_clients,
                SUM(CASE WHEN metric IN ('connected_clients', 'power_w', 'poe_power_w', 'poe_watts', 'power_watts', 'wan_down_mbps', 'wan_up_mbps', 'latency_ms') THEN 1 ELSE 0 END) AS network_obs_count
             FROM telemetry_points
             GROUP BY substr(ts, 1, 10)",
        )
        .load(conn)?
    };

    let obs_rows: Vec<DayObsAggRow> = if !day_filter_ev.is_empty() {
        diesel::sql_query(
            "SELECT
                substr(observed_at, 1, 10) AS day,
                AVG(CASE WHEN metric = 'current_temp_f' THEN CAST(value_json AS REAL) END) AS avg_temp_f,
                MIN(CASE WHEN metric = 'current_temp_f' THEN CAST(value_json AS REAL) END) AS min_temp_f,
                MAX(CASE WHEN metric = 'current_temp_f' THEN CAST(value_json AS REAL) END) AS max_temp_f,
                AVG(CASE WHEN metric = 'humidity_pct' THEN CAST(value_json AS REAL) END) AS avg_humidity_pct,
                AVG(CASE WHEN metric IN ('poe_watts', 'power_watts') AND CAST(value_json AS REAL) > 0 THEN CAST(value_json AS REAL) END) AS avg_poe_watts,
                MAX(CASE WHEN metric IN ('poe_watts', 'power_watts') THEN CAST(value_json AS REAL) END) AS peak_poe_watts,
                COALESCE(MAX(CASE WHEN metric = 'connected_clients' THEN CAST(value_json AS INTEGER) END), 0) AS peak_clients,
                SUM(CASE WHEN metric IN ('connected_clients', 'poe_watts', 'power_watts') THEN 1 ELSE 0 END) AS network_obs_count
             FROM house_observations
             WHERE observed_at >= ?
             GROUP BY substr(observed_at, 1, 10)",
        )
        .bind::<Text, _>(&day_filter_ev)
        .load(conn)?
    } else {
        diesel::sql_query(
            "SELECT
                substr(observed_at, 1, 10) AS day,
                AVG(CASE WHEN metric = 'current_temp_f' THEN CAST(value_json AS REAL) END) AS avg_temp_f,
                MIN(CASE WHEN metric = 'current_temp_f' THEN CAST(value_json AS REAL) END) AS min_temp_f,
                MAX(CASE WHEN metric = 'current_temp_f' THEN CAST(value_json AS REAL) END) AS max_temp_f,
                AVG(CASE WHEN metric = 'humidity_pct' THEN CAST(value_json AS REAL) END) AS avg_humidity_pct,
                AVG(CASE WHEN metric IN ('poe_watts', 'power_watts') AND CAST(value_json AS REAL) > 0 THEN CAST(value_json AS REAL) END) AS avg_poe_watts,
                MAX(CASE WHEN metric IN ('poe_watts', 'power_watts') THEN CAST(value_json AS REAL) END) AS peak_poe_watts,
                COALESCE(MAX(CASE WHEN metric = 'connected_clients' THEN CAST(value_json AS INTEGER) END), 0) AS peak_clients,
                SUM(CASE WHEN metric IN ('connected_clients', 'poe_watts', 'power_watts') THEN 1 ELSE 0 END) AS network_obs_count
             FROM house_observations
             GROUP BY substr(observed_at, 1, 10)",
        )
        .load(conn)?
    };

    // Hourly activity excludes noisy high-frequency network telemetry so the 24h rhythm reflects real home life!
    let hour_rows: Vec<DayHourRow> = if !day_filter_ev.is_empty() {
        diesel::sql_query(
            "SELECT
                substr(timestamp, 1, 10) AS day,
                CAST(substr(timestamp, 12, 2) AS INTEGER) AS hour,
                COUNT(*) AS cnt
             FROM domain_events
             WHERE timestamp >= ? AND event_type != 'network.telemetry_updated'
             GROUP BY substr(timestamp, 1, 10), CAST(substr(timestamp, 12, 2) AS INTEGER)",
        )
        .bind::<Text, _>(&day_filter_ev)
        .load(conn)?
    } else {
        diesel::sql_query(
            "SELECT
                substr(timestamp, 1, 10) AS day,
                CAST(substr(timestamp, 12, 2) AS INTEGER) AS hour,
                COUNT(*) AS cnt
             FROM domain_events
             WHERE event_type != 'network.telemetry_updated'
             GROUP BY substr(timestamp, 1, 10), CAST(substr(timestamp, 12, 2) AS INTEGER)",
        )
        .load(conn)?
    };

    let mut by_day: BTreeMap<String, DailyRollupRow> = BTreeMap::new();
    let now_str = Utc::now().to_rfc3339();
    let make_empty = |d: &str| DailyRollupRow {
        day: d.to_string(),
        total_events: 0,
        total_commands: 0,
        automation_runs: 0,
        motion_events: 0,
        smart_detections: 0,
        person_detections: 0,
        vehicle_detections: 0,
        package_detections: 0,
        animal_detections: 0,
        doorbell_rings: 0,
        light_events: 0,
        light_commands: 0,
        climate_events: 0,
        network_events: 0,
        avg_temp_f: None,
        min_temp_f: None,
        max_temp_f: None,
        avg_humidity_pct: None,
        avg_poe_watts: None,
        peak_poe_watts: None,
        peak_clients: 0,
        hourly_activity_json: "[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]".into(),
        updated_at: now_str.clone(),
    };

    for r in ev_rows {
        let entry = by_day
            .entry(r.day.clone())
            .or_insert_with(|| make_empty(&r.day));
        entry.total_events = r.total_events;
        entry.motion_events = r.motion_events;
        entry.smart_detections = r.smart_detections;
        entry.person_detections = r.person_detections;
        entry.vehicle_detections = r.vehicle_detections;
        entry.package_detections = r.package_detections;
        entry.animal_detections = r.animal_detections;
        entry.doorbell_rings = r.doorbell_rings;
        entry.light_events = r.light_events;
        entry.climate_events = r.climate_events;
        entry.network_events = r.network_events;
    }

    for r in tp_det_rows {
        let entry = by_day
            .entry(r.day.clone())
            .or_insert_with(|| make_empty(&r.day));
        entry.motion_events = entry.motion_events.max(r.motion_detections);
        entry.smart_detections = entry.smart_detections.max(r.total_detections);
        entry.person_detections = entry.person_detections.max(r.person_detections);
        entry.vehicle_detections = entry.vehicle_detections.max(r.vehicle_detections);
        entry.package_detections = entry.package_detections.max(r.package_detections);
        entry.animal_detections = entry.animal_detections.max(r.animal_detections);
        entry.doorbell_rings = entry.doorbell_rings.max(r.ring_detections);
    }

    for r in cmd_rows {
        let entry = by_day
            .entry(r.day.clone())
            .or_insert_with(|| make_empty(&r.day));
        entry.total_commands = r.total_commands;
        entry.light_commands = r.light_commands;
    }

    for r in auto_rows {
        let entry = by_day
            .entry(r.day.clone())
            .or_insert_with(|| make_empty(&r.day));
        entry.automation_runs = r.cnt;
    }

    // Read telemetry metrics primarily from `telemetry_points`
    for r in tp_obs_rows {
        let entry = by_day
            .entry(r.day.clone())
            .or_insert_with(|| make_empty(&r.day));
        entry.avg_temp_f = r.avg_temp_f.map(round1);
        entry.min_temp_f = r.min_temp_f.map(round1);
        entry.max_temp_f = r.max_temp_f.map(round1);
        entry.avg_humidity_pct = r.avg_humidity_pct.map(round1);
        entry.avg_poe_watts = r.avg_poe_watts.map(round1);
        entry.peak_poe_watts = r.peak_poe_watts.map(round1);
        entry.peak_clients = r.peak_clients;
        if r.network_obs_count > entry.network_events {
            let delta = r.network_obs_count - entry.network_events;
            entry.network_events = r.network_obs_count;
            entry.total_events += delta;
        }
    }

    // Fallback to `house_observations` only for fields/days lacking `telemetry_points` coverage
    for r in obs_rows {
        let entry = by_day
            .entry(r.day.clone())
            .or_insert_with(|| make_empty(&r.day));
        if entry.avg_temp_f.is_none() {
            entry.avg_temp_f = r.avg_temp_f.map(round1);
        }
        if entry.min_temp_f.is_none() {
            entry.min_temp_f = r.min_temp_f.map(round1);
        }
        if entry.max_temp_f.is_none() {
            entry.max_temp_f = r.max_temp_f.map(round1);
        }
        if entry.avg_humidity_pct.is_none() {
            entry.avg_humidity_pct = r.avg_humidity_pct.map(round1);
        }
        if entry.avg_poe_watts.is_none() {
            entry.avg_poe_watts = r.avg_poe_watts.map(round1);
        }
        if entry.peak_poe_watts.is_none() {
            entry.peak_poe_watts = r.peak_poe_watts.map(round1);
        }
        if r.peak_clients > entry.peak_clients {
            entry.peak_clients = r.peak_clients;
        }
        // Since network.telemetry_updated is ephemeral, count compact network observations
        // so network activity stats remain rich without storing 300+ MB of raw JSON blobs.
        if r.network_obs_count > entry.network_events {
            let delta = r.network_obs_count - entry.network_events;
            entry.network_events = r.network_obs_count;
            entry.total_events += delta;
        }
    }

    // Preserve historical rollup counts on days whose legacy raw rows have already been pruned.
    let existing_rollups: HashMap<String, (i64, i64)> = stats_daily_rollups::table
        .select((
            stats_daily_rollups::day,
            stats_daily_rollups::total_events,
            stats_daily_rollups::network_events,
        ))
        .load::<(String, i64, i64)>(conn)?
        .into_iter()
        .map(|(d, tot, net)| (d, (tot, net)))
        .collect();
    for (day, entry) in &mut by_day {
        if let Some(&(prev_tot, prev_net)) = existing_rollups.get(day) {
            if prev_net > entry.network_events {
                entry.network_events = prev_net;
            }
            if prev_tot > entry.total_events {
                entry.total_events = prev_tot;
            }
        }
    }

    let mut hourly_map: HashMap<String, [i64; 24]> = HashMap::new();
    for r in hour_rows {
        if (0..24).contains(&r.hour) {
            let arr = hourly_map.entry(r.day).or_insert([0; 24]);
            arr[r.hour as usize] = r.cnt;
        }
    }
    for (day, arr) in hourly_map {
        if let Some(entry) = by_day.get_mut(&day)
            && let Ok(json_str) = serde_json::to_string(&arr)
        {
            entry.hourly_activity_json = json_str;
        }
    }

    let upserted = by_day.len();
    for row in by_day.into_values() {
        diesel::replace_into(stats_daily_rollups::table)
            .values(&row)
            .execute(conn)?;
    }

    Ok(upserted)
}

impl Store {
    /// Refreshes `stats_daily_rollups` from raw telemetry tables.
    /// When `force_all` is false, backfills if empty or incrementally refreshes the last 2 days.
    pub async fn refresh_stats_rollups(&self, force_all: bool) -> StorageResult<usize> {
        self.db
            .run(move |conn| {
                let existing_count: i64 =
                    diesel::sql_query("SELECT COUNT(*) AS cnt FROM stats_daily_rollups")
                        .get_result::<CountRow>(conn)?
                        .cnt;
                let min_day = if force_all || existing_count == 0 {
                    None
                } else {
                    Some(
                        (Utc::now() - Duration::days(2))
                            .format("%Y-%m-%d")
                            .to_string(),
                    )
                };
                rollup_days_sync(conn, min_day.as_deref())
            })
            .await
    }

    /// Computes a full household stats & Annual Wrapped report for `[start_date..=end_date]` (`YYYY-MM-DD`).
    pub async fn query_household_stats(
        &self,
        range: String,
        start_day: String,
        end_day: String,
        wrapped_year: i32,
    ) -> StorageResult<HouseholdStatsReport> {
        self.db
            .run(move |conn| {
                // Ensure rollups exist and today/yesterday are reasonably fresh (refresh if stale > 3m)
                let latest_rollup_ts: Option<String> = diesel::sql_query(
                    "SELECT MAX(updated_at) AS val FROM stats_daily_rollups",
                )
                .get_result::<OptTextRow>(conn)?
                .val;
                let needs_refresh = match latest_rollup_ts {
                    None => true,
                    Some(ts) => chrono::DateTime::parse_from_rfc3339(&ts)
                        .map(|dt| (Utc::now() - dt.with_timezone(&Utc)) > Duration::minutes(3))
                        .unwrap_or(true),
                };
                if needs_refresh {
                    let count_existing: i64 =
                        diesel::sql_query("SELECT COUNT(*) AS cnt FROM stats_daily_rollups")
                            .get_result::<CountRow>(conn)?
                            .cnt;
                    let min_day = if count_existing == 0 {
                        None
                    } else {
                        Some((Utc::now() - Duration::days(2)).format("%Y-%m-%d").to_string())
                    };
                    let _ = rollup_days_sync(conn, min_day.as_deref());
                }

                let start_ts = format!("{start_day}T00:00:00");
                let end_ts = format!("{end_day}T23:59:59.999999999Z");

                let rollups: Vec<DailyRollupRow> = stats_daily_rollups::table
                    .filter(stats_daily_rollups::day.ge(&start_day))
                    .filter(stats_daily_rollups::day.le(&end_day))
                    .order(stats_daily_rollups::day.asc())
                    .load(conn)?;

                let mut total_events = 0i64;
                let mut total_commands = 0i64;
                let mut automation_runs = 0i64;
                let mut total_motion = 0i64;
                let mut total_smart = 0i64;
                let mut person = 0i64;
                let mut vehicle = 0i64;
                let mut package = 0i64;
                let mut animal = 0i64;
                let mut doorbell_rings = 0i64;
                let mut light_events = 0i64;
                let mut light_commands = 0i64;
                let mut climate_events = 0i64;
                let mut network_events = 0i64;
                let mut peak_clients = 0i64;

                let mut temp_sum = 0.0f64;
                let mut temp_n = 0i64;
                let mut min_temp_f: Option<f64> = None;
                let mut max_temp_f: Option<f64> = None;
                let mut hum_sum = 0.0f64;
                let mut hum_n = 0i64;
                let mut poe_sum = 0.0f64;
                let mut poe_n = 0i64;
                let mut peak_poe_watts: Option<f64> = None;

                let mut hourly_activity = [0i64; 24];
                let mut busiest_day: Option<DayHighlight> = None;
                let mut warmest_day: Option<DayHighlight> = None;
                let mut coolest_day: Option<DayHighlight> = None;
                let mut peak_power_day: Option<DayHighlight> = None;

                let mut days = Vec::with_capacity(rollups.len());
                for r in &rollups {
                    total_events += r.total_events;
                    total_commands += r.total_commands;
                    automation_runs += r.automation_runs;
                    total_motion += r.motion_events;
                    total_smart += r.smart_detections;
                    person += r.person_detections;
                    vehicle += r.vehicle_detections;
                    package += r.package_detections;
                    animal += r.animal_detections;
                    doorbell_rings += r.doorbell_rings;
                    light_events += r.light_events;
                    light_commands += r.light_commands;
                    climate_events += r.climate_events;
                    network_events += r.network_events;
                    if r.peak_clients > peak_clients {
                        peak_clients = r.peak_clients;
                    }

                    if let Some(t) = r.avg_temp_f {
                        temp_sum += t;
                        temp_n += 1;
                    }
                    if let Some(lo) = r.min_temp_f {
                        min_temp_f = Some(min_temp_f.map_or(lo, |cur| cur.min(lo)));
                        if coolest_day.as_ref().is_none_or(|c| lo < c.value) {
                            coolest_day = Some(DayHighlight {
                                day: r.day.clone(),
                                label: "Coolest Indoor Low".into(),
                                value: round1(lo),
                                unit: "°F".into(),
                            });
                        }
                    }
                    if let Some(hi) = r.max_temp_f {
                        max_temp_f = Some(max_temp_f.map_or(hi, |cur| cur.max(hi)));
                        if warmest_day.as_ref().is_none_or(|w| hi > w.value) {
                            warmest_day = Some(DayHighlight {
                                day: r.day.clone(),
                                label: "Warmest Indoor High".into(),
                                value: round1(hi),
                                unit: "°F".into(),
                            });
                        }
                    }
                    if let Some(h) = r.avg_humidity_pct {
                        hum_sum += h;
                        hum_n += 1;
                    }
                    if let Some(p) = r.avg_poe_watts {
                        poe_sum += p;
                        poe_n += 1;
                    }
                    if let Some(pk) = r.peak_poe_watts {
                        peak_poe_watts = Some(peak_poe_watts.map_or(pk, |cur| cur.max(pk)));
                        if peak_power_day.as_ref().is_none_or(|d| pk > d.value) {
                            peak_power_day = Some(DayHighlight {
                                day: r.day.clone(),
                                label: "Peak Rack PoE Draw".into(),
                                value: round1(pk),
                                unit: "W".into(),
                            });
                        }
                    }

                    // Activity score for busiest day (non-network meaningful signals + detections)
                    let meaningful = r.motion_events
                        + r.smart_detections
                        + r.light_events
                        + r.total_commands
                        + r.automation_runs;
                    if meaningful > 0
                        && busiest_day
                            .as_ref()
                            .is_none_or(|b| (meaningful as f64) > b.value)
                    {
                        busiest_day = Some(DayHighlight {
                            day: r.day.clone(),
                            label: "Most Active Day".into(),
                            value: meaningful as f64,
                            unit: "home events".into(),
                        });
                    }

                    if let Ok(arr) = serde_json::from_str::<Vec<i64>>(&r.hourly_activity_json) {
                        for (i, val) in arr.into_iter().take(24).enumerate() {
                            hourly_activity[i] += val;
                        }
                    }

                    days.push(DailyStatPoint {
                        day: r.day.clone(),
                        total_events: r.total_events,
                        total_commands: r.total_commands,
                        automation_runs: r.automation_runs,
                        motion_events: r.motion_events,
                        smart_detections: r.smart_detections,
                        light_events: r.light_events,
                        climate_events: r.climate_events,
                        avg_temp_f: r.avg_temp_f,
                        min_temp_f: r.min_temp_f,
                        max_temp_f: r.max_temp_f,
                        avg_humidity_pct: r.avg_humidity_pct,
                        avg_poe_watts: r.avg_poe_watts,
                        peak_poe_watts: r.peak_poe_watts,
                        peak_clients: r.peak_clients,
                    });
                }

                // Hourly detections & commands for richer 24h rhythm
                let det_hours: Vec<HourBucketRow> = diesel::sql_query(
                    "SELECT CAST(substr(timestamp, 12, 2) AS INTEGER) AS hour, COUNT(*) AS cnt
                     FROM domain_events
                     WHERE timestamp >= ? AND timestamp <= ?
                       AND event_type IN ('motion.detected', 'smart.detected', 'doorbell.ring')
                     GROUP BY CAST(substr(timestamp, 12, 2) AS INTEGER)",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .load(conn)?;

                let cmd_hours: Vec<HourBucketRow> = diesel::sql_query(
                    "SELECT CAST(substr(created_at, 12, 2) AS INTEGER) AS hour, COUNT(*) AS cnt
                     FROM command_executions
                     WHERE created_at >= ? AND created_at <= ?
                     GROUP BY CAST(substr(created_at, 12, 2) AS INTEGER)",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .load(conn)?;

                let mut det_by_h = [0i64; 24];
                for r in det_hours {
                    if (0..24).contains(&r.hour) {
                        det_by_h[r.hour as usize] = r.cnt;
                    }
                }
                let mut cmd_by_h = [0i64; 24];
                for r in cmd_hours {
                    if (0..24).contains(&r.hour) {
                        cmd_by_h[r.hour as usize] = r.cnt;
                    }
                }

                let hourly_rhythm: Vec<HourlyRhythmPoint> = (0u8..24)
                    .map(|h| HourlyRhythmPoint {
                        hour: h,
                        label: format_hour_12(h),
                        activity: hourly_activity[h as usize],
                        detections: det_by_h[h as usize],
                        commands: cmd_by_h[h as usize],
                    })
                    .collect();

                // Top Cameras
                let top_cameras = to_ranked(
                    diesel::sql_query(
                        "SELECT
                            e.resource_id AS id,
                            COALESCE(r.name, json_extract(e.payload_json, '$.raw.camera'), 'Camera') AS name,
                            r.model AS subtitle,
                            COUNT(*) AS cnt
                         FROM domain_events e
                         LEFT JOIN resources r ON r.id = e.resource_id
                         WHERE e.timestamp >= ? AND e.timestamp <= ?
                           AND e.event_type IN ('motion.detected', 'smart.detected', 'doorbell.ring')
                         GROUP BY COALESCE(e.resource_id, name)
                         ORDER BY cnt DESC
                         LIMIT 8",
                    )
                    .bind::<Text, _>(&start_ts)
                    .bind::<Text, _>(&end_ts)
                    .load::<RankedRow>(conn)?,
                );

                // Top Lights / Rooms
                let top_lights = to_ranked(
                    diesel::sql_query(
                        "SELECT
                            c.resource_id AS id,
                            COALESCE(r.name, 'Smart Light') AS name,
                            r.kind AS subtitle,
                            COUNT(*) AS cnt
                         FROM command_executions c
                         LEFT JOIN resources r ON r.id = c.resource_id
                         WHERE c.created_at >= ? AND c.created_at <= ?
                           AND c.resource_id IS NOT NULL
                           AND (c.command_name LIKE 'light.%' OR c.command_name IN ('switch.set_state', 'scene.activate'))
                         GROUP BY c.resource_id
                         ORDER BY cnt DESC
                         LIMIT 8",
                    )
                    .bind::<Text, _>(&start_ts)
                    .bind::<Text, _>(&end_ts)
                    .load::<RankedRow>(conn)?,
                );

                // Light command breakdown
                let light_cmd_types: Vec<TextCountRow> = diesel::sql_query(
                    "SELECT command_name AS label, COUNT(*) AS cnt
                     FROM command_executions
                     WHERE created_at >= ? AND created_at <= ?
                       AND (command_name LIKE 'light.%' OR command_name IN ('switch.set_state', 'scene.activate'))
                     GROUP BY command_name",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .load(conn)?;
                let mut switch_toggles = 0i64;
                let mut brightness_changes = 0i64;
                let mut color_changes = 0i64;
                let mut scene_activations = 0i64;
                for row in light_cmd_types {
                    match row.label.as_str() {
                        "switch.set_state" => switch_toggles += row.cnt,
                        "light.set_brightness" => brightness_changes += row.cnt,
                        "light.set_color" | "light.set_color_temp" => color_changes += row.cnt,
                        "scene.activate" => scene_activations += row.cnt,
                        _ => {}
                    }
                }

                // HVAC state & target temperature breakdown (primary: `telemetry_points`, fallback: `house_observations`)
                let tp_avg_target_temp_f: Option<f64> = diesel::sql_query(
                    "SELECT AVG(value_num) AS val
                     FROM telemetry_points
                     WHERE metric = 'target_temp_f' AND value_num IS NOT NULL AND ts >= ? AND ts <= ?",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .get_result::<OptDoubleRow>(conn)?
                .val
                .map(round1);

                let avg_target_temp_f: Option<f64> = if tp_avg_target_temp_f.is_some() {
                    tp_avg_target_temp_f
                } else {
                    diesel::sql_query(
                        "SELECT AVG(CAST(value_json AS REAL)) AS val
                         FROM house_observations
                         WHERE metric = 'target_temp_f' AND observed_at >= ? AND observed_at <= ?",
                    )
                    .bind::<Text, _>(&start_ts)
                    .bind::<Text, _>(&end_ts)
                    .get_result::<OptDoubleRow>(conn)?
                    .val
                    .map(round1)
                };

                let mut hvac_states: Vec<TextCountRow> = diesel::sql_query(
                    "SELECT lower(trim(value_text, '\"')) AS label, COUNT(*) AS cnt
                     FROM telemetry_points
                     WHERE metric = 'hvac_state' AND value_text IS NOT NULL AND ts >= ? AND ts <= ?
                     GROUP BY lower(trim(value_text, '\"'))",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .load(conn)?;

                if hvac_states.is_empty() {
                    hvac_states = diesel::sql_query(
                        "SELECT lower(trim(value_json, '\"')) AS label, COUNT(*) AS cnt
                         FROM house_observations
                         WHERE metric = 'hvac_state' AND observed_at >= ? AND observed_at <= ?
                         GROUP BY lower(trim(value_json, '\"'))",
                    )
                    .bind::<Text, _>(&start_ts)
                    .bind::<Text, _>(&end_ts)
                    .load(conn)?;
                }
                let mut hvac_heating = 0i64;
                let mut hvac_cooling = 0i64;
                let mut hvac_idle = 0i64;
                for row in hvac_states {
                    if row.label.contains("heat") {
                        hvac_heating += row.cnt;
                    } else if row.label.contains("cool") {
                        hvac_cooling += row.cnt;
                    } else {
                        hvac_idle += row.cnt;
                    }
                }
                let hvac_total = hvac_heating + hvac_cooling + hvac_idle;
                let hvac_active_pct = if hvac_total > 0 {
                    round1(((hvac_heating + hvac_cooling) as f64 / hvac_total as f64) * 100.0)
                } else {
                    0.0
                };

                // Top Actors (Household Leaderboard)
                let top_actors = to_ranked(
                    diesel::sql_query(
                        "SELECT
                            actor_id AS id,
                            actor_label AS name,
                            transport AS subtitle,
                            COUNT(*) AS cnt
                         FROM command_executions
                         WHERE created_at >= ? AND created_at <= ?
                         GROUP BY actor_label
                         ORDER BY cnt DESC
                         LIMIT 6",
                    )
                    .bind::<Text, _>(&start_ts)
                    .bind::<Text, _>(&end_ts)
                    .load::<RankedRow>(conn)?,
                );

                // Top Commands
                let top_commands_raw = diesel::sql_query(
                    "SELECT
                        NULL AS id,
                        command_name AS name,
                        NULL AS subtitle,
                        COUNT(*) AS cnt
                     FROM command_executions
                     WHERE created_at >= ? AND created_at <= ?
                     GROUP BY command_name
                     ORDER BY cnt DESC
                     LIMIT 8",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .load::<RankedRow>(conn)?;
                let top_commands = to_ranked(
                    top_commands_raw
                        .into_iter()
                        .map(|mut r| {
                            r.subtitle = Some(r.name.clone());
                            r.name = format_command_label(&r.name);
                            r
                        })
                        .collect(),
                );

                // Top Automations
                let top_automations = to_ranked(
                    diesel::sql_query(
                        "SELECT
                            automation_id AS id,
                            automation_name AS name,
                            status AS subtitle,
                            COUNT(*) AS cnt
                         FROM automation_runs
                         WHERE started_at >= ? AND started_at <= ?
                         GROUP BY automation_id, automation_name
                         ORDER BY cnt DESC
                         LIMIT 6",
                    )
                    .bind::<Text, _>(&start_ts)
                    .bind::<Text, _>(&end_ts)
                    .load::<RankedRow>(conn)?,
                );

                // Top Launcher Apps (all-time launch counters)
                let top_apps = to_ranked(
                    diesel::sql_query(
                        "SELECT
                            id AS id,
                            name AS name,
                            group_name AS subtitle,
                            launch_count AS cnt
                         FROM launcher_apps
                         WHERE launch_count > 0 AND archived = 0
                         ORDER BY launch_count DESC
                         LIMIT 6",
                    )
                    .load::<RankedRow>(conn)?,
                );

                // Resource, bookmark, maintenance & guest pass totals
                let tracked_resources =
                    diesel::sql_query("SELECT COUNT(*) AS cnt FROM resources")
                        .get_result::<CountRow>(conn)?
                        .cnt;
                let healthy_resources = diesel::sql_query(
                    "SELECT COUNT(*) AS cnt FROM resources WHERE health = 'healthy'",
                )
                .get_result::<CountRow>(conn)?
                .cnt;
                let camera_bookmarks = diesel::sql_query(
                    "SELECT COUNT(*) AS cnt FROM camera_bookmarks WHERE created_at >= ? AND created_at <= ?",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .get_result::<CountRow>(conn)?
                .cnt;
                let maintenance_logged = diesel::sql_query(
                    "SELECT COUNT(*) AS cnt FROM house_maintenance_entries WHERE created_at >= ? AND created_at <= ?",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .get_result::<CountRow>(conn)?
                .cnt;
                let guest_passes_issued = diesel::sql_query(
                    "SELECT COUNT(*) AS cnt FROM guest_passes WHERE created_at >= ? AND created_at <= ?",
                )
                .bind::<Text, _>(&start_ts)
                .bind::<Text, _>(&end_ts)
                .get_result::<CountRow>(conn)?
                .cnt;

                let first_recorded_at = diesel::sql_query(
                    "SELECT MIN(day) AS val FROM stats_daily_rollups",
                )
                .get_result::<OptTextRow>(conn)?
                .val;

                // Available years for Wrapped selector
                let year_rows: Vec<TextCountRow> = diesel::sql_query(
                    "SELECT substr(day, 1, 4) AS label, COUNT(*) AS cnt
                     FROM stats_daily_rollups
                     GROUP BY substr(day, 1, 4)
                     ORDER BY label DESC",
                )
                .load(conn)?;
                let mut available_years: Vec<i32> = year_rows
                    .into_iter()
                    .filter_map(|r| r.label.parse::<i32>().ok())
                    .collect();
                let current_year = Utc::now().year();
                if !available_years.contains(&current_year) {
                    available_years.insert(0, current_year);
                }

                // Fall back to live resource client count if no connected_clients observation exceeded 0
                if peak_clients == 0 {
                    let live_clients: i64 = diesel::sql_query(
                        "SELECT COALESCE(SUM(CAST(json_extract(state_json, '$.connected_clients') AS INTEGER)), 0) AS cnt
                         FROM resources WHERE kind = 'network_device'",
                    )
                    .get_result::<CountRow>(conn)?
                    .cnt;
                    if live_clients > 0 {
                        peak_clients = live_clients;
                    }
                }

                let avg_temp_f = (temp_n > 0).then(|| round1(temp_sum / temp_n as f64));
                let avg_humidity_pct = (hum_n > 0).then(|| round1(hum_sum / hum_n as f64));
                let avg_poe_watts = (poe_n > 0).then(|| round1(poe_sum / poe_n as f64));
                let active_days = rollups.len() as i64;
                let estimated_poe_kwh = avg_poe_watts.map(|w| {
                    let hours = (active_days.max(1) as f64) * 24.0;
                    round1((w * hours) / 1000.0)
                });

                let classified_smart = person + vehicle + package + animal + doorbell_rings;
                let other_smart = (total_smart - classified_smart).max(0);

                let security = SecurityStats {
                    total_motion,
                    total_smart_detections: total_smart,
                    person,
                    vehicle,
                    package,
                    animal,
                    doorbell_rings,
                    other_smart,
                    camera_bookmarks,
                    top_cameras,
                };
                let lighting = LightingStats {
                    light_events,
                    light_commands,
                    switch_toggles,
                    brightness_changes,
                    color_changes,
                    scene_activations,
                    top_lights,
                };
                let climate = ClimateStats {
                    climate_events,
                    avg_temp_f,
                    min_temp_f: min_temp_f.map(round1),
                    max_temp_f: max_temp_f.map(round1),
                    avg_target_temp_f,
                    avg_humidity_pct,
                    hvac_heating_samples: hvac_heating,
                    hvac_cooling_samples: hvac_cooling,
                    hvac_idle_samples: hvac_idle,
                    hvac_active_pct,
                };
                let network = NetworkStats {
                    network_events,
                    peak_clients,
                    avg_poe_watts,
                    peak_poe_watts: peak_poe_watts.map(round1),
                    estimated_poe_kwh,
                    guest_passes_issued,
                    top_apps,
                };

                let wrapped = compute_wrapped_summary(
                    wrapped_year,
                    active_days,
                    total_events,
                    total_commands,
                    automation_runs,
                    &hourly_rhythm,
                    &security,
                    &lighting,
                    &climate,
                    &network,
                    busiest_day.as_ref(),
                    &top_actors,
                );

                Ok(HouseholdStatsReport {
                    range,
                    start_date: start_day,
                    end_date: end_day,
                    generated_at: Utc::now().to_rfc3339(),
                    first_recorded_at,
                    active_days,
                    total_events,
                    total_commands,
                    automation_runs,
                    tracked_resources,
                    healthy_resources,
                    maintenance_logged,
                    available_years,
                    days,
                    hourly_rhythm,
                    security,
                    lighting,
                    climate,
                    network,
                    top_actors,
                    top_commands,
                    top_automations,
                    busiest_day,
                    warmest_day,
                    coolest_day,
                    peak_power_day,
                    wrapped,
                })
            })
            .await
    }
}
