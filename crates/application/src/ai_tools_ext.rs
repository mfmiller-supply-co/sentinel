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
use crate::service::AppService;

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
                let mut all_clients: Vec<Value> = Vec::new();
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
                        .get("poe_watts")
                        .or_else(|| r.state.get("total_poe_watts"))
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    total_poe_w += poe;
                    if let Some(arr) = r.state.get("active_clients").and_then(Value::as_array) {
                        for c in arr {
                            all_clients.push(c.clone());
                        }
                    }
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

                let total_clients = all_clients.len();
                let guest_clients = all_clients
                    .iter()
                    .filter(|c| c.get("is_guest").and_then(Value::as_bool) == Some(true))
                    .count();
                let wired_clients = all_clients
                    .iter()
                    .filter(|c| c.get("is_wired").and_then(Value::as_bool) == Some(true))
                    .count();

                let matched_clients: Vec<Value> = if let Some(ref q) = client_query {
                    all_clients
                        .into_iter()
                        .filter(|c| {
                            let hay = format!(
                                "{} {} {} {}",
                                c.get("name").and_then(Value::as_str).unwrap_or(""),
                                c.get("hostname").and_then(Value::as_str).unwrap_or(""),
                                c.get("ip").and_then(Value::as_str).unwrap_or(""),
                                c.get("essid").and_then(Value::as_str).unwrap_or(""),
                            )
                            .to_ascii_lowercase();
                            q.split_whitespace()
                                .any(|tok| tok.len() >= 2 && hay.contains(tok))
                        })
                        .take(15)
                        .collect()
                } else {
                    all_clients.into_iter().take(12).collect()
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
                let wifi_pref = self
                    .store()
                    .get_preference("guest_wifi")
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| json!({}));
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
                json!({
                    "ssid": wifi_pref.get("ssid").and_then(Value::as_str).unwrap_or("Not configured"),
                    "has_password": wifi_pref.get("password").and_then(Value::as_str).is_some_and(|s| !s.is_empty()),
                    "security": wifi_pref.get("security").and_then(Value::as_str).unwrap_or("WPA"),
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
                        .get("poe_watts")
                        .or_else(|| r.state.get("total_poe_watts"))
                        .and_then(Value::as_f64)
                    {
                        total_poe += w;
                    }
                    if let Some(arr) = r.state.get("active_clients").and_then(Value::as_array) {
                        total_clients = total_clients.max(arr.len());
                    }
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
                let command_name = args
                    .get("command_name")
                    .and_then(Value::as_str)
                    .unwrap_or("switch.set_state")
                    .trim()
                    .to_string();
                let target_rid = self.resolve_resource_arg(args, None).await;
                let cmd_input = args
                    .get("command_input")
                    .cloned()
                    .unwrap_or_else(|| json!({ "on": false }));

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
            "name": "create_automation_recipe",
            "description": "Create a new scheduled or event-driven Sentinel automation rule (always asks homeowner to tap Approve & Run).",
            "parameters": {
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "schedule_expression": { "type": "string", "description": "e.g. 'daily:23:00' or 'every:3600s'" },
                    "trigger_event_type": { "type": "string", "description": "e.g. 'motion.detected' or 'doorbell.ring'" },
                    "resource_id": { "type": "string" },
                    "resource_name": { "type": "string" },
                    "command_name": { "type": "string", "description": "e.g. 'switch.set_state'" },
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
    ]
}
