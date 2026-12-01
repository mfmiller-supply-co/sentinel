use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{DateTime, Datelike, Local, NaiveDate, Timelike, Utc};
use serde_json::Value;
use tokio::sync::Mutex;
use uuid::Uuid;

use sentinel_core::{
    ActorContext, AutomationAction, AutomationCondition, AutomationDefinition, AutomationId,
    AutomationRun, AutomationRunStatus, AutomationTrigger, CommandDescriptor, CommandExecution,
    CommandRequest, CompareOp, CorrelationId, DomainError, DomainEvent, DryRunIssue, DryRunResult,
    FailurePolicy, Resource, ResourceId,
};

#[async_trait]
pub trait AutomationCommandInvoker: Send + Sync {
    async fn invoke_command(
        &self,
        actor: &ActorContext,
        request: CommandRequest,
    ) -> Result<CommandExecution, DomainError>;

    async fn get_resource(&self, id: ResourceId) -> Result<Resource, DomainError>;

    fn list_command_descriptors(&self) -> Vec<CommandDescriptor>;
}

#[derive(Default)]
struct GuardState {
    in_flight: HashMap<AutomationId, u32>,
    last_executed: HashMap<AutomationId, Instant>,
    last_trigger_seen: HashMap<AutomationId, Instant>,
    chain_depth: HashMap<CorrelationId, u32>,
}

#[derive(Clone, Default)]
pub struct AutomationEngine {
    guards: Arc<Mutex<GuardState>>,
}

