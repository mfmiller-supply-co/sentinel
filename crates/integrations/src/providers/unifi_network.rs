//! First-class native UniFi Network provider (100% local UniFi OS console).
//!
//! Discovers gateways, switches (with live PoE wattage), access points, WAN health,
//! and connected client telemetry, feeding directly into Sentinel and House Registry.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc};
use tokio_util::sync::CancellationToken;

use chrono::{DateTime, Utc};
use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, MetricValue, NativeAppleHomeSupport, NetworkRequirement,
    NormalizedLanClient, ResourceHealth, ResourceKind, SetupFlowDescriptor, TelemetrySample,
    metrics,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct UniFiNetworkConfig {
    host: String,
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    username: Option<String>,
    #[serde(default)]
    password: Option<String>,
    #[serde(default = "default_site")]
    site: String,
    #[serde(default = "default_verify_tls")]
    verify_tls: bool,
    #[serde(default = "default_poll_secs")]
    poll_interval_secs: u64,
}

fn default_site() -> String {
    "default".into()
}

fn default_verify_tls() -> bool {
    false
}

fn default_poll_secs() -> u64 {
    30
}

fn normalize_host(raw: &str) -> String {
    raw.trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string()
}

#[derive(Clone)]
struct CachedUniFiSession {
    client: reqwest::Client,
    host: String,
    api_key: Option<String>,
    csrf_token: Option<String>,
}

#[derive(Default, Clone)]
pub struct UniFiNetworkProvider {
    sessions: Arc<RwLock<HashMap<IntegrationInstanceId, CachedUniFiSession>>>,
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
    latest_lan_clients: Arc<std::sync::RwLock<Vec<NormalizedLanClient>>>,
}

impl UniFiNetworkProvider {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn emit_telemetry(&self, sample: TelemetrySample) {
        if let Ok(guard) = self.telemetry_sink.read()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.try_send(sample);
        }
    }

    async fn get_or_login_session(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &UniFiNetworkConfig,
        force_refresh: bool,
    ) -> IntegrationResult<CachedUniFiSession> {
        if !force_refresh
            && let Some(cached) = self.sessions.read().await.get(&instance_id).cloned()
        {
            return Ok(cached);
        }

        let host = normalize_host(&cfg.host);
        let client = reqwest::Client::builder()
            .cookie_store(true)
            .danger_accept_invalid_certs(!cfg.verify_tls)
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        let session = if let Some(key) = cfg.api_key.as_deref().filter(|s| !s.trim().is_empty()) {
            CachedUniFiSession {
                client,
                host,
                api_key: Some(key.trim().to_string()),
                csrf_token: None,
            }
        } else {
            let user = cfg.username.as_deref().unwrap_or("");
            let pass = cfg.password.as_deref().unwrap_or("");
            if user.is_empty() || pass.is_empty() {
                return Err(IntegrationError::InvalidConfig(
                    "Provide either a UniFi API key or local username + password".into(),
                ));
            }

            let resp = client
                .post(format!("https://{host}/api/auth/login"))
                .json(&json!({"username": user, "password": pass, "rememberMe": true}))
                .send()
                .await
                .map_err(|e| {
                    IntegrationError::ConnectionFailed(format!(
                        "Cannot reach UniFi OS at {host}: {e}"
                    ))
                })?;

            if !resp.status().is_success() {
                return Err(IntegrationError::AuthFailed(format!(
                    "UniFi OS login returned HTTP {}",
                    resp.status()
                )));
            }

            let csrf_token = resp
                .headers()
                .get("x-csrf-token")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);

            CachedUniFiSession {
                client,
                host,
                api_key: None,
                csrf_token,
            }
        };

        self.sessions
            .write()
            .await
            .insert(instance_id, session.clone());
        Ok(session)
    }

    async fn fetch_json_cached(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &UniFiNetworkConfig,
        path: &str,
    ) -> IntegrationResult<Value> {
        let sess = self.get_or_login_session(instance_id, cfg, false).await?;
        match Self::fetch_json(&sess.client, &sess.host, sess.api_key.as_deref(), path).await {
            Err(IntegrationError::AuthFailed(_)) => {
                let fresh = self.get_or_login_session(instance_id, cfg, true).await?;
                Self::fetch_json(&fresh.client, &fresh.host, fresh.api_key.as_deref(), path).await
            }
            other => other,
        }
    }

    async fn fetch_json(
        client: &reqwest::Client,
        host: &str,
        api_key: Option<&str>,
        path: &str,
    ) -> IntegrationResult<Value> {
        let mut req = client.get(format!("https://{host}{path}"));
        if let Some(k) = api_key {
            req = req.header("X-API-KEY", k);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
            return Err(IntegrationError::AuthFailed(
                "UniFi Network rejected credentials".into(),
            ));
        }
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "UniFi Network GET {path} returned HTTP {}",
                resp.status()
            )));
        }
        resp.json()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))
    }

    async fn mutate_json(
        sess: &CachedUniFiSession,
        method: reqwest::Method,
        path: &str,
        body: &Value,
    ) -> IntegrationResult<Value> {
        let mut req = sess
            .client
            .request(method.clone(), format!("https://{}{path}", sess.host))
            .json(body);
        if let Some(k) = sess.api_key.as_deref() {
            req = req.header("X-API-KEY", k);
        }
        if let Some(csrf) = sess.csrf_token.as_deref() {
            req = req.header("X-CSRF-Token", csrf);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
            return Err(IntegrationError::AuthFailed(
                "UniFi Network rejected credentials or CSRF token".into(),
            ));
        }
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(IntegrationError::Upstream(format!(
                "UniFi Network {method} {path} returned HTTP {status}: {text}"
            )));
        }
        resp.json()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))
    }

    async fn mutate_json_cached(
        &self,
        instance_id: IntegrationInstanceId,
        cfg: &UniFiNetworkConfig,
        method: reqwest::Method,
        path: &str,
        body: &Value,
    ) -> IntegrationResult<Value> {
        let sess = self.get_or_login_session(instance_id, cfg, false).await?;
        match Self::mutate_json(&sess, method.clone(), path, body).await {
            Err(IntegrationError::AuthFailed(_)) => {
                let fresh = self.get_or_login_session(instance_id, cfg, true).await?;
                Self::mutate_json(&fresh, method, path, body).await
            }
            other => other,
        }
    }
}

fn parse_major_version(ver: Option<&str>) -> Option<u32> {
    ver?.trim()
        .trim_start_matches('v')
        .split('.')
        .next()?
        .parse::<u32>()
        .ok()
}

fn extract_array_from_unifi_payload(val: Option<&Value>) -> Vec<&Value> {
    let Some(v) = val else {
        return Vec::new();
    };
    if let Some(arr) = v.as_array() {
        return arr.iter().collect();
    }
    for key in ["data", "devices", "clients", "items"] {
        if let Some(arr) = v.get(key).and_then(Value::as_array) {
            return arr.iter().collect();
        }
    }
    Vec::new()
}

