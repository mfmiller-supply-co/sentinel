//! Extended Deterministic Household Power Tools for Sentinel AI (tools 23–38):
//! - Appliances & Smart Plugs (`control_appliance`)
//! - UniFi Network, Switches/APs & Connected Clients (`get_network_status`)
//! - Guest Wi-Fi & Scoped Guest Passes (`get_guest_wifi`, `create_guest_wifi_pass`)
//! - On-Demand Daily Home Briefing (`get_daily_briefing`)
//! - Security & Trust Posture Audit (`get_security_posture`)
//! - Camera Bookmarks (`list_camera_bookmarks`, `create_camera_bookmark`)
//! - House Operations Maintenance Logging (`log_house_maintenance`)
//! - Automation Creation & Dry-Run Simulation (`create_automation_recipe`, `dry_run_automation`)
//! - Neural Core Memory Modules Control (`list_memory_modules`, `toggle_or_sync_memory_module`)
//! - Household Push Alerts (`send_household_push` — Always Guarded!)
//! - Linked Devices & Remote Wall-Tablet Handoff (`list_linked_devices`, `control_device_display` — Always Guarded!)
//! - Command & Automation Audit Trail (`get_recent_activity`)

use chrono::{Duration, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, AutomationAction, AutomationDefinition, AutomationId, AutomationTrigger,
    CommandRequest, CorrelationId, ExecutionPolicy, PermissionScope, ResourceHealth, ResourceId,
    ResourceKind,
};
use sentinel_storage::{NewCameraBookmarkRecord, NewGuestPassRecord};

use crate::devices_service::SendDeviceCommandRequest;
use crate::house_api::{CompleteMaintenanceTaskInput, CreateMaintenanceEntryInput};
use crate::pwa_service::PushNotificationPayload;
use crate::service::{AppService, SaveHouseholdMemberRequest, UpdateResourceAssignmentRequest};

