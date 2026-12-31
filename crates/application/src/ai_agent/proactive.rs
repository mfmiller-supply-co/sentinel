use chrono::{DateTime, Duration, Local, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;

use sentinel_core::{
    ActorContext, AutomationAction, AutomationCondition, AutomationDefinition, AutomationId,
    AutomationRunStatus, AutomationTrigger, CompareOp, DomainError, DomainResult, DryRunResult,
    ExecutionPolicy, FailurePolicy, Resource, ResourceHealth, ResourceId, ResourceKind,
};

use crate::AppService;

use super::vision_brief::call_text_completion_model;

// ── Natural-Language -> Flow Studio Automation Compiler ──────────────────────

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CompileNaturalLanguageAutomationRequest {
    pub prompt: String,
    #[serde(default)]
    pub profile_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CompiledAutomationResponse {
    pub definition: AutomationDefinition,
    pub dry_run: DryRunResult,
    pub explanation: String,
    /// `"ai"` when synthesized via configured LLM provider, `"local_compiler"` when compiled deterministically offline.
    pub engine_used: String,
    pub warnings: Vec<String>,
}

// ── Proactive Household Insights & Anomaly Feed ──────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProactiveInsightAction {
    pub label: String,
    /// `"navigate"` | `"command"` | `"compile_automation"`
    pub kind: String,
    #[serde(default)]
    pub href: Option<String>,
    #[serde(default)]
    pub command_name: Option<String>,
    #[serde(default)]
    pub resource_id: Option<ResourceId>,
    #[serde(default)]
    pub input: Option<Value>,
    #[serde(default)]
    pub prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProactiveInsight {
    pub id: String,
    /// `"critical"` | `"warning"` | `"info"`
    pub severity: String,
    /// `"maintenance"` | `"climate"` | `"lighting"` | `"security"` | `"automations"` | `"devices"`
    pub category: String,
    pub title: String,
    pub detail: String,
    pub detected_at: DateTime<Utc>,
    #[serde(default)]
    pub resource_id: Option<ResourceId>,
    #[serde(default)]
    pub actions: Vec<ProactiveInsightAction>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ProactiveInsightCounts {
    pub critical: usize,
    pub warning: usize,
    pub info: usize,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct ProactiveInsightsResponse {
    pub generated_at: DateTime<Utc>,
    pub summary: String,
    pub counts: ProactiveInsightCounts,
    pub insights: Vec<ProactiveInsight>,
}

impl AppService {
    /// Compiles a plain-English household automation request into a validated `AutomationDefinition`
    /// with live dry-run output — using the configured Sentinel AI model when available and falling
    /// back cleanly to a deterministic local parser so it always works 100% offline.
    pub async fn compile_natural_language_automation(
        &self,
        actor: &ActorContext,
        prompt: &str,
        profile_id: Option<&str>,
    ) -> DomainResult<CompiledAutomationResponse> {
        let trimmed = prompt.trim();
        if trimmed.is_empty() {
            return Err(DomainError::Validation(
                "Please describe the automation you want to build.".into(),
            ));
        }

        let resources = self.list_resources(actor).await.unwrap_or_default();
        let mut warnings: Vec<String> = Vec::new();
        let mut engine_used = "local_compiler".to_string();
        let mut ai_explanation: Option<String> = None;
        let mut compiled: Option<AutomationDefinition> = None;

        // 1. Try configured LLM provider when active and not purely local
        let rt = self.resolve_runtime(profile_id).await;
        if rt.provider != "local" && (rt.provider == "ollama" || rt.api_key.is_some()) {
            let catalog_lines: Vec<String> = resources
                .iter()
                .take(45)
                .map(|r| {
                    format!(
                        "- id=\"{}\" name=\"{}\" kind=\"{:?}\" manufacturer=\"{}\"",
                        r.id,
                        r.name,
                        r.kind,
                        r.manufacturer.as_deref().unwrap_or("device")
                    )
                })
                .collect();

            let system_prompt = concat!(
                "You compile plain-English smart-home requests into valid Sentinel AutomationDefinition JSON.\n",
                "Return ONLY a single JSON object (no markdown fences) with keys:\n",
                "  name (string), description (string), explanation (1-sentence human summary),\n",
                "  triggers (array of {type:\"schedule\",expression:\"local:HH:MM\"|\"sunset\"|\"sunrise\"|\"sunset-30m\"|\"every:300s\"} ",
                "OR {type:\"event\",event_type:\"person.detected\"|\"vehicle.detected\"|\"motion.detected\"|\"doorbell.ring\",resource_id:uuid|null} ",
                "OR {type:\"state_transition\",resource_id:uuid,field:string,from:any|null,to:any}),\n",
                "  conditions (array of {type:\"time_window\",start_hhmm:\"HH:MM\",end_hhmm:\"HH:MM\"} ",
                "OR {type:\"resource_state_compare\",resource_id:uuid,field:string,op:\"eq\"|\"neq\"|\"gt\"|\"gte\"|\"lt\"|\"lte\",value:any} ",
                "OR {type:\"resource_state_equals\",resource_id:uuid,field:string,expected:any}),\n",
                "  actions (array of {type:\"invoke_command\",command_name:\"switch.set_state\"|\"light.set_brightness\"|\"light.set_color\"|\"light.set_color_temp\"|\"climate.set_target_temperature\"|\"camera.set_lcd_message\"|\"camera.speak\",resource_id:uuid|null,input:object} ",
                "OR {type:\"delay\",duration_ms:number}).\n",
                "Use ONLY real resource_id UUIDs from the provided Household Devices list. Never invent UUIDs."
            );
            let user_prompt = format!(
                "Household Devices:\n{}\n\nUser request:\n{}",
                if catalog_lines.is_empty() {
                    "(no devices connected yet)".to_string()
                } else {
                    catalog_lines.join("\n")
                },
                trimmed
            );

            match call_text_completion_model(&rt, system_prompt, &user_prompt).await {
                Ok(raw) => {
                    if let Some((def, expl)) = parse_ai_compiled_automation(&raw, &resources) {
                        compiled = Some(def);
                        ai_explanation = Some(expl);
                        engine_used = "ai".to_string();
                    } else {
                        warnings.push(
                            "AI response could not be strictly validated; used local deterministic compiler instead."
                                .into(),
                        );
                    }
                }
                Err(err) => {
                    warnings.push(format!(
                        "AI provider unavailable ({err}); compiled locally with deterministic parser."
                    ));
                }
            }
        }

        // 2. Local deterministic fallback compiler (always produces a clean, runnable Flow Studio rule)
        let (definition, explanation) = match compiled {
            Some(def) => (
                def,
                ai_explanation
                    .unwrap_or_else(|| "Compiled automation from natural language.".into()),
            ),
            None => compile_automation_locally(trimmed, &resources, &mut warnings),
        };

        let dry_run = self.dry_run_automation(actor, &definition).await?;

        Ok(CompiledAutomationResponse {
            definition,
            dry_run,
            explanation,
            engine_used,
            warnings,
        })
    }

    /// Evaluates live Sentinel telemetry (House Registry maintenance, device health, lighting hygiene,
    /// climate/humidity drift, camera activity, and automation health) to surface actionable insights.
    pub async fn compute_proactive_insights(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<ProactiveInsightsResponse> {
        let now = Utc::now();
        let local_hour = Local::now().hour();

        let resources = self.list_resources(actor).await.unwrap_or_default();
        let maintenance_tasks = self
            .list_house_maintenance_tasks(actor, None)
            .await
            .unwrap_or_default();
        let runs = self
            .list_automation_runs(actor, 30)
            .await
            .unwrap_or_default();
        let recent_events = self
            .store()
            .list_events(None, None, 80)
            .await
            .unwrap_or_default();

        let mut insights = evaluate_proactive_insights(
            now,
            local_hour,
            &resources,
            &maintenance_tasks,
            &runs,
            &recent_events,
        );

        // Live Native Uptime & TLS Expiry Anomaly Insights
        if let Ok(uptime) = self.build_uptime_summary_internal().await {
            for grp in &uptime.groups {
                for m in &grp.monitors {
                    if m.status == "down" {
                        insights.insert(
                            0,
                            ProactiveInsight {
                                id: format!("uptime-down-{}", m.slug),
                                severity: "critical".into(),
                                category: "infrastructure".into(),
                                title: format!("{} is down", m.name),
                                detail: m
                                    .message
                                    .clone()
                                    .unwrap_or_else(|| format!("Monitor {} failed its latest probe.", m.name)),
                                detected_at: m.last_checked_at.unwrap_or(now),
                                resource_id: None,
                                actions: vec![
                                    ProactiveInsightAction {
                                        label: "Investigate in AI Chat".into(),
                                        kind: "navigate".into(),
                                        href: Some("/assistant".into()),
                                        command_name: None,
                                        resource_id: None,
                                        input: None,
                                        prompt: Some(format!(
                                            "Diagnose why '{}' is down using live probes, Prometheus telemetry, and Loki logs.",
                                            m.name
                                        )),
                                    },
                                    ProactiveInsightAction {
                                        label: "Open Uptime".into(),
                                        kind: "navigate".into(),
                                        href: Some("/telemetry".into()),
                                        command_name: None,
                                        resource_id: None,
                                        input: None,
                                        prompt: None,
                                    },
                                ],
                            },
                        );
                    } else if let Some(days) = m.tls_days_remaining
                        && days <= 21
                    {
                        insights.push(ProactiveInsight {
                            id: format!("tls-expiring-{}", m.slug),
                            severity: if days <= 7 { "critical" } else { "warning" }.into(),
                            category: "infrastructure".into(),
                            title: format!("{} TLS cert expires in {days}d", m.name),
                            detail: "Verify ACME auto-renewal and reload the reverse proxy before expiry.".into(),
                            detected_at: m.last_checked_at.unwrap_or(now),
                            resource_id: None,
                            actions: vec![ProactiveInsightAction {
                                label: "Open Uptime".into(),
                                kind: "navigate".into(),
                                href: Some("/telemetry".into()),
                                command_name: None,
                                resource_id: None,
                                input: None,
                                prompt: None,
                            }],
                        });
                    }
                }
            }
        }

        let critical = insights.iter().filter(|i| i.severity == "critical").count();
        let warning = insights.iter().filter(|i| i.severity == "warning").count();
        let info = insights.iter().filter(|i| i.severity == "info").count();

        let summary = if insights.is_empty() {
            "Everything looks healthy — no overdue maintenance, offline devices, or climate anomalies."
                .to_string()
        } else if critical > 0 {
            format!(
                "{critical} critical and {warning} warning item{} need attention.",
                if critical + warning == 1 { "" } else { "s" }
            )
        } else if warning > 0 {
            format!(
                "{warning} warning item{} and {info} suggestion{} spotted across your home.",
                if warning == 1 { "" } else { "s" },
                if info == 1 { "" } else { "s" }
            )
        } else {
            format!(
                "All systems nominal · {info} helpful insight{} available.",
                if info == 1 { "" } else { "s" }
            )
        };

        Ok(ProactiveInsightsResponse {
            generated_at: now,
            summary,
            counts: ProactiveInsightCounts {
                critical,
                warning,
                info,
            },
            insights,
        })
    }
}

// ── Internal Parsing & Evaluation Helpers (Pure + Unit Tested) ───────────────

fn extract_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    let cleaned = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .unwrap_or(trimmed)
        .trim()
        .strip_suffix("```")
        .unwrap_or(trimmed)
        .trim();
    if let Ok(v) = serde_json::from_str::<Value>(cleaned) {
        return Some(v);
    }
    let start = cleaned.find('{')?;
    let end = cleaned.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<Value>(&cleaned[start..=end]).ok()
}

fn parse_ai_compiled_automation(
    raw: &str,
    resources: &[Resource],
) -> Option<(AutomationDefinition, String)> {
    let val = extract_json_object(raw)?;
    let now = Utc::now();

    let name = val
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AI Household Flow")
        .chars()
        .take(80)
        .collect::<String>();

    let description = val
        .get("description")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let explanation = val
        .get("explanation")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("Compiled \"{name}\" using Sentinel AI."));

    let triggers: Vec<AutomationTrigger> =
        serde_json::from_value(val.get("triggers")?.clone()).ok()?;
    let conditions: Vec<AutomationCondition> = val
        .get("conditions")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let mut actions: Vec<AutomationAction> =
        serde_json::from_value(val.get("actions")?.clone()).ok()?;

    // Normalize any legacy LLM-emitted command aliases to canonical Command Bus descriptors
    for act in &mut actions {
        if let AutomationAction::InvokeCommand {
            command_name,
            input,
            ..
        } = act
        {
            match command_name.as_str() {
                "climate.set_target_temp" => {
                    *command_name = "climate.set_target_temperature".to_string();
                }
                "camera.play_tts" => {
                    *command_name = "camera.speak".to_string();
                }
                "light.set_state" => {
                    if input.get("hue").is_some()
                        || input.get("x").is_some()
                        || input.get("r").is_some()
                        || input.get("hex").is_some()
                    {
                        *command_name = "light.set_color".to_string();
                    } else if input.get("color_temp_k").is_some() || input.get("mirek").is_some() {
                        *command_name = "light.set_color_temp".to_string();
                    } else if input.get("brightness").is_some() {
                        *command_name = "light.set_brightness".to_string();
                    } else {
                        *command_name = "switch.set_state".to_string();
                    }
                    if let Some(obj) = input.as_object_mut()
                        && command_name != "switch.set_state"
                    {
                        obj.remove("on");
                    }
                }
                _ => {}
            }
        }
    }

    if triggers.is_empty() || actions.is_empty() {
        return None;
    }

    // Verify all referenced resource_ids actually belong to the household
    let valid_ids: std::collections::HashSet<ResourceId> = resources.iter().map(|r| r.id).collect();
    for tr in &triggers {
        match tr {
            AutomationTrigger::Event {
                resource_id: Some(id),
                ..
            } if !valid_ids.contains(id) => return None,
            AutomationTrigger::StateTransition { resource_id, .. }
                if !valid_ids.contains(resource_id) =>
            {
                return None;
            }
            _ => {}
        }
    }
    for act in &actions {
        if let AutomationAction::InvokeCommand {
            resource_id: Some(id),
            ..
        } = act
            && !valid_ids.contains(id)
        {
            return None;
        }
    }

    Some((
        AutomationDefinition {
            id: AutomationId::new(),
            name,
            description,
            enabled: true,
            triggers,
            conditions,
            actions,
            policy: ExecutionPolicy {
                max_concurrency: 1,
                cooldown_seconds: 30,
                debounce_seconds: 0,
                max_chain_depth: 4,
                on_failure: FailurePolicy::Stop,
            },
            created_at: now,
            updated_at: now,
        },
        explanation,
    ))
}

fn find_best_resource<'a>(
    prompt_lower: &str,
    resources: &'a [Resource],
    preferred_kinds: &[ResourceKind],
) -> Option<&'a Resource> {
    let candidates: Vec<&Resource> = if preferred_kinds.is_empty() {
        resources.iter().collect()
    } else {
        let filtered: Vec<&Resource> = resources
            .iter()
            .filter(|r| preferred_kinds.contains(&r.kind))
            .collect();
        if filtered.is_empty() {
            resources.iter().collect()
        } else {
            filtered
        }
    };

    let mut best: Option<(&Resource, i32)> = None;
    for r in &candidates {
        let name_lower = r.name.to_ascii_lowercase();
        let mut score = 0;
        if prompt_lower.contains(&name_lower) {
            score += 12;
        }
        for tok in name_lower
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|t| t.len() >= 3)
        {
            if matches!(
                tok,
                "the" | "and" | "hue" | "lifx" | "unifi" | "cam" | "light" | "lights"
            ) {
                continue;
            }
            if prompt_lower.contains(tok) {
                score += 4;
            }
        }
        if score > best.map(|(_, s)| s).unwrap_or(0) {
            best = Some((*r, score));
        }
    }
    best.map(|(r, _)| r).or_else(|| candidates.first().copied())
}

