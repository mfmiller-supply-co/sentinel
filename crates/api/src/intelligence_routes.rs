//! Cross-subsystem Intelligence APIs:
//! - Camera Timeline Bookmarks & Incident Notes (`/api/v1/cameras/bookmarks`)
//! - "While You Were Out" Daily Home Briefing (`/api/v1/briefing`)
//! - House Binder & Live Circuit/Asset Telemetry (`/api/v1/house/binder`)
//! - Command Safety Tiers & Dry-Run Impact Preview (`/api/v1/commands/preview`)

use std::collections::{BTreeMap, HashMap};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use sentinel_application::{
    CompileNaturalLanguageAutomationRequest, CompiledAutomationResponse, DailyBriefAiNarrative,
    ProactiveInsightsResponse, PushNotificationAction, PushNotificationPayload,
    WatchdogHealRequest, WatchdogHealResponse, WatchdogStatusResponse,
};
use sentinel_core::{
    ActorContext, DomainEvent, PermissionScope, Resource, ResourceHealth, ResourceId, ResourceKind,
};
use sentinel_storage::{CameraBookmarkRecord, NewCameraBookmarkRecord, Store};

use crate::guest_routes::{GUEST_PORTAL_PREF_KEY, GuestPortalConfig};
use crate::{ApiError, ApiState, authenticate};

pub const BRIEFING_SCHEDULE_PREF_KEY: &str = "briefing.schedule_v1";
const CAMERA_SNOOZE_PREF_KEY: &str = "camera_alert_snooze";

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BriefingScheduleConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_morning_hour")]
    pub morning_hour: u32,
    #[serde(default = "default_evening_hour")]
    pub evening_hour: u32,
    #[serde(default = "default_true_bool")]
    pub morning_enabled: bool,
    #[serde(default = "default_true_bool")]
    pub evening_enabled: bool,
    #[serde(default)]
    pub last_sent_slot: Option<String>,
}

fn default_morning_hour() -> u32 {
    7
}

fn default_evening_hour() -> u32 {
    20
}

fn default_true_bool() -> bool {
    true
}

impl Default for BriefingScheduleConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            morning_hour: 7,
            evening_hour: 20,
            morning_enabled: true,
            evening_enabled: true,
            last_sent_slot: None,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CameraSnoozeRequest {
    /// Minutes to snooze alerts for this camera (0 clears the snooze; max 1440 = 24h).
    pub minutes: i64,
}

const ALLOWED_BOOKMARK_TAGS: &[&str] = &[
    "delivery",
    "package",
    "contractor",
    "animal",
    "visitor",
    "security",
    "note",
];