impl AppService {
    /// Executes any of the extended household power tools (returns `None` if not handled here).
    /// `explicit_approval` is true ONLY when the homeowner tapped **Approve & Run**.
    pub async fn execute_extended_agent_tool(
        &self,
        actor: &ActorContext,
        name: &str,
        args: &Value,
        allow_auto_mutate: bool,
        explicit_approval: bool,
    ) -> Option<Value> {
        let out = match name {
            "control_appliance" => {
                let q = args
                    .get("query")
                    .or_else(|| args.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let explicit_id = args
                    .get("resource_id")
                    .and_then(Value::as_str)
                    .and_then(|s| s.parse::<ResourceId>().ok());
                let resources = self.store().list_resources().await.unwrap_or_default();
                let target = if let Some(rid) = explicit_id {
                    resources.into_iter().find(|r| r.id == rid)
                } else {
                    resources.into_iter().find(|r| {
                        matches!(
                            r.kind,
                            ResourceKind::Appliance | ResourceKind::Outlet | ResourceKind::Switch
                        ) && (q.is_empty() || r.name.to_ascii_lowercase().contains(&q))
                    })
                };
                let Some(res) = target else {
                    return Some(json!({
                        "error": "No matching appliance, smart plug, or switch found. Call list_devices to inspect exact names."
                    }));
                };
                let on = args.get("on").and_then(Value::as_bool).unwrap_or(true);
                if (!allow_auto_mutate && !explicit_approval)
                    || !actor.has_scope(PermissionScope::Control)
                {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "control_appliance",
                        "arguments": { "resource_id": res.id, "on": on },
                        "summary": format!("Turn {} {}", if on { "on" } else { "off" }, res.name),
                    }));
                }
                let req = CommandRequest {
                    resource_id: Some(res.id),
                    command_name: "switch.set_state".into(),
                    input: json!({ "on": on }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(6000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({
                        "ok": true,
                        "resource_id": res.id,
                        "name": res.name,
                        "kind": format!("{:?}", res.kind).to_ascii_lowercase(),
                        "on": on,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "get_network_status" => {
                let client_query = args
                    .get("client_query")
                    .or_else(|| args.get("query"))
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty());
                let resources = self.store().list_resources().await.unwrap_or_default();
                let mut infra_devices = Vec::new();
                let mut offline_infra = Vec::new();
                let mut total_poe_w = 0.0_f64;

                for r in resources {
                    if !matches!(
                        r.kind,
                        ResourceKind::NetworkDevice | ResourceKind::NetworkInterface
                    ) {
                        continue;
                    }
                    let online = r
                        .state
                        .get("online")
                        .and_then(Value::as_bool)
                        .unwrap_or(r.health == ResourceHealth::Healthy);
                    let poe = r
                        .state
                        .get("poe_power_w")
                        .or_else(|| r.state.get("power_w"))
                        .or_else(|| r.state.get("poe_watts"))
                        .or_else(|| r.state.get("total_poe_watts"))
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    total_poe_w += poe;
                    let role = r
                        .state
                        .get("device_role")
                        .and_then(Value::as_str)
                        .unwrap_or("network");
                    if !online {
                        offline_infra.push(r.name.clone());
                    }
                    infra_devices.push(json!({
                        "id": r.id,
                        "name": r.name,
                        "role": role,
                        "online": online,
                        "ip": r.state.get("ip"),
                        "connected_clients": r.state.get("connected_clients"),
                        "poe_watts": if poe > 0.0 { json!((poe * 10.0).round() / 10.0) } else { Value::Null },
                        "cpu_pct": r.state.get("cpu_pct"),
                        "memory_pct": r.state.get("memory_pct"),
                    }));
                }

                let lan_clients = self.runtime.list_lan_clients();
                let total_clients = lan_clients.len();
                let guest_clients = lan_clients
                    .iter()
                    .filter(|c| {
                        c.vlan_name
                            .as_deref()
                            .is_some_and(|v| v.to_ascii_lowercase().contains("guest"))
                            || c.ssid
                                .as_deref()
                                .is_some_and(|s| s.to_ascii_lowercase().contains("guest"))
                    })
                    .count();
                let wired_clients = lan_clients.iter().filter(|c| c.wired).count();

                let matched_clients: Vec<Value> = if let Some(ref q) = client_query {
                    lan_clients
                        .into_iter()
                        .filter(|c| {
                            let hay = format!(
                                "{} {} {} {} {}",
                                c.hostname.as_deref().unwrap_or(""),
                                c.vendor.as_deref().unwrap_or(""),
                                c.ip.as_deref().unwrap_or(""),
                                c.ssid.as_deref().unwrap_or(""),
                                c.vlan_name.as_deref().unwrap_or(""),
                            )
                            .to_ascii_lowercase();
                            q.split_whitespace()
                                .any(|tok| tok.len() >= 2 && hay.contains(tok))
                        })
                        .take(15)
                        .filter_map(|c| serde_json::to_value(c).ok())
                        .collect()
                } else {
                    lan_clients
                        .into_iter()
                        .take(12)
                        .filter_map(|c| serde_json::to_value(c).ok())
                        .collect()
                };

                json!({
                    "infrastructure_count": infra_devices.len(),
                    "offline_devices": offline_infra,
                    "total_poe_watts": (total_poe_w * 10.0).round() / 10.0,
                    "total_clients": total_clients,
                    "wired_clients": wired_clients,
                    "wifi_clients": total_clients.saturating_sub(wired_clients),
                    "guest_clients": guest_clients,
                    "devices": infra_devices,
                    "clients": matched_clients,
                    "client_filter": client_query,
                })
            }

            "get_guest_wifi" => {
                // 1. Try LIVE UniFi Network gateway first (`network.get_guest_wifi`) so SSID, password & enabled state are 100% live!
                let resources = self.store().list_resources().await.unwrap_or_default();
                let mut live_ssid: Option<String> = None;
                let mut live_password: Option<String> = None;
                let mut live_security: Option<String> = None;
                let mut live_enabled: Option<bool> = None;
                let mut live_clients: Option<u64> = None;
                let mut source = "preferences";

                let unifi_gw = resources.iter().find(|r| {
                    r.kind == ResourceKind::NetworkDevice
                        && r.capabilities.iter().any(|c| {
                            c.supported_commands
                                .iter()
                                .any(|cmd| cmd == "network.get_guest_wifi")
                        })
                });
                if let Some(gw) = unifi_gw {
                    let req = CommandRequest {
                        resource_id: Some(gw.id),
                        command_name: "network.get_guest_wifi".into(),
                        input: json!({}),
                        idempotency_key: None,
                        correlation_id: CorrelationId::new(),
                        deadline_ms: Some(8000),
                        confirmation_token: None,
                    };
                    if let Ok(exec) = self.execute_command(actor, req).await
                        && let Some(out) = exec.output
                        && let Some(wlans) = out.get("wlans").and_then(Value::as_array)
                    {
                        let guest_id = out.get("guest_wlan_id").and_then(Value::as_str);
                        let chosen = guest_id
                            .and_then(|gid| {
                                wlans
                                    .iter()
                                    .find(|w| w.get("id").and_then(Value::as_str) == Some(gid))
                            })
                            .or_else(|| {
                                wlans.iter().find(|w| {
                                    w.get("is_guest").and_then(Value::as_bool) == Some(true)
                                })
                            })
                            .or_else(|| wlans.first());
                        if let Some(w) = chosen {
                            live_ssid = w.get("name").and_then(Value::as_str).map(str::to_string);
                            live_password = w
                                .get("passphrase")
                                .and_then(Value::as_str)
                                .map(str::to_string);
                            live_security = w
                                .get("security")
                                .and_then(Value::as_str)
                                .map(str::to_string);
                            live_enabled = w.get("enabled").and_then(Value::as_bool);
                            live_clients = w.get("client_count").and_then(Value::as_u64);
                            source = "unifi_live";
                        }
                    }
                }

                // 2. Fallback to Guest Portal / guest_wifi preferences if UniFi isn't available
                if live_ssid.is_none() {
                    let portal_pref = self
                        .store()
                        .get_preference("guest_portal_config")
                        .await
                        .ok()
                        .flatten()
                        .unwrap_or_else(|| json!({}));
                    let wifi_pref = self
                        .store()
                        .get_preference("guest_wifi")
                        .await
                        .ok()
                        .flatten()
                        .unwrap_or_else(|| json!({}));
                    live_ssid = portal_pref
                        .get("wifi_ssid")
                        .or_else(|| wifi_pref.get("ssid"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string);
                    live_password = portal_pref
                        .get("wifi_password")
                        .or_else(|| wifi_pref.get("password"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    live_security = portal_pref
                        .get("wifi_security")
                        .or_else(|| wifi_pref.get("security"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                }

                let passes = self.store().list_guest_passes().await.unwrap_or_default();
                let now = Utc::now();
                let active_passes: Vec<Value> = passes
                    .into_iter()
                    .filter(|p| !p.revoked && p.expires_at.is_none_or(|e| e > now))
                    .take(10)
                    .map(|p| {
                        json!({
                            "id": p.id,
                            "label": p.label,
                            "pass_type": p.pass_type,
                            "expires_at": p.expires_at,
                            "include_wifi": p.include_wifi,
                            "include_binder": p.include_binder,
                        })
                    })
                    .collect();

                let ssid_str = live_ssid.clone().unwrap_or_default();
                let pass_str = live_password.clone().unwrap_or_default();
                let sec_raw = live_security.unwrap_or_else(|| "WPA".to_string());
                let is_open = pass_str.is_empty() || sec_raw.eq_ignore_ascii_case("open");
                let qr_payload = if ssid_str.is_empty() {
                    None
                } else if is_open {
                    Some(format!("WIFI:T:nopass;S:{};;", escape_wifi_qr(&ssid_str)))
                } else {
                    Some(format!(
                        "WIFI:T:WPA;S:{};P:{};;",
                        escape_wifi_qr(&ssid_str),
                        escape_wifi_qr(&pass_str)
                    ))
                };

                json!({
                    "configured": !ssid_str.is_empty(),
                    "source": source,
                    "ssid": if ssid_str.is_empty() { "Not configured" } else { &ssid_str },
                    "password": pass_str,
                    "has_password": !is_open,
                    "security": if is_open { "Open" } else { "WPA/WPA2/WPA3" },
                    "enabled": live_enabled.unwrap_or(!ssid_str.is_empty()),
                    "connected_clients": live_clients.unwrap_or(0),
                    "qr_payload": qr_payload,
                    "active_passes": active_passes,
                })
            }

            "create_guest_wifi_pass" => {
                let label = args
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("Guest Visit")
                    .trim()
                    .to_string();
                let hours = args
                    .get("hours")
                    .and_then(Value::as_i64)
                    .unwrap_or(24)
                    .clamp(1, 720);
                let include_binder = args
                    .get("include_binder")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);

                // High-impact: ALWAYS requires explicit human Approve & Run!
                if !explicit_approval || !actor.has_scope(PermissionScope::Admin) {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "create_guest_wifi_pass",
                        "arguments": {
                            "label": label,
                            "hours": hours,
                            "include_binder": include_binder,
                        },
                        "summary": format!("Create {hours}h Guest Pass '{label}' (Wi-Fi + Guest Portal)"),
                    }));
                }

                let token = Uuid::new_v4().simple().to_string();
                match self
                    .store()
                    .create_guest_pass(NewGuestPassRecord {
                        label: label.clone(),
                        pass_type: "guest".into(),
                        token,
                        expires_at: Some(Utc::now() + Duration::hours(hours)),
                        include_wifi: true,
                        include_binder,
                        created_by: actor.actor_id.to_string(),
                    })
                    .await
                {
                    Ok(rec) => json!({
                        "ok": true,
                        "id": rec.id,
                        "label": rec.label,
                        "expires_at": rec.expires_at,
                        "portal_path": format!("/guest/{}", rec.token),
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "get_daily_briefing" => {
                let resources = self.store().list_resources().await.unwrap_or_default();
                let mut lights_on = Vec::new();
                let mut offline = Vec::new();
                let mut thermostats = Vec::new();
                let mut total_poe = 0.0_f64;
                let mut total_clients = 0usize;

                for r in &resources {
                    if r.health == ResourceHealth::Unreachable
                        || r.state.get("reachable").and_then(Value::as_bool) == Some(false)
                        || r.state.get("online").and_then(Value::as_bool) == Some(false)
                    {
                        offline.push(r.name.clone());
                    }
                    if matches!(r.kind, ResourceKind::LightGroup | ResourceKind::Light)
                        && r.state.get("on").and_then(Value::as_bool) == Some(true)
                        && r.kind == ResourceKind::LightGroup
                    {
                        lights_on.push(r.name.clone());
                    }
                    if r.kind == ResourceKind::Thermostat {
                        thermostats.push(json!({
                            "name": r.name,
                            "current_temp_f": r.state.get("current_temp_f"),
                            "hvac_mode": r.state.get("hvac_mode"),
                            "humidity": r.state.get("humidity"),
                        }));
                    }
                    if let Some(w) = r
                        .state
                        .get("poe_power_w")
                        .or_else(|| r.state.get("power_w"))
                        .or_else(|| r.state.get("poe_watts"))
                        .or_else(|| r.state.get("total_poe_watts"))
                        .and_then(Value::as_f64)
                    {
                        total_poe += w;
                    }
                    if let Some(cnt) = r.state.get("connected_clients").and_then(Value::as_u64) {
                        total_clients = total_clients.max(cnt as usize);
                    }
                }
                let lan_count = self.runtime.list_lan_clients().len();
                if lan_count > 0 {
                    total_clients = lan_count;
                }

                let unread_articles = self
                    .store()
                    .list_feed_articles(None, true, false, None, 25)
                    .await
                    .unwrap_or_default();
                let tasks = self
                    .store()
                    .list_house_maintenance_tasks(None)
                    .await
                    .unwrap_or_default();
                let due_tasks: Vec<String> = tasks
                    .into_iter()
                    .filter(|t| t.status != "completed")
                    .take(5)
                    .map(|t| t.title)
                    .collect();
                let captions = self
                    .store()
                    .list_camera_event_captions(
                        None,
                        Some((Utc::now() - Duration::hours(18)).timestamp_millis()),
                        None,
                        6,
                    )
                    .await
                    .unwrap_or_default();

                json!({
                    "generated_at": chrono::Local::now().format("%A, %b %-d · %-I:%M %p").to_string(),
                    "total_devices": resources.len(),
                    "offline_devices": offline,
                    "lights_on_rooms": lights_on,
                    "thermostats": thermostats,
                    "rack_poe_watts": (total_poe * 10.0).round() / 10.0,
                    "network_clients": total_clients,
                    "unread_rss_count": unread_articles.len(),
                    "top_headlines": unread_articles.iter().take(3).map(|a| a.title.clone()).collect::<Vec<_>>(),
                    "pending_maintenance": due_tasks,
                    "recent_camera_captions": captions.iter().take(4).map(|c| c.caption.clone()).collect::<Vec<_>>(),
                })
            }

            "get_security_posture" => match self.security_posture(actor).await {
                Ok(posture) => serde_json::to_value(posture).unwrap_or_else(|_| json!({})),
                Err(e) => json!({ "error": e.to_string() }),
            },

            "list_camera_bookmarks" => {
                let resources = self.store().list_resources().await.unwrap_or_default();
                let names: std::collections::HashMap<ResourceId, String> =
                    resources.into_iter().map(|r| (r.id, r.name)).collect();
                let bms = self
                    .store()
                    .list_camera_bookmarks(None, 20)
                    .await
                    .unwrap_or_default();
                let items: Vec<Value> = bms
                    .into_iter()
                    .map(|b| {
                        json!({
                            "id": b.id,
                            "camera_name": names.get(&b.resource_id).cloned().unwrap_or_else(|| "Camera".into()),
                            "resource_id": b.resource_id,
                            "title": b.title,
                            "tag": b.tag,
                            "note": b.note,
                            "timestamp_ms": b.timestamp_ms,
                            "clip_url": format!("/api/v1/resources/{}/clip?start={}&end={}", b.resource_id, b.clip_start_ms, b.clip_end_ms),
                        })
                    })
                    .collect();
                json!({ "count": items.len(), "bookmarks": items })
            }

            "create_camera_bookmark" => {
                let target_id = match self
                    .resolve_resource_arg(args, Some(ResourceKind::Camera))
                    .await
                {
                    Some(id) => Some(id),
                    None => {
                        self.resolve_resource_arg(args, Some(ResourceKind::Doorbell))
                            .await
                    }
                };
                let Some(rid) = target_id else {
                    return Some(
                        json!({ "error": "Camera not found. Specify camera_name or resource_id." }),
                    );
                };
                let ts_ms = args
                    .get("timestamp_ms")
                    .and_then(Value::as_i64)
                    .unwrap_or_else(|| Utc::now().timestamp_millis());
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Saved Moment")
                    .trim()
                    .to_string();
                let tag = args
                    .get("tag")
                    .and_then(Value::as_str)
                    .unwrap_or("general")
                    .trim()
                    .to_string();
                let note = args
                    .get("note")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if (!allow_auto_mutate && !explicit_approval)
                    || !actor.has_scope(PermissionScope::Security)
                {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "create_camera_bookmark",
                        "arguments": args,
                        "summary": format!("Bookmark camera clip '{title}'"),
                    }));
                }
                match self
                    .store()
                    .create_camera_bookmark(NewCameraBookmarkRecord {
                        resource_id: rid,
                        timestamp_ms: ts_ms,
                        clip_start_ms: (ts_ms - 5_000).max(0),
                        clip_end_ms: ts_ms + 25_000,
                        tag,
                        title: title.clone(),
                        note,
                        event_id: args
                            .get("event_id")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        created_by: actor.actor_id.to_string(),
                    })
                    .await
                {
                    Ok(rec) => json!({ "ok": true, "bookmark": rec }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "log_house_maintenance" => {
                let task_id = args
                    .get("task_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(tid) = task_id {
                    let notes = args
                        .get("notes")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let cost_cents = args
                        .get("cost_dollars")
                        .and_then(Value::as_f64)
                        .map(|d| (d * 100.0).round() as i64);
                    if (!allow_auto_mutate && !explicit_approval)
                        || !actor.has_scope(PermissionScope::Admin)
                    {
                        return Some(json!({
                            "pending_approval": true,
                            "tool_name": "log_house_maintenance",
                            "arguments": args,
                            "summary": format!("Mark maintenance task {tid} complete"),
                        }));
                    }
                    match self
                        .complete_house_maintenance_task(
                            actor,
                            tid,
                            CompleteMaintenanceTaskInput {
                                service_date: Some(Utc::now().format("%Y-%m-%d").to_string()),
                                notes,
                                provider: args
                                    .get("provider")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                                cost_cents,
                            },
                        )
                        .await
                    {
                        Ok(res) => json!({ "ok": true, "completed_task": res }),
                        Err(e) => json!({ "error": e.to_string() }),
                    }
                } else {
                    let asset_q = args
                        .get("asset_name")
                        .or_else(|| args.get("asset_id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase();
                    let work = args
                        .get("work_performed")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if work.is_empty() {
                        return Some(json!({ "error": "work_performed is required" }));
                    }
                    let assets = self
                        .store()
                        .list_house_assets(None)
                        .await
                        .unwrap_or_default();
                    let matched = assets.into_iter().find(|a| {
                        a.id == asset_q || a.name.to_ascii_lowercase().contains(&asset_q)
                    });
                    let Some(asset) = matched else {
                        return Some(json!({
                            "error": "Matching house asset not found. Call search_house_registry first to find the exact asset name."
                        }));
                    };
                    let cost_cents = args
                        .get("cost_dollars")
                        .and_then(Value::as_f64)
                        .map(|d| (d * 100.0).round() as i64);
                    if (!allow_auto_mutate && !explicit_approval)
                        || !actor.has_scope(PermissionScope::Admin)
                    {
                        return Some(json!({
                            "pending_approval": true,
                            "tool_name": "log_house_maintenance",
                            "arguments": {
                                "asset_id": asset.id,
                                "work_performed": work,
                                "cost_dollars": args.get("cost_dollars"),
                                "provider": args.get("provider"),
                                "notes": args.get("notes"),
                            },
                            "summary": format!("Log maintenance on {}: {work}", asset.name),
                        }));
                    }
                    match self
                        .create_house_maintenance_entry(
                            actor,
                            CreateMaintenanceEntryInput {
                                asset_id: asset.id.clone(),
                                service_date: Some(Utc::now().format("%Y-%m-%d").to_string()),
                                work_performed: work.clone(),
                                provider: args
                                    .get("provider")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                                cost_cents,
                                notes: args
                                    .get("notes")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                                attachment_ids: Vec::new(),
                            },
                        )
                        .await
                    {
                        Ok(entry) => json!({
                            "ok": true,
                            "asset_name": asset.name,
                            "entry": entry,
                        }),
                        Err(e) => json!({ "error": e.to_string() }),
                    }
                }
            }

            "schedule_timer" => self.ai_schedule_one_shot_timer(actor, args).await,

            "list_timers" => self.ai_list_one_shot_timers(args).await,

            "cancel_timer" => self.ai_cancel_one_shot_timer(actor, args).await,

            "save_routine" => self.ai_save_routine(actor, args).await,

            "list_routines" => self.ai_list_routines().await,

            "run_routine" => self.ai_run_routine(actor, args).await,

            "delete_routine" => self.ai_delete_routine(args).await,

            "render_chart" => {
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Telemetry Chart")
                    .trim()
                    .chars()
                    .take(80)
                    .collect::<String>();
                let subtitle = args
                    .get("subtitle")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().chars().take(120).collect::<String>())
                    .filter(|s| !s.is_empty());
                let chart_type = match args
                    .get("chart_type")
                    .and_then(Value::as_str)
                    .unwrap_or("line")
                    .trim()
                    .to_ascii_lowercase()
                    .as_str()
                {
                    "area" => "area",
                    "bar" => "bar",
                    _ => "line",
                };
                let unit = args
                    .get("unit")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(16)
                    .collect::<String>();
                let labels: Vec<String> = args
                    .get("labels")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .take(48)
                            .map(|v| match v {
                                Value::String(s) => s.chars().take(24).collect(),
                                other => other.to_string(),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let series: Vec<Value> = args
                    .get("series")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .take(6)
                            .filter_map(|s| {
                                let name = s
                                    .get("name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Series")
                                    .trim()
                                    .chars()
                                    .take(36)
                                    .collect::<String>();
                                let tone =
                                    match s.get("tone").and_then(Value::as_str).unwrap_or("accent")
                                    {
                                        "ok" | "warn" | "err" | "info" | "accent" => s
                                            .get("tone")
                                            .and_then(Value::as_str)
                                            .unwrap_or("accent"),
                                        _ => "accent",
                                    };
                                let values: Vec<f64> = s
                                    .get("values")
                                    .and_then(Value::as_array)
                                    .map(|vals| {
                                        vals.iter()
                                            .take(48)
                                            .filter_map(Value::as_f64)
                                            .filter(|n| n.is_finite())
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                if values.is_empty() {
                                    return None;
                                }
                                Some(json!({
                                    "name": name,
                                    "tone": tone,
                                    "values": values,
                                }))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                if series.is_empty() {
                    json!({ "error": "render_chart requires at least one numeric series." })
                } else {
                    json!({
                        "ok": true,
                        "title": title,
                        "subtitle": subtitle,
                        "chart_type": chart_type,
                        "unit": unit,
                        "labels": labels,
                        "series": series,
                        "summary": format!("Rendered {chart_type} chart: {title}"),
                    })
                }
            }

            "update_task_plan" => {
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Working Plan")
                    .trim()
                    .chars()
                    .take(80)
                    .collect::<String>();
                let steps: Vec<Value> = args
                    .get("steps")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .take(10)
                            .filter_map(|s| {
                                let label = s
                                    .get("label")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|l| !l.is_empty())?
                                    .chars()
                                    .take(90)
                                    .collect::<String>();
                                let status = match s
                                    .get("status")
                                    .and_then(Value::as_str)
                                    .unwrap_or("pending")
                                {
                                    "done" | "in_progress" | "skipped" | "pending" => {
                                        s.get("status").and_then(Value::as_str).unwrap_or("pending")
                                    }
                                    _ => "pending",
                                };
                                Some(json!({ "label": label, "status": status }))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let done_cnt = steps
                    .iter()
                    .filter(|s| s.get("status").and_then(Value::as_str) == Some("done"))
                    .count();
                json!({
                    "ok": true,
                    "title": title,
                    "steps": steps,
                    "summary": format!("{title} ({done_cnt}/{} steps done)", steps.len()),
                })
            }

            "create_automation_recipe" => {
                let rule_name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let schedule_expr = args
                    .get("schedule_expression")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let event_type = args
                    .get("trigger_event_type")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let raw_command_name = args
                    .get("command_name")
                    .and_then(Value::as_str)
                    .unwrap_or("switch.set_state")
                    .trim();
                let raw_cmd_input = args
                    .get("command_input")
                    .cloned()
                    .unwrap_or_else(|| json!({ "on": false }));
                let (command_name, cmd_input) =
                    crate::agent_ops::normalize_canonical_automation_command(
                        raw_command_name,
                        raw_cmd_input,
                    );
                let target_rid = self.resolve_resource_arg(args, None).await;

                if rule_name.is_empty() || (schedule_expr.is_none() && event_type.is_none()) {
                    return Some(json!({
                        "error": "name plus either schedule_expression (e.g. 'daily:23:00') or trigger_event_type (e.g. 'motion.detected') are required."
                    }));
                }

                // High-impact: ALWAYS requires explicit Approve & Run!
                if !explicit_approval || !actor.has_scope(PermissionScope::Admin) {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "create_automation_recipe",
                        "arguments": {
                            "name": rule_name,
                            "description": args.get("description"),
                            "schedule_expression": schedule_expr,
                            "trigger_event_type": event_type,
                            "resource_id": target_rid,
                            "command_name": command_name,
                            "command_input": cmd_input,
                        },
                        "summary": format!(
                            "Create automation '{rule_name}' ({} -> {command_name})",
                            schedule_expr.or(event_type).unwrap_or("trigger")
                        ),
                    }));
                }

                let trigger = if let Some(expr) = schedule_expr {
                    AutomationTrigger::Schedule {
                        expression: expr.to_string(),
                    }
                } else {
                    AutomationTrigger::Event {
                        event_type: event_type.unwrap_or("motion.detected").to_string(),
                        resource_id: None,
                    }
                };
                let now = Utc::now();
                let def = AutomationDefinition {
                    id: AutomationId::new(),
                    name: rule_name.clone(),
                    description: args
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    enabled: true,
                    triggers: vec![trigger],
                    conditions: Vec::new(),
                    actions: vec![AutomationAction::InvokeCommand {
                        command_name,
                        resource_id: target_rid,
                        input: cmd_input,
                    }],
                    policy: ExecutionPolicy::default(),
                    created_at: now,
                    updated_at: now,
                };
                match self.save_automation(actor, def).await {
                    Ok(saved) => json!({ "ok": true, "automation": saved }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "dry_run_automation" => {
                let id_or_name = args
                    .get("automation_id")
                    .or_else(|| args.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let autos = self.store().list_automations().await.unwrap_or_default();
                let Some(target) = autos.into_iter().find(|a| {
                    a.id.to_string().eq_ignore_ascii_case(&id_or_name)
                        || a.name.to_ascii_lowercase().contains(&id_or_name)
                }) else {
                    return Some(json!({ "error": "Automation not found." }));
                };
                match self.dry_run_automation(actor, &target).await {
                    Ok(report) => json!({
                        "ok": true,
                        "name": target.name,
                        "dry_run": report,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "list_memory_modules" => match self.list_ai_memory_modules().await {
                Ok(mods) => json!({
                    "count": mods.len(),
                    "modules": mods.into_iter().map(|m| json!({
                        "id": m.id,
                        "slug": m.slug,
                        "name": m.name,
                        "kind": m.kind,
                        "activation_mode": m.activation_mode,
                        "enabled": m.enabled,
                        "token_estimate": m.token_estimate,
                        "trigger_keywords": m.trigger_keywords,
                    })).collect::<Vec<_>>(),
                }),
                Err(e) => json!({ "error": e.to_string() }),
            },

            "toggle_or_sync_memory_module" => {
                let slug = args
                    .get("slug")
                    .or_else(|| args.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let action = args
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("sync")
                    .to_ascii_lowercase();
                if action == "sync_all" {
                    match self.sync_all_live_memory_modules(Some(actor)).await {
                        Ok(mods) => json!({ "ok": true, "synced_count": mods.len() }),
                        Err(e) => json!({ "error": e.to_string() }),
                    }
                } else {
                    let Some(m) = self
                        .store()
                        .get_ai_memory_module(slug.to_string())
                        .await
                        .ok()
                        .flatten()
                    else {
                        return Some(
                            json!({ "error": format!("Memory module '{slug}' not found.") }),
                        );
                    };
                    match action.as_str() {
                        "enable" | "load" => {
                            match self.toggle_ai_memory_module(&m.id, true).await {
                                Ok(u) => {
                                    json!({ "ok": true, "name": u.name, "enabled": u.enabled })
                                }
                                Err(e) => json!({ "error": e.to_string() }),
                            }
                        }
                        "disable" | "eject" => {
                            match self.toggle_ai_memory_module(&m.id, false).await {
                                Ok(u) => {
                                    json!({ "ok": true, "name": u.name, "enabled": u.enabled })
                                }
                                Err(e) => json!({ "error": e.to_string() }),
                            }
                        }
                        _ => match self.sync_memory_module(Some(actor), &m.id).await {
                            Ok(u) => json!({
                                "ok": true,
                                "name": u.name,
                                "token_estimate": u.token_estimate,
                                "synced": true,
                            }),
                            Err(e) => json!({ "error": e.to_string() }),
                        },
                    }
                }
            }

            "send_household_push" => {
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Sentinel")
                    .trim()
                    .chars()
                    .take(80)
                    .collect::<String>();
                let body = args
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(240)
                    .collect::<String>();
                let url = args
                    .get("url")
                    .and_then(Value::as_str)
                    .filter(|s| s.starts_with('/'))
                    .unwrap_or("/")
                    .to_string();

                // High-impact: ALWAYS requires explicit Approve & Run!
                if !explicit_approval || !actor.has_scope(PermissionScope::Admin) {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "send_household_push",
                        "arguments": { "title": title, "body": body, "url": url },
                        "summary": format!("Send household push alert: '{title}' — {body}"),
                    }));
                }

                let sent = self
                    .dispatch_household_push(&PushNotificationPayload {
                        title: title.clone(),
                        body: body.clone(),
                        url,
                        tag: format!("sentinel-ai-{}", Utc::now().timestamp()),
                        badge_increment: 1,
                        image: None,
                        event_type: Some("ai.alert".into()),
                        resource_id: None,
                        actions: Vec::new(),
                    })
                    .await;
                json!({ "ok": true, "delivered_subscriptions": sent, "title": title, "body": body })
            }

            "list_linked_devices" => match self.list_linked_devices(actor, true).await {
                Ok(devs) => json!({
                    "count": devs.len(),
                    "devices": devs.into_iter().map(|d| json!({
                        "device_id": d.id,
                        "name": d.device_name,
                        "platform": d.platform,
                        "online_now": d.online,
                        "current_route": d.current_route,
                        "kiosk_mode": d.kiosk_mode,
                        "is_pwa": d.is_pwa,
                    })).collect::<Vec<_>>(),
                }),
                Err(e) => json!({ "error": e.to_string() }),
            },

            "control_device_display" => {
                let device_q = args
                    .get("device_name")
                    .or_else(|| args.get("device_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let action = args
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("navigate")
                    .trim()
                    .to_ascii_lowercase();
                let path = args.get("path").and_then(Value::as_str).map(str::to_string);
                let enabled = args.get("enabled").and_then(Value::as_bool);

                let devs = self
                    .list_linked_devices(actor, true)
                    .await
                    .unwrap_or_default();
                let Some(target) = devs.into_iter().find(|d| {
                    d.id.eq_ignore_ascii_case(&device_q)
                        || d.device_name.to_ascii_lowercase().contains(&device_q)
                }) else {
                    return Some(json!({
                        "error": "Linked device not found. Call list_linked_devices to inspect exact device names."
                    }));
                };

                // High-impact: ALWAYS requires explicit Approve & Run!
                if !explicit_approval {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "control_device_display",
                        "arguments": {
                            "device_id": target.id,
                            "action": action,
                            "path": path,
                            "enabled": enabled,
                        },
                        "summary": format!("Send '{action}' display command to {}", target.device_name),
                    }));
                }

                match self
                    .send_linked_device_command(
                        actor,
                        &target.id,
                        SendDeviceCommandRequest {
                            action: action.clone(),
                            path,
                            enabled,
                            from_device_name: Some("Sentinel AI".into()),
                        },
                    )
                    .await
                {
                    Ok(rep) => {
                        json!({ "ok": true, "device_name": target.device_name, "response": rep })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "get_recent_activity" => {
                let limit = args
                    .get("limit")
                    .and_then(Value::as_i64)
                    .unwrap_or(15)
                    .clamp(1, 40);
                let resources = self.store().list_resources().await.unwrap_or_default();
                let names: std::collections::HashMap<ResourceId, String> =
                    resources.into_iter().map(|r| (r.id, r.name)).collect();
                let cmds = self
                    .store()
                    .list_command_executions(limit)
                    .await
                    .unwrap_or_default();
                let runs = self
                    .store()
                    .list_automation_runs(10)
                    .await
                    .unwrap_or_default();
                let autos = self.store().list_automations().await.unwrap_or_default();
                let auto_names: std::collections::HashMap<AutomationId, String> =
                    autos.into_iter().map(|a| (a.id, a.name)).collect();

                json!({
                    "recent_commands": cmds.into_iter().map(|c| json!({
                        "command": c.command_name,
                        "device": c.resource_id.and_then(|id| names.get(&id).cloned()).unwrap_or_else(|| "System".into()),
                        "actor": c.actor_label,
                        "status": format!("{:?}", c.status),
                        "time_local": c.created_at.with_timezone(&chrono::Local).format("%b %-d · %-I:%M %p").to_string(),
                    })).collect::<Vec<_>>(),
                    "recent_automation_runs": runs.into_iter().map(|r| json!({
                        "automation": auto_names.get(&r.automation_id).cloned().unwrap_or_else(|| "Automation".into()),
                        "status": format!("{:?}", r.status),
                        "time_local": r.started_at.with_timezone(&chrono::Local).format("%b %-d · %-I:%M %p").to_string(),
                    })).collect::<Vec<_>>(),
                })
            }

            "list_household_members" => {
                let members = self.list_household_members_internal().await;
                let resources = self.store().list_resources().await.unwrap_or_default();
                let res_names: std::collections::HashMap<String, String> = resources
                    .into_iter()
                    .map(|r| (r.id.to_string(), r.name))
                    .collect();
                json!({
                    "count": members.len(),
                    "members": members.into_iter().map(|m| {
                        let assigned_names: Vec<String> = m
                            .assigned_resource_ids
                            .iter()
                            .filter_map(|id| res_names.get(id).cloned())
                            .collect();
                        json!({
                            "id": m.id,
                            "name": m.name,
                            "username": m.username,
                            "member_kind": m.member_kind,
                            "has_account": m.has_account,
                            "avatar_emoji": m.avatar_emoji,
                            "nicknames": m.nicknames,
                            "room_hint": m.room_hint,
                            "assigned_devices": assigned_names,
                        })
                    }).collect::<Vec<_>>(),
                })
            }

            "add_family_member" => {
                let name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let member_kind = args
                    .get("member_kind")
                    .and_then(Value::as_str)
                    .unwrap_or("child")
                    .to_string();
                let nicknames: Vec<String> = args
                    .get("nicknames")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let room_hint = args
                    .get("room_hint")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let avatar_emoji = args
                    .get("avatar_emoji")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                match self
                    .create_household_member(
                        actor,
                        SaveHouseholdMemberRequest {
                            name,
                            member_kind,
                            nicknames,
                            avatar_emoji,
                            room_hint,
                        },
                    )
                    .await
                {
                    Ok(created) => json!({ "ok": true, "member": created }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "assign_device_to_member" => {
                let raw_dev = args
                    .get("device_name")
                    .or_else(|| args.get("device"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let raw_mem = args
                    .get("member_name")
                    .or_else(|| args.get("member"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let unassign = args
                    .get("unassign")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

                let extra_members: Vec<String> = args
                    .get("member_names")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect()
                    })
                    .unwrap_or_default();
                let extra_devices: Vec<String> = args
                    .get("device_names")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect()
                    })
                    .unwrap_or_default();

                let mut side_dev_parts = split_name_list(raw_dev);
                side_dev_parts.extend(extra_devices);
                let mut side_mem_parts = split_name_list(raw_mem);
                side_mem_parts.extend(extra_members);

                if side_dev_parts.is_empty() || side_mem_parts.is_empty() {
                    return Some(json!({
                        "error": "Specify both device_name and member_name (e.g. device_name=\"Nursery\", member_name=\"Freddy\" or member_name=\"Matt and Kelsie\")."
                    }));
                }

                let members = self.list_household_members_internal().await;
                let resources = self.store().list_resources().await.unwrap_or_default();

                let resolve_members = |parts: &[String]| {
                    let mut out = Vec::new();
                    for part in parts {
                        let tokens = crate::ai_memory::split_normalized_words(part);
                        if tokens.is_empty() {
                            continue;
                        }
                        if let Some(m) = members.iter().find(|m| {
                            let mut names = vec![m.name.clone()];
                            if let Some(ref u) = m.username {
                                names.push(u.clone());
                            }
                            names.extend(m.nicknames.clone());
                            names.iter().any(|n| {
                                let words = crate::ai_memory::split_normalized_words(n);
                                tokens.iter().any(|t| {
                                    words
                                        .iter()
                                        .any(|w| crate::ai_memory::word_matches_token(w, t))
                                })
                            })
                        }) && !out
                            .iter()
                            .any(|e: &crate::service::HouseholdMemberSummary| e.id == m.id)
                        {
                            out.push(m.clone());
                        }
                    }
                    out
                };

                let resolve_devices = |parts: &[String]| {
                    const DEV_FILLER: &[&str] = &[
                        "the", "this", "that", "my", "our", "sensor", "sensors", "room", "light",
                        "lights", "lamp", "lamps", "device", "devices", "sound", "machine",
                    ];
                    let mut out: Vec<sentinel_core::Resource> = Vec::new();
                    for part in parts {
                        let lower_p = part.to_ascii_lowercase();
                        let all_tokens = crate::ai_memory::split_normalized_words(&lower_p);
                        let core_tokens: Vec<String> = all_tokens
                            .iter()
                            .filter(|w| !DEV_FILLER.contains(&w.as_str()))
                            .cloned()
                            .collect();
                        let wants_sensor = lower_p.contains("sensor");
                        let wants_hatch =
                            lower_p.contains("hatch") || lower_p.contains("sound machine");
                        let wants_light = lower_p.contains("light") || lower_p.contains("lamp");

                        let candidate_pool: Vec<&sentinel_core::Resource> = resources
                            .iter()
                            .filter(|r| {
                                if wants_sensor {
                                    r.kind == ResourceKind::Sensor
                                } else if wants_hatch {
                                    r.state.get("appliance_type").and_then(Value::as_str)
                                        == Some("sound_machine")
                                        || r.name.to_ascii_lowercase().contains("hatch")
                                } else if wants_light {
                                    matches!(
                                        r.kind,
                                        ResourceKind::Light
                                            | ResourceKind::LightGroup
                                            | ResourceKind::Floodlight
                                    )
                                } else {
                                    true
                                }
                            })
                            .collect();
                        let pool = if candidate_pool.is_empty() {
                            resources.iter().collect::<Vec<_>>()
                        } else {
                            candidate_pool
                        };

                        let found = pool
                            .iter()
                            .find(|r| r.name.eq_ignore_ascii_case(part))
                            .or_else(|| {
                                pool.iter().find(|r| {
                                    let words = crate::ai_memory::split_normalized_words(&r.name);
                                    !core_tokens.is_empty()
                                        && core_tokens.iter().all(|t| {
                                            words
                                                .iter()
                                                .any(|w| crate::ai_memory::word_matches_token(w, t))
                                        })
                                })
                            })
                            .or_else(|| {
                                pool.iter().find(|r| {
                                    let words = crate::ai_memory::split_normalized_words(&r.name);
                                    !core_tokens.is_empty()
                                        && core_tokens.iter().any(|t| {
                                            words
                                                .iter()
                                                .any(|w| crate::ai_memory::word_matches_token(w, t))
                                        })
                                })
                            })
                            .or_else(|| {
                                if core_tokens.is_empty() && pool.len() == 1 {
                                    pool.first()
                                } else {
                                    None
                                }
                            });
                        if let Some(dev) = found
                            && !out.iter().any(|e| e.id == dev.id)
                        {
                            out.push((*dev).clone());
                        }
                    }
                    out
                };

                // Try normal order first (device -> member), then swapped order ("add Freddy to Nursery")!
                let mut matched_members = resolve_members(&side_mem_parts);
                let mut matched_devs = resolve_devices(&side_dev_parts);
                if matched_members.is_empty() || matched_devs.is_empty() {
                    let swap_members = resolve_members(&side_dev_parts);
                    let swap_devs = resolve_devices(&side_mem_parts);
                    if !swap_members.is_empty() && !swap_devs.is_empty() {
                        matched_members = swap_members;
                        matched_devs = swap_devs;
                    }
                }

                if matched_members.is_empty() {
                    let avail_m: Vec<String> = members.iter().map(|m| m.name.clone()).collect();
                    return Some(json!({
                        "error": format!("No household member matched '{raw_mem}'. Available members: {}.", avail_m.join(", "))
                    }));
                }
                if matched_devs.is_empty() {
                    let avail_d: Vec<String> =
                        resources.iter().take(12).map(|r| r.name.clone()).collect();
                    return Some(json!({
                        "error": format!("No device or room matched '{raw_dev}'. Available devices: {}.", avail_d.join(", "))
                    }));
                }

                let mut updated_devices: Vec<String> = Vec::new();
                for dev in &matched_devs {
                    let mut assigned_ids = crate::ai_memory::resource_assigned_user_ids(dev);
                    let aliases = crate::ai_memory::resource_custom_aliases(dev);
                    for m in &matched_members {
                        if unassign {
                            assigned_ids.retain(|id| id != &m.id);
                        } else if !assigned_ids.contains(&m.id) {
                            assigned_ids.push(m.id.clone());
                        }
                    }
                    if let Ok(updated) = self
                        .update_resource_assignment(
                            actor,
                            dev.id,
                            UpdateResourceAssignmentRequest {
                                assigned_user_ids: assigned_ids,
                                custom_aliases: aliases,
                            },
                        )
                        .await
                    {
                        updated_devices.push(updated.name);
                    }
                }

                let member_names: Vec<String> =
                    matched_members.iter().map(|m| m.name.clone()).collect();
                json!({
                    "ok": !updated_devices.is_empty(),
                    "action": if unassign { "unassigned" } else { "assigned" },
                    "device_name": updated_devices.join(", "),
                    "device_names": updated_devices,
                    "member_name": member_names.join(", "),
                    "member_names": member_names,
                })
            }

            "control_hatch" => {
                let query = args
                    .get("query")
                    .or_else(|| args.get("device_name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let action = args
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("on")
                    .trim()
                    .to_ascii_lowercase();

                let resources = self.store().list_resources().await.unwrap_or_default();
                let hatches: Vec<sentinel_core::Resource> = resources
                    .into_iter()
                    .filter(|r| {
                        r.state.get("appliance_type").and_then(Value::as_str)
                            == Some("sound_machine")
                            || r.manufacturer
                                .as_deref()
                                .is_some_and(|m| m.eq_ignore_ascii_case("hatch"))
                            || r.name.to_ascii_lowercase().contains("hatch")
                    })
                    .collect();

                if hatches.is_empty() {
                    return Some(json!({
                        "error": "No Hatch Rest device connected yet. Open Devices → Add → Hatch and sign in with your Hatch account."
                    }));
                }

                // Resolve Hatch deterministically: member ownership first, then device name/alias,
                // then single-device convenience if query didn't name a different person!
                let members = self.list_household_members_internal().await;
                let q_tokens = crate::ai_memory::split_normalized_words(query);
                let matched_member = members.iter().find(|m| {
                    let mut m_words = crate::ai_memory::split_normalized_words(&m.name);
                    for n in &m.nicknames {
                        m_words.extend(crate::ai_memory::split_normalized_words(n));
                    }
                    q_tokens.iter().any(|t| {
                        m_words
                            .iter()
                            .any(|w| crate::ai_memory::word_matches_token(w, t))
                    })
                });

                let target = if let Some(m) = matched_member {
                    hatches
                        .iter()
                        .find(|h| {
                            crate::ai_memory::resource_assigned_user_ids(h)
                                .iter()
                                .any(|id| id == &m.id)
                        })
                        .or_else(|| {
                            let mw = crate::ai_memory::split_normalized_words(&m.name);
                            hatches.iter().find(|h| {
                                let hw = crate::ai_memory::split_normalized_words(&h.name);
                                mw.iter().any(|t| {
                                    hw.iter()
                                        .any(|w| crate::ai_memory::word_matches_token(w, t))
                                })
                            })
                        })
                        .or_else(|| {
                            if hatches.len() == 1 {
                                hatches.first()
                            } else {
                                None
                            }
                        })
                } else {
                    hatches
                        .iter()
                        .find(|h| {
                            let hw = crate::ai_memory::split_normalized_words(&h.name);
                            !q_tokens.is_empty()
                                && q_tokens.iter().any(|t| {
                                    t != "hatch"
                                        && t != "sound"
                                        && t != "machine"
                                        && hw
                                            .iter()
                                            .any(|w| crate::ai_memory::word_matches_token(w, t))
                                })
                        })
                        .or_else(|| {
                            if hatches.len() == 1 {
                                hatches.first()
                            } else {
                                None
                            }
                        })
                };

                let Some(dev) = target else {
                    let names: Vec<String> = hatches.iter().map(|h| h.name.clone()).collect();
                    return Some(json!({
                        "error": format!("Multiple Hatch devices found ({}). Specify which one or assign one to a child profile.", names.join(", "))
                    }));
                };

                let (cmd_name, cmd_input, summary) = match action.as_str() {
                    "on" => (
                        "switch.set_state",
                        json!({ "on": true }),
                        format!("Turned on {}", dev.name),
                    ),
                    "off" | "turn_off" => (
                        "switch.set_state",
                        json!({ "on": false }),
                        format!("Turned off {}", dev.name),
                    ),
                    "set_volume" => {
                        let vol = args
                            .get("volume")
                            .and_then(Value::as_u64)
                            .unwrap_or(40)
                            .min(100);
                        (
                            "appliance.control",
                            json!({ "action": "set_volume", "volume": vol }),
                            format!("Set {} volume to {vol}%", dev.name),
                        )
                    }
                    "set_sound" => {
                        let sound = args
                            .get("sound")
                            .and_then(Value::as_str)
                            .unwrap_or("white_noise");
                        let mut inp = json!({ "action": "set_sound", "sound": sound });
                        if let Some(vol) = args.get("volume").and_then(Value::as_u64)
                            && let Some(m) = inp.as_object_mut()
                        {
                            m.insert("volume".into(), json!(vol.min(100)));
                        }
                        (
                            "appliance.control",
                            inp,
                            format!("Set {} sound to {}", dev.name, sound.replace('_', " ")),
                        )
                    }
                    "play_favorite" => {
                        let fav = args
                            .get("favorite_name")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let mut inp = json!({ "action": "play_favorite", "favorite_name": fav });
                        if let Some(fid) = args.get("favorite_id").and_then(Value::as_i64)
                            && let Some(m) = inp.as_object_mut()
                        {
                            m.insert("favorite_id".into(), json!(fid));
                        }
                        (
                            "appliance.control",
                            inp,
                            format!("Started Hatch favorite on {}", dev.name),
                        )
                    }
                    "set_color" => {
                        let r = args
                            .get("r")
                            .and_then(Value::as_u64)
                            .unwrap_or(255)
                            .min(255);
                        let g = args
                            .get("g")
                            .and_then(Value::as_u64)
                            .unwrap_or(140)
                            .min(255);
                        let b = args.get("b").and_then(Value::as_u64).unwrap_or(60).min(255);
                        let bri = args
                            .get("brightness")
                            .and_then(Value::as_u64)
                            .unwrap_or(35)
                            .min(100);
                        (
                            "appliance.control",
                            json!({ "action": "set_color", "r": r, "g": g, "b": b, "brightness": bri }),
                            format!("Updated {} nightlight ({bri}%)", dev.name),
                        )
                    }
                    "turn_light_off" => (
                        "appliance.control",
                        json!({ "action": "turn_light_off" }),
                        format!("Turned off {} nightlight", dev.name),
                    ),
                    "stop_sound" => (
                        "appliance.control",
                        json!({ "action": "stop_sound" }),
                        format!("Stopped sound on {}", dev.name),
                    ),
                    _ => (
                        "switch.set_state",
                        json!({ "on": true }),
                        format!("Updated {}", dev.name),
                    ),
                };

                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "control_hatch",
                        "arguments": args,
                        "summary": summary,
                    }));
                }

                let req = CommandRequest {
                    resource_id: Some(dev.id),
                    command_name: cmd_name.into(),
                    input: cmd_input,
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(12_000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(exec) => json!({
                        "ok": true,
                        "resource_id": dev.id,
                        "name": dev.name,
                        "action": action,
                        "summary": summary,
                        "state": exec.output,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "get_tv_status" => {
                let room_q = args
                    .get("room")
                    .or_else(|| args.get("room_slug"))
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty());
                match self.list_tv_rooms(actor).await {
                    Ok(mut rooms) => {
                        if let Some(ref q) = room_q {
                            rooms.retain(|r| {
                                r.room_slug.contains(q)
                                    || r.display_name.to_ascii_lowercase().contains(q)
                            });
                        }
                        let profiles = self.ensure_and_list_tv_profiles().await.unwrap_or_default();
                        json!({
                            "ok": true,
                            "rooms": rooms,
                            "available_profiles": profiles.iter().map(|p| json!({
                                "id": p.id,
                                "name": p.name,
                                "action_mode": p.action_mode,
                                "intermission_layout": p.intermission_layout,
                                "enabled": p.enabled,
                            })).collect::<Vec<_>>(),
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "set_tv_profile" => {
                let room = args
                    .get("room")
                    .or_else(|| args.get("room_slug"))
                    .and_then(Value::as_str)
                    .unwrap_or("living-room")
                    .trim();
                let profile = args
                    .get("profile")
                    .or_else(|| args.get("profile_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if profile.is_empty() {
                    return Some(json!({ "error": "profile (name, id, or layout) is required." }));
                }
                if (!allow_auto_mutate && !explicit_approval)
                    || !actor.has_scope(PermissionScope::Control)
                {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "set_tv_profile",
                        "arguments": { "room": room, "profile": profile },
                        "summary": format!("Set TV profile for '{room}' to '{profile}'"),
                    }));
                }
                match self.assign_tv_room_profile(actor, room, profile).await {
                    Ok(saved) => json!({
                        "ok": true,
                        "room_slug": room,
                        "profile": saved,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "control_tv_intermission" => {
                let room = args
                    .get("room")
                    .or_else(|| args.get("room_slug"))
                    .and_then(Value::as_str)
                    .unwrap_or("living-room")
                    .trim();
                let act_raw = args
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("return_to_tv")
                    .trim()
                    .to_ascii_lowercase();
                let minutes = args
                    .get("minutes")
                    .and_then(Value::as_u64)
                    .unwrap_or(120)
                    .clamp(5, 720) as u32;
                let jumps = args
                    .get("jumps")
                    .and_then(Value::as_u64)
                    .unwrap_or(1)
                    .clamp(1, 10) as u32;
                let action = match act_raw.as_str() {
                    "return_to_tv" | "return" => tv_protocol::TvOverrideAction::ReturnToTv,
                    "force_intermission" | "intermission" => {
                        tv_protocol::TvOverrideAction::ForceIntermission
                    }
                    "snooze" => tv_protocol::TvOverrideAction::Snooze { minutes },
                    "clear_snooze" | "unsnooze" | "resume" => {
                        tv_protocol::TvOverrideAction::ClearSnooze
                    }
                    "not_an_ad" | "false_positive" => {
                        tv_protocol::TvOverrideAction::MarkFalsePositive
                    }
                    "auto_skip" | "skip" => tv_protocol::TvOverrideAction::AutoSkipStep { jumps },
                    other => {
                        return Some(json!({
                            "error": format!("Unsupported TV intermission action '{other}'")
                        }));
                    }
                };
                if (!allow_auto_mutate && !explicit_approval)
                    || !actor.has_scope(PermissionScope::Control)
                {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "control_tv_intermission",
                        "arguments": { "room": room, "action": act_raw, "minutes": minutes },
                        "summary": format!("Run '{act_raw}' on TV room '{room}'"),
                    }));
                }
                match self.trigger_tv_override(actor, room, action).await {
                    Ok(res) => json!({ "ok": true, "result": res }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "mark_tv_commercial" => {
                let room = args
                    .get("room")
                    .or_else(|| args.get("room_slug"))
                    .and_then(Value::as_str)
                    .unwrap_or("living-room")
                    .trim();
                let seconds = args
                    .get("seconds")
                    .and_then(Value::as_u64)
                    .unwrap_or(5)
                    .clamp(2, 15) as u32;
                let label = args
                    .get("label")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if (!allow_auto_mutate && !explicit_approval)
                    || !actor.has_scope(PermissionScope::Control)
                {
                    return Some(json!({
                        "pending_approval": true,
                        "tool_name": "mark_tv_commercial",
                        "arguments": { "room": room, "seconds": seconds, "label": label },
                        "summary": format!("Learn last {seconds}s in '{room}' as a shared commercial fingerprint"),
                    }));
                }
                let action =
                    tv_protocol::TvOverrideAction::MarkLastSecondsAsCommercial { seconds, label };
                match self.trigger_tv_override(actor, room, action).await {
                    Ok(res) => json!({ "ok": true, "result": res }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            _ => return None,
        };
        Some(out)
    }
}

/// Tool schema definitions for all 16 extended deterministic household tools.
#[must_use]
pub fn extended_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "control_appliance",
            "description": "Turn on or off a connected smart plug, outlet, air purifier, fan, dehumidifier, or switch.",
            "parameters": {
                "type": "object",
                "required": ["on"],
                "properties": {
                    "query": { "type": "string", "description": "Appliance or plug name (e.g. 'air purifier', 'dehumidifier', 'office plug')" },
                    "resource_id": { "type": "string" },
                    "on": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "get_network_status",
            "description": "Inspect live UniFi Network switches, Wi-Fi access points, PoE wattage, offline network gear, and search connected Wi-Fi/wired clients by name, hostname, IP, or SSID.",
            "parameters": {
                "type": "object",
                "properties": {
                    "client_query": { "type": "string", "description": "Optional client name, phone, TV, IP, or SSID filter" }
                }
            }
        }),
        json!({
            "name": "get_guest_wifi",
            "description": "Check configured Guest Wi-Fi SSID/security and list active Guest Portal passes.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "create_guest_wifi_pass",
            "description": "Generate a time-limited Guest Wi-Fi & Guest Portal pass (always asks homeowner to tap Approve & Run).",
            "parameters": {
                "type": "object",
                "required": ["label"],
                "properties": {
                    "label": { "type": "string", "description": "Guest name or visit label" },
                    "hours": { "type": "integer", "description": "Expiration in hours (default 24)" },
                    "include_binder": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "get_daily_briefing",
            "description": "Generate a comprehensive live Daily Home Briefing covering lights on, thermostats, offline devices, rack PoE, network clients, unread RSS headlines, pending maintenance, and recent camera sightings.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "get_security_posture",
            "description": "Audit overall household security posture, camera health, trust states, and pending access/enrollment requests.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "list_camera_bookmarks",
            "description": "List saved camera timeline bookmarks and playable clip links.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "create_camera_bookmark",
            "description": "Save a permanent camera timeline bookmark at a specific timestamp (or right now).",
            "parameters": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "camera_name": { "type": "string" },
                    "resource_id": { "type": "string" },
                    "timestamp_ms": { "type": "integer" },
                    "title": { "type": "string" },
                    "tag": { "type": "string" },
                    "note": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "log_house_maintenance",
            "description": "Record a completed maintenance entry on a House Operations asset (e.g. 'changed furnace filter', optional cost_dollars) or mark an existing task_id complete.",
            "parameters": {
                "type": "object",
                "properties": {
                    "asset_name": { "type": "string", "description": "Equipment name from House Registry (e.g. 'Furnace', 'Water Heater')" },
                    "task_id": { "type": "string", "description": "Optional maintenance task ID to mark complete" },
                    "work_performed": { "type": "string" },
                    "cost_dollars": { "type": "number" },
                    "provider": { "type": "string" },
                    "notes": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "schedule_timer",
            "description": "Schedule a clean ONE-TIME countdown timer (5 seconds to 24 hours) that executes a safe home action ONCE and stops — never repeats. Runs immediately without an approval prompt and displays a live countdown widget with +5m / Run Now / Cancel. ALWAYS use this (NOT create_automation_recipe) for requests like 'turn off Master lights in 10 minutes', 'dim family room in 15 mins', 'turn off Hatch in 45 minutes', or 'remind me in 5 minutes'.",
            "parameters": {
                "type": "object",
                "properties": {
                    "minutes": { "type": "number", "description": "Countdown duration in minutes (e.g. 10 for a 10-minute timer)." },
                    "duration_seconds": { "type": "integer", "description": "Countdown duration in seconds (5–86400). Optional if 'minutes' is provided." },
                    "label": { "type": "string", "description": "Short human-friendly title shown on the timer card, e.g. 'Master lights off'." },
                    "action_tool": {
                        "type": "string",
                        "enum": ["control_lights", "control_hatch", "control_appliance", "set_thermostat", "activate_unified_scene", "activate_hue_scene", "reminder"],
                        "description": "Safe home tool to execute once when the countdown hits zero (defaults to 'control_lights' when target/query/power/on is given, or 'reminder' if message is given)."
                    },
                    "action_args": {
                        "type": "object",
                        "description": "Arguments passed to action_tool when it fires, e.g. {\"query\": \"Master\", \"on\": false} for control_lights."
                    },
                    "query": { "type": "string", "description": "Shorthand light/room/device target name (e.g. 'Master', 'Bedroom', 'Family Room')." },
                    "on": { "type": "boolean", "description": "Shorthand power state for control_lights (false = turn off, true = turn on)." },
                    "brightness": { "type": "integer", "description": "Optional shorthand brightness 0–100 for control_lights." },
                    "kelvin": { "type": "integer", "description": "Optional shorthand color temperature in Kelvin for control_lights." },
                    "message": { "type": "string", "description": "Reminder message when action_tool is 'reminder'." }
                }
            }
        }),
        json!({
            "name": "list_timers",
            "description": "List active one-time countdown timers (and optionally recently completed/cancelled timers).",
            "parameters": {
                "type": "object",
                "properties": {
                    "include_finished": { "type": "boolean", "description": "Include recently completed/cancelled timers (default false)." }
                }
            }
        }),
        json!({
            "name": "cancel_timer",
            "description": "Cancel an active one-time countdown timer by timer_id or matching label/room query.",
            "parameters": {
                "type": "object",
                "properties": {
                    "timer_id": { "type": "string" },
                    "query": { "type": "string", "description": "Optional label/room match if timer_id is unknown (e.g. 'Master')." }
                }
            }
        }),
        json!({
            "name": "save_routine",
            "description": "Save or update a reusable multi-step household routine (e.g. 'Goodnight', 'Movie Night', 'Morning') combining instant safe home actions and optional delayed one-shot timer steps.",
            "parameters": {
                "type": "object",
                "required": ["name", "steps"],
                "properties": {
                    "name": { "type": "string", "description": "Human-friendly routine name, e.g. 'Goodnight'." },
                    "description": { "type": "string" },
                    "steps": {
                        "type": "array",
                        "description": "Ordered list of safe home steps.",
                        "items": {
                            "type": "object",
                            "required": ["tool"],
                            "properties": {
                                "tool": {
                                    "type": "string",
                                    "enum": ["control_lights", "control_hatch", "control_appliance", "set_thermostat", "activate_unified_scene", "activate_hue_scene", "reminder"]
                                },
                                "arguments": { "type": "object" },
                                "delay_minutes": { "type": "number", "description": "Optional delay in minutes before running this step (0 = immediate)." },
                                "delay_seconds": { "type": "integer" },
                                "label": { "type": "string" }
                            }
                        }
                    }
                }
            }
        }),
        json!({
            "name": "list_routines",
            "description": "List all saved multi-step household routines.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "run_routine",
            "description": "Run a saved multi-step household routine by name, slug, or routine_id (executes immediate steps now and schedules delayed steps as one-shot timers).",
            "parameters": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string", "description": "Routine name, slug, or ID." },
                    "routine_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "delete_routine",
            "description": "Delete a saved multi-step household routine by routine_id or slug.",
            "parameters": {
                "type": "object",
                "required": ["routine_id"],
                "properties": {
                    "routine_id": { "type": "string" },
                    "slug": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "render_chart",
            "description": "Render an interactive Miller-themed line, area, or bar chart directly inside the chat message. Use this whenever the homeowner asks to plot, chart, graph, or visually compare metrics (host CPU/RAM, temperatures, PoE wattage, uptime latencies, or energy trends).",
            "parameters": {
                "type": "object",
                "required": ["title", "labels", "series"],
                "properties": {
                    "title": { "type": "string" },
                    "subtitle": { "type": "string" },
                    "chart_type": { "type": "string", "enum": ["line", "area", "bar"] },
                    "unit": { "type": "string", "description": "Optional unit suffix like '%', '°F', 'W', 'ms', 'Mbps'." },
                    "labels": { "type": "array", "items": { "type": "string" } },
                    "series": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["name", "values"],
                            "properties": {
                                "name": { "type": "string" },
                                "tone": { "type": "string", "enum": ["accent", "info", "ok", "warn", "err"] },
                                "values": { "type": "array", "items": { "type": "number" } }
                            }
                        }
                    }
                }
            }
        }),
        json!({
            "name": "update_task_plan",
            "description": "Publish or update a live step-by-step working plan checklist shown to the homeowner during multi-step Task Mode investigations or audits.",
            "parameters": {
                "type": "object",
                "required": ["title", "steps"],
                "properties": {
                    "title": { "type": "string" },
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["label", "status"],
                            "properties": {
                                "label": { "type": "string" },
                                "status": { "type": "string", "enum": ["pending", "in_progress", "done", "skipped"] }
                            }
                        }
                    }
                }
            }
        }),
        json!({
            "name": "create_automation_recipe",
            "description": "Create a RECURRING scheduled or event-driven Sentinel automation rule (always asks homeowner to tap Approve & Run). NEVER use for one-time timers like 'turn off lights in 10 minutes' — use schedule_timer instead. Valid canonical commands: 'switch.set_state' ({on: bool}), 'light.set_brightness' ({brightness: 0-100}), 'light.set_color_temp' ({color_temp_k: 2000-6500}), 'light.set_color' ({hue, saturation}), 'climate.set_target_temperature'.",
            "parameters": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "schedule_expression": { "type": "string", "description": "Recurring schedule ONLY, e.g. 'daily:23:00' or 'every:3600s'" },
                    "trigger_event_type": { "type": "string", "description": "e.g. 'motion.detected' or 'doorbell.ring'" },
                    "resource_id": { "type": "string" },
                    "resource_name": { "type": "string" },
                    "command_name": { "type": "string", "description": "Canonical command: 'switch.set_state' (for power on/off), 'light.set_brightness', 'light.set_color_temp', 'light.set_color', 'climate.set_target_temperature'." },
                    "command_input": { "type": "object" }
                }
            }
        }),
        json!({
            "name": "dry_run_automation",
            "description": "Simulate an automation rule without firing real devices and show exactly what it would execute.",
            "parameters": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "automation_id": { "type": "string" },
                    "name": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "list_memory_modules",
            "description": "List all Neural Core Memory Modules (brain cartridges), their active/ejected state, triggers, and token sizes.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "toggle_or_sync_memory_module",
            "description": "Seat (enable), eject (disable), or live-sync a Neural Core Memory Module by slug, or sync_all live modules.",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "slug": { "type": "string", "description": "e.g. 'house-binder', 'night-routine', 'energy-homelab'" },
                    "action": { "type": "string", "enum": ["sync", "sync_all", "enable", "disable"] }
                }
            }
        }),
        json!({
            "name": "send_household_push",
            "description": "Send a Web Push notification to household phones/devices (always asks homeowner to tap Approve & Run).",
            "parameters": {
                "type": "object",
                "required": ["title", "body"],
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "url": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "list_linked_devices",
            "description": "List linked household phones, tablets, and desktops currently online in Sentinel and what page/Wall Mode they are viewing.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "control_device_display",
            "description": "Remotely navigate a linked wall tablet/phone to a route (e.g. '/security') or toggle Wall-Tablet StandBy mode (always asks homeowner to tap Approve & Run).",
            "parameters": {
                "type": "object",
                "required": ["device_name", "action"],
                "properties": {
                    "device_name": { "type": "string" },
                    "action": { "type": "string", "enum": ["navigate", "wall_mode", "ping", "reload"] },
                    "path": { "type": "string", "description": "Internal route starting with '/', e.g. '/security'" },
                    "enabled": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "get_recent_activity",
            "description": "Inspect the deterministic audit trail of recent device commands (who toggled what & when) and recent automation runs.",
            "parameters": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "description": "Number of recent commands (default 15)" }
                }
            }
        }),
        json!({
            "name": "list_household_members",
            "description": "List all household members (login accounts AND non-account child/family/pet profiles), their nicknames, room hints, and assigned devices.",
            "parameters": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "add_family_member",
            "description": "Add a non-account family member profile (child, son, daughter, pet, or family member without a login) so devices, lights, and room sensors can be assigned to them.",
            "parameters": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string", "description": "Member name, e.g. 'Freddy'" },
                    "member_kind": { "type": "string", "enum": ["child", "family", "pet", "guest"] },
                    "nicknames": { "type": "array", "items": { "type": "string" } },
                    "room_hint": { "type": "string", "description": "Optional room name, e.g. 'Nursery'" },
                    "avatar_emoji": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "assign_device_to_member",
            "description": "Assign (or unassign) one or multiple lights, room sensors, thermostats, Hatch sound machines, cameras, or rooms to one or multiple household members (accounts or child/family profiles).",
            "parameters": {
                "type": "object",
                "required": ["device_name", "member_name"],
                "properties": {
                    "device_name": { "type": "string", "description": "Device or room name(s), e.g. \"Nursery\", \"Master\", or \"Nursery sensor and Hatch\"" },
                    "member_name": { "type": "string", "description": "Member name(s), e.g. 'Freddy' or 'Matt and Kelsie'" },
                    "device_names": { "type": "array", "items": { "type": "string" } },
                    "member_names": { "type": "array", "items": { "type": "string" } },
                    "unassign": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "control_hatch",
            "description": "Control a connected Hatch Rest / Rest+ / Rest Mini / Restore baby sound machine & nightlight: power on/off, volume %, sound track (white_noise, brown_noise, ocean, rain, thunderstorm, wind, fan, dryer, heartbeat, crickets, birds), Hatch favorites, or sleep nightlight color/brightness.",
            "parameters": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "query": { "type": "string", "description": "Hatch device or child name, e.g. \"Freddy's Hatch\"" },
                    "action": { "type": "string", "enum": ["on", "off", "set_volume", "set_sound", "play_favorite", "set_color", "turn_light_off", "stop_sound"] },
                    "volume": { "type": "integer", "description": "0-100" },
                    "sound": { "type": "string" },
                    "favorite_name": { "type": "string" },
                    "r": { "type": "integer" },
                    "g": { "type": "integer" },
                    "b": { "type": "integer" },
                    "brightness": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "get_tv_status",
            "description": "Inspect Sentinel TV rooms: live commercial detection state, active HDMI input, detected show/game, assigned intermission profile, snooze/movie-night dormant status, and available profiles.",
            "parameters": {
                "type": "object",
                "properties": {
                    "room": { "type": "string", "description": "Optional room slug or display name filter" }
                }
            }
        }),
        json!({
            "name": "set_tv_profile",
            "description": "Assign a Sentinel TV show/intermission profile (e.g. PGA Tour Leaderboard, Sports Gamecast, Calm Ambient House, or Bypass) to a room.",
            "parameters": {
                "type": "object",
                "required": ["room", "profile"],
                "properties": {
                    "room": { "type": "string", "description": "Room slug (e.g. 'living-room')" },
                    "profile": { "type": "string", "description": "Profile ID, name, or intermission layout" }
                }
            }
        }),
        json!({
            "name": "control_tv_intermission",
            "description": "Send an immediate TV intermission override: return_to_tv, force_intermission, snooze (movie night), clear_snooze, false_positive (Not an Ad), or auto_skip (+15s BLE HID jump).",
            "parameters": {
                "type": "object",
                "required": ["room", "action"],
                "properties": {
                    "room": { "type": "string", "description": "Room slug" },
                    "action": {
                        "type": "string",
                        "enum": ["return_to_tv", "force_intermission", "snooze", "clear_snooze", "false_positive", "auto_skip"]
                    },
                    "minutes": { "type": "integer", "description": "Snooze duration in minutes (default 120)" },
                    "jumps": { "type": "integer", "description": "Number of +15s skip pulses for auto_skip (default 1)" }
                }
            }
        }),
        json!({
            "name": "mark_tv_commercial",
            "description": "Retroactively fingerprint the last N seconds (default 5s) of audio in a TV room as a commercial and sync it across every TV in the house.",
            "parameters": {
                "type": "object",
                "required": ["room"],
                "properties": {
                    "room": { "type": "string", "description": "Room slug" },
                    "seconds": { "type": "integer", "description": "Trailing seconds from the 15s PCM ring buffer (2-15, default 5)" },
                    "label": { "type": "string", "description": "Optional human-readable label for the commercial" }
                }
            }
        }),
    ]
}

fn split_name_list(raw: &str) -> Vec<String> {
    if raw.trim().is_empty() {
        return Vec::new();
    }
    let normalized = raw.replace(" & ", ",").replace(" and ", ",");
    normalized
        .split(',')
        .map(|s| {
            s.trim()
                .trim_matches(['"', '\'', '“', '”'])
                .trim()
                .to_string()
        })
        .filter(|s| s.len() >= 2)
        .collect()
}

fn escape_wifi_qr(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace(':', "\\:")
        .replace('"', "\\\"")
}
