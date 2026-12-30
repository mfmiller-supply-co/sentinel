//! Infrastructure Operations & Diagnostics Engine for Sentinel AI.
//!
//! Powers deterministic infrastructure inspection and guarded 1-tap control:
//! - Centralized Grafana Loki log queries (`query_infra_logs`) with strict LogQL sanitization
//!   (Loki base URL resolved from `SENTINEL_LOKI_URL` or derived from the configured Prometheus host on `:3100`)
//! - Native Uptime monitor live probes & CRUD (`test_uptime_monitor`, `manage_uptime_monitor`)
//! - Guarded UniFi Network infrastructure mutations (`control_unifi_infrastructure`:
//!   `reboot_device`, `toggle_wifi_ssid`, `move_client_vlan`)

use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use sentinel_core::{
    ActorContext, CommandRequest, CorrelationId, DomainError, DomainResult, PermissionScope,
    ResourceId, ResourceKind,
};

use crate::service::AppService;
use crate::uptime::{CreateUptimeMonitorRequest, UpdateUptimeMonitorRequest};

const LOKI_TIMEOUT_SECS: u64 = 6;
const LOKI_DEFAULT_PORT: u16 = 3100;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LokiLogEntry {
    pub ts: DateTime<Utc>,
    pub host: Option<String>,
    pub unit: Option<String>,
    pub level: Option<String>,
    pub line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InfraLogQueryResult {
    pub ok: bool,
    pub available: bool,
    pub loki_url: Option<String>,
    pub query: String,
    pub since_mins: u64,
    pub total_entries: usize,
    pub error_count: usize,
    pub warn_count: usize,
    pub hosts: Vec<String>,
    pub units: Vec<String>,
    pub entries: Vec<LokiLogEntry>,
    pub summary: String,
    pub error: Option<String>,
}

/// Strictly sanitizes a LogQL label matcher value to prevent selector injection.
pub fn sanitize_loki_label_val(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 96 {
        return None;
    }
    if trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '@' | ':'))
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Escapes regex metacharacters so user search text can safely be used inside RE2 `|~ "(?i)..."`.
fn escape_re2_literal(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        match ch {
            '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '|' | '[' | ']' | '{' | '}' | '^' | '$'
            | '"' => {
                out.push('\\');
                out.push(ch);
            }
            '\n' | '\r' | '\t' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Derives a Loki URL (`http://<host>:3100`) from an existing Prometheus URL when
/// `SENTINEL_LOKI_URL` is not explicitly configured.
pub fn derive_loki_url_from_prometheus(prom_url: &str) -> Option<String> {
    let mut parsed = reqwest::Url::parse(prom_url.trim()).ok()?;
    parsed.set_port(Some(LOKI_DEFAULT_PORT)).ok()?;
    parsed.set_path("");
    parsed.set_query(None);
    parsed.set_fragment(None);
    Some(parsed.as_str().trim_end_matches('/').to_string())
}

/// Builds a sanitized LogQL selector + optional case-insensitive search filter.
pub fn build_safe_logql(
    host: Option<&str>,
    unit: Option<&str>,
    level: Option<&str>,
    search: Option<&str>,
) -> String {
    let mut matchers: Vec<String> = vec![r#"job=~".+""#.to_string()];
    if let Some(h) = host.and_then(sanitize_loki_label_val) {
        matchers.push(format!(r#"host="{h}""#));
    }
    if let Some(u) = unit.and_then(sanitize_loki_label_val) {
        // Accept either "sentinel" or "sentinel.service" seamlessly via suffix-tolerant regex
        let escaped = escape_re2_literal(&u);
        if u.ends_with(".service") {
            matchers.push(format!(r#"unit="{u}""#));
        } else {
            matchers.push(format!(r#"unit=~"{escaped}(\\.service)?""#));
        }
    }
    if let Some(lv) = level.and_then(sanitize_loki_label_val) {
        let lower = lv.to_ascii_lowercase();
        let pattern = match lower.as_str() {
            "err" | "error" | "crit" | "critical" => "err|error|crit|critical|alert|emerg",
            "warn" | "warning" => "warn|warning",
            "info" | "notice" => "info|notice",
            "debug" => "debug",
            _ => lower.as_str(),
        };
        matchers.push(format!(r#"level=~"(?i)({pattern})""#));
    }

    let mut q = format!("{{{}}}", matchers.join(", "));
    if let Some(term) = search.map(str::trim).filter(|s| !s.is_empty()) {
        let clipped: String = term.chars().take(120).collect();
        let escaped = escape_re2_literal(&clipped);
        q.push_str(&format!(r#" |~ "(?i){escaped}""#));
    }
    q
}

fn loki_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(LOKI_TIMEOUT_SECS))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

impl AppService {
    /// Resolves the centralized Loki base URL from `SENTINEL_LOKI_URL` or by deriving
    /// `:3100` from the configured Prometheus host in `observability.prometheus_v1`.
    pub async fn resolve_loki_base_url(&self, actor: &ActorContext) -> Option<String> {
        if let Ok(env_url) = std::env::var("SENTINEL_LOKI_URL") {
            let trimmed = env_url.trim().trim_end_matches('/');
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        let cfg = self.get_telemetry_obs_config(actor).await.ok()?;
        let prom = cfg.prometheus_url.as_deref()?;
        derive_loki_url_from_prometheus(prom)
    }

    /// Queries centralized Grafana Loki logs with strict LogQL sanitization.
    #[allow(clippy::too_many_arguments)]
    pub async fn query_infra_logs(
        &self,
        actor: &ActorContext,
        host: Option<&str>,
        unit: Option<&str>,
        level: Option<&str>,
        search: Option<&str>,
        since_mins: u64,
        limit: usize,
    ) -> InfraLogQueryResult {
        let since_mins = since_mins.clamp(1, 10_080);
        let limit = limit.clamp(1, 100);
        let query = build_safe_logql(host, unit, level, search);

        let Some(loki_url) = self.resolve_loki_base_url(actor).await else {
            return InfraLogQueryResult {
                ok: false,
                available: false,
                loki_url: None,
                query,
                since_mins,
                total_entries: 0,
                error_count: 0,
                warn_count: 0,
                hosts: Vec::new(),
                units: Vec::new(),
                entries: Vec::new(),
                summary:
                    "Loki log server is not configured (set Prometheus URL or SENTINEL_LOKI_URL)."
                        .into(),
                error: Some("Loki URL not configured".into()),
            };
        };

        let now = Utc::now();
        let end_ns = now.timestamp_nanos_opt().unwrap_or(0);
        let start_ns = (now - chrono::Duration::minutes(since_mins as i64))
            .timestamp_nanos_opt()
            .unwrap_or(0);

        let client = loki_http_client();
        let endpoint = format!("{loki_url}/loki/api/v1/query_range");
        let resp = match client
            .get(&endpoint)
            .query(&[
                ("query", query.as_str()),
                ("start", &start_ns.to_string()),
                ("end", &end_ns.to_string()),
                ("limit", &limit.to_string()),
                ("direction", "BACKWARD"),
            ])
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                let err_msg = e.without_url().to_string();
                return InfraLogQueryResult {
                    ok: false,
                    available: false,
                    loki_url: Some(loki_url),
                    query,
                    since_mins,
                    total_entries: 0,
                    error_count: 0,
                    warn_count: 0,
                    hosts: Vec::new(),
                    units: Vec::new(),
                    entries: Vec::new(),
                    summary: format!("Unable to reach Loki log server: {err_msg}"),
                    error: Some(err_msg),
                };
            }
        };

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let snippet: String = body.chars().take(180).collect();
            return InfraLogQueryResult {
                ok: false,
                available: false,
                loki_url: Some(loki_url),
                query,
                since_mins,
                total_entries: 0,
                error_count: 0,
                warn_count: 0,
                hosts: Vec::new(),
                units: Vec::new(),
                entries: Vec::new(),
                summary: format!("Loki returned HTTP {status}"),
                error: Some(format!("HTTP {status}: {snippet}")),
            };
        }

        let body: Value = match resp.json().await {
            Ok(v) => v,
            Err(e) => {
                return InfraLogQueryResult {
                    ok: false,
                    available: false,
                    loki_url: Some(loki_url),
                    query,
                    since_mins,
                    total_entries: 0,
                    error_count: 0,
                    warn_count: 0,
                    hosts: Vec::new(),
                    units: Vec::new(),
                    entries: Vec::new(),
                    summary: "Invalid JSON response from Loki".into(),
                    error: Some(e.to_string()),
                };
            }
        };

        let streams = body
            .pointer("/data/result")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut entries: Vec<LokiLogEntry> = Vec::new();
        let mut hosts_set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut units_set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();

        for stream in streams {
            let labels = stream.get("stream").and_then(Value::as_object);
            let h = labels
                .and_then(|m| m.get("host"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let u = labels
                .and_then(|m| {
                    m.get("unit")
                        .or_else(|| m.get("syslog_identifier"))
                        .or_else(|| m.get("service_name"))
                })
                .and_then(Value::as_str)
                .map(str::to_string);
            let lv = labels
                .and_then(|m| m.get("level"))
                .and_then(Value::as_str)
                .map(str::to_string);

            if let Some(ref hs) = h {
                hosts_set.insert(hs.clone());
            }
            if let Some(ref us) = u {
                units_set.insert(us.clone());
            }

            if let Some(vals) = stream.get("values").and_then(Value::as_array) {
                for pair in vals {
                    let ts_ns = pair
                        .get(0)
                        .and_then(Value::as_str)
                        .and_then(|s| s.parse::<i64>().ok())
                        .unwrap_or(0);
                    let ts = DateTime::from_timestamp_nanos(ts_ns);
                    let line = pair
                        .get(1)
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .chars()
                        .take(320)
                        .collect::<String>();
                    entries.push(LokiLogEntry {
                        ts,
                        host: h.clone(),
                        unit: u.clone(),
                        level: lv.clone(),
                        line,
                    });
                }
            }
        }

        // Sort newest-first and cap at requested limit
        entries.sort_by_key(|a| std::cmp::Reverse(a.ts));
        entries.truncate(limit);

        let mut error_count = 0usize;
        let mut warn_count = 0usize;
        for e in &entries {
            let lv = e.level.as_deref().unwrap_or("").to_ascii_lowercase();
            if matches!(
                lv.as_str(),
                "err" | "error" | "crit" | "critical" | "alert" | "emerg"
            ) || e.line.to_ascii_lowercase().contains("error")
            {
                error_count += 1;
            } else if matches!(lv.as_str(), "warn" | "warning") {
                warn_count += 1;
            }
        }

        let hosts: Vec<String> = hosts_set.into_iter().collect();
        let units: Vec<String> = units_set.into_iter().collect();
        let total_entries = entries.len();
        let summary = if total_entries == 0 {
            format!("0 log lines matched in the last {since_mins}m")
        } else {
            format!(
                "{total_entries} log line{} ({error_count} err, {warn_count} warn) across {} host{} in last {since_mins}m",
                if total_entries == 1 { "" } else { "s" },
                hosts.len().max(1),
                if hosts.len() <= 1 { "" } else { "s" }
            )
        };

        InfraLogQueryResult {
            ok: true,
            available: true,
            loki_url: Some(loki_url),
            query,
            since_mins,
            total_entries,
            error_count,
            warn_count,
            hosts,
            units,
            entries,
            summary,
            error: None,
        }
    }

    /// Resolves a native Uptime monitor by exact ID, slug, or case-insensitive name/substring.
    pub async fn find_uptime_monitor_by_query(
        &self,
        query: &str,
    ) -> DomainResult<Option<sentinel_storage::UptimeMonitorRecord>> {
        let needle = query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return Ok(None);
        }
        let monitors = self
            .store()
            .list_uptime_monitors()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        if let Some(exact) = monitors.iter().find(|m| {
            m.id.eq_ignore_ascii_case(&needle)
                || m.slug.eq_ignore_ascii_case(&needle)
                || m.name.eq_ignore_ascii_case(&needle)
        }) {
            return Ok(Some(exact.clone()));
        }
        if let Some(part) = monitors.iter().find(|m| {
            m.name.to_ascii_lowercase().contains(&needle)
                || m.slug.to_ascii_lowercase().contains(&needle)
                || m.target.to_ascii_lowercase().contains(&needle)
        }) {
            return Ok(Some(part.clone()));
        }
        Ok(None)
    }

    /// Runs an immediate live probe for a named/slugged Uptime monitor (read-only diagnostic tool).
    pub async fn ai_test_uptime_monitor(&self, actor: &ActorContext, query: &str) -> Value {
        let mon = match self.find_uptime_monitor_by_query(query).await {
            Ok(Some(m)) => m,
            Ok(None) => {
                return json!({
                    "error": format!("No uptime monitor matched '{query}'. Call get_uptime_status to see exact monitor names."),
                });
            }
            Err(e) => return json!({ "error": e.to_string() }),
        };

        match self.test_uptime_monitor_now(actor, &mon.id).await {
            Ok(view) => {
                let lat_str = view
                    .latency_ms
                    .map(|ms| format!(" · {ms}ms"))
                    .unwrap_or_default();
                let tls_str = view
                    .tls_days_remaining
                    .map(|d| format!(" · {d}d TLS"))
                    .unwrap_or_default();
                json!({
                    "ok": true,
                    "id": view.id,
                    "slug": view.slug,
                    "name": view.name,
                    "group": view.group_name,
                    "kind": view.kind,
                    "target": view.target,
                    "status": view.status,
                    "latency_ms": view.latency_ms,
                    "status_code": view.status_code,
                    "tls_days_remaining": view.tls_days_remaining,
                    "uptime_24h_pct": view.uptime_24h_pct,
                    "message": view.message,
                    "summary": format!("Probed {}: {}{lat_str}{tls_str}", view.name, view.status.to_uppercase()),
                })
            }
            Err(e) => json!({ "error": e.to_string() }),
        }
    }

    /// Guarded CRUD manager for native Sentinel Uptime monitors (`create | update | pause | resume | delete`).
    pub async fn ai_manage_uptime_monitor(
        &self,
        actor: &ActorContext,
        args: &Value,
        explicit_approval: bool,
    ) -> Value {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();

        if !matches!(
            action.as_str(),
            "create" | "update" | "pause" | "resume" | "delete"
        ) {
            return json!({
                "error": "action must be one of: create, update, pause, resume, delete",
            });
        }

        let lookup_q = args
            .get("monitor")
            .or_else(|| args.get("slug"))
            .or_else(|| args.get("id"))
            .or_else(|| args.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();

        let existing = if action != "create" {
            match self.find_uptime_monitor_by_query(lookup_q).await {
                Ok(Some(m)) => Some(m),
                Ok(None) => {
                    return json!({
                        "error": format!("No uptime monitor matched '{lookup_q}'. Call get_uptime_status to inspect exact monitor names."),
                    });
                }
                Err(e) => return json!({ "error": e.to_string() }),
            }
        } else {
            None
        };

        let summary = match action.as_str() {
            "create" => {
                let nm = args
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Monitor");
                let kind = args.get("kind").and_then(Value::as_str).unwrap_or("https");
                let tgt = args.get("target").and_then(Value::as_str).unwrap_or("");
                if tgt.is_empty() {
                    format!("Create {kind} uptime monitor “{nm}”")
                } else {
                    format!("Create {kind} uptime monitor “{nm}” ({tgt})")
                }
            }
            "pause" => format!(
                "Pause uptime monitor “{}”",
                existing
                    .as_ref()
                    .map(|m| m.name.as_str())
                    .unwrap_or(lookup_q)
            ),
            "resume" => format!(
                "Resume uptime monitor “{}”",
                existing
                    .as_ref()
                    .map(|m| m.name.as_str())
                    .unwrap_or(lookup_q)
            ),
            "delete" => format!(
                "Delete uptime monitor “{}”",
                existing
                    .as_ref()
                    .map(|m| m.name.as_str())
                    .unwrap_or(lookup_q)
            ),
            _ => format!(
                "Update uptime monitor “{}”",
                existing
                    .as_ref()
                    .map(|m| m.name.as_str())
                    .unwrap_or(lookup_q)
            ),
        };

        if !explicit_approval
            || (!actor.has_scope(PermissionScope::Control)
                && !actor.has_scope(PermissionScope::Admin))
        {
            return json!({
                "pending_approval": true,
                "tool_name": "manage_uptime_monitor",
                "arguments": args,
                "action": action,
                "summary": summary,
            });
        }

        match action.as_str() {
            "create" => {
                let name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let kind = args
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("https")
                    .trim()
                    .to_string();
                let target = args
                    .get("target")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let req = CreateUptimeMonitorRequest {
                    name,
                    slug: args.get("slug").and_then(Value::as_str).map(str::to_string),
                    group_name: args
                        .get("group_name")
                        .and_then(Value::as_str)
                        .unwrap_or("Compute & Home Ops")
                        .to_string(),
                    kind,
                    target,
                    sni_host: args
                        .get("sni_host")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    interval_secs: args
                        .get("interval_secs")
                        .and_then(Value::as_i64)
                        .unwrap_or(60) as i32,
                    retries: args.get("retries").and_then(Value::as_i64).unwrap_or(2) as i32,
                    timeout_ms: args
                        .get("timeout_ms")
                        .and_then(Value::as_i64)
                        .unwrap_or(5000) as i32,
                    ignore_tls: args
                        .get("ignore_tls")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    check_tls_expiry_days: args
                        .get("check_tls_expiry_days")
                        .and_then(Value::as_i64)
                        .map(|d| d as i32),
                    heartbeat_ttl_secs: args
                        .get("heartbeat_ttl_secs")
                        .and_then(Value::as_i64)
                        .map(|s| s as i32),
                    enabled: args.get("enabled").and_then(Value::as_bool).unwrap_or(true),
                    sort_order: args.get("sort_order").and_then(Value::as_i64).unwrap_or(50) as i32,
                };
                match self.create_uptime_monitor(actor, req).await {
                    Ok(created) => {
                        crate::ai_vector::bump_knowledge_cache_epoch();
                        json!({
                            "ok": true,
                            "action": "create",
                            "monitor": {
                                "id": created.monitor.id,
                                "slug": created.monitor.slug,
                                "name": created.monitor.name,
                                "status": created.monitor.status,
                                "latency_ms": created.monitor.latency_ms,
                            },
                            "has_push_token": created.push_token.is_some(),
                            "summary": format!("Created uptime monitor “{}” ({})", created.monitor.name, created.monitor.status.to_uppercase()),
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "pause" | "resume" => {
                let Some(mon) = existing else {
                    return json!({ "error": "Monitor not found" });
                };
                let enabled = action == "resume";
                let req = UpdateUptimeMonitorRequest {
                    enabled: Some(enabled),
                    ..Default::default()
                };
                match self.update_uptime_monitor(actor, &mon.id, req).await {
                    Ok(updated) => {
                        crate::ai_vector::bump_knowledge_cache_epoch();
                        json!({
                            "ok": true,
                            "action": action,
                            "monitor_id": updated.id,
                            "name": updated.name,
                            "enabled": updated.enabled,
                            "status": updated.status,
                            "summary": format!(
                                "{} uptime monitor “{}”",
                                if enabled { "Resumed" } else { "Paused" },
                                updated.name
                            ),
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            "delete" => {
                let Some(mon) = existing else {
                    return json!({ "error": "Monitor not found" });
                };
                match self.delete_uptime_monitor(actor, &mon.id).await {
                    Ok(deleted) => {
                        crate::ai_vector::bump_knowledge_cache_epoch();
                        json!({
                            "ok": deleted,
                            "action": "delete",
                            "name": mon.name,
                            "slug": mon.slug,
                            "summary": format!("Deleted uptime monitor “{}”", mon.name),
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
            _ => {
                let Some(mon) = existing else {
                    return json!({ "error": "Monitor not found" });
                };
                let req = UpdateUptimeMonitorRequest {
                    name: args
                        .get("new_name")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    group_name: args
                        .get("group_name")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    kind: args.get("kind").and_then(Value::as_str).map(str::to_string),
                    target: args
                        .get("target")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    sni_host: args.get("sni_host").map(|v| v.as_str().map(str::to_string)),
                    interval_secs: args
                        .get("interval_secs")
                        .and_then(Value::as_i64)
                        .map(|v| v as i32),
                    retries: args
                        .get("retries")
                        .and_then(Value::as_i64)
                        .map(|v| v as i32),
                    timeout_ms: args
                        .get("timeout_ms")
                        .and_then(Value::as_i64)
                        .map(|v| v as i32),
                    ignore_tls: args.get("ignore_tls").and_then(Value::as_bool),
                    check_tls_expiry_days: args
                        .get("check_tls_expiry_days")
                        .map(|v| v.as_i64().map(|d| d as i32)),
                    heartbeat_ttl_secs: args
                        .get("heartbeat_ttl_secs")
                        .map(|v| v.as_i64().map(|s| s as i32)),
                    enabled: args.get("enabled").and_then(Value::as_bool),
                    sort_order: args
                        .get("sort_order")
                        .and_then(Value::as_i64)
                        .map(|v| v as i32),
                };
                match self.update_uptime_monitor(actor, &mon.id, req).await {
                    Ok(updated) => {
                        crate::ai_vector::bump_knowledge_cache_epoch();
                        json!({
                            "ok": true,
                            "action": "update",
                            "monitor_id": updated.id,
                            "name": updated.name,
                            "status": updated.status,
                            "summary": format!("Updated uptime monitor “{}”", updated.name),
                        })
                    }
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }
        }
    }

    /// Guarded UniFi Network infrastructure control (`reboot_device`, `toggle_wifi_ssid`, `move_client_vlan`).
    /// Resolves exact UniFi resources/WLANs/clients deterministically before returning a 1-tap approval card.
    pub async fn ai_control_unifi_infrastructure(
        &self,
        actor: &ActorContext,
        args: &Value,
        explicit_approval: bool,
    ) -> Value {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();

        let resources = self.store().list_resources().await.unwrap_or_default();

        match action.as_str() {
            "reboot_device" => {
                let raw_id = args.get("resource_id").and_then(Value::as_str);
                let name_q = args
                    .get("device_name")
                    .or_else(|| args.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();

                let rebootable = |r: &sentinel_core::Resource| {
                    r.capabilities.iter().any(|c| {
                        c.supported_commands
                            .iter()
                            .any(|cmd| cmd == "device.reboot")
                    })
                };

                let target = if let Some(id_str) = raw_id
                    && let Ok(rid) = id_str.parse::<ResourceId>()
                {
                    resources.iter().find(|r| r.id == rid && rebootable(r))
                } else if !name_q.is_empty() {
                    resources
                        .iter()
                        .find(|r| rebootable(r) && r.name.to_ascii_lowercase() == name_q)
                        .or_else(|| {
                            resources.iter().find(|r| {
                                rebootable(r) && r.name.to_ascii_lowercase().contains(&name_q)
                            })
                        })
                } else {
                    None
                };

                let Some(dev) = target else {
                    let avail: Vec<String> = resources
                        .iter()
                        .filter(|r| rebootable(r))
                        .map(|r| r.name.clone())
                        .collect();
                    return json!({
                        "error": format!(
                            "No rebootable UniFi network device matched '{}'. Available devices: {}",
                            args.get("device_name").and_then(Value::as_str).unwrap_or(""),
                            if avail.is_empty() { "none".into() } else { avail.join(", ") }
                        )
                    });
                };

                let summary = format!("Reboot UniFi device “{}”", dev.name);
                let resolved_args = json!({
                    "action": "reboot_device",
                    "resource_id": dev.id,
                    "device_name": dev.name,
                });
                if !explicit_approval
                    || (!actor.has_scope(PermissionScope::Control)
                        && !actor.has_scope(PermissionScope::Admin))
                {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "control_unifi_infrastructure",
                        "arguments": resolved_args,
                        "action": "reboot_device",
                        "target_label": dev.name,
                        "summary": summary,
                    });
                }

                let req = CommandRequest {
                    resource_id: Some(dev.id),
                    command_name: "device.reboot".into(),
                    input: json!({}),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(10_000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, req).await {
                    Ok(_) => json!({
                        "ok": true,
                        "action": "reboot_device",
                        "resource_id": dev.id,
                        "device_name": dev.name,
                        "summary": format!("Reboot command sent to {} (will reconnect in ~60–90s).", dev.name),
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "toggle_wifi_ssid" => {
                let ssid_q = args
                    .get("ssid")
                    .or_else(|| args.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let explicit_wlan_id = args
                    .get("wlan_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let Some(enabled) = args.get("enabled").and_then(Value::as_bool) else {
                    return json!({
                        "error": "toggle_wifi_ssid requires boolean 'enabled' (true or false)."
                    });
                };

                let gw = resources.iter().find(|r| {
                    r.kind == ResourceKind::NetworkDevice
                        && r.capabilities.iter().any(|c| {
                            c.supported_commands
                                .iter()
                                .any(|cmd| cmd == "network.set_wlan_enabled")
                        })
                });
                let Some(gw) = gw else {
                    return json!({ "error": "No UniFi gateway with Wi-Fi control found." });
                };

                // Resolve live WLAN ID and SSID name
                let mut resolved_wlan_id = explicit_wlan_id.map(str::to_string);
                let mut resolved_ssid = if ssid_q.is_empty() {
                    None
                } else {
                    Some(ssid_q.to_string())
                };

                if resolved_wlan_id.is_none() {
                    let fetch_req = CommandRequest {
                        resource_id: Some(gw.id),
                        command_name: "network.get_guest_wifi".into(),
                        input: json!({}),
                        idempotency_key: None,
                        correlation_id: CorrelationId::new(),
                        deadline_ms: Some(8000),
                        confirmation_token: None,
                    };
                    if let Ok(exec) = self.execute_command(actor, fetch_req).await
                        && let Some(wlans) = exec
                            .output
                            .as_ref()
                            .and_then(|o| o.get("wlans"))
                            .and_then(Value::as_array)
                    {
                        let needle = ssid_q.to_ascii_lowercase();
                        let matched = wlans
                            .iter()
                            .find(|w| {
                                w.get("name")
                                    .and_then(Value::as_str)
                                    .is_some_and(|n| n.eq_ignore_ascii_case(&needle))
                            })
                            .or_else(|| {
                                wlans.iter().find(|w| {
                                    w.get("name")
                                        .and_then(Value::as_str)
                                        .is_some_and(|n| n.to_ascii_lowercase().contains(&needle))
                                })
                            });
                        if let Some(w) = matched {
                            resolved_wlan_id =
                                w.get("id").and_then(Value::as_str).map(str::to_string);
                            resolved_ssid =
                                w.get("name").and_then(Value::as_str).map(str::to_string);
                        } else {
                            let names: Vec<String> = wlans
                                .iter()
                                .filter_map(|w| w.get("name").and_then(Value::as_str))
                                .map(str::to_string)
                                .collect();
                            return json!({
                                "error": format!(
                                    "No Wi-Fi SSID matched '{ssid_q}'. Available SSIDs: {}",
                                    names.join(", ")
                                )
                            });
                        }
                    }
                }

                let Some(wlan_id) = resolved_wlan_id else {
                    return json!({ "error": "Could not resolve UniFi WLAN ID for that SSID." });
                };
                let ssid_label = resolved_ssid.unwrap_or_else(|| wlan_id.clone());
                let verb = if enabled { "Enable" } else { "Disable" };
                let summary = format!("{verb} Wi-Fi SSID “{ssid_label}”");
                let resolved_args = json!({
                    "action": "toggle_wifi_ssid",
                    "wlan_id": wlan_id,
                    "ssid": ssid_label,
                    "enabled": enabled,
                });

                if !explicit_approval
                    || (!actor.has_scope(PermissionScope::Control)
                        && !actor.has_scope(PermissionScope::Admin))
                {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "control_unifi_infrastructure",
                        "arguments": resolved_args,
                        "action": "toggle_wifi_ssid",
                        "target_label": ssid_label,
                        "summary": summary,
                    });
                }

                let cmd_req = CommandRequest {
                    resource_id: Some(gw.id),
                    command_name: "network.set_wlan_enabled".into(),
                    input: json!({
                        "wlan_id": wlan_id,
                        "enabled": enabled,
                    }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(10_000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, cmd_req).await {
                    Ok(_) => json!({
                        "ok": true,
                        "action": "toggle_wifi_ssid",
                        "wlan_id": wlan_id,
                        "ssid": ssid_label,
                        "enabled": enabled,
                        "summary": format!(
                            "{} Wi-Fi SSID “{ssid_label}”",
                            if enabled { "Enabled" } else { "Disabled" }
                        ),
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            "move_client_vlan" => {
                let raw_mac = args
                    .get("mac")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let client_q = args
                    .get("client_name")
                    .or_else(|| args.get("client"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let vlan_name = args
                    .get("vlan_name")
                    .or_else(|| args.get("network_name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let clear = args.get("clear").and_then(Value::as_bool).unwrap_or(false);

                if !clear && vlan_name.is_empty() {
                    return json!({
                        "error": "move_client_vlan requires 'vlan_name' (e.g. 'IoT', 'NoT', 'Default') or 'clear: true'."
                    });
                }

                let clients = self.runtime.list_lan_clients();
                let (mac, client_label) = if let Some(m) = raw_mac {
                    let lbl = clients
                        .iter()
                        .find(|c| c.mac.eq_ignore_ascii_case(m))
                        .and_then(|c| c.hostname.clone())
                        .unwrap_or_else(|| m.to_string());
                    (m.to_string(), lbl)
                } else if !client_q.is_empty() {
                    let needle = client_q.to_ascii_lowercase();
                    let found = clients.iter().find(|c| {
                        c.hostname
                            .as_deref()
                            .is_some_and(|h| h.to_ascii_lowercase().contains(&needle))
                            || c.ip.as_deref().is_some_and(|ip| ip == needle)
                            || c.mac.eq_ignore_ascii_case(&needle)
                    });
                    let Some(c) = found else {
                        return json!({
                            "error": format!("No active UniFi client matched '{client_q}'. Call get_network_status to inspect client hostnames/IPs/MACs.")
                        });
                    };
                    let lbl = c.hostname.clone().unwrap_or_else(|| c.mac.clone());
                    (c.mac.clone(), lbl)
                } else {
                    return json!({
                        "error": "move_client_vlan requires 'client_name' (or IP) or 'mac'."
                    });
                };

                let gw = resources.iter().find(|r| {
                    r.kind == ResourceKind::NetworkDevice
                        && r.capabilities.iter().any(|c| {
                            c.supported_commands
                                .iter()
                                .any(|cmd| cmd == "network.set_client_vlan_override")
                        })
                });
                let Some(gw) = gw else {
                    return json!({
                        "error": "No UniFi gateway with VLAN override control found."
                    });
                };

                let dest = if clear { "Default VLAN" } else { vlan_name };
                let summary = format!("Move client “{client_label}” ({mac}) to {dest} & reconnect");
                let resolved_args = json!({
                    "action": "move_client_vlan",
                    "mac": mac,
                    "client_name": client_label,
                    "vlan_name": vlan_name,
                    "clear": clear,
                    "reconnect": true,
                });

                if !explicit_approval
                    || (!actor.has_scope(PermissionScope::Control)
                        && !actor.has_scope(PermissionScope::Admin))
                {
                    return json!({
                        "pending_approval": true,
                        "tool_name": "control_unifi_infrastructure",
                        "arguments": resolved_args,
                        "action": "move_client_vlan",
                        "target_label": format!("{client_label} → {dest}"),
                        "summary": summary,
                    });
                }

                let cmd_req = CommandRequest {
                    resource_id: Some(gw.id),
                    command_name: "network.set_client_vlan_override".into(),
                    input: json!({
                        "mac": mac,
                        "network_name": vlan_name,
                        "clear": clear,
                        "reconnect": true,
                    }),
                    idempotency_key: None,
                    correlation_id: CorrelationId::new(),
                    deadline_ms: Some(12_000),
                    confirmation_token: None,
                };
                match self.execute_command(actor, cmd_req).await {
                    Ok(_) => json!({
                        "ok": true,
                        "action": "move_client_vlan",
                        "mac": mac,
                        "client_name": client_label,
                        "vlan_name": dest,
                        "summary": format!("Moved “{client_label}” to {dest} and triggered reconnect."),
                    }),
                    Err(e) => json!({ "error": e.to_string() }),
                }
            }

            _ => json!({
                "error": "action must be one of: reboot_device, toggle_wifi_ssid, move_client_vlan",
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_loki_url_cleanly_from_prometheus_url() {
        assert_eq!(
            derive_loki_url_from_prometheus("http://10.0.0.50:9090").as_deref(),
            Some("http://10.0.0.50:3100")
        );
        assert_eq!(
            derive_loki_url_from_prometheus("http://metrics.local:9090/").as_deref(),
            Some("http://metrics.local:3100")
        );
        assert_eq!(derive_loki_url_from_prometheus("not a url"), None);
    }

    #[test]
    fn sanitizes_loki_label_values_strictly() {
        assert_eq!(
            sanitize_loki_label_val("node-01"),
            Some("node-01".to_string())
        );
        assert_eq!(
            sanitize_loki_label_val("sentinel.service"),
            Some("sentinel.service".to_string())
        );
        assert_eq!(sanitize_loki_label_val(r#"bad",job="evil"#), None);
        assert_eq!(sanitize_loki_label_val("host} | line_format"), None);
        assert_eq!(sanitize_loki_label_val("   "), None);
    }

    #[test]
    fn builds_safe_logql_with_escaped_search() {
        let q = build_safe_logql(
            Some("node-01"),
            Some("nginx"),
            Some("error"),
            Some("HTTP 502 (bad gateway)"),
        );
        assert!(q.contains(r#"host="node-01""#));
        assert!(q.contains(r#"unit=~"nginx(\\.service)?""#));
        assert!(q.contains(r#"level=~"(?i)(err|error|crit|critical|alert|emerg)""#));
        assert!(q.contains(r#"|~ "(?i)HTTP 502 \(bad gateway\)""#));
    }
}
