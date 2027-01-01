//! Deterministic Guardrails, Blast-Radius Policies, Loop Breakers, and
//! Post-Turn Anti-Hallucination Grounding Verification for Sentinel AI.
//!
//! Guarantees that no LLM (local Ollama, OpenAI, Claude, or Gemini) can:
//! - Invoke nonexistent/hallucinated tool names
//! - Set unsafe physical bounds (e.g. thermostat to 99°F or 35°F)
//! - Toggle exterior/porch lights unless the homeowner's original message asked for them
//! - Silently execute high-impact operations (automations, pushes, guest passes, display control)
//! - Loop and fire the same mutation twice in one turn
//! - Claim it performed a device action when no mutating tool actually succeeded

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const MAX_MUTATIONS_PER_TURN: usize = 6;
pub const THERMOSTAT_MIN_SAFE_F: f64 = 52.0;
pub const THERMOSTAT_MAX_SAFE_F: f64 = 85.0;
pub const MASS_LIGHT_APPROVAL_THRESHOLD: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolRiskClass {
    ReadOnly,
    SafeReversibleMutation,
    GuardedHighImpact,
}

/// Formal two-tier execution policy for every Sentinel AI tool:
/// - **Tier 0 (`AutoRead` / `AutoSafeHome`):** Executes autonomously without interrupting the user.
/// - **Tier 1 (`RequireApproval`):** Persisted in `ai_pending_actions`, requires explicit signed-in
///   Approve/Deny, and writes an immutable `audit_records` entry on every decision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolExecutionTier {
    Tier0AutoRead,
    Tier0AutoSafeHome,
    Tier1RequireApproval,
}

impl ToolRiskClass {
    #[must_use]
    pub const fn execution_tier(self) -> ToolExecutionTier {
        match self {
            Self::ReadOnly => ToolExecutionTier::Tier0AutoRead,
            Self::SafeReversibleMutation => ToolExecutionTier::Tier0AutoSafeHome,
            Self::GuardedHighImpact => ToolExecutionTier::Tier1RequireApproval,
        }
    }
}

#[must_use]
pub fn tool_execution_tier(name: &str) -> Option<ToolExecutionTier> {
    classify_tool(name).map(ToolRiskClass::execution_tier)
}

