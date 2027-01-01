//! Pluggable, Upgradeable Agentic AI Engine for Sentinel:
//! - Encrypted multi-provider config & swappable Model Profiles (`local`, `ollama`, `openai`, `anthropic`, `gemini`)
//! - Persistent Adaptive Household Memory & Behavioral Habit Learning
//! - Automatic & on-demand AI Camera Vision Event Captioning + Semantic Timeline Search
//! - 22-Tool Multi-Turn Agentic Home Chat with Real-Time SSE Streaming & Safety Guardrails

use std::time::Duration;

use tokio::sync::mpsc;

use crate::ai_memory::AgentStreamEvent;

mod chat_loop;
mod config;
mod local_agent;
mod proactive;
mod speech;
mod tool_exec;
mod types;
mod vision_brief;

#[allow(unused_imports)]
pub(crate) use config::{
    default_base_url, default_chat_model, default_vision_model, normalize_provider,
};
pub use proactive::{
    CompileNaturalLanguageAutomationRequest, CompiledAutomationResponse, ProactiveInsight,
    ProactiveInsightAction, ProactiveInsightCounts, ProactiveInsightsResponse,
};
pub use speech::strip_markdown_for_speech;
pub use types::*;

pub(crate) fn ai_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

pub(super) fn emit_stream(
    tx: &Option<mpsc::UnboundedSender<AgentStreamEvent>>,
    ev: AgentStreamEvent,
) {
    if let Some(sender) = tx {
        let _ = sender.send(ev);
    }
}

