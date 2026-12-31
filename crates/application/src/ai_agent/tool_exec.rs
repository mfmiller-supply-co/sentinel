use std::collections::HashMap;

use chrono::{Datelike, Utc};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::task::JoinSet;

use sentinel_core::{
    ActorContext, CommandRequest, CorrelationId, PermissionScope, Resource, ResourceHealth,
    ResourceId, ResourceKind,
};
use sentinel_storage::UpsertAiMemory;

use crate::AppService;
use crate::ai_memory::AgentStreamEvent;

use super::{emit_stream, human_tool_label};

impl AppService {
    // ── Deterministic 42-Tool Execution Engine ───────────────────────────────

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn execute_agent_tool(
        &self,
        actor: &ActorContext,
        ai_provider: &str,
        name: &str,
        args: &Value,
        allow_auto_mutate: bool,
        explicit_approval: bool,
        original_user_text: Option<&str>,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> Value {
        // Deterministic Layer-7 AI Firewall Policy Gate (runs for all providers: local, Ollama, OpenAI, Claude, Gemini)
        if !explicit_approval {
            let risk_tier = match crate::ai_guardrails::classify_tool(name) {
                Some(crate::ai_guardrails::ToolRiskClass::ReadOnly) => "read_only",
                Some(crate::ai_guardrails::ToolRiskClass::SafeReversibleMutation) => {
                    "safe_reversible_mutation"
                }
                Some(crate::ai_guardrails::ToolRiskClass::GuardedHighImpact) | None => {
                    "guarded_high_impact"
                }
            };
            let inferred_kind = crate::policy_engine::infer_resource_kind_for_ai_tool(name);
            let pol_dec = self
                .evaluate_ai_tool_policy(actor, ai_provider, name, risk_tier, inferred_kind)
                .await;
            if pol_dec.requires_approval {
                let summary = format!(
                    "{}: {}",
                    pol_dec
                        .matched_policy_name
                        .as_deref()
                        .unwrap_or("Firewall Policy"),
                    human_tool_label(name)
                );
                let approval = self
                    .create_action_approval_and_push(
                        actor,
                        ai_provider,
                        name,
                        args.clone(),
                        summary.clone(),
                        pol_dec.matched_policy_id.clone(),
                        pol_dec.matched_policy_name.clone(),
                    )
                    .await
                    .ok();
                return json!({
                    "pending_approval": true,
                    "approval_id": approval.as_ref().map(|a| a.id.clone()),
                    "push_delivered": approval.as_ref().map_or(0, |a| a.push_delivered),
                    "tool_name": name,
                    "arguments": args,
                    "policy_id": pol_dec.matched_policy_id,
                    "policy_name": pol_dec.matched_policy_name,
                    "summary": summary,
                });
            }
            if !pol_dec.allowed {
                return json!({
                    "error": format!("Firewall policy blocked '{}': {}", name, pol_dec.reason),
                    "guardrail_blocked": true,
                    "policy_id": pol_dec.matched_policy_id,
                    "policy_name": pol_dec.matched_policy_name,
                });
            }
        }

        match name {
            "get_home_overview" => {
                let resources = self.store().list_resources().await.unwrap_or_default();
                let offline: Vec<String> = resources
                    .iter()
                    .filter(|r| {
                        r.health == ResourceHealth::Unreachable
                            || r.state.get("reachable").and_then(Value::as_bool) == Some(false)
                    })
                    .map(|r| r.name.clone())
                    .collect();
                let lights_on: Vec<String> = resources
                    .iter()
                    .filter(|r| {
                        r.kind == ResourceKind::Light
                            && r.state.get("on").and_then(Value::as_bool) == Some(true)
                    })
                    .map(|r| r.name.clone())
                    .collect();
                let rooms: Vec<String> = resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::LightGroup)
                    .map(|r| r.name.clone())
                    .collect();
                let camera_count = resources
                    .iter()
                    .filter(|r| matches!(r.kind, ResourceKind::Camera | ResourceKind::Doorbell))
                    .count();
                let therm_temps: Vec<Value> = resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::Thermostat)
                    .map(|r| {
                        json!({
                            "name": r.name,
                            "temp_f": r.state.get("current_temp_f"),
                            "mode": r.state.get("hvac_mode"),
                        })
                    })
                    .collect();
                json!({
                    "total_resources": resources.len(),
                    "offline_count": offline.len(),
                    "offline_devices": offline,
                    "camera_count": camera_count,
                    "lights_on": lights_on.len(),
                    "lit_light_names": lights_on,
                    "light_rooms": rooms,
                    "thermostats": therm_temps,
                })
            }
            "list_devices" => {
                let kind_filter = args
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(|s| s.to_ascii_lowercase());
                let q = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(|s| s.to_ascii_lowercase());
                let resources = self.store().list_resources().await.unwrap_or_default();
                let members = self.list_household_members_internal().await;
                let member_map: std::collections::HashMap<String, String> =
                    members.into_iter().map(|m| (m.id, m.name)).collect();
                let items: Vec<Value> = resources
                    .into_iter()
                    .filter(|r| {
                        let k = serde_json::to_value(r.kind)
                            .ok()
                            .and_then(|v| v.as_str().map(str::to_string))
                            .unwrap_or_default();
                        let ok_kind = kind_filter.as_deref().is_none_or(|kf| match kf {
                            "camera" | "cameras" => k.contains("camera") || k.contains("doorbell"),
                            "plug" | "plugs" | "outlet" | "outlets" => {
                                k.contains("outlet") || k.contains("switch")
                            }
                            "hatch" => {
                                r.state.get("appliance_type").and_then(Value::as_str)
                                    == Some("sound_machine")
                                    || r.name.to_ascii_lowercase().contains("hatch")
                            }
                            _ => k.contains(kf),
                        });
                        let ok_q = q
                            .as_deref()
                            .is_none_or(|qs| r.name.to_ascii_lowercase().contains(qs));
                        ok_kind && ok_q
                    })
                    .take(50)
                    .map(|r| {
                        let assigned_to: Vec<String> =
                            crate::ai_memory::resource_assigned_user_ids(&r)
                                .into_iter()
                                .filter_map(|uid| member_map.get(&uid).cloned())
                                .collect();
                        let aliases = crate::ai_memory::resource_custom_aliases(&r);
                        json!({
                            "id": r.id,
                            "name": r.name,
                            "kind": r.kind,
                            "health": r.health,
                            "on": r.state.get("on"),
                            "brightness": r.state.get("brightness"),
                            "color_temp_k": r.state.get("color_temp_k"),
                            "current_temp_f": r.state.get("current_temp_f"),
                            "occupied": r.state.get("occupied"),
                            "appliance_type": r.state.get("appliance_type"),
                            "sound": r.state.get("sound"),
                            "volume": r.state.get("volume"),
                            "assigned_to": assigned_to,
                            "custom_aliases": aliases,
                            "scenes": r.metadata.get("scenes"),
                        })
                    })
                    .collect();
                json!({
                    "kind_filter": kind_filter,
                    "count": items.len(),
                    "devices": items,
                })
            }
            "get_light_status" => {
                let q = args
                    .get("query")
                    .or_else(|| args.get("room"))
                    .or_else(|| args.get("resource_name"))
                    .and_then(Value::as_str);
                let selection = self.resolve_light_targets(actor, q, &[]).await;
                if selection.targets.is_empty() {
                    return json!({ "error": selection.reason });
                }
                let lights_json: Vec<Value> = selection
                    .targets
                    .iter()
                    .map(|r| {
                        let is_on = r.state.get("on").and_then(Value::as_bool).unwrap_or(false);
                        let brightness = r
                            .state
                            .get("brightness_pct")
                            .or_else(|| r.state.get("brightness"))
                            .and_then(Value::as_f64)
                            .map(|v| v.round() as u64);
                        let kelvin = r
                            .state
                            .get("color_temp_k")
                            .or_else(|| r.state.get("kelvin"))
                            .and_then(Value::as_u64);
                        json!({
                            "id": r.id,
                            "name": r.name,
                            "kind": format!("{:?}", r.kind),
                            "on": is_on,
                            "brightness": brightness,
                            "kelvin": kelvin,
                        })
                    })
                    .collect();
                let on_count = lights_json
                    .iter()
                    .filter(|l| l.get("on").and_then(Value::as_bool) == Some(true))
                    .count();
                json!({
                    "ok": true,
                    "resolution_reason": selection.reason,
                    "on_count": on_count,
                    "total_count": lights_json.len(),
                    "lights": lights_json,
                })
            }
            "control_lights" | "control_light" => {
                let mut explicit_ids: Vec<ResourceId> = Vec::new();
                if let Some(raw) = args.get("resource_id").and_then(Value::as_str)
                    && let Ok(rid) = raw.parse::<ResourceId>()
                {
                    explicit_ids.push(rid);
                }
                if let Some(arr) = args.get("resource_ids").and_then(Value::as_array) {
                    for v in arr {
                        if let Some(s) = v.as_str()
                            && let Ok(rid) = s.parse::<ResourceId>()
                        {
                            explicit_ids.push(rid);
                        }
                    }
                }
                let q = args
                    .get("query")
                    .or_else(|| args.get("room"))
                    .or_else(|| args.get("resource_name"))
                    .and_then(Value::as_str);

                let mut selection = self.resolve_light_targets(actor, q, &explicit_ids).await;
                if selection.targets.is_empty() {
                    return json!({
                        "error": selection.reason,
                    });
                }

                // Deterministic Exterior-Light Guardrail: never toggle porch/driveway/exterior lights
                // unless the homeowner's ORIGINAL message explicitly named them or they tapped Approve & Run.
                let user_named_exterior = explicit_approval
                    || original_user_text
                        .is_some_and(crate::ai_guardrails::user_explicitly_named_exterior);
                if !user_named_exterior {
                    let interior_only: Vec<_> = selection
                        .targets
                        .iter()
                        .filter(|t| !crate::ai_memory::is_exterior_light_name(&t.name))
                        .cloned()
                        .collect();
                    if !interior_only.is_empty() {
                        selection.targets = interior_only;
                    } else {
                        let ext_names: Vec<String> =
                            selection.targets.iter().map(|t| t.name.clone()).collect();
                        return json!({
                            "pending_approval": true,
                            "tool_name": "control_lights",
                            "arguments": {
                                "resource_ids": selection.targets.iter().map(|t| t.id).collect::<Vec<_>>(),
                                "on": args.get("on"),
                                "brightness": args.get("brightness"),
                                "kelvin": args.get("kelvin"),
                            },
                            "summary": format!(
                                "Exterior-light guardrail: confirm changing {}",
                                ext_names.join(", ")
                            ),
                        });
                    }
                }

                let target_names: Vec<String> =
                    selection.targets.iter().map(|t| t.name.clone()).collect();

                let (cmd, input, action_label) = if let (Some(hue), Some(sat)) = (
                    args.get("hue").and_then(Value::as_f64),
                    args.get("saturation").and_then(Value::as_f64),
                ) {
                    let mut obj = json!({
                        "hue": hue.clamp(0.0, 360.0),
                        "saturation": sat.clamp(0.0, 100.0),
                    });
                    if let Some(b) = args.get("brightness").and_then(Value::as_u64) {
                        obj["brightness"] = json!(b.clamp(0, 100));
                    }
                    ("light.set_color", obj, "Updated color on".to_string())
                } else if let Some(k) = args.get("kelvin").and_then(Value::as_u64) {
                    let k_clamped = k.clamp(2000, 6500);
                    let mut obj = json!({ "color_temp_k": k_clamped });
                    if let Some(b) = args.get("brightness").and_then(Value::as_u64) {
                        obj["brightness"] = json!(b.clamp(0, 100));
                    }
                    ("light.set_color_temp", obj, format!("Set {k_clamped}K on"))
                } else if let Some(b) = args.get("brightness").and_then(Value::as_u64) {
                    let b_clamped = b.clamp(0, 100);
                    (
                        "light.set_brightness",
                        json!({ "brightness": b_clamped }),
                        format!("Set {b_clamped}% brightness on"),
                    )
                } else {
                    let on = args.get("on").and_then(Value::as_bool).unwrap_or(true);
                    (
                        "switch.set_state",
                        json!({ "on": on }),
                        if on {
                            "Turned on".to_string()
                        } else {
                            "Turned off".to_string()
                        },
                    )
                };

                let mass_blast_radius = !explicit_approval
                    && selection.targets.len()
                        > crate::ai_guardrails::MASS_LIGHT_APPROVAL_THRESHOLD;
                if mass_blast_radius
                    || (!allow_auto_mutate && !explicit_approval)
                    || !actor.has_scope(PermissionScope::Control)
                {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "control_lights",
                        "arguments": {
                            "resource_ids": selection.targets.iter().map(|t| t.id).collect::<Vec<_>>(),
                            "on": args.get("on"),
                            "brightness": args.get("brightness"),
                            "kelvin": args.get("kelvin"),
                            "hue": args.get("hue"),
                            "saturation": args.get("saturation"),
                        },
                        "summary": if mass_blast_radius {
                            format!(
                                "Mass lighting guardrail ({} targets): {action_label} {}",
                                selection.targets.len(),
                                target_names.join(", ")
                            )
                        } else {
                            format!("{action_label} {}", target_names.join(", "))
                        },
                        "resolution_reason": selection.reason,
                    });
                }