/// Canonical allowlist and deterministic risk classification for all Sentinel AI tools.
#[must_use]
pub fn classify_tool(name: &str) -> Option<ToolRiskClass> {
    match name {
        // ── Read-Only Grounded Observation Tools ──
        "get_home_overview"
        | "list_devices"
        | "get_light_status"
        | "list_unified_scenes"
        | "get_climate_status"
        | "search_camera_events"
        | "analyze_camera_live"
        | "get_energy_and_cost"
        | "get_home_stats"
        | "search_house_registry"
        | "search_house_manuals"
        | "list_automations"
        | "search_rss_articles"
        | "list_memories"
        | "get_network_status"
        | "get_guest_wifi"
        | "get_daily_briefing"
        | "get_security_posture"
        | "list_camera_bookmarks"
        | "dry_run_automation"
        | "list_memory_modules"
        | "list_linked_devices"
        | "get_recent_activity"
        | "list_household_members"
        | "runbook_list"
        | "runbook_search"
        | "runbook_read"
        | "get_homelab_pulse"
        | "telemetry_summary"
        | "list_launcher_apps"
        | "list_integrations"
        | "get_homekit_status"
        | "list_vision_subjects"
        | "get_uptime_status"
        | "test_uptime_monitor"
        | "query_infra_logs"
        | "query_loki_logs"
        | "loki_log_volume_anomalies"
        | "diagnose_infrastructure"
        | "proxmox_cluster_status"
        | "correlate_household_timeline"
        | "draft_automation_rule"
        | "semantic_recall"
        | "list_timers"
        | "list_routines"
        | "render_chart"
        | "update_task_plan"
        | "get_tv_status" => Some(ToolRiskClass::ReadOnly),

        // ── Safe, Reversible Everyday Mutations ──
        "control_lights"
        | "activate_hue_scene"
        | "activate_unified_scene"
        | "set_adaptive_lighting"
        | "set_thermostat"
        | "snooze_camera_alerts"
        | "clip_url_to_reader"
        | "remember_fact"
        | "forget_memory"
        | "control_appliance"
        | "create_camera_bookmark"
        | "log_house_maintenance"
        | "toggle_or_sync_memory_module"
        | "add_family_member"
        | "assign_device_to_member"
        | "control_hatch"
        | "manage_launcher_app"
        | "trigger_discovery_scan"
        | "save_upload_to_house_registry"
        | "schedule_timer"
        | "cancel_timer"
        | "save_routine"
        | "run_routine"
        | "delete_routine"
        | "set_tv_profile"
        | "control_tv_intermission"
        | "mark_tv_commercial" => Some(ToolRiskClass::SafeReversibleMutation),

        // ── High-Impact / Always-Confirmed Mutations ──
        "create_unified_scene"
        | "send_doorbell_message"
        | "toggle_automation"
        | "create_automation_recipe"
        | "activate_automation_rule"
        | "send_household_push"
        | "create_guest_wifi_pass"
        | "control_device_display"
        | "runbook_upsert"
        | "propose_runbook_patch"
        | "runbook_delete"
        | "save_upload_to_runbook"
        | "power_cycle_poe_port"
        | "control_unifi_infrastructure"
        | "control_proxmox_workload"
        | "manage_uptime_monitor"
        | "run_system_backup" => Some(ToolRiskClass::GuardedHighImpact),

        _ => None,
    }
}

/// Checks whether the homeowner's ORIGINAL prompt explicitly asked to touch exterior/porch lights.
/// Checked against the raw user message (never LLM-rewritten args) so models can't bypass it.
#[must_use]
pub fn user_explicitly_named_exterior(user_text: &str) -> bool {
    let lower = user_text.to_ascii_lowercase();
    [
        "porch",
        "driveway",
        "exterior",
        "outside",
        "outdoor",
        "floodlight",
        "flood light",
        "patio",
        "backyard",
        "yard",
        "front door light",
        "garage exterior",
        "landscape",
        "entryway outside",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

/// Validates hard physical bounds before any hardware command runs.
pub fn validate_tool_arguments(tool_name: &str, args: &Value) -> Result<(), String> {
    if classify_tool(tool_name).is_none() {
        return Err(format!(
            "Guardrail rejected unknown/hallucinated tool '{tool_name}'."
        ));
    }
    if tool_name == "set_thermostat"
        && let Some(tf) = args.get("target_temp_f").and_then(Value::as_f64)
        && !(THERMOSTAT_MIN_SAFE_F..=THERMOSTAT_MAX_SAFE_F).contains(&tf)
    {
        return Err(format!(
            "Safety guardrail blocked thermostat target {tf:.1}°F (allowed safe range: {THERMOSTAT_MIN_SAFE_F:.0}°F–{THERMOSTAT_MAX_SAFE_F:.0}°F)."
        ));
    }
    if tool_name == "control_lights" {
        if let Some(b) = args.get("brightness").and_then(Value::as_i64)
            && !(0..=100).contains(&b)
        {
            return Err(format!(
                "Safety guardrail rejected brightness {b}% (must be 0–100%)."
            ));
        }
        if let Some(k) = args.get("kelvin").and_then(Value::as_i64)
            && !(1500..=9000).contains(&k)
        {
            return Err(format!(
                "Safety guardrail rejected color temperature {k}K (must be 1500K–9000K)."
            ));
        }
    }
    if tool_name == "snooze_camera_alerts"
        && let Some(mins) = args.get("minutes").and_then(Value::as_i64)
        && !(0..=720).contains(&mins)
    {
        return Err(format!(
            "Safety guardrail rejected snooze duration {mins}m (allowed: 0–720 minutes)."
        ));
    }
    if tool_name == "send_household_push" {
        let title = args
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let body = args
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if title.is_empty() && body.is_empty() {
            return Err("Push notification requires a non-empty title or body.".into());
        }
    }
    if tool_name == "query_infra_logs" {
        if let Some(m) = args.get("since_mins").and_then(Value::as_i64)
            && !(1..=10_080).contains(&m)
        {
            return Err(format!(
                "Safety guardrail rejected log window {m}m (allowed: 1–10080 minutes)."
            ));
        }
        if let Some(lim) = args.get("limit").and_then(Value::as_i64)
            && !(1..=100).contains(&lim)
        {
            return Err(format!(
                "Safety guardrail rejected log line limit {lim} (allowed: 1–100)."
            ));
        }
    }
    if tool_name == "manage_uptime_monitor" {
        let act = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            act.as_str(),
            "create" | "update" | "pause" | "resume" | "delete"
        ) {
            return Err(
                "manage_uptime_monitor requires action: create | update | pause | resume | delete."
                    .into(),
            );
        }
    }
    if tool_name == "control_unifi_infrastructure" {
        let act = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            act.as_str(),
            "reboot_device" | "toggle_wifi_ssid" | "move_client_vlan"
        ) {
            return Err(
                "control_unifi_infrastructure requires action: reboot_device | toggle_wifi_ssid | move_client_vlan."
                    .into(),
            );
        }
    }
    if tool_name == "control_proxmox_workload" {
        let act = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(act.as_str(), "start" | "shutdown" | "reboot" | "snapshot") {
            return Err(
                "control_proxmox_workload requires action: start | shutdown | reboot | snapshot."
                    .into(),
            );
        }
    }
    Ok(())
}

