use std::time::Instant;

use serde_json::{Value, json};
use tokio::sync::mpsc;

use sentinel_core::{ActorContext, AppContextEntityKind, AppContextPayload};

use crate::AppService;
use crate::ai_memory::AgentStreamEvent;

use super::chat_loop::build_trace_entry;
use super::types::EffectiveModelRuntime;
use super::{contains_word, emit_stream, human_tool_label, strip_page_context_prefix};

impl AppService {
    /// Deterministic Zero-Key Local Workflow Engine v3 — supports chained multi-step Task Mode
    /// ("Add Freddy as a child and then assign him to the Nursery sensor"), full inventory listing
    /// (sensors, lights, cameras, family, automations, devices), Hatch sound machine control,
    /// room temperatures, Guest Wi-Fi QR codes, and zero-guess fail-closed execution!
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn run_local_zero_key_agent(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        user_text: &str,
        task_mode: bool,
        resolved_modules: &crate::ai_memory_modules::ResolvedMemoryModules,
        app_context: Option<&AppContextPayload>,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ) -> (String, Vec<Value>) {
        let cleaned_raw = strip_page_context_prefix(user_text);
        let cleaned_user_text = resolve_spatial_deictics(cleaned_raw, app_context);
        let clauses = split_chained_clauses(&cleaned_user_text);
        let total_steps = clauses.len();
        let mut traces = Vec::new();
        let mut sections: Vec<String> = Vec::new();
        let mut chain_ctx = LocalChainContext::default();

        for (idx, raw_clause) in clauses.iter().enumerate() {
            if total_steps > 1 || task_mode {
                emit_stream(
                    stream_tx,
                    AgentStreamEvent::Status {
                        message: format!(
                            "Step {}/{}: {}",
                            idx + 1,
                            total_steps,
                            raw_clause.chars().take(60).collect::<String>()
                        ),
                    },
                );
            }

            // Deterministic conditional gate ("if it's over 72° ...", "if under 68 ...")
            let clause_owned = raw_clause.trim().to_string();
            let (should_run, effective_clause) =
                evaluate_conditional_clause(&clause_owned, &chain_ctx);
            if !should_run {
                sections.push(format!(
                    "*Skipped step {}: condition not met (`{}`).*",
                    idx + 1,
                    clause_owned
                ));
                continue;
            }

            let step_before_len = sections.len();
            let halted = self
                .run_local_single_clause(
                    actor,
                    rt,
                    &effective_clause,
                    user_text,
                    resolved_modules,
                    stream_tx,
                    &mut chain_ctx,
                    &mut traces,
                    &mut sections,
                )
                .await;

            if total_steps > 1 && sections.len() == step_before_len {
                sections.push(format!(
                    "Step {} (`{effective_clause}`): no deterministic local command matched — skipped without guessing.",
                    idx + 1
                ));
            }
            if halted {
                break;
            }
        }

        if sections.is_empty() {
            sections.push(
                "I didn't match a deterministic local command for that request, so I didn't guess or touch any devices.\n\nTry commands like:\n- *“List sensors”*, *“List lights”*, *“List family”*, or *“List cameras”*\n- *“Add Freddy as a child and then assign him to the Nursery sensor”*\n- *“Turn off Kelsie's light”*, *“How hot is Freddy's room?”*, or *“Play white noise on Hatch at 40%”*\n- *“Show me the guest Wi-Fi QR code”*\n- Or switch to **Ollama, OpenAI, Claude, or Gemini** in the model menu above (they still run through Sentinel's deterministic tools & guardrails!).".into(),
            );
        }

        (sections.join("\n\n"), traces)
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_local_single_clause(
        &self,
        actor: &ActorContext,
        rt: &EffectiveModelRuntime,
        clause_text: &str,
        original_user_text: &str,
        resolved_modules: &crate::ai_memory_modules::ResolvedMemoryModules,
        stream_tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
        chain_ctx: &mut LocalChainContext,
        traces: &mut Vec<Value>,
        sections: &mut Vec<String>,
    ) -> bool {
        let lower = clause_text.to_ascii_lowercase();
        let before_count = sections.len();

        let run_tool = |name: &'static str, args: Value| async move {
            emit_stream(
                stream_tx,
                AgentStreamEvent::ToolStart {
                    tool: name.to_string(),
                    label: human_tool_label(name).to_string(),
                },
            );
            let t0 = Instant::now();
            let res = Box::pin(self.execute_agent_tool(
                actor,
                &rt.provider,
                name,
                &args,
                rt.allow_safe_auto_actions,
                false,
                Some(original_user_text),
                stream_tx,
            ))
            .await;
            let dur = t0.elapsed().as_millis() as u64;
            let trace = build_trace_entry(name, &args, &res, dur);
            let status = trace
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("ok")
                .to_string();
            emit_stream(
                stream_tx,
                AgentStreamEvent::ToolDone {
                    tool: name.to_string(),
                    status,
                    duration_ms: dur,
                    trace: trace.clone(),
                },
            );
            (res, trace)
        };

        // 0. Live Infrastructure Runbook Lookup (deterministic fallback when LLM is unavailable)
        if lower.contains("runbook") || lower.contains("wiki") {
            let stop_words = [
                "runbook",
                "wiki",
                "check",
                "search",
                "find",
                "show",
                "open",
                "read",
                "list",
                "about",
                "for",
                "the",
                "my",
                "our",
                "in",
                "on",
                "of",
                "to",
                "a",
                "an",
                "what",
                "does",
                "say",
                "have",
                "access",
                "do",
                "you",
                "is",
                "are",
                "me",
                "pages",
                "page",
                "docs",
                "documentation",
            ];
            let terms: Vec<&str> = lower
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
                .filter(|w| w.len() >= 3 && !stop_words.contains(w))
                .collect();
            let (res, trace) = if terms.is_empty() {
                run_tool("runbook_list", json!({})).await
            } else {
                let q = terms.join(" ");
                run_tool("runbook_search", json!({ "query": q })).await
            };
            traces.push(trace);
            let pages = res
                .get("pages")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if pages.is_empty() {
                sections.push(
                    "I checked the Infrastructure Runbook and didn't find a matching page for that query."
                        .into(),
                );
            } else {
                let lines: Vec<String> = pages
                    .iter()
                    .take(8)
                    .map(|p| {
                        let title = p.get("title").and_then(Value::as_str).unwrap_or("Page");
                        let cat = p
                            .get("category")
                            .and_then(Value::as_str)
                            .unwrap_or("General");
                        let summary = p.get("summary").and_then(Value::as_str).unwrap_or("");
                        if summary.is_empty() {
                            format!("- **{title}** ({cat})")
                        } else {
                            format!("- **{title}** ({cat}) — {summary}")
                        }
                    })
                    .collect();
                sections.push(format!(
                    "Found **{}** Runbook page{}:\n{}",
                    pages.len(),
                    if pages.len() == 1 { "" } else { "s" },
                    lines.join("\n")
                ));
            }
            return false;
        }

        // 1. Explicit Memory Teaching
        if lower.starts_with("remember ")
            || lower.contains("remember that ")
            || lower.contains("when i say ")
            || lower.contains("is shorthand for")
            || lower.contains("always means ")
        {
            let key = if lower.contains("light") {
                "alias:my_lights".to_string()
            } else {
                format!(
                    "pref:{}",
                    lower
                        .split_whitespace()
                        .skip(1)
                        .take(3)
                        .collect::<Vec<_>>()
                        .join("_")
                )
            };
            let category = if lower.contains("shorthand")
                || lower.contains("when i say")
                || lower.contains("means")
            {
                "alias"
            } else {
                "preference"
            };
            let (res, trace) = run_tool(
                "remember_fact",
                json!({
                    "category": category,
                    "memory_key": key,
                    "content": clause_text.trim(),
                }),
            )
            .await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                sections.push(format!(
                    "Saved to Sentinel Memory (`{key}`): *“{}”*.",
                    clause_text.trim()
                ));
                return false;
            }
        }