#[derive(Debug, Deserialize)]
pub struct BookmarkListQuery {
    pub resource_id: Option<ResourceId>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CreateCameraBookmarkRequest {
    pub resource_id: ResourceId,
    pub timestamp_ms: i64,
    #[serde(default)]
    pub clip_start_ms: Option<i64>,
    #[serde(default)]
    pub clip_end_ms: Option<i64>,
    #[serde(default)]
    pub tag: Option<String>,
    pub title: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub event_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BriefingQuery {
    pub hours: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CommandPreviewRequest {
    pub command_name: String,
    #[serde(default)]
    pub resource_id: Option<ResourceId>,
    #[serde(default)]
    pub input: Value,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CommandSafetyPreview {
    pub command_name: String,
    pub safety_tier: String,
    pub safety_label: String,
    pub requires_confirmation: bool,
    pub allowed_for_actor: bool,
    pub required_scope: String,
    pub summary: String,
    pub warnings: Vec<String>,
    pub affected_resources: Vec<Value>,
}

pub fn intelligence_router() -> Router<ApiState> {
    Router::new()
        .route(
            "/cameras/bookmarks",
            get(list_camera_bookmarks).post(create_camera_bookmark),
        )
        .route("/cameras/bookmarks/{id}", delete(delete_camera_bookmark))
        .route("/cameras/snoozes", get(get_camera_snoozes))
        .route("/cameras/{id}/snooze", post(post_camera_snooze))
        .route("/briefing", get(get_daily_briefing))
        .route("/briefing/ai-story", post(post_daily_brief_ai_story))
        .route(
            "/briefing/schedule",
            get(get_briefing_schedule).put(put_briefing_schedule),
        )
        .route("/briefing/send-test", post(post_send_briefing_now))
        .route("/notifications", get(get_notifications))
        .route("/notifications/read", post(post_notifications_read))
        .route("/notifications/dismiss", post(post_notifications_dismiss))
        .route("/house/binder", get(get_house_binder))
        .route("/commands/preview", post(post_command_preview))
        .route("/automations/compile-nl", post(post_compile_nl_automation))
        .route("/intelligence/insights", get(get_proactive_insights))
        .route("/system/watchdog", get(get_system_watchdog))
        .route("/system/watchdog/heal", post(post_system_watchdog_heal))
}

async fn list_camera_bookmarks(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<BookmarkListQuery>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let bookmarks = state
        .app
        .store()
        .list_camera_bookmarks(q.resource_id, q.limit.unwrap_or(60))
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;
    let resources = state.app.list_resources(&actor).await.unwrap_or_default();
    let names: HashMap<ResourceId, String> =
        resources.into_iter().map(|r| (r.id, r.name)).collect();

    let enriched = bookmarks
        .into_iter()
        .map(|b| bookmark_to_json(&b, names.get(&b.resource_id).map(String::as_str)))
        .collect();
    Ok(Json(enriched))
}

async fn create_camera_bookmark(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CreateCameraBookmarkRequest>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let title = req.title.trim();
    if title.is_empty() {
        return Err(ApiError::bad_request("bookmark title is required", corr));
    }
    let tag_raw = req
        .tag
        .as_deref()
        .unwrap_or("note")
        .trim()
        .to_ascii_lowercase();
    let tag = if ALLOWED_BOOKMARK_TAGS.contains(&tag_raw.as_str()) {
        tag_raw
    } else {
        "note".to_string()
    };

    let resource = state
        .app
        .get_resource(&actor, req.resource_id)
        .await
        .map_err(|e| ApiError::from_domain(e, corr.clone()))?;

    let clip_start_ms = req
        .clip_start_ms
        .unwrap_or_else(|| (req.timestamp_ms - 10_000).max(0));
    let clip_end_ms = req
        .clip_end_ms
        .unwrap_or_else(|| req.timestamp_ms + 20_000)
        .max(clip_start_ms + 5_000);

    let created = state
        .app
        .store()
        .create_camera_bookmark(NewCameraBookmarkRecord {
            resource_id: req.resource_id,
            timestamp_ms: req.timestamp_ms,
            clip_start_ms,
            clip_end_ms,
            tag,
            title: title.chars().take(120).collect(),
            note: req
                .note
                .unwrap_or_default()
                .trim()
                .chars()
                .take(1000)
                .collect(),
            event_id: req
                .event_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            created_by: actor.label.clone(),
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;

    let ev = DomainEvent::new(
        "camera.bookmark_created",
        "sentinel.security",
        Some(resource.id),
        json!({
            "bookmark_id": created.id,
            "camera_name": resource.name,
            "tag": created.tag,
            "title": created.title,
            "timestamp_ms": created.timestamp_ms,
            "created_by": created.created_by,
        }),
    );
    let _ = state.app.store().insert_event(&ev).await;
    state.app.events().publish(ev).await;

    Ok((
        StatusCode::CREATED,
        Json(bookmark_to_json(&created, Some(&resource.name))),
    ))
}

async fn delete_camera_bookmark(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let deleted = state
        .app
        .store()
        .delete_camera_bookmark(id)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Ok(StatusCode::NOT_FOUND)
    }
}

fn bookmark_to_json(b: &CameraBookmarkRecord, camera_name: Option<&str>) -> Value {
    json!({
        "id": b.id,
        "resource_id": b.resource_id,
        "camera_name": camera_name.unwrap_or("Camera"),
        "timestamp_ms": b.timestamp_ms,
        "clip_start_ms": b.clip_start_ms,
        "clip_end_ms": b.clip_end_ms,
        "tag": b.tag,
        "title": b.title,
        "note": b.note,
        "event_id": b.event_id,
        "created_by": b.created_by,
        "created_at": b.created_at,
    })
}

async fn get_daily_briefing(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<BriefingQuery>,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let hours = q.hours.unwrap_or(24).clamp(1, 168);
    let briefing = build_daily_briefing(state.app.store(), hours)
        .await
        .map_err(|e| ApiError::internal(e, corr))?;
    Ok(Json(briefing))
}

/// Builds a comprehensive, structured "While You Were Out" briefing combining
/// security detections, bookmarks, outages/resilience, climate comfort, and House maintenance.
pub async fn build_daily_briefing(store: &Store, hours: i64) -> Result<Value, String> {
    let now = Utc::now();
    let cutoff = now - Duration::hours(hours);

    let resources = store.list_resources().await.map_err(|e| e.to_string())?;
    let integrations = store.list_integrations().await.map_err(|e| e.to_string())?;
    let events = store
        .list_events(None, None, 400)
        .await
        .map_err(|e| e.to_string())?;
    let bookmarks = store
        .list_camera_bookmarks(None, 30)
        .await
        .unwrap_or_default();
    let runs = store.list_automation_runs(40).await.unwrap_or_default();
    let tasks = store
        .list_house_maintenance_tasks(None)
        .await
        .unwrap_or_default();
    let assets = store.list_house_assets(None).await.unwrap_or_default();

    let res_by_id: HashMap<ResourceId, &Resource> = resources.iter().map(|r| (r.id, r)).collect();

    // 1. Security & Camera Detections
    let mut doorbell_rings = 0usize;
    let mut detection_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut recent_highlights: Vec<Value> = Vec::new();
    let mut outage_events: Vec<Value> = Vec::new();

    for ev in &events {
        if ev.timestamp < cutoff {
            continue;
        }
        let cam_name = ev
            .resource_id
            .and_then(|id| res_by_id.get(&id))
            .map(|r| r.name.as_str())
            .or_else(|| ev.payload.get("camera_name").and_then(Value::as_str))
            .unwrap_or("Device");

        match ev.event_type.as_str() {
            "doorbell.ring" => {
                doorbell_rings += 1;
                if recent_highlights.len() < 12 {
                    let ts_ms = extract_event_timestamp_ms(ev);
                    recent_highlights.push(json!({
                        "id": ev.id,
                        "kind": "doorbell",
                        "label": "Doorbell ring",
                        "camera_name": cam_name,
                        "resource_id": ev.resource_id,
                        "event_id": extract_camera_event_id(&ev.payload),
                        "timestamp": ev.timestamp,
                        "timestamp_ms": ts_ms,
                    }));
                }
            }
            "smart.detected" => {
                let mut types = extract_smart_detect_types(&ev.payload);
                if types.is_empty() {
                    types.push("motion".into());
                }
                for t in &types {
                    *detection_counts.entry(t.clone()).or_insert(0) += 1;
                }
                if recent_highlights.len() < 12 {
                    let ts_ms = extract_event_timestamp_ms(ev);
                    let labels: Vec<String> = types.iter().map(|t| format_smart_label(t)).collect();
                    recent_highlights.push(json!({
                        "id": ev.id,
                        "kind": types.first().cloned().unwrap_or_else(|| "smart".into()),
                        "label": labels.join(" & "),
                        "camera_name": cam_name,
                        "resource_id": ev.resource_id,
                        "event_id": extract_camera_event_id(&ev.payload),
                        "timestamp": ev.timestamp,
                        "timestamp_ms": ts_ms,
                    }));
                }
            }
            "camera.offline"
            | "camera.online"
            | "light.unreachable"
            | "light.reachable"
            | "integration.reconnected"
            | "integration.degraded"
            | "guest.pass_used"
            | "guest.pass_created"
                if outage_events.len() < 16 =>
            {
                outage_events.push(json!({
                    "id": ev.id,
                    "event_type": ev.event_type,
                    "device_name": cam_name,
                    "resource_id": ev.resource_id,
                    "timestamp": ev.timestamp,
                }));
            }
            _ => {}
        }
    }

    let recent_bookmarks: Vec<Value> = bookmarks
        .iter()
        .filter(|b| b.created_at >= cutoff)
        .take(8)
        .map(|b| bookmark_to_json(b, res_by_id.get(&b.resource_id).map(|r| r.name.as_str())))
        .collect();

    // 2. Offline / Unreachable Devices & Resilience
    let offline_resources: Vec<Value> = resources
        .iter()
        .filter(|r| {
            r.health == ResourceHealth::Unreachable
                || r.health == ResourceHealth::Degraded
                || r.state.get("reachable").and_then(Value::as_bool) == Some(false)
                || r.state
                    .get("zigbee_status")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.eq_ignore_ascii_case("connected"))
        })
        .map(|r| {
            let reason = r
                .state
                .get("zigbee_status")
                .and_then(Value::as_str)
                .map(|s| format!("zigbee: {s}"))
                .unwrap_or_else(|| format!("{:?}", r.health).to_ascii_lowercase());
            json!({
                "id": r.id,
                "name": r.name,
                "kind": r.kind,
                "health": r.health,
                "reason": reason,
            })
        })
        .collect();

    let degraded_integrations: Vec<Value> = integrations
        .iter()
        .filter(|i| i.enabled && (i.last_error.is_some() || i.reconnect_attempts > 0))
        .map(|i| {
            json!({
                "id": i.id,
                "name": i.name,
                "status": i.status,
                "reconnect_attempts": i.reconnect_attempts,
                "last_error": i.last_error,
            })
        })
        .collect();

    let recent_runs: Vec<_> = runs.iter().filter(|r| r.started_at >= cutoff).collect();
    let failed_automations = recent_runs
        .iter()
        .filter(|r| {
            let s = format!("{:?}", r.status).to_ascii_lowercase();
            s.contains("fail") || s.contains("error")
        })
        .count();

    // 3. Climate & Efficiency Snapshot
    let mut thermostats_summary = Vec::new();
    let mut climate_tips: Vec<String> = Vec::new();
    for r in resources
        .iter()
        .filter(|r| r.kind == ResourceKind::Thermostat)
    {
        let cur = r.state.get("current_temp_f").and_then(Value::as_f64);
        let heat = r.state.get("target_heat_f").and_then(Value::as_f64);
        let cool = r.state.get("target_cool_f").and_then(Value::as_f64);
        let hum = r.state.get("humidity").and_then(Value::as_f64);
        let mode = r
            .state
            .get("hvac_mode")
            .and_then(Value::as_str)
            .unwrap_or("off");
        let hold_active = r
            .state
            .get("hold_active")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if hold_active {
            climate_tips.push(format!(
                "{} has an active manual hold ({mode}) — resume schedule to save energy.",
                r.name
            ));
        }
        if let (Some(c), Some(h)) = (cur, heat)
            && mode == "heat"
            && (h - c) >= 4.0
        {
            climate_tips.push(format!(
                "{} is {:.1}°F below its {:.0}°F heating setpoint.",
                r.name,
                h - c,
                h
            ));
        }
        if let Some(h) = hum
            && !(30.0..=60.0).contains(&h)
        {
            climate_tips.push(format!(
                "{} humidity is at {:.0}% (ideal indoor range is 35–55%).",
                r.name, h
            ));
        }
        thermostats_summary.push(json!({
            "id": r.id,
            "name": r.name,
            "current_temp_f": cur,
            "target_heat_f": heat,
            "target_cool_f": cool,
            "humidity": hum,
            "hvac_mode": mode,
            "hold_active": hold_active,
        }));
    }

    // 4. House Maintenance & Linked Asset Alerts
    let soon_cutoff = now + Duration::days(14);
    let mut overdue_tasks = Vec::new();
    let mut upcoming_tasks = Vec::new();
    for t in &tasks {
        if t.status.eq_ignore_ascii_case("completed") || t.status.eq_ignore_ascii_case("archived") {
            continue;
        }
        if let Some(due) = t.next_due_at {
            let entry = json!({
                "id": t.id,
                "asset_id": t.asset_id,
                "asset_name": t.asset_name,
                "title": t.title,
                "next_due_at": due,
                "overdue": due < now,
            });
            if due < now {
                overdue_tasks.push(entry);
            } else if due <= soon_cutoff {
                upcoming_tasks.push(entry);
            }
        }
    }

    let linked_asset_alerts: Vec<Value> = assets
        .iter()
        .filter_map(|a| {
            let rid_str = a.linked_resource_id.as_deref()?;
            let rid: ResourceId = rid_str.parse().ok()?;
            let res = res_by_id.get(&rid)?;
            let healthy = res.health == ResourceHealth::Healthy
                && res.state.get("reachable").and_then(Value::as_bool) != Some(false);
            if healthy {
                None
            } else {
                Some(json!({
                    "asset_id": a.id,
                    "asset_name": a.name,
                    "resource_id": res.id,
                    "resource_name": res.name,
                    "health": res.health,
                }))
            }
        })
        .collect();

    // 5. Household Presence (recently active linked devices & users)
    let presence_cutoff = now - Duration::minutes(45);
    let linked_devices = store.list_linked_devices(None).await.unwrap_or_default();
    let active_devices: Vec<Value> = linked_devices
        .iter()
        .filter(|d| !d.revoked && d.last_seen_at >= presence_cutoff)
        .take(10)
        .map(|d| {
            json!({
                "id": d.id,
                "device_name": d.device_name,
                "device_kind": d.device_kind,
                "last_seen_at": d.last_seen_at,
            })
        })
        .collect();

    // 6. Unread RSS Reading Digest
    let unread_articles = store
        .list_feed_articles(None, true, false, None, 200)
        .await
        .unwrap_or_default();
    let unread_count = unread_articles.len();
    let top_unread: Vec<Value> = unread_articles
        .into_iter()
        .take(5)
        .map(|a| {
            json!({
                "id": a.id,
                "feed_id": a.feed_id,
                "feed_title": a.feed_title,
                "title": a.title,
                "url": a.url,
                "published_at": a.published_at,
            })
        })
        .collect();

    // 7. Recent AI Camera Event Captions
    let ai_captions: Vec<Value> = store
        .list_camera_event_captions(None, Some(cutoff.timestamp_millis()), None, 8)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|c| {
            let cam_name = res_by_id
                .get(&c.resource_id)
                .map(|r| r.name.as_str())
                .unwrap_or("Camera");
            json!({
                "id": c.id,
                "resource_id": c.resource_id,
                "camera_name": cam_name,
                "event_id": c.event_id,
                "timestamp_ms": c.timestamp_ms,
                "detection_type": c.detection_type,
                "caption": c.caption,
                "tags": c.tags,
                "model": c.model,
            })
        })
        .collect();

    // 8. Estimated HVAC Runtime % over window from climate events & live thermostat state
    let climate_events_in_window = events
        .iter()
        .filter(|e| e.timestamp >= cutoff && e.event_type.starts_with("climate."))
        .count();
    let hvac_active_now = thermostats_summary.iter().any(|t| {
        let mode = t.get("hvac_mode").and_then(Value::as_str).unwrap_or("off");
        mode == "heat" || mode == "cool"
    });
    let hvac_runtime_pct = if climate_events_in_window > 0 {
        let est_hours = ((climate_events_in_window as f64) * 0.22).min(hours as f64);
        Some(
            ((est_hours / (hours.max(1) as f64)) * 100.0)
                .round()
                .clamp(1.0, 100.0),
        )
    } else if hvac_active_now {
        Some(15.0)
    } else {
        None
    };

    let total_detections: usize = detection_counts.values().sum();
    let mut parts: Vec<String> = Vec::new();
    if offline_resources.is_empty() {
        parts.push(format!("All {} devices online", resources.len()));
    } else {
        parts.push(format!("{} offline", offline_resources.len()));
    }
    if total_detections > 0 {
        parts.push(format!("{total_detections} detections"));
    }
    if doorbell_rings > 0 {
        parts.push(format!("{doorbell_rings} doorbell"));
    }
    if let Some(t) = thermostats_summary
        .first()
        .and_then(|t| t.get("current_temp_f").and_then(Value::as_f64))
    {
        parts.push(format!("{t:.0}°F indoors"));
    }
    if !overdue_tasks.is_empty() {
        parts.push(format!("{} overdue tasks", overdue_tasks.len()));
    }
    if unread_count > 0 {
        parts.push(format!("{unread_count} unread stories"));
    }
    let summary_line = parts.join(" · ");

    Ok(json!({
        "generated_at": now,
        "window_hours": hours,
        "summary_line": summary_line,
        "security": {
            "doorbell_rings": doorbell_rings,
            "detection_counts": detection_counts,
            "total_detections": total_detections,
            "recent_highlights": recent_highlights,
            "ai_captions": ai_captions,
            "bookmarks": recent_bookmarks,
            "total_bookmarks": bookmarks.len(),
        },
        "resilience": {
            "offline_count": offline_resources.len(),
            "offline_resources": offline_resources,
            "degraded_integrations": degraded_integrations,
            "automation_runs": recent_runs.len(),
            "failed_automations": failed_automations,
            "recent_events": outage_events,
        },
        "climate": {
            "thermostats": thermostats_summary,
            "hvac_runtime_pct": hvac_runtime_pct,
            "tips": climate_tips,
        },
        "house": {
            "overdue_maintenance": overdue_tasks,
            "upcoming_maintenance": upcoming_tasks,
            "linked_asset_alerts": linked_asset_alerts,
        },
        "presence": {
            "active_count": active_devices.len(),
            "active_devices": active_devices,
        },
        "reading": {
            "unread_count": unread_count,
            "top_unread": top_unread,
        },
    }))
}

async fn get_briefing_schedule(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<BriefingScheduleConfig>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let cfg = state
        .app
        .store()
        .get_preference(BRIEFING_SCHEDULE_PREF_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value::<BriefingScheduleConfig>(v).ok())
        .unwrap_or_default();
    Ok(Json(cfg))
}

async fn put_briefing_schedule(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(mut cfg): Json<BriefingScheduleConfig>,
) -> Result<Json<BriefingScheduleConfig>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Control) {
        return Err(ApiError::forbidden(
            "Write scope required to update briefing schedule",
            corr,
        ));
    }
    cfg.morning_hour = cfg.morning_hour.min(23);
    cfg.evening_hour = cfg.evening_hour.min(23);
    let val =
        serde_json::to_value(&cfg).map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;
    state
        .app
        .store()
        .set_preference(BRIEFING_SCHEDULE_PREF_KEY.to_string(), val)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(cfg))
}