/// Per-turn deterministic guardrail state preventing loops, runaway mutations, and unverified bypasses.
#[derive(Debug, Default)]
pub struct TurnExecutionGuard {
    pub original_user_text: String,
    seen_mutation_fingerprints: HashSet<String>,
    mutations_executed: usize,
    max_mutations: usize,
}

impl TurnExecutionGuard {
    #[must_use]
    pub fn new(user_text: &str) -> Self {
        Self::with_limit(user_text, MAX_MUTATIONS_PER_TURN)
    }

    #[must_use]
    pub fn with_limit(user_text: &str, max_mutations: usize) -> Self {
        Self {
            original_user_text: user_text.to_string(),
            seen_mutation_fingerprints: HashSet::new(),
            mutations_executed: 0,
            max_mutations: max_mutations.max(1),
        }
    }

    /// Runs before a tool executes. Returns `Some(guardrail_result)` if execution must be blocked/deduplicated.
    pub fn pre_check(&mut self, tool_name: &str, args: &Value) -> Option<Value> {
        if let Err(msg) = validate_tool_arguments(tool_name, args) {
            return Some(json!({
                "error": msg,
                "guardrail_blocked": true,
            }));
        }
        let risk = classify_tool(tool_name)?;
        if risk != ToolRiskClass::ReadOnly {
            let fp = format!(
                "{tool_name}::{}",
                serde_json::to_string(args).unwrap_or_default()
            );
            if self.seen_mutation_fingerprints.contains(&fp) {
                return Some(json!({
                    "ok": true,
                    "guardrail_deduplicated": true,
                    "summary": format!("Skipped duplicate {tool_name} call already executed in this turn."),
                }));
            }
            if self.mutations_executed >= self.max_mutations {
                return Some(json!({
                    "error": format!("Safety guardrail cap reached ({} mutations per turn). Ask in a follow-up to continue.", self.max_mutations),
                    "guardrail_blocked": true,
                }));
            }
            self.seen_mutation_fingerprints.insert(fp);
            self.mutations_executed += 1;
        }
        None
    }