fn parse_clock_hhmm(lower: &str) -> Option<String> {
    let bytes = lower.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    while i < len {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
            let h_str = &lower[start..i];
            let mut m_val: u32 = 0;
            let mut has_colon = false;
            if i < len && bytes[i] == b':' {
                has_colon = true;
                i += 1;
                let m_start = i;
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if let Ok(m) = lower[m_start..i].parse::<u32>() {
                    m_val = m;
                }
            }
            // Check optional spaces then am/pm
            let mut j = i;
            while j < len && bytes[j] == b' ' {
                j += 1;
            }
            let am_pm = if j + 2 <= len && (&lower[j..j + 2] == "am" || &lower[j..j + 2] == "pm") {
                Some(&lower[j..j + 2])
            } else {
                None
            };
            if (has_colon || am_pm.is_some())
                && let Ok(mut h) = h_str.parse::<u32>()
            {
                if let Some(mer) = am_pm {
                    if mer == "pm" && h < 12 {
                        h += 12;
                    } else if mer == "am" && h == 12 {
                        h = 0;
                    }
                }
                if h <= 23 && m_val <= 59 {
                    return Some(format!("{h:02}:{m_val:02}"));
                }
            }
        } else {
            i += 1;
        }
    }
    None
}

fn parse_duration_minutes(lower: &str) -> Option<u64> {
    for marker in ["for ", "after "] {
        if let Some(pos) = lower.find(marker) {
            let rest = &lower[pos + marker.len()..];
            let parts: Vec<&str> = rest.split_whitespace().take(3).collect();
            if parts.len() >= 2
                && let Ok(n) = parts[0].parse::<u64>()
            {
                let unit = parts[1].trim_matches(|c: char| !c.is_ascii_alphabetic());
                if unit.starts_with("min") {
                    return Some(n.clamp(1, 360));
                }
                if unit.starts_with("hour") || unit == "hr" || unit == "hrs" {
                    return Some((n * 60).clamp(1, 720));
                }
            }
        }
    }
    None
}