fn is_matter_or_thread_record(rec: &Value, force_include: bool) -> bool {
    if force_include {
        return true;
    }
    if rec
        .get("is_thread")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || rec
            .get("is_matter")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        || rec.get("matter_info").is_some_and(|v| !v.is_null())
        || rec.get("thread_info").is_some_and(|v| !v.is_null())
        || rec.get("matter_device_id").is_some_and(|v| !v.is_null())
        || rec.get("thread_network").is_some_and(|v| !v.is_null())
    {
        return true;
    }
    for field in [
        "type",
        "connection_type",
        "radio_proto",
        "network_type",
        "protocol",
        "client_type",
    ] {
        if let Some(s) = rec.get(field).and_then(Value::as_str) {
            let low = s.to_ascii_lowercase();
            if low.contains("thread") || low.contains("matter") {
                return true;
            }
        }
    }
    false
}

fn normalize_matter_thread_device(rec: &Value, default_protocol: &str) -> Option<Value> {
    let mac = rec
        .get("mac")
        .or_else(|| rec.get("eui64"))
        .or_else(|| rec.get("extended_address"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let id = rec
        .get("id")
        .or_else(|| rec.get("_id"))
        .or_else(|| rec.get("matter_device_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| mac.clone())?;
    let name = rec
        .get("name")
        .or_else(|| rec.get("display_name"))
        .or_else(|| rec.get("hostname"))
        .or_else(|| rec.get("product_name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&id)
        .to_string();

    let proto_hint = rec
        .get("protocol")
        .or_else(|| rec.get("connection_type"))
        .or_else(|| rec.get("type"))
        .or_else(|| rec.get("radio_proto"))
        .and_then(Value::as_str)
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| default_protocol.to_string());
    let protocol = if proto_hint.contains("thread") {
        "thread"
    } else if proto_hint.contains("wifi") || proto_hint.contains("wireless") {
        "matter_wifi"
    } else if proto_hint.contains("eth") || proto_hint.contains("wired") {
        "matter_ethernet"
    } else {
        default_protocol
    };

    let signal_dbm = rec
        .get("signal")
        .or_else(|| rec.get("rssi"))
        .or_else(|| rec.pointer("/thread_info/rssi"))
        .and_then(Value::as_i64);
    let battery_pct = rec
        .get("battery")
        .or_else(|| rec.get("battery_pct"))
        .or_else(|| rec.get("battery_level"))
        .or_else(|| rec.pointer("/matter_info/battery_pct"))
        .and_then(Value::as_f64)
        .map(|b| b.round().clamp(0.0, 100.0) as u64);
    let firmware = rec
        .get("firmware_version")
        .or_else(|| rec.get("sw_version"))
        .or_else(|| rec.get("version"))
        .or_else(|| rec.pointer("/matter_info/software_version"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let border_router = rec
        .get("border_router")
        .or_else(|| rec.get("parent_name"))
        .or_else(|| rec.get("uplink_name"))
        .or_else(|| rec.pointer("/thread_info/border_router"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let vendor = rec
        .get("vendor")
        .or_else(|| rec.get("vendor_name"))
        .or_else(|| rec.get("manufacturer"))
        .or_else(|| rec.get("oui"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let model = rec
        .get("model")
        .or_else(|| rec.get("product_name"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let ip = rec
        .get("ip")
        .or_else(|| rec.get("ipv6"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let online = rec
        .get("online")
        .or_else(|| rec.get("is_online"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    Some(json!({
        "id": id,
        "name": name,
        "mac": mac,
        "ip": ip,
        "protocol": protocol,
        "border_router": border_router,
        "signal_dbm": signal_dbm,
        "battery_pct": battery_pct,
        "firmware": firmware,
        "vendor": vendor,
        "model": model,
        "online": online,
        "last_seen": rec.get("last_seen").and_then(Value::as_i64),
    }))
}

#[allow(clippy::too_many_arguments)]
fn build_matter_thread_summary(
    gateway_firmware: Option<&str>,
    sysinfo_json: Option<&Value>,
    settings_json: Option<&Value>,
    networkconf_json: Option<&Value>,
    classic_clients_json: Option<&Value>,
    v2_clients_json: Option<&Value>,
    v2_matter_json: Option<&Value>,
    v2_thread_json: Option<&Value>,
) -> Value {
    let sysinfo = extract_array_from_unifi_payload(sysinfo_json)
        .into_iter()
        .next();
    let network_version = sysinfo
        .and_then(|s| s.get("version").and_then(Value::as_str))
        .map(str::to_string);
    let unifi_os_version = sysinfo
        .and_then(|s| {
            s.get("console_display_version")
                .or_else(|| s.get("ubnt_device_type"))
                .and_then(Value::as_str)
        })
        .map(str::to_string);

    let gw_major = parse_major_version(gateway_firmware).unwrap_or(0);
    let net_major = parse_major_version(network_version.as_deref()).unwrap_or(0);
    let unifi_matter_capable = gw_major >= 6 || net_major >= 11;

    let settings = extract_array_from_unifi_payload(settings_json);
    let mdns_enabled = settings
        .iter()
        .find(|s| s.get("key").and_then(Value::as_str) == Some("mdns"))
        .and_then(|s| {
            s.get("enabled")
                .or_else(|| s.get("mdns_enabled"))
                .and_then(Value::as_bool)
        })
        .or_else(|| {
            settings
                .iter()
                .find(|s| s.get("key").and_then(Value::as_str) == Some("connectivity"))
                .and_then(|s| s.get("mdns_enabled").and_then(Value::as_bool))
        });

    let networks = extract_array_from_unifi_payload(networkconf_json);
    let ipv6_vlans: Vec<String> = networks
        .iter()
        .filter(|n| {
            let iface_type = n
                .get("ipv6_interface_type")
                .and_then(Value::as_str)
                .unwrap_or("none")
                .to_ascii_lowercase();
            let pd = n
                .get("ipv6_pd_start")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty());
            let sub = n
                .get("ipv6_subnet")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty());
            (iface_type != "none" && !iface_type.is_empty()) || pd || sub
        })
        .filter_map(|n| n.get("name").and_then(Value::as_str).map(str::to_string))
        .collect();

    let mut by_key: BTreeMap<String, Value> = BTreeMap::new();
    for rec in extract_array_from_unifi_payload(classic_clients_json) {
        if is_matter_or_thread_record(rec, false)
            && let Some(item) = normalize_matter_thread_device(rec, "thread")
            && let Some(k) = item.get("id").and_then(Value::as_str)
        {
            by_key.insert(k.to_string(), item);
        }
    }
    for rec in extract_array_from_unifi_payload(v2_clients_json) {
        if is_matter_or_thread_record(rec, false)
            && let Some(item) = normalize_matter_thread_device(rec, "thread")
            && let Some(k) = item.get("id").and_then(Value::as_str)
        {
            by_key.insert(k.to_string(), item);
        }
    }
    for rec in extract_array_from_unifi_payload(v2_matter_json) {
        if is_matter_or_thread_record(rec, true)
            && let Some(item) = normalize_matter_thread_device(rec, "matter")
            && let Some(k) = item.get("id").and_then(Value::as_str)
        {
            by_key.insert(k.to_string(), item);
        }
    }
    for rec in extract_array_from_unifi_payload(v2_thread_json) {
        if is_matter_or_thread_record(rec, true)
            && let Some(item) = normalize_matter_thread_device(rec, "thread")
            && let Some(k) = item.get("id").and_then(Value::as_str)
        {
            by_key.insert(k.to_string(), item);
        }
    }

    let mut devices: Vec<Value> = by_key.into_values().collect();
    devices.sort_by(|a, b| {
        let an = a.get("name").and_then(Value::as_str).unwrap_or("");
        let bn = b.get("name").and_then(Value::as_str).unwrap_or("");
        an.to_ascii_lowercase().cmp(&bn.to_ascii_lowercase())
    });

    let low_battery_count = devices
        .iter()
        .filter(|d| {
            d.get("battery_pct")
                .and_then(Value::as_u64)
                .is_some_and(|b| b <= 20)
        })
        .count();

    json!({
        "unifi_matter_capable": unifi_matter_capable,
        "gateway_firmware": gateway_firmware,
        "network_version": network_version,
        "unifi_os_info": unifi_os_version,
        "mdns_enabled": mdns_enabled,
        "ipv6_vlans": ipv6_vlans,
        "ipv6_configured": !ipv6_vlans.is_empty(),
        "device_count": devices.len(),
        "low_battery_count": low_battery_count,
        "devices": devices,
    })
}

fn normalize_ipv4_cidr_24(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((ip_part, prefix)) = trimmed.split_once('/')
        && prefix == "24"
    {
        let octets: Vec<&str> = ip_part.split('.').collect();
        if octets.len() == 4 {
            return format!("{}.{}.{}.0/24", octets[0], octets[1], octets[2]);
        }
    }
    trimmed.to_string()
}

fn summarize_networks(networkconf_json: Option<&Value>) -> Vec<Value> {
    let mut out: Vec<Value> = extract_array_from_unifi_payload(networkconf_json)
        .into_iter()
        .filter_map(|n| {
            let id = n.get("_id").and_then(Value::as_str)?.trim();
            let name = n.get("name").and_then(Value::as_str)?.trim();
            if id.is_empty() || name.is_empty() {
                return None;
            }
            let purpose = n
                .get("purpose")
                .and_then(Value::as_str)
                .unwrap_or("corporate")
                .trim()
                .to_ascii_lowercase();
            if purpose.starts_with("wan")
                || purpose.contains("vpn")
                || n.get("enabled").and_then(Value::as_bool) == Some(false)
            {
                return None;
            }
            let vlan = n
                .get("vlan")
                .and_then(Value::as_i64)
                .or_else(|| {
                    n.get("vlan")
                        .and_then(Value::as_str)
                        .and_then(|s| s.parse::<i64>().ok())
                })
                .filter(|&v| v > 0);
            let raw_subnet = n.get("ip_subnet").and_then(Value::as_str).unwrap_or("");
            let subnet = normalize_ipv4_cidr_24(raw_subnet);
            let lower = name.to_ascii_lowercase();
            let is_default = vlan.is_none() && (lower == "default" || lower == "lan");
            let is_iot = lower.contains("iot")
                || lower.contains("smart")
                || lower == "not"
                || lower.contains("not ");
            let is_guest = purpose == "guest" || lower.contains("guest");
            Some(json!({
                "id": id,
                "name": name,
                "vlan": vlan,
                "subnet": subnet,
                "purpose": purpose,
                "is_default": is_default,
                "is_iot": is_iot,
                "is_guest": is_guest,
            }))
        })
        .collect();
    out.sort_by(|a, b| {
        let a_iot = a.get("is_iot").and_then(Value::as_bool).unwrap_or(false);
        let b_iot = b.get("is_iot").and_then(Value::as_bool).unwrap_or(false);
        let a_def = a
            .get("is_default")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let b_def = b
            .get("is_default")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        b_iot
            .cmp(&a_iot)
            .then_with(|| b_def.cmp(&a_def))
            .then_with(|| {
                a.get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .cmp(
                        &b.get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_ascii_lowercase(),
                    )
            })
    });
    out
}

fn summarize_wlans(
    wlan_json: Option<&Value>,
    active_clients: &[Value],
    include_passphrase: bool,
) -> Vec<Value> {
    let Some(arr) = wlan_json
        .and_then(|v| v.get("data"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|w| {
            let id = w.get("_id").and_then(Value::as_str)?.trim();
            let name = w.get("name").and_then(Value::as_str)?.trim();
            if id.is_empty() || name.is_empty() {
                return None;
            }
            let enabled = w.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            let is_guest = w.get("is_guest").and_then(Value::as_bool).unwrap_or(false)
                || name.to_ascii_lowercase().contains("guest");
            let security = w
                .get("security")
                .and_then(Value::as_str)
                .unwrap_or("wpapsk");
            let hide_ssid = w.get("hide_ssid").and_then(Value::as_bool).unwrap_or(false);
            let wpa3_support = w
                .get("wpa3_support")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let matched_clients: Vec<&Value> = active_clients
                .iter()
                .filter(|c| c.get("essid").and_then(Value::as_str) == Some(name))
                .collect();
            let client_count = matched_clients.len();
            let mut obj = serde_json::Map::new();
            obj.insert("id".into(), json!(id));
            obj.insert("name".into(), json!(name));
            obj.insert("enabled".into(), json!(enabled));
            obj.insert("is_guest".into(), json!(is_guest));
            obj.insert("security".into(), json!(security));
            obj.insert("hide_ssid".into(), json!(hide_ssid));
            obj.insert("wpa3_support".into(), json!(wpa3_support));
            obj.insert("client_count".into(), json!(client_count));
            if include_passphrase {
                let pass = w.get("x_passphrase").and_then(Value::as_str).unwrap_or("");
                obj.insert("passphrase".into(), json!(pass));
                let mut clients_list: Vec<Value> = matched_clients
                    .iter()
                    .take(40)
                    .map(|c| {
                        let cname = c
                            .get("name")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| {
                                c.get("hostname")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                            })
                            .or_else(|| c.get("mac").and_then(Value::as_str))
                            .unwrap_or("Guest Device");
                        json!({
                            "name": cname,
                            "hostname": c.get("hostname").and_then(Value::as_str),
                            "mac": c.get("mac").and_then(Value::as_str),
                            "ip": c.get("ip").and_then(Value::as_str),
                            "signal_dbm": c.get("signal").and_then(Value::as_i64),
                            "uptime_sec": c.get("uptime").and_then(Value::as_u64),
                            "oui": c.get("oui").and_then(Value::as_str),
                        })
                    })
                    .collect();
                clients_list.sort_by(|a, b| {
                    let an = a.get("name").and_then(Value::as_str).unwrap_or("");
                    let bn = b.get("name").and_then(Value::as_str).unwrap_or("");
                    an.to_ascii_lowercase().cmp(&bn.to_ascii_lowercase())
                });
                obj.insert("clients".into(), Value::Array(clients_list));
            }
            Some(Value::Object(obj))
        })
        .collect()
}

#[async_trait]
impl IntegrationProvider for UniFiNetworkProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "unifi_network".into(),
            display_name: "UniFi Network (Local OS)".into(),
            description: "100% local UniFi OS Network controller integration discovering gateways, PoE switches, Wi-Fi access points, WAN health, and client counts — syncing live telemetry into House Registry.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["host"],
                "properties": {
                    "host": {"type": "string", "title": "UniFi OS Console IP / Hostname", "default": "192.168.1.1"},
                    "api_key": {"type": "string", "format": "password", "title": "UniFi API Key (optional if using username/password)"},
                    "username": {"type": "string", "title": "Local Admin Username"},
                    "password": {"type": "string", "format": "password", "title": "Local Admin Password"},
                    "site": {"type": "string", "default": "default", "title": "Site Name"},
                    "verify_tls": {"type": "boolean", "default": false, "title": "Verify TLS Certificate"}
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::NetworkConnectivity,
                CapabilityKind::NetworkGateway,
                CapabilityKind::GuestWifi,
                CapabilityKind::HealthReporting,
                CapabilityKind::EnergyMonitoring,
                CapabilityKind::Restartable,
            ],
            available_commands: vec![
                "device.reboot".into(),
                "network.get_guest_wifi".into(),
                "network.set_wlan_enabled".into(),
                "network.set_wlan_passphrase".into(),
                "network.authorize_guest".into(),
                "network.unauthorize_guest".into(),
            ],
            ui_schema: json!({
                "category": "network_security",
                "submit_label": "Connect UniFi Network",
                "supports_test_connection": true,
                "fields": [
                    { "key": "host", "label": "UniFi OS Console IP / Hostname", "type": "text", "required": true },
                    { "key": "api_key", "label": "UniFi API Key", "type": "password" },
                    { "key": "username", "label": "Local Admin Username", "type": "text" },
                    { "key": "password", "label": "Local Admin Password", "type": "password" },
                    { "key": "site", "label": "Site Name", "type": "text", "default": "default" },
                    { "key": "verify_tls", "label": "Verify TLS Certificate", "type": "boolean", "default": false }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "unifi_network_form".into(),
                title: "Connect UniFi OS Network".into(),
                description: "Authenticate locally with your UniFi OS Console using a local admin account or UniFi API key.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["host"],
                    "properties": {
                        "host": { "type": "string" },
                        "api_key": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect UniFi Network" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Gateway WAN health, ISP latency & uptime".into(),
                "Switch live PoE power draw (W) and port link status".into(),
                "Access Point Wi-Fi client counts and satisfaction".into(),
                "UniFi Network 11 Matter & Thread mesh telemetry and readiness".into(),
                "Graceful remote device restart".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec!["None — communicates 100% locally with UniFi OS.".into()],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Works with UDM, UDM-Pro, UDM-SE, UCG-Ultra/Max/Fiber, and Cloud Key consoles.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "UniFi OS Console LAN IP".into(),
                purpose: "Local UniFi Network API polling and commands".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: UniFiNetworkConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if normalize_host(&cfg.host).is_empty() {
            return Err(IntegrationError::InvalidConfig("host is required".into()));
        }
        let has_key = cfg.api_key.as_deref().is_some_and(|s| !s.trim().is_empty());
        let has_login = cfg
            .username
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
            && cfg
                .password
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty());
        if !has_key && !has_login {
            return Err(IntegrationError::InvalidConfig(
                "provide either api_key or local username + password".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: UniFiNetworkConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let site = if cfg.site.trim().is_empty() {
            "default"
        } else {
            cfg.site.trim()
        };

        let devices_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/api/s/{site}/stat/device"),
            )
            .await?;
        let health_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/api/s/{site}/stat/health"),
            )
            .await
            .ok();
        let clients_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/api/s/{site}/stat/sta"),
            )
            .await
            .ok();
        let wlans_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/api/s/{site}/rest/wlanconf"),
            )
            .await
            .ok();
        // Best-effort UniFi Network 11 Matter & Thread readiness + telemetry probes
        let sysinfo_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/api/s/{site}/stat/sysinfo"),
            )
            .await
            .ok();
        let settings_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/api/s/{site}/rest/setting"),
            )
            .await
            .ok();
        let networkconf_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/api/s/{site}/rest/networkconf"),
            )
            .await
            .ok();
        let v2_clients_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/v2/api/site/{site}/clients/active"),
            )
            .await
            .ok();
        let v2_matter_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/v2/api/site/{site}/matter/devices"),
            )
            .await
            .ok();
        let v2_thread_json = self
            .fetch_json_cached(
                instance_id,
                &cfg,
                &format!("/proxy/network/v2/api/site/{site}/thread/devices"),
            )
            .await
            .ok();

        let networks_public = summarize_networks(networkconf_json.as_ref());
        let net_name_by_id: HashMap<&str, &str> = networks_public
            .iter()
            .filter_map(|n| {
                Some((
                    n.get("id").and_then(Value::as_str)?,
                    n.get("name").and_then(Value::as_str)?,
                ))
            })
            .collect();
        let net_vlan_by_id: HashMap<&str, i64> = networks_public
            .iter()
            .filter_map(|n| {
                Some((
                    n.get("id").and_then(Value::as_str)?,
                    n.get("vlan").and_then(Value::as_i64)?,
                ))
            })
            .collect();
        let net_name_by_vlan: HashMap<i64, &str> = networks_public
            .iter()
            .filter_map(|n| {
                Some((
                    n.get("vlan").and_then(Value::as_i64)?,
                    n.get("name").and_then(Value::as_str)?,
                ))
            })
            .collect();

        let mut normalized_clients: Vec<NormalizedLanClient> = Vec::new();
        let mut active_clients: Vec<Value> = clients_json
            .as_ref()
            .and_then(|v| v.get("data"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|c| {
                        let mac = c
                            .get("mac")
                            .and_then(Value::as_str)?
                            .trim()
                            .to_ascii_lowercase();
                        if mac.is_empty() {
                            return None;
                        }
                        let name = c
                            .get("name")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| {
                                c.get("hostname")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                            })
                            .or_else(|| {
                                c.get("oui")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                            })
                            .unwrap_or(&mac);
                        let override_enabled = c
                            .get("virtual_network_override_enabled")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let override_id =
                            c.get("virtual_network_override_id").and_then(Value::as_str);
                        let raw_vlan = c.get("vlan").and_then(Value::as_i64);
                        let effective_vlan = if override_enabled
                            && let Some(oid) = override_id
                            && let Some(&v) = net_vlan_by_id.get(oid)
                        {
                            Some(v)
                        } else {
                            raw_vlan
                        };
                        let effective_network = if override_enabled
                            && let Some(oid) = override_id
                            && let Some(resolved) = net_name_by_id.get(oid)
                        {
                            Some(*resolved)
                        } else if let Some(v) = effective_vlan
                            && let Some(resolved) = net_name_by_vlan.get(&v)
                        {
                            Some(*resolved)
                        } else {
                            c.get("network").and_then(Value::as_str)
                        };
                        let ip_opt = c
                            .get("ip")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        let wired = c.get("is_wired").and_then(Value::as_bool).unwrap_or(false);
                        let signal_opt = c
                            .get("signal")
                            .and_then(Value::as_i64)
                            .and_then(|v| i32::try_from(v).ok());
                        let essid_opt = c
                            .get("essid")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        let last_seen_ts = c
                            .get("last_seen")
                            .and_then(Value::as_i64)
                            .and_then(|secs| DateTime::<Utc>::from_timestamp(secs, 0));
                        let ap_or_sw = c
                            .get("ap_mac")
                            .or_else(|| c.get("sw_mac"))
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        normalized_clients.push(NormalizedLanClient {
                            mac: mac.clone(),
                            ip: ip_opt.clone(),
                            hostname: Some(name.to_string()),
                            vendor: c
                                .get("oui")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string),
                            ssid: essid_opt.clone(),
                            vlan_id: effective_vlan.and_then(|v| u32::try_from(v).ok()),
                            vlan_name: effective_network.map(str::to_string),
                            rssi_dbm: signal_opt,
                            wired,
                            ap_or_switch_id: ap_or_sw,
                            last_seen: last_seen_ts.unwrap_or_else(Utc::now),
                            source_provider: "unifi_network".into(),
                        });
                        Some(json!({
                            "mac": mac,
                            "name": name,
                            "ip": ip_opt.unwrap_or_default(),
                            "is_wired": wired,
                            "is_guest": c.get("is_guest").and_then(Value::as_bool).unwrap_or(false),
                            "signal": c.get("signal").and_then(Value::as_i64),
                            "essid": essid_opt,
                            "network": effective_network,
                            "vlan": effective_vlan,
                            "virtual_network_override_enabled": override_enabled,
                            "virtual_network_override_id": override_id,
                            "last_seen": c.get("last_seen").and_then(Value::as_i64),
                        }))
                    })
                    .collect()
            })
            .unwrap_or_default();
        if let Ok(mut guard) = self.latest_lan_clients.write() {
            *guard = normalized_clients;
        }
        active_clients.sort_by(|a, b| {
            let na = a
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let nb = b
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            na.cmp(&nb)
        });

        let wlans_public = summarize_wlans(wlans_json.as_ref(), &active_clients, false);

        let mut out = Vec::new();

        // Extract WAN health metrics to enrich gateway resource
        let wan_health = health_json
            .as_ref()
            .and_then(|v| v.get("data"))
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .find(|x| x.get("subsystem").and_then(Value::as_str) == Some("wan"))
            });

        if let Some(devices) = devices_json.get("data").and_then(Value::as_array) {
            for dev in devices {
                let mac = dev
                    .get("mac")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if mac.is_empty() {
                    continue;
                }
                let name = dev
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| dev.get("model").and_then(Value::as_str))
                    .unwrap_or(&mac)
                    .to_string();
                let model = dev.get("model").and_then(Value::as_str).map(str::to_string);
                let dev_type = dev.get("type").and_then(Value::as_str).unwrap_or("device");
                let firmware = dev
                    .get("version")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let state_code = dev.get("state").and_then(Value::as_i64).unwrap_or(0);
                let health = if state_code == 1 {
                    ResourceHealth::Healthy
                } else {
                    ResourceHealth::Unreachable
                };

                let poe_watts = dev
                    .get("total_used_power")
                    .and_then(Value::as_f64)
                    .or_else(|| {
                        dev.get("port_table").and_then(Value::as_array).map(|pts| {
                            pts.iter()
                                .filter_map(|p| {
                                    p.get("poe_power").and_then(|v| {
                                        v.as_f64()
                                            .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                                    })
                                })
                                .sum::<f64>()
                        })
                    })
                    .map(|w| (w * 10.0).round() / 10.0);

                let num_clients = dev.get("num_sta").and_then(Value::as_i64).unwrap_or(0);
                let uptime_secs = dev.get("uptime").and_then(Value::as_i64).unwrap_or(0);
                let ip = dev.get("ip").and_then(Value::as_str).unwrap_or("");
                let cpu_pct = dev.pointer("/system-stats/cpu").and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                });
                let mem_pct = dev.pointer("/system-stats/mem").and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                });
                let temp_c = dev.get("general_temperature").and_then(Value::as_f64);

                let mut state_map = serde_json::Map::new();
                state_map.insert("online".into(), json!(state_code == 1));
                state_map.insert("device_role".into(), json!(dev_type));
                state_map.insert("ip".into(), json!(ip));
                state_map.insert("mac".into(), json!(mac));
                state_map.insert("connected_clients".into(), json!(num_clients));
                state_map.insert("uptime_seconds".into(), json!(uptime_secs));
                if let Some(w) = poe_watts.filter(|&w| w > 0.0) {
                    state_map.insert("power_w".into(), json!(w));
                    state_map.insert("poe_power_w".into(), json!(w));
                    state_map.insert("power_watts".into(), json!(w));
                    state_map.insert("poe_watts".into(), json!(w));
                }
                if let Some(c) = cpu_pct {
                    state_map.insert("cpu_pct".into(), json!(c));
                }
                if let Some(m) = mem_pct {
                    state_map.insert("memory_pct".into(), json!(m));
                }
                if let Some(t) = temp_c {
                    state_map.insert("temperature_c".into(), json!(t));
                }
                if let Some(port_table) = dev.get("port_table").and_then(Value::as_array) {
                    let poe_ports: Vec<Value> = port_table
                        .iter()
                        .filter_map(|p| {
                            let port_idx = p.get("port_idx").and_then(Value::as_u64)?;
                            let port_poe = p.get("port_poe").and_then(Value::as_bool).unwrap_or(false);
                            let poe_enable = p.get("poe_enable").and_then(Value::as_bool).unwrap_or(false);
                            if !port_poe && !poe_enable {
                                return None;
                            }
                            let poe_power = p.get("poe_power").and_then(|v| {
                                v.as_f64()
                                    .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
                            });
                            Some(json!({
                                "port_idx": port_idx,
                                "name": p.get("name").and_then(Value::as_str).unwrap_or(""),
                                "up": p.get("up").and_then(Value::as_bool).unwrap_or(false),
                                "poe_enable": poe_enable,
                                "poe_good": p.get("poe_good").and_then(Value::as_bool).unwrap_or(false),
                                "poe_mode": p.get("poe_mode").and_then(Value::as_str).unwrap_or(""),
                                "poe_power_w": poe_power,
                                "speed_mbps": p.get("speed").and_then(Value::as_u64),
                                "last_connection_mac": p.pointer("/last_connection/mac").and_then(Value::as_str),
                            }))
                        })
                        .collect();
                    if !poe_ports.is_empty() {
                        state_map.insert("poe_ports".into(), Value::Array(poe_ports));
                    }
                }
                if dev_type == "udm" || dev_type == "ugw" || dev_type == "uxg" {
                    state_map.insert("wlans".into(), Value::Array(wlans_public.clone()));
                    state_map.insert("networks".into(), Value::Array(networks_public.clone()));
                    state_map.insert(
                        "matter_thread".into(),
                        build_matter_thread_summary(
                            firmware.as_deref(),
                            sysinfo_json.as_ref(),
                            settings_json.as_ref(),
                            networkconf_json.as_ref(),
                            clients_json.as_ref(),
                            v2_clients_json.as_ref(),
                            v2_matter_json.as_ref(),
                            v2_thread_json.as_ref(),
                        ),
                    );
                    if let Some(wan) = wan_health {
                        if let Some(status) = wan.get("status").and_then(Value::as_str) {
                            state_map.insert("wan_status".into(), json!(status));
                        }
                        if let Some(lat) = wan.get("latency").and_then(Value::as_f64) {
                            state_map.insert("wan_latency_ms".into(), json!(lat));
                        }
                        if let Some(isp) = wan.get("isp_name").and_then(Value::as_str) {
                            state_map.insert("isp_name".into(), json!(isp));
                        }
                        if let Some(wan_ip) = wan.get("wan_ip").and_then(Value::as_str) {
                            state_map.insert("wan_ip".into(), json!(wan_ip));
                        }
                        if let Some(rx_bps) = wan.get("rx_bytes-r").and_then(Value::as_f64) {
                            let mbps = ((rx_bps * 8.0) / 1_000_000.0 * 100.0).round() / 100.0;
                            state_map.insert("rx_mbps".into(), json!(mbps));
                        }
                        if let Some(tx_bps) = wan.get("tx_bytes-r").and_then(Value::as_f64) {
                            let mbps = ((tx_bps * 8.0) / 1_000_000.0 * 100.0).round() / 100.0;
                            state_map.insert("tx_mbps".into(), json!(mbps));
                        }
                    }
                }

                let is_gateway = dev_type == "udm" || dev_type == "ugw" || dev_type == "uxg";
                let is_switch = dev_type == "usw";
                let net_cap = if is_gateway {
                    Capability::new(CapabilityKind::NetworkConnectivity).with_commands([
                        "network.set_client_vlan_override",
                        "network.power_cycle_poe_port",
                    ])
                } else if is_switch {
                    Capability::new(CapabilityKind::NetworkConnectivity)
                        .with_commands(["network.power_cycle_poe_port"])
                } else {
                    Capability::new(CapabilityKind::NetworkConnectivity)
                };
                let mut caps = vec![
                    net_cap,
                    Capability::new(CapabilityKind::HealthReporting),
                    Capability::new(CapabilityKind::Restartable).with_commands(["device.reboot"]),
                ];
                if is_gateway {
                    caps.push(Capability::new(CapabilityKind::NetworkGateway));
                    caps.push(Capability::new(CapabilityKind::GuestWifi).with_commands([
                        "network.get_guest_wifi",
                        "network.set_wlan_enabled",
                        "network.set_wlan_passphrase",
                        "network.authorize_guest",
                        "network.unauthorize_guest",
                    ]));
                } else if dev_type == "uap" {
                    caps.push(Capability::new(CapabilityKind::GuestWifi));
                }
                if poe_watts.is_some_and(|w| w > 0.0) {
                    caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
                }

                let mut metadata = BTreeMap::new();
                metadata.insert("mac".into(), json!(mac));
                metadata.insert("ip".into(), json!(ip));
                metadata.insert("unifi_type".into(), json!(dev_type));

                let ext_id = format!("unifi-dev:{mac}");
                let now = Utc::now();
                let emit = |metric: &str, val: f64| {
                    self.emit_telemetry(
                        TelemetrySample::new("unifi_network", metric, MetricValue::Number(val))
                            .with_ts(now)
                            .with_integration_instance_id(instance_id.as_uuid())
                            .with_tag("external_id", ext_id.clone()),
                    );
                };
                emit(metrics::CONNECTED_CLIENTS, num_clients as f64);
                if let Some(w) = poe_watts.filter(|&w| w > 0.0) {
                    emit(metrics::POWER_W, w);
                    emit(metrics::POE_POWER_W, w);
                }
                if is_gateway {
                    if let Some(lat) = state_map.get("wan_latency_ms").and_then(Value::as_f64) {
                        emit(metrics::LATENCY_MS, lat);
                    }
                    if let Some(rx) = state_map.get("rx_mbps").and_then(Value::as_f64) {
                        emit(metrics::WAN_DOWN_MBPS, rx);
                    }
                    if let Some(tx) = state_map.get("tx_mbps").and_then(Value::as_f64) {
                        emit(metrics::WAN_UP_MBPS, tx);
                    }
                }

                out.push(DiscoveredResource {
                    external_id: ext_id,
                    name,
                    kind: ResourceKind::NetworkDevice,
                    manufacturer: Some("Ubiquiti".into()),
                    model,
                    firmware_version: firmware,
                    health,
                    default_apple_home_mode: AppleHomeMode::NotApplicable,
                    capabilities: caps,
                    state: Value::Object(state_map),
                    metadata,
                });
            }
        }

        Ok(out)
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: UniFiNetworkConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let poll_secs = cfg.poll_interval_secs.clamp(10, 300);
        let mut tick = tokio::time::interval(Duration::from_secs(poll_secs));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        tick.tick().await;

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tick.tick() => {
                    let discovered = self.discover_and_sync(instance_id, config).await?;
                    for res in discovered {
                        let _ = tx.send(ProviderEvent {
                            external_resource_id: Some(res.external_id),
                            event_type: "network.telemetry_updated".into(),
                            state_patch: Some(res.state.clone()),
                            health: Some(res.health),
                            payload: res.state,
                        }).await;
                    }
                }
            }
        }
        Ok(())
    }

    async fn execute_command(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg: UniFiNetworkConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let site = if cfg.site.trim().is_empty() {
            "default"
        } else {
            cfg.site.trim()
        };

        match command_name {
            "device.reboot" => {
                let mac = external_resource_id
                    .strip_prefix("unifi-dev:")
                    .unwrap_or(external_resource_id);
                let _ = self
                    .mutate_json_cached(
                        instance_id,
                        &cfg,
                        reqwest::Method::POST,
                        &format!("/proxy/network/api/s/{site}/cmd/devmgr"),
                        &json!({"cmd": "restart", "mac": mac}),
                    )
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: Some(json!({"rebooting": true})),
                    output: json!({"restarted_mac": mac}),
                })
            }
            "network.power_cycle_poe_port" => {
                let mac = input
                    .get("switch_mac")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| {
                        external_resource_id
                            .strip_prefix("unifi-dev:")
                            .unwrap_or(external_resource_id)
                    });
                let port_idx = input
                    .get("port_idx")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig(
                            "port_idx (1..=64) is required to power-cycle a PoE port".into(),
                        )
                    })?;
                if !(1..=64).contains(&port_idx) {
                    return Err(IntegrationError::InvalidConfig(
                        "port_idx must be between 1 and 64".into(),
                    ));
                }
                let _ = self
                    .mutate_json_cached(
                        instance_id,
                        &cfg,
                        reqwest::Method::POST,
                        &format!("/proxy/network/api/s/{site}/cmd/devmgr"),
                        &json!({
                            "cmd": "power-cycle",
                            "mac": mac,
                            "port_idx": port_idx,
                        }),
                    )
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({
                        "ok": true,
                        "switch_mac": mac,
                        "port_idx": port_idx,
                        "action": "power-cycle",
                    }),
                })
            }
            "network.get_guest_wifi" => {
                let wlans_json = self
                    .fetch_json_cached(
                        instance_id,
                        &cfg,
                        &format!("/proxy/network/api/s/{site}/rest/wlanconf"),
                    )
                    .await?;
                let clients_json = self
                    .fetch_json_cached(
                        instance_id,
                        &cfg,
                        &format!("/proxy/network/api/s/{site}/stat/sta"),
                    )
                    .await
                    .ok();
                let active_clients: Vec<Value> = clients_json
                    .as_ref()
                    .and_then(|v| v.get("data"))
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let wlans = summarize_wlans(Some(&wlans_json), &active_clients, true);
                let guest_wlan_id = wlans
                    .iter()
                    .find(|w| w.get("is_guest").and_then(Value::as_bool) == Some(true))
                    .or_else(|| wlans.first())
                    .and_then(|w| w.get("id").and_then(Value::as_str))
                    .map(str::to_string);
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({
                        "guest_wlan_id": guest_wlan_id,
                        "wlans": wlans,
                    }),
                })
            }
            "network.set_wlan_enabled" => {
                let wlan_id = input
                    .get("wlan_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| IntegrationError::InvalidConfig("wlan_id is required".into()))?;
                let enabled = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig("enabled boolean is required".into())
                    })?;
                let _ = self
                    .mutate_json_cached(
                        instance_id,
                        &cfg,
                        reqwest::Method::PUT,
                        &format!("/proxy/network/api/s/{site}/rest/wlanconf/{wlan_id}"),
                        &json!({ "enabled": enabled }),
                    )
                    .await?;
                let wlans_json = self
                    .fetch_json_cached(
                        instance_id,
                        &cfg,
                        &format!("/proxy/network/api/s/{site}/rest/wlanconf"),
                    )
                    .await
                    .ok();
                let wlans_public = summarize_wlans(wlans_json.as_ref(), &[], false);
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: if wlans_public.is_empty() {
                        None
                    } else {
                        Some(json!({ "wlans": wlans_public }))
                    },
                    output: json!({
                        "wlan_id": wlan_id,
                        "enabled": enabled,
                    }),
                })
            }
            "network.set_wlan_passphrase" => {
                let wlan_id = input
                    .get("wlan_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| IntegrationError::InvalidConfig("wlan_id is required".into()))?;
                let passphrase =
                    input
                        .get("passphrase")
                        .and_then(Value::as_str)
                        .ok_or_else(|| {
                            IntegrationError::InvalidConfig("passphrase is required".into())
                        })?;
                if !(8..=63).contains(&passphrase.len()) {
                    return Err(IntegrationError::InvalidConfig(
                        "Wi-Fi passphrase must be between 8 and 63 characters".into(),
                    ));
                }
                let _ = self
                    .mutate_json_cached(
                        instance_id,
                        &cfg,
                        reqwest::Method::PUT,
                        &format!("/proxy/network/api/s/{site}/rest/wlanconf/{wlan_id}"),
                        &json!({ "x_passphrase": passphrase }),
                    )
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({
                        "wlan_id": wlan_id,
                        "passphrase": passphrase,
                    }),
                })
            }
            "network.authorize_guest" => {
                let raw_mac = input
                    .get("mac")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let mac = normalize_mac_addr(raw_mac).ok_or_else(|| {
                    IntegrationError::InvalidConfig(
                        "valid client MAC address (aa:bb:cc:dd:ee:ff) is required".into(),
                    )
                })?;
                let minutes = input
                    .get("minutes")
                    .and_then(Value::as_u64)
                    .unwrap_or(1440)
                    .clamp(5, 43_200);
                let mut body = serde_json::Map::new();
                body.insert("cmd".into(), json!("authorize-guest"));
                body.insert("mac".into(), json!(mac));
                body.insert("minutes".into(), json!(minutes));
                if let Some(ap_raw) = input.get("ap_mac").and_then(Value::as_str)
                    && let Some(ap_mac) = normalize_mac_addr(ap_raw)
                {
                    body.insert("ap_mac".into(), json!(ap_mac));
                }
                let _ = self
                    .mutate_json_cached(
                        instance_id,
                        &cfg,
                        reqwest::Method::POST,
                        &format!("/proxy/network/api/s/{site}/cmd/stamgr"),
                        &Value::Object(body),
                    )
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({
                        "authorized": true,
                        "mac": mac,
                        "minutes": minutes,
                    }),
                })
            }
            "network.unauthorize_guest" => {
                let raw_mac = input
                    .get("mac")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let mac = normalize_mac_addr(raw_mac).ok_or_else(|| {
                    IntegrationError::InvalidConfig(
                        "valid client MAC address (aa:bb:cc:dd:ee:ff) is required".into(),
                    )
                })?;
                let _ = self
                    .mutate_json_cached(
                        instance_id,
                        &cfg,
                        reqwest::Method::POST,
                        &format!("/proxy/network/api/s/{site}/cmd/stamgr"),
                        &json!({
                            "cmd": "unauthorize-guest",
                            "mac": mac,
                        }),
                    )
                    .await?;
                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({
                        "unauthorized": true,
                        "mac": mac,
                    }),
                })
            }
            "network.set_client_vlan_override" => {
                let raw_mac = input
                    .get("mac")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let mac = normalize_mac_addr(raw_mac).ok_or_else(|| {
                    IntegrationError::InvalidConfig(
                        "valid client MAC address (aa:bb:cc:dd:ee:ff or 12 hex digits) is required"
                            .into(),
                    )
                })?;
                let clear = input.get("clear").and_then(Value::as_bool).unwrap_or(false);
                let reconnect = input
                    .get("reconnect")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let want_id = input
                    .get("network_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let want_name = input
                    .get("network_name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());

                let netconf_json = self
                    .fetch_json_cached(
                        instance_id,
                        &cfg,
                        &format!("/proxy/network/api/s/{site}/rest/networkconf"),
                    )
                    .await?;
                let networks = summarize_networks(Some(&netconf_json));
                let matched_net = if clear {
                    None
                } else {
                    networks.iter().find(|n| {
                        let nid = n.get("id").and_then(Value::as_str).unwrap_or("");
                        let nname = n.get("name").and_then(Value::as_str).unwrap_or("");
                        want_id.is_some_and(|id| nid == id)
                            || want_name.is_some_and(|nm| nname.eq_ignore_ascii_case(nm))
                    })
                };

                if !clear && matched_net.is_none() {
                    return Err(IntegrationError::InvalidConfig(
                        "Target UniFi network/VLAN not found on controller".into(),
                    ));
                }

                let is_default_net = matched_net
                    .and_then(|n| n.get("is_default").and_then(Value::as_bool))
                    .unwrap_or(false);
                let enable_override = !clear && !is_default_net;
                let target_id = if enable_override {
                    matched_net
                        .and_then(|n| n.get("id").and_then(Value::as_str))
                        .unwrap_or("")
                        .to_string()
                } else {
                    String::new()
                };
                let target_name = matched_net
                    .and_then(|n| n.get("name").and_then(Value::as_str))
                    .unwrap_or("Default")
                    .to_string();
                let target_vlan = matched_net.and_then(|n| n.get("vlan").and_then(Value::as_i64));
                let target_subnet = matched_net
                    .and_then(|n| n.get("subnet").and_then(Value::as_str))
                    .unwrap_or("")
                    .to_string();

                // Look up existing UniFi client record by MAC so we preserve its existing properties
                let mut existing_user: Option<Value> = self
                    .fetch_json_cached(
                        instance_id,
                        &cfg,
                        &format!("/proxy/network/api/s/{site}/stat/user/{mac}"),
                    )
                    .await
                    .ok()
                    .and_then(|v| {
                        v.get("data")
                            .and_then(Value::as_array)
                            .and_then(|a| a.first().cloned())
                    });
                if existing_user.is_none()
                    && let Ok(all_users) = self
                        .fetch_json_cached(
                            instance_id,
                            &cfg,
                            &format!("/proxy/network/api/s/{site}/rest/user"),
                        )
                        .await
                {
                    existing_user = all_users
                        .get("data")
                        .and_then(Value::as_array)
                        .and_then(|arr| {
                            arr.iter().find(|u| {
                                u.get("mac")
                                    .and_then(Value::as_str)
                                    .and_then(normalize_mac_addr)
                                    .as_deref()
                                    == Some(mac.as_str())
                            })
                        })
                        .cloned();
                }

                if let Some(mut user_obj) = existing_user
                    && let Some(user_id) = user_obj
                        .get("_id")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                {
                    if let Some(map) = user_obj.as_object_mut() {
                        map.insert(
                            "virtual_network_override_enabled".into(),
                            json!(enable_override),
                        );
                        map.insert("virtual_network_override_id".into(), json!(target_id));
                        // Clear any fixed IP pinned to the previous subnet so DHCP works cleanly on the new VLAN
                        if map.get("use_fixedip").and_then(Value::as_bool) == Some(true) {
                            map.insert("use_fixedip".into(), json!(false));
                            map.remove("fixed_ip");
                        }
                    }
                    let _ = self
                        .mutate_json_cached(
                            instance_id,
                            &cfg,
                            reqwest::Method::PUT,
                            &format!("/proxy/network/api/s/{site}/rest/user/{user_id}"),
                            &user_obj,
                        )
                        .await?;
                } else {
                    let mut new_user = json!({
                        "mac": mac,
                        "virtual_network_override_enabled": enable_override,
                        "virtual_network_override_id": target_id,
                    });
                    if let Some(alias) = input
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        && let Some(obj) = new_user.as_object_mut()
                    {
                        obj.insert("name".into(), json!(alias));
                    }
                    let _ = self
                        .mutate_json_cached(
                            instance_id,
                            &cfg,
                            reqwest::Method::POST,
                            &format!("/proxy/network/api/s/{site}/rest/user"),
                            &new_user,
                        )
                        .await?;
                }

                // Give the UDM/AP a brief beat to commit the new VLAN tag, then trigger an immediate
                // wireless reconnect so an online client picks up its new VLAN IP in ~3s.
                let mut reconnected = false;
                if reconnect {
                    tokio::time::sleep(Duration::from_millis(1200)).await;
                    reconnected = self
                        .mutate_json_cached(
                            instance_id,
                            &cfg,
                            reqwest::Method::POST,
                            &format!("/proxy/network/api/s/{site}/cmd/stamgr"),
                            &json!({ "cmd": "kick-sta", "mac": mac }),
                        )
                        .await
                        .is_ok();
                }

                Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({
                        "ok": true,
                        "mac": mac,
                        "override_enabled": enable_override,
                        "network_id": target_id,
                        "network_name": target_name,
                        "vlan": target_vlan,
                        "subnet": target_subnet,
                        "reconnected": reconnected,
                    }),
                })
            }
            _ => Err(IntegrationError::UnsupportedCommand(
                command_name.to_string(),
            )),
        }
    }

    fn attach_telemetry_sink(&self, tx: mpsc::Sender<TelemetrySample>) {
        if let Ok(mut guard) = self.telemetry_sink.write() {
            *guard = Some(tx);
        }
    }

    fn extract_lan_clients(&self, resources: &[DiscoveredResource]) -> Vec<NormalizedLanClient> {
        if let Ok(guard) = self.latest_lan_clients.read()
            && !guard.is_empty()
        {
            return guard.clone();
        }
        let mut out = Vec::new();
        for res in resources {
            let Some(arr) = res.state.get("active_clients").and_then(Value::as_array) else {
                continue;
            };
            for c in arr {
                let Some(mac) = c.get("mac").and_then(Value::as_str) else {
                    continue;
                };
                out.push(NormalizedLanClient {
                    mac: mac.to_string(),
                    ip: c
                        .get("ip")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    hostname: c.get("name").and_then(Value::as_str).map(str::to_string),
                    vendor: None,
                    ssid: c.get("essid").and_then(Value::as_str).map(str::to_string),
                    vlan_id: c
                        .get("vlan")
                        .and_then(Value::as_i64)
                        .and_then(|v| u32::try_from(v).ok()),
                    vlan_name: c.get("network").and_then(Value::as_str).map(str::to_string),
                    rssi_dbm: c
                        .get("signal")
                        .and_then(Value::as_i64)
                        .and_then(|v| i32::try_from(v).ok()),
                    wired: c.get("is_wired").and_then(Value::as_bool).unwrap_or(false),
                    ap_or_switch_id: None,
                    last_seen: c
                        .get("last_seen")
                        .and_then(Value::as_i64)
                        .and_then(|secs| DateTime::<Utc>::from_timestamp(secs, 0))
                        .unwrap_or_else(Utc::now),
                    source_provider: "unifi_network".into(),
                });
            }
        }
        out
    }
}