        // 1.5 Add Child / Family Member ("add Freddy as a child", "add my son Freddy")
        if (lower.starts_with("add ") || lower.starts_with("create "))
            && (lower.contains(" as a child")
                || lower.contains(" as child")
                || lower.contains(" as a kid")
                || lower.contains(" as family")
                || lower.contains(" as a pet")
                || lower.contains("my son ")
                || lower.contains("my daughter ")
                || lower.contains("child named "))
        {
            let kind = if lower.contains("pet") {
                "pet"
            } else if lower.contains("family") && !lower.contains("child") {
                "family"
            } else {
                "child"
            };
            if let Some(name) = extract_added_member_name(clause_text) {
                let (res, trace) = run_tool(
                    "add_family_member",
                    json!({ "name": name, "member_kind": kind }),
                )
                .await;
                traces.push(trace);
                chain_ctx.last_member = Some(name.clone());
                if res.get("ok").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Added **{name}** ({kind}, no login account) to your Household Members."
                    ));
                    return false;
                } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                    // If already exists, keep `last_member` so chained "then assign Nursery to him" STILL works!
                    if err.to_ascii_lowercase().contains("already exists") {
                        sections.push(format!(
                            "**{name}** is already in Household Members — continuing."
                        ));
                        return false;
                    }
                    sections.push(err.to_string());
                    return true;
                }
            }
        }

        // 1.6 Bidirectional & Multi-Member Device Assignment
        // Handles: "assign Nursery sensor to Freddy", "add him to the Nursery sensor", "assign Matt and Kelsie to Master"
        if let Some((side_a, side_b)) = extract_assign_device_intent(clause_text, chain_ctx) {
            let (res, trace) = run_tool(
                "assign_device_to_member",
                json!({ "device_name": side_a, "member_name": side_b }),
            )
            .await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                let dn = res
                    .get("device_name")
                    .and_then(Value::as_str)
                    .unwrap_or(&side_a);
                let mn = res
                    .get("member_name")
                    .and_then(Value::as_str)
                    .unwrap_or(&side_b);
                chain_ctx.last_device = Some(dn.to_string());
                chain_ctx.last_member = Some(mn.to_string());
                sections.push(format!("Assigned **{dn}** to **{mn}**."));
                return false;
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(err.to_string());
                return true;
            }
        }

        // 1.7 Guest Wi-Fi & Scannable QR Code (MUST run BEFORE generic UniFi Network stats!)
        let is_guest_wifi = (lower.contains("guest")
            && (lower.contains("wifi")
                || lower.contains("wi-fi")
                || lower.contains("qr")
                || lower.contains("password")
                || lower.contains("pass")))
            || ((lower.contains("wifi") || lower.contains("wi-fi")) && lower.contains("qr"));
        if is_guest_wifi {
            let (res, trace) = run_tool("get_guest_wifi", json!({})).await;
            traces.push(trace);
            if res.get("configured").and_then(Value::as_bool) == Some(true) {
                let ssid = res.get("ssid").and_then(Value::as_str).unwrap_or("Guest");
                let enabled = res.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                let clients = res
                    .get("connected_clients")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let status = if enabled {
                    "enabled"
                } else {
                    "currently paused"
                };
                sections.push(format!(
                    "**Guest Wi-Fi (`{ssid}`)** is {status} ({clients} connected). Scan the QR code card below to connect."
                ));
            } else {
                sections.push(
                    "Guest Wi-Fi isn't configured on your UniFi gateway or Guest Portal yet — configure it under **Network** or **Guest Portal**.".into(),
                );
            }
            return false;
        }

        // 1.8 Complete Inventory Listing ("list sensors", "list lights", "list family", "list cameras", "list devices", "what's offline")
        let is_list_intent = lower.starts_with("list ")
            || lower.starts_with("show ")
            || lower.starts_with("what ")
            || lower.starts_with("which ")
            || lower.starts_with("who is in")
            || lower.contains("do i have")
            || lower.contains("are on")
            || lower.contains("are offline")
            || lower.contains("is offline")
            || lower.contains("all sensors")
            || lower.contains("my sensors")
            || lower.contains("room sensors");

        if is_list_intent {
            // Family / Household Members
            if lower.contains("family")
                || lower.contains("member")
                || lower.contains("user")
                || lower.contains("child")
                || lower.contains("kid")
                || lower.contains("who is in")
            {
                let (res, trace) = run_tool("list_household_members", json!({})).await;
                traces.push(trace);
                let count = res.get("count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "**Household Members ({count}):** Showing login accounts, child/family profiles, and their assigned devices below."
                ));
                return false;
            }
            // Offline devices check
            if lower.contains("offline") || lower.contains("unreachable") {
                let (ov, trace) = run_tool("get_home_overview", json!({})).await;
                traces.push(trace);
                let offline: Vec<&str> = ov
                    .get("offline_devices")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).collect())
                    .unwrap_or_default();
                if offline.is_empty() {
                    sections.push("All household devices are currently **online**.".into());
                } else {
                    sections.push(format!(
                        "**{} offline device{}:** {}.",
                        offline.len(),
                        if offline.len() == 1 { "" } else { "s" },
                        offline.join(", ")
                    ));
                }
                return false;
            }
            // Automations
            if lower.contains("automation") || lower.contains("schedule") {
                let (res, trace) = run_tool("list_automations", json!({})).await;
                traces.push(trace);
                let arr = res
                    .get("automations")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if arr.is_empty() {
                    sections.push("No automations configured yet.".into());
                } else {
                    let mut lines = vec![format!("**Automations ({}):**", arr.len())];
                    for a in arr.iter().take(12) {
                        let nm = a
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("Automation");
                        let en = a.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                        lines.push(format!(
                            "- **{nm}** ({})",
                            if en { "Enabled" } else { "Paused" }
                        ));
                    }
                    sections.push(lines.join("\n"));
                }
                return false;
            }
            // Linked Devices / Tablets
            if lower.contains("linked device")
                || lower.contains("tablet")
                || lower.contains("wall mode")
            {
                let (res, trace) = run_tool("list_linked_devices", json!({})).await;
                traces.push(trace);
                let cnt = res.get("count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "Found **{cnt}** linked Sentinel display/device{}.",
                    if cnt == 1 { "" } else { "s" }
                ));
                return false;
            }
            // Sensors
            if lower.contains("sensor") {
                let (res, trace) = run_tool("list_devices", json!({ "kind": "sensor" })).await;
                traces.push(trace);
                let cnt = res.get("count").and_then(Value::as_u64).unwrap_or(0);
                if cnt == 0 {
                    sections.push("No sensors discovered yet.".into());
                } else {
                    sections.push(format!(
                        "Found **{cnt}** sensor{}. Tap any sensor below to view details or assign it to a family member.",
                        if cnt == 1 { "" } else { "s" }
                    ));
                }
                return false;
            }
            // Cameras listing (distinct from "what happened at the front door" event search!)
            if (lower.contains("camera") || lower.contains("doorbell"))
                && !lower.contains("event")
                && !lower.contains("clip")
                && !lower.contains("motion")
                && !lower.contains("happened")
                && !lower.contains("recent")
                && !lower.contains("activity")
            {
                let (res, trace) = run_tool("list_devices", json!({ "kind": "camera" })).await;
                traces.push(trace);
                let cnt = res.get("count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "Found **{cnt}** camera{}.",
                    if cnt == 1 { "" } else { "s" }
                ));
                return false;
            }
            // Lights listing ("list lights", "what lights are on", "show rooms")
            if (lower.contains("light") || lower.contains("lamp") || lower.contains("room"))
                && !lower.contains("turn ")
                && !lower.contains("dim")
                && !lower.contains("set ")
                && !lower.contains("hot")
                && !lower.contains("cold")
                && !lower.contains("temp")
            {
                let (res, trace) = run_tool("list_devices", json!({ "kind": "light" })).await;
                traces.push(trace);
                let arr = res
                    .get("devices")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let on_names: Vec<&str> = arr
                    .iter()
                    .filter(|d| d.get("on").and_then(Value::as_bool) == Some(true))
                    .filter_map(|d| d.get("name").and_then(Value::as_str))
                    .collect();
                if lower.contains("are on") || lower.contains("is on") {
                    sections.push(if on_names.is_empty() {
                        "All lights are currently **off**.".into()
                    } else {
                        format!(
                            "**Lights currently on ({}):** {}.",
                            on_names.len(),
                            on_names.join(", ")
                        )
                    });
                } else {
                    sections.push(format!(
                        "Found **{}** light & room entries ({} currently on).",
                        arr.len(),
                        on_names.len()
                    ));
                }
                return false;
            }
            // Appliances / Plugs / Hatch listing
            if lower.contains("appliance")
                || lower.contains("plug")
                || lower.contains("outlet")
                || (lower.contains("hatch")
                    && !lower.contains("turn ")
                    && !lower.contains("play ")
                    && !lower.contains("set ")
                    && !lower.contains("off")
                    && !lower.contains("on"))
            {
                let kind = if lower.contains("plug") || lower.contains("outlet") {
                    "outlet"
                } else {
                    "appliance"
                };
                let (res, trace) = run_tool("list_devices", json!({ "kind": kind })).await;
                traces.push(trace);
                let cnt = res.get("count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "Found **{cnt}** {}{}.",
                    kind,
                    if cnt == 1 { "" } else { "s" }
                ));
                return false;
            }
            // All devices
            if lower.contains("device") || lower.contains("everything") {
                let (res, trace) = run_tool("list_devices", json!({})).await;
                traces.push(trace);
                let cnt = res.get("count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!("Found **{cnt}** devices across Sentinel."));
                return false;
            }
        }

        // 1.9 Hatch Sound Machine & Nightlight Control ("turn on Freddy's hatch", "play white noise at 40%", "set hatch light to red")
        if lower.contains("hatch")
            || lower.contains("sound machine")
            || lower.contains("white noise")
            || lower.contains("brown noise")
            || lower.contains("nightlight")
        {
            let hatch_args = build_hatch_tool_args(clause_text, chain_ctx);
            let (res, trace) = run_tool("control_hatch", hatch_args).await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                let summary = res
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("Updated Hatch");
                if let Some(dn) = res.get("name").and_then(Value::as_str) {
                    chain_ctx.last_device = Some(dn.to_string());
                }
                sections.push(format!("**{summary}**."));
                return false;
            } else if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                sections.push(format!(
                    "Ready to {}. Tap **Approve & Run** below.",
                    res.get("summary")
                        .and_then(Value::as_str)
                        .unwrap_or("update Hatch")
                ));
                return true;
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(err.to_string());
                return true;
            }
        }

        // 1.10 Camera Alert Snooze ("snooze front door for 30 minutes")
        if lower.contains("snooze") {
            let mins = extract_snooze_minutes(&lower).unwrap_or(30);
            let (res, trace) = run_tool(
                "snooze_camera_alerts",
                json!({ "camera_name": clause_text, "minutes": mins }),
            )
            .await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                sections.push(if mins == 0 {
                    "Cleared camera alert snooze.".into()
                } else {
                    format!("Snoozed camera alerts for **{mins} minutes**.")
                });
                return false;
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(err.to_string());
                return false;
            }
        }

        // 1.11 Natural Light Status Questions ("is my light on?", "is the porch light on?", "are any lights on?")
        let mentions_light = contains_word(&lower, "light")
            || contains_word(&lower, "lights")
            || contains_word(&lower, "lamp")
            || contains_word(&lower, "lamps")
            || contains_word(&lower, "bulb")
            || contains_word(&lower, "bulbs");
        let has_light_imperative = contains_word(&lower, "turn")
            || contains_word(&lower, "switch")
            || contains_word(&lower, "dim")
            || contains_word(&lower, "brighten")
            || contains_word(&lower, "set")
            || contains_word(&lower, "shut")
            || contains_word(&lower, "kill")
            || contains_word(&lower, "toggle")
            || contains_word(&lower, "make")
            || contains_word(&lower, "put");
        let is_light_status_question = mentions_light
            && !has_light_imperative
            && (lower.starts_with("is ")
                || lower.starts_with("are ")
                || lower.starts_with("was ")
                || lower.starts_with("did ")
                || lower.starts_with("check ")
                || lower.starts_with("what ")
                || lower.starts_with("which ")
                || lower.contains("status")
                || lower.contains("are on")
                || lower.contains("is on")
                || lower.contains("left on")
                || clause_text.trim_end().ends_with('?'));

        if is_light_status_question {
            let asks_all_on = contains_word(&lower, "any")
                || contains_word(&lower, "which")
                || (lower.starts_with("are ") && !contains_word(&lower, "my"));
            if asks_all_on {
                let (res, trace) = run_tool("list_devices", json!({ "kind": "light" })).await;
                traces.push(trace);
                let arr = res
                    .get("devices")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let on_names: Vec<&str> = arr
                    .iter()
                    .filter(|d| d.get("on").and_then(Value::as_bool) == Some(true))
                    .filter_map(|d| d.get("name").and_then(Value::as_str))
                    .collect();
                sections.push(if on_names.is_empty() {
                    "All lights are currently **off**.".into()
                } else {
                    format!(
                        "**Lights currently on ({}):** {}.",
                        on_names.len(),
                        on_names.join(", ")
                    )
                });
                return false;
            }

            let resolved_q = resolve_pronouns_in_clause(clause_text, chain_ctx);
            let (res, trace) = run_tool("get_light_status", json!({ "query": resolved_q })).await;
            traces.push(trace);
            if let Some(lights_arr) = res
                .get("lights")
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
            {
                if let Some(first_name) = lights_arr[0].get("name").and_then(Value::as_str) {
                    chain_ctx.last_device = Some(first_name.to_string());
                }
                if lights_arr.len() == 1 {
                    let l = &lights_arr[0];
                    let name = l.get("name").and_then(Value::as_str).unwrap_or("Light");
                    let is_on = l.get("on").and_then(Value::as_bool).unwrap_or(false);
                    let bright = l.get("brightness").and_then(Value::as_u64);
                    let detail = if is_on {
                        match bright {
                            Some(b) => format!("**ON** at **{b}%** brightness"),
                            None => "**ON**".to_string(),
                        }
                    } else {
                        "**OFF**".to_string()
                    };
                    sections.push(format!("**{name}** is currently {detail}."));
                } else {
                    let mut lines = Vec::with_capacity(lights_arr.len() + 1);
                    let on_count = lights_arr
                        .iter()
                        .filter(|l| l.get("on").and_then(Value::as_bool) == Some(true))
                        .count();
                    lines.push(format!(
                        "**Light status ({on_count}/{} on):**",
                        lights_arr.len()
                    ));
                    for l in lights_arr {
                        let name = l.get("name").and_then(Value::as_str).unwrap_or("Light");
                        let is_on = l.get("on").and_then(Value::as_bool).unwrap_or(false);
                        let bright = l.get("brightness").and_then(Value::as_u64);
                        let state = if is_on {
                            match bright {
                                Some(b) => format!("**ON** ({b}%)"),
                                None => "**ON**".to_string(),
                            }
                        } else {
                            "**OFF**".to_string()
                        };
                        lines.push(format!("- **{name}**: {state}"));
                    }
                    sections.push(lines.join("\n"));
                }
                return false;
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(err.to_string());
                return false;
            }
        }

        // 2. Natural Lighting Control ("turn off my bedroom lights", "turn off Kelsie's light", "dim office to 30%")
        let is_light_action = mentions_light
            && !is_light_status_question
            && (has_light_imperative
                || contains_word(&lower, "cozy")
                || contains_word(&lower, "warm")
                || contains_word(&lower, "off")
                || contains_word(&lower, "on"));
        if is_light_action {
            let resolved_q = resolve_pronouns_in_clause(clause_text, chain_ctx);
            let mut args = serde_json::Map::new();
            args.insert("query".into(), json!(resolved_q));
            if let Some(pct) = extract_percentage(&lower) {
                args.insert("brightness".into(), json!(pct));
            }
            if lower.contains("warm") || lower.contains("cozy") || lower.contains("amber") {
                args.insert("kelvin".into(), json!(2400));
                if !args.contains_key("brightness") {
                    args.insert("brightness".into(), json!(45));
                }
            } else if lower.contains("daylight") || lower.contains("cool white") {
                args.insert("kelvin".into(), json!(5000));
            } else if contains_word(&lower, "off")
                || contains_word(&lower, "shut")
                || contains_word(&lower, "kill")
            {
                args.insert("on".into(), json!(false));
            } else if !args.contains_key("brightness") {
                args.insert("on".into(), json!(true));
            }

            let (res, trace) = run_tool("control_lights", Value::Object(args)).await;
            traces.push(trace);
            if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                sections.push(format!(
                    "Ready to {}. Tap **Approve & Run** below to confirm.",
                    res.get("summary")
                        .and_then(Value::as_str)
                        .unwrap_or("adjust lights")
                ));
                return true;
            } else if let Some(names) = res.get("targets").and_then(Value::as_array) {
                let list: Vec<&str> = names.iter().filter_map(Value::as_str).collect();
                if let Some(first) = list.first() {
                    chain_ctx.last_device = Some((*first).to_string());
                }
                let reason = res
                    .get("resolution_reason")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let action_desc = res
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("Updated");
                let note = if res.get("used_learned_habit").and_then(Value::as_bool) == Some(true) {
                    format!(
                        "\n\n*({reason} — say “when I say my lights I mean …” anytime to update this.)*"
                    )
                } else {
                    String::new()
                };
                sections.push(format!("{action_desc} **{}**.{note}", list.join("**, **")));
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(format!("Couldn't adjust lights: {err}"));
                return true;
            }
        }

        // 3. Unified Scenes
        let wants_scene = lower.contains("scene")
            || lower.contains("movie night")
            || lower.contains("bedtime")
            || lower.contains("morning wake")
            || lower.contains("porch welcome");
        if wants_scene {
            let scenes = self.list_unified_scenes().await.unwrap_or_default();
            if let Some(matched) = scenes
                .iter()
                .find(|s| lower.contains(&s.name.to_ascii_lowercase()))
            {
                let (res, trace) = run_tool(
                    "activate_unified_scene",
                    json!({ "scene_id": matched.id, "scene_name": matched.name }),
                )
                .await;
                traces.push(trace);
                if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Prepared **{}** ({} devices). Tap **Approve & Run** to activate.",
                        matched.name,
                        matched.actions.len()
                    ));
                    return true;
                } else {
                    sections.push(format!(
                        "Activated **{}** across {} device(s).",
                        matched.name,
                        res.get("succeeded").and_then(Value::as_u64).unwrap_or(0)
                    ));
                }
            } else {
                let (res, trace) = run_tool("list_unified_scenes", json!({})).await;
                traces.push(trace);
                let count = res
                    .get("scenes")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let names: Vec<String> = scenes.iter().map(|s| s.name.clone()).collect();
                sections.push(if count == 0 {
                    "No Unified Scenes configured yet — create one in **Lights → Circadian & Scenes** or ask me to create one.".into()
                } else {
                    format!("Your Unified Scenes: **{}**.", names.join("**, **"))
                });
            }
        }

        // 4. Thermostat & Room Sensor Temperature Control & Status
        let is_climate_query = lower.contains("temp")
            || lower.contains("thermostat")
            || lower.contains("hvac")
            || lower.contains("climate")
            || lower.contains("heat")
            || lower.contains("cool")
            || lower.contains("ecobee")
            || lower.contains("how hot")
            || lower.contains("how cold")
            || lower.contains("how warm")
            || lower.contains("chilly")
            || lower.contains("freezing")
            || lower.contains("degrees")
            || lower.contains("humid");
        if is_climate_query {
            if let Some(target_f) = extract_target_temp(&lower) {
                let mut args = json!({ "target_temp_f": target_f });
                if lower.contains("cool") {
                    args["mode"] = json!("cool");
                } else if lower.contains("heat") {
                    args["mode"] = json!("heat");
                }
                let (res, trace) = run_tool("set_thermostat", args).await;
                traces.push(trace);
                if res.get("ok").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!("Set thermostat target to **{target_f:.0}°F**."));
                } else if res.get("pending_approval").and_then(Value::as_bool) == Some(true) {
                    sections.push(format!(
                        "Ready to set thermostat to **{target_f:.0}°F** — tap **Approve & Run** below."
                    ));
                    return true;
                }
            } else if lower.contains("resume") && lower.contains("schedule") {
                let (res, trace) =
                    run_tool("set_thermostat", json!({ "resume_schedule": true })).await;
                traces.push(trace);
                if res.get("ok").and_then(Value::as_bool) == Some(true) {
                    sections.push("Resumed thermostat schedule.".into());
                }
            } else {
                let resolved_q = resolve_pronouns_in_clause(clause_text, chain_ctx);
                let (res, trace) =
                    run_tool("get_climate_status", json!({ "query": resolved_q })).await;
                traces.push(trace);
                if let Some(unmatched) = res.get("unmatched_message").and_then(Value::as_str) {
                    sections.push(unmatched.to_string());
                } else if let Some(focused) = res
                    .get("focused_sensors")
                    .and_then(Value::as_array)
                    .filter(|a| !a.is_empty())
                {
                    if let Some(tf) = focused[0].get("current_temp_f").and_then(Value::as_f64) {
                        chain_ctx.last_temp_f = Some(tf);
                    }
                    let member_prefix = res
                        .get("matched_member")
                        .and_then(Value::as_str)
                        .map(|m| format!(" ({m})"))
                        .unwrap_or_default();
                    let mut lines = Vec::new();
                    for s in focused {
                        let name = s.get("name").and_then(Value::as_str).unwrap_or("Room");
                        let temp = s
                            .get("current_temp_f")
                            .and_then(Value::as_f64)
                            .map(|t| format!("{t:.1}°F"))
                            .unwrap_or_else(|| "—".into());
                        let occ = match s.get("occupied").and_then(Value::as_bool) {
                            Some(true) => " · Occupied",
                            Some(false) => " · Clear",
                            None => "",
                        };
                        lines.push(format!("**{name}{member_prefix}:** **{temp}**{occ}"));
                    }
                    sections.push(lines.join("\n"));
                } else {
                    let mut lines = vec!["**Climate Status:**".to_string()];
                    if let Some(arr) = res.get("thermostats").and_then(Value::as_array) {
                        for t in arr {
                            if chain_ctx.last_temp_f.is_none() {
                                chain_ctx.last_temp_f =
                                    t.get("current_temp_f").and_then(Value::as_f64);
                            }
                            lines.push(format!(
                                "- **{}**: {:.1}°F (mode: {}, humidity: {:.0}%)",
                                t.get("name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Thermostat"),
                                t.get("current_temp_f")
                                    .and_then(Value::as_f64)
                                    .unwrap_or(0.0),
                                t.get("hvac_mode").and_then(Value::as_str).unwrap_or("off"),
                                t.get("humidity").and_then(Value::as_f64).unwrap_or(0.0),
                            ));
                        }
                    }
                    if let Some(sensors) = res.get("sensors").and_then(Value::as_array) {
                        for s in sensors {
                            if let Some(tf) = s.get("current_temp_f").and_then(Value::as_f64) {
                                lines.push(format!(
                                    "- **{}**: {tf:.1}°F{}",
                                    s.get("name").and_then(Value::as_str).unwrap_or("Sensor"),
                                    if s.get("occupied").and_then(Value::as_bool) == Some(true) {
                                        " · Occupied"
                                    } else {
                                        ""
                                    }
                                ));
                            }
                        }
                    }
                    sections.push(lines.join("\n"));
                }
            }
        }

        // 5. Cameras, Motion Clips & AI Captions
        if lower.contains("camera")
            || contains_word(&lower, "door")
            || contains_word(&lower, "doorbell")
            || lower.contains("driveway")
            || lower.contains("bullet")
            || lower.contains("chuck")
            || lower.contains("package")
            || lower.contains("delivery")
            || lower.contains("motion")
            || contains_word(&lower, "clip")
            || contains_word(&lower, "clips")
            || lower.contains("footage")
            || lower.contains("video")
            || contains_word(&lower, "person")
            || contains_word(&lower, "car")
            || contains_word(&lower, "cars")
            || lower.contains("vehicle")
            || lower.contains("happened")
            || (lower.contains("recent") && lower.contains("event"))
        {
            let (res, trace) = run_tool(
                "search_camera_events",
                json!({ "query": clause_text, "hours": 24 }),
            )
            .await;
            traces.push(trace);
            let events = res
                .get("events")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let window_h = res
                .get("window_hours")
                .and_then(Value::as_i64)
                .unwrap_or(24);
            if !events.is_empty() {
                let first = &events[0];
                let cam = first
                    .get("camera_name")
                    .and_then(Value::as_str)
                    .unwrap_or("Camera");
                let lbl = first
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("Motion");
                let when = first
                    .get("time_local")
                    .and_then(Value::as_str)
                    .unwrap_or("recently");
                sections.push(format!(
                    "Found **{}** recent camera event{} (last {}h). Latest: **{}** on **{}** at {}. Tap any card below to play the recorded clip.",
                    events.len(),
                    if events.len() == 1 { "" } else { "s" },
                    window_h,
                    lbl,
                    cam,
                    when
                ));
            } else {
                sections.push(format!(
                    "No camera motion or smart detections found in the last {window_h} hours."
                ));
            }
        }

        // 6. House Manuals RAG & House Registry
        if lower.contains("manual")
            || lower.contains("filter")
            || lower.contains("furnace")
            || lower.contains("water heater")
            || lower.contains("septic")
            || lower.contains("breaker")
            || lower.contains("panel")
            || lower.contains("maintenance")
        {
            let (mres, mtrace) = run_tool(
                "search_house_manuals",
                json!({ "query": clause_text, "limit": 4 }),
            )
            .await;
            traces.push(mtrace);
            let hits = mres
                .get("hits")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if !hits.is_empty() {
                let mut lines = vec!["**From Your House Manuals:**".to_string()];
                for h in hits.iter().take(3) {
                    lines.push(format!(
                        "- **{}** (p. {}): {}",
                        h.get("document_title")
                            .and_then(Value::as_str)
                            .unwrap_or("Manual"),
                        h.get("page_number").and_then(Value::as_i64).unwrap_or(1),
                        h.get("snippet").and_then(Value::as_str).unwrap_or("")
                    ));
                }
                sections.push(lines.join("\n"));
            } else {
                let (hres, htrace) = run_tool("search_house_registry", json!({})).await;
                traces.push(htrace);
                let overdue = hres
                    .get("overdue_tasks")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let upcoming = hres
                    .get("upcoming_tasks")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let assets_n = hres.get("asset_count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "**House Registry:** {assets_n} tracked assets · **{overdue} overdue** and **{upcoming} upcoming** maintenance tasks."
                ));
            }
        }

        // 7. Energy & Cost
        if lower.contains("energy")
            || lower.contains("power")
            || lower.contains("cost")
            || lower.contains("watt")
            || lower.contains("bill")
            || lower.contains("poe")
        {
            let (res, trace) = run_tool("get_energy_and_cost", json!({})).await;
            traces.push(trace);
            let live_w = res
                .pointer("/live_watts")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let poe_w = res
                .pointer("/rack_poe_watts")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let proj_mo = res
                .pointer("/projected_monthly_cost")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let cur = res
                .pointer("/currency")
                .and_then(Value::as_str)
                .unwrap_or("$");
            sections.push(format!(
                "**Energy & Cost Snapshot:** Live draw is **{live_w:.0}W** (Rack PoE: **{poe_w:.1}W**). Projected monthly spend: **{cur}{proj_mo:.2}/mo**."
            ));
        }

        // 8. RSS Articles
        if lower.contains("rss")
            || lower.contains("feed")
            || lower.contains("article")
            || lower.contains("news")
            || lower.contains("unread")
        {
            let (res, trace) = run_tool(
                "search_rss_articles",
                json!({ "unread_only": true, "limit": 6 }),
            )
            .await;
            traces.push(trace);
            if let Some(arr) = res.get("articles").and_then(Value::as_array) {
                if arr.is_empty() {
                    sections.push("You have **0 unread RSS articles** — all caught up!".into());
                } else {
                    let mut lines = vec![format!("**Top {} Unread RSS Stories:**", arr.len())];
                    for a in arr {
                        lines.push(format!(
                            "- **{}** ({})",
                            a.get("title").and_then(Value::as_str).unwrap_or("Untitled"),
                            a.get("feed_title").and_then(Value::as_str).unwrap_or("RSS"),
                        ));
                    }
                    sections.push(lines.join("\n"));
                }
            }
        }

        // 9. Memories & Memory Modules query
        let has_at_module = resolved_modules
            .loaded
            .iter()
            .any(|m| m.reason.starts_with('@'));
        if lower.contains("memory module")
            || lower.contains("loaded module")
            || lower.contains("what modules")
            || (has_at_module && sections.is_empty())
        {
            if resolved_modules.loaded.is_empty() {
                sections.push(
                    "No memory modules are currently enabled. Open **Memory → Modules** to enable or create cartridges."
                        .into(),
                );
            } else {
                let mut lines = vec![format!(
                    "**Loaded Memory Modules ({} active, ~{} tokens):**",
                    resolved_modules.loaded.len(),
                    resolved_modules.total_tokens
                )];
                for m in &resolved_modules.loaded {
                    lines.push(format!(
                        "- **{}** (`@{}`) · {} · ~{} tokens",
                        m.name, m.slug, m.reason, m.token_estimate
                    ));
                }
                sections.push(lines.join("\n"));
            }
        }

        if lower.contains("what do you remember")
            || lower.contains("my memories")
            || lower.contains("learned habits")
        {
            let (res, trace) = run_tool("list_memories", json!({})).await;
            traces.push(trace);
            if let Some(arr) = res.get("memories").and_then(Value::as_array) {
                if arr.is_empty() {
                    sections.push("I haven't saved any memories yet — tell me things like *“remember that my lights means bedroom”* or toggle your lights naturally and I'll learn your habits!".into());
                } else {
                    let mut lines = vec![format!("**Sentinel Memory ({} items):**", arr.len())];
                    for m in arr.iter().take(8) {
                        lines.push(format!(
                            "- `{}`: {}",
                            m.get("memory_key").and_then(Value::as_str).unwrap_or("mem"),
                            m.get("content").and_then(Value::as_str).unwrap_or("")
                        ));
                    }
                    sections.push(lines.join("\n"));
                }
            }
        }

        // 9.5 Daily Briefing, Network, Appliances, Activity Audit, Security Posture & Bookmarks
        if lower.contains("briefing")
            || lower.contains("morning report")
            || lower.contains("home summary")
        {
            let (res, trace) = run_tool("get_daily_briefing", json!({})).await;
            traces.push(trace);
            let lights_on = res
                .get("lights_on_rooms")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            let offline = res
                .get("offline_devices")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            let clients = res
                .get("network_clients")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let unread = res
                .get("unread_rss_count")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            sections.push(format!(
                "**Daily Home Briefing:** {lights_on} rooms lit · {clients} network clients · {unread} unread RSS stories · {offline} offline device{}.",
                if offline == 1 { "" } else { "s" }
            ));
        }

        if !is_guest_wifi
            && (lower.contains("network")
                || lower.contains("wi-fi")
                || lower.contains("wifi")
                || lower.contains("unifi")
                || lower.contains("clients")
                || lower.contains("who is connected")
                || lower.contains("on the network"))
        {
            let (res, trace) = run_tool("get_network_status", json!({})).await;
            traces.push(trace);
            let total_clients = res
                .get("total_clients")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let infra = res
                .get("infrastructure_count")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let poe = res
                .get("total_poe_watts")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let offline = res
                .get("offline_devices")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            let off_note = if offline.is_empty() {
                "All switches & APs online".to_string()
            } else {
                format!("Offline: {offline}")
            };
            sections.push(format!(
                "**UniFi Network:** {total_clients} active clients across {infra} devices · **{poe:.1}W PoE** ({off_note})."
            ));
        }

        if lower.contains("purifier")
            || lower.contains("dehumidifier")
            || lower.contains("smart plug")
            || lower.contains("outlet")
            || lower.contains("fan")
        {
            let on = !lower.contains("off");
            let (res, trace) = run_tool(
                "control_appliance",
                json!({ "query": clause_text, "on": on }),
            )
            .await;
            traces.push(trace);
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                let name = res.get("name").and_then(Value::as_str).unwrap_or("Device");
                sections.push(format!(
                    "Turned **{}** **{name}**.",
                    if on { "on" } else { "off" }
                ));
            } else if let Some(err) = res.get("error").and_then(Value::as_str) {
                sections.push(err.to_string());
            }
        }

        if lower.contains("who turned")
            || lower.contains("recent activity")
            || lower.contains("command history")
            || lower.contains("audit")
        {
            let (res, trace) = run_tool("get_recent_activity", json!({ "limit": 12 })).await;
            traces.push(trace);
            let cnt = res
                .get("recent_commands")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            sections.push(format!(
                "**Recent Household Activity:** Pulled the latest {cnt} verified command executions & automation runs below."
            ));
        }

        if lower.contains("security posture") || lower.contains("security check") {
            let (_res, trace) = run_tool("get_security_posture", json!({})).await;
            traces.push(trace);
            sections.push(
                "**Security Posture Audit** complete — review device trust, camera health, and pending approvals in the trace below."
                    .into(),
            );
        }

        if lower.contains("bookmark") {
            let (res, trace) = run_tool("list_camera_bookmarks", json!({})).await;
            traces.push(trace);
            let cnt = res.get("count").and_then(Value::as_u64).unwrap_or(0);
            sections.push(format!(
                "Found **{cnt}** saved camera bookmark{}.",
                if cnt == 1 { "" } else { "s" }
            ));
        }

        if sections.len() == before_count {
            let wants_overview = lower.contains("overview")
                || lower.contains("status")
                || lower.contains("how is the house")
                || lower.contains("check the house")
                || lower.contains("what's on")
                || lower.contains("whats on")
                || matches!(lower.trim(), "hi" | "hello" | "hey" | "help");
            if wants_overview {
                let (ov, trace) = run_tool("get_home_overview", json!({})).await;
                traces.push(trace);
                let total = ov
                    .get("total_resources")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let offline = ov.get("offline_count").and_then(Value::as_u64).unwrap_or(0);
                let lights_on = ov.get("lights_on").and_then(Value::as_u64).unwrap_or(0);
                let cams = ov.get("camera_count").and_then(Value::as_u64).unwrap_or(0);
                sections.push(format!(
                    "**Household Overview:** {total} devices ({offline} offline) · {cams} cameras · {lights_on} lights on."
                ));
            }
        }

        false
    }
}