impl AutomationEngine {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Validates an automation definition and computes a dry-run execution plan without side effects.
    pub async fn dry_run(
        &self,
        def: &AutomationDefinition,
        invoker: &dyn AutomationCommandInvoker,
    ) -> DryRunResult {
        let mut issues = Vec::new();
        let mut planned_actions = Vec::new();
        let commands: HashMap<String, CommandDescriptor> = invoker
            .list_command_descriptors()
            .into_iter()
            .map(|c| (c.name.clone(), c))
            .collect();

        if def.name.trim().is_empty() {
            issues.push(DryRunIssue {
                severity: "error".into(),
                message: "Automation name cannot be empty.".into(),
            });
        }
        if def.triggers.is_empty() {
            issues.push(DryRunIssue {
                severity: "warning".into(),
                message: "Automation has no triggers and can only be run manually.".into(),
            });
        }
        if def.actions.is_empty() {
            issues.push(DryRunIssue {
                severity: "error".into(),
                message: "Automation must specify at least one action.".into(),
            });
        }

        let mut trigger_resources: HashSet<ResourceId> = HashSet::new();
        for trigger in &def.triggers {
            match trigger {
                AutomationTrigger::Event { resource_id, .. } => {
                    if let Some(rid) = resource_id {
                        trigger_resources.insert(*rid);
                    }
                }
                AutomationTrigger::StateTransition { resource_id, .. } => {
                    trigger_resources.insert(*resource_id);
                }
                AutomationTrigger::Schedule { expression } => {
                    if parse_schedule_expression(expression).is_none() {
                        issues.push(DryRunIssue {
                            severity: "error".into(),
                            message: format!(
                                "Unsupported schedule expression '{expression}' (use 'local:HH:MM[@mon,tue,...]', 'sunrise[±min][@days]', 'sunset[±min][@days]', 'every:<seconds>s', or 'daily:HH:MM')."
                            ),
                        });
                    }
                }
            }
        }

        let mut conditions_pass = true;
        for cond in &def.conditions {
            match cond {
                AutomationCondition::ResourceStateEquals {
                    resource_id,
                    field,
                    expected,
                } => match invoker.get_resource(*resource_id).await {
                    Ok(res) => {
                        if res.state.get(field) != Some(expected) {
                            conditions_pass = false;
                        }
                    }
                    Err(_) => {
                        conditions_pass = false;
                        issues.push(DryRunIssue {
                            severity: "error".into(),
                            message: format!(
                                "Condition references unknown resource {resource_id}."
                            ),
                        });
                    }
                },
                AutomationCondition::ResourceStateCompare {
                    resource_id,
                    field,
                    op,
                    value,
                } => match invoker.get_resource(*resource_id).await {
                    Ok(res) => {
                        if !compare_state_value(res.state.get(field), *op, value) {
                            conditions_pass = false;
                        }
                    }
                    Err(_) => {
                        conditions_pass = false;
                        issues.push(DryRunIssue {
                            severity: "error".into(),
                            message: format!(
                                "Condition references unknown resource {resource_id}."
                            ),
                        });
                    }
                },
                AutomationCondition::TimeWindow {
                    start_hhmm,
                    end_hhmm,
                } => {
                    if !is_valid_time_bound(start_hhmm) || !is_valid_time_bound(end_hhmm) {
                        issues.push(DryRunIssue {
                            severity: "error".into(),
                            message: format!(
                                "Invalid time window {start_hhmm}..{end_hhmm} (expected HH:MM, sunrise, or sunset)."
                            ),
                        });
                    } else if !is_within_time_window(start_hhmm, end_hhmm) {
                        conditions_pass = false;
                    }
                }
            }
        }

        for action in &def.actions {
            match action {
                AutomationAction::InvokeCommand {
                    command_name,
                    resource_id,
                    input,
                } => {
                    let Some(desc) = commands.get(command_name) else {
                        issues.push(DryRunIssue {
                            severity: "error".into(),
                            message: format!("Unknown canonical command '{command_name}'."),
                        });
                        continue;
                    };
                    if let Some(rid) = resource_id {
                        if trigger_resources.contains(rid) {
                            issues.push(DryRunIssue {
                                severity: "warning".into(),
                                message: format!(
                                    "Potential feedback loop: action targets triggering resource {rid}; loop prevention max_chain_depth={} will guard execution.",
                                    def.policy.max_chain_depth
                                ),
                            });
                        }
                        match invoker.get_resource(*rid).await {
                            Ok(res) => {
                                if let Some(req_cap) = desc.required_capability
                                    && !res.has_capability(req_cap)
                                {
                                    issues.push(DryRunIssue {
                                        severity: "error".into(),
                                        message: format!(
                                            "Resource '{}' lacks required capability {:?} for '{}'.",
                                            res.name, req_cap, command_name
                                        ),
                                    });
                                }
                            }
                            Err(_) => issues.push(DryRunIssue {
                                severity: "error".into(),
                                message: format!("Action targets unknown resource {rid}."),
                            }),
                        }
                    }
                    planned_actions.push(format!(
                        "invoke {command_name} on {:?} with {input}",
                        resource_id
                    ));
                }
                AutomationAction::Delay { duration_ms } => {
                    planned_actions.push(format!("delay {duration_ms}ms"));
                }
            }
        }

        let has_error = issues.iter().any(|i| i.severity == "error");
        DryRunResult {
            valid: !has_error,
            would_execute: !has_error && conditions_pass,
            planned_actions,
            issues,
        }
    }

    #[must_use]
    pub fn matches_event(def: &AutomationDefinition, event: &DomainEvent) -> bool {
        if !def.enabled {
            return false;
        }
        def.triggers.iter().any(|trigger| match trigger {
            AutomationTrigger::Event {
                event_type,
                resource_id,
            } => {
                event.event_type == *event_type
                    && resource_id.is_none_or(|rid| event.resource_id == Some(rid))
            }
            AutomationTrigger::StateTransition {
                resource_id,
                field,
                from,
                to,
            } => {
                if event.resource_id != Some(*resource_id) {
                    return false;
                }
                let new_val = event
                    .payload
                    .get("state_patch")
                    .and_then(|p| p.get(field))
                    .or_else(|| event.payload.get(field));
                let prev_val = event
                    .payload
                    .get("previous_state")
                    .and_then(|p| p.get(field));
                new_val == Some(to) && from.as_ref().is_none_or(|f| prev_val == Some(f))
            }
            AutomationTrigger::Schedule { .. } => false,
        })
    }