fn parse_number_after_keywords(lower: &str, keywords: &[&str]) -> Option<f64> {
    for kw in keywords {
        if let Some(pos) = lower.find(kw) {
            let rest = &lower[pos + kw.len()..];
            for token in rest.split_whitespace().take(4) {
                let cleaned = token.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
                if !cleaned.is_empty()
                    && let Ok(num) = cleaned.parse::<f64>()
                {
                    return Some(num);
                }
            }
        }
    }
    None
}

fn extract_color_hs(lower: &str) -> Option<(&'static str, f64, f64)> {
    if lower.contains("red") {
        Some(("Red", 0.0, 100.0))
    } else if lower.contains("blue") {
        Some(("Blue", 220.0, 90.0))
    } else if lower.contains("green") {
        Some(("Green", 140.0, 90.0))
    } else if lower.contains("purple") || lower.contains("violet") {
        Some(("Purple", 270.0, 85.0))
    } else if lower.contains("orange") || lower.contains("amber") {
        Some(("Amber", 30.0, 95.0))
    } else if lower.contains("pink") || lower.contains("magenta") {
        Some(("Pink", 330.0, 85.0))
    } else {
        None
    }
}

pub(crate) fn compile_automation_locally(
    prompt: &str,
    resources: &[Resource],
    warnings: &mut Vec<String>,
) -> (AutomationDefinition, String) {
    let lower = prompt.to_ascii_lowercase();
    let now = Utc::now();

    let mut triggers: Vec<AutomationTrigger> = Vec::new();
    let mut conditions: Vec<AutomationCondition> = Vec::new();
    let mut actions: Vec<AutomationAction> = Vec::new();
    let mut summary_parts: Vec<String> = Vec::new();

    // 1. Trigger resolution
    let is_camera_event = lower.contains("person")
        || lower.contains("vehicle")
        || lower.contains("car ")
        || lower.contains("motion")
        || lower.contains("doorbell")
        || lower.contains("package");

    if is_camera_event {
        let cam = find_best_resource(&lower, resources, &[ResourceKind::Camera]);
        let ev_type = if lower.contains("doorbell") {
            "doorbell.ring"
        } else if lower.contains("person") {
            "person.detected"
        } else if lower.contains("vehicle") || lower.contains("car ") {
            "vehicle.detected"
        } else {
            "motion.detected"
        };
        triggers.push(AutomationTrigger::Event {
            event_type: ev_type.into(),
            resource_id: cam.map(|c| c.id),
        });
        summary_parts.push(format!(
            "Triggers on `{ev_type}`{}",
            cam.map(|c| format!(" ({})", c.name)).unwrap_or_default()
        ));
    } else if lower.contains("sunset") && !lower.contains("after sunset") {
        let offset = if lower.contains("before sunset") {
            let mins = parse_number_after_keywords(&lower, &["every", "at", " "])
                .map(|n| n as i32)
                .filter(|&m| m > 0 && m <= 120)
                .unwrap_or(30);
            format!("sunset-{mins}m")
        } else {
            "sunset".to_string()
        };
        triggers.push(AutomationTrigger::Schedule {
            expression: offset.clone(),
        });
        summary_parts.push(format!("Triggers at `{offset}`"));
    } else if lower.contains("sunrise") && !lower.contains("after sunrise") {
        triggers.push(AutomationTrigger::Schedule {
            expression: "sunrise".into(),
        });
        summary_parts.push("Triggers at sunrise".into());
    } else if let Some(hhmm) = parse_clock_hhmm(&lower) {
        let days = if lower.contains("weekday") {
            "@mon,tue,wed,thu,fri"
        } else if lower.contains("weekend") {
            "@sat,sun"
        } else {
            ""
        };
        let expr = format!("local:{hhmm}{days}");
        triggers.push(AutomationTrigger::Schedule {
            expression: expr.clone(),
        });
        summary_parts.push(format!("Scheduled at `{expr}`"));
    } else if lower.contains("temperature") || lower.contains("temp") || lower.contains("humidity")
    {
        let therm = find_best_resource(
            &lower,
            resources,
            &[ResourceKind::Thermostat, ResourceKind::Sensor],
        );
        triggers.push(AutomationTrigger::Event {
            event_type: "thermostat.updated".into(),
            resource_id: therm.map(|t| t.id),
        });
        if let Some(t) = therm {
            let is_hum = lower.contains("humidity");
            let field = if is_hum {
                "humidity_pct"
            } else {
                "current_temp_f"
            };
            let op = if lower.contains("below") || lower.contains("under") || lower.contains("drop")
            {
                CompareOp::Lt
            } else {
                CompareOp::Gt
            };
            let threshold =
                parse_number_after_keywords(&lower, &["below", "under", "above", "over"])
                    .unwrap_or(if is_hum { 60.0 } else { 66.0 });
            conditions.push(AutomationCondition::ResourceStateCompare {
                resource_id: t.id,
                field: field.into(),
                op,
                value: json!(threshold),
            });
            summary_parts.push(format!("Checks {} {field} threshold {threshold}", t.name));
        }
    } else {
        triggers.push(AutomationTrigger::Schedule {
            expression: "sunset".into(),
        });
        summary_parts.push("Defaults to sunset schedule (editable in Flow Studio)".into());
    }

    // 2. Time-of-day / night condition
    if lower.contains("after sunset") || lower.contains("at night") || lower.contains("nighttime") {
        conditions.push(AutomationCondition::TimeWindow {
            start_hhmm: "18:00".into(),
            end_hhmm: "06:30".into(),
        });
        summary_parts.push("only at night (18:00–06:30)".into());
    } else if lower.contains("during the day") || lower.contains("daytime") {
        conditions.push(AutomationCondition::TimeWindow {
            start_hhmm: "07:00".into(),
            end_hhmm: "19:00".into(),
        });
        summary_parts.push("only during daytime".into());
    }

    // 3. Action resolution
    let wants_thermostat = lower.contains("thermostat")
        || lower.contains("heat to")
        || lower.contains("cool to")
        || lower.contains("hvac");
    let wants_doorbell_msg =
        lower.contains("doorbell") && (lower.contains("show ") || lower.contains("message"));
    let wants_light = lower.contains("light")
        || lower.contains("porch")
        || lower.contains("lamp")
        || lower.contains("sconce")
        || lower.contains("patio")
        || (!wants_thermostat && !wants_doorbell_msg);

    if wants_thermostat {
        let therm = find_best_resource(&lower, resources, &[ResourceKind::Thermostat]);
        let target_f = parse_number_after_keywords(
            &lower,
            &[
                "set thermostat to",
                "thermostat to",
                "heat to",
                "cool to",
                "to",
            ],
        )
        .unwrap_or(68.0)
        .clamp(50.0, 85.0);
        actions.push(AutomationAction::InvokeCommand {
            command_name: "climate.set_target_temperature".into(),
            resource_id: therm.map(|t| t.id),
            input: json!({ "target_temp_f": target_f }),
        });
        summary_parts.push(format!(
            "sets {} to {target_f:.0}°F",
            therm.map(|t| t.name.as_str()).unwrap_or("thermostat")
        ));
    }

    if wants_doorbell_msg {
        let cam = find_best_resource(&lower, resources, &[ResourceKind::Camera]);
        actions.push(AutomationAction::InvokeCommand {
            command_name: "camera.set_lcd_message".into(),
            resource_id: cam.map(|c| c.id),
            input: json!({
                "message_type": "CUSTOM_MESSAGE",
                "text": "Welcome! Be right there.",
                "duration_minutes": 1
            }),
        });
        summary_parts.push("displays doorbell LCD message".into());
    }

    if wants_light {
        let light = find_best_resource(
            &lower,
            resources,
            &[
                ResourceKind::Light,
                ResourceKind::LightGroup,
                ResourceKind::Switch,
            ],
        );
        let turn_off = lower.contains("turn off")
            || lower.contains("shut off")
            || lower.contains("switch off")
            || lower.contains("lights off");
        let color = extract_color_hs(&lower);
        let warm_white = lower.contains("warm white") || lower.contains("incandescent");
        let brightness = parse_number_after_keywords(&lower, &["brightness", "dim to", "at"])
            .filter(|&v| (1.0..=100.0).contains(&v))
            .map(|v| v.round() as u32);

        if turn_off && color.is_none() {
            actions.push(AutomationAction::InvokeCommand {
                command_name: "switch.set_state".into(),
                resource_id: light.map(|l| l.id),
                input: json!({ "on": false }),
            });
            summary_parts.push(format!(
                "turns off {}",
                light.map(|l| l.name.as_str()).unwrap_or("light")
            ));
        } else {
            let (cmd_name, mut input) = if let Some((cname, hue, sat)) = color {
                summary_parts.push(format!(
                    "sets {} to {cname}",
                    light.map(|l| l.name.as_str()).unwrap_or("light")
                ));
                ("light.set_color", json!({ "hue": hue, "saturation": sat }))
            } else if warm_white {
                summary_parts.push(format!(
                    "turns on {} (warm white)",
                    light.map(|l| l.name.as_str()).unwrap_or("light")
                ));
                ("light.set_color_temp", json!({ "color_temp_k": 2700 }))
            } else if let Some(bri) = brightness {
                summary_parts.push(format!(
                    "sets {} to {bri}%",
                    light.map(|l| l.name.as_str()).unwrap_or("light")
                ));
                ("light.set_brightness", json!({ "brightness": bri }))
            } else {
                summary_parts.push(format!(
                    "turns on {}",
                    light.map(|l| l.name.as_str()).unwrap_or("light")
                ));
                ("switch.set_state", json!({ "on": true }))
            };
            if let Some(bri) = brightness
                && (cmd_name == "light.set_color" || cmd_name == "light.set_color_temp")
            {
                input["brightness"] = json!(bri);
            }
            actions.push(AutomationAction::InvokeCommand {
                command_name: cmd_name.into(),
                resource_id: light.map(|l| l.id),
                input,
            });

            if let Some(mins) = parse_duration_minutes(&lower) {
                actions.push(AutomationAction::Delay {
                    duration_ms: mins * 60_000,
                });
                let revert_input = if lower.contains("back to warm") {
                    json!({ "color_temp_k": 2700 })
                } else {
                    json!({ "on": false })
                };
                actions.push(AutomationAction::InvokeCommand {
                    command_name: if lower.contains("back to warm") {
                        "light.set_color_temp"
                    } else {
                        "switch.set_state"
                    }
                    .into(),
                    resource_id: light.map(|l| l.id),
                    input: revert_input,
                });
                summary_parts.push(format!("then reverts after {mins} min"));
            }
        }
    }

    if resources.is_empty() {
        warnings.push(
            "No connected devices found yet — bind target devices in Flow Studio before saving."
                .into(),
        );
    }

    let short_name: String = prompt
        .trim()
        .chars()
        .take(56)
        .collect::<String>()
        .trim_end_matches('.')
        .to_string();
    let name = if short_name.is_empty() {
        "Smart Household Automation".to_string()
    } else {
        short_name
    };

    let def = AutomationDefinition {
        id: AutomationId::new(),
        name,
        description: Some(format!("Generated from: \"{}\"", prompt.trim())),
        enabled: true,
        triggers,
        conditions,
        actions,
        policy: ExecutionPolicy {
            max_concurrency: 1,
            cooldown_seconds: 30,
            debounce_seconds: 0,
            max_chain_depth: 4,
            on_failure: FailurePolicy::Stop,
        },
        created_at: now,
        updated_at: now,
    };

    (def, summary_parts.join(" · "))
}