async fn post_send_briefing_now(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Control) {
        return Err(ApiError::forbidden(
            "Write scope required to send briefing push",
            corr,
        ));
    }
    let briefing = build_daily_briefing(state.app.store(), 12)
        .await
        .map_err(|e| ApiError::internal(e, corr))?;
    let summary = briefing
        .get("summary_line")
        .and_then(Value::as_str)
        .unwrap_or("Your Sentinel Daily Home Briefing is ready.");
    let payload = PushNotificationPayload {
        title: "Sentinel Daily Briefing".into(),
        body: summary.to_string(),
        url: "/".into(),
        tag: "sentinel-daily-briefing".into(),
        badge_increment: 0,
        image: None,
        event_type: Some("briefing.daily".into()),
        resource_id: None,
        actions: vec![
            PushNotificationAction {
                action: "open_home".into(),
                title: "Open Briefing".into(),
                url: Some("/".into()),
            },
            PushNotificationAction {
                action: "open_reader".into(),
                title: "Read RSS".into(),
                url: Some("/reader".into()),
            },
        ],
    };
    let delivered = state.app.dispatch_household_push(&payload).await;
    Ok(Json(json!({
        "sent": true,
        "delivered": delivered,
        "summary": summary,
    })))
}

async fn get_camera_snoozes(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (_actor, _corr) = authenticate(&state, &headers, &method).await?;
    let now_ms = Utc::now().timestamp_millis();
    let mut active = serde_json::Map::new();
    if let Ok(Some(Value::Object(map))) = state
        .app
        .store()
        .get_preference(CAMERA_SNOOZE_PREF_KEY)
        .await
    {
        for (k, v) in map {
            if let Some(until) = v.as_i64()
                && until > now_ms
            {
                active.insert(k, json!(until));
            }
        }
    }
    Ok(Json(Value::Object(active)))
}