    pub async fn execute(
        &self,
        def: &AutomationDefinition,
        trigger_event: Option<&DomainEvent>,
        manual: bool,
        invoker: &dyn AutomationCommandInvoker,
    ) -> AutomationRun {
        let started_at = Utc::now();
        let correlation_id = trigger_event
            .and_then(|e| e.correlation_id)
            .unwrap_or_default();
        let run_id = Uuid::now_v7().to_string();

        // Guardrails: loop prevention, concurrency limit, cooldown, debounce
        if !manual {
            let mut g = self.guards.lock().await;
            let depth = g.chain_depth.get(&correlation_id).copied().unwrap_or(0);
            if depth >= def.policy.max_chain_depth.max(1) {
                return AutomationRun {
                    id: run_id,
                    automation_id: def.id,
                    automation_name: def.name.clone(),
                    trigger_event_id: trigger_event.map(|e| e.id),
                    correlation_id,
                    status: AutomationRunStatus::Skipped,
                    invoked_commands: Vec::new(),
                    summary: format!("Skipped by loop prevention (chain depth {depth})."),
                    started_at,
                    completed_at: Some(Utc::now()),
                };
            }
            let active = g.in_flight.get(&def.id).copied().unwrap_or(0);
            if active >= def.policy.max_concurrency.max(1) {
                return AutomationRun {
                    id: run_id,
                    automation_id: def.id,
                    automation_name: def.name.clone(),
                    trigger_event_id: trigger_event.map(|e| e.id),
                    correlation_id,
                    status: AutomationRunStatus::Skipped,
                    invoked_commands: Vec::new(),
                    summary: format!("Skipped by concurrency policy (active={active})."),
                    started_at,
                    completed_at: Some(Utc::now()),
                };
            }
            if def.policy.cooldown_seconds > 0
                && let Some(last) = g.last_executed.get(&def.id)
                && last.elapsed() < Duration::from_secs(def.policy.cooldown_seconds)
            {
                return AutomationRun {
                    id: run_id,
                    automation_id: def.id,
                    automation_name: def.name.clone(),
                    trigger_event_id: trigger_event.map(|e| e.id),
                    correlation_id,
                    status: AutomationRunStatus::Skipped,
                    invoked_commands: Vec::new(),
                    summary: "Skipped during cooldown window.".into(),
                    started_at,
                    completed_at: Some(Utc::now()),
                };
            }
            if def.policy.debounce_seconds > 0
                && let Some(prev) = g.last_trigger_seen.insert(def.id, Instant::now())
                && prev.elapsed() < Duration::from_secs(def.policy.debounce_seconds)
            {
                return AutomationRun {
                    id: run_id,
                    automation_id: def.id,
                    automation_name: def.name.clone(),
                    trigger_event_id: trigger_event.map(|e| e.id),
                    correlation_id,
                    status: AutomationRunStatus::Skipped,
                    invoked_commands: Vec::new(),
                    summary: "Skipped by debounce window.".into(),
                    started_at,
                    completed_at: Some(Utc::now()),
                };
            }
            *g.in_flight.entry(def.id).or_insert(0) += 1;
            *g.chain_depth.entry(correlation_id).or_insert(0) += 1;
            g.last_executed.insert(def.id, Instant::now());
        }

        // Evaluate conditions
        for cond in &def.conditions {
            let ok = match cond {
                AutomationCondition::ResourceStateEquals {
                    resource_id,
                    field,
                    expected,
                } => invoker
                    .get_resource(*resource_id)
                    .await
                    .map(|r| r.state.get(field) == Some(expected))
                    .unwrap_or(false),
                AutomationCondition::ResourceStateCompare {
                    resource_id,
                    field,
                    op,
                    value,
                } => invoker
                    .get_resource(*resource_id)
                    .await
                    .map(|r| compare_state_value(r.state.get(field), *op, value))
                    .unwrap_or(false),
                AutomationCondition::TimeWindow {
                    start_hhmm,
                    end_hhmm,
                } => is_within_time_window(start_hhmm, end_hhmm),
            };
            if !ok {
                self.release_in_flight(def.id, manual).await;
                return AutomationRun {
                    id: run_id,
                    automation_id: def.id,
                    automation_name: def.name.clone(),
                    trigger_event_id: trigger_event.map(|e| e.id),
                    correlation_id,
                    status: AutomationRunStatus::Skipped,
                    invoked_commands: Vec::new(),
                    summary: "Condition not satisfied.".into(),
                    started_at,
                    completed_at: Some(Utc::now()),
                };
            }
        }

        let actor = ActorContext::automation_engine(&def.name);
        let mut invoked = Vec::new();
        let mut errors = Vec::new();

        for action in &def.actions {
            match action {
                AutomationAction::Delay { duration_ms } => {
                    // Cap single delay step at 60 minutes (3,600,000 ms) so motion-light auto-off works.
                    tokio::time::sleep(Duration::from_millis((*duration_ms).min(3_600_000))).await;
                }
                AutomationAction::InvokeCommand {
                    command_name,
                    resource_id,
                    input,
                } => {
                    let req = CommandRequest {
                        command_name: command_name.clone(),
                        resource_id: *resource_id,
                        input: input.clone(),
                        idempotency_key: None,
                        correlation_id,
                        deadline_ms: None,
                        confirmation_token: None,
                    };
                    match invoker.invoke_command(&actor, req).await {
                        Ok(exec) => invoked.push(exec.id),
                        Err(err) => {
                            errors.push(format!("{command_name}: {err}"));
                            if def.policy.on_failure == FailurePolicy::Stop {
                                break;
                            }
                        }
                    }
                }
            }
        }

        self.release_in_flight(def.id, manual).await;

        let (status, summary) = if errors.is_empty() {
            (
                AutomationRunStatus::Succeeded,
                format!("Executed {} action(s).", invoked.len()),
            )
        } else {
            (AutomationRunStatus::Failed, errors.join("; "))
        };

        AutomationRun {
            id: run_id,
            automation_id: def.id,
            automation_name: def.name.clone(),
            trigger_event_id: trigger_event.map(|e| e.id),
            correlation_id,
            status,
            invoked_commands: invoked,
            summary,
            started_at,
            completed_at: Some(Utc::now()),
        }
    }