// ── Natural-Language Helpers & Chained Task Parsing ──────────────────────────

fn extract_percentage(lower: &str) -> Option<u64> {
    for tok in lower.split_whitespace() {
        let clean = tok.trim_matches(|c: char| !c.is_ascii_digit() && c != '%');
        if let Some(num_str) = clean.strip_suffix('%')
            && let Ok(v) = num_str.parse::<u64>()
        {
            return Some(v.clamp(0, 100));
        }
    }
    if lower.contains("dim") || lower.contains("brightness") {
        for tok in lower.split_whitespace() {
            if let Ok(v) = tok.parse::<u64>()
                && v <= 100
            {
                return Some(v);
            }
        }
    }
    None
}

fn extract_target_temp(lower: &str) -> Option<f64> {
    if !(lower.contains("set ")
        || lower.contains("make ")
        || lower.contains("turn ")
        || lower.contains("adjust "))
    {
        return None;
    }
    for tok in lower.split_whitespace() {
        let clean = tok.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
        if let Ok(v) = clean.parse::<f64>()
            && (55.0..=85.0).contains(&v)
        {
            return Some(v);
        }
    }
    None
}

#[derive(Debug, Default)]
struct LocalChainContext {
    last_member: Option<String>,
    last_device: Option<String>,
    last_temp_f: Option<f64>,
}