async fn post_camera_snooze(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Path(id): Path<ResourceId>,
    Json(req): Json<CameraSnoozeRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    if !actor.has_scope(PermissionScope::Control) {
        return Err(ApiError::forbidden(
            "Write scope required to snooze camera alerts",
            corr,
        ));
    }
    let now_ms = Utc::now().timestamp_millis();
    let minutes = req.minutes.clamp(0, 1440);
    let mut map = match state
        .app
        .store()
        .get_preference(CAMERA_SNOOZE_PREF_KEY)
        .await
    {
        Ok(Some(Value::Object(m))) => m,
        _ => serde_json::Map::new(),
    };
    // Prune expired snoozes opportunistically
    map.retain(|_, v| v.as_i64().is_some_and(|until| until > now_ms));
    let snoozed_until_ms = if minutes == 0 {
        map.remove(&id.to_string());
        None
    } else {
        let until = now_ms + minutes * 60_000;
        map.insert(id.to_string(), json!(until));
        Some(until)
    };
    state
        .app
        .store()
        .set_preference(CAMERA_SNOOZE_PREF_KEY.to_string(), Value::Object(map))
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;
    Ok(Json(json!({
        "resource_id": id,
        "minutes": minutes,
        "snoozed_until_ms": snoozed_until_ms,
    })))
}

async fn get_house_binder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<Value>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let binder = build_house_binder(state.app.store(), false)
        .await
        .map_err(|e| ApiError::internal(e, corr))?;
    Ok(Json(binder))
}