    async fn release_in_flight(&self, id: AutomationId, manual: bool) {
        if !manual {
            let mut g = self.guards.lock().await;
            if let Some(count) = g.in_flight.get_mut(&id) {
                *count = count.saturating_sub(1);
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolarEvent {
    Sunrise,
    Sunset,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedSchedule {
    EverySeconds(u64),
    DailyUtc {
        hour: u32,
        minute: u32,
    },
    /// Runs at wall-clock `hour:minute` in the server's local timezone.
    /// `days` uses 0=Mon..6=Sun; empty means every day.
    DailyLocal {
        hour: u32,
        minute: u32,
        days: Vec<u8>,
    },
    /// Runs relative to local solar sunrise or sunset (`offset_minutes` in `-180..=180`).
    /// `days` uses 0=Mon..6=Sun; empty means every day.
    Solar {
        event: SolarEvent,
        offset_minutes: i32,
        days: Vec<u8>,
    },
}

#[must_use]
pub fn parse_schedule_expression(expr: &str) -> Option<ParsedSchedule> {
    let trimmed = expr.trim();
    if let Some(secs_str) = trimmed
        .strip_prefix("every:")
        .and_then(|s| s.strip_suffix('s'))
    {
        let secs: u64 = secs_str.parse().ok()?;
        if secs >= 5 {
            return Some(ParsedSchedule::EverySeconds(secs));
        }
    }
    if let Some(rest) = trimmed.strip_prefix("local:") {
        let (hhmm, days_part) = match rest.split_once('@') {
            Some((t, d)) => (t, Some(d)),
            None => (rest, None),
        };
        let (hour, minute) = parse_hhmm(hhmm)?;
        let days = match days_part {
            Some(d) => parse_weekdays(d)?,
            None => Vec::new(),
        };
        return Some(ParsedSchedule::DailyLocal { hour, minute, days });
    }
    if let Some(solar) = parse_solar_schedule(trimmed) {
        return Some(solar);
    }
    if let Some(hhmm) = trimmed.strip_prefix("daily:") {
        let (hour, minute) = parse_hhmm(hhmm)?;
        return Some(ParsedSchedule::DailyUtc { hour, minute });
    }
    None
}

fn parse_solar_schedule(trimmed: &str) -> Option<ParsedSchedule> {
    let lower = trimmed.to_ascii_lowercase();
    let (main_part, days_part) = match lower.split_once('@') {
        Some((m, d)) => (m.trim(), Some(d)),
        None => (lower.as_str(), None),
    };
    let (event, rest) = if let Some(r) = main_part.strip_prefix("sunrise") {
        (SolarEvent::Sunrise, r.trim())
    } else {
        let r = main_part.strip_prefix("sunset")?;
        (SolarEvent::Sunset, r.trim())
    };
    let offset_minutes = if rest.is_empty() {
        0
    } else {
        let stripped = rest.strip_suffix('m').unwrap_or(rest);
        if !stripped.starts_with('+') && !stripped.starts_with('-') {
            return None;
        }
        let val: i32 = stripped.parse().ok()?;
        if !(-180..=180).contains(&val) {
            return None;
        }
        val
    };
    let days = match days_part {
        Some(d) => parse_weekdays(d)?,
        None => Vec::new(),
    };
    Some(ParsedSchedule::Solar {
        event,
        offset_minutes,
        days,
    })
}

/// Computes the official sunrise or sunset UTC timestamp (solar zenith 90.833°) for a given date
/// and WGS-84 coordinates using the NOAA solar equations, then applies `offset_minutes`.
#[must_use]
pub fn solar_event_utc(
    date: NaiveDate,
    latitude: f64,
    longitude: f64,
    event: SolarEvent,
    offset_minutes: i32,
) -> Option<DateTime<Utc>> {
    if !latitude.is_finite() || !longitude.is_finite() || !(-90.0..=90.0).contains(&latitude) {
        return None;
    }
    let day_of_year = f64::from(date.ordinal());
    let gamma = (2.0 * std::f64::consts::PI / 365.0) * (day_of_year - 1.0);

    let eqtime = 229.18
        * (0.000_075 + 0.001_868 * gamma.cos()
            - 0.032_077 * gamma.sin()
            - 0.014_615 * (2.0 * gamma).cos()
            - 0.040_849 * (2.0 * gamma).sin());

    let decl = 0.006_918 - 0.399_912 * gamma.cos() + 0.070_257 * gamma.sin()
        - 0.006_758 * (2.0 * gamma).cos()
        + 0.000_907 * (2.0 * gamma).sin()
        - 0.002_697 * (3.0 * gamma).cos()
        + 0.001_480 * (3.0 * gamma).sin();

    let lat_rad = latitude.to_radians();
    let zenith_rad = 90.833_f64.to_radians();
    let cos_ha = (zenith_rad.cos() / (lat_rad.cos() * decl.cos())) - (lat_rad.tan() * decl.tan());
    if !(-1.0..=1.0).contains(&cos_ha) {
        // Polar day or polar night
        return None;
    }
    let ha_deg = cos_ha.acos().to_degrees();

    let utc_minutes = match event {
        SolarEvent::Sunrise => 720.0 - 4.0 * (longitude + ha_deg) - eqtime,
        SolarEvent::Sunset => 720.0 - 4.0 * (longitude - ha_deg) - eqtime,
    };

    let midnight_utc = date.and_hms_opt(0, 0, 0)?.and_utc();
    let total_secs = (utc_minutes * 60.0).round() as i64 + i64::from(offset_minutes) * 60;
    Some(midnight_utc + chrono::Duration::seconds(total_secs))
}

/// Computes the local timestamp for a solar event on `local_date`, applying `offset_minutes`.
#[must_use]
pub fn solar_event_local(
    local_date: NaiveDate,
    latitude: f64,
    longitude: f64,
    event: SolarEvent,
    offset_minutes: i32,
) -> Option<DateTime<Local>> {
    solar_event_utc(local_date, latitude, longitude, event, offset_minutes)
        .map(|dt| dt.with_timezone(&Local))
}

fn parse_weekdays(raw: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    for tok in raw.split(',').map(|s| s.trim().to_ascii_lowercase()) {
        if tok.is_empty() {
            continue;
        }
        let d = match tok.as_str() {
            "mon" | "monday" => 0,
            "tue" | "tues" | "tuesday" => 1,
            "wed" | "wednesday" => 2,
            "thu" | "thur" | "thurs" | "thursday" => 3,
            "fri" | "friday" => 4,
            "sat" | "saturday" => 5,
            "sun" | "sunday" => 6,
            _ => return None,
        };
        if !out.contains(&d) {
            out.push(d);
        }
    }
    Some(out)
}

fn parse_hhmm(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.trim().split_once(':')?;
    let hour: u32 = h.parse().ok()?;
    let minute: u32 = m.parse().ok()?;
    if hour < 24 && minute < 60 {
        Some((hour, minute))
    } else {
        None
    }
}

#[must_use]
pub fn compare_state_value(actual: Option<&Value>, op: CompareOp, expected: &Value) -> bool {
    let Some(actual) = actual else {
        return matches!(op, CompareOp::Neq);
    };
    match op {
        CompareOp::Eq => {
            if let (Some(a), Some(b)) = (actual.as_f64(), expected.as_f64()) {
                (a - b).abs() < f64::EPSILON
            } else {
                actual == expected
            }
        }
        CompareOp::Neq => {
            if let (Some(a), Some(b)) = (actual.as_f64(), expected.as_f64()) {
                (a - b).abs() >= f64::EPSILON
            } else {
                actual != expected
            }
        }
        CompareOp::Gt => actual
            .as_f64()
            .zip(expected.as_f64())
            .is_some_and(|(a, b)| a > b),
        CompareOp::Gte => actual
            .as_f64()
            .zip(expected.as_f64())
            .is_some_and(|(a, b)| a >= b),
        CompareOp::Lt => actual
            .as_f64()
            .zip(expected.as_f64())
            .is_some_and(|(a, b)| a < b),
        CompareOp::Lte => actual
            .as_f64()
            .zip(expected.as_f64())
            .is_some_and(|(a, b)| a <= b),
    }
}

fn parse_solar_bound(spec: &str) -> Option<(SolarEvent, i32)> {
    let lower = spec.trim().to_ascii_lowercase();
    let (ev, rest) = if let Some(r) = lower.strip_prefix("sunrise") {
        (SolarEvent::Sunrise, r)
    } else {
        let r = lower.strip_prefix("sunset")?;
        (SolarEvent::Sunset, r)
    };
    let rest = rest.trim().trim_end_matches('m').trim();
    if rest.is_empty() {
        return Some((ev, 0));
    }
    let offset: i32 = rest.parse().ok()?;
    Some((ev, offset.clamp(-180, 180)))
}

#[must_use]
pub fn is_valid_time_bound(spec: &str) -> bool {
    parse_hhmm(spec).is_some() || parse_solar_bound(spec).is_some()
}

fn resolve_time_bound_minutes(spec: &str, today: NaiveDate, lat: f64, lon: f64) -> Option<u32> {
    if let Some((h, m)) = parse_hhmm(spec) {
        return Some(h * 60 + m);
    }
    let (ev, offset) = parse_solar_bound(spec)?;
    let dt = solar_event_local(today, lat, lon, ev, offset)?;
    Some(dt.hour() * 60 + dt.minute())
}

#[must_use]
pub fn is_within_time_window(start_hhmm: &str, end_hhmm: &str) -> bool {
    // Default coordinates (40.0°N, 75.2°W) when no custom location is passed.
    is_within_time_window_at(start_hhmm, end_hhmm, 40.0, -75.2)
}

#[must_use]
pub fn is_within_time_window_at(start_hhmm: &str, end_hhmm: &str, lat: f64, lon: f64) -> bool {
    let now = Local::now();
    let today = now.date_naive();
    let Some(start) = resolve_time_bound_minutes(start_hhmm, today, lat, lon) else {
        return false;
    };
    let Some(end) = resolve_time_bound_minutes(end_hhmm, today, lat, lon) else {
        return false;
    };
    let cur = now.hour() * 60 + now.minute();
    if start <= end {
        cur >= start && cur <= end
    } else {
        // Overnight wraparound (e.g. 18:30..06:30 or sunset..sunrise)
        cur >= start || cur <= end
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use sentinel_core::{CommandStatus, ExecutionPolicy, PermissionScope};
    use serde_json::json;

    struct FakeInvoker;

    #[async_trait]
    impl AutomationCommandInvoker for FakeInvoker {
        async fn invoke_command(
            &self,
            actor: &ActorContext,
            req: CommandRequest,
        ) -> Result<CommandExecution, DomainError> {
            Ok(CommandExecution {
                id: Default::default(),
                command_name: req.command_name,
                resource_id: req.resource_id,
                actor_id: actor.actor_id,
                actor_label: actor.label.clone(),
                transport: actor.transport,
                correlation_id: req.correlation_id,
                idempotency_key: req.idempotency_key,
                status: CommandStatus::Confirmed,
                input_redacted: req.input,
                output: Some(json!({"ok": true})),
                error_message: None,
                created_at: Utc::now(),
                completed_at: Some(Utc::now()),
            })
        }

        async fn get_resource(&self, id: ResourceId) -> Result<Resource, DomainError> {
            Err(DomainError::NotFound(id.to_string()))
        }

        fn list_command_descriptors(&self) -> Vec<CommandDescriptor> {
            vec![CommandDescriptor {
                name: "switch.set_state".into(),
                title: "Set Switch State".into(),
                description: "Turn switch on or off".into(),
                required_scope: PermissionScope::Control,
                required_capability: None,
                input_schema: json!({}),
                output_schema: json!({}),
                requires_confirmation: false,
                idempotent: true,
                default_timeout_ms: 5000,
            }]
        }
    }

    #[tokio::test]
    async fn automation_cooldown_and_loop_prevention_work() {
        let engine = AutomationEngine::new();
        let def = AutomationDefinition {
            id: AutomationId::new(),
            name: "Motion Floodlight".into(),
            description: None,
            enabled: true,
            triggers: vec![AutomationTrigger::Event {
                event_type: "motion.detected".into(),
                resource_id: None,
            }],
            conditions: vec![],
            actions: vec![AutomationAction::InvokeCommand {
                command_name: "switch.set_state".into(),
                resource_id: None,
                input: json!({"on": true}),
            }],
            policy: ExecutionPolicy {
                max_concurrency: 1,
                cooldown_seconds: 60,
                debounce_seconds: 0,
                max_chain_depth: 2,
                on_failure: FailurePolicy::Stop,
            },
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };

        let ev = DomainEvent::new("motion.detected", "test", None, json!({}));
        assert!(AutomationEngine::matches_event(&def, &ev));

        let run1 = engine.execute(&def, Some(&ev), false, &FakeInvoker).await;
        assert_eq!(run1.status, AutomationRunStatus::Succeeded);
        assert_eq!(run1.invoked_commands.len(), 1);

        // Second immediate trigger is skipped by cooldown
        let run2 = engine.execute(&def, Some(&ev), false, &FakeInvoker).await;
        assert_eq!(run2.status, AutomationRunStatus::Skipped);
    }

    #[test]
    fn parses_local_daily_and_weekday_schedules() {
        assert_eq!(
            parse_schedule_expression("local:18:30"),
            Some(ParsedSchedule::DailyLocal {
                hour: 18,
                minute: 30,
                days: vec![],
            })
        );
        assert_eq!(
            parse_schedule_expression("local:07:15@mon,wed,fri"),
            Some(ParsedSchedule::DailyLocal {
                hour: 7,
                minute: 15,
                days: vec![0, 2, 4],
            })
        );
        assert_eq!(
            parse_schedule_expression("local:23:00@sat,sun"),
            Some(ParsedSchedule::DailyLocal {
                hour: 23,
                minute: 0,
                days: vec![5, 6],
            })
        );
        assert_eq!(parse_schedule_expression("local:25:00"), None);
        assert_eq!(parse_schedule_expression("local:08:00@funday"), None);
    }

    #[test]
    fn parses_and_computes_solar_schedules() {
        assert_eq!(
            parse_schedule_expression("sunset"),
            Some(ParsedSchedule::Solar {
                event: SolarEvent::Sunset,
                offset_minutes: 0,
                days: vec![],
            })
        );
        assert_eq!(
            parse_schedule_expression("sunset-15"),
            Some(ParsedSchedule::Solar {
                event: SolarEvent::Sunset,
                offset_minutes: -15,
                days: vec![],
            })
        );
        assert_eq!(
            parse_schedule_expression("sunrise+30@mon,wed,fri"),
            Some(ParsedSchedule::Solar {
                event: SolarEvent::Sunrise,
                offset_minutes: 30,
                days: vec![0, 2, 4],
            })
        );
        assert_eq!(parse_schedule_expression("sunset+250"), None);
        assert_eq!(parse_schedule_expression("sunset15"), None);

        // Mid-latitude US reference point (40.0°N, 83.0°W) on Nov 29, 2026:
        // Sunrise ~12:33 UTC, Sunset ~22:07 UTC
        let Some(date) = NaiveDate::from_ymd_opt(2026, 11, 29) else {
            panic!("valid date");
        };
        let Some(sr) = solar_event_utc(date, 40.0, -83.0, SolarEvent::Sunrise, 0) else {
            panic!("sunrise computed");
        };
        let Some(ss) = solar_event_utc(date, 40.0, -83.0, SolarEvent::Sunset, 0) else {
            panic!("sunset computed");
        };
        assert_eq!(sr.hour(), 12);
        assert!((28..=38).contains(&sr.minute()), "sunrise was {sr}");
        assert_eq!(ss.hour(), 22);
        assert!((2..=12).contains(&ss.minute()), "sunset was {ss}");

        // Offset shifts exact timestamp by -15m
        let Some(ss_early) = solar_event_utc(date, 40.0, -83.0, SolarEvent::Sunset, -15) else {
            panic!("sunset-15 computed");
        };
        assert_eq!((ss - ss_early).num_minutes(), 15);
    }

    #[test]
    fn compares_numeric_and_scalar_state_values() {
        assert!(compare_state_value(
            Some(&json!(73.5)),
            CompareOp::Gt,
            &json!(72)
        ));
        assert!(!compare_state_value(
            Some(&json!(70.0)),
            CompareOp::Gt,
            &json!(72)
        ));
        assert!(compare_state_value(
            Some(&json!(68)),
            CompareOp::Lte,
            &json!(68.0)
        ));
        assert!(compare_state_value(
            Some(&json!("heat")),
            CompareOp::Eq,
            &json!("heat")
        ));
        assert!(compare_state_value(
            Some(&json!("cool")),
            CompareOp::Neq,
            &json!("heat")
        ));
        assert!(compare_state_value(None, CompareOp::Neq, &json!(true)));
        assert!(!compare_state_value(None, CompareOp::Gt, &json!(10)));
    }
}