const CHAIN_ACTION_STARTERS: &[&str] = &[
    "add ",
    "create ",
    "assign ",
    "link ",
    "attach ",
    "put ",
    "connect ",
    "turn ",
    "switch ",
    "set ",
    "dim ",
    "brighten ",
    "toggle ",
    "play ",
    "stop ",
    "mute ",
    "show ",
    "list ",
    "get ",
    "check ",
    "what ",
    "what's ",
    "whats ",
    "who ",
    "how ",
    "remember ",
    "snooze ",
    "run ",
    "activate ",
    "enable ",
    "disable ",
    "pause ",
    "resume ",
    "if ",
];

/// Deterministically splits chained user instructions into sequential task clauses while
/// keeping multi-target names intact (e.g. "Assign Matt and Kelsie to Master" stays 1 clause,
/// while "Add Freddy as a child and then assign him to the Nursery sensor" splits into 2).
fn split_chained_clauses(input: &str) -> Vec<String> {
    let mut primary: Vec<String> = Vec::new();
    // 1. Hard delimiters: newline, semicolon, "and then", ", then ", " then "
    let normalized = input
        .replace("\r\n", "\n")
        .replace('\n', "; ")
        .replace(" and then ", "; ")
        .replace(" AND THEN ", "; ")
        .replace(", then ", "; ")
        .replace(" then ", "; ");
    for part in normalized.split(';') {
        let p = part.trim();
        if !p.is_empty() {
            primary.push(p.to_string());
        }
    }

    // 2. Split on ", and " or " and " ONLY when the right side starts with a command verb!
    let mut final_clauses: Vec<String> = Vec::new();
    for segment in primary {
        let mut remaining = segment.as_str();
        loop {
            let lower = remaining.to_ascii_lowercase();
            let mut split_pos: Option<(usize, usize)> = None;
            for sep in [", and ", " and "] {
                let mut search_from = 0;
                while let Some(rel) = lower[search_from..].find(sep) {
                    let abs = search_from + rel;
                    let after = &lower[abs + sep.len()..].trim_start();
                    let starts_cmd = CHAIN_ACTION_STARTERS.iter().any(|st| after.starts_with(st));
                    if starts_cmd && abs > 2 {
                        split_pos = Some((abs, sep.len()));
                        break;
                    }
                    search_from = abs + sep.len();
                }
                if split_pos.is_some() {
                    break;
                }
            }
            if let Some((pos, sep_len)) = split_pos {
                let left = remaining[..pos].trim();
                if !left.is_empty() {
                    final_clauses.push(left.to_string());
                }
                remaining = remaining[pos + sep_len..].trim();
            } else {
                let tail = remaining.trim();
                if !tail.is_empty() {
                    final_clauses.push(tail.to_string());
                }
                break;
            }
        }
    }
    if final_clauses.is_empty() {
        vec![input.trim().to_string()]
    } else {
        final_clauses
    }
}