/// Compiles the House Binder payload. When `guest_safe` is `true`, strips private
/// serial numbers, internal IPs, and detailed notes so it is safe to share with a
/// pet sitter, contractor, or visitor on the isolated Guest Portal.
pub async fn build_house_binder(store: &Store, guest_safe: bool) -> Result<Value, String> {
    let assets = store
        .list_house_assets(None)
        .await
        .map_err(|e| e.to_string())?;
    let circuits = store
        .list_house_circuits(None)
        .await
        .map_err(|e| e.to_string())?;
    let relationships = store
        .list_house_relationships(None, None)
        .await
        .map_err(|e| e.to_string())?;
    let tasks = store
        .list_house_maintenance_tasks(None)
        .await
        .unwrap_or_default();
    let resources = store.list_resources().await.unwrap_or_default();

    let res_by_id: HashMap<String, &Resource> =
        resources.iter().map(|r| (r.id.to_string(), r)).collect();
    let assets_by_id: HashMap<&str, _> = assets.iter().map(|a| (a.id.as_str(), a)).collect();

    // Map circuit_id -> Vec<asset_id> via house_relationships
    let mut circuit_assets: HashMap<String, Vec<String>> = HashMap::new();
    for rel in &relationships {
        if rel.source_kind == "circuit" && rel.target_kind == "asset" {
            circuit_assets
                .entry(rel.source_id.clone())
                .or_default()
                .push(rel.target_id.clone());
        } else if rel.target_kind == "circuit" && rel.source_kind == "asset" {
            circuit_assets
                .entry(rel.target_id.clone())
                .or_default()
                .push(rel.source_id.clone());
        }
    }

    // Emergency & Critical Shutoffs (water, gas, electrical panels, sump, furnace/HVAC, smoke/CO)
    let mut emergency_assets = Vec::new();
    let mut equipment_quick_ref = Vec::new();
    let mut linked_telemetry_offline = 0usize;

    for a in &assets {
        let hay = format!(
            "{} {} {} {}",
            a.name,
            a.category,
            a.purpose.as_deref().unwrap_or(""),
            a.system_id
        )
        .to_ascii_lowercase();

        let live_res = a
            .linked_resource_id
            .as_deref()
            .and_then(|rid| res_by_id.get(rid).copied());
        let live_telemetry = live_res.map(|r| {
            let offline = r.health == ResourceHealth::Unreachable
                || r.state.get("reachable").and_then(Value::as_bool) == Some(false);
            if offline {
                linked_telemetry_offline += 1;
            }
            let poe_watts = r
                .state
                .get("poe_watts")
                .or_else(|| r.state.get("power_watts"))
                .and_then(Value::as_f64);
            json!({
                "resource_id": if guest_safe { Value::Null } else { json!(r.id) },
                "name": r.name,
                "health": r.health,
                "offline": offline,
                "power_watts": poe_watts,
            })
        });

        let is_emergency = hay.contains("shutoff")
            || hay.contains("shut-off")
            || hay.contains("main")
            || hay.contains("panel")
            || hay.contains("breaker")
            || hay.contains("water heater")
            || hay.contains("gas")
            || hay.contains("sump")
            || hay.contains("furnace")
            || hay.contains("boiler")
            || hay.contains("hvac")
            || hay.contains("air handler")
            || hay.contains("smoke")
            || hay.contains("valve")
            || hay.contains("septic")
            || hay.contains("well");

        let specs = if !guest_safe {
            store
                .list_house_asset_specs(&a.id)
                .await
                .unwrap_or_default()
                .into_iter()
                .take(6)
                .map(|s| {
                    json!({
                        "key": s.spec_key,
                        "value": s.value,
                        "unit": s.unit,
                    })
                })
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };

        let item = json!({
            "id": a.id,
            "name": a.name,
            "category": a.category,
            "location": a.location_text,
            "purpose": a.purpose,
            "manufacturer": a.manufacturer,
            "model": a.model,
            "serial": if guest_safe { None } else { a.serial.clone() },
            "notes": if guest_safe {
                a.sentinel_notes.iter().take(2).cloned().collect::<Vec<_>>()
            } else {
                a.sentinel_notes.clone()
            },
            "specs": specs,
            "live_telemetry": live_telemetry,
        });

        if is_emergency {
            emergency_assets.push(item.clone());
        }
        if !guest_safe {
            equipment_quick_ref.push(item);
        }
    }

    // Breaker map enriched with linked live device health
    let mut breaker_entries = Vec::new();
    for c in &circuits {
        let mut fed_assets = Vec::new();
        let mut circuit_has_offline = false;
        let mut circuit_live_watts = 0.0f64;
        if let Some(asset_ids) = circuit_assets.get(&c.id) {
            for aid in asset_ids {
                if let Some(asset) = assets_by_id.get(aid.as_str()) {
                    let live = asset
                        .linked_resource_id
                        .as_deref()
                        .and_then(|rid| res_by_id.get(rid).copied());
                    let is_offline = live.is_some_and(|r| {
                        r.health == ResourceHealth::Unreachable
                            || r.state.get("reachable").and_then(Value::as_bool) == Some(false)
                    });
                    if is_offline {
                        circuit_has_offline = true;
                    }
                    if let Some(w) = live.and_then(|r| {
                        r.state
                            .get("poe_watts")
                            .or_else(|| r.state.get("power_watts"))
                            .and_then(Value::as_f64)
                    }) {
                        circuit_live_watts += w;
                    }
                    fed_assets.push(json!({
                        "asset_id": asset.id,
                        "name": asset.name,
                        "location": asset.location_text,
                        "live_health": live.map(|r| r.health),
                        "offline": is_offline,
                    }));
                }
            }
        }
        breaker_entries.push(json!({
            "id": c.id,
            "positions": c.positions,
            "pole_count": c.pole_count,
            "label": c.label_verbatim,
            "amperes": c.amperes,
            "note": c.note,
            "load_notes": c.load_notes,
            "fed_assets": fed_assets,
            "has_offline_device": circuit_has_offline,
            "live_watts": if circuit_live_watts > 0.0 { Some((circuit_live_watts * 10.0).round() / 10.0) } else { None },
        }));
    }

    // Upcoming maintenance (admin binder only)
    let upcoming_maintenance: Vec<Value> = if guest_safe {
        Vec::new()
    } else {
        tasks
            .into_iter()
            .filter(|t| !t.status.eq_ignore_ascii_case("completed"))
            .take(12)
            .map(|t| {
                json!({
                    "id": t.id,
                    "asset_id": t.asset_id,
                    "asset_name": t.asset_name,
                    "title": t.title,
                    "next_due_at": t.next_due_at,
                    "recurrence_days": t.recurrence_days,
                })
            })
            .collect()
    };

    // Guest Wi-Fi summary (from guest portal config if set)
    let guest_cfg: GuestPortalConfig = store
        .get_preference(GUEST_PORTAL_PREF_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();

    let wifi_summary = if !guest_cfg.wifi_ssid.trim().is_empty() {
        Some(json!({
            "ssid": guest_cfg.wifi_ssid,
            "password": guest_cfg.wifi_password,
            "security": guest_cfg.wifi_security,
        }))
    } else {
        None
    };

    Ok(json!({
        "generated_at": Utc::now(),
        "guest_safe": guest_safe,
        "summary": {
            "emergency_count": emergency_assets.len(),
            "circuit_count": breaker_entries.len(),
            "equipment_count": equipment_quick_ref.len(),
            "offline_linked_devices": linked_telemetry_offline,
        },
        "emergency_shutoffs": emergency_assets,
        "breakers": breaker_entries,
        "equipment": equipment_quick_ref,
        "upcoming_maintenance": upcoming_maintenance,
        "guest_wifi": wifi_summary,
        "house_notes": guest_cfg.house_notes,
    }))
}

async fn post_command_preview(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CommandPreviewRequest>,
) -> Result<Json<CommandSafetyPreview>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let preview = build_command_safety_preview(
        state.app.store(),
        &req.command_name,
        req.resource_id,
        &req.input,
        actor.has_scope(PermissionScope::Control),
        actor.has_scope(PermissionScope::Admin),
    )
    .await
    .map_err(|e| ApiError::internal(e, corr))?;
    Ok(Json(preview))
}

/// Classifies a command into clear safety tiers (`read_only` | `comfort` | `security_critical`)
/// and previews every affected resource without mutating state.
pub async fn build_command_safety_preview(
    store: &Store,
    command_name: &str,
    resource_id: Option<ResourceId>,
    input: &Value,
    can_control: bool,
    can_admin: bool,
) -> Result<CommandSafetyPreview, String> {
    let cmd = command_name.trim();
    let (safety_tier, safety_label, required_scope, requires_confirmation) = match cmd {
        "integration.sync" | "discovery.scan" => {
            ("read_only", "Read / Sync Only", "observe", false)
        }
        "switch.set_state"
        | "light.set_brightness"
        | "light.set_color"
        | "light.set_color_temp"
        | "scene.activate"
        | "climate.set_target"
        | "climate.set_mode"
        | "climate.resume_schedule"
        | "fan.set_speed"
        | "dehumidifier.set_humidity"
        | "camera.set_lcd_message" => ("comfort", "Comfort & Home Control", "control", false),
        _ => (
            "security_critical",
            "Security / Network / High-Impact",
            "admin",
            true,
        ),
    };

    let allowed_for_actor = match required_scope {
        "observe" => true,
        "control" => can_control || can_admin,
        _ => can_admin,
    };

    let mut warnings = Vec::new();
    let mut affected = Vec::new();
    let all_resources = store.list_resources().await.unwrap_or_default();

    if let Some(rid) = resource_id {
        if let Some(target) = all_resources.iter().find(|r| r.id == rid) {
            let reachable = target.health != ResourceHealth::Unreachable
                && target.state.get("reachable").and_then(Value::as_bool) != Some(false);
            if !reachable {
                warnings.push(format!(
                    "'{}' is currently unreachable ({:?}) — this command may be rejected.",
                    target.name, target.health
                ));
            }
            affected.push(json!({
                "id": target.id,
                "name": target.name,
                "kind": target.kind,
                "health": target.health,
                "reachable": reachable,
            }));

            // If targeting a lighting group/room, list all member bulbs it will touch
            if let Some(ext_ids) = target
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
            {
                let ext_set: Vec<&str> = ext_ids.iter().filter_map(Value::as_str).collect();
                for member in all_resources
                    .iter()
                    .filter(|r| ext_set.contains(&r.external_id.as_str()))
                {
                    let m_reach = member.health != ResourceHealth::Unreachable
                        && member.state.get("reachable").and_then(Value::as_bool) != Some(false);
                    if !m_reach {
                        warnings.push(format!(
                            "Member light '{}' in '{}' is offline/unreachable.",
                            member.name, target.name
                        ));
                    }
                    affected.push(json!({
                        "id": member.id,
                        "name": member.name,
                        "kind": member.kind,
                        "health": member.health,
                        "reachable": m_reach,
                        "via_group": target.name,
                    }));
                }
            }
        } else {
            warnings.push(format!("Target resource '{rid}' was not found."));
        }
    }

    if !allowed_for_actor {
        warnings.push(format!(
            "Current token/role lacks required '{required_scope}' scope."
        ));
    }

    let summary = if affected.is_empty() {
        format!("Dry-run preview for `{cmd}` with input {input} (tier: {safety_label}).")
    } else {
        format!(
            "`{cmd}` will touch {} resource{} under tier '{safety_label}'.",
            affected.len(),
            if affected.len() == 1 { "" } else { "s" }
        )
    };

    Ok(CommandSafetyPreview {
        command_name: cmd.to_string(),
        safety_tier: safety_tier.to_string(),
        safety_label: safety_label.to_string(),
        requires_confirmation,
        allowed_for_actor,
        required_scope: required_scope.to_string(),
        summary,
        warnings,
        affected_resources: affected,
    })
}