pub(crate) fn evaluate_proactive_insights(
    now: DateTime<Utc>,
    local_hour: u32,
    resources: &[Resource],
    maintenance_tasks: &[sentinel_core::HouseMaintenanceTask],
    runs: &[sentinel_core::AutomationRun],
    recent_events: &[sentinel_core::DomainEvent],
) -> Vec<ProactiveInsight> {
    let mut insights: Vec<ProactiveInsight> = Vec::new();

    // 1. House Registry overdue & upcoming maintenance tasks
    for task in maintenance_tasks {
        if task.status.eq_ignore_ascii_case("completed")
            || task.status.eq_ignore_ascii_case("dismissed")
        {
            continue;
        }
        let Some(due) = task.next_due_at else {
            continue;
        };
        let days_delta = (due - now).num_days();
        if days_delta < 0 {
            let overdue_days = -days_delta;
            insights.push(ProactiveInsight {
                id: format!("maint-overdue-{}", task.id),
                severity: if overdue_days >= 14 {
                    "critical"
                } else {
                    "warning"
                }
                .into(),
                category: "maintenance".into(),
                title: format!("Maintenance overdue: {}", task.title),
                detail: format!(
                    "{} is {overdue_days} day{} overdue.",
                    task.asset_name.as_deref().unwrap_or("House equipment"),
                    if overdue_days == 1 { "" } else { "s" }
                ),
                detected_at: now,
                resource_id: None,
                actions: vec![
                    ProactiveInsightAction {
                        label: "Open Asset & Manual".into(),
                        kind: "navigate".into(),
                        href: Some(format!("/house/assets/{}", task.asset_id)),
                        command_name: None,
                        resource_id: None,
                        input: None,
                        prompt: None,
                    },
                    ProactiveInsightAction {
                        label: "3D Shutoffs".into(),
                        kind: "navigate".into(),
                        href: Some("/house/twin?xray=shutoffs".into()),
                        command_name: None,
                        resource_id: None,
                        input: None,
                        prompt: None,
                    },
                ],
            });
        } else if days_delta <= 14 {
            insights.push(ProactiveInsight {
                id: format!("maint-soon-{}", task.id),
                severity: "info".into(),
                category: "maintenance".into(),
                title: format!("Upcoming maintenance: {}", task.title),
                detail: format!(
                    "{} is due in {} day{}.",
                    task.asset_name.as_deref().unwrap_or("House equipment"),
                    days_delta.max(1),
                    if days_delta <= 1 { "" } else { "s" }
                ),
                detected_at: now,
                resource_id: None,
                actions: vec![ProactiveInsightAction {
                    label: "View Equipment".into(),
                    kind: "navigate".into(),
                    href: Some(format!("/house/assets/{}", task.asset_id)),
                    command_name: None,
                    resource_id: None,
                    input: None,
                    prompt: None,
                }],
            });
        }
    }

    // 2. Offline / Unreachable critical devices (cameras, thermostats, bridges)
    let offline_cams: Vec<&Resource> = resources
        .iter()
        .filter(|r| {
            r.kind == ResourceKind::Camera
                && matches!(
                    r.health,
                    ResourceHealth::Unreachable | ResourceHealth::Degraded
                )
        })
        .collect();
    if !offline_cams.is_empty() {
        let names = offline_cams
            .iter()
            .take(3)
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        insights.push(ProactiveInsight {
            id: "offline-cameras".into(),
            severity: "critical".into(),
            category: "devices".into(),
            title: format!(
                "{} security camera{} offline",
                offline_cams.len(),
                if offline_cams.len() == 1 { "" } else { "s" }
            ),
            detail: format!("Check PoE/network connectivity for: {names}."),
            detected_at: now,
            resource_id: offline_cams.first().map(|c| c.id),
            actions: vec![ProactiveInsightAction {
                label: "Inspect Cameras".into(),
                kind: "navigate".into(),
                href: Some("/cameras".into()),
                command_name: None,
                resource_id: None,
                input: None,
                prompt: None,
            }],
        });
    }

    // 3. Climate & Humidity Drift (mold/comfort guardrails)
    for r in resources
        .iter()
        .filter(|r| matches!(r.kind, ResourceKind::Thermostat | ResourceKind::Sensor))
    {
        let hum = r
            .state
            .get("humidity_pct")
            .or_else(|| r.state.get("humidity"))
            .and_then(Value::as_f64);
        if let Some(h) = hum
            && h >= 62.0
        {
            insights.push(ProactiveInsight {
                id: format!("high-humidity-{}", r.id),
                severity: if h >= 70.0 { "warning" } else { "info" }.into(),
                category: "climate".into(),
                title: format!("Elevated humidity in {} ({h:.0}%)", r.name),
                detail:
                    "Sustained indoor humidity above 62% can encourage condensation or musty air."
                        .into(),
                detected_at: now,
                resource_id: Some(r.id),
                actions: vec![
                    ProactiveInsightAction {
                        label: "Open Climate".into(),
                        kind: "navigate".into(),
                        href: Some("/climate".into()),
                        command_name: None,
                        resource_id: None,
                        input: None,
                        prompt: None,
                    },
                    ProactiveInsightAction {
                        label: "Auto-Dehumidify Rule".into(),
                        kind: "compile_automation".into(),
                        href: Some("/automations".into()),
                        command_name: None,
                        resource_id: None,
                        input: None,
                        prompt: Some(format!(
                            "When humidity in {} goes above 60%, turn on dehumidifier",
                            r.name
                        )),
                    },
                ],
            });
        }
        let temp = r
            .state
            .get("current_temp_f")
            .or_else(|| r.state.get("current_temperature_f"))
            .and_then(Value::as_f64);
        if let Some(t) = temp
            && !(58.0..=81.0).contains(&t)
        {
            insights.push(ProactiveInsight {
                id: format!("temp-drift-{}", r.id),
                severity: "warning".into(),
                category: "climate".into(),
                title: format!("Unusual indoor temperature: {} at {t:.0}°F", r.name),
                detail: "Indoor reading is outside the normal 58–81°F comfort band — verify HVAC mode or open windows."
                    .into(),
                detected_at: now,
                resource_id: Some(r.id),
                actions: vec![ProactiveInsightAction {
                    label: "Adjust Thermostat".into(),
                    kind: "navigate".into(),
                    href: Some("/climate".into()),
                    command_name: None,
                    resource_id: None,
                    input: None,
                    prompt: None,
                }],
            });
        }
    }

    // 4. Late-night lights left ON (between 11 PM and 5 AM local) with 1-click turn-off action
    if !(5..23).contains(&local_hour) {
        let lit_lights: Vec<&Resource> = resources
            .iter()
            .filter(|r| {
                matches!(r.kind, ResourceKind::Light | ResourceKind::LightGroup)
                    && r.state.get("on").and_then(Value::as_bool).unwrap_or(false)
            })
            .collect();
        if let Some(first_lit) = lit_lights.first() {
            let names = lit_lights
                .iter()
                .take(3)
                .map(|l| l.name.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            insights.push(ProactiveInsight {
                id: "late-night-lights-on".into(),
                severity: "info".into(),
                category: "lighting".into(),
                title: format!(
                    "{} light{} still on late at night",
                    lit_lights.len(),
                    if lit_lights.len() == 1 { "" } else { "s" }
                ),
                detail: format!("Currently lit: {names}."),
                detected_at: now,
                resource_id: Some(first_lit.id),
                actions: vec![
                    ProactiveInsightAction {
                        label: format!("Turn Off {}", first_lit.name),
                        kind: "command".into(),
                        href: None,
                        command_name: Some("switch.set_state".into()),
                        resource_id: Some(first_lit.id),
                        input: Some(json!({ "on": false })),
                        prompt: None,
                    },
                    ProactiveInsightAction {
                        label: "Schedule Auto-Off".into(),
                        kind: "compile_automation".into(),
                        href: Some("/automations".into()),
                        command_name: None,
                        resource_id: None,
                        input: None,
                        prompt: Some(format!(
                            "Turn off {} every night at 11:30pm",
                            first_lit.name
                        )),
                    },
                ],
            });
        }
    }

    // 5. Recent failing automation runs
    let failed_runs: Vec<&sentinel_core::AutomationRun> = runs
        .iter()
        .filter(|r| {
            r.status == AutomationRunStatus::Failed && (now - r.started_at) < Duration::hours(24)
        })
        .collect();
    if !failed_runs.is_empty() {
        let first = failed_runs[0];
        insights.push(ProactiveInsight {
            id: format!("failed-automation-{}", first.automation_id),
            severity: "warning".into(),
            category: "automations".into(),
            title: format!(
                "{} automation run{} failed in last 24h",
                failed_runs.len(),
                if failed_runs.len() == 1 { "" } else { "s" }
            ),
            detail: format!(
                "Most recent: \"{}\" — {}",
                first.automation_name, first.summary
            ),
            detected_at: first.started_at,
            resource_id: None,
            actions: vec![ProactiveInsightAction {
                label: "Open Flow Studio".into(),
                kind: "navigate".into(),
                href: Some("/automations".into()),
                command_name: None,
                resource_id: None,
                input: None,
                prompt: None,
            }],
        });
    }

    // 6. Security activity summary if notable smart detections occurred in last 4 hours
    let recent_smart = recent_events
        .iter()
        .filter(|e| {
            (e.event_type == "smart.detected" || e.event_type == "doorbell.ring")
                && (now - e.timestamp) < Duration::hours(4)
        })
        .count();
    if recent_smart >= 4 {
        insights.push(ProactiveInsight {
            id: "recent-camera-activity".into(),
            severity: "info".into(),
            category: "security".into(),
            title: format!("{recent_smart} smart camera detections in the last 4 hours"),
            detail: "Review detections spatially on your 3D House Replay timeline with hover clip previews."
                .into(),
            detected_at: now,
            resource_id: None,
            actions: vec![ProactiveInsightAction {
                label: "Open 3D House".into(),
                kind: "navigate".into(),
                href: Some("/house/twin".into()),
                command_name: None,
                resource_id: None,
                input: None,
                prompt: None,
            }],
        });
    }

    // Sort by severity: critical -> warning -> info
    insights.sort_by_key(|i| match i.severity.as_str() {
        "critical" => 0,
        "warning" => 1,
        _ => 2,
    });

    insights
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use sentinel_core::{
        AppleHomeMode, Capability, CapabilityKind, HouseMaintenanceTask, IntegrationInstanceId,
        TrustState,
    };

    fn sample_resources() -> Vec<Resource> {
        let now = Utc::now();
        let inst = IntegrationInstanceId::new();
        vec![
            Resource {
                id: ResourceId::new(),
                integration_instance_id: inst,
                external_id: "light-porch".into(),
                name: "Front Porch Sconce".into(),
                kind: ResourceKind::Light,
                manufacturer: Some("Philips Hue".into()),
                model: None,
                firmware_version: None,
                health: ResourceHealth::Healthy,
                trust_state: TrustState::Authorized,
                apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![
                    Capability::new(CapabilityKind::Switchable),
                    Capability::new(CapabilityKind::ColorControl),
                ],
                state: json!({ "on": true, "brightness": 100 }),
                metadata: BTreeMap::new(),
                last_seen_at: Some(now),
                created_at: now,
                updated_at: now,
            },
            Resource {
                id: ResourceId::new(),
                integration_instance_id: inst,
                external_id: "cam-front".into(),
                name: "Front Porch Camera".into(),
                kind: ResourceKind::Camera,
                manufacturer: Some("Ubiquiti".into()),
                model: None,
                firmware_version: None,
                health: ResourceHealth::Unreachable,
                trust_state: TrustState::Authorized,
                apple_home_mode: AppleHomeMode::BridgedBySentinel,
                capabilities: vec![Capability::new(CapabilityKind::Streamable)],
                state: json!({}),
                metadata: BTreeMap::new(),
                last_seen_at: Some(now),
                created_at: now,
                updated_at: now,
            },
            Resource {
                id: ResourceId::new(),
                integration_instance_id: inst,
                external_id: "therm-1".into(),
                name: "Main Thermostat".into(),
                kind: ResourceKind::Thermostat,
                manufacturer: Some("Ecobee".into()),
                model: None,
                firmware_version: None,
                health: ResourceHealth::Healthy,
                trust_state: TrustState::Authorized,
                apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![Capability::new(CapabilityKind::ClimateControl)],
                state: json!({ "current_temp_f": 70, "humidity_pct": 68 }),
                metadata: BTreeMap::new(),
                last_seen_at: Some(now),
                created_at: now,
                updated_at: now,
            },
        ]
    }

    #[test]
    fn compiles_person_after_sunset_red_porch_with_auto_revert() {
        let resources = sample_resources();
        let mut warnings = Vec::new();
        let (def, expl) = compile_automation_locally(
            "When a person is detected on the front camera after sunset, set the Front Porch Sconce to red for 10 minutes",
            &resources,
            &mut warnings,
        );
        assert_eq!(def.triggers.len(), 1);
        assert!(matches!(
            &def.triggers[0],
            AutomationTrigger::Event { event_type, resource_id }
                if event_type == "person.detected" && *resource_id == Some(resources[1].id)
        ));
        assert_eq!(def.conditions.len(), 1);
        assert!(matches!(
            def.conditions[0],
            AutomationCondition::TimeWindow { .. }
        ));
        assert_eq!(def.actions.len(), 3);
        assert!(matches!(
            def.actions[1],
            AutomationAction::Delay {
                duration_ms: 600_000
            }
        ));
        assert!(expl.contains("Red"));
    }

    #[test]
    fn evaluates_proactive_insights_across_domains() {
        let now = Utc::now();
        let resources = sample_resources();
        let tasks = vec![HouseMaintenanceTask {
            id: "t1".into(),
            asset_id: "hvac-air-handler".into(),
            asset_name: Some("HVAC Air Handler".into()),
            title: "Replace MERV-13 Air Filter".into(),
            description: None,
            recurrence_days: Some(90),
            recurrence_rule: None,
            last_completed_at: None,
            next_due_at: Some(now - Duration::days(20)),
            status: "open".into(),
            created_at: now,
            updated_at: now,
        }];
        let insights = evaluate_proactive_insights(now, 23, &resources, &tasks, &[], &[]);
        assert!(
            insights
                .iter()
                .any(|i| i.id == "maint-overdue-t1" && i.severity == "critical")
        );
        assert!(
            insights
                .iter()
                .any(|i| i.id == "offline-cameras" && i.severity == "critical")
        );
        assert!(insights.iter().any(|i| i.category == "climate"));
        assert!(insights.iter().any(|i| i.id == "late-night-lights-on"));
    }
}