fn evaluate_conditional_clause(clause: &str, ctx: &LocalChainContext) -> (bool, String) {
    let lower = clause.to_ascii_lowercase();
    if !lower.starts_with("if ") {
        return (true, clause.to_string());
    }
    // Support deterministic temp checks like "if it's over 72 turn on the fan" or "if under 68 set thermostat to 70"
    let Some(observed) = ctx.last_temp_f else {
        return (true, clause.to_string());
    };
    let is_over = lower.contains("over ") || lower.contains("above ") || lower.contains("> ");
    let is_under = lower.contains("under ") || lower.contains("below ") || lower.contains("< ");
    if !is_over && !is_under {
        return (true, clause.to_string());
    }
    let threshold = extract_first_number(&lower);
    let Some(th) = threshold else {
        return (true, clause.to_string());
    };
    let passed = if is_over {
        observed > th
    } else {
        observed < th
    };
    if !passed {
        return (false, clause.to_string());
    }
    // Strip the leading "if ... <num> [degrees/f]" prefix to leave the executable action
    for starter in CHAIN_ACTION_STARTERS {
        if *starter == "if " {
            continue;
        }
        if let Some(idx) = lower.find(starter) {
            return (true, clause[idx..].trim().to_string());
        }
    }
    (true, clause.to_string())
}

