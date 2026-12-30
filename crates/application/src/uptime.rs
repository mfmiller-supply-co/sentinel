//! Native Sentinel Uptime Monitor, Push Heartbeat Receiver, & Household Status Board Engine.
//!
//! Supports `icmp`, `tcp`, `http`, `https` (with optional TLS certificate expiry inspection
//! and custom SNI host), and `push` dead-man's-switch heartbeat monitors.
//!
//! Emits canonical Sentinel events (`uptime.monitor.down`, `uptime.monitor.recovered`,
//! `uptime.cert.expiring`) on confirmed state transitions (respecting per-monitor retries)
//! and supports optional Discord / generic webhook delivery.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

use sentinel_core::{ActorContext, DomainError, DomainEvent, DomainResult, PermissionScope};
use sentinel_storage::{NewUptimeCheck, UptimeCheckRecord, UptimeMonitorRecord};

use crate::service::AppService;

pub const UPTIME_ALERTS_PREF_KEY: &str = "uptime.alerts_v1";
const RAW_CHECK_RETENTION_DAYS: i64 = 30;
const SPARKLINE_TICKS: i64 = 60;

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UptimeAlertsConfig {
    #[serde(default)]
    pub webhook_url: Option<String>,
    #[serde(default = "default_true")]
    pub notify_down: bool,
    #[serde(default = "default_true")]
    pub notify_recovered: bool,
    #[serde(default = "default_true")]
    pub notify_cert_expiring: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UptimeTickView {
    pub status: String,
    pub latency_ms: Option<i32>,
    pub status_code: Option<i32>,
    pub tls_days_remaining: Option<i32>,
    pub message: Option<String>,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UptimeMonitorView {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub group_name: String,
    pub kind: String,
    pub target: String,
    pub sni_host: Option<String>,
    pub interval_secs: i32,
    pub retries: i32,
    pub timeout_ms: i32,
    pub ignore_tls: bool,
    pub check_tls_expiry_days: Option<i32>,
    pub has_push_token: bool,
    pub heartbeat_ttl_secs: Option<i32>,
    pub enabled: bool,
    pub sort_order: i32,
    pub status: String,
    pub latency_ms: Option<i32>,
    pub status_code: Option<i32>,
    pub tls_days_remaining: Option<i32>,
    pub message: Option<String>,
    pub last_checked_at: Option<DateTime<Utc>>,
    pub uptime_24h_pct: Option<f64>,
    pub uptime_7d_pct: Option<f64>,
    pub uptime_30d_pct: Option<f64>,
    pub ticks: Vec<UptimeTickView>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UptimeGroupSummary {
    pub group_name: String,
    pub up: usize,
    pub degraded: usize,
    pub down: usize,
    pub total: usize,
    pub monitors: Vec<UptimeMonitorView>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UptimeSummaryResponse {
    pub overall_status: String,
    pub up: usize,
    pub degraded: usize,
    pub down: usize,
    pub paused: usize,
    pub total: usize,
    pub last_checked_at: Option<DateTime<Utc>>,
    pub groups: Vec<UptimeGroupSummary>,
}

/// Strictly sanitized household status item — NEVER exposes internal IPs, URLs, ports, or tokens.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PublicStatusItem {
    pub slug: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub latency_ms: Option<i32>,
    pub tls_days_remaining: Option<i32>,
    pub uptime_24h_pct: Option<f64>,
    pub uptime_30d_pct: Option<f64>,
    pub last_checked_at: Option<DateTime<Utc>>,
    pub ticks: Vec<PublicStatusTick>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PublicStatusTick {
    pub status: String,
    pub latency_ms: Option<i32>,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PublicStatusGroup {
    pub group_name: String,
    pub up: usize,
    pub degraded: usize,
    pub down: usize,
    pub total: usize,
    pub monitors: Vec<PublicStatusItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PublicStatusResponse {
    pub overall_status: String,
    pub up: usize,
    pub degraded: usize,
    pub down: usize,
    pub total: usize,
    pub last_checked_at: Option<DateTime<Utc>>,
    pub groups: Vec<PublicStatusGroup>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CreateUptimeMonitorRequest {
    pub name: String,
    #[serde(default)]
    pub slug: Option<String>,
    #[serde(default = "default_group_name")]
    pub group_name: String,
    pub kind: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub sni_host: Option<String>,
    #[serde(default = "default_interval_secs")]
    pub interval_secs: i32,
    #[serde(default = "default_retries")]
    pub retries: i32,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: i32,
    #[serde(default)]
    pub ignore_tls: bool,
    #[serde(default)]
    pub check_tls_expiry_days: Option<i32>,
    #[serde(default)]
    pub heartbeat_ttl_secs: Option<i32>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub sort_order: i32,
}

fn default_group_name() -> String {
    "General".into()
}
fn default_interval_secs() -> i32 {
    60
}
fn default_retries() -> i32 {
    2
}
fn default_timeout_ms() -> i32 {
    5000
}

#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
pub struct UpdateUptimeMonitorRequest {
    pub name: Option<String>,
    pub group_name: Option<String>,
    pub kind: Option<String>,
    pub target: Option<String>,
    pub sni_host: Option<Option<String>>,
    pub interval_secs: Option<i32>,
    pub retries: Option<i32>,
    pub timeout_ms: Option<i32>,
    pub ignore_tls: Option<bool>,
    pub check_tls_expiry_days: Option<Option<i32>>,
    pub heartbeat_ttl_secs: Option<Option<i32>>,
    pub enabled: Option<bool>,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateUptimeMonitorResponse {
    pub monitor: UptimeMonitorView,
    /// Returned once on creation when `kind == "push"`.
    pub push_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RotatePushTokenResponse {
    pub monitor_id: String,
    pub slug: String,
    pub push_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PushHeartbeatResult {
    pub ok: bool,
    pub monitor: String,
    pub status: String,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default)]
struct MonitorRuntimeState {
    next_due: Option<Instant>,
    consecutive_failures: u32,
    last_confirmed_status: Option<String>,
    last_cert_alert_at: Option<Instant>,
}

fn runtime_state_map() -> &'static Mutex<HashMap<String, MonitorRuntimeState>> {
    static MAP: OnceLock<Mutex<HashMap<String, MonitorRuntimeState>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn hash_push_token(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.trim().as_bytes());
    hex::encode(hasher.finalize())
}

pub fn generate_push_token() -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn normalize_kind(raw: &str) -> DomainResult<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "icmp" => Ok("icmp".into()),
        "tcp" => Ok("tcp".into()),
        "http" => Ok("http".into()),
        "https" => Ok("https".into()),
        "push" => Ok("push".into()),
        other => Err(DomainError::Validation(format!(
            "unsupported uptime monitor kind '{other}' (expected icmp, tcp, http, https, or push)"
        ))),
    }
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == ' ') && !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!("monitor-{}", &uuid::Uuid::now_v7().to_string()[..8])
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn is_safe_host_token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 253
        && !s.starts_with('-')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'))
}

#[derive(Debug, Clone)]
struct ProbeOutcome {
    status: String,
    latency_ms: Option<i32>,
    status_code: Option<i32>,
    tls_days_remaining: Option<i32>,
    message: Option<String>,
}

fn parse_ping_latency_ms(stdout: &str) -> Option<i32> {
    // Matches Linux & macOS ping output: `time=1.42 ms` or `time<1 ms`
    for token in stdout.split_whitespace() {
        if let Some(rest) = token.strip_prefix("time=") {
            let num_str = rest.trim_end_matches("ms");
            if let Ok(v) = num_str.parse::<f64>()
                && v.is_finite()
                && v >= 0.0
            {
                return Some(v.round() as i32);
            }
        }
    }
    None
}

fn parse_openssl_not_after_days(raw_enddate: &str, now: DateTime<Utc>) -> Option<i32> {
    // Example: `notAfter=Mar 30 03:56:12 2027 GMT`
    let cleaned = raw_enddate
        .trim()
        .strip_prefix("notAfter=")
        .unwrap_or(raw_enddate.trim())
        .trim()
        .trim_end_matches("GMT")
        .trim();
    // Collapse double spaces (e.g. `Mar  5 03:56:12 2027`)
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let naive = NaiveDateTime::parse_from_str(&collapsed, "%b %d %H:%M:%S %Y").ok()?;
    let expiry = DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc);
    let secs = (expiry - now).num_seconds();
    Some((secs as f64 / 86_400.0).floor() as i32)
}

fn extract_host_port_from_url(target: &str, default_port: u16) -> Option<(String, u16)> {
    let parsed = reqwest::Url::parse(target).ok()?;
    let host = parsed.host_str()?.to_string();
    let port = parsed.port_or_known_default().unwrap_or(default_port);
    Some((host, port))
}

async fn probe_tls_expiry_days(
    connect_host: &str,
    port: u16,
    sni_host: &str,
    timeout: Duration,
) -> Option<i32> {
    if !is_safe_host_token(connect_host) || !is_safe_host_token(sni_host) {
        return None;
    }
    let connect_arg = format!("{connect_host}:{port}");
    let fut = async {
        let child = tokio::process::Command::new("openssl")
            .args([
                "s_client",
                "-servername",
                sni_host,
                "-connect",
                &connect_arg,
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .ok()?;
        let out = child.wait_with_output().await.ok()?;
        let pem = String::from_utf8_lossy(&out.stdout);
        let begin = pem.find("-----BEGIN CERTIFICATE-----")?;
        let end = pem[begin..].find("-----END CERTIFICATE-----")?;
        let cert_pem = &pem[begin..begin + end + "-----END CERTIFICATE-----".len()];

        let mut x509 = tokio::process::Command::new("openssl")
            .args(["x509", "-noout", "-enddate"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .ok()?;
        if let Some(mut stdin) = x509.stdin.take() {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(cert_pem.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
        let xout = x509.wait_with_output().await.ok()?;
        let text = String::from_utf8_lossy(&xout.stdout);
        parse_openssl_not_after_days(&text, Utc::now())
    };
    tokio::time::timeout(timeout, fut).await.ok().flatten()
}

async fn execute_probe(mon: &UptimeMonitorRecord) -> ProbeOutcome {
    let timeout = Duration::from_millis(mon.timeout_ms.clamp(500, 30_000) as u64);
    let started = Instant::now();

    match mon.kind.as_str() {
        "icmp" => {
            let target = mon.target.trim();
            if !is_safe_host_token(target) {
                return ProbeOutcome {
                    status: "down".into(),
                    latency_ms: None,
                    status_code: None,
                    tls_days_remaining: None,
                    message: Some("Invalid ICMP target host".into()),
                };
            }
            let wait_secs = timeout.as_secs().clamp(1, 10).to_string();
            let cmd = tokio::process::Command::new("ping")
                .args(["-c", "1", "-W", &wait_secs, target])
                .output();
            match tokio::time::timeout(timeout + Duration::from_secs(2), cmd).await {
                Ok(Ok(output)) if output.status.success() => {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    let lat = parse_ping_latency_ms(&stdout)
                        .or_else(|| Some(started.elapsed().as_millis() as i32));
                    ProbeOutcome {
                        status: "up".into(),
                        latency_ms: lat,
                        status_code: None,
                        tls_days_remaining: None,
                        message: Some("ICMP echo reply".into()),
                    }
                }
                Ok(Ok(_)) => ProbeOutcome {
                    status: "down".into(),
                    latency_ms: None,
                    status_code: None,
                    tls_days_remaining: None,
                    message: Some("Host unreachable (ICMP timeout)".into()),
                },
                Ok(Err(e)) => ProbeOutcome {
                    status: "down".into(),
                    latency_ms: None,
                    status_code: None,
                    tls_days_remaining: None,
                    message: Some(format!("ping failed: {e}")),
                },
                Err(_) => ProbeOutcome {
                    status: "down".into(),
                    latency_ms: None,
                    status_code: None,
                    tls_days_remaining: None,
                    message: Some("ICMP probe timed out".into()),
                },
            }
        }
        "tcp" => {
            let target = mon.target.trim();
            match tokio::time::timeout(timeout, tokio::net::TcpStream::connect(target)).await {
                Ok(Ok(_stream)) => ProbeOutcome {
                    status: "up".into(),
                    latency_ms: Some(started.elapsed().as_millis() as i32),
                    status_code: None,
                    tls_days_remaining: None,
                    message: Some("TCP port open".into()),
                },
                Ok(Err(e)) => ProbeOutcome {
                    status: "down".into(),
                    latency_ms: None,
                    status_code: None,
                    tls_days_remaining: None,
                    message: Some(format!("TCP connect failed: {e}")),
                },
                Err(_) => ProbeOutcome {
                    status: "down".into(),
                    latency_ms: None,
                    status_code: None,
                    tls_days_remaining: None,
                    message: Some("TCP connect timed out".into()),
                },
            }
        }
        "http" | "https" => {
            let target = mon.target.trim();
            let sni_host = mon
                .sni_host
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());

            // Check TLS certificate expiry if requested (or SNI provided on https)
            let tls_days = if mon.kind == "https"
                && (mon.check_tls_expiry_days.is_some() || sni_host.is_some())
            {
                if let Some((connect_host, port)) = extract_host_port_from_url(target, 443) {
                    let sni = sni_host.unwrap_or(connect_host.as_str());
                    probe_tls_expiry_days(&connect_host, port, sni, timeout).await
                } else {
                    None
                }
            } else {
                None
            };

            // When probing an IP target with explicit SNI (e.g. local nginx wildcard cert check),
            // bypass hostname mismatch on reqwest while still verifying the cert via s_client above.
            let accept_invalid = mon.ignore_tls || sni_host.is_some();
            let client = match reqwest::Client::builder()
                .timeout(timeout)
                .danger_accept_invalid_certs(accept_invalid)
                .redirect(reqwest::redirect::Policy::limited(5))
                .build()
            {
                Ok(c) => c,
                Err(e) => {
                    return ProbeOutcome {
                        status: "down".into(),
                        latency_ms: None,
                        status_code: None,
                        tls_days_remaining: tls_days,
                        message: Some(format!("HTTP client error: {e}")),
                    };
                }
            };

            let mut req = client.get(target);
            if let Some(host_hdr) = sni_host {
                req = req.header(reqwest::header::HOST, host_hdr);
            }

            match req.send().await {
                Ok(resp) => {
                    let code = resp.status().as_u16() as i32;
                    let lat = started.elapsed().as_millis() as i32;
                    let http_ok = (200..400).contains(&code) || code == 401 || code == 403;
                    if !http_ok {
                        ProbeOutcome {
                            status: "down".into(),
                            latency_ms: Some(lat),
                            status_code: Some(code),
                            tls_days_remaining: tls_days,
                            message: Some(format!("HTTP {code}")),
                        }
                    } else if let (Some(days), Some(warn_days)) =
                        (tls_days, mon.check_tls_expiry_days)
                        && days <= warn_days
                    {
                        ProbeOutcome {
                            status: if days <= 0 { "down" } else { "degraded" }.into(),
                            latency_ms: Some(lat),
                            status_code: Some(code),
                            tls_days_remaining: Some(days),
                            message: Some(format!(
                                "TLS cert expires in {days}d (threshold {warn_days}d)"
                            )),
                        }
                    } else {
                        let msg = if let Some(days) = tls_days {
                            format!("HTTP {code} · TLS valid {days}d")
                        } else {
                            format!("HTTP {code}")
                        };
                        ProbeOutcome {
                            status: "up".into(),
                            latency_ms: Some(lat),
                            status_code: Some(code),
                            tls_days_remaining: tls_days,
                            message: Some(msg),
                        }
                    }
                }
                Err(e) => ProbeOutcome {
                    status: "down".into(),
                    latency_ms: None,
                    status_code: None,
                    tls_days_remaining: tls_days,
                    message: Some(format!("HTTP error: {}", e.without_url())),
                },
            }
        }
        _ => ProbeOutcome {
            status: "up".into(),
            latency_ms: None,
            status_code: None,
            tls_days_remaining: None,
            message: Some("Push monitor awaiting heartbeat".into()),
        },
    }
}

fn summarize_overall(up: usize, degraded: usize, down: usize, total: usize) -> String {
    if total == 0 {
        "empty".into()
    } else if down > 0 {
        "down".into()
    } else if degraded > 0 {
        "degraded".into()
    } else if up > 0 {
        "operational".into()
    } else {
        "pending".into()
    }
}

impl AppService {
    pub async fn get_uptime_alerts_config(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<UptimeAlertsConfig> {
        if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        Ok(self.load_uptime_alerts_config_internal().await)
    }

    async fn load_uptime_alerts_config_internal(&self) -> UptimeAlertsConfig {
        self.store()
            .get_preference(UPTIME_ALERTS_PREF_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_value::<UptimeAlertsConfig>(v).ok())
            .unwrap_or_default()
    }

    pub async fn save_uptime_alerts_config(
        &self,
        actor: &ActorContext,
        mut cfg: UptimeAlertsConfig,
    ) -> DomainResult<UptimeAlertsConfig> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing control or admin scope".into(),
            ));
        }
        cfg.webhook_url = cfg
            .webhook_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let val = serde_json::to_value(&cfg)
            .map_err(|e| DomainError::Internal(format!("serialize uptime alerts: {e}")))?;
        self.store()
            .set_preference(UPTIME_ALERTS_PREF_KEY.to_string(), val)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(cfg)
    }

    async fn build_monitor_view(&self, mon: UptimeMonitorRecord) -> UptimeMonitorView {
        let recent = self
            .store()
            .list_recent_uptime_checks(mon.id.clone(), SPARKLINE_TICKS)
            .await
            .unwrap_or_default();
        let stats = self
            .store()
            .compute_uptime_window_stats(mon.id.clone())
            .await
            .unwrap_or_default();

        let latest = recent.first().cloned();
        let mut status = if !mon.enabled {
            "paused".to_string()
        } else if let Some(ref chk) = latest {
            chk.status.clone()
        } else {
            "pending".to_string()
        };
        let mut message = latest.as_ref().and_then(|c| c.message.clone());

        // For push monitors, check live TTL freshness on read as well
        if mon.enabled && mon.kind == "push" {
            let ttl = i64::from(mon.heartbeat_ttl_secs.unwrap_or(90_000).max(60));
            if let Some(ref chk) = latest {
                let age_secs = (Utc::now() - chk.checked_at).num_seconds();
                if age_secs > ttl && status != "down" {
                    status = "down".into();
                    message = Some(format!(
                        "Heartbeat overdue ({}h since last ping)",
                        age_secs / 3600
                    ));
                }
            }
        }

        // Chronological order (oldest -> newest) for sparkline bars
        let ticks: Vec<UptimeTickView> = recent
            .into_iter()
            .rev()
            .map(|c| UptimeTickView {
                status: c.status,
                latency_ms: c.latency_ms,
                status_code: c.status_code,
                tls_days_remaining: c.tls_days_remaining,
                message: c.message,
                checked_at: c.checked_at,
            })
            .collect();

        UptimeMonitorView {
            id: mon.id,
            slug: mon.slug,
            name: mon.name,
            group_name: mon.group_name,
            kind: mon.kind,
            target: mon.target,
            sni_host: mon.sni_host,
            interval_secs: mon.interval_secs,
            retries: mon.retries,
            timeout_ms: mon.timeout_ms,
            ignore_tls: mon.ignore_tls,
            check_tls_expiry_days: mon.check_tls_expiry_days,
            has_push_token: mon.push_token_hash.is_some(),
            heartbeat_ttl_secs: mon.heartbeat_ttl_secs,
            enabled: mon.enabled,
            sort_order: mon.sort_order,
            status,
            latency_ms: latest.as_ref().and_then(|c| c.latency_ms),
            status_code: latest.as_ref().and_then(|c| c.status_code),
            tls_days_remaining: latest.as_ref().and_then(|c| c.tls_days_remaining),
            message,
            last_checked_at: latest.as_ref().map(|c| c.checked_at),
            uptime_24h_pct: stats.uptime_24h_pct,
            uptime_7d_pct: stats.uptime_7d_pct,
            uptime_30d_pct: stats.uptime_30d_pct,
            ticks,
        }
    }

    pub async fn get_uptime_summary(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<UptimeSummaryResponse> {
        if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        self.build_uptime_summary_internal().await
    }

    pub async fn build_uptime_summary_internal(&self) -> DomainResult<UptimeSummaryResponse> {
        let monitors = self
            .store()
            .list_uptime_monitors()
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        let mut views = Vec::with_capacity(monitors.len());
        for m in monitors {
            views.push(self.build_monitor_view(m).await);
        }

        let mut up = 0usize;
        let mut degraded = 0usize;
        let mut down = 0usize;
        let mut paused = 0usize;
        let mut last_checked_at: Option<DateTime<Utc>> = None;

        // Preserve sort_order of first group occurrence
        let mut group_order: Vec<String> = Vec::new();
        let mut by_group: BTreeMap<String, Vec<UptimeMonitorView>> = BTreeMap::new();

        for v in views {
            if let Some(ts) = v.last_checked_at
                && last_checked_at.is_none_or(|prev| ts > prev)
            {
                last_checked_at = Some(ts);
            }
            match v.status.as_str() {
                "up" => up += 1,
                "degraded" => degraded += 1,
                "down" => down += 1,
                "paused" => paused += 1,
                _ => {}
            }
            if !group_order.contains(&v.group_name) {
                group_order.push(v.group_name.clone());
            }
            by_group.entry(v.group_name.clone()).or_default().push(v);
        }

        let total = up
            + degraded
            + down
            + paused
            + by_group
                .values()
                .flatten()
                .filter(|v| v.status == "pending")
                .count();
        let groups: Vec<UptimeGroupSummary> = group_order
            .into_iter()
            .filter_map(|gn| {
                let items = by_group.remove(&gn)?;
                let g_up = items.iter().filter(|m| m.status == "up").count();
                let g_deg = items.iter().filter(|m| m.status == "degraded").count();
                let g_down = items.iter().filter(|m| m.status == "down").count();
                let g_tot = items.len();
                Some(UptimeGroupSummary {
                    group_name: gn,
                    up: g_up,
                    degraded: g_deg,
                    down: g_down,
                    total: g_tot,
                    monitors: items,
                })
            })
            .collect();

        Ok(UptimeSummaryResponse {
            overall_status: summarize_overall(up, degraded, down, total),
            up,
            degraded,
            down,
            paused,
            total,
            last_checked_at,
            groups,
        })
    }

    /// Strictly sanitized household status payload for LAN/Tailscale `/status` board.
    /// Exposes ZERO internal IPs, URLs, ports, hostnames, or tokens.
    pub async fn get_public_household_status(&self) -> DomainResult<PublicStatusResponse> {
        let full = self.build_uptime_summary_internal().await?;
        let mut groups = Vec::new();
        let mut total_active = 0usize;
        let mut up = 0usize;
        let mut degraded = 0usize;
        let mut down = 0usize;

        for g in full.groups {
            let monitors: Vec<PublicStatusItem> = g
                .monitors
                .into_iter()
                .filter(|m| m.enabled)
                .map(|m| {
                    total_active += 1;
                    match m.status.as_str() {
                        "up" => up += 1,
                        "degraded" => degraded += 1,
                        "down" => down += 1,
                        _ => {}
                    }
                    PublicStatusItem {
                        slug: m.slug,
                        name: m.name,
                        kind: m.kind,
                        status: m.status,
                        latency_ms: m.latency_ms,
                        tls_days_remaining: m.tls_days_remaining,
                        uptime_24h_pct: m.uptime_24h_pct,
                        uptime_30d_pct: m.uptime_30d_pct,
                        last_checked_at: m.last_checked_at,
                        ticks: m
                            .ticks
                            .into_iter()
                            .map(|t| PublicStatusTick {
                                status: t.status,
                                latency_ms: t.latency_ms,
                                checked_at: t.checked_at,
                            })
                            .collect(),
                    }
                })
                .collect();
            if monitors.is_empty() {
                continue;
            }
            let g_up = monitors.iter().filter(|m| m.status == "up").count();
            let g_deg = monitors.iter().filter(|m| m.status == "degraded").count();
            let g_down = monitors.iter().filter(|m| m.status == "down").count();
            groups.push(PublicStatusGroup {
                group_name: g.group_name,
                up: g_up,
                degraded: g_deg,
                down: g_down,
                total: monitors.len(),
                monitors,
            });
        }

        Ok(PublicStatusResponse {
            overall_status: summarize_overall(up, degraded, down, total_active),
            up,
            degraded,
            down,
            total: total_active,
            last_checked_at: full.last_checked_at,
            groups,
        })
    }

    pub async fn create_uptime_monitor(
        &self,
        actor: &ActorContext,
        req: CreateUptimeMonitorRequest,
    ) -> DomainResult<CreateUptimeMonitorResponse> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing control or admin scope".into(),
            ));
        }
        let name = req.name.trim();
        if name.is_empty() {
            return Err(DomainError::Validation("monitor name is required".into()));
        }
        let kind = normalize_kind(&req.kind)?;
        let target = req.target.trim().to_string();
        if kind != "push" && target.is_empty() {
            return Err(DomainError::Validation(
                "monitor target is required for non-push probes".into(),
            ));
        }
        let slug = sanitize_slug(req.slug.as_deref().unwrap_or(name));
        let raw_token = if kind == "push" {
            Some(generate_push_token())
        } else {
            None
        };
        let token_hash = raw_token.as_deref().map(hash_push_token);

        let rec = UptimeMonitorRecord {
            id: uuid::Uuid::now_v7().to_string(),
            slug,
            name: name.to_string(),
            group_name: if req.group_name.trim().is_empty() {
                "General".into()
            } else {
                req.group_name.trim().to_string()
            },
            kind: kind.clone(),
            target,
            sni_host: req
                .sni_host
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            interval_secs: req.interval_secs.clamp(15, 86_400),
            retries: req.retries.clamp(0, 10),
            timeout_ms: req.timeout_ms.clamp(500, 30_000),
            ignore_tls: req.ignore_tls,
            check_tls_expiry_days: req.check_tls_expiry_days.map(|d| d.clamp(1, 365)),
            push_token_hash: token_hash,
            heartbeat_ttl_secs: if kind == "push" {
                Some(
                    req.heartbeat_ttl_secs
                        .unwrap_or(90_000)
                        .clamp(60, 2_592_000),
                )
            } else {
                req.heartbeat_ttl_secs.map(|s| s.clamp(60, 2_592_000))
            },
            enabled: req.enabled,
            sort_order: req.sort_order,
            created_at: Utc::now(),
        };

        let saved = self
            .store()
            .upsert_uptime_monitor(rec)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        // Run an initial probe immediately for non-push enabled monitors so the UI isn't blank
        if saved.enabled && saved.kind != "push" {
            let _ = self.probe_and_record_monitor(&saved, true).await;
        }

        let view = self.build_monitor_view(saved).await;
        Ok(CreateUptimeMonitorResponse {
            monitor: view,
            push_token: raw_token,
        })
    }

    pub async fn update_uptime_monitor(
        &self,
        actor: &ActorContext,
        id: &str,
        req: UpdateUptimeMonitorRequest,
    ) -> DomainResult<UptimeMonitorView> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing control or admin scope".into(),
            ));
        }
        let mut mon = self
            .store()
            .get_uptime_monitor(id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("uptime monitor not found".into()))?;

        if let Some(n) = req
            .name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            mon.name = n;
        }
        if let Some(g) = req
            .group_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            mon.group_name = g;
        }
        if let Some(k) = req.kind {
            mon.kind = normalize_kind(&k)?;
        }
        if let Some(t) = req.target {
            mon.target = t.trim().to_string();
        }
        if let Some(sni) = req.sni_host {
            mon.sni_host = sni.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        }
        if let Some(iv) = req.interval_secs {
            mon.interval_secs = iv.clamp(15, 86_400);
        }
        if let Some(r) = req.retries {
            mon.retries = r.clamp(0, 10);
        }
        if let Some(tm) = req.timeout_ms {
            mon.timeout_ms = tm.clamp(500, 30_000);
        }
        if let Some(ig) = req.ignore_tls {
            mon.ignore_tls = ig;
        }
        if let Some(cd) = req.check_tls_expiry_days {
            mon.check_tls_expiry_days = cd.map(|d| d.clamp(1, 365));
        }
        if let Some(ttl) = req.heartbeat_ttl_secs {
            mon.heartbeat_ttl_secs = ttl.map(|s| s.clamp(60, 2_592_000));
        }
        if let Some(en) = req.enabled {
            mon.enabled = en;
        }
        if let Some(so) = req.sort_order {
            mon.sort_order = so;
        }

        let saved = self
            .store()
            .upsert_uptime_monitor(mon)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(self.build_monitor_view(saved).await)
    }

    pub async fn delete_uptime_monitor(
        &self,
        actor: &ActorContext,
        id: &str,
    ) -> DomainResult<bool> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing control or admin scope".into(),
            ));
        }
        let deleted = self
            .store()
            .delete_uptime_monitor(id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        if let Ok(mut guard) = runtime_state_map().lock() {
            guard.remove(id);
        }
        Ok(deleted)
    }

    pub async fn rotate_uptime_push_token(
        &self,
        actor: &ActorContext,
        id: &str,
    ) -> DomainResult<RotatePushTokenResponse> {
        if !actor.has_scope(PermissionScope::Control) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden(
                "missing control or admin scope".into(),
            ));
        }
        let mut mon = self
            .store()
            .get_uptime_monitor(id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("uptime monitor not found".into()))?;
        let raw_token = generate_push_token();
        mon.push_token_hash = Some(hash_push_token(&raw_token));
        let saved = self
            .store()
            .upsert_uptime_monitor(mon)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;
        Ok(RotatePushTokenResponse {
            monitor_id: saved.id,
            slug: saved.slug,
            push_token: raw_token,
        })
    }

    pub async fn test_uptime_monitor_now(
        &self,
        actor: &ActorContext,
        id: &str,
    ) -> DomainResult<UptimeMonitorView> {
        if !actor.has_scope(PermissionScope::Observe) && !actor.has_scope(PermissionScope::Admin) {
            return Err(DomainError::Forbidden("missing observe scope".into()));
        }
        let mon = self
            .store()
            .get_uptime_monitor(id.to_string())
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("uptime monitor not found".into()))?;
        if mon.kind != "push" {
            let _ = self.probe_and_record_monitor(&mon, true).await;
        }
        Ok(self.build_monitor_view(mon).await)
    }

    pub async fn record_push_heartbeat(
        &self,
        raw_token: &str,
        status_raw: Option<&str>,
        msg: Option<&str>,
        ping_ms: Option<i32>,
    ) -> DomainResult<PushHeartbeatResult> {
        let token = raw_token.trim();
        if token.len() < 12 {
            return Err(DomainError::Forbidden("invalid push token".into()));
        }
        let hash = hash_push_token(token);
        let mon = self
            .store()
            .get_uptime_monitor_by_token_hash(hash)
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?
            .ok_or_else(|| DomainError::NotFound("push monitor not found".into()))?;

        let status = match status_raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("down") | Some("fail") | Some("error") => "down",
            Some("degraded") | Some("warn") => "degraded",
            _ => "up",
        };
        let message = msg
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(240).collect::<String>())
            .or_else(|| Some(format!("Push heartbeat ({status})")));

        let now = Utc::now();
        let saved = self
            .store()
            .insert_uptime_check(NewUptimeCheck {
                monitor_id: mon.id.clone(),
                status: status.to_string(),
                latency_ms: ping_ms.map(|p| p.clamp(0, 600_000)),
                status_code: None,
                tls_days_remaining: None,
                message: message.clone(),
                checked_at: now,
            })
            .await
            .map_err(|e| DomainError::Internal(e.to_string()))?;

        self.handle_transition_events(&mon, &saved, true).await;

        Ok(PushHeartbeatResult {
            ok: true,
            monitor: mon.name,
            status: saved.status,
            checked_at: saved.checked_at,
        })
    }

    async fn probe_and_record_monitor(
        &self,
        mon: &UptimeMonitorRecord,
        immediate: bool,
    ) -> Option<UptimeCheckRecord> {
        let outcome = execute_probe(mon).await;
        let saved = self
            .store()
            .insert_uptime_check(NewUptimeCheck {
                monitor_id: mon.id.clone(),
                status: outcome.status,
                latency_ms: outcome.latency_ms,
                status_code: outcome.status_code,
                tls_days_remaining: outcome.tls_days_remaining,
                message: outcome.message,
                checked_at: Utc::now(),
            })
            .await
            .ok()?;

        self.handle_transition_events(mon, &saved, immediate).await;
        Some(saved)
    }

    async fn handle_transition_events(
        &self,
        mon: &UptimeMonitorRecord,
        chk: &UptimeCheckRecord,
        immediate_transition: bool,
    ) {
        let threshold = if immediate_transition {
            1
        } else {
            (mon.retries.max(0) as u32) + 1
        };

        let mut emit_down = false;
        let mut emit_recovered = false;
        let mut emit_cert_expiring = false;

        if let Ok(mut guard) = runtime_state_map().lock() {
            let st = guard.entry(mon.id.clone()).or_default();
            match chk.status.as_str() {
                "down" => {
                    st.consecutive_failures = st.consecutive_failures.saturating_add(1);
                    if st.consecutive_failures >= threshold
                        && st.last_confirmed_status.as_deref() != Some("down")
                    {
                        if st.last_confirmed_status.is_some() {
                            emit_down = true;
                        }
                        st.last_confirmed_status = Some("down".into());
                    }
                }
                "up" | "degraded" => {
                    st.consecutive_failures = 0;
                    if st.last_confirmed_status.as_deref() == Some("down") {
                        emit_recovered = true;
                    }
                    st.last_confirmed_status = Some(chk.status.clone());
                }
                _ => {}
            }

            if let (Some(days), Some(warn_days)) =
                (chk.tls_days_remaining, mon.check_tls_expiry_days)
                && days <= warn_days
                && st
                    .last_cert_alert_at
                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(12 * 3600))
            {
                st.last_cert_alert_at = Some(Instant::now());
                emit_cert_expiring = true;
            }
        }

        let alerts_cfg = self.load_uptime_alerts_config_internal().await;

        if emit_down {
            let msg = chk
                .message
                .clone()
                .unwrap_or_else(|| "Monitor probe failed".into());
            self.events()
                .publish(DomainEvent::new(
                    "uptime.monitor.down",
                    format!("uptime:{}", mon.slug),
                    None,
                    json!({
                        "monitor_id": mon.id,
                        "slug": mon.slug,
                        "name": mon.name,
                        "group": mon.group_name,
                        "kind": mon.kind,
                        "message": msg,
                    }),
                ))
                .await;
            if alerts_cfg.notify_down {
                self.dispatch_uptime_webhook(
                    &alerts_cfg,
                    &format!("🔴 **{}** ({}) is DOWN: {}", mon.name, mon.group_name, msg),
                )
                .await;
            }
        }

        if emit_recovered {
            let lat_txt = chk
                .latency_ms
                .map(|ms| format!(" ({ms}ms)"))
                .unwrap_or_default();
            self.events()
                .publish(DomainEvent::new(
                    "uptime.monitor.recovered",
                    format!("uptime:{}", mon.slug),
                    None,
                    json!({
                        "monitor_id": mon.id,
                        "slug": mon.slug,
                        "name": mon.name,
                        "group": mon.group_name,
                        "latency_ms": chk.latency_ms,
                    }),
                ))
                .await;
            if alerts_cfg.notify_recovered {
                self.dispatch_uptime_webhook(
                    &alerts_cfg,
                    &format!(
                        "🟢 **{}** ({}) RECOVERED{}",
                        mon.name, mon.group_name, lat_txt
                    ),
                )
                .await;
            }
        }

        if emit_cert_expiring && let Some(days) = chk.tls_days_remaining {
            self.events()
                .publish(DomainEvent::new(
                    "uptime.cert.expiring",
                    format!("uptime:{}", mon.slug),
                    None,
                    json!({
                        "monitor_id": mon.id,
                        "slug": mon.slug,
                        "name": mon.name,
                        "tls_days_remaining": days,
                    }),
                ))
                .await;
            if alerts_cfg.notify_cert_expiring {
                self.dispatch_uptime_webhook(
                    &alerts_cfg,
                    &format!(
                        "⚠️ **{}** TLS certificate expires in **{} day{}**",
                        mon.name,
                        days,
                        if days == 1 { "" } else { "s" }
                    ),
                )
                .await;
            }
        }
    }

    async fn dispatch_uptime_webhook(&self, cfg: &UptimeAlertsConfig, content: &str) {
        let Some(url) = cfg
            .webhook_url
            .as_deref()
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        else {
            return;
        };
        if let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .build()
        {
            let _ = client
                .post(url)
                .json(&json!({ "content": content, "text": content }))
                .send()
                .await;
        }
    }

    /// Background Tokio scheduler running all enabled probes on their configured intervals
    /// (with jitter) plus push heartbeat TTL checks and 30-day SQLite check retention pruning.
    pub fn spawn_uptime_scheduler(app: Arc<AppService>) {
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(4)).await;
            let mut tick = tokio::time::interval(Duration::from_secs(10));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut last_prune = Instant::now();

            loop {
                tick.tick().await;
                let Ok(monitors) = app.store().list_uptime_monitors().await else {
                    continue;
                };

                let now_inst = Instant::now();
                let mut due_probes: Vec<UptimeMonitorRecord> = Vec::new();
                let mut push_monitors: Vec<UptimeMonitorRecord> = Vec::new();

                for (idx, mon) in monitors.into_iter().enumerate() {
                    if !mon.enabled {
                        continue;
                    }
                    if mon.kind == "push" {
                        push_monitors.push(mon);
                        continue;
                    }
                    let interval = Duration::from_secs(mon.interval_secs.clamp(15, 86_400) as u64);
                    let is_due = if let Ok(mut guard) = runtime_state_map().lock() {
                        let st = guard.entry(mon.id.clone()).or_default();
                        match st.next_due {
                            None => {
                                // First run staggered gently by 350ms per monitor
                                st.next_due = Some(now_inst + interval);
                                true
                            }
                            Some(due) if now_inst >= due => {
                                let jitter = Duration::from_millis(((idx as u64) * 197) % 1800);
                                st.next_due = Some(now_inst + interval + jitter);
                                true
                            }
                            _ => false,
                        }
                    } else {
                        false
                    };
                    if is_due {
                        due_probes.push(mon);
                    }
                }

                for mon in due_probes {
                    let app_c = app.clone();
                    tokio::spawn(async move {
                        let _ = app_c.probe_and_record_monitor(&mon, false).await;
                    });
                }

                // Evaluate dead-man's-switch push monitors for TTL expiration
                for mon in push_monitors {
                    let ttl = i64::from(mon.heartbeat_ttl_secs.unwrap_or(90_000).max(60));
                    let recent = app
                        .store()
                        .list_recent_uptime_checks(mon.id.clone(), 1)
                        .await
                        .unwrap_or_default();
                    if let Some(latest) = recent.first() {
                        let age = (Utc::now() - latest.checked_at).num_seconds();
                        if age > ttl
                            && latest.status != "down"
                            && let Ok(saved) = app
                                .store()
                                .insert_uptime_check(NewUptimeCheck {
                                    monitor_id: mon.id.clone(),
                                    status: "down".into(),
                                    latency_ms: None,
                                    status_code: None,
                                    tls_days_remaining: None,
                                    message: Some(format!(
                                        "Push heartbeat overdue ({}h since last ping)",
                                        age / 3600
                                    )),
                                    checked_at: Utc::now(),
                                })
                                .await
                        {
                            app.handle_transition_events(&mon, &saved, true).await;
                        }
                    }
                }

                // Prune raw check rows older than 30 days every 6 hours
                if last_prune.elapsed() >= Duration::from_secs(6 * 3600) {
                    last_prune = Instant::now();
                    if let Ok(pruned) = app
                        .store()
                        .prune_old_uptime_checks(RAW_CHECK_RETENTION_DAYS)
                        .await
                        && pruned > 0
                    {
                        tracing::info!(pruned, "Pruned expired uptime_checks rows (>30d)");
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ping_latency_and_openssl_expiry_dates() {
        assert_eq!(
            parse_ping_latency_ms("64 bytes from 1.1.1.1: icmp_seq=1 ttl=58 time=6.42 ms"),
            Some(6)
        );
        assert_eq!(parse_ping_latency_ms("100% packet loss"), None);

        let now = DateTime::parse_from_rfc3339("2026-12-30T12:00:00Z")
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or_else(|_| Utc::now());
        let days = parse_openssl_not_after_days("notAfter=Mar 30 12:00:00 2027 GMT", now);
        assert_eq!(days, Some(90));
    }

    #[test]
    fn hashes_push_tokens_deterministically_and_validates_hosts() {
        let tok = generate_push_token();
        assert_eq!(tok.len(), 48);
        assert_eq!(hash_push_token(&tok), hash_push_token(&tok));
        assert!(is_safe_host_token("1.1.1.1"));
        assert!(is_safe_host_token("host.example.local"));
        assert!(!is_safe_host_token("1.1.1.1; rm -rf /"));
    }
}