// ── AI Daily Brief Story Endpoint ────────────────────────────────────────────

#[derive(Debug, Deserialize, Default)]
struct DailyBriefAiStoryRequest {
    #[serde(default)]
    weather_summary: Option<String>,
    #[serde(default)]
    force_refresh: bool,
}

async fn post_daily_brief_ai_story(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<DailyBriefAiStoryRequest>,
) -> Result<Json<DailyBriefAiNarrative>, ApiError> {
    let (_actor, corr) = authenticate(&state, &headers, &method).await?;
    let briefing = build_daily_briefing(state.app.store(), 24)
        .await
        .map_err(|e| ApiError::internal(e, corr))?;

    let automations = state
        .app
        .store()
        .list_automations()
        .await
        .unwrap_or_default();
    let scheduled_names: Vec<String> = automations
        .into_iter()
        .filter(|a| {
            a.enabled
                && a.triggers
                    .iter()
                    .any(|t| matches!(t, sentinel_core::AutomationTrigger::Schedule { .. }))
        })
        .take(10)
        .map(|a| a.name)
        .collect();

    let articles = state
        .app
        .store()
        .list_feed_articles(None, true, false, None, 6)
        .await
        .unwrap_or_default();
    let top_headlines: Vec<String> = articles.into_iter().map(|a| a.title).collect();

    let ctx = json!({
        "local_time": chrono::Local::now().format("%A, %B %e at %-I:%M %p").to_string(),
        "weather": req.weather_summary,
        "summary_line": briefing.get("summary_line"),
        "security": briefing.get("security"),
        "climate": briefing.get("climate"),
        "resilience": briefing.get("resilience"),
        "house": briefing.get("house"),
        "presence": briefing.get("presence"),
        "scheduled_automations": scheduled_names,
        "top_unread_headlines": top_headlines,
    });

    let narrative = state
        .app
        .get_or_generate_daily_brief_ai(&ctx, req.force_refresh)
        .await;
    Ok(Json(narrative))
}

// ── Cross-Device Notification Center API ─────────────────────────────────────