fn extract_first_number(s: &str) -> Option<f64> {
    for tok in s.split(|c: char| !c.is_ascii_digit() && c != '.') {
        if !tok.is_empty()
            && let Ok(v) = tok.parse::<f64>()
        {
            return Some(v);
        }
    }
    None
}

/// Resolves deictic spatial phrases (`"this room"`, `"this light"`, `"this camera"`, `"this device"`,
/// `"here"`, etc.) against the active `app_context.entity` on word boundaries.
pub(super) fn resolve_spatial_deictics(
    text: &str,
    app_context: Option<&AppContextPayload>,
) -> String {
    let Some(ctx) = app_context else {
        return text.to_string();
    };
    let clean = ctx.sanitized();
    let Some(ent) = clean.entity.as_ref() else {
        return text.to_string();
    };
    let label = ent.label.trim();
    if label.is_empty() || ent.kind == AppContextEntityKind::None {
        return text.to_string();
    }

    let mut out = text.to_string();
    let replacements: Vec<(&str, String)> = match ent.kind {
        AppContextEntityKind::Room | AppContextEntityKind::Space => vec![
            ("this room", label.to_string()),
            ("this space", label.to_string()),
            ("this light", format!("{label} light")),
            ("this lamp", format!("{label} lamp")),
            ("this thermostat", format!("{label} thermostat")),
            ("this sensor", format!("{label} sensor")),
            ("this device", label.to_string()),
            ("here", label.to_string()),
        ],
        AppContextEntityKind::Camera => vec![
            ("this camera", label.to_string()),
            ("this doorbell", label.to_string()),
            ("this device", label.to_string()),
            ("here", label.to_string()),
        ],
        AppContextEntityKind::Device => vec![
            ("this device", label.to_string()),
            ("this light", label.to_string()),
            ("this lamp", label.to_string()),
            ("this thermostat", label.to_string()),
            ("this sensor", label.to_string()),
            ("this switch", label.to_string()),
            ("this plug", label.to_string()),
            ("here", label.to_string()),
        ],
        AppContextEntityKind::HouseAsset => vec![
            ("this asset", label.to_string()),
            ("this equipment", label.to_string()),
            ("this system", label.to_string()),
            ("this device", label.to_string()),
            ("here", label.to_string()),
        ],
        AppContextEntityKind::RunbookPage => vec![
            ("this runbook", format!("runbook {label}")),
            ("this page", format!("runbook {label}")),
            ("this doc", format!("runbook {label}")),
            ("here", format!("runbook {label}")),
        ],
        AppContextEntityKind::TelemetrySection => vec![
            ("this telemetry", label.to_string()),
            ("this section", label.to_string()),
            ("here", label.to_string()),
        ],
        AppContextEntityKind::None => Vec::new(),
    };

    for (pat, rep) in replacements {
        out = replace_ascii_phrase_word_boundary(&out, pat, &rep);
    }
    out
}