                // Execute across all matched Hue rooms & LIFX bulbs concurrently!
                let target_details: Vec<Value> = selection
                    .targets
                    .iter()
                    .map(|t| json!({ "id": t.id, "name": t.name }))
                    .collect();
                let mut join = JoinSet::new();
                for target in selection.targets {
                    let app = self.clone();
                    let act = actor.clone();
                    let cmd_s = cmd.to_string();
                    let inp = input.clone();
                    let tname = target.name.clone();
                    join.spawn(async move {
                        let req = CommandRequest {
                            resource_id: Some(target.id),
                            command_name: cmd_s,
                            input: inp,
                            idempotency_key: None,
                            correlation_id: CorrelationId::new(),
                            deadline_ms: Some(5000),
                            confirmation_token: None,
                        };
                        match app.execute_command(&act, req).await {
                            Ok(_) => Ok(tname),
                            Err(e) => Err(format!("{tname}: {e}")),
                        }
                    });
                }
                let mut ok_names = Vec::new();
                let mut errs = Vec::new();
                while let Some(res) = join.join_next().await {
                    match res {
                        Ok(Ok(n)) => ok_names.push(n),
                        Ok(Err(e)) => errs.push(e),
                        Err(je) => errs.push(je.to_string()),
                    }
                }
                json!({
                    "ok": errs.is_empty() || !ok_names.is_empty(),
                    "action": action_label,
                    "on": args.get("on").and_then(Value::as_bool),
                    "brightness": args.get("brightness").and_then(Value::as_u64),
                    "kelvin": args.get("kelvin").and_then(Value::as_u64),
                    "targets": if ok_names.is_empty() { target_names } else { ok_names },
                    "target_details": target_details,
                    "errors": errs,
                    "resolution_reason": selection.reason,
                    "used_learned_habit": selection.used_learned_habit,
                })
            }
            "activate_hue_scene" => {
                let room_q = args
                    .get("room")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let scene_q = args
                    .get("scene_name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let resources = self.store().list_resources().await.unwrap_or_default();
                let mut found: Option<(ResourceId, String, String, String)> = None;
                for r in resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::LightGroup)
                {
                    if !room_q.is_empty() && !r.name.to_ascii_lowercase().contains(&room_q) {
                        continue;
                    }
                    if let Some(arr) = r.metadata.get("scenes").and_then(Value::as_array) {
                        for sc in arr {
                            let sname = sc.get("name").and_then(Value::as_str).unwrap_or("");
                            let sid = sc.get("id").and_then(Value::as_str).unwrap_or("");
                            if !sid.is_empty()
                                && !scene_q.is_empty()
                                && sname.to_ascii_lowercase().contains(&scene_q)
                            {
                                found = Some((
                                    r.id,
                                    r.name.clone(),
                                    sid.to_string(),
                                    sname.to_string(),
                                ));
                                break;
                            }
                        }
                    }
                    if found.is_some() {
                        break;
                    }
                }
                let Some((rid, rname, sid, sname)) = found else {
                    return json!({ "error": "Matching Hue scene not found. Call list_devices(kind='light_group') to inspect available room scenes." });
                };
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "activate_hue_scene",
                        "arguments": args,
                        "summary": format!("Activate Hue scene '{sname}' in {rname}"),
                    });
                }
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: "scene.activate".into(),
                    input: json!({ "scene_id": sid }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(5000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({ "ok": true, "room": rname, "scene": sname }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "list_unified_scenes" => {
                let scenes = self.list_unified_scenes().await.unwrap_or_default();
                let adaptive = self.get_adaptive_lighting_status().await.ok();
                json!({
                    "scenes": scenes.iter().map(|s| json!({
                        "id": s.id,
                        "name": s.name,
                        "description": s.description,
                        "action_count": s.actions.len(),
                    })).collect::<Vec<_>>(),
                    "adaptive_lighting": adaptive.map(|a| json!({
                        "enabled": a.config.enabled,
                        "phase": a.current.phase,
                        "kelvin": a.current.kelvin,
                        "brightness": a.current.brightness,
                    })),
                })
            }
            "activate_unified_scene" => {
                let scene_ref = args
                    .get("scene_id")
                    .or_else(|| args.get("scene_name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if scene_ref.is_empty() {
                    return json!({ "error": "scene_id or scene_name is required" });
                }
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "activate_unified_scene",
                        "arguments": args,
                        "summary": format!("Activate unified scene '{scene_ref}'"),
                    });
                }
                match self.activate_unified_scene(actor, scene_ref).await {
                    Ok(rep) => json!(rep),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "create_unified_scene" => {
                let name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let description = args
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let icon = args
                    .get("icon")
                    .and_then(Value::as_str)
                    .unwrap_or("sparkles")
                    .to_string();
                let color = args
                    .get("color")
                    .and_then(Value::as_str)
                    .unwrap_or("#f59e0b")
                    .to_string();
                let raw_actions = args
                    .get("actions")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut actions = Vec::new();
                for a in raw_actions {
                    if let (Some(rid_s), Some(cmd)) = (
                        a.get("resource_id").and_then(Value::as_str),
                        a.get("command_name").and_then(Value::as_str),
                    ) && let Ok(rid) = rid_s.parse::<ResourceId>()
                    {
                        actions.push(crate::UnifiedSceneAction {
                            resource_id: rid,
                            command_name: cmd.to_string(),
                            input: a.get("input").cloned().unwrap_or_else(|| json!({})),
                            label: a.get("label").and_then(Value::as_str).map(str::to_string),
                        });
                    }
                }
                if name.is_empty() || actions.is_empty() {
                    return json!({ "error": "name and at least one valid action {resource_id, command_name, input} are required." });
                }
                if !explicit_approval || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "create_unified_scene",
                        "arguments": args,
                        "summary": format!("Create unified scene '{name}' ({} actions)", actions.len()),
                    });
                }
                match self
                    .upsert_unified_scene(
                        actor,
                        crate::UnifiedScene {
                            id: String::new(),
                            name,
                            description,
                            icon,
                            color,
                            actions,
                        },
                    )
                    .await
                {
                    Ok(saved) => json!({ "ok": true, "scene": saved }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "set_adaptive_lighting" => {
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "set_adaptive_lighting",
                        "arguments": args,
                        "summary": "Update circadian adaptive lighting",
                    });
                }
                if args
                    .get("apply_now")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    let rep = self.run_adaptive_lighting_pass(true).await;
                    return json!({ "ok": true, "report": rep });
                }
                let mut cfg = self.load_adaptive_lighting_config().await;
                if let Some(en) = args.get("enabled").and_then(Value::as_bool) {
                    cfg.enabled = en;
                }
                match self.save_adaptive_lighting_config(actor, cfg).await {
                    Ok(st) => {
                        json!({ "ok": true, "status": st.current, "enabled": st.config.enabled })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "search_camera_events" => {
                let requested_hours = args
                    .get("hours")
                    .and_then(Value::as_i64)
                    .unwrap_or(24)
                    .clamp(1, 168);
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let q_lower = query.as_deref().unwrap_or("").to_ascii_lowercase();

                let resources = self.store().list_resources().await.unwrap_or_default();
                let cameras: Vec<sentinel_core::Resource> = resources
                    .iter()
                    .filter(|r| matches!(r.kind, ResourceKind::Camera | ResourceKind::Doorbell))
                    .cloned()
                    .collect();
                let name_map: HashMap<ResourceId, String> =
                    resources.into_iter().map(|r| (r.id, r.name)).collect();

                // Match specific cameras mentioned by name (e.g. "front door", "driveway", "chuck", "bullet")
                let matched_cams: Vec<sentinel_core::Resource> = if q_lower.is_empty() {
                    cameras.clone()
                } else {
                    let specific: Vec<sentinel_core::Resource> = cameras
                        .iter()
                        .filter(|c| {
                            let cname = c.name.to_ascii_lowercase();
                            if q_lower.contains(&cname) {
                                return true;
                            }
                            cname
                                .split(|ch: char| !ch.is_ascii_alphanumeric())
                                .filter(|tok| {
                                    tok.len() >= 4
                                        && !matches!(*tok, "doorbell" | "camera" | "cam" | "door")
                                })
                                .any(|tok| q_lower.contains(tok))
                        })
                        .cloned()
                        .collect();
                    if specific.is_empty() {
                        cameras.clone()
                    } else {
                        specific
                    }
                };

                // Optional specific detection filter (only when the user explicitly asked for person/vehicle/package/animal/ring)
                let detect_filter: Option<&'static str> = if q_lower.contains("person")
                    || q_lower.contains("people")
                    || q_lower.contains("someone")
                    || q_lower.contains("who ")
                {
                    Some("person")
                } else if q_lower.contains("vehicle")
                    || q_lower.contains("car ")
                    || q_lower.ends_with(" car")
                    || q_lower.contains("truck")
                {
                    Some("vehicle")
                } else if q_lower.contains("package") || q_lower.contains("delivery") {
                    Some("package")
                } else if q_lower.contains("animal")
                    || q_lower.contains("dog")
                    || q_lower.contains("cat")
                    || q_lower.contains("deer")
                {
                    Some("animal")
                } else if q_lower.contains("ring") || q_lower.contains("rang") {
                    Some("ring")
                } else {
                    None
                };

                // Load recent AI captions to enrich matching events
                let captions = self
                    .store()
                    .list_camera_event_captions(
                        None,
                        Some((Utc::now() - chrono::Duration::hours(168)).timestamp_millis()),
                        None,
                        60,
                    )
                    .await
                    .unwrap_or_default();

                // Query live Protect NVR timelines concurrently across target cameras; auto-widen 24h -> 72h if empty
                let now_ms = Utc::now().timestamp_millis();
                let mut effective_hours = requested_hours;
                let mut collected: Vec<Value> = Vec::new();

                for try_hours in [requested_hours, requested_hours.max(72)] {
                    effective_hours = try_hours;
                    let start_ms = now_ms - try_hours * 3_600_000;
                    let mut join = JoinSet::new();
                    for cam in &matched_cams {
                        let app = self.clone();
                        let act = actor.clone();
                        let cid = cam.id;
                        let cname = cam.name.clone();
                        join.spawn(async move {
                            let evs = app
                                .list_camera_timeline(&act, cid, start_ms, now_ms)
                                .await
                                .unwrap_or_default();
                            (cid, cname, evs)
                        });
                    }
                    let mut raw_timeline: Vec<(
                        ResourceId,
                        String,
                        sentinel_integrations::CameraTimelineEvent,
                    )> = Vec::new();
                    while let Some(res) = join.join_next().await {
                        if let Ok((cid, cname, evs)) = res {
                            for ev in evs {
                                raw_timeline.push((cid, cname.clone(), ev));
                            }
                        }
                    }
                    // Sort newest first
                    raw_timeline.sort_by_key(|(_, _, ev)| std::cmp::Reverse(ev.start_ms));

                    let mut items = Vec::new();
                    for (cid, cname, ev) in raw_timeline {
                        if let Some(df) = detect_filter {
                            let matched_df = ev
                                .smart_detect_types
                                .iter()
                                .any(|t| t.eq_ignore_ascii_case(df))
                                || ev.event_type.to_ascii_lowercase().contains(df);
                            if !matched_df {
                                continue;
                            }
                        }
                        let label = if ev.event_type.eq_ignore_ascii_case("ring") {
                            "Doorbell Ring".to_string()
                        } else if !ev.smart_detect_types.is_empty() {
                            ev.smart_detect_types
                                .iter()
                                .map(|s| {
                                    let mut ch = s.chars();
                                    match ch.next() {
                                        Some(first) => {
                                            format!("{}{}", first.to_ascii_uppercase(), ch.as_str())
                                        }
                                        None => "Motion".to_string(),
                                    }
                                })
                                .collect::<Vec<_>>()
                                .join(" · ")
                        } else {
                            "Motion".to_string()
                        };
                        let clip_start = (ev.start_ms - 2_000).max(0);
                        let raw_end = ev.end_ms.unwrap_or(ev.start_ms + 15_000);
                        let clip_end = raw_end.min(ev.start_ms + 35_000).max(ev.start_ms + 10_000);
                        let duration_secs = (raw_end - ev.start_ms).max(1_000) / 1_000;
                        let thumbnail_url = if ev.has_thumbnail && !ev.id.is_empty() {
                            format!("/api/v1/resources/{cid}/events/{}/thumbnail", ev.id)
                        } else {
                            format!("/api/v1/resources/{cid}/snapshot-at?ts={}", ev.start_ms)
                        };
                        let clip_url = format!(
                            "/api/v1/resources/{cid}/clip?start={clip_start}&end={clip_end}"
                        );
                        let matched_caption = captions
                            .iter()
                            .find(|c| {
                                c.resource_id == cid
                                    && (c.timestamp_ms - ev.start_ms).abs() <= 120_000
                            })
                            .map(|c| c.caption.clone());
                        let time_local = chrono::DateTime::from_timestamp_millis(ev.start_ms)
                            .map(|dt| {
                                let local = dt.with_timezone(&chrono::Local);
                                let today = chrono::Local::now().date_naive();
                                if local.date_naive() == today {
                                    local.format("%-I:%M %p").to_string()
                                } else if local.date_naive() == today - chrono::Duration::days(1) {
                                    local.format("Yesterday %-I:%M %p").to_string()
                                } else {
                                    local.format("%b %-d · %-I:%M %p").to_string()
                                }
                            })
                            .unwrap_or_default();

                        items.push(json!({
                            "event_id": ev.id,
                            "resource_id": cid,
                            "camera_name": cname,
                            "event_type": ev.event_type,
                            "smart_detect_types": ev.smart_detect_types,
                            "label": label,
                            "timestamp_ms": ev.start_ms,
                            "end_ms": ev.end_ms,
                            "duration_secs": duration_secs,
                            "time_local": time_local,
                            "thumbnail_url": thumbnail_url,
                            "clip_url": clip_url,
                            "caption": matched_caption,
                        }));
                        if items.len() >= 10 {
                            break;
                        }
                    }

                    if !items.is_empty() || try_hours >= 72 {
                        collected = items;
                        break;
                    }
                }

                // Fallback to per-camera domain_events if Protect NVR returned nothing
                if collected.is_empty() {
                    let cutoff = Utc::now() - chrono::Duration::hours(effective_hours);
                    let mut fallback_events = Vec::new();
                    for cam in &matched_cams {
                        if let Ok(evs) = self.store().list_events(Some(cam.id), None, 25).await {
                            for e in evs {
                                if matches!(
                                    e.event_type.as_str(),
                                    "smart.detected" | "doorbell.ring" | "motion.detected"
                                ) {
                                    fallback_events.push(e);
                                }
                            }
                        }
                    }
                    fallback_events.sort_by_key(|e| std::cmp::Reverse(e.timestamp));
                    for e in fallback_events {
                        if e.timestamp < cutoff {
                            continue;
                        }
                        let cam_name = e
                            .resource_id
                            .and_then(|rid| name_map.get(&rid).cloned())
                            .unwrap_or_else(|| "Camera".into());
                        let label = if e.event_type == "doorbell.ring" {
                            "Doorbell Ring".to_string()
                        } else {
                            e.payload
                                .get("smart_type")
                                .and_then(Value::as_str)
                                .unwrap_or("Motion")
                                .to_string()
                        };
                        let ts_ms = e.timestamp.timestamp_millis();
                        let rid_str = e.resource_id.map(|r| r.to_string()).unwrap_or_default();
                        let local_t = e
                            .timestamp
                            .with_timezone(&chrono::Local)
                            .format("%-I:%M %p")
                            .to_string();
                        collected.push(json!({
                            "event_id": e.id.to_string(),
                            "resource_id": e.resource_id,
                            "camera_name": cam_name,
                            "event_type": e.event_type,
                            "smart_detect_types": [],
                            "label": label,
                            "timestamp_ms": ts_ms,
                            "duration_secs": 15,
                            "time_local": local_t,
                            "thumbnail_url": if rid_str.is_empty() { Value::Null } else { json!(format!("/api/v1/resources/{rid_str}/snapshot-at?ts={ts_ms}")) },
                            "clip_url": if rid_str.is_empty() { Value::Null } else { json!(format!("/api/v1/resources/{rid_str}/clip?start={}&end={}", ts_ms - 2_000, ts_ms + 18_000)) },
                        }));
                        if collected.len() >= 8 {
                            break;
                        }
                    }
                }

                let cap_json: Vec<Value> = captions
                    .into_iter()
                    .take(8)
                    .map(|c| {
                        json!({
                            "resource_id": c.resource_id,
                            "camera_name": name_map.get(&c.resource_id).cloned().unwrap_or_else(|| "Camera".into()),
                            "timestamp_ms": c.timestamp_ms,
                            "detection_type": c.detection_type,
                            "caption": c.caption,
                            "tags": c.tags,
                        })
                    })
                    .collect();

                json!({
                    "window_hours": effective_hours,
                    "count": collected.len(),
                    "events": collected,
                    "captions": cap_json,
                })
            }
            "analyze_camera_live" => {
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
                    return json!({ "error": "Camera not found. Pass resource_id or camera_name." });
                };
                let cam_name = self
                    .store()
                    .get_resource(rid)
                    .await
                    .map(|r| r.name)
                    .unwrap_or_else(|_| "Camera".into());
                let q = args
                    .get("question")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                match self
                    .analyze_and_save_camera_caption(actor, rid, None, None, Some("live".into()), q)
                    .await
                {
                    Ok(cap) => json!({
                        "resource_id": cap.resource_id,
                        "camera_name": cam_name,
                        "snapshot_url": format!("/api/v1/resources/{rid}/snapshot?t={}", Utc::now().timestamp_millis()),
                        "caption": cap.caption,
                        "tags": cap.tags,
                        "model": cap.model,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "send_doorbell_message" => {
                let Some(rid) = self
                    .resolve_resource_arg(args, Some(ResourceKind::Doorbell))
                    .await
                else {
                    return json!({ "error": "Doorbell camera not found." });
                };
                let text = args
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(30)
                    .collect::<String>();
                let msg_type = args.get("message_type").and_then(Value::as_str).unwrap_or(
                    if text.is_empty() {
                        "RESET"
                    } else {
                        "CUSTOM_MESSAGE"
                    },
                );
                let duration_minutes = args
                    .get("duration_minutes")
                    .and_then(Value::as_u64)
                    .unwrap_or(60);
                if !explicit_approval || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "send_doorbell_message",
                        "arguments": args,
                        "summary": format!("Display '{text}' on doorbell LCD"),
                    });
                }
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: "camera.set_lcd_message".into(),
                    input: json!({
                        "message_type": msg_type,
                        "text": text,
                        "duration_minutes": duration_minutes,
                    }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(8000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({ "ok": true, "resource_id": rid, "text": text }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "get_climate_status" => {
                let resources = self.store().list_resources().await.unwrap_or_default();
                let members = self.list_household_members_internal().await;
                let member_map: std::collections::HashMap<String, String> = members
                    .iter()
                    .map(|m| (m.id.clone(), m.name.clone()))
                    .collect();

                let raw_query = args
                    .get("query")
                    .or_else(|| args.get("room"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();

                let thermostat_res: Vec<&Resource> = resources
                    .iter()
                    .filter(|r| r.kind == ResourceKind::Thermostat)
                    .collect();
                let sensor_res: Vec<&Resource> = resources
                    .iter()
                    .filter(|r| {
                        r.kind == ResourceKind::Sensor
                            && (r.state.get("current_temp_f").is_some()
                                || r.state.get("temperature").is_some()
                                || r.state.get("humidity").is_some())
                    })
                    .collect();

                let to_sensor_json = |r: &Resource| {
                    let assigned_to: Vec<String> = crate::ai_memory::resource_assigned_user_ids(r)
                        .into_iter()
                        .filter_map(|uid| member_map.get(&uid).cloned())
                        .collect();
                    json!({
                        "id": r.id,
                        "name": r.name,
                        "kind": r.kind,
                        "current_temp_f": r.state.get("current_temp_f").or_else(|| r.state.get("temperature")),
                        "humidity": r.state.get("humidity"),
                        "occupied": r.state.get("occupied"),
                        "assigned_to": assigned_to,
                        "custom_aliases": crate::ai_memory::resource_custom_aliases(r),
                    })
                };

                let thermostats: Vec<Value> = thermostat_res
                    .iter()
                    .map(|r| {
                        let assigned_to: Vec<String> =
                            crate::ai_memory::resource_assigned_user_ids(r)
                                .into_iter()
                                .filter_map(|uid| member_map.get(&uid).cloned())
                                .collect();
                        json!({
                            "id": r.id,
                            "name": r.name,
                            "current_temp_f": r.state.get("current_temp_f"),
                            "target_heat_f": r.state.get("target_heat_f"),
                            "target_cool_f": r.state.get("target_cool_f"),
                            "humidity": r.state.get("humidity"),
                            "hvac_mode": r.state.get("hvac_mode"),
                            "hold_active": r.state.get("hold_active"),
                            "assigned_to": assigned_to,
                        })
                    })
                    .collect();
                let sensors: Vec<Value> = sensor_res.iter().map(|r| to_sensor_json(r)).collect();

                // Extract specific room/member query tokens (e.g. "How hot is Freddy's room?" -> ["freddy"])
                const CLIMATE_STOP: &[&str] = &[
                    "how",
                    "hot",
                    "cold",
                    "warm",
                    "cool",
                    "chilly",
                    "freezing",
                    "what",
                    "whats",
                    "is",
                    "it",
                    "the",
                    "in",
                    "at",
                    "my",
                    "our",
                    "of",
                    "temp",
                    "temperature",
                    "degrees",
                    "humidity",
                    "humid",
                    "climate",
                    "thermostat",
                    "ecobee",
                    "hvac",
                    "room",
                    "bedroom",
                    "sensor",
                    "check",
                    "tell",
                    "me",
                    "status",
                    "house",
                    "home",
                    "right",
                    "now",
                    "currently",
                    "inside",
                    "indoor",
                ];
                let q_tokens: Vec<String> = crate::ai_memory::split_normalized_words(raw_query)
                    .into_iter()
                    .filter(|w| !CLIMATE_STOP.contains(&w.as_str()))
                    .collect();

                let mut focused_sensors: Vec<Value> = Vec::new();
                let mut matched_member_name: Option<String> = None;
                let mut unmatched_message: Option<String> = None;

                if !q_tokens.is_empty() {
                    let all_climate: Vec<&Resource> = sensor_res
                        .iter()
                        .chain(thermostat_res.iter())
                        .copied()
                        .collect();

                    // 1. Check Household Members (accounts + child/family profiles + nicknames + room_hint!)
                    let matched_member = members.iter().find(|m| {
                        let mut m_words: Vec<String> =
                            crate::ai_memory::split_normalized_words(&m.name);
                        if let Some(ref un) = m.username {
                            m_words.push(un.to_ascii_lowercase());
                        }
                        for n in &m.nicknames {
                            m_words.extend(crate::ai_memory::split_normalized_words(n));
                        }
                        q_tokens.iter().any(|t| {
                            m_words
                                .iter()
                                .any(|w| crate::ai_memory::word_matches_token(w, t))
                        })
                    });

                    if let Some(m) = matched_member {
                        matched_member_name = Some(m.name.clone());
                        // 1a. Climate sensors explicitly assigned to this member
                        for r in &all_climate {
                            if crate::ai_memory::resource_assigned_user_ids(r)
                                .iter()
                                .any(|uid| uid == &m.id)
                            {
                                focused_sensors.push(to_sensor_json(r));
                            }
                        }
                        // 1b. Room hint match if not explicitly assigned yet
                        if focused_sensors.is_empty()
                            && let Some(ref rh) = m.room_hint
                        {
                            let rh_words = crate::ai_memory::split_normalized_words(rh);
                            for r in &all_climate {
                                let r_words = crate::ai_memory::split_normalized_words(&r.name);
                                if rh_words.iter().any(|rw| {
                                    r_words
                                        .iter()
                                        .any(|w| crate::ai_memory::word_matches_token(w, rw))
                                }) {
                                    focused_sensors.push(to_sensor_json(r));
                                }
                            }
                        }
                    }

                    // 2. Direct room sensor / alias match
                    if focused_sensors.is_empty() {
                        for r in &all_climate {
                            let name_words = crate::ai_memory::split_normalized_words(&r.name);
                            let alias_words: Vec<String> =
                                crate::ai_memory::resource_custom_aliases(r)
                                    .into_iter()
                                    .flat_map(|a| crate::ai_memory::split_normalized_words(&a))
                                    .collect();
                            let hit = q_tokens.iter().any(|t| {
                                name_words
                                    .iter()
                                    .chain(alias_words.iter())
                                    .any(|w| crate::ai_memory::word_matches_token(w, t))
                            });
                            if hit {
                                focused_sensors.push(to_sensor_json(r));
                            }
                        }
                    }

                    // 3. ZERO-GUESS GUARDRAIL: if they asked about a specific person/room (e.g. Freddy)
                    // and ZERO sensors matched, be honest and list the available room sensors!
                    if focused_sensors.is_empty() {
                        let avail: Vec<String> = all_climate
                            .iter()
                            .map(|r| {
                                if let Some(tf) = r
                                    .state
                                    .get("current_temp_f")
                                    .or_else(|| r.state.get("temperature"))
                                    .and_then(Value::as_f64)
                                {
                                    format!("{} ({tf:.1}°F)", r.name)
                                } else {
                                    r.name.clone()
                                }
                            })
                            .collect();
                        let subject = matched_member_name
                            .clone()
                            .unwrap_or_else(|| q_tokens.join(" "));
                        unmatched_message = Some(format!(
                            "No temperature sensor is assigned to **{subject}** yet, so I didn't guess. Available sensors: {}. You can add a child/family profile in **Settings → Users** and assign their room sensor right from **Climate** or **Devices**.",
                            if avail.is_empty() {
                                "none".to_string()
                            } else {
                                avail.join(", ")
                            }
                        ));
                    }
                }

                json!({
                    "thermostats": thermostats,
                    "sensors": sensors,
                    "focused_sensors": focused_sensors,
                    "matched_member": matched_member_name,
                    "unmatched_message": unmatched_message,
                })
            }
            "set_thermostat" => {
                let Some(rid) = self
                    .resolve_resource_arg(args, Some(ResourceKind::Thermostat))
                    .await
                else {
                    return json!({ "error": "Thermostat not found." });
                };
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "set_thermostat",
                        "arguments": args,
                        "summary": "Update thermostat mode or target temperature",
                    });
                }
                let (cmd, input) = if args
                    .get("resume_schedule")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    ("climate.resume_schedule", json!({}))
                } else if let Some(cm) = args.get("comfort_mode").and_then(Value::as_str) {
                    ("climate.set_comfort_mode", json!({ "comfort_mode": cm }))
                } else if let Some(tf) = args.get("target_temp_f").and_then(Value::as_f64) {
                    let mut obj = json!({ "target_temp_f": tf.clamp(50.0, 88.0) });
                    if let Some(m) = args.get("mode").and_then(Value::as_str)
                        && let Some(map) = obj.as_object_mut()
                    {
                        map.insert("mode".into(), json!(m));
                    }
                    ("climate.set_target_temperature", obj)
                } else if let Some(m) = args.get("mode").and_then(Value::as_str) {
                    ("climate.set_mode", json!({ "mode": m }))
                } else {
                    return json!({ "error": "Specify target_temp_f, mode, comfort_mode, or resume_schedule." });
                };
                let req = CommandRequest {
                    resource_id: Some(rid),
                    command_name: cmd.into(),
                    input,
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(8000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({ "ok": true, "resource_id": rid, "command": cmd }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "snooze_camera_alerts" => {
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
                    return json!({ "error": "Camera not found." });
                };
                let minutes = args
                    .get("minutes")
                    .and_then(Value::as_i64)
                    .unwrap_or(30)
                    .clamp(0, 1440);
                if !allow_auto_mutate || !actor.has_scope(PermissionScope::Control) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "snooze_camera_alerts",
                        "arguments": json!({ "resource_id": rid, "minutes": minutes }),
                        "summary": format!("Snooze camera alerts for {minutes} minutes"),
                    });
                }
                let now_ms = Utc::now().timestamp_millis();
                let mut map = match self.store().get_preference("camera_alert_snooze").await {
                    Ok(Some(Value::Object(m))) => m,
                    _ => serde_json::Map::new(),
                };
                if minutes == 0 {
                    map.remove(&rid.to_string());
                } else {
                    map.insert(rid.to_string(), json!(now_ms + minutes * 60_000));
                }
                let _ = self
                    .store()
                    .set_preference("camera_alert_snooze".into(), Value::Object(map))
                    .await;
                json!({ "ok": true, "resource_id": rid, "minutes": minutes })
            }
            "get_energy_and_cost" => {
                let settings = self
                    .store()
                    .get_preference("energy.settings_v1")
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| json!({ "rate_per_kwh": 0.16, "currency": "$" }));
                let rate = settings
                    .get("rate_per_kwh")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.16);
                let currency = settings
                    .get("currency")
                    .and_then(Value::as_str)
                    .unwrap_or("$");
                let overhead = settings
                    .get("always_on_overhead_watts")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let resources = self.store().list_resources().await.unwrap_or_default();
                let mut poe = 0.0;
                let mut plugs = 0.0;
                for r in &resources {
                    if let Some(w) = r
                        .state
                        .get("poe_watts")
                        .or_else(|| r.state.get("total_poe_watts"))
                        .and_then(Value::as_f64)
                    {
                        poe += w;
                    } else if let Some(w) = r
                        .state
                        .get("power_watts")
                        .or_else(|| r.state.get("current_power_w"))
                        .and_then(Value::as_f64)
                    {
                        plugs += w;
                    }
                }
                let live_watts = poe + plugs + overhead;
                let projected_monthly_kwh = (live_watts * 24.0 * 30.0) / 1000.0;
                json!({
                    "currency": currency,
                    "rate_per_kwh": rate,
                    "rack_poe_watts": (poe * 10.0).round() / 10.0,
                    "smart_plug_watts": (plugs * 10.0).round() / 10.0,
                    "live_watts": (live_watts * 10.0).round() / 10.0,
                    "projected_monthly_kwh": (projected_monthly_kwh * 10.0).round() / 10.0,
                    "projected_monthly_cost": (projected_monthly_kwh * rate * 100.0).round() / 100.0,
                })
            }
            "get_home_stats" => {
                let range = args
                    .get("range")
                    .and_then(Value::as_str)
                    .unwrap_or("30d")
                    .to_string();
                let now = Utc::now();
                let days = match range.as_str() {
                    "24h" => 1,
                    "7d" => 6,
                    "90d" => 89,
                    _ => 29,
                };
                let start = (now - chrono::Duration::days(days))
                    .format("%Y-%m-%d")
                    .to_string();
                let end = now.format("%Y-%m-%d").to_string();
                match self
                    .store()
                    .query_household_stats(range, start, end, now.year())
                    .await
                {
                    Ok(rep) => json!({
                        "total_events": rep.total_events,
                        "total_commands": rep.total_commands,
                        "security": rep.security,
                        "climate": rep.climate,
                        "network": rep.network,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "search_house_registry" => {
                let q = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(|s| s.to_ascii_lowercase());
                let assets = self
                    .store()
                    .list_house_assets(None)
                    .await
                    .unwrap_or_default();
                let circuits = self
                    .store()
                    .list_house_circuits(None)
                    .await
                    .unwrap_or_default();
                let tasks = self
                    .store()
                    .list_house_maintenance_tasks(None)
                    .await
                    .unwrap_or_default();
                let now = Utc::now();
                let matched_assets: Vec<Value> = assets
                    .iter()
                    .filter(|a| {
                        q.as_deref().is_none_or(|qs| {
                            a.name.to_ascii_lowercase().contains(qs)
                                || a.category.to_ascii_lowercase().contains(qs)
                                || a.manufacturer
                                    .as_deref()
                                    .is_some_and(|m| m.to_ascii_lowercase().contains(qs))
                        })
                    })
                    .take(15)
                    .map(|a| {
                        json!({
                            "id": a.id,
                            "name": a.name,
                            "category": a.category,
                            "manufacturer": a.manufacturer,
                            "model": a.model,
                            "location": a.location_text,
                        })
                    })
                    .collect();
                let matched_circuits: Vec<Value> = circuits
                    .iter()
                    .filter(|c| {
                        q.as_deref().is_none_or(|qs| {
                            c.label_verbatim.to_ascii_lowercase().contains(qs)
                                || c.note
                                    .as_deref()
                                    .is_some_and(|n| n.to_ascii_lowercase().contains(qs))
                        })
                    })
                    .take(12)
                    .map(|c| {
                        json!({
                            "positions": c.positions,
                            "label": c.label_verbatim,
                            "amps": c.amperes,
                        })
                    })
                    .collect();
                let mut overdue = Vec::new();
                let mut upcoming = Vec::new();
                for t in &tasks {
                    if t.status.eq_ignore_ascii_case("completed") {
                        continue;
                    }
                    if let Some(due) = t.next_due_at {
                        let item = json!({
                            "title": t.title,
                            "asset_name": t.asset_name,
                            "due": due.format("%Y-%m-%d").to_string(),
                        });
                        if due < now {
                            overdue.push(item);
                        } else if due <= now + chrono::Duration::days(30) {
                            upcoming.push(item);
                        }
                    }
                }
                json!({
                    "asset_count": assets.len(),
                    "assets": matched_assets,
                    "circuits": matched_circuits,
                    "overdue_tasks": overdue,
                    "upcoming_tasks": upcoming,
                })
            }
            "search_house_manuals" => {
                let q = args.get("query").and_then(Value::as_str).unwrap_or("");
                let limit = args
                    .get("limit")
                    .and_then(Value::as_i64)
                    .unwrap_or(6)
                    .clamp(1, 15);
                let hits = self
                    .store()
                    .search_house_document_pages(q, None, limit)
                    .await
                    .unwrap_or_default();
                json!({
                    "count": hits.len(),
                    "hits": hits.into_iter().map(|h| json!({
                        "document_id": h.document_id,
                        "document_title": h.document_title,
                        "page_number": h.page_number,
                        "snippet": h.snippet,
                    })).collect::<Vec<_>>(),
                })
            }
            "list_automations" => {
                let autos = self.store().list_automations().await.unwrap_or_default();
                json!({
                    "count": autos.len(),
                    "automations": autos.into_iter().map(|a| json!({
                        "id": a.id,
                        "name": a.name,
                        "enabled": a.enabled,
                        "description": a.description,
                    })).collect::<Vec<_>>(),
                })
            }
            "toggle_automation" => {
                let id_or_name = args
                    .get("automation_id")
                    .or_else(|| args.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let enabled = args.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                let autos = self.store().list_automations().await.unwrap_or_default();
                let Some(mut target) = autos.into_iter().find(|a| {
                    a.id.to_string() == id_or_name
                        || a.name
                            .to_ascii_lowercase()
                            .contains(&id_or_name.to_ascii_lowercase())
                }) else {
                    return json!({ "error": "Automation not found." });
                };
                if !explicit_approval || !actor.has_scope(PermissionScope::Admin) {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "toggle_automation",
                        "arguments": { "automation_id": target.id, "enabled": enabled },
                        "summary": format!("{} automation '{}'", if enabled { "Enable" } else { "Disable" }, target.name),
                    });
                }
                target.enabled = enabled;
                match self.store().upsert_automation(&target).await {
                    Ok(_) => json!({ "ok": true, "name": target.name, "enabled": enabled }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "search_rss_articles" => {
                let unread_only = args
                    .get("unread_only")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let saved_only = args
                    .get("saved_only")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let limit = args
                    .get("limit")
                    .and_then(Value::as_i64)
                    .unwrap_or(10)
                    .clamp(1, 25);
                let articles = self
                    .store()
                    .list_feed_articles(None, unread_only, saved_only, query, limit)
                    .await
                    .unwrap_or_default();
                let items: Vec<Value> = articles
                    .into_iter()
                    .map(|a| {
                        json!({
                            "id": a.id,
                            "title": a.title,
                            "feed_title": a.feed_title,
                            "url": a.url,
                            "summary": a.summary.map(|s| s.chars().take(240).collect::<String>()),
                            "is_read": a.is_read,
                            "is_saved": a.is_saved,
                        })
                    })
                    .collect();
                json!({ "count": items.len(), "articles": items })
            }
            "clip_url_to_reader" => {
                let url = args.get("url").and_then(Value::as_str).unwrap_or("");
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let note = args.get("note").and_then(Value::as_str).map(str::to_string);
                match self.clip_url_to_reading_list(actor, url, title, note).await {
                    Ok(art) => {
                        json!({ "ok": true, "id": art.id, "title": art.title, "url": art.url })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            // ── Living Adaptive Memory Tools ─────────────────────────────────
            "remember_fact" => {
                let category = args
                    .get("category")
                    .and_then(Value::as_str)
                    .unwrap_or("preference")
                    .to_string();
                let key = args
                    .get("memory_key")
                    .and_then(Value::as_str)
                    .unwrap_or("preference:general")
                    .to_string();
                let content = args
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let household_wide = args
                    .get("household_wide")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if content.is_empty() {
                    return json!({ "error": "content is required" });
                }
                match self
                    .store()
                    .upsert_ai_memory(UpsertAiMemory {
                        actor_id: if household_wide {
                            None
                        } else {
                            Some(actor.actor_id)
                        },
                        category,
                        memory_key: key,
                        content,
                        confidence: 0.98,
                        source: "explicit".into(),
                        evidence_count: 1,
                    })
                    .await
                {
                    Ok(rec) => {
                        emit_stream(
                            stream_tx,
                            AgentStreamEvent::MemoryLearned {
                                memory: rec.clone(),
                            },
                        );
                        json!({ "ok": true, "memory": rec })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "forget_memory" => {
                let key_or_id = args
                    .get("memory_key")
                    .or_else(|| args.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                match self
                    .store()
                    .delete_ai_memory_by_key(Some(actor.actor_id), key_or_id.to_string())
                    .await
                {
                    Ok(deleted) => json!({ "ok": deleted, "removed": key_or_id }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "list_memories" => {
                let list = self
                    .store()
                    .list_ai_memories(Some(actor.actor_id), 60)
                    .await
                    .unwrap_or_default();
                json!({ "count": list.len(), "memories": list })
            }
            "runbook_list" | "runbook_search" => {
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let category = args
                    .get("category")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                match self.runbook_list_pages(actor, query, category).await {
                    Ok(resp) => {
                        let pages: Vec<Value> = resp
                            .pages
                            .into_iter()
                            .take(25)
                            .map(|p| {
                                json!({
                                    "slug": p.slug,
                                    "filename": p.filename,
                                    "title": p.title,
                                    "category": p.category,
                                    "updated": p.updated,
                                    "tags": p.tags,
                                    "summary": p.summary,
                                    "snippet": p.snippet,
                                })
                            })
                            .collect();
                        let mut out = json!({
                            "ok": resp.error.is_none(),
                            "available": resp.available,
                            "total": pages.len(),
                            "pages": pages,
                        });
                        if let Some(err) = resp.error.filter(|s| !s.trim().is_empty())
                            && let Some(obj) = out.as_object_mut()
                        {
                            obj.insert("error".into(), json!(err));
                        }
                        out
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "runbook_read" => {
                let slug = args
                    .get("slug")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("home");
                match self.runbook_get_page(actor, slug).await {
                    Ok(detail) => {
                        let truncated = detail.body.chars().count() > 12_000;
                        let body: String = detail.body.chars().take(12_000).collect();
                        json!({
                            "ok": true,
                            "slug": detail.slug,
                            "filename": detail.filename,
                            "title": detail.title,
                            "category": detail.category,
                            "updated": detail.updated,
                            "tags": detail.tags,
                            "summary": detail.summary,
                            "truncated": truncated,
                            "body": body,
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "runbook_upsert" => {
                let slug = args
                    .get("slug")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let change_note = args
                    .get("change_note")
                    .or_else(|| args.get("summary"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let existing = match slug.as_deref() {
                    Some(s) => self.runbook_get_page(actor, s).await.ok(),
                    None => None,
                };
                let resolved_title = title
                    .clone()
                    .or_else(|| existing.as_ref().map(|e| e.title.clone()))
                    .or_else(|| slug.clone())
                    .unwrap_or_else(|| "New Runbook Page".into());
                let resolved_category = args
                    .get("category")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| existing.as_ref().map(|e| e.category.clone()))
                    .unwrap_or_else(|| "Operations".into());
                let summary_label = if existing.is_some() {
                    format!("Update Runbook page “{resolved_title}”")
                } else {
                    format!("Create Runbook page “{resolved_title}”")
                };
                if !explicit_approval {
                    let body_text = args
                        .get("body")
                        .or_else(|| args.get("raw_markdown"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let body_preview: String = body_text.chars().take(1200).collect();
                    let body_chars = body_text.chars().count();
                    return json!({
                        "pending_approval": true,
                        "tool_name": "runbook_upsert",
                        "arguments": args,
                        "summary": summary_label,
                        "slug": existing.as_ref().map(|e| e.slug.as_str()).or(slug.as_deref()).unwrap_or(""),
                        "title": resolved_title,
                        "category": resolved_category,
                        "filename": existing.as_ref().map(|e| e.filename.as_str()),
                        "existing_updated": existing.as_ref().map(|e| e.updated.as_str()),
                        "is_update": existing.is_some(),
                        "change_note": change_note,
                        "body_preview": body_preview,
                        "body_chars": body_chars,
                    });
                }
                let tags = args.get("tags").and_then(Value::as_array).map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                });
                let req = crate::runbook::UpsertRunbookPageRequest {
                    slug: slug.clone(),
                    filename: args
                        .get("filename")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    title,
                    category: args
                        .get("category")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    order: args.get("order").and_then(Value::as_i64).map(|n| n as i32),
                    summary: args
                        .get("summary")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    tags,
                    body: args.get("body").and_then(Value::as_str).map(str::to_string),
                    raw_markdown: args
                        .get("raw_markdown")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                };
                match self.runbook_upsert_page(actor, slug.as_deref(), req).await {
                    Ok(saved) => json!({
                        "ok": true,
                        "slug": saved.slug,
                        "filename": saved.filename,
                        "title": saved.title,
                        "category": saved.category,
                        "updated": saved.updated,
                        "tags": saved.tags,
                        "change_note": change_note,
                        "summary": format!("Saved Runbook page “{}” ({})", saved.title, saved.filename),
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "runbook_delete" => {
                let slug = args
                    .get("slug")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("");
                if slug.is_empty()
                    || slug.eq_ignore_ascii_case("home")
                    || slug.eq_ignore_ascii_case("readme")
                {
                    return json!({ "error": "Provide a valid non-home Runbook slug to delete." });
                }
                if !explicit_approval {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "runbook_delete",
                        "arguments": args,
                        "slug": slug,
                        "summary": format!("Delete Runbook page '{slug}' from NAS"),
                    });
                }
                match self.runbook_delete_page(actor, slug, false).await {
                    Ok(_) => json!({
                        "ok": true,
                        "slug": slug,
                        "summary": format!("Deleted Runbook page '{slug}'"),
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "list_launcher_apps" => {
                let q = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty());
                match self.list_launcher_apps(actor, false).await {
                    Ok(apps) => {
                        let filtered: Vec<Value> = apps
                            .into_iter()
                            .filter(|a| {
                                q.as_deref().is_none_or(|qs| {
                                    a.name.to_ascii_lowercase().contains(qs)
                                        || a.url.to_ascii_lowercase().contains(qs)
                                        || a.categories
                                            .iter()
                                            .any(|c| c.to_ascii_lowercase().contains(qs))
                                })
                            })
                            .take(30)
                            .map(|a| {
                                json!({
                                    "id": a.id,
                                    "name": a.name,
                                    "url": a.url,
                                    "description": a.description,
                                    "categories": a.categories,
                                    "favorite": a.favorite,
                                    "health_status": a.health_status,
                                    "launch_count": a.launch_count,
                                })
                            })
                            .collect();
                        json!({
                            "ok": true,
                            "count": filtered.len(),
                            "apps": filtered,
                            "summary": format!("{} launcher app{}", filtered.len(), if filtered.len() == 1 { "" } else { "s" }),
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "manage_launcher_app" => {
                let action = args
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("upsert");
                if action == "delete" {
                    let target_id = args
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let target_name = args
                        .get("name")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_ascii_lowercase());
                    let resolved_id = if let Some(id) = target_id {
                        Some(id)
                    } else if let Some(ref nm) = target_name {
                        self.list_launcher_apps(actor, false)
                            .await
                            .ok()
                            .and_then(|apps| {
                                apps.into_iter()
                                    .find(|a| a.name.to_ascii_lowercase() == *nm)
                                    .map(|a| a.id)
                            })
                    } else {
                        None
                    };
                    let Some(id) = resolved_id else {
                        return json!({ "error": "Provide an existing app id or exact name to delete." });
                    };
                    match self.delete_launcher_app(actor, &id).await {
                        Ok(()) => json!({
                            "ok": true,
                            "action": "delete",
                            "id": id,
                            "summary": "Removed app from Home launcher",
                        }),
                        Err(e) => json!({ "error": e.to_string() }),
                    }
                } else {
                    let existing_list = self
                        .list_launcher_apps(actor, false)
                        .await
                        .unwrap_or_default();
                    let req_id = args
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let req_name = args
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let existing = req_id
                        .and_then(|id| existing_list.iter().find(|a| a.id == id))
                        .or_else(|| {
                            req_name.and_then(|n| {
                                existing_list
                                    .iter()
                                    .find(|a| a.name.eq_ignore_ascii_case(n))
                            })
                        });
                    let now = Utc::now();
                    let name = req_name
                        .map(str::to_string)
                        .or_else(|| existing.map(|e| e.name.clone()))
                        .unwrap_or_default();
                    let url = args
                        .get("url")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .or_else(|| existing.map(|e| e.url.clone()))
                        .unwrap_or_default();
                    if name.is_empty() || url.is_empty() {
                        return json!({ "error": "Both 'name' and 'url' are required to add a launcher app." });
                    }
                    let mut categories = existing.map(|e| e.categories.clone()).unwrap_or_default();
                    if let Some(cat) = args
                        .get("category")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        && !categories.iter().any(|c| c.eq_ignore_ascii_case(cat))
                    {
                        categories.push(cat.to_string());
                    }
                    let app = sentinel_core::LauncherApp {
                        id: existing
                            .map(|e| e.id.clone())
                            .unwrap_or_else(|| uuid::Uuid::now_v7().to_string()),
                        name: name.clone(),
                        description: args
                            .get("description")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .or_else(|| existing.and_then(|e| e.description.clone())),
                        url: url.clone(),
                        local_url: existing.and_then(|e| e.local_url.clone()),
                        external_url: existing.and_then(|e| e.external_url.clone()),
                        icon: existing.map(|e| e.icon.clone()).unwrap_or_default(),
                        categories,
                        tags: existing.map(|e| e.tags.clone()).unwrap_or_default(),
                        group_name: existing.and_then(|e| e.group_name.clone()),
                        favorite: args
                            .get("favorite")
                            .and_then(Value::as_bool)
                            .or_else(|| existing.map(|e| e.favorite))
                            .unwrap_or(false),
                        open_mode: existing.map(|e| e.open_mode).unwrap_or_default(),
                        shortcut: existing.and_then(|e| e.shortcut.clone()),
                        resource_id: existing.and_then(|e| e.resource_id),
                        health_check: existing.and_then(|e| e.health_check.clone()),
                        health_status: existing
                            .map(|e| e.health_status.clone())
                            .unwrap_or_default(),
                        launch_count: existing.map_or(0, |e| e.launch_count),
                        last_launched_at: existing.and_then(|e| e.last_launched_at),
                        archived: false,
                        display_order: existing
                            .map_or(existing_list.len() as i32, |e| e.display_order),
                        display_prefs: existing
                            .map(|e| e.display_prefs.clone())
                            .unwrap_or_else(|| json!({})),
                        created_at: existing.map_or(now, |e| e.created_at),
                        updated_at: now,
                    };
                    match self.upsert_launcher_app(actor, app).await {
                        Ok(saved) => json!({
                            "ok": true,
                            "action": "upsert",
                            "app": {
                                "id": saved.id,
                                "name": saved.name,
                                "url": saved.url,
                                "categories": saved.categories,
                                "favorite": saved.favorite,
                            },
                            "summary": format!("Saved “{}” to Home Apps launcher", saved.name),
                        }),
                        Err(e) => json!({ "error": e.to_string() }),
                    }
                }
            }
            "list_integrations" => match self.list_integrations(actor).await {
                Ok(list) => {
                    let items: Vec<Value> = list
                        .into_iter()
                        .map(|i| {
                            json!({
                                "id": i.id,
                                "name": i.name,
                                "provider_key": i.provider_key,
                                "enabled": i.enabled,
                                "status": i.status,
                                "last_error": i.last_error,
                            })
                        })
                        .collect();
                    let active = items
                        .iter()
                        .filter(|i| i.get("enabled").and_then(Value::as_bool) == Some(true))
                        .count();
                    json!({
                        "ok": true,
                        "count": items.len(),
                        "enabled_count": active,
                        "integrations": items,
                        "summary": format!("{active}/{} integrations active", items.len()),
                    })
                }
                Err(e) => json!({ "error": e.to_string() }),
            },
            "trigger_discovery_scan" => match self.trigger_discovery_scan(actor).await {
                Ok(devices) => {
                    let items: Vec<Value> = devices
                        .into_iter()
                        .take(30)
                        .map(|d| {
                            json!({
                                "name": d.display_name,
                                "provider_key": d.provider_key,
                                "host": d.host,
                                "port": d.port,
                                "category": d.category,
                                "already_configured": d.already_configured,
                            })
                        })
                        .collect();
                    json!({
                        "ok": true,
                        "count": items.len(),
                        "devices": items,
                        "summary": format!("Discovered {} LAN device{}", items.len(), if items.len() == 1 { "" } else { "s" }),
                    })
                }
                Err(e) => json!({ "error": e.to_string() }),
            },
            "get_homekit_status" => {
                let status = self.homekit_status(actor).await;
                let pairings = self.homekit_pairings(actor).await.unwrap_or_default();
                let published = self.homekit_published(actor).await.unwrap_or_default();
                match status {
                    Ok(st) => {
                        let published_count = published.len();
                        json!({
                            "ok": true,
                            "running": st.running,
                            "paired": !pairings.is_empty(),
                            "setup_code": st.setup_code,
                            "paired_controllers": pairings.len(),
                            "published_count": published_count,
                            "published": published.into_iter().take(20).map(|p| json!({
                                "resource_id": p.resource_id,
                                "category": p.category,
                                "published": p.published,
                            })).collect::<Vec<_>>(),
                            "summary": format!("HomeKit bridge {} · {published_count} published", if st.running { "running" } else { "stopped" }),
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "list_vision_subjects" => match self.list_vision_subjects(actor).await {
                Ok(subjects) => {
                    let items: Vec<Value> = subjects
                        .into_iter()
                        .map(|s| {
                            json!({
                                "id": s.id,
                                "name": s.name,
                                "kind": s.kind,
                                "notify_mode": s.notify_mode,
                                "sample_count": s.sample_count,
                            })
                        })
                        .collect();
                    json!({
                        "ok": true,
                        "count": items.len(),
                        "subjects": items,
                        "summary": format!("{} known visual subject{}", items.len(), if items.len() == 1 { "" } else { "s" }),
                    })
                }
                Err(e) => json!({ "error": e.to_string() }),
            },
            "get_uptime_status" => match self.get_uptime_summary(actor).await {
                Ok(summary) => {
                    let monitors: Vec<Value> = summary
                        .groups
                        .iter()
                        .flat_map(|g| g.monitors.iter())
                        .map(|m| {
                            json!({
                                "id": m.id,
                                "slug": m.slug,
                                "name": m.name,
                                "group": m.group_name,
                                "kind": m.kind,
                                "status": m.status,
                                "latency_ms": m.latency_ms,
                                "uptime_24h_pct": m.uptime_24h_pct,
                                "uptime_30d_pct": m.uptime_30d_pct,
                                "tls_days_remaining": m.tls_days_remaining,
                                "message": m.message,
                            })
                        })
                        .collect();
                    json!({
                        "ok": true,
                        "overall_status": summary.overall_status,
                        "up": summary.up,
                        "degraded": summary.degraded,
                        "down": summary.down,
                        "total": summary.total,
                        "monitors": monitors,
                        "summary": format!("Uptime: {}/{} UP ({} degraded, {} down)", summary.up, summary.total, summary.degraded, summary.down),
                    })
                }
                Err(e) => json!({ "error": e.to_string() }),
            },
            "test_uptime_monitor" => {
                let query = args
                    .get("monitor")
                    .or_else(|| args.get("slug"))
                    .or_else(|| args.get("name"))
                    .or_else(|| args.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if query.is_empty() {
                    json!({ "error": "test_uptime_monitor requires 'monitor' (name, slug, or ID)." })
                } else {
                    self.ai_test_uptime_monitor(actor, query).await
                }
            }
            "manage_uptime_monitor" => {
                self.ai_manage_uptime_monitor(actor, args, explicit_approval)
                    .await
            }
            "query_infra_logs" => {
                let host = args.get("host").and_then(Value::as_str);
                let unit = args.get("unit").and_then(Value::as_str);
                let level = args.get("level").and_then(Value::as_str);
                let search = args.get("search").and_then(Value::as_str);
                let since_mins = args.get("since_mins").and_then(Value::as_u64).unwrap_or(60);
                let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(30) as usize;
                let res = self
                    .query_infra_logs(actor, host, unit, level, search, since_mins, limit)
                    .await;
                serde_json::to_value(res).unwrap_or_else(|e| json!({ "error": e.to_string() }))
            }
            "control_unifi_infrastructure" => {
                self.ai_control_unifi_infrastructure(actor, args, explicit_approval)
                    .await
            }
            "diagnose_infrastructure" => self.diagnose_infrastructure_full(actor).await,
            "proxmox_cluster_status" => self.query_proxmox_cluster_status(actor).await,
            "control_proxmox_workload" => {
                self.ai_control_proxmox_workload(actor, args, explicit_approval)
                    .await
            }
            "save_upload_to_house_registry" => {
                self.ai_save_upload_to_house_registry(
                    actor,
                    args,
                    allow_auto_mutate,
                    explicit_approval,
                )
                .await
            }
            "save_upload_to_runbook" => {
                self.ai_save_upload_to_runbook(actor, args, explicit_approval)
                    .await
            }
            "semantic_recall" => {
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if query.is_empty() {
                    return json!({ "error": "semantic_recall requires a non-empty query" });
                }
                let limit = args
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(6)
                    .clamp(1, 15) as usize;
                let sources: Option<Vec<String>> = args
                    .get("sources")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .filter(|v: &Vec<String>| !v.is_empty());
                match self
                    .semantic_search_knowledge(actor.actor_id, query, sources, None, limit)
                    .await
                {
                    Ok(hits) => json!({
                        "ok": true,
                        "query": query,
                        "count": hits.len(),
                        "hits": hits,
                        "summary": format!("Recalled {} semantic match{} from knowledge base", hits.len(), if hits.len() == 1 { "" } else { "es" }),
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "run_system_backup" => {
                let mode = args
                    .get("mode")
                    .and_then(Value::as_str)
                    .unwrap_or("verify_drill");
                let label = if mode == "nas_backup" {
                    "Run immediate Synology NAS backup"
                } else {
                    "Run Verified SQLite Backup Restore Drill"
                };
                if !explicit_approval {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "run_system_backup",
                        "arguments": args,
                        "mode": mode,
                        "summary": label,
                    });
                }
                if mode == "nas_backup" {
                    match self.run_nas_backup_now(actor, None).await {
                        Ok(res) => json!({
                            "ok": true,
                            "mode": "nas_backup",
                            "filename": res.filename,
                            "bytes": res.size_bytes,
                            "summary": format!("Uploaded backup {} to NAS", res.filename),
                        }),
                        Err(e) => json!({ "error": e.to_string() }),
                    }
                } else {
                    match self.run_backup_restore_drill(actor).await {
                        Ok(rep) => json!({
                            "ok": rep.ok,
                            "mode": "verify_drill",
                            "integrity": rep.integrity,
                            "snapshot_bytes": rep.snapshot_bytes,
                            "resources_count": rep.resources_count,
                            "integrations_count": rep.integrations_count,
                            "automations_count": rep.automations_count,
                            "duration_ms": rep.duration_ms,
                            "summary": format!("Restore drill {}: {} resources verified in {}ms", rep.integrity, rep.resources_count, rep.duration_ms),
                        }),
                        Err(e) => json!({ "error": e.to_string() }),
                    }
                }
            }
            "telemetry_summary" => match self.telemetry_summary_json(actor).await {
                Ok(mut val) => {
                    let up = val
                        .pointer("/scraper_health/up")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let tot = val
                        .pointer("/scraper_health/total")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let hosts = val
                        .get("hosts")
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len);
                    let ups = val
                        .get("ups_units")
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len);
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert(
                            "summary".into(),
                            json!(format!(
                                "Prometheus {up}/{tot} UP · {hosts} hosts · {ups} UPS"
                            )),
                        );
                    }
                    val
                }
                Err(e) => json!({ "error": e.to_string() }),
            },
            "get_homelab_pulse" => match self.get_homelab_pulse(actor).await {
                Ok(pulse) => {
                    let summary = format!(
                        "Uptime Kuma {}/{} up · {} UPS · {} PoE ports",
                        pulse.uptime_kuma.up_count,
                        pulse.uptime_kuma.probes.len(),
                        pulse.ups_units.len(),
                        pulse.poe_ports.len()
                    );
                    json!({
                        "ok": true,
                        "summary": summary,
                        "uptime_kuma": pulse.uptime_kuma,
                        "ups_units": pulse.ups_units,
                        "proxmox": pulse.proxmox,
                        "poe_ports": pulse.poe_ports,
                    })
                }
                Err(e) => json!({ "error": e.to_string() }),
            },
            "power_cycle_poe_port" => {
                let port_idx = args.get("port_idx").and_then(Value::as_u64).unwrap_or(0);
                let switch_name = args
                    .get("switch_name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                if port_idx == 0 {
                    return json!({ "error": "port_idx (1..=64) is required" });
                }
                if !explicit_approval {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "power_cycle_poe_port",
                        "arguments": args,
                        "summary": format!(
                            "Power-cycle PoE Port {port_idx}{}",
                            switch_name
                                .as_deref()
                                .map(|s| format!(" on {s}"))
                                .unwrap_or_default()
                        ),
                    });
                }
                let req = crate::PowerCyclePoeRequest {
                    switch_resource_id: args
                        .get("switch_resource_id")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    switch_name,
                    port_idx,
                };
                match self.power_cycle_poe_port(actor, req).await {
                    Ok(res) => json!({
                        "ok": true,
                        "switch_name": res.switch_name,
                        "port_idx": res.port_idx,
                        "summary": res.message,
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "query_loki_logs" => {
                let host = args.get("host").and_then(Value::as_str);
                let unit = args.get("unit").and_then(Value::as_str);
                let level = args.get("level").and_then(Value::as_str);
                let search = args.get("search").and_then(Value::as_str);
                let since_mins = args
                    .get("since_mins")
                    .or_else(|| args.get("since"))
                    .and_then(Value::as_u64)
                    .unwrap_or(60);
                let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(40) as usize;
                let res = self
                    .query_infra_logs(actor, host, unit, level, search, since_mins, limit)
                    .await;
                serde_json::to_value(res).unwrap_or_else(|e| json!({ "error": e.to_string() }))
            }
            "loki_log_volume_anomalies" => {
                let window_mins = args.get("window_mins").and_then(Value::as_u64);
                let spike_threshold = args.get("spike_threshold").and_then(Value::as_f64);
                let res = self
                    .query_loki_log_volume_anomalies(actor, window_mins, spike_threshold)
                    .await;
                serde_json::to_value(res).unwrap_or_else(|e| json!({ "error": e.to_string() }))
            }
            "propose_runbook_patch" => {
                self.ai_propose_runbook_patch(actor, args, explicit_approval)
                    .await
            }
            "correlate_household_timeline" => {
                let res = self.correlate_household_timeline(actor, args).await;
                serde_json::to_value(res).unwrap_or_else(|e| json!({ "error": e.to_string() }))
            }
            "draft_automation_rule" => self.ai_draft_automation_rule(actor, args).await,
            "activate_automation_rule" => {
                self.ai_activate_automation_rule(actor, args, explicit_approval)
                    .await
            }
            other => {
                if let Some(ext_res) = self
                    .execute_extended_agent_tool(
                        actor,
                        other,
                        args,
                        allow_auto_mutate,
                        explicit_approval,
                    )
                    .await
                {
                    ext_res
                } else {
                    json!({ "error": format!("Guardrail rejected unknown tool '{other}'") })
                }
            }
        }
    }

    pub(crate) async fn resolve_resource_arg(
        &self,
        args: &Value,
        preferred_kind: Option<ResourceKind>,
    ) -> Option<ResourceId> {
        if let Some(raw) = args.get("resource_id").and_then(Value::as_str)
            && let Ok(rid) = raw.parse::<ResourceId>()
        {
            return Some(rid);
        }
        let resources = self.store().list_resources().await.ok()?;
        let name_q = args
            .get("resource_name")
            .or_else(|| args.get("camera_name"))
            .or_else(|| args.get("name"))
            .and_then(Value::as_str)
            .map(|s| s.to_ascii_lowercase());

        if let Some(nq) = name_q {
            if let Some(exact) = resources.iter().find(|r| r.name.to_ascii_lowercase() == nq) {
                return Some(exact.id);
            }
            if let Some(part) = resources
                .iter()
                .find(|r| r.name.to_ascii_lowercase().contains(&nq))
            {
                return Some(part.id);
            }
        }
        if let Some(pk) = preferred_kind {
            return resources
                .iter()
                .find(|r| {
                    r.kind == pk
                        || (pk == ResourceKind::Camera && r.kind == ResourceKind::Doorbell)
                        || (pk == ResourceKind::Doorbell && r.kind == ResourceKind::Camera)
                })
                .map(|r| r.id);
        }
        None
    }
}