pub(super) fn human_tool_label(name: &str) -> &'static str {
    match name {
        "get_home_overview" => "Checking household overview",
        "list_devices" => "Listing devices & rooms",
        "get_light_status" => "Checking light status",
        "control_lights" => "Adjusting lights",
        "activate_hue_scene" => "Activating Hue scene",
        "list_unified_scenes" => "Checking scenes & circadian curve",
        "activate_unified_scene" => "Running unified scene",
        "create_unified_scene" => "Saving unified scene",
        "set_adaptive_lighting" => "Updating adaptive lighting",
        "get_climate_status" => "Checking thermostats",
        "set_thermostat" => "Adjusting thermostat",
        "search_camera_events" => "Searching camera timeline & captions",
        "analyze_camera_live" => "Inspecting live camera snapshot",
        "snooze_camera_alerts" => "Updating camera alert snooze",
        "send_doorbell_message" => "Updating doorbell screen",
        "get_energy_and_cost" => "Calculating live power & cost",
        "get_home_stats" => "Querying household stats",
        "search_house_registry" => "Searching house registry & maintenance",
        "search_house_manuals" => "Searching indexed PDF manuals",
        "list_automations" => "Listing automations",
        "toggle_automation" => "Updating automation state",
        "search_rss_articles" => "Checking RSS feeds",
        "clip_url_to_reader" => "Clipping URL to Reading List",
        "remember_fact" => "Saving to Sentinel Memory",
        "forget_memory" => "Updating Sentinel Memory",
        "list_memories" => "Reviewing learned memories",
        "control_appliance" => "Controlling appliance / smart plug",
        "get_network_status" => "Inspecting UniFi network & clients",
        "get_guest_wifi" => "Checking Guest Wi-Fi & passes",
        "create_guest_wifi_pass" => "Preparing Guest Wi-Fi pass",
        "get_daily_briefing" => "Compiling live Daily Home Briefing",
        "get_security_posture" => "Auditing household security posture",
        "list_camera_bookmarks" => "Listing camera bookmarks",
        "create_camera_bookmark" => "Bookmarking camera clip",
        "log_house_maintenance" => "Logging house maintenance",
        "create_automation_recipe" => "Drafting automation recipe",
        "schedule_timer" => "Setting one-time timer",
        "list_timers" => "Checking active timers",
        "cancel_timer" => "Cancelling timer",
        "save_routine" => "Saving multi-step routine",
        "list_routines" => "Checking saved routines",
        "run_routine" => "Running household routine",
        "delete_routine" => "Deleting saved routine",
        "render_chart" => "Rendering interactive chart",
        "update_task_plan" => "Updating live working plan",
        "dry_run_automation" => "Simulating automation dry-run",
        "list_memory_modules" => "Scanning Neural Core memory modules",
        "toggle_or_sync_memory_module" => "Updating Neural Core memory module",
        "send_household_push" => "Preparing household push alert",
        "list_linked_devices" => "Checking linked household displays",
        "control_device_display" => "Preparing remote display handoff",
        "get_recent_activity" => "Checking command & automation history",
        "list_household_members" => "Checking household members & assignments",
        "add_family_member" => "Adding household family profile",
        "assign_device_to_member" => "Assigning device to family member",
        "control_hatch" => "Controlling Hatch sound machine",
        "runbook_list" => "Browsing Runbook index",
        "runbook_search" => "Searching Infrastructure Runbook",
        "runbook_read" => "Reading Runbook page",
        "runbook_upsert" => "Proposing Runbook page update",
        "runbook_delete" => "Proposing Runbook page deletion",
        "save_upload_to_house_registry" => "Filing upload into House Registry",
        "save_upload_to_runbook" => "Saving upload to Infrastructure Runbook",
        "get_homelab_pulse" => "Checking Homelab, Uptime Kuma & UPS pulse",
        "telemetry_summary" => "Querying live Prometheus telemetry",
        "power_cycle_poe_port" => "Power-cycling UniFi PoE port",
        "list_launcher_apps" => "Checking Apps & Bookmarks launcher",
        "manage_launcher_app" => "Updating Apps & Bookmarks launcher",
        "list_integrations" => "Checking connected integrations",
        "trigger_discovery_scan" => "Scanning LAN for new devices",
        "get_homekit_status" => "Checking Apple HomeKit bridge",
        "list_vision_subjects" => "Checking Visual Memory people & pets",
        "get_uptime_status" => "Checking native Uptime monitors & TLS certs",
        "test_uptime_monitor" => "Running live uptime probe",
        "manage_uptime_monitor" => "Managing native Uptime monitor",
        "query_infra_logs" | "query_loki_logs" => "Querying centralized Loki system logs",
        "loki_log_volume_anomalies" => "Checking Loki log-volume spikes",
        "propose_runbook_patch" => "Preparing Runbook diff patch",
        "correlate_household_timeline" => "Correlating household event timeline",
        "draft_automation_rule" => "Compiling deterministic automation rule",
        "activate_automation_rule" => "Preparing automation rule activation",
        "diagnose_infrastructure" => "Running 5-layer infrastructure diagnosis",
        "proxmox_cluster_status" => "Checking Proxmox VE cluster & VMs",
        "control_proxmox_workload" => "Preparing Proxmox VM/LXC control",
        "control_unifi_infrastructure" => "Controlling UniFi network infrastructure",
        "semantic_recall" => "Searching hybrid vector knowledge store",
        "run_system_backup" => "Running backup / restore drill",
        "get_tv_status" => "Checking Sentinel TV room status & active program",
        "set_tv_profile" => "Updating Sentinel TV show intermission profile",
        "control_tv_intermission" => "Controlling Sentinel TV intermission",
        "mark_tv_commercial" => "Training shared Sentinel TV ad fingerprint",
        _ => "Running Sentinel tool",
    }
}

/// Strips injected UI context prefixes like `[Page context: ...]\n\n` so deterministic
/// keyword routing only inspects the user's actual utterance (e.g. "outdoor" inside a
/// Weather page hint must never trigger camera "door" matching).
pub(super) fn strip_page_context_prefix(text: &str) -> &str {
    let mut rest = text.trim();
    while rest.starts_with("[Page context:") {
        if let Some(end_bracket) = rest.find(']') {
            rest = rest[end_bracket + 1..].trim_start();
        } else {
            break;
        }
    }
    rest
}

/// Whole-word ASCII match so short tokens like `"door"`, `"car"`, `"on"`, `"off"` never false-match
/// inside longer words like `"outdoor"`, `"forecast"`, `"monitor"`, or `"office"`.
pub(super) fn contains_word(haystack_lower: &str, word: &str) -> bool {
    haystack_lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|tok| tok == word)
}