fn replace_ascii_phrase_word_boundary(
    input: &str,
    phrase_lower: &str,
    replacement: &str,
) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let lower = input.to_ascii_lowercase();
    let pat_len = phrase_lower.len();

    while cursor < input.len() {
        let Some(rel) = lower[cursor..].find(phrase_lower) else {
            out.push_str(&input[cursor..]);
            break;
        };
        let start = cursor + rel;
        let end = start + pat_len;
        let left_ok = start == 0
            || !input[..start]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        let right_ok = end == input.len()
            || !input[end..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');

        if left_ok && right_ok {
            out.push_str(&input[cursor..start]);
            out.push_str(replacement);
            cursor = end;
        } else {
            let advance = input[start..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&input[cursor..start + advance]);
            cursor = start + advance;
        }
    }
    out
}

fn resolve_pronouns_in_clause(clause: &str, ctx: &LocalChainContext) -> String {
    let mut out = clause.to_string();
    if let Some(ref member) = ctx.last_member {
        for (pat, rep) in [
            (" his ", format!(" {member}'s ")),
            (" her ", format!(" {member}'s ")),
            (" their ", format!(" {member}'s ")),
            (" him", format!(" {member}")),
            (" them", format!(" {member}")),
        ] {
            if out.to_ascii_lowercase().contains(pat) {
                let lower = out.to_ascii_lowercase();
                if let Some(pos) = lower.find(pat) {
                    out.replace_range(pos..pos + pat.len(), &rep);
                }
            }
        }
    }
    out
}

fn extract_added_member_name(text: &str) -> Option<String> {
    let trimmed = text.trim().trim_end_matches(['.', '!', '?']);
    let lower = trimmed.to_ascii_lowercase();
    let after_prefix = if let Some(idx) = lower.find("child named ") {
        &trimmed[idx + 12..]
    } else if let Some(idx) = lower.find("my son ") {
        &trimmed[idx + 7..]
    } else if let Some(idx) = lower.find("my daughter ") {
        &trimmed[idx + 12..]
    } else if let Some(idx) = lower.find("add ") {
        &trimmed[idx + 4..]
    } else {
        let idx = lower.find("create ")?;
        &trimmed[idx + 7..]
    };
    let cut = after_prefix
        .to_ascii_lowercase()
        .find(" as ")
        .map_or(after_prefix, |i| &after_prefix[..i]);
    let clean = cut
        .trim()
        .trim_matches(['"', '\'', '“', '”'])
        .trim()
        .to_string();
    if clean.len() >= 2 && clean.len() <= 40 {
        Some(clean)
    } else {
        None
    }
}

fn extract_assign_device_intent(text: &str, ctx: &LocalChainContext) -> Option<(String, String)> {
    let trimmed = text.trim().trim_end_matches(['.', '!', '?']);
    let lower = trimmed.to_ascii_lowercase();
    let prefix_pos = ["assign ", "add ", "link ", "attach ", "connect ", "put "]
        .iter()
        .find_map(|p| {
            if lower.starts_with(p) {
                Some(p.len())
            } else {
                lower.find(&format!(" {p}")).map(|i| i + p.len() + 1)
            }
        })?;
    let rest = &trimmed[prefix_pos..];
    let rest_lower = rest.to_ascii_lowercase();
    let (sep_idx, sep_len) = rest_lower
        .rfind(" to ")
        .map(|i| (i, 4))
        .or_else(|| rest_lower.rfind(" on ").map(|i| (i, 4)))?;

    let mut left = rest[..sep_idx]
        .trim()
        .trim_matches(['"', '\'', '“', '”'])
        .trim()
        .to_string();
    let mut right = rest[sep_idx + sep_len..]
        .trim()
        .trim_matches(['"', '\'', '“', '”'])
        .trim()
        .to_string();

    // Resolve pronouns from chained context ("assign him to Nursery", "assign Nursery to them")
    let is_pronoun = |s: &str| {
        matches!(
            s.to_ascii_lowercase().as_str(),
            "him" | "her" | "them" | "himself" | "herself" | "child" | "the child"
        )
    };
    if is_pronoun(&left)
        && let Some(ref m) = ctx.last_member
    {
        left = m.clone();
    }
    if is_pronoun(&right)
        && let Some(ref m) = ctx.last_member
    {
        right = m.clone();
    }
    if left.eq_ignore_ascii_case("it")
        && let Some(ref d) = ctx.last_device
    {
        left = d.clone();
    }
    if right.eq_ignore_ascii_case("it")
        && let Some(ref d) = ctx.last_device
    {
        right = d.clone();
    }

    if left.len() >= 2 && right.len() >= 2 {
        Some((left, right))
    } else {
        None
    }
}