#[derive(Debug, Deserialize, Default)]
struct NotificationsQuery {
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
struct NotificationsReadRequest {
    id: Option<String>,
    #[serde(default)]
    mark_all: bool,
}

#[derive(Debug, Deserialize, Default)]
struct NotificationsDismissRequest {
    id: Option<String>,
    #[serde(default)]
    clear_all: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct NotificationReadState {
    last_read_at: Option<DateTime<Utc>>,
    cleared_before: Option<DateTime<Utc>>,
    #[serde(default)]
    read_ids: Vec<String>,
    #[serde(default)]
    dismissed_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NotificationItem {
    pub id: String,
    pub category: String,
    pub severity: String,
    pub title: String,
    pub subtitle: String,
    pub timestamp: DateTime<Utc>,
    pub route: String,
    pub unread: bool,
    pub resource_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NotificationCenterFeed {
    pub unread_count: usize,
    pub last_read_at: Option<DateTime<Utc>>,
    pub items: Vec<NotificationItem>,
}

fn notif_pref_key(actor: &ActorContext) -> String {
    format!("notifications.read_state_v1.{}", actor.actor_id)
}

async fn load_notif_state(store: &Store, actor: &ActorContext) -> NotificationReadState {
    store
        .get_preference(&notif_pref_key(actor))
        .await
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

async fn save_notif_state(store: &Store, actor: &ActorContext, st: &NotificationReadState) {
    if let Ok(val) = serde_json::to_value(st) {
        let _ = store.set_preference(notif_pref_key(actor), val).await;
    }
}

fn extract_smart_detect_types(payload: &Value) -> Vec<String> {
    let mut types: Vec<String> = payload
        .get("smart_detect_types")
        .or_else(|| payload.pointer("/raw/smart_detect_types"))
        .or_else(|| payload.get("smartDetectTypes"))
        .or_else(|| payload.pointer("/state_patch/last_smart_detect"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_ascii_lowercase)
                .collect()
        })
        .unwrap_or_default();
    if types.is_empty()
        && let Some(single) = payload
            .get("smart_type")
            .or_else(|| payload.pointer("/raw/smart_type"))
            .or_else(|| payload.get("object_type"))
            .or_else(|| payload.pointer("/raw/object_type"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        types.push(single.to_ascii_lowercase());
    }
    let mut deduped = Vec::with_capacity(types.len());
    for t in types {
        if !deduped.contains(&t) {
            deduped.push(t);
        }
    }
    deduped
}

fn is_smart_type_allowed(
    t: &str,
    allow_person: bool,
    allow_package: bool,
    allow_vehicle: bool,
    allow_animal: bool,
    allow_audio: bool,
    allow_motion: bool,
) -> bool {
    match t {
        "alrmsmoke" | "smoke" | "alrmcmonx" | "co" => true,
        "person" | "face" => allow_person,
        "package" => allow_package,
        "vehicle" | "licenseplate" | "license_plate" => allow_vehicle,
        "animal" => allow_animal,
        other if other.starts_with("alrm") || other == "speak" || other == "bark" => allow_audio,
        "motion" => allow_motion,
        _ => allow_motion,
    }
}

fn format_smart_label(raw: &str) -> String {
    match raw {
        "package" => "Package".into(),
        "person" => "Person".into(),
        "vehicle" => "Vehicle".into(),
        "animal" => "Animal".into(),
        "face" => "Face".into(),
        "licenseplate" | "license_plate" => "License Plate".into(),
        "alrmsmoke" | "smoke" => "Smoke Alarm".into(),
        "alrmcmonx" | "co" => "CO Alarm".into(),
        "alrmbabycry" => "Baby Crying".into(),
        "alrmbark" | "bark" => "Dog Barking".into(),
        "alrmspeak" | "speak" => "Speech".into(),
        "alrmcarhorn" => "Car Horn".into(),
        "alrmsiren" => "Siren".into(),
        "alrmglassbreak" => "Glass Break".into(),
        "motion" => "Motion".into(),
        other => {
            let mut chars = other.chars();
            match chars.next() {
                Some(f) => f.to_uppercase().collect::<String>() + chars.as_str(),
                None => "Activity".into(),
            }
        }
    }
}

fn extract_event_timestamp_ms(ev: &DomainEvent) -> i64 {
    ev.payload
        .get("start_ms")
        .or_else(|| ev.payload.get("start"))
        .or_else(|| ev.payload.pointer("/raw/start_ms"))
        .or_else(|| ev.payload.pointer("/raw/start"))
        .or_else(|| ev.payload.get("last_ring"))
        .or_else(|| ev.payload.pointer("/raw/last_ring"))
        .and_then(Value::as_i64)
        .filter(|&v| v > 1_000_000_000_000)
        .unwrap_or_else(|| ev.timestamp.timestamp_millis())
}

fn extract_camera_event_id(payload: &Value) -> Option<&str> {
    payload
        .get("event_id")
        .or_else(|| payload.pointer("/raw/event_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn camera_clip_route(ev: &DomainEvent, mode: &str, include_ts: bool) -> String {
    let Some(rid) = ev.resource_id else {
        return "/security".into();
    };
    let mut url = format!("/security?camera={rid}&mode={mode}");
    if include_ts {
        let ts_ms = extract_event_timestamp_ms(ev);
        url.push_str(&format!("&ts={ts_ms}"));
    }
    if let Some(eid) = extract_camera_event_id(&ev.payload) {
        let encoded: String = eid
            .bytes()
            .flat_map(|b| {
                if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                    vec![b as char]
                } else {
                    format!("%{b:02X}").chars().collect()
                }
            })
            .collect();
        if !encoded.is_empty() {
            url.push_str(&format!("&event={encoded}"));
        }
    }
    url
}

async fn get_notifications(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Query(q): Query<NotificationsQuery>,
) -> Result<Json<NotificationCenterFeed>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let limit = q.limit.unwrap_or(60).clamp(5, 120);
    let store = state.app.store();
    let read_state = load_notif_state(store, &actor).await;

    // Respect household camera alert rules (same calm defaults as Web Push in service/push.rs:
    // Person + Package ON; noisy Vehicle / Animal / Audio (e.g. alrmSpeak) / generic Motion OFF).
    let rules_val = store
        .get_preference("camera_alert_rules")
        .await
        .ok()
        .flatten();
    let rule_bool = |key: &str, default: bool| -> bool {
        rules_val
            .as_ref()
            .and_then(|v| v.get(key))
            .and_then(Value::as_bool)
            .unwrap_or(default)
    };
    let allow_person = rule_bool("person", true);
    let allow_package = rule_bool("package", true);
    let allow_vehicle = rule_bool("vehicle", false);
    let allow_animal = rule_bool("animal", false);
    let allow_audio = rule_bool("audio", false);
    let allow_motion = rule_bool("motion", false);
    let muted_camera_ids: std::collections::HashSet<String> = rules_val
        .as_ref()
        .and_then(|v| v.get("muted_camera_ids"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let resources = store
        .list_resources()
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr.clone()))?;
    let res_by_id: HashMap<ResourceId, &Resource> = resources.iter().map(|r| (r.id, r)).collect();

    let events = store
        .list_events(None, None, 350)
        .await
        .map_err(|e| ApiError::internal(e.to_string(), corr))?;

    let mut items: Vec<NotificationItem> = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();

    // 1. Pending Access Requests
    if let Ok(reqs) = store.list_access_requests(None).await {
        for r in reqs.into_iter().filter(|r| r.status == "pending").take(10) {
            let id = format!("access-req-{}", r.id);
            if read_state.dismissed_ids.contains(&id) || !seen_ids.insert(id.clone()) {
                continue;
            }
            let unread = !read_state.read_ids.contains(&id)
                && read_state.last_read_at.is_none_or(|t| r.created_at > t);
            let label = r
                .target_label
                .as_deref()
                .or(r.device_name.as_deref())
                .unwrap_or("New Device");
            items.push(NotificationItem {
                id,
                category: "security".into(),
                severity: "warn".into(),
                title: format!("Access request: {label}"),
                subtitle: format!("Pending approval · {}", r.request_type.replace('_', " ")),
                timestamp: r.created_at,
                route: "/trust".into(),
                unread,
                resource_id: None,
            });
        }
    }

    // 2. Overdue / Due-Soon House Maintenance Tasks
    if let Ok(tasks) = store.list_house_maintenance_tasks(None).await {
        let now = Utc::now();
        let assets = store.list_house_assets(None).await.unwrap_or_default();
        let asset_names: HashMap<String, String> =
            assets.into_iter().map(|a| (a.id, a.name)).collect();
        for task in tasks {
            if task.status == "completed" {
                continue;
            }
            if let Some(due_dt) = task.next_due_at {
                let due_str = due_dt.format("%Y-%m-%d").to_string();
                let days = (due_dt.date_naive() - now.date_naive()).num_days();
                if days <= 7 {
                    let id = format!("maint-{}-{due_str}", task.id);
                    if read_state.dismissed_ids.contains(&id) || !seen_ids.insert(id.clone()) {
                        continue;
                    }
                    let asset_name = asset_names
                        .get(&task.asset_id)
                        .cloned()
                        .unwrap_or_else(|| "House".into());
                    let sev = if days < 0 { "err" } else { "warn" };
                    let sub = if days < 0 {
                        format!("{asset_name} · Overdue by {}d", days.abs())
                    } else if days == 0 {
                        format!("{asset_name} · Due today")
                    } else {
                        format!("{asset_name} · Due in {days}d")
                    };
                    let unread = !read_state.read_ids.contains(&id)
                        && read_state.last_read_at.is_none_or(|t| task.updated_at > t);
                    items.push(NotificationItem {
                        id,
                        category: "maintenance".into(),
                        severity: sev.into(),
                        title: task.title,
                        subtitle: sub,
                        timestamp: task.updated_at,
                        route: format!("/house/assets/{}", task.asset_id),
                        unread,
                        resource_id: None,
                    });
                }
            }
        }
    }

    // 3. High-Signal Household Domain Events (deduped & noise-filtered)
    for ev in events {
        if read_state
            .cleared_before
            .is_some_and(|cut| ev.timestamp <= cut)
        {
            continue;
        }
        let id = format!("ev-{}", ev.id);
        if read_state.dismissed_ids.contains(&id) || !seen_ids.insert(id.clone()) {
            continue;
        }
        let res_name = ev
            .resource_id
            .and_then(|rid| res_by_id.get(&rid))
            .map(|r| r.name.as_str())
            .or_else(|| ev.payload.get("camera_name").and_then(Value::as_str))
            .unwrap_or("Device");

        let mapped: Option<(&'static str, &'static str, String, String, String)> =
            match ev.event_type.as_str() {
                "doorbell.ring" => {
                    let is_live_now = (Utc::now() - ev.timestamp).num_seconds().abs() <= 60;
                    let route = if is_live_now {
                        camera_clip_route(&ev, "live", false)
                    } else {
                        camera_clip_route(&ev, "timeline", true)
                    };
                    let subtitle = if is_live_now {
                        "Someone is at the door · Tap to watch live".into()
                    } else {
                        "Doorbell ring · Tap to view clip".into()
                    };
                    Some((
                        "security",
                        "warn",
                        format!("{res_name} rang"),
                        subtitle,
                        route,
                    ))
                }
                "smart.detected" => {
                    if ev
                        .resource_id
                        .is_some_and(|rid| muted_camera_ids.contains(&rid.to_string()))
                    {
                        None
                    } else {
                        let allowed_types: Vec<String> = extract_smart_detect_types(&ev.payload)
                            .into_iter()
                            .filter(|t| {
                                is_smart_type_allowed(
                                    t,
                                    allow_person,
                                    allow_package,
                                    allow_vehicle,
                                    allow_animal,
                                    allow_audio,
                                    allow_motion,
                                )
                            })
                            .collect();
                        if allowed_types.is_empty() {
                            None
                        } else {
                            let label = allowed_types
                                .iter()
                                .map(|t| format_smart_label(t))
                                .collect::<Vec<_>>()
                                .join(" & ");
                            Some((
                                "security",
                                "info",
                                format!("{label} at {res_name}"),
                                "Camera event · Tap to view clip".into(),
                                camera_clip_route(&ev, "timeline", true),
                            ))
                        }
                    }
                }
                "motion.detected" => {
                    let is_motion_start = ev
                        .payload
                        .get("motion")
                        .or_else(|| ev.payload.pointer("/raw/motion"))
                        .or_else(|| ev.payload.pointer("/state_patch/motion_detected"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if !allow_motion
                        || !is_motion_start
                        || ev
                            .resource_id
                            .is_some_and(|rid| muted_camera_ids.contains(&rid.to_string()))
                    {
                        None
                    } else {
                        Some((
                            "security",
                            "info",
                            format!("Motion at {res_name}"),
                            "Camera event · Tap to view clip".into(),
                            camera_clip_route(&ev, "timeline", true),
                        ))
                    }
                }
                "presence.member_home" => {
                    let member = ev
                        .payload
                        .get("member")
                        .and_then(Value::as_str)
                        .unwrap_or("Someone");
                    Some((
                        "home",
                        "ok",
                        format!("{member} arrived home"),
                        "Detected via local network presence".into(),
                        "/network".into(),
                    ))
                }
                "presence.member_away" => {
                    let member = ev
                        .payload
                        .get("member")
                        .and_then(Value::as_str)
                        .unwrap_or("Someone");
                    Some((
                        "home",
                        "info",
                        format!("{member} left home"),
                        "Local network presence updated".into(),
                        "/network".into(),
                    ))
                }
                "briefing.daily" => Some((
                    "home",
                    "info",
                    "Daily Home Briefing ready".into(),
                    "Tap to replay your household summary".into(),
                    "/".into(),
                )),
                "automation.executed" => {
                    let name = ev
                        .payload
                        .get("automation_name")
                        .and_then(Value::as_str)
                        .unwrap_or("Automation");
                    Some((
                        "home",
                        "ok",
                        format!("Ran \"{name}\""),
                        "Scheduled household automation completed".into(),
                        "/automations".into(),
                    ))
                }
                "network.wan_probe" => {
                    let st = ev
                        .payload
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("up");
                    if st == "down" || st == "degraded" {
                        Some((
                            "system",
                            if st == "down" { "err" } else { "warn" },
                            format!("ISP connection {st}"),
                            "WAN health probe detected packet loss or DNS failure".into(),
                            "/network".into(),
                        ))
                    } else {
                        None
                    }
                }
                "camera.offline" | "integration.degraded" => Some((
                    "system",
                    "err",
                    format!("{res_name} went offline"),
                    ev.event_type.replace('.', " "),
                    "/integrations".into(),
                )),
                "integration.reconnected" | "camera.online" => Some((
                    "system",
                    "ok",
                    format!("{res_name} back online"),
                    "Connection restored automatically".into(),
                    "/integrations".into(),
                )),
                "guest.pass_used" => Some((
                    "security",
                    "info",
                    "Guest Pass accessed".into(),
                    "A visitor opened your shared Sentinel guest portal".into(),
                    "/network".into(),
                )),
                _ => None,
            };

        if let Some((category, severity, title, subtitle, route)) = mapped {
            let unread = !read_state.read_ids.contains(&id)
                && read_state.last_read_at.is_none_or(|t| ev.timestamp > t);
            items.push(NotificationItem {
                id,
                category: category.into(),
                severity: severity.into(),
                title,
                subtitle,
                timestamp: ev.timestamp,
                route,
                unread,
                resource_id: ev.resource_id.map(|r| r.to_string()),
            });
        }
    }

    items.sort_by_key(|a| std::cmp::Reverse(a.timestamp));
    items.truncate(limit);
    let unread_count = items.iter().filter(|i| i.unread).count();

    Ok(Json(NotificationCenterFeed {
        unread_count,
        last_read_at: read_state.last_read_at,
        items,
    }))
}

async fn post_notifications_read(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<NotificationsReadRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let mut st = load_notif_state(state.app.store(), &actor).await;
    if req.mark_all {
        st.last_read_at = Some(Utc::now());
        st.read_ids.clear();
    } else if let Some(id) = req.id
        && !st.read_ids.contains(&id)
    {
        st.read_ids.push(id);
        if st.read_ids.len() > 200 {
            st.read_ids.drain(0..st.read_ids.len() - 200);
        }
    }
    save_notif_state(state.app.store(), &actor, &st).await;
    Ok(Json(json!({ "ok": true, "last_read_at": st.last_read_at })))
}

async fn post_notifications_dismiss(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<NotificationsDismissRequest>,
) -> Result<Json<Value>, ApiError> {
    let (actor, _corr) = authenticate(&state, &headers, &method).await?;
    let mut st = load_notif_state(state.app.store(), &actor).await;
    if req.clear_all {
        st.cleared_before = Some(Utc::now());
        st.last_read_at = Some(Utc::now());
        st.dismissed_ids.clear();
    } else if let Some(id) = req.id
        && !st.dismissed_ids.contains(&id)
    {
        st.dismissed_ids.push(id);
        if st.dismissed_ids.len() > 250 {
            st.dismissed_ids.drain(0..st.dismissed_ids.len() - 250);
        }
    }
    save_notif_state(state.app.store(), &actor, &st).await;
    Ok(Json(json!({ "ok": true })))
}

async fn post_compile_nl_automation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<CompileNaturalLanguageAutomationRequest>,
) -> Result<Json<CompiledAutomationResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .compile_natural_language_automation(&actor, &req.prompt, req.profile_id.as_deref())
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn get_proactive_insights(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<ProactiveInsightsResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .compute_proactive_insights(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn get_system_watchdog(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
) -> Result<Json<WatchdogStatusResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .get_system_watchdog_status(&actor)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}

async fn post_system_watchdog_heal(
    State(state): State<ApiState>,
    headers: HeaderMap,
    method: Method,
    Json(req): Json<WatchdogHealRequest>,
) -> Result<Json<WatchdogHealResponse>, ApiError> {
    let (actor, corr) = authenticate(&state, &headers, &method).await?;
    let res = state
        .app
        .run_system_watchdog_heal(&actor, req)
        .await
        .map_err(|e| ApiError::from_domain(e, corr))?;
    Ok(Json(res))
}