fn normalize_mac_addr(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    let hex_only: String = trimmed.chars().filter(char::is_ascii_hexdigit).collect();
    if hex_only.len() != 12 {
        return None;
    }
    Some(format!(
        "{}:{}:{}:{}:{}:{}",
        &hex_only[0..2],
        &hex_only[2..4],
        &hex_only[4..6],
        &hex_only[6..8],
        &hex_only[8..10],
        &hex_only[10..12]
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_unifi_matter_thread_summary_from_network_11_payloads() {
        let sysinfo = json!({ "data": [{ "version": "11.0.94" }] });
        let settings = json!({ "data": [{ "key": "mdns", "enabled": true }] });
        let netconf = json!({
            "data": [
                { "name": "Default", "ipv6_interface_type": "pd" },
                { "name": "Guest", "ipv6_interface_type": "none" }
            ]
        });
        let v2_clients = json!([
            {
                "id": "th-01",
                "name": "Front Door Contact",
                "mac": "aa:bb:cc:dd:ee:01",
                "type": "THREAD",
                "rssi": -61,
                "battery_pct": 18,
                "firmware_version": "1.2.4",
                "border_router": "Living Room"
            },
            {
                "id": "wifi-01",
                "name": "Laptop",
                "mac": "aa:bb:cc:dd:ee:02",
                "type": "WIRELESS"
            }
        ]);

        let summary = build_matter_thread_summary(
            Some("6.0.19.36569"),
            Some(&sysinfo),
            Some(&settings),
            Some(&netconf),
            None,
            Some(&v2_clients),
            None,
            None,
        );

        assert_eq!(summary["unifi_matter_capable"], true);
        assert_eq!(summary["network_version"], "11.0.94");
        assert_eq!(summary["mdns_enabled"], true);
        assert_eq!(summary["ipv6_configured"], true);
        assert_eq!(summary["device_count"], 1);
        assert_eq!(summary["low_battery_count"], 1);
        assert_eq!(summary["devices"][0]["name"], "Front Door Contact");
        assert_eq!(summary["devices"][0]["protocol"], "thread");
        assert_eq!(summary["devices"][0]["border_router"], "Living Room");
    }
}