fn build_hatch_tool_args(clause_text: &str, ctx: &LocalChainContext) -> Value {
    let resolved = resolve_pronouns_in_clause(clause_text, ctx);
    let lower = resolved.to_ascii_lowercase();
    let mut map = serde_json::Map::new();
    map.insert("query".into(), json!(resolved));

    if let Some(pct) = extract_percentage(&lower) {
        if lower.contains("light") || lower.contains("bright") {
            map.insert("brightness".into(), json!(pct));
        } else {
            map.insert("volume".into(), json!(pct));
        }
    }

    let sound_match = [
        ("white noise", "white_noise"),
        ("brown noise", "brown_noise"),
        ("pink noise", "white_noise"),
        ("thunderstorm", "thunderstorm"),
        ("thunder", "thunderstorm"),
        ("ocean", "ocean"),
        ("waves", "ocean"),
        ("rain", "rain"),
        ("heartbeat", "heartbeat"),
        ("dryer", "dryer"),
        ("crickets", "crickets"),
        ("birds", "birds"),
        ("wind", "wind"),
        ("water", "water"),
        ("fan", "fan"),
    ]
    .iter()
    .find(|(kw, _)| lower.contains(kw))
    .map(|(_, key)| *key);

    if lower.contains("light off") || lower.contains("turn off nightlight") {
        map.insert("action".into(), json!("turn_light_off"));
    } else if lower.contains("mute") || lower.contains("stop sound") {
        map.insert("action".into(), json!("stop_sound"));
    } else if let Some(snd) = sound_match {
        map.insert("action".into(), json!("set_sound"));
        map.insert("sound".into(), json!(snd));
    } else if lower.contains("red") {
        map.insert("action".into(), json!("set_color"));
        map.insert("r".into(), json!(255));
        map.insert("g".into(), json!(30));
        map.insert("b".into(), json!(10));
    } else if lower.contains("amber") || lower.contains("orange") {
        map.insert("action".into(), json!("set_color"));
        map.insert("r".into(), json!(255));
        map.insert("g".into(), json!(135));
        map.insert("b".into(), json!(25));
    } else if lower.contains("blue") {
        map.insert("action".into(), json!("set_color"));
        map.insert("r".into(), json!(70));
        map.insert("g".into(), json!(145));
        map.insert("b".into(), json!(255));
    } else if lower.contains("warm") || lower.contains("yellow") {
        map.insert("action".into(), json!("set_color"));
        map.insert("r".into(), json!(255));
        map.insert("g".into(), json!(205));
        map.insert("b".into(), json!(130));
    } else if lower.contains("volume") && map.contains_key("volume") {
        map.insert("action".into(), json!("set_volume"));
    } else if lower.contains("off") || lower.contains("stop") {
        map.insert("action".into(), json!("off"));
    } else {
        map.insert("action".into(), json!("on"));
    }

    Value::Object(map)
}

fn extract_snooze_minutes(lower: &str) -> Option<i64> {
    if lower.contains("clear") || lower.contains("unsnooze") || lower.contains("cancel") {
        return Some(0);
    }
    for (idx, word) in lower.split_whitespace().enumerate() {
        let digits: String = word.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = digits.parse::<i64>() {
            let next = lower.split_whitespace().nth(idx + 1).unwrap_or("");
            if word.ends_with('h') || next.starts_with("hour") || next.starts_with("hr") {
                return Some((n * 60).clamp(0, 720));
            }
            return Some(n.clamp(0, 720));
        }
    }
    None
}

#[cfg(test)]
mod task_chain_tests {
    use super::super::speech::{
        audio_extension_for_mime, normalize_audio_mime, strip_markdown_for_speech,
    };
    use super::super::{contains_word, strip_page_context_prefix};
    use super::*;

    #[test]
    fn splits_chained_commands_without_breaking_multi_member_lists() {
        let chained = split_chained_clauses(
            "Add Freddy as a child and then assign him to the Nursery sensor",
        );
        assert_eq!(
            chained,
            vec!["Add Freddy as a child", "assign him to the Nursery sensor"]
        );

        let multi_member = split_chained_clauses("Assign Matt and Kelsie to Master");
        assert_eq!(multi_member, vec!["Assign Matt and Kelsie to Master"]);

        let two_actions = split_chained_clauses("Turn off Kelsie's light and set thermostat to 68");
        assert_eq!(
            two_actions,
            vec!["Turn off Kelsie's light", "set thermostat to 68"]
        );
    }

    #[test]
    fn resolves_chained_pronouns_in_bidirectional_assignments() {
        let ctx = LocalChainContext {
            last_member: Some("Freddy".into()),
            last_device: None,
            last_temp_f: None,
        };
        let parsed = extract_assign_device_intent("add him to the Nursery sensor", &ctx);
        assert_eq!(
            parsed,
            Some(("Freddy".to_string(), "the Nursery sensor".to_string()))
        );
    }

    #[test]
    fn strips_markdown_for_siri_speech_and_normalizes_audio_mime() {
        let spoken = strip_markdown_for_speech(
            "## Done\n- Turned off **Kelsie's light** (`Master`) · 42%\n```json\n{}\n```",
        );
        assert!(spoken.contains("Turned off Kelsie's light (Master), 42%"));
        assert!(!spoken.contains("**"));
        assert!(!spoken.contains('`'));
        assert_eq!(
            normalize_audio_mime("audio/mp4;codecs=mp4a.40.2"),
            "audio/mp4"
        );
        assert_eq!(normalize_audio_mime("audio/webm;codecs=opus"), "audio/webm");
        assert_eq!(audio_extension_for_mime("audio/mp4"), "m4a");
    }

    #[test]
    fn strips_page_context_and_avoids_substring_false_matches() {
        let wrapped = "[Page context: User is currently viewing \"Weather & Forecast\" (/weather) — Local weather forecast, Doppler radar, air quality, and outdoor sensors]\n\nis my light on?";
        assert_eq!(strip_page_context_prefix(wrapped), "is my light on?");
        assert!(!contains_word(
            "outdoor sensors forecast office monitor",
            "door"
        ));
        assert!(!contains_word(
            "outdoor sensors forecast office monitor",
            "car"
        ));
        assert!(!contains_word(
            "outdoor sensors forecast office monitor",
            "off"
        ));
        assert!(!contains_word(
            "outdoor sensors forecast office monitor",
            "on"
        ));
        assert!(contains_word("front door camera", "door"));
        assert!(contains_word("turn office light on", "on"));
        assert!(
            crate::ai_memory::extract_light_query_tokens("is my light on?").is_empty(),
            "question words must not leak as a light name"
        );
    }

    #[test]
    fn resolves_spatial_deictics_on_word_boundaries() {
        let room_ctx = AppContextPayload {
            route: "/lights".to_string(),
            page_label: "Lights".to_string(),
            entity: Some(sentinel_core::AppContextEntity {
                kind: AppContextEntityKind::Room,
                id: "room-nursery".to_string(),
                label: "Nursery".to_string(),
                subtitle: None,
                metadata: std::collections::BTreeMap::new(),
            }),
        };
        assert_eq!(
            resolve_spatial_deictics(
                "turn off this light and check how hot it is here",
                Some(&room_ctx)
            ),
            "turn off Nursery light and check how hot it is Nursery"
        );
        // Must not corrupt words like "there" or "where".
        assert_eq!(
            resolve_spatial_deictics("is there anything on in this room?", Some(&room_ctx)),
            "is there anything on in Nursery?"
        );

        let cam_ctx = AppContextPayload {
            route: "/security".to_string(),
            page_label: "Cameras & Security".to_string(),
            entity: Some(sentinel_core::AppContextEntity {
                kind: AppContextEntityKind::Camera,
                id: "cam-front".to_string(),
                label: "Front Door".to_string(),
                subtitle: None,
                metadata: std::collections::BTreeMap::new(),
            }),
        };
        assert_eq!(
            resolve_spatial_deictics("snooze this camera for 30 minutes", Some(&cam_ctx)),
            "snooze Front Door for 30 minutes"
        );
    }
}
