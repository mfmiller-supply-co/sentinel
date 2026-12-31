//! Sentinel Layer-7 Household Access Policy Firewall Engine, 1-Tap Device Enrollment,
//! Access Request Approval Workflow, and Forward-Auth SSO Evaluation.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Mutex, OnceLock};

use chrono::{DateTime, Datelike, Duration, Local, Timelike, Utc};
use rand::{Rng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use sentinel_core::{
    ActorContext, ActorId, DomainError, DomainEvent, DomainResult, EventSeverity, PermissionScope,
    TransportKind,
};
use sentinel_storage::{
    AccessPolicyRecord, AccessRequestRecord, DeviceEnrollmentRecord, LinkedDeviceRecord,
    NewAccessPolicyRecord, NewAccessRequestRecord, NewDeviceEnrollmentRecord, PolicyConditions,
    PolicyTimeWindow, SessionRecord, UpdateAccessPolicyPatch, UpdateDeviceTrustPatch,
    UpsertLinkedDeviceRecord,
};

use crate::ai_agent::ExecuteAgentActionRequest;
use crate::devices_service::hash_session_token;
use crate::pwa_service::{PushNotificationAction, PushNotificationPayload};
use crate::service::{AppService, AuthSessionInfo, map_storage, require_scope};

const ACTION_APPROVALS_PREF_KEY: &str = "firewall.action_approvals_v1";
const MAX_FIREWALL_FLOWS: usize = 150;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionApprovalRecord {
    pub id: String,
    pub tool_name: String,
    #[serde(default)]
    pub arguments: Value,
    pub ai_provider: String,
    pub summary: String,
    pub policy_id: Option<String>,
    pub policy_name: Option<String>,
    pub requested_by_actor_id: String,
    pub requested_by_label: String,
    /// "pending" | "approved" | "denied" | "expired"
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub resolved_at: Option<DateTime<Utc>>,
    pub resolved_by: Option<String>,
    pub execution_result: Option<Value>,
    #[serde(default)]
    pub push_delivered: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FirewallFlowEntry {
    pub id: String,
    pub timestamp: DateTime<Utc>,
    pub subject: String,
    pub source_zone: String,
    pub dest_zone: String,
    pub target_type: String,
    pub target_id: String,
    pub action: String,
    pub effect: String,
    pub allowed: bool,
    pub requires_approval: bool,
    pub dry_run: bool,
    pub simulated: bool,
    pub policy_id: Option<String>,
    pub policy_name: Option<String>,
    pub reason: String,
}

static FIREWALL_FLOWS: OnceLock<Mutex<VecDeque<FirewallFlowEntry>>> = OnceLock::new();

pub fn record_firewall_flow(entry: FirewallFlowEntry) {
    let buf =
        FIREWALL_FLOWS.get_or_init(|| Mutex::new(VecDeque::with_capacity(MAX_FIREWALL_FLOWS)));
    if let Ok(mut guard) = buf.lock() {
        guard.push_front(entry);
        while guard.len() > MAX_FIREWALL_FLOWS {
            guard.pop_back();
        }
    }
}

pub fn list_recent_firewall_flows() -> Vec<FirewallFlowEntry> {
    let buf =
        FIREWALL_FLOWS.get_or_init(|| Mutex::new(VecDeque::with_capacity(MAX_FIREWALL_FLOWS)));
    buf.lock()
        .map(|g| g.iter().cloned().collect())
        .unwrap_or_default()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PolicyEvalInput {
    pub user_id: ActorId,
    pub role_id: Option<String>,
    pub device_id: Option<String>,
    pub is_admin: bool,
    pub client_ip: Option<String>,
    /// "service" | "resource" | "resource_kind" | "space" | "section" | "command" | "ai_tool" | "ai_risk" | "automation" | "all"
    pub target_type: String,
    pub target_id: Option<String>,
    /// Optional secondary kind (e.g. "camera", "light", "thermostat") when target_type == "resource"
    pub target_kind: Option<String>,
    /// "view" | "control" | "access" | "snapshot" | "stream" | "invoke" | "*"
    pub action: String,
    /// Optional explicit subject kind ("user" | "ai_agent" | "api_token" | "automation")
    #[serde(default)]
    pub subject_kind: Option<String>,
    /// AI provider identifier when evaluating AI tool policies ("local" | "ollama" | "openai" | "anthropic" | "gemini" | "mcp")
    #[serde(default)]
    pub ai_provider: Option<String>,
    /// API / MCP token ID when evaluating token-based access
    #[serde(default)]
    pub token_id: Option<String>,
    /// Explicit UniFi-style source trust zone ("household" | "devices" | "ai_agents" | "api_mcp" | "guests" | "external")
    #[serde(default)]
    pub source_zone: Option<String>,
    /// AI tool risk tier ("read_only" | "safe_reversible_mutation" | "guarded_high_impact")
    #[serde(default)]
    pub target_risk: Option<String>,
    /// Space / room IDs that contain the target resource (for target_type == "space")
    #[serde(default)]
    pub target_space_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PolicyTraceEntry {
    pub policy_id: String,
    pub policy_name: String,
    pub priority: i32,
    pub effect: String,
    pub matched: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PolicyDecision {
    pub allowed: bool,
    /// "allow" | "deny" | "require_approval" | "audit"
    pub effect: String,
    pub matched_policy_id: Option<String>,
    pub matched_policy_name: Option<String>,
    pub reason: String,
    pub trace: Vec<PolicyTraceEntry>,
    #[serde(default)]
    pub requires_approval: bool,
    #[serde(default)]
    pub audit_logged: bool,
    #[serde(default)]
    pub dry_run_matched: bool,
}

fn rate_limit_buckets() -> &'static Mutex<HashMap<String, Vec<DateTime<Utc>>>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, Vec<DateTime<Utc>>>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_and_record_rate_limit(key: &str, max_per_hour: u32, now: DateTime<Utc>) -> bool {
    let cutoff = now - Duration::hours(1);
    let Ok(mut map) = rate_limit_buckets().lock() else {
        return true;
    };
    let entries = map.entry(key.to_string()).or_default();
    entries.retain(|ts| *ts >= cutoff);
    if entries.len() >= max_per_hour as usize {
        return false;
    }
    entries.push(now);
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnrollmentPublicInfo {
    pub valid: bool,
    pub label: String,
    pub target_user_label: String,
    pub target_role_name: String,
    pub auto_approve: bool,
    pub lan_only: bool,
    pub expires_at: DateTime<Utc>,
    pub trust_expires_at: Option<DateTime<Utc>>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RedeemEnrollmentResult {
    pub raw_session: String,
    pub session: AuthSessionInfo,
    pub device_id: String,
    pub trust_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CurrentDeviceTrustStatus {
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub trust_status: String,
    pub trust_expires_at: Option<DateTime<Utc>>,
    pub lan_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ForwardAuthResult {
    pub allowed: bool,
    pub user_id: ActorId,
    pub username: String,
    pub role_id: String,
    pub role_name: String,
    pub device_id: Option<String>,
    pub service_id: Option<String>,
    pub service_name: Option<String>,
    pub decision: PolicyDecision,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccessMatrixServiceEntry {
    pub service_id: String,
    pub name: String,
    pub url: String,
    pub has_allowlist: bool,
    pub allowed_user_ids: Vec<String>,
    pub allowed_device_ids: Vec<String>,
    pub denied_user_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccessMatrixSummary {
    pub pending_requests_count: usize,
    pub pending_devices_count: usize,
    pub active_policies_count: usize,
    pub services: Vec<AccessMatrixServiceEntry>,
}

/// Checks if a client IP belongs to a private RFC1918 LAN, loopback, or Tailscale CGNAT/ULA network.
#[must_use]
pub fn is_lan_or_tailscale_ip(raw_ip: &str) -> bool {
    let trimmed = raw_ip.trim();
    let Ok(ip) = trimmed.parse::<IpAddr>() else {
        return false;
    };
    match ip {
        IpAddr::V4(v4) => is_private_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_private_v4(mapped);
            }
            is_private_v6(v6)
        }
    }
}

fn is_private_v4(v4: Ipv4Addr) -> bool {
    let oct = v4.octets();
    v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        // Tailscale CGNAT 100.64.0.0/10
        || (oct[0] == 100 && (oct[1] & 0b1100_0000) == 64)
}

fn is_private_v6(v6: Ipv6Addr) -> bool {
    let seg = v6.segments();
    v6.is_loopback()
        // Unique Local Addresses fc00::/7 (includes Tailscale fd7a:115c:a1e0::/48)
        || (seg[0] & 0xfe00) == 0xfc00
        // Link-local fe80::/10
        || (seg[0] & 0xffc0) == 0xfe80
}

/// Matches a client IP string against an exact IP or IPv4/IPv6 CIDR (e.g., "192.168.1.0/24").
#[must_use]
pub fn ip_matches_cidr(raw_ip: &str, cidr: &str) -> bool {
    let Ok(ip) = raw_ip.trim().parse::<IpAddr>() else {
        return false;
    };
    let cidr = cidr.trim();
    if let Some((net_str, prefix_str)) = cidr.split_once('/') {
        let Ok(net_ip) = net_str.trim().parse::<IpAddr>() else {
            return false;
        };
        let Ok(prefix) = prefix_str.trim().parse::<u32>() else {
            return false;
        };
        match (ip, net_ip) {
            (IpAddr::V4(a), IpAddr::V4(b)) if prefix <= 32 => {
                let mask = if prefix == 0 {
                    0u32
                } else {
                    !0u32 << (32 - prefix)
                };
                (u32::from(a) & mask) == (u32::from(b) & mask)
            }
            (IpAddr::V6(a), IpAddr::V6(b)) if prefix <= 128 => {
                let mask = if prefix == 0 {
                    0u128
                } else {
                    !0u128 << (128 - prefix)
                };
                (u128::from(a) & mask) == (u128::from(b) & mask)
            }
            _ => false,
        }
    } else {
        cidr.parse::<IpAddr>().is_ok_and(|exact| exact == ip)
    }
}

fn parse_hhmm(raw: &str) -> Option<u32> {
    let (h_str, m_str) = raw.trim().split_once(':')?;
    let h: u32 = h_str.parse().ok()?;
    let m: u32 = m_str.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some(h * 60 + m)
}

#[must_use]
pub fn matches_time_window_at(tw: &PolicyTimeWindow, now_mins: u32, weekday_sun0: u8) -> bool {
    if let Some(ref days) = tw.days
        && !days.is_empty()
        && !days.contains(&weekday_sun0)
    {
        return false;
    }
    let Some(start) = parse_hhmm(&tw.start_hhmm) else {
        return true;
    };
    let Some(end) = parse_hhmm(&tw.end_hhmm) else {
        return true;
    };
    if start <= end {
        now_mins >= start && now_mins <= end
    } else {
        // Overnight window (e.g. 22:00..06:00)
        now_mins >= start || now_mins <= end
    }
}

fn matches_time_window_now(tw: &PolicyTimeWindow) -> bool {
    let now = Local::now();
    let now_mins = now.hour() * 60 + now.minute();
    let weekday_sun0 = now.weekday().num_days_from_sunday() as u8;
    matches_time_window_at(tw, now_mins, weekday_sun0)
}

fn action_matches(policy_actions: &[String], action: &str) -> bool {
    if policy_actions.is_empty() {
        return true;
    }
    policy_actions.iter().any(|a| {
        let clean = a.trim();
        clean == "*"
            || clean.eq_ignore_ascii_case(action)
            || (clean.eq_ignore_ascii_case("control") && action.eq_ignore_ascii_case("view"))
    })
}

fn is_cloud_ai_provider(provider: &str) -> bool {
    matches!(
        provider.to_ascii_lowercase().as_str(),
        "openai"
            | "anthropic"
            | "claude"
            | "gemini"
            | "google"
            | "openrouter"
            | "cloud"
            | "cloud_llm"
    )
}

fn is_local_ai_provider(provider: &str) -> bool {
    matches!(
        provider.to_ascii_lowercase().as_str(),
        "local" | "sentinel_local" | "ollama" | "lmstudio" | "vllm"
    )
}

fn derive_source_zone(input: &PolicyEvalInput) -> &'static str {
    if let Some(ref explicit) = input.source_zone {
        return match explicit.to_ascii_lowercase().as_str() {
            "household" => "household",
            "devices" => "devices",
            "ai_agents" | "ai" => "ai_agents",
            "api_mcp" | "api" | "mcp" => "api_mcp",
            "guests" | "guest" => "guests",
            "external" | "wan" => "external",
            "automations" => "automations",
            _ => "household",
        };
    }
    if input.subject_kind.as_deref() == Some("ai_agent") || input.ai_provider.is_some() {
        if input
            .ai_provider
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case("mcp"))
        {
            return "api_mcp";
        }
        return "ai_agents";
    }
    if input.subject_kind.as_deref() == Some("api_token") || input.token_id.is_some() {
        return "api_mcp";
    }
    if input
        .role_id
        .as_deref()
        .is_some_and(|r| r.to_ascii_lowercase().contains("guest"))
    {
        return "guests";
    }
    if input
        .client_ip
        .as_deref()
        .is_some_and(|ip| !is_lan_or_tailscale_ip(ip))
    {
        return "external";
    }
    if input.device_id.is_some() {
        return "devices";
    }
    "household"
}

fn matches_wildcard_pattern(pattern: &str, actual: &str) -> bool {
    let p = pattern.trim().to_ascii_lowercase();
    let a = actual.trim().to_ascii_lowercase();
    if p.is_empty() || p == "*" {
        return true;
    }
    if let Some(prefix) = p.strip_suffix('*') {
        return a.starts_with(prefix);
    }
    if let Some(suffix) = p.strip_prefix('*') {
        return a.ends_with(suffix);
    }
    p == a
}

fn ai_provider_matches(expected: &str, actual: &str) -> bool {
    let e = expected.trim().to_ascii_lowercase();
    let a = actual.trim().to_ascii_lowercase();
    if e.is_empty() || e == "*" || e == "all" {
        return true;
    }
    if e == "cloud_llm" || e == "cloud" {
        return is_cloud_ai_provider(&a);
    }
    if e == "local_only" || e == "local_llm" {
        return is_local_ai_provider(&a);
    }
    e == a
}

fn subject_matches(policy: &AccessPolicyRecord, input: &PolicyEvalInput) -> bool {
    let is_ai_call =
        input.subject_kind.as_deref() == Some("ai_agent") || input.ai_provider.is_some();
    let is_token_call =
        input.subject_kind.as_deref() == Some("api_token") || input.token_id.is_some();
    match policy.subject_type.as_str() {
        "any" => true,
        "user" => {
            !is_ai_call
                && policy
                    .subject_id
                    .as_deref()
                    .is_some_and(|id| id == input.user_id.to_string())
        }
        "role" => {
            !is_ai_call
                && policy
                    .subject_id
                    .as_deref()
                    .is_some_and(|id| input.role_id.as_deref() == Some(id))
        }
        "device" => {
            !is_ai_call
                && policy
                    .subject_id
                    .as_deref()
                    .is_some_and(|id| input.device_id.as_deref() == Some(id))
        }
        "ai_agent" => {
            if !is_ai_call {
                return false;
            }
            let expected = policy.subject_id.as_deref().unwrap_or("*");
            let actual = input.ai_provider.as_deref().unwrap_or("local");
            ai_provider_matches(expected, actual)
        }
        "api_token" => {
            if !is_token_call {
                return false;
            }
            match policy
                .subject_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                None | Some("*") => true,
                Some(expected) => input
                    .token_id
                    .as_deref()
                    .is_some_and(|actual| actual.eq_ignore_ascii_case(expected)),
            }
        }
        "zone" => {
            let expected = policy.subject_id.as_deref().unwrap_or("*");
            if expected == "*" || expected.is_empty() {
                return true;
            }
            let actual_zone = derive_source_zone(input);
            if expected.eq_ignore_ascii_case("external") {
                return actual_zone == "external"
                    || input
                        .client_ip
                        .as_deref()
                        .is_some_and(|ip| !is_lan_or_tailscale_ip(ip));
            }
            expected.eq_ignore_ascii_case(actual_zone)
        }
        _ => false,
    }
}

fn target_matches(policy: &AccessPolicyRecord, input: &PolicyEvalInput) -> bool {
    let tid = policy
        .target_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match policy.target_type.as_str() {
        "all" => true,
        "service" => {
            input.target_type == "service"
                && match tid {
                    None | Some("*") => true,
                    Some(expected) => input
                        .target_id
                        .as_deref()
                        .is_some_and(|actual| actual.eq_ignore_ascii_case(expected)),
                }
        }
        "resource" => {
            input.target_type == "resource"
                && match tid {
                    None | Some("*") => true,
                    Some(expected) => input
                        .target_id
                        .as_deref()
                        .is_some_and(|actual| actual.eq_ignore_ascii_case(expected)),
                }
        }
        "resource_kind" => {
            (input.target_type == "resource"
                || input.target_type == "resource_kind"
                || input.target_type == "ai_tool")
                && match tid {
                    None | Some("*") => true,
                    Some(expected) => {
                        let actual_kind = input.target_kind.as_deref().or(
                            if input.target_type == "resource_kind" {
                                input.target_id.as_deref()
                            } else {
                                None
                            },
                        );
                        actual_kind.is_some_and(|k| k.eq_ignore_ascii_case(expected))
                    }
                }
        }
        "space" => {
            (input.target_type == "space" || !input.target_space_ids.is_empty())
                && match tid {
                    None | Some("*") => true,
                    Some(expected) => {
                        input.target_id.as_deref().is_some_and(|actual| {
                            input.target_type == "space" && actual.eq_ignore_ascii_case(expected)
                        }) || input
                            .target_space_ids
                            .iter()
                            .any(|sid| sid.eq_ignore_ascii_case(expected))
                    }
                }
        }
        "section" => {
            input.target_type == "section"
                && match tid {
                    None | Some("*") => true,
                    Some(expected) => input
                        .target_id
                        .as_deref()
                        .is_some_and(|actual| actual.eq_ignore_ascii_case(expected)),
                }
        }
        "command" => {
            input.target_type == "command"
                && match tid {
                    None | Some("*") => true,
                    Some(prefix) => input
                        .target_id
                        .as_deref()
                        .is_some_and(|cmd| matches_wildcard_pattern(prefix, cmd)),
                }
        }
        "ai_tool" => {
            input.target_type == "ai_tool"
                && match tid {
                    None | Some("*") => true,
                    Some(pattern) => input
                        .target_id
                        .as_deref()
                        .is_some_and(|tool| matches_wildcard_pattern(pattern, tool)),
                }
        }
        "ai_risk" => {
            (input.target_type == "ai_tool" || input.target_type == "ai_risk")
                && match tid {
                    None | Some("*") => true,
                    Some(expected) => {
                        let actual_risk =
                            input
                                .target_risk
                                .as_deref()
                                .or(if input.target_type == "ai_risk" {
                                    input.target_id.as_deref()
                                } else {
                                    None
                                });
                        actual_risk.is_some_and(|r| r.eq_ignore_ascii_case(expected))
                    }
                }
        }
        "automation" => {
            input.target_type == "automation"
                && match tid {
                    None | Some("*") => true,
                    Some(expected) => input
                        .target_id
                        .as_deref()
                        .is_some_and(|actual| actual.eq_ignore_ascii_case(expected)),
                }
        }
        _ => false,
    }
}

fn conditions_match(
    cond: &PolicyConditions,
    input: &PolicyEvalInput,
    device: Option<&LinkedDeviceRecord>,
    now: DateTime<Utc>,
) -> Result<(), String> {
    if let Some(exp) = cond.expires_at
        && exp < now
    {
        return Err("policy expired".into());
    }
    if !cond.ai_providers.is_empty() {
        let matched = input.ai_provider.as_deref().is_some_and(|actual| {
            cond.ai_providers
                .iter()
                .any(|allowed| ai_provider_matches(allowed, actual))
        });
        if !matched {
            return Err(format!(
                "AI provider '{}' did not match {:?}",
                input.ai_provider.as_deref().unwrap_or("none"),
                cond.ai_providers
            ));
        }
    }
    if cond.lan_only {
        match input.client_ip.as_deref() {
            Some(ip) if is_lan_or_tailscale_ip(ip) => {}
            Some(ip) => return Err(format!("client IP {ip} is outside LAN/Tailscale")),
            None => return Err("LAN-only condition requires client IP".into()),
        }
    }
    if !cond.allowed_cidrs.is_empty() {
        let matched = input.client_ip.as_deref().is_some_and(|ip| {
            cond.allowed_cidrs
                .iter()
                .any(|cidr| ip_matches_cidr(ip, cidr))
        });
        if !matched {
            return Err("client IP did not match allowed CIDRs".into());
        }
    }
    if let Some(ref tw) = cond.time_window
        && !matches_time_window_now(tw)
    {
        return Err(format!(
            "outside allowed schedule ({}–{})",
            tw.start_hhmm, tw.end_hhmm
        ));
    }
    if cond.require_approved_device && input.subject_kind.as_deref() != Some("ai_agent") {
        let approved = device.is_some_and(|d| {
            !d.revoked
                && d.trust_status.eq_ignore_ascii_case("approved")
                && d.trust_expires_at.is_none_or(|exp| exp >= now)
        });
        if !approved {
            return Err("requires an approved linked device".into());
        }
    }
    Ok(())
}

/// Core deterministic Layer-7 policy firewall evaluator.
///
/// Order of evaluation:
/// 1. Device-level firewall checks (blocked, pending approval, expired trust, device `lan_only`) —
///    skipped only for non-impersonating household admins so admins can never lock themselves out.
/// 2. Explicit custom `access_policies` sorted by `priority ASC` (first matching rule wins).
/// 3. Service allowlist enforcement: if ANY enabled `allow` rule specifically targets a service,
///    that service defaults to DENY for non-admins not matched by an allow rule.
/// 4. Fallback to `fallback_allow` (existing RBAC scopes).
#[must_use]
pub fn evaluate_policy_rules(
    policies: &[AccessPolicyRecord],
    input: &PolicyEvalInput,
    device: Option<&LinkedDeviceRecord>,
    fallback_allow: bool,
    now: DateTime<Utc>,
) -> PolicyDecision {
    let mut trace = Vec::new();
    let mut dry_run_matched = false;
    let is_ai_or_token = matches!(
        input.subject_kind.as_deref(),
        Some("ai_agent" | "api_token")
    );

    // 1. Device-level trust & firewall enforcement (non-admin human accounts)
    if !input.is_admin
        && !is_ai_or_token
        && let Some(dev) = device
    {
        if dev.revoked || dev.trust_status.eq_ignore_ascii_case("blocked") {
            return PolicyDecision {
                allowed: false,
                effect: "deny".into(),
                matched_policy_id: None,
                matched_policy_name: Some("Device Firewall".into()),
                reason: format!("Device '{}' is blocked by household admin", dev.device_name),
                trace,
                requires_approval: false,
                audit_logged: false,
                dry_run_matched: false,
            };
        }
        if dev.trust_status.eq_ignore_ascii_case("pending") {
            return PolicyDecision {
                allowed: false,
                effect: "deny".into(),
                matched_policy_id: None,
                matched_policy_name: Some("Pending Device Approval".into()),
                reason: format!(
                    "Device '{}' is waiting for household admin approval",
                    dev.device_name
                ),
                trace,
                requires_approval: false,
                audit_logged: false,
                dry_run_matched: false,
            };
        }
        if let Some(exp) = dev.trust_expires_at
            && exp < now
        {
            return PolicyDecision {
                allowed: false,
                effect: "deny".into(),
                matched_policy_id: None,
                matched_policy_name: Some("Device Trust Expired".into()),
                reason: format!(
                    "Temporary authorization for '{}' has expired",
                    dev.device_name
                ),
                trace,
                requires_approval: false,
                audit_logged: false,
                dry_run_matched: false,
            };
        }
        if dev.lan_only
            && let Some(ref ip) = input.client_ip
            && !is_lan_or_tailscale_ip(ip)
        {
            return PolicyDecision {
                allowed: false,
                effect: "deny".into(),
                matched_policy_id: None,
                matched_policy_name: Some("Device LAN-Only Firewall".into()),
                reason: format!(
                    "Device '{}' is restricted to home Wi-Fi / Tailscale (seen from {ip})",
                    dev.device_name
                ),
                trace,
                requires_approval: false,
                audit_logged: false,
                dry_run_matched: false,
            };
        }
    }

    // Admin fail-safe for human UI sessions (AI agents & API tokens ALWAYS evaluate explicit firewall rules!)
    if input.is_admin && !is_ai_or_token {
        return PolicyDecision {
            allowed: true,
            effect: "allow".into(),
            matched_policy_id: None,
            matched_policy_name: Some("Household Admin".into()),
            reason: "Household admin has full access".into(),
            trace,
            requires_approval: false,
            audit_logged: false,
            dry_run_matched: false,
        };
    }

    let mut service_has_explicit_allowlist = false;

    for pol in policies {
        if !pol.enabled {
            continue;
        }
        if pol.conditions.expires_at.is_some_and(|exp| exp < now) {
            continue;
        }
        if input.target_type == "service"
            && pol.target_type == "service"
            && matches!(pol.effect.to_ascii_lowercase().as_str(), "allow" | "audit")
            && pol.target_id.as_deref().is_some_and(|tid| {
                input
                    .target_id
                    .as_deref()
                    .is_some_and(|a| a.eq_ignore_ascii_case(tid))
            })
        {
            service_has_explicit_allowlist = true;
        }

        if !subject_matches(pol, input) {
            continue;
        }
        if !target_matches(pol, input) {
            continue;
        }
        if !action_matches(&pol.actions, &input.action) {
            trace.push(PolicyTraceEntry {
                policy_id: pol.id.clone(),
                policy_name: pol.name.clone(),
                priority: pol.priority,
                effect: pol.effect.clone(),
                matched: false,
                reason: format!("action '{}' not in {:?}", input.action, pol.actions),
            });
            continue;
        }
        if let Err(cond_reason) = conditions_match(&pol.conditions, input, device, now) {
            trace.push(PolicyTraceEntry {
                policy_id: pol.id.clone(),
                policy_name: pol.name.clone(),
                priority: pol.priority,
                effect: pol.effect.clone(),
                matched: false,
                reason: cond_reason,
            });
            continue;
        }

        // Monitor / Shadow Mode: log trace hit without terminating evaluation
        if pol.conditions.dry_run {
            dry_run_matched = true;
            trace.push(PolicyTraceEntry {
                policy_id: pol.id.clone(),
                policy_name: pol.name.clone(),
                priority: pol.priority,
                effect: pol.effect.clone(),
                matched: true,
                reason: format!(
                    "DRY-RUN shadow hit on '{}' (priority {}) — continuing evaluation",
                    pol.name, pol.priority
                ),
            });
            continue;
        }

        let eff_lower = pol.effect.to_ascii_lowercase();
        let audit_logged = pol.conditions.log_matches || eff_lower == "audit";
        trace.push(PolicyTraceEntry {
            policy_id: pol.id.clone(),
            policy_name: pol.name.clone(),
            priority: pol.priority,
            effect: pol.effect.clone(),
            matched: true,
            reason: format!("Matched rule '{}' (priority {})", pol.name, pol.priority),
        });

        let (allowed, requires_approval, norm_effect, reason) = match eff_lower.as_str() {
            "allow" => (
                true,
                false,
                "allow".to_string(),
                format!("Allowed by policy '{}'", pol.name),
            ),
            "audit" => (
                true,
                false,
                "audit".to_string(),
                format!("Allowed & logged by audit policy '{}'", pol.name),
            ),
            "require_approval" => (
                false,
                true,
                "require_approval".to_string(),
                format!("Requires 1-tap approval per policy '{}'", pol.name),
            ),
            _ => (
                false,
                false,
                "deny".to_string(),
                format!("Blocked by policy '{}'", pol.name),
            ),
        };
        return PolicyDecision {
            allowed,
            effect: norm_effect,
            matched_policy_id: Some(pol.id.clone()),
            matched_policy_name: Some(pol.name.clone()),
            reason,
            trace,
            requires_approval,
            audit_logged,
            dry_run_matched,
        };
    }

    // 3. Service allowlist default-deny: once a service has explicit Allow policies,
    //    unlisted non-admin users/devices are denied automatically.
    if input.target_type == "service" && service_has_explicit_allowlist {
        return PolicyDecision {
            allowed: false,
            effect: "deny".into(),
            matched_policy_id: None,
            matched_policy_name: Some("Service Allowlist".into()),
            reason: "This service is restricted to explicitly authorized people/devices".into(),
            trace,
            requires_approval: false,
            audit_logged: false,
            dry_run_matched,
        };
    }

    // 4. Fallback to existing role scope permissions
    PolicyDecision {
        allowed: fallback_allow,
        effect: if fallback_allow {
            "allow".into()
        } else {
            "deny".into()
        },
        matched_policy_id: None,
        matched_policy_name: Some("Default Zone Policy".into()),
        reason: if fallback_allow {
            "Allowed by default policy (no blocking firewall rule matched)".into()
        } else {
            "Denied by default role permissions".into()
        },
        trace,
        requires_approval: false,
        audit_logged: false,
        dry_run_matched,
    }
}

fn generate_pairing_code() -> String {
    // Unambiguous uppercase alphanumeric characters (excludes 0/O/1/I/L)
    const ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";
    let mut rng = rand::rng();
    (0..6)
        .map(|_| {
            let idx = rng.random_range(0..ALPHABET.len());
            ALPHABET[idx] as char
        })
        .collect()
}

fn generate_random_token(prefix: &str) -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut bytes);
    format!("{prefix}{}", hex::encode(bytes))
}

fn normalize_host(raw: &str) -> String {
    let stripped = raw
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://");
    let host_port = stripped.split('/').next().unwrap_or("");
    host_port
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

impl AppService {
    /// Evaluates custom access policies for an authenticated actor against a target.
    pub async fn evaluate_access_for_actor(
        &self,
        actor: &ActorContext,
        target_type: &str,
        target_id: Option<String>,
        target_kind: Option<String>,
        action: &str,
        fallback_allow: bool,
    ) -> DomainResult<PolicyDecision> {
        // System, HomeKit, and Automation internal actors bypass household user policies
        if matches!(
            actor.transport,
            TransportKind::System | TransportKind::HomeKit | TransportKind::Automation
        ) {
            return Ok(PolicyDecision {
                allowed: true,
                effect: "allow".into(),
                matched_policy_id: None,
                matched_policy_name: Some("Internal Runtime".into()),
                reason: "Internal system actor".into(),
                trace: Vec::new(),
                requires_approval: false,
                audit_logged: false,
                dry_run_matched: false,
            });
        }

        let is_admin = actor.has_scope(PermissionScope::Admin);
        if is_admin {
            return Ok(PolicyDecision {
                allowed: true,
                effect: "allow".into(),
                matched_policy_id: None,
                matched_policy_name: Some("Household Admin".into()),
                reason: "Household admin has full access".into(),
                trace: Vec::new(),
                requires_approval: false,
                audit_logged: false,
                dry_run_matched: false,
            });
        }

        let policies = self
            .store()
            .list_access_policies()
            .await
            .map_err(map_storage)?;
        let device = if let Some(ref did) = actor.device_id {
            self.store()
                .find_linked_device(did.clone())
                .await
                .ok()
                .flatten()
        } else {
            None
        };

        let input = PolicyEvalInput {
            user_id: actor.actor_id,
            role_id: actor.role_id.clone(),
            device_id: actor.device_id.clone(),
            is_admin: false,
            client_ip: actor.client_ip.clone(),
            target_type: target_type.to_string(),
            target_id,
            target_kind,
            action: action.to_string(),
            ..Default::default()
        };

        Ok(evaluate_policy_rules(
            &policies,
            &input,
            device.as_ref(),
            fallback_allow,
            Utc::now(),
        ))
    }

    /// Evaluates UniFi-style Zone & AI Firewall Policies before Sentinel AI or MCP executes a tool.
    /// Explicit `ai_agent` / `zone:ai_agents` / `api_token` policies apply deterministically even
    /// for admin chat sessions so homeowners can put hard guardrails on Cloud LLMs or specific tools!
    pub async fn evaluate_ai_tool_policy(
        &self,
        actor: &ActorContext,
        ai_provider: &str,
        tool_name: &str,
        risk_tier: &str,
        inferred_resource_kind: Option<&str>,
    ) -> PolicyDecision {
        let policies = self
            .store()
            .list_access_policies()
            .await
            .unwrap_or_default();
        let ai_policies: Vec<AccessPolicyRecord> = policies
            .into_iter()
            .filter(|p| {
                p.enabled && matches!(p.subject_type.as_str(), "ai_agent" | "api_token" | "zone")
            })
            .collect();
        if ai_policies.is_empty() {
            return PolicyDecision {
                allowed: true,
                effect: "allow".into(),
                matched_policy_id: None,
                matched_policy_name: Some("Default AI Guardrails".into()),
                reason: "No custom AI firewall rule matched".into(),
                trace: Vec::new(),
                requires_approval: false,
                audit_logged: false,
                dry_run_matched: false,
            };
        }

        let action = if risk_tier == "read_only" {
            "view"
        } else {
            "control"
        };
        let input = PolicyEvalInput {
            user_id: actor.actor_id,
            role_id: actor.role_id.clone(),
            device_id: actor.device_id.clone(),
            is_admin: false,
            client_ip: actor.client_ip.clone(),
            target_type: "ai_tool".into(),
            target_id: Some(tool_name.to_string()),
            target_kind: inferred_resource_kind.map(str::to_string),
            action: action.into(),
            subject_kind: Some("ai_agent".into()),
            ai_provider: Some(ai_provider.to_string()),
            source_zone: Some(if ai_provider.eq_ignore_ascii_case("mcp") {
                "api_mcp".into()
            } else {
                "ai_agents".into()
            }),
            target_risk: Some(risk_tier.to_string()),
            ..Default::default()
        };

        let now = Utc::now();
        let mut decision = evaluate_policy_rules(&ai_policies, &input, None, true, now);

        // Enforce hourly rate limit if the matched policy configures `max_calls_per_hour`
        if decision.allowed
            && let Some(ref pid) = decision.matched_policy_id
            && let Some(pol) = ai_policies.iter().find(|p| &p.id == pid)
            && let Some(limit) = pol.conditions.max_calls_per_hour
            && limit > 0
        {
            let key = format!("ai_policy:{}:{}:{}", pol.id, ai_provider, actor.actor_id);
            if !check_and_record_rate_limit(&key, limit, now) {
                decision.allowed = false;
                decision.effect = "deny".into();
                decision.reason = format!(
                    "Rate limit exceeded ({limit}/hr) enforced by policy '{}'",
                    pol.name
                );
            }
        }

        record_firewall_flow(FirewallFlowEntry {
            id: Uuid::new_v4().to_string(),
            timestamp: now,
            subject: format!("ai_agent:{ai_provider}"),
            source_zone: input
                .source_zone
                .clone()
                .unwrap_or_else(|| "ai_agents".into()),
            dest_zone: match inferred_resource_kind {
                Some("camera" | "doorbell") => "cameras".into(),
                Some("thermostat") => "climate".into(),
                Some("light" | "switch" | "appliance" | "lock" | "garage_door") => {
                    "smart_home".into()
                }
                _ => "ai_tools".into(),
            },
            target_type: "ai_tool".into(),
            target_id: tool_name.to_string(),
            action: action.into(),
            effect: decision.effect.clone(),
            allowed: decision.allowed,
            requires_approval: decision.requires_approval,
            dry_run: decision.dry_run_matched,
            simulated: false,
            policy_id: decision.matched_policy_id.clone(),
            policy_name: decision.matched_policy_name.clone(),
            reason: decision.reason.clone(),
        });

        if decision.audit_logged || !decision.allowed || decision.requires_approval {
            self.events()
                .publish(
                    DomainEvent::new(
                        "security.policy_hit",
                        "policy_engine",
                        None,
                        json!({
                            "subject": format!("ai_agent:{ai_provider}"),
                            "tool": tool_name,
                            "effect": decision.effect,
                            "policy_id": decision.matched_policy_id,
                            "policy_name": decision.matched_policy_name,
                            "reason": decision.reason,
                            "dry_run": decision.dry_run_matched,
                        }),
                    )
                    .with_severity(if !decision.allowed {
                        EventSeverity::Warning
                    } else {
                        EventSeverity::Info
                    }),
                )
                .await;
        }

        decision
    }

    // ── Lock-Screen Push Approvals for Firewall-Gated AI & High-Impact Actions ──

    async fn load_action_approvals_raw(&self) -> Vec<ActionApprovalRecord> {
        let Ok(Some(val)) = self.store().get_preference(ACTION_APPROVALS_PREF_KEY).await else {
            return Vec::new();
        };
        serde_json::from_value(val).unwrap_or_default()
    }

    async fn save_action_approvals_raw(&self, mut records: Vec<ActionApprovalRecord>) {
        records.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        records.truncate(60);
        if let Ok(val) = serde_json::to_value(&records) {
            let _ = self
                .store()
                .set_preference(ACTION_APPROVALS_PREF_KEY.to_string(), val)
                .await;
        }
    }

    pub async fn list_action_approvals(&self) -> DomainResult<Vec<ActionApprovalRecord>> {
        let mut records = self.load_action_approvals_raw().await;
        let now = Utc::now();
        let mut changed = false;
        for rec in &mut records {
            if rec.status == "pending" && rec.expires_at < now {
                rec.status = "expired".into();
                rec.resolved_at = Some(now);
                changed = true;
            }
        }
        if changed {
            self.save_action_approvals_raw(records.clone()).await;
        }
        Ok(records)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_action_approval_and_push(
        &self,
        actor: &ActorContext,
        ai_provider: &str,
        tool_name: &str,
        arguments: Value,
        summary: String,
        policy_id: Option<String>,
        policy_name: Option<String>,
    ) -> DomainResult<ActionApprovalRecord> {
        let now = Utc::now();
        let id = Uuid::new_v4().to_string();
        let approve_url = format!("/trust?approval={id}&decision=approve");
        let deny_url = format!("/trust?approval={id}&decision=deny");
        let detail_url = format!("/trust?approval={id}");

        let rule_label = policy_name.as_deref().unwrap_or("Firewall Rule");
        let push_payload = PushNotificationPayload {
            title: "Sentinel Firewall · Approval Needed".into(),
            body: format!("{ai_provider} requested: {summary} ({rule_label})"),
            url: detail_url,
            tag: format!("sentinel-approval-{id}"),
            badge_increment: 1,
            image: None,
            event_type: Some("security.approval_requested".into()),
            resource_id: None,
            actions: vec![
                PushNotificationAction {
                    action: "approve".into(),
                    title: "Approve & Run".into(),
                    url: Some(approve_url),
                },
                PushNotificationAction {
                    action: "deny".into(),
                    title: "Deny".into(),
                    url: Some(deny_url),
                },
            ],
        };
        let push_delivered = self.dispatch_household_push(&push_payload).await;

        let record = ActionApprovalRecord {
            id: id.clone(),
            tool_name: tool_name.to_string(),
            arguments,
            ai_provider: ai_provider.to_string(),
            summary: summary.clone(),
            policy_id: policy_id.clone(),
            policy_name: policy_name.clone(),
            requested_by_actor_id: actor.actor_id.to_string(),
            requested_by_label: actor.label.clone(),
            status: "pending".into(),
            created_at: now,
            expires_at: now + Duration::minutes(15),
            resolved_at: None,
            resolved_by: None,
            execution_result: None,
            push_delivered,
        };

        let mut all = self.load_action_approvals_raw().await;
        all.insert(0, record.clone());
        self.save_action_approvals_raw(all).await;

        self.events()
            .publish(
                DomainEvent::new(
                    "security.approval_requested",
                    "policy_engine",
                    None,
                    json!({
                        "approval_id": id,
                        "tool_name": tool_name,
                        "ai_provider": ai_provider,
                        "summary": summary,
                        "policy_id": policy_id,
                        "policy_name": policy_name,
                        "push_delivered": push_delivered,
                    }),
                )
                .with_severity(EventSeverity::Warning),
            )
            .await;

        Ok(record)
    }

    pub async fn send_test_push_approval(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<ActionApprovalRecord> {
        require_scope(actor, PermissionScope::Admin)?;
        self.create_action_approval_and_push(
            actor,
            "sentinel_test",
            "get_home_overview",
            json!({}),
            "Test Lock-Screen Approval · Read Home Overview".into(),
            None,
            Some("Lock-Screen Push Test".into()),
        )
        .await
    }

    pub async fn resolve_action_approval(
        &self,
        actor: &ActorContext,
        approval_id: &str,
        approve: bool,
        create_block_rule: bool,
    ) -> DomainResult<ActionApprovalRecord> {
        if !actor.has_scope(PermissionScope::Admin) && !actor.has_scope(PermissionScope::Control) {
            return Err(DomainError::Forbidden(
                "Admin or Control scope required to resolve firewall approvals".into(),
            ));
        }
        let mut records = self.load_action_approvals_raw().await;
        let idx = records
            .iter()
            .position(|r| r.id == approval_id)
            .ok_or_else(|| DomainError::NotFound(format!("approval {approval_id} not found")))?;

        let now = Utc::now();
        if records[idx].status != "pending" {
            return Ok(records[idx].clone());
        }
        if records[idx].expires_at < now {
            records[idx].status = "expired".into();
            records[idx].resolved_at = Some(now);
            let expired = records[idx].clone();
            self.save_action_approvals_raw(records).await;
            return Ok(expired);
        }

        let tool_name = records[idx].tool_name.clone();
        let arguments = records[idx].arguments.clone();
        let ai_provider = records[idx].ai_provider.clone();

        if approve {
            let exec_result = self
                .execute_approved_agent_action(
                    actor,
                    ExecuteAgentActionRequest {
                        tool_name: tool_name.clone(),
                        arguments,
                        message_id: None,
                        trace_index: None,
                    },
                )
                .await?;
            records[idx].status = "approved".into();
            records[idx].execution_result = Some(exec_result);
        } else {
            records[idx].status = "denied".into();
            if create_block_rule && actor.has_scope(PermissionScope::Admin) {
                let _ = self
                    .create_access_policy(
                        actor,
                        NewAccessPolicyRecord {
                            name: format!("Block AI Tool: {tool_name}"),
                            description: format!(
                                "Auto-created after denying {ai_provider} approval request"
                            ),
                            enabled: true,
                            priority: 15,
                            effect: "deny".into(),
                            subject_type: "ai_agent".into(),
                            subject_id: Some("*".into()),
                            target_type: "ai_tool".into(),
                            target_id: Some(tool_name.clone()),
                            actions: vec!["*".into()],
                            conditions: PolicyConditions {
                                source_zone: Some("ai_agents".into()),
                                dest_zone: Some("ai_tools".into()),
                                log_matches: true,
                                ..Default::default()
                            },
                            created_by: actor.label.clone(),
                        },
                    )
                    .await;
            }
        }
        records[idx].resolved_at = Some(now);
        records[idx].resolved_by = Some(actor.label.clone());
        let updated = records[idx].clone();
        self.save_action_approvals_raw(records).await;

        record_firewall_flow(FirewallFlowEntry {
            id: Uuid::new_v4().to_string(),
            timestamp: now,
            subject: format!("approval:{}", actor.label),
            source_zone: "ai_agents".into(),
            dest_zone: "ai_tools".into(),
            target_type: "ai_tool".into(),
            target_id: tool_name,
            action: if approve {
                "approve_run".into()
            } else {
                "deny".into()
            },
            effect: if approve {
                "allow".into()
            } else {
                "deny".into()
            },
            allowed: approve,
            requires_approval: false,
            dry_run: false,
            simulated: false,
            policy_id: updated.policy_id.clone(),
            policy_name: updated.policy_name.clone(),
            reason: if approve {
                format!("Approved by {} from push/firewall", actor.label)
            } else {
                format!("Denied by {}", actor.label)
            },
        });

        self.events()
            .publish(DomainEvent::new(
                "security.approval_resolved",
                "policy_engine",
                None,
                json!({
                    "approval_id": updated.id,
                    "status": updated.status,
                    "resolved_by": actor.label,
                }),
            ))
            .await;

        Ok(updated)
    }

    pub fn list_firewall_flows(&self) -> Vec<FirewallFlowEntry> {
        list_recent_firewall_flows()
    }

    /// Filters a list of resources using the Layer-7 Policy Firewall (fast single-query batch).
    pub async fn filter_resources_for_actor(
        &self,
        actor: &ActorContext,
        resources: Vec<sentinel_core::Resource>,
    ) -> DomainResult<Vec<sentinel_core::Resource>> {
        if actor.has_scope(PermissionScope::Admin)
            || matches!(
                actor.transport,
                TransportKind::System | TransportKind::HomeKit | TransportKind::Automation
            )
        {
            return Ok(resources);
        }
        let policies = self
            .store()
            .list_access_policies()
            .await
            .map_err(map_storage)?;
        let device = if let Some(ref did) = actor.device_id {
            self.store()
                .find_linked_device(did.clone())
                .await
                .ok()
                .flatten()
        } else {
            None
        };
        let now = Utc::now();
        let mut allowed = Vec::with_capacity(resources.len());
        for res in resources {
            let kind_str = serde_json::to_value(res.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string));
            let input = PolicyEvalInput {
                user_id: actor.actor_id,
                role_id: actor.role_id.clone(),
                device_id: actor.device_id.clone(),
                is_admin: false,
                client_ip: actor.client_ip.clone(),
                target_type: "resource".into(),
                target_id: Some(res.id.to_string()),
                target_kind: kind_str,
                action: "view".into(),
                ..Default::default()
            };
            let dec = evaluate_policy_rules(&policies, &input, device.as_ref(), true, now);
            if dec.allowed {
                allowed.push(res);
            }
        }
        Ok(allowed)
    }

    /// Filters a list of launcher services using the Layer-7 Policy Firewall.
    pub async fn filter_launcher_apps_for_actor(
        &self,
        actor: &ActorContext,
        apps: Vec<sentinel_core::LauncherApp>,
    ) -> DomainResult<Vec<sentinel_core::LauncherApp>> {
        if actor.has_scope(PermissionScope::Admin)
            || matches!(
                actor.transport,
                TransportKind::System | TransportKind::HomeKit | TransportKind::Automation
            )
        {
            return Ok(apps);
        }
        let policies = self
            .store()
            .list_access_policies()
            .await
            .map_err(map_storage)?;
        let device = if let Some(ref did) = actor.device_id {
            self.store()
                .find_linked_device(did.clone())
                .await
                .ok()
                .flatten()
        } else {
            None
        };
        let now = Utc::now();
        let mut allowed = Vec::with_capacity(apps.len());
        for app in apps {
            let input = PolicyEvalInput {
                user_id: actor.actor_id,
                role_id: actor.role_id.clone(),
                device_id: actor.device_id.clone(),
                is_admin: false,
                client_ip: actor.client_ip.clone(),
                target_type: "service".into(),
                target_id: Some(app.id.clone()),
                target_kind: None,
                action: "access".into(),
                ..Default::default()
            };
            let dec = evaluate_policy_rules(&policies, &input, device.as_ref(), true, now);
            if dec.allowed {
                allowed.push(app);
            }
        }
        Ok(allowed)
    }

    // ── Policy Firewall CRUD ────────────────────────────────────────────────

    pub async fn list_access_policies(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<AccessPolicyRecord>> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store()
            .list_access_policies()
            .await
            .map_err(map_storage)
    }

    pub async fn create_access_policy(
        &self,
        actor: &ActorContext,
        mut input: NewAccessPolicyRecord,
    ) -> DomainResult<AccessPolicyRecord> {
        require_scope(actor, PermissionScope::Admin)?;
        validate_policy_fields(
            &input.name,
            &input.effect,
            &input.subject_type,
            &input.target_type,
        )?;
        input.created_by = actor.label.clone();
        if input.actions.is_empty() {
            input.actions = vec!["*".into()];
        }
        let created = self
            .store()
            .create_access_policy(input)
            .await
            .map_err(map_storage)?;
        self.events()
            .publish(
                DomainEvent::new(
                    "security.policy_updated",
                    "policy_engine",
                    None,
                    json!({ "policy_id": created.id, "name": created.name, "action": "created" }),
                )
                .with_severity(EventSeverity::Info),
            )
            .await;
        Ok(created)
    }

    pub async fn update_access_policy(
        &self,
        actor: &ActorContext,
        policy_id: String,
        patch: UpdateAccessPolicyPatch,
    ) -> DomainResult<AccessPolicyRecord> {
        require_scope(actor, PermissionScope::Admin)?;
        if let Some(ref eff) = patch.effect
            && !matches!(eff.as_str(), "allow" | "deny")
        {
            return Err(DomainError::Validation(
                "effect must be 'allow' or 'deny'".into(),
            ));
        }
        let updated = self
            .store()
            .update_access_policy(policy_id.clone(), patch)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("policy '{policy_id}' not found")))?;
        self.events()
            .publish(
                DomainEvent::new(
                    "security.policy_updated",
                    "policy_engine",
                    None,
                    json!({ "policy_id": updated.id, "name": updated.name, "action": "updated" }),
                )
                .with_severity(EventSeverity::Info),
            )
            .await;
        Ok(updated)
    }

    pub async fn delete_access_policy(
        &self,
        actor: &ActorContext,
        policy_id: String,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        let deleted = self
            .store()
            .delete_access_policy(policy_id.clone())
            .await
            .map_err(map_storage)?;
        if !deleted {
            return Err(DomainError::NotFound(format!(
                "policy '{policy_id}' not found"
            )));
        }
        self.events()
            .publish(
                DomainEvent::new(
                    "security.policy_updated",
                    "policy_engine",
                    None,
                    json!({ "policy_id": policy_id, "action": "deleted" }),
                )
                .with_severity(EventSeverity::Info),
            )
            .await;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn simulate_policy_evaluation(
        &self,
        actor: &ActorContext,
        user_id: Option<ActorId>,
        device_id: Option<String>,
        client_ip: Option<String>,
        target_type: String,
        target_id: Option<String>,
        action: String,
        subject_type: Option<String>,
        ai_provider: Option<String>,
        token_id: Option<String>,
        source_zone: Option<String>,
    ) -> DomainResult<PolicyDecision> {
        require_scope(actor, PermissionScope::Admin)?;

        let is_ai_sim = matches!(subject_type.as_deref(), Some("ai_agent" | "api_token"))
            || ai_provider.is_some()
            || token_id.is_some();

        let (resolved_uid, role_id, is_admin, fallback_allow) = if is_ai_sim {
            (user_id.unwrap_or(actor.actor_id), None, false, true)
        } else {
            let uid = user_id.ok_or_else(|| {
                DomainError::Validation("Select a person, AI agent, or token to simulate".into())
            })?;
            let users = self.store().list_admin_users().await.map_err(map_storage)?;
            let user = users
                .into_iter()
                .find(|u| u.id == uid)
                .ok_or_else(|| DomainError::NotFound("user not found".into()))?;
            let role = self
                .store()
                .find_role(user.role_id.clone())
                .await
                .map_err(map_storage)?;
            let is_adm = role
                .as_ref()
                .is_some_and(|r| r.has_scope(PermissionScope::Admin));
            let fb = match role.as_ref() {
                Some(r) if action.eq_ignore_ascii_case("control") => {
                    r.has_scope(PermissionScope::Control)
                }
                Some(r) => r.has_scope(PermissionScope::Observe),
                None => false,
            };
            (user.id, Some(user.role_id), is_adm, fb)
        };

        let device = if let Some(ref did) = device_id {
            self.store()
                .find_linked_device(did.clone())
                .await
                .map_err(map_storage)?
        } else {
            None
        };

        let mut target_kind = if target_type == "resource"
            && let Some(ref tid) = target_id
            && let Ok(rid) = tid.parse()
        {
            self.store()
                .get_resource(rid)
                .await
                .ok()
                .map(|r| {
                    serde_json::to_value(r.kind)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_string))
                        .unwrap_or_default()
                })
                .filter(|s| !s.is_empty())
        } else {
            None
        };

        // If simulating an AI tool, automatically populate target_risk and inferred resource_kind!
        let target_risk = if target_type == "ai_tool"
            && let Some(ref tool) = target_id
        {
            if target_kind.is_none() {
                target_kind = infer_resource_kind_for_ai_tool(tool).map(str::to_string);
            }
            crate::ai_guardrails::classify_tool(tool).map(|r| match r {
                crate::ai_guardrails::ToolRiskClass::ReadOnly => "read_only".to_string(),
                crate::ai_guardrails::ToolRiskClass::SafeReversibleMutation => {
                    "safe_reversible_mutation".to_string()
                }
                crate::ai_guardrails::ToolRiskClass::GuardedHighImpact => {
                    "guarded_high_impact".to_string()
                }
            })
        } else if target_type == "ai_risk" {
            target_id.clone()
        } else {
            None
        };

        let policies = self
            .store()
            .list_access_policies()
            .await
            .map_err(map_storage)?;
        let input = PolicyEvalInput {
            user_id: resolved_uid,
            role_id,
            device_id,
            is_admin,
            client_ip,
            target_type,
            target_id,
            target_kind,
            action,
            subject_kind: subject_type.or_else(|| {
                if ai_provider.is_some() {
                    Some("ai_agent".into())
                } else if token_id.is_some() {
                    Some("api_token".into())
                } else {
                    None
                }
            }),
            ai_provider,
            token_id,
            source_zone,
            target_risk,
            ..Default::default()
        };
        Ok(evaluate_policy_rules(
            &policies,
            &input,
            device.as_ref(),
            fallback_allow,
            Utc::now(),
        ))
    }

    // ── 1-Tap Device Enrollment & Trust Controls ────────────────────────────

    pub async fn list_device_enrollments(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<DeviceEnrollmentRecord>> {
        require_scope(actor, PermissionScope::Admin)?;
        self.store()
            .list_device_enrollments()
            .await
            .map_err(map_storage)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_device_enrollment(
        &self,
        actor: &ActorContext,
        label: String,
        target_user_id: ActorId,
        auto_approve: bool,
        lan_only: bool,
        invite_hours: i64,
        trust_days: Option<i64>,
        max_uses: i32,
    ) -> DomainResult<DeviceEnrollmentRecord> {
        require_scope(actor, PermissionScope::Admin)?;
        let clean_label = label.trim().chars().take(64).collect::<String>();
        if clean_label.is_empty() {
            return Err(DomainError::Validation(
                "enrollment label is required".into(),
            ));
        }
        let users = self.store().list_admin_users().await.map_err(map_storage)?;
        if !users.iter().any(|u| u.id == target_user_id) {
            return Err(DomainError::NotFound(
                "target household member not found".into(),
            ));
        }

        let now = Utc::now();
        let expires_at = now + Duration::hours(invite_hours.clamp(1, 24 * 30));
        let trust_expires_at = trust_days.map(|d| now + Duration::days(d.clamp(1, 365)));
        let code = generate_pairing_code();

        let rec = self
            .store()
            .create_device_enrollment(NewDeviceEnrollmentRecord {
                code,
                label: clean_label,
                target_user_id,
                auto_approve,
                trust_expires_at,
                lan_only,
                max_uses: max_uses.clamp(1, 25),
                expires_at,
                created_by: actor.label.clone(),
            })
            .await
            .map_err(map_storage)?;

        self.events()
            .publish(
                DomainEvent::new(
                    "security.enrollment_created",
                    "policy_engine",
                    None,
                    json!({ "enrollment_id": rec.id, "label": rec.label, "code": rec.code }),
                )
                .with_severity(EventSeverity::Info),
            )
            .await;

        Ok(rec)
    }

    pub async fn revoke_device_enrollment(
        &self,
        actor: &ActorContext,
        enrollment_id: String,
    ) -> DomainResult<()> {
        require_scope(actor, PermissionScope::Admin)?;
        let ok = self
            .store()
            .revoke_device_enrollment(enrollment_id.clone())
            .await
            .map_err(map_storage)?;
        if !ok {
            return Err(DomainError::NotFound("enrollment invite not found".into()));
        }
        Ok(())
    }

    pub async fn lookup_device_enrollment(&self, code: &str) -> DomainResult<EnrollmentPublicInfo> {
        let Some(rec) = self
            .store()
            .find_device_enrollment_by_code(code.to_string())
            .await
            .map_err(map_storage)?
        else {
            return Err(DomainError::NotFound("Pairing code not found".into()));
        };

        let users = self.store().list_admin_users().await.map_err(map_storage)?;
        let user = users.into_iter().find(|u| u.id == rec.target_user_id);
        let role = match user.as_ref() {
            Some(u) => self
                .store()
                .find_role(u.role_id.clone())
                .await
                .ok()
                .flatten(),
            None => None,
        };

        let now = Utc::now();
        let (valid, reason) = if rec.revoked {
            (false, Some("This invite link was revoked.".into()))
        } else if rec.expires_at < now {
            (false, Some("This invite link has expired.".into()))
        } else if rec.uses_count >= rec.max_uses {
            (
                false,
                Some("This invite link has already been used.".into()),
            )
        } else if user.is_none() {
            (
                false,
                Some("Target household member no longer exists.".into()),
            )
        } else {
            (true, None)
        };

        Ok(EnrollmentPublicInfo {
            valid,
            label: rec.label,
            target_user_label: user
                .as_ref()
                .and_then(|u| u.display_name.clone())
                .or_else(|| user.map(|u| u.username))
                .unwrap_or_else(|| "Household Member".into()),
            target_role_name: role.map(|r| r.name).unwrap_or_else(|| "Member".into()),
            auto_approve: rec.auto_approve,
            lan_only: rec.lan_only,
            expires_at: rec.expires_at,
            trust_expires_at: rec.trust_expires_at,
            reason,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn redeem_device_enrollment(
        &self,
        code: &str,
        device_name: Option<String>,
        device_kind: Option<String>,
        platform: Option<String>,
        browser: Option<String>,
        user_agent: Option<String>,
        client_ip: Option<String>,
    ) -> DomainResult<RedeemEnrollmentResult> {
        let Some(rec) = self
            .store()
            .find_device_enrollment_by_code(code.to_string())
            .await
            .map_err(map_storage)?
        else {
            return Err(DomainError::NotFound("Invalid pairing code".into()));
        };

        let now = Utc::now();
        if rec.revoked || rec.expires_at < now || rec.uses_count >= rec.max_uses {
            return Err(DomainError::Forbidden(
                "This pairing link is expired, revoked, or already redeemed".into(),
            ));
        }

        let users = self.store().list_admin_users().await.map_err(map_storage)?;
        let user = users
            .into_iter()
            .find(|u| u.id == rec.target_user_id)
            .ok_or_else(|| DomainError::NotFound("Target member account not found".into()))?;

        // Issue a durable session for this enrolled device
        let raw_session = generate_random_token("snt_sess_");
        let csrf_token = generate_random_token("snt_csrf_");
        let sess_hash = hash_session_token(&raw_session);
        let sess = SessionRecord {
            token_hash: sess_hash.clone(),
            user_id: user.id,
            csrf_token,
            created_at: now,
            expires_at: now + Duration::days(30),
            impersonating_role_id: None,
        };
        self.store()
            .create_session(sess)
            .await
            .map_err(map_storage)?;

        let final_name = device_name
            .map(|s| s.trim().chars().take(64).collect::<String>())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| rec.label.clone());
        let final_kind = device_kind
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("iphone")
            .to_string();

        let dev_id = format!("dev-{}", Uuid::now_v7());
        let trust_status = if rec.auto_approve {
            "approved".to_string()
        } else {
            "pending".to_string()
        };

        self.store()
            .upsert_linked_device(UpsertLinkedDeviceRecord {
                id: dev_id.clone(),
                user_id: user.id,
                device_name: final_name.clone(),
                device_kind: final_kind,
                platform,
                browser,
                is_pwa: false,
                user_agent,
                last_ip: client_ip,
                session_token_hash: Some(sess_hash),
            })
            .await
            .map_err(map_storage)?;

        self.store()
            .update_linked_device_trust(
                dev_id.clone(),
                UpdateDeviceTrustPatch {
                    trust_status: Some(trust_status.clone()),
                    trust_expires_at: Some(rec.trust_expires_at),
                    lan_only: Some(rec.lan_only),
                },
            )
            .await
            .map_err(map_storage)?;

        self.store()
            .increment_enrollment_use(rec.id.clone())
            .await
            .map_err(map_storage)?;

        if !rec.auto_approve {
            let _ = self
                .store()
                .create_access_request(NewAccessRequestRecord {
                    request_type: "device_approval".into(),
                    user_id: user.id,
                    device_id: Some(dev_id.clone()),
                    device_name: Some(final_name.clone()),
                    target_type: Some("device".into()),
                    target_id: Some(dev_id.clone()),
                    target_label: Some(final_name.clone()),
                    reason: format!("Paired via invite '{}'", rec.label),
                })
                .await;
        }

        self.events()
            .publish(
                DomainEvent::new(
                    "security.device_enrolled",
                    "policy_engine",
                    None,
                    json!({
                        "device_id": dev_id,
                        "device_name": final_name,
                        "user_id": user.id,
                        "username": user.username,
                        "trust_status": trust_status,
                    }),
                )
                .with_severity(EventSeverity::Info),
            )
            .await;

        let (_, session) = self.authenticate_session(&raw_session).await?;
        Ok(RedeemEnrollmentResult {
            raw_session,
            session,
            device_id: dev_id,
            trust_status,
        })
    }

    pub async fn update_linked_device_trust(
        &self,
        actor: &ActorContext,
        device_id: String,
        patch: UpdateDeviceTrustPatch,
    ) -> DomainResult<LinkedDeviceRecord> {
        require_scope(actor, PermissionScope::Admin)?;
        if let Some(ref st) = patch.trust_status
            && !matches!(st.as_str(), "approved" | "pending" | "blocked")
        {
            return Err(DomainError::Validation(
                "trust_status must be 'approved', 'pending', or 'blocked'".into(),
            ));
        }
        let updated = self
            .store()
            .update_linked_device_trust(device_id.clone(), patch)
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound(format!("device '{device_id}' not found")))?;

        // Keep any pending device_approval access requests in sync when admin approves/blocks from Linked Devices
        if matches!(updated.trust_status.as_str(), "approved" | "blocked")
            && let Ok(reqs) = self.store().list_access_requests(None).await
        {
            let req_status = if updated.trust_status == "approved" {
                "approved"
            } else {
                "denied"
            };
            for r in reqs {
                if r.status == "pending"
                    && r.request_type == "device_approval"
                    && r.device_id.as_deref() == Some(updated.id.as_str())
                {
                    let _ = self
                        .store()
                        .decide_access_request(r.id, req_status.into(), actor.label.clone())
                        .await;
                }
            }
        }

        self.events()
            .publish(
                DomainEvent::new(
                    "security.device_trust_updated",
                    "policy_engine",
                    None,
                    json!({
                        "user_id": updated.user_id.to_string(),
                        "device_id": updated.id,
                        "device_name": updated.device_name,
                        "trust_status": updated.trust_status,
                        "lan_only": updated.lan_only,
                    }),
                )
                .with_severity(EventSeverity::Info),
            )
            .await;
        Ok(updated)
    }

    pub async fn current_device_trust(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<CurrentDeviceTrustStatus> {
        if let Some(ref did) = actor.device_id
            && let Some(dev) = self
                .store()
                .find_linked_device(did.clone())
                .await
                .map_err(map_storage)?
        {
            return Ok(CurrentDeviceTrustStatus {
                device_id: Some(dev.id),
                device_name: Some(dev.device_name),
                trust_status: dev.trust_status,
                trust_expires_at: dev.trust_expires_at,
                lan_only: dev.lan_only,
            });
        }
        Ok(CurrentDeviceTrustStatus {
            device_id: actor.device_id.clone(),
            device_name: None,
            trust_status: "approved".into(),
            trust_expires_at: None,
            lan_only: false,
        })
    }

    // ── Access Requests ("Ask for Access") ──────────────────────────────────

    pub async fn list_access_requests(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<Vec<AccessRequestRecord>> {
        require_scope(actor, PermissionScope::Observe)?;
        let filter = if actor.has_scope(PermissionScope::Admin) {
            None
        } else {
            Some(actor.actor_id)
        };
        self.store()
            .list_access_requests(filter)
            .await
            .map_err(map_storage)
    }

    pub async fn create_access_request(
        &self,
        actor: &ActorContext,
        request_type: String,
        target_type: Option<String>,
        target_id: Option<String>,
        target_label: Option<String>,
        reason: String,
    ) -> DomainResult<AccessRequestRecord> {
        require_scope(actor, PermissionScope::Observe)?;
        let device_name = if let Some(ref did) = actor.device_id {
            self.store()
                .find_linked_device(did.clone())
                .await
                .ok()
                .flatten()
                .map(|d| d.device_name)
        } else {
            None
        };

        let created = self
            .store()
            .create_access_request(NewAccessRequestRecord {
                request_type,
                user_id: actor.actor_id,
                device_id: actor.device_id.clone(),
                device_name,
                target_type,
                target_id,
                target_label,
                reason: reason.trim().chars().take(240).collect(),
            })
            .await
            .map_err(map_storage)?;

        self.events()
            .publish(
                DomainEvent::new(
                    "security.access_requested",
                    "policy_engine",
                    None,
                    json!({
                        "request_id": created.id,
                        "user_id": created.user_id,
                        "target_type": created.target_type,
                        "target_label": created.target_label,
                    }),
                )
                .with_severity(EventSeverity::Warning),
            )
            .await;

        Ok(created)
    }

    pub async fn decide_access_request(
        &self,
        actor: &ActorContext,
        request_id: String,
        approve: bool,
        create_policy: bool,
        scope_to_device: bool,
    ) -> DomainResult<AccessRequestRecord> {
        require_scope(actor, PermissionScope::Admin)?;
        let existing = self
            .store()
            .find_access_request(request_id.clone())
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound("access request not found".into()))?;

        let status = if approve { "approved" } else { "denied" }.to_string();
        let updated = self
            .store()
            .decide_access_request(request_id, status.clone(), actor.label.clone())
            .await
            .map_err(map_storage)?
            .ok_or_else(|| DomainError::NotFound("access request not found".into()))?;

        let mut updated_device: Option<LinkedDeviceRecord> = None;

        if approve {
            if existing.request_type == "device_approval"
                && let Some(ref did) = existing.device_id
            {
                updated_device = self
                    .store()
                    .update_linked_device_trust(
                        did.clone(),
                        UpdateDeviceTrustPatch {
                            trust_status: Some("approved".into()),
                            ..Default::default()
                        },
                    )
                    .await
                    .ok()
                    .flatten();
            } else if create_policy
                && let (Some(ttype), Some(tid)) =
                    (existing.target_type.clone(), existing.target_id.clone())
            {
                let (subj_type, subj_id) =
                    if scope_to_device && let Some(ref did) = existing.device_id {
                        ("device".to_string(), Some(did.clone()))
                    } else {
                        ("user".to_string(), Some(existing.user_id.to_string()))
                    };
                let label = existing.target_label.as_deref().unwrap_or(&tid);
                let _ = self
                    .store()
                    .create_access_policy(NewAccessPolicyRecord {
                        name: format!("Allow {label}"),
                        description: format!("Approved from access request by {}", actor.label),
                        enabled: true,
                        priority: 50,
                        effect: "allow".into(),
                        subject_type: subj_type,
                        subject_id: subj_id,
                        target_type: ttype,
                        target_id: Some(tid),
                        actions: vec!["*".into()],
                        conditions: PolicyConditions::default(),
                        created_by: actor.label.clone(),
                    })
                    .await;
            }
        } else if existing.request_type == "device_approval"
            && let Some(ref did) = existing.device_id
        {
            updated_device = self
                .store()
                .update_linked_device_trust(
                    did.clone(),
                    UpdateDeviceTrustPatch {
                        trust_status: Some("blocked".into()),
                        ..Default::default()
                    },
                )
                .await
                .ok()
                .flatten();
        }

        if let Some(ref dev) = updated_device {
            self.events()
                .publish(
                    DomainEvent::new(
                        "security.device_trust_updated",
                        "policy_engine",
                        None,
                        json!({
                            "user_id": dev.user_id.to_string(),
                            "device_id": dev.id,
                            "device_name": dev.device_name,
                            "trust_status": dev.trust_status,
                            "lan_only": dev.lan_only,
                        }),
                    )
                    .with_severity(EventSeverity::Info),
                )
                .await;
        }

        self.events()
            .publish(
                DomainEvent::new(
                    "security.access_request_decided",
                    "policy_engine",
                    None,
                    json!({
                        "request_id": updated.id,
                        "status": status,
                        "user_id": existing.user_id.to_string(),
                        "device_id": existing.device_id,
                        "request_type": existing.request_type,
                        "target_type": existing.target_type,
                        "target_id": existing.target_id,
                        "trust_status": updated_device.as_ref().map(|d| d.trust_status.as_str()),
                    }),
                )
                .with_severity(EventSeverity::Info),
            )
            .await;

        Ok(updated)
    }

    // ── Forward-Auth SSO for Reverse Proxies (Nginx / Caddy / Traefik) ──────

    pub async fn evaluate_forward_auth(
        &self,
        actor: &ActorContext,
        session_info: &AuthSessionInfo,
        service_query: Option<&str>,
        forwarded_host: Option<&str>,
    ) -> DomainResult<ForwardAuthResult> {
        let apps = self
            .store()
            .list_launcher_apps(false)
            .await
            .map_err(map_storage)?;

        // Match target service by explicit ?service=<id_or_name> OR X-Forwarded-Host against launcher_apps URLs
        let matched_app = if let Some(q) = service_query.map(str::trim).filter(|s| !s.is_empty()) {
            apps.iter().find(|a| {
                a.id.eq_ignore_ascii_case(q)
                    || a.name.eq_ignore_ascii_case(q)
                    || a.name
                        .to_ascii_lowercase()
                        .replace(' ', "-")
                        .eq_ignore_ascii_case(q)
                    || normalize_host(&a.url) == normalize_host(q)
            })
        } else if let Some(fh) = forwarded_host.map(normalize_host).filter(|s| !s.is_empty()) {
            apps.iter().find(|a| {
                normalize_host(&a.url) == fh
                    || a.local_url
                        .as_deref()
                        .is_some_and(|u| normalize_host(u) == fh)
                    || a.external_url
                        .as_deref()
                        .is_some_and(|u| normalize_host(u) == fh)
            })
        } else {
            None
        };

        let target_id = matched_app
            .map(|a| a.id.clone())
            .or_else(|| service_query.map(str::to_string))
            .or_else(|| forwarded_host.map(normalize_host));

        let decision = self
            .evaluate_access_for_actor(
                actor,
                "service",
                target_id.clone(),
                None,
                "access",
                actor.has_scope(PermissionScope::Observe),
            )
            .await?;

        Ok(ForwardAuthResult {
            allowed: decision.allowed,
            user_id: session_info.user_id,
            username: session_info.username.clone(),
            role_id: session_info.role_id.clone(),
            role_name: session_info.role_name.clone(),
            device_id: actor.device_id.clone(),
            service_id: matched_app.map(|a| a.id.clone()).or(target_id),
            service_name: matched_app.map(|a| a.name.clone()),
            decision,
        })
    }

    // ── Access Matrix Overview ──────────────────────────────────────────────

    pub async fn build_access_matrix(
        &self,
        actor: &ActorContext,
    ) -> DomainResult<AccessMatrixSummary> {
        require_scope(actor, PermissionScope::Admin)?;
        let policies = self
            .store()
            .list_access_policies()
            .await
            .map_err(map_storage)?;
        let users = self.store().list_admin_users().await.map_err(map_storage)?;
        let devices = self
            .store()
            .list_linked_devices(None)
            .await
            .map_err(map_storage)?;
        let requests = self
            .store()
            .list_access_requests(None)
            .await
            .map_err(map_storage)?;
        let apps = self
            .store()
            .list_launcher_apps(false)
            .await
            .map_err(map_storage)?;
        let roles = self.store().list_roles().await.map_err(map_storage)?;

        let now = Utc::now();
        let pending_requests_count = requests.iter().filter(|r| r.status == "pending").count();
        let pending_devices_count = devices
            .iter()
            .filter(|d| d.trust_status == "pending")
            .count();
        let active_policies_count = policies.iter().filter(|p| p.enabled).count();

        let mut services = Vec::with_capacity(apps.len());
        for app in apps {
            let has_allowlist = policies.iter().any(|p| {
                p.enabled
                    && p.effect == "allow"
                    && p.target_type == "service"
                    && p.target_id.as_deref() == Some(app.id.as_str())
            });
            let mut allowed_user_ids = Vec::new();
            let mut denied_user_ids = Vec::new();
            for u in &users {
                let role = roles.iter().find(|r| r.id == u.role_id);
                let is_admin = role.is_some_and(|r| r.has_scope(PermissionScope::Admin));
                let fallback = role.is_some_and(|r| r.has_scope(PermissionScope::Observe));
                let input = PolicyEvalInput {
                    user_id: u.id,
                    role_id: Some(u.role_id.clone()),
                    device_id: None,
                    is_admin,
                    client_ip: Some("192.168.1.1".into()),
                    target_type: "service".into(),
                    target_id: Some(app.id.clone()),
                    target_kind: None,
                    action: "access".into(),
                    ..Default::default()
                };
                let dec = evaluate_policy_rules(&policies, &input, None, fallback, now);
                if dec.allowed {
                    allowed_user_ids.push(u.id.to_string());
                } else {
                    denied_user_ids.push(u.id.to_string());
                }
            }

            let mut allowed_device_ids = Vec::new();
            for dev in &devices {
                let Some(u) = users.iter().find(|u| u.id == dev.user_id) else {
                    continue;
                };
                let role = roles.iter().find(|r| r.id == u.role_id);
                let is_admin = role.is_some_and(|r| r.has_scope(PermissionScope::Admin));
                let fallback = role.is_some_and(|r| r.has_scope(PermissionScope::Observe));
                let input = PolicyEvalInput {
                    user_id: u.id,
                    role_id: Some(u.role_id.clone()),
                    device_id: Some(dev.id.clone()),
                    is_admin,
                    client_ip: dev.last_ip.clone().or_else(|| Some("192.168.1.1".into())),
                    target_type: "service".into(),
                    target_id: Some(app.id.clone()),
                    target_kind: None,
                    action: "access".into(),
                    ..Default::default()
                };
                let dec = evaluate_policy_rules(&policies, &input, Some(dev), fallback, now);
                if dec.allowed {
                    allowed_device_ids.push(dev.id.clone());
                }
            }

            services.push(AccessMatrixServiceEntry {
                service_id: app.id,
                name: app.name,
                url: app.url,
                has_allowlist,
                allowed_user_ids,
                allowed_device_ids,
                denied_user_ids,
            });
        }

        Ok(AccessMatrixSummary {
            pending_requests_count,
            pending_devices_count,
            active_policies_count,
            services,
        })
    }
}

/// Maps a Sentinel AI tool name to the smart-home `resource_kind` it primarily governs,
/// enabling category-level UniFi Zone rules like "Block Cloud LLMs from Cameras" or
/// "Require Approval for AI on Thermostats".
#[must_use]
pub fn infer_resource_kind_for_ai_tool(tool_name: &str) -> Option<&'static str> {
    match tool_name {
        "search_camera_events"
        | "analyze_camera_live"
        | "snooze_camera_alerts"
        | "list_camera_bookmarks"
        | "create_camera_bookmark" => Some("camera"),
        "send_doorbell_message" => Some("doorbell"),
        "get_light_status"
        | "control_lights"
        | "activate_hue_scene"
        | "activate_unified_scene"
        | "create_unified_scene"
        | "set_adaptive_lighting" => Some("light"),
        "get_climate_status" | "set_thermostat" => Some("thermostat"),
        "control_appliance" | "control_hatch" => Some("appliance"),
        "get_network_status" | "get_guest_wifi" | "create_guest_wifi_pass" => {
            Some("network_device")
        }
        _ => None,
    }
}

fn validate_policy_fields(
    name: &str,
    effect: &str,
    subject_type: &str,
    target_type: &str,
) -> DomainResult<()> {
    if name.trim().is_empty() {
        return Err(DomainError::Validation("policy name is required".into()));
    }
    if !matches!(effect, "allow" | "deny" | "require_approval" | "audit") {
        return Err(DomainError::Validation(
            "effect must be 'allow', 'deny', 'require_approval', or 'audit'".into(),
        ));
    }
    if !matches!(
        subject_type,
        "any" | "role" | "user" | "device" | "ai_agent" | "api_token" | "zone"
    ) {
        return Err(DomainError::Validation(
            "subject_type must be any, role, user, device, ai_agent, api_token, or zone".into(),
        ));
    }
    if !matches!(
        target_type,
        "all"
            | "service"
            | "resource"
            | "resource_kind"
            | "space"
            | "section"
            | "command"
            | "ai_tool"
            | "ai_risk"
            | "automation"
    ) {
        return Err(DomainError::Validation(
            "target_type must be all, service, resource, resource_kind, space, section, command, ai_tool, ai_risk, or automation".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[allow(clippy::too_many_arguments)]
    fn mk_policy(
        id: &str,
        priority: i32,
        effect: &str,
        subject_type: &str,
        subject_id: Option<&str>,
        target_type: &str,
        target_id: Option<&str>,
        actions: &[&str],
        conditions: PolicyConditions,
    ) -> AccessPolicyRecord {
        let now = Utc::now();
        AccessPolicyRecord {
            id: id.into(),
            name: id.into(),
            description: String::new(),
            enabled: true,
            priority,
            effect: effect.into(),
            subject_type: subject_type.into(),
            subject_id: subject_id.map(str::to_string),
            target_type: target_type.into(),
            target_id: target_id.map(str::to_string),
            actions: actions.iter().map(|s| (*s).to_string()).collect(),
            conditions,
            created_by: "admin".into(),
            created_at: now,
            updated_at: now,
        }
    }

    #[test]
    fn lan_and_cidr_matchers_work() {
        assert!(is_lan_or_tailscale_ip("192.168.1.34"));
        assert!(is_lan_or_tailscale_ip("10.0.0.5"));
        assert!(is_lan_or_tailscale_ip("100.98.9.120"));
        assert!(is_lan_or_tailscale_ip("127.0.0.1"));
        assert!(!is_lan_or_tailscale_ip("8.8.8.8"));
        assert!(!is_lan_or_tailscale_ip("172.32.0.1"));
        assert!(ip_matches_cidr("192.168.1.44", "192.168.1.0/24"));
        assert!(!ip_matches_cidr("192.168.50.10", "192.168.1.0/24"));
    }

    #[test]
    fn device_specific_allow_and_service_allowlist_default_deny() {
        let user_id = ActorId::new();
        let fil_device = "dev-fil-iphone";
        let wife_device = "dev-wife-iphone";
        let policies = vec![mk_policy(
            "allow-wife-plex",
            10,
            "allow",
            "device",
            Some(wife_device),
            "service",
            Some("app-plex"),
            &["access"],
            PolicyConditions::default(),
        )];

        let wife_input = PolicyEvalInput {
            user_id,
            role_id: Some("role-member".into()),
            device_id: Some(wife_device.into()),
            is_admin: false,
            client_ip: Some("192.168.1.40".into()),
            target_type: "service".into(),
            target_id: Some("app-plex".into()),
            target_kind: None,
            action: "access".into(),
            ..Default::default()
        };
        let wife_dec = evaluate_policy_rules(&policies, &wife_input, None, true, Utc::now());
        assert!(wife_dec.allowed);
        assert_eq!(
            wife_dec.matched_policy_id.as_deref(),
            Some("allow-wife-plex")
        );

        // FIL's device is NOT on the allowlist -> default-denied!
        let fil_input = PolicyEvalInput {
            device_id: Some(fil_device.into()),
            ..wife_input
        };
        let fil_dec = evaluate_policy_rules(&policies, &fil_input, None, true, Utc::now());
        assert!(!fil_dec.allowed);
        assert_eq!(
            fil_dec.matched_policy_name.as_deref(),
            Some("Service Allowlist")
        );
    }

    #[test]
    fn priority_deny_overrides_allow_and_lan_only_enforces() {
        let user_id = ActorId::new();
        let policies = vec![
            mk_policy(
                "deny-master-lights",
                10,
                "deny",
                "role",
                Some("role-guest"),
                "resource",
                Some("res-master"),
                &["*"],
                PolicyConditions::default(),
            ),
            mk_policy(
                "allow-all-lights-lan",
                20,
                "allow",
                "role",
                Some("role-guest"),
                "resource_kind",
                Some("light"),
                &["control"],
                PolicyConditions {
                    lan_only: true,
                    ..Default::default()
                },
            ),
        ];

        let master_input = PolicyEvalInput {
            user_id,
            role_id: Some("role-guest".into()),
            device_id: None,
            is_admin: false,
            client_ip: Some("192.168.1.99".into()),
            target_type: "resource".into(),
            target_id: Some("res-master".into()),
            target_kind: Some("light".into()),
            action: "control".into(),
            ..Default::default()
        };
        assert!(!evaluate_policy_rules(&policies, &master_input, None, true, Utc::now()).allowed);

        // Guest light from LAN -> allowed
        let porch_lan = PolicyEvalInput {
            target_id: Some("res-porch".into()),
            ..master_input.clone()
        };
        assert!(evaluate_policy_rules(&policies, &porch_lan, None, false, Utc::now()).allowed);

        // Guest light from external WAN IP -> LAN-only allow skipped -> fallback deny!
        let porch_wan = PolicyEvalInput {
            client_ip: Some("1.2.3.4".into()),
            ..porch_lan
        };
        assert!(!evaluate_policy_rules(&policies, &porch_wan, None, false, Utc::now()).allowed);
    }

    #[test]
    fn time_window_handles_daytime_and_overnight() {
        let daytime = PolicyTimeWindow {
            start_hhmm: "07:00".into(),
            end_hhmm: "22:00".into(),
            days: None,
        };
        assert!(matches_time_window_at(&daytime, 12 * 60, 3));
        assert!(!matches_time_window_at(&daytime, 23 * 60, 3));

        let overnight = PolicyTimeWindow {
            start_hhmm: "22:00".into(),
            end_hhmm: "06:00".into(),
            days: None,
        };
        assert!(matches_time_window_at(&overnight, 23 * 60, 3));
        assert!(matches_time_window_at(&overnight, 2 * 60, 3));
        assert!(!matches_time_window_at(&overnight, 14 * 60, 3));
    }

    #[test]
    fn ai_agent_zone_rules_enforce_cloud_block_approval_and_dry_run() {
        let policies = vec![
            mk_policy(
                "dry-run-audit",
                5,
                "deny",
                "ai_agent",
                Some("*"),
                "ai_tool",
                Some("control_*"),
                &["*"],
                PolicyConditions {
                    dry_run: true,
                    ..Default::default()
                },
            ),
            mk_policy(
                "block-cloud-cameras",
                10,
                "deny",
                "ai_agent",
                Some("cloud_llm"),
                "resource_kind",
                Some("camera"),
                &["*"],
                PolicyConditions::default(),
            ),
            mk_policy(
                "approve-ai-thermostat",
                20,
                "require_approval",
                "zone",
                Some("ai_agents"),
                "ai_tool",
                Some("set_thermostat"),
                &["control"],
                PolicyConditions {
                    log_matches: true,
                    ..Default::default()
                },
            ),
        ];

        // Cloud LLM (OpenAI) accessing camera tool -> DENIED
        let cloud_cam = PolicyEvalInput {
            subject_kind: Some("ai_agent".into()),
            ai_provider: Some("openai".into()),
            target_type: "ai_tool".into(),
            target_id: Some("analyze_camera_live".into()),
            target_kind: Some("camera".into()),
            action: "view".into(),
            ..Default::default()
        };
        let dec1 = evaluate_policy_rules(&policies, &cloud_cam, None, true, Utc::now());
        assert!(!dec1.allowed);
        assert_eq!(
            dec1.matched_policy_id.as_deref(),
            Some("block-cloud-cameras")
        );

        // Local Ollama accessing camera tool -> ALLOWED (cloud_llm rule skipped!)
        let local_cam = PolicyEvalInput {
            ai_provider: Some("ollama".into()),
            ..cloud_cam
        };
        let dec2 = evaluate_policy_rules(&policies, &local_cam, None, true, Utc::now());
        assert!(dec2.allowed);

        // AI Agent calling set_thermostat -> REQUIRE APPROVAL + audit logged
        let therm_call = PolicyEvalInput {
            subject_kind: Some("ai_agent".into()),
            ai_provider: Some("local".into()),
            target_type: "ai_tool".into(),
            target_id: Some("set_thermostat".into()),
            target_kind: Some("thermostat".into()),
            action: "control".into(),
            ..Default::default()
        };
        let dec3 = evaluate_policy_rules(&policies, &therm_call, None, true, Utc::now());
        assert!(!dec3.allowed);
        assert!(dec3.requires_approval);
        assert!(dec3.audit_logged);
        assert_eq!(dec3.effect, "require_approval");

        // Dry-run rule on control_lights records shadow hit without blocking
        let lights_call = PolicyEvalInput {
            subject_kind: Some("ai_agent".into()),
            ai_provider: Some("local".into()),
            target_type: "ai_tool".into(),
            target_id: Some("control_lights".into()),
            action: "control".into(),
            ..Default::default()
        };
        let dec4 = evaluate_policy_rules(&policies, &lights_call, None, true, Utc::now());
        assert!(dec4.allowed);
        assert!(dec4.dry_run_matched);
    }
}