    /// True if a tool requires explicit human 1-tap `Approve & Run` confirmation even when auto-actions are enabled.
    #[must_use]
    pub fn requires_explicit_approval(&self, tool_name: &str, allow_auto_mutate: bool) -> bool {
        match classify_tool(tool_name) {
            Some(ToolRiskClass::ReadOnly) => false,
            Some(ToolRiskClass::GuardedHighImpact) => true,
            Some(ToolRiskClass::SafeReversibleMutation) => !allow_auto_mutate,
            None => true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroundingAuditReport {
    /// `"verified_action"` | `"verified_read"` | `"approval_required"` | `"unverified_claim_caught"` | `"conversational"`
    pub verdict: String,
    pub verified_tool_count: usize,
    pub mutating_succeeded: usize,
    pub pending_approvals: usize,
    pub tool_errors: usize,
    pub warnings: Vec<String>,
    pub final_reply: String,
}

/// Deterministic post-turn grounding auditor: compares the assistant's reply claims
/// against the REAL tool traces executed during the turn so hallucinated actions are always caught.
#[must_use]
pub fn audit_reply_against_traces(reply_text: &str, traces: &[Value]) -> GroundingAuditReport {
    let mut verified_tool_count = 0usize;
    let mut mutating_succeeded = 0usize;
    let mut pending_approvals = 0usize;
    let mut tool_errors = 0usize;

    for tr in traces {
        let tool = tr.get("tool").and_then(Value::as_str).unwrap_or("");
        if tool == "memory_modules"
            || tool == "provider_fallback"
            || tool == "guardrail_audit"
            || tool == "task_loop_summary"
            || tool == "thinking_summary"
        {
            continue;
        }
        let status = tr.get("status").and_then(Value::as_str).unwrap_or("ok");
        match status {
            "pending_approval" => pending_approvals += 1,
            "error" => tool_errors += 1,
            _ => {
                verified_tool_count += 1;
                if matches!(
                    classify_tool(tool),
                    Some(ToolRiskClass::SafeReversibleMutation | ToolRiskClass::GuardedHighImpact)
                ) {
                    mutating_succeeded += 1;
                }
            }
        }
    }

    let lower = reply_text.to_ascii_lowercase();
    let claims_action = [
        "i turned off",
        "i've turned off",
        "i have turned off",
        "turned off the",
        "i turned on",
        "i've turned on",
        "i have turned on",
        "i set the thermostat",
        "i've set the thermostat",
        "thermostat has been set",
        "i activated ",
        "i've activated ",
        "i created the automation",
        "i've created the automation",
        "i sent a push",
        "i've sent a push",
        "notification has been sent",
        "i logged ",
        "i've logged ",
        "i bookmarked ",
        "i've bookmarked ",
        "i snoozed ",
        "i've snoozed ",
        "i updated the doorbell",
        "i saved that to memory",
        "i've saved that to memory",
    ]
    .iter()
    .any(|phrase| lower.contains(phrase));

    let mut warnings = Vec::new();
    let mut final_reply = reply_text.to_string();

    if claims_action && mutating_succeeded == 0 && pending_approvals == 0 {
        let msg = "Guardrail Notice: The model stated it performed an action, but Sentinel verified that **zero device or state commands were actually executed** on this turn. No devices were changed.".to_string();
        warnings.push(msg.clone());
        final_reply = format!("{}\n\n> ⚠️ **{}**", reply_text.trim(), msg);
    } else if pending_approvals > 0 && !lower.contains("approve") && !lower.contains("confirm") {
        let msg = format!(
            "Guardrail: {pending_approvals} high-impact action{} waiting for your **Approve & Run** tap below — nothing has executed yet.",
            if pending_approvals == 1 {
                " is"
            } else {
                "s are"
            }
        );
        warnings.push(msg.clone());
        final_reply = format!("{}\n\n> 🛡️ {}", reply_text.trim(), msg);
    }

    let verdict = if !warnings.is_empty() && claims_action && mutating_succeeded == 0 {
        "unverified_claim_caught"
    } else if pending_approvals > 0 {
        "approval_required"
    } else if mutating_succeeded > 0 {
        "verified_action"
    } else if verified_tool_count > 0 {
        "verified_read"
    } else {
        "conversational"
    }
    .to_string();

    GroundingAuditReport {
        verdict,
        verified_tool_count,
        mutating_succeeded,
        pending_approvals,
        tool_errors,
        warnings,
        final_reply,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_hallucinated_tools_and_unsafe_thermostat_bounds() {
        assert!(validate_tool_arguments("unlock_all_doors_now", &json!({})).is_err());
        assert!(
            validate_tool_arguments("set_thermostat", &json!({ "target_temp_f": 99.0 })).is_err()
        );
        assert!(
            validate_tool_arguments("set_thermostat", &json!({ "target_temp_f": 40.0 })).is_err()
        );
        assert!(
            validate_tool_arguments("set_thermostat", &json!({ "target_temp_f": 70.0 })).is_ok()
        );
    }

    #[test]
    fn deduplicates_identical_mutations_within_same_turn() {
        let mut guard = TurnExecutionGuard::new("turn off my bedroom lights");
        let args = json!({ "query": "bedroom", "on": false });
        assert!(guard.pre_check("control_lights", &args).is_none());
        let dup = guard.pre_check("control_lights", &args);
        assert_eq!(
            dup.as_ref().and_then(|v| v.get("guardrail_deduplicated")),
            Some(&json!(true))
        );
    }

    #[test]
    fn catches_phantom_action_hallucination_when_no_tool_ran() {
        let audit =
            audit_reply_against_traces("Done! I turned off the bedroom lights for you.", &[]);
        assert_eq!(audit.verdict, "unverified_claim_caught");
        assert!(!audit.warnings.is_empty());
        assert!(audit.final_reply.contains("zero device or state commands"));
    }

    #[test]
    fn marks_verified_action_when_control_lights_succeeded() {
        let traces = vec![json!({
            "tool": "control_lights",
            "status": "ok",
            "result": { "ok": true }
        })];
        let audit = audit_reply_against_traces("Turned off Bedroom.", &traces);
        assert_eq!(audit.verdict, "verified_action");
        assert!(audit.warnings.is_empty());
    }

    #[test]
    fn classifies_and_validates_infra_control_tools() {
        assert_eq!(
            classify_tool("query_infra_logs"),
            Some(ToolRiskClass::ReadOnly)
        );
        assert_eq!(
            classify_tool("test_uptime_monitor"),
            Some(ToolRiskClass::ReadOnly)
        );
        assert_eq!(
            classify_tool("manage_uptime_monitor"),
            Some(ToolRiskClass::GuardedHighImpact)
        );
        assert_eq!(
            classify_tool("control_unifi_infrastructure"),
            Some(ToolRiskClass::GuardedHighImpact)
        );
        assert_eq!(
            classify_tool("diagnose_infrastructure"),
            Some(ToolRiskClass::ReadOnly)
        );
        assert_eq!(
            classify_tool("proxmox_cluster_status"),
            Some(ToolRiskClass::ReadOnly)
        );
        assert_eq!(
            classify_tool("control_proxmox_workload"),
            Some(ToolRiskClass::GuardedHighImpact)
        );
        assert!(
            validate_tool_arguments(
                "query_infra_logs",
                &json!({ "since_mins": 60, "limit": 25 })
            )
            .is_ok()
        );
        assert!(validate_tool_arguments("query_infra_logs", &json!({ "limit": 500 })).is_err());
        assert!(
            validate_tool_arguments(
                "control_unifi_infrastructure",
                &json!({ "action": "reboot_device", "device_name": "Switch" })
            )
            .is_ok()
        );
        assert!(
            validate_tool_arguments(
                "control_unifi_infrastructure",
                &json!({ "action": "wipe_controller" })
            )
            .is_err()
        );
    }
}
