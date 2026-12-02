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
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use sentinel_core::{
    DomainEvent, PermissionScope, Resource, ResourceHealth, ResourceId, ResourceKind,
};
use sentinel_storage::{CameraBookmarkRecord, NewCameraBookmarkRecord, Store};

use crate::guest_routes::{GUEST_PORTAL_PREF_KEY, GuestPortalConfig};
use crate::{ApiError, ApiState, authenticate};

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
        .route("/briefing", get(get_daily_briefing))
        .route("/house/binder", get(get_house_binder))
        .route("/commands/preview", post(post_command_preview))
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
                    recent_highlights.push(json!({
                        "id": ev.id,
                        "kind": "doorbell",
                        "label": "Doorbell ring",
                        "camera_name": cam_name,
                        "resource_id": ev.resource_id,
                        "timestamp": ev.timestamp,
                        "timestamp_ms": ev.timestamp.timestamp_millis(),
                    }));
                }
            }
            "smart.detected" => {
                let mut types: Vec<String> = ev
                    .payload
                    .get("smart_detect_types")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(|s| s.to_ascii_lowercase())
                            .collect()
                    })
                    .unwrap_or_default();
                if types.is_empty()
                    && let Some(single) = ev
                        .payload
                        .get("smart_type")
                        .or_else(|| ev.payload.get("object_type"))
                        .and_then(Value::as_str)
                {
                    types.push(single.to_ascii_lowercase());
                }
                if types.is_empty() {
                    types.push("motion".into());
                }
                for t in &types {
                    *detection_counts.entry(t.clone()).or_insert(0) += 1;
                }
                if recent_highlights.len() < 12 {
                    recent_highlights.push(json!({
                        "id": ev.id,
                        "kind": types.first().cloned().unwrap_or_else(|| "smart".into()),
                        "label": types.join(", "),
                        "camera_name": cam_name,
                        "resource_id": ev.resource_id,
                        "timestamp": ev.timestamp,
                        "timestamp_ms": ev.timestamp.timestamp_millis(),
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

    Ok(json!({
        "generated_at": now,
        "window_hours": hours,
        "security": {
            "doorbell_rings": doorbell_rings,
            "detection_counts": detection_counts,
            "total_detections": detection_counts.values().sum::<usize>(),
            "recent_highlights": recent_highlights,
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
            "tips": climate_tips,
        },
        "house": {
            "overdue_maintenance": overdue_tasks,
            "upcoming_maintenance": upcoming_tasks,
            "linked_asset_alerts": linked_asset_alerts,
        },
    }))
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
