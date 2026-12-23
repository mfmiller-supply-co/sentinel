//! Govee smart lighting integration — Local LAN UDP Control API + optional Govee Developer Open API.
//!
//! - **Local LAN Control (100% local, zero cloud, sub-10ms)**:
//!   - Discovery: UDP multicast `239.255.255.250:4001` (plus unicast `target_ips`, UniFi IoT hints,
//!     and paced `/24` `scan_subnets` for cross-VLAN bulbs), listening on UDP port `4002`.
//!   - Status & control: unicast UDP to `<device_ip>:4003` (`devStatus`, `turn`, `brightness`,
//!     `colorwc` for RGB and Kelvin white).
//! - **Optional Govee Open API (`https://openapi.api.govee.com/router/api/v1`)**:
//!   - When `api_key` is configured, merges friendly device names from `/user/devices` and supports
//!     controlling Govee models that do not expose Local LAN Control, while always preferring Local
//!     LAN UDP whenever a device IP is reachable.
//! - Preserves Sentinel-owned `sentinel_room_name`, `sentinel_room_cleared`, and
//!   `sentinel_custom_name` metadata across discovery syncs.

use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::{Arc, OnceLock, RwLock as StdRwLock};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::net::UdpSocket;
use tokio::sync::{Mutex, RwLock, mpsc};
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};
use uuid::Uuid;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, NormalizedLanClient,
    Resource, ResourceHealth, ResourceKind, SetupFlowDescriptor,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

pub const GOVEE_MULTICAST_ADDR: Ipv4Addr = Ipv4Addr::new(239, 255, 255, 250);
pub const GOVEE_DISCOVERY_PORT: u16 = 4001;
pub const GOVEE_LISTEN_PORT: u16 = 4002;
pub const GOVEE_CONTROL_PORT: u16 = 4003;
pub const GOVEE_OPEN_API_BASE: &str = "https://openapi.api.govee.com/router/api/v1";

/// Serializes binding UDP port 4002 across concurrent discovery scans and status polls
/// so response datagrams from Govee bulbs are never stolen by a racing task or fail with EADDRINUSE.
fn govee_udp_port_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GoveeConfig {
    /// Optional Govee Developer Open API key (for friendly names + cloud-only models).
    #[serde(default)]
    pub api_key: Option<String>,
    /// Optional explicit device IPs (useful for cross-VLAN IoT lights).
    #[serde(default)]
    pub target_ips: Vec<String>,
    /// Optional `/24` subnets to scan via unicast UDP port 4001 (e.g. `192.168.20.0/24`).
    #[serde(default)]
    pub scan_subnets: Vec<String>,
    /// Polling interval in seconds for live state updates (default 8s).
    #[serde(default = "default_poll_interval_secs")]
    pub poll_interval_secs: u64,
}

fn default_poll_interval_secs() -> u64 {
    8
}

impl Default for GoveeConfig {
    fn default() -> Self {
        Self {
            api_key: None,
            target_ips: Vec::new(),
            scan_subnets: Vec::new(),
            poll_interval_secs: default_poll_interval_secs(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredGoveeLight {
    pub device_id: String,
    pub sku: String,
    pub name: String,
    pub ip: Option<String>,
    pub mac: Option<String>,
    pub lan_control: bool,
    pub cloud_connected: bool,
    pub on: bool,
    pub brightness: Option<i64>,
    pub color_temp_k: Option<i64>,
    pub hue: Option<i64>,
    pub saturation: Option<i64>,
    pub r: Option<u8>,
    pub g: Option<u8>,
    pub b: Option<u8>,
    pub wifi_version: Option<String>,
    pub ble_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoveeLanScanReply {
    pub ip: String,
    pub device_id: String,
    pub sku: String,
    pub wifi_version: Option<String>,
    pub ble_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoveeLanStatus {
    pub on: bool,
    pub brightness: u8,
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub color_temp_k: u32,
}

#[derive(Debug, Clone)]
struct GoveeCachedDevice {
    device_id: String,
    sku: String,
    ip: Option<String>,
    name: String,
    lan_control: bool,
    last_on: bool,
    last_brightness: u8,
    last_r: u8,
    last_g: u8,
    last_b: u8,
    last_kelvin: u32,
}

#[derive(Debug, Clone)]
pub struct GoveeProvider {
    http: reqwest::Client,
    lan_clients: Arc<StdRwLock<Vec<NormalizedLanClient>>>,
    devices: Arc<RwLock<HashMap<String, GoveeCachedDevice>>>,
}

impl Default for GoveeProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl GoveeProvider {
    #[must_use]
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            http,
            lan_clients: Arc::new(StdRwLock::new(Vec::new())),
            devices: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    fn lan_client_snapshot(&self) -> Vec<NormalizedLanClient> {
        self.lan_clients
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    async fn resolve_device_entry(
        &self,
        cfg: &GoveeConfig,
        external_id: &str,
    ) -> IntegrationResult<GoveeCachedDevice> {
        let dev_id = strip_external_prefix(external_id);
        if let Some(found) = self.devices.read().await.get(&dev_id).cloned() {
            return Ok(found);
        }
        // Refresh discovery once if cache is cold (e.g. immediately after restart).
        let hints = self.lan_client_snapshot();
        let discovered = discover_govee_lights_with_http(&self.http, cfg, &hints).await;
        {
            let mut map = self.devices.write().await;
            for d in &discovered {
                map.insert(
                    normalize_device_id(&d.device_id),
                    GoveeCachedDevice {
                        device_id: d.device_id.clone(),
                        sku: d.sku.clone(),
                        ip: d.ip.clone(),
                        name: d.name.clone(),
                        lan_control: d.lan_control,
                        last_on: d.on,
                        last_brightness: d.brightness.unwrap_or(100).clamp(1, 100) as u8,
                        last_r: d.r.unwrap_or(255),
                        last_g: d.g.unwrap_or(214),
                        last_b: d.b.unwrap_or(170),
                        last_kelvin: d.color_temp_k.unwrap_or(0).max(0) as u32,
                    },
                );
            }
        }
        self.devices
            .read()
            .await
            .get(&dev_id)
            .cloned()
            .ok_or_else(|| {
                IntegrationError::Upstream(format!(
                    "Govee device `{dev_id}` not found on LAN or Open API"
                ))
            })
    }

    async fn send_lan_or_cloud_power(
        &self,
        cfg: &GoveeConfig,
        dev: &GoveeCachedDevice,
        on: bool,
    ) -> IntegrationResult<()> {
        if let Some(ip) = dev.ip.as_deref()
            && send_lan_udp_command(ip, &govee_lan_turn_payload(on))
                .await
                .is_ok()
        {
            return Ok(());
        }
        if let Some(key) = non_empty_api_key(cfg) {
            return send_open_api_control(
                &self.http,
                key,
                &dev.sku,
                &dev.device_id,
                "devices.capabilities.on_off",
                "powerSwitch",
                json!(if on { 1 } else { 0 }),
            )
            .await;
        }
        Err(IntegrationError::ConnectionFailed(format!(
            "Could not reach Govee device `{}` over Local LAN UDP and no Open API key is configured",
            dev.device_id
        )))
    }

    async fn send_lan_or_cloud_brightness(
        &self,
        cfg: &GoveeConfig,
        dev: &GoveeCachedDevice,
        brightness: u8,
    ) -> IntegrationResult<()> {
        let clamped = brightness.clamp(1, 100);
        if let Some(ip) = dev.ip.as_deref() {
            let _ = send_lan_udp_command(ip, &govee_lan_turn_payload(true)).await;
            if send_lan_udp_command(ip, &govee_lan_brightness_payload(clamped))
                .await
                .is_ok()
            {
                return Ok(());
            }
        }
        if let Some(key) = non_empty_api_key(cfg) {
            let _ = send_open_api_control(
                &self.http,
                key,
                &dev.sku,
                &dev.device_id,
                "devices.capabilities.on_off",
                "powerSwitch",
                json!(1),
            )
            .await;
            return send_open_api_control(
                &self.http,
                key,
                &dev.sku,
                &dev.device_id,
                "devices.capabilities.range",
                "brightness",
                json!(clamped),
            )
            .await;
        }
        Err(IntegrationError::ConnectionFailed(format!(
            "Could not set brightness on Govee device `{}`",
            dev.device_id
        )))
    }

    async fn send_lan_or_cloud_rgb(
        &self,
        cfg: &GoveeConfig,
        dev: &GoveeCachedDevice,
        r: u8,
        g: u8,
        b: u8,
    ) -> IntegrationResult<()> {
        if let Some(ip) = dev.ip.as_deref() {
            let _ = send_lan_udp_command(ip, &govee_lan_turn_payload(true)).await;
            if send_lan_udp_command(ip, &govee_lan_color_rgb_payload(r, g, b))
                .await
                .is_ok()
            {
                return Ok(());
            }
        }
        if let Some(key) = non_empty_api_key(cfg) {
            let packed: u32 = ((u32::from(r)) << 16) | ((u32::from(g)) << 8) | u32::from(b);
            let _ = send_open_api_control(
                &self.http,
                key,
                &dev.sku,
                &dev.device_id,
                "devices.capabilities.on_off",
                "powerSwitch",
                json!(1),
            )
            .await;
            return send_open_api_control(
                &self.http,
                key,
                &dev.sku,
                &dev.device_id,
                "devices.capabilities.color_setting",
                "colorRgb",
                json!(packed),
            )
            .await;
        }
        Err(IntegrationError::ConnectionFailed(format!(
            "Could not set RGB color on Govee device `{}`",
            dev.device_id
        )))
    }

    async fn send_lan_or_cloud_kelvin(
        &self,
        cfg: &GoveeConfig,
        dev: &GoveeCachedDevice,
        kelvin: u32,
    ) -> IntegrationResult<()> {
        let clamped = kelvin.clamp(2000, 9000);
        if let Some(ip) = dev.ip.as_deref() {
            let _ = send_lan_udp_command(ip, &govee_lan_turn_payload(true)).await;
            if send_lan_udp_command(ip, &govee_lan_color_temp_payload(clamped))
                .await
                .is_ok()
            {
                return Ok(());
            }
        }
        if let Some(key) = non_empty_api_key(cfg) {
            let _ = send_open_api_control(
                &self.http,
                key,
                &dev.sku,
                &dev.device_id,
                "devices.capabilities.on_off",
                "powerSwitch",
                json!(1),
            )
            .await;
            return send_open_api_control(
                &self.http,
                key,
                &dev.sku,
                &dev.device_id,
                "devices.capabilities.color_setting",
                "colorTemperatureK",
                json!(clamped),
            )
            .await;
        }
        Err(IntegrationError::ConnectionFailed(format!(
            "Could not set color temperature on Govee device `{}`",
            dev.device_id
        )))
    }
}

#[must_use]
pub fn govee_lan_scan_payload() -> Vec<u8> {
    json!({
        "msg": {
            "cmd": "scan",
            "data": {
                "account_topic": "reserve"
            }
        }
    })
    .to_string()
    .into_bytes()
}

#[must_use]
pub fn govee_lan_status_payload() -> Vec<u8> {
    json!({
        "msg": {
            "cmd": "devStatus",
            "data": {}
        }
    })
    .to_string()
    .into_bytes()
}

#[must_use]
pub fn govee_lan_turn_payload(on: bool) -> Vec<u8> {
    json!({
        "msg": {
            "cmd": "turn",
            "data": {
                "value": if on { 1 } else { 0 }
            }
        }
    })
    .to_string()
    .into_bytes()
}

#[must_use]
pub fn govee_lan_brightness_payload(brightness: u8) -> Vec<u8> {
    json!({
        "msg": {
            "cmd": "brightness",
            "data": {
                "value": brightness.clamp(1, 100)
            }
        }
    })
    .to_string()
    .into_bytes()
}

#[must_use]
pub fn govee_lan_color_rgb_payload(r: u8, g: u8, b: u8) -> Vec<u8> {
    json!({
        "msg": {
            "cmd": "colorwc",
            "data": {
                "color": { "r": r, "g": g, "b": b },
                "colorTemInKelvin": 0
            }
        }
    })
    .to_string()
    .into_bytes()
}

#[must_use]
pub fn govee_lan_color_temp_payload(kelvin: u32) -> Vec<u8> {
    json!({
        "msg": {
            "cmd": "colorwc",
            "data": {
                "color": { "r": 0, "g": 0, "b": 0 },
                "colorTemInKelvin": kelvin.clamp(2000, 9000)
            }
        }
    })
    .to_string()
    .into_bytes()
}

#[must_use]
pub fn parse_govee_scan_response(bytes: &[u8], sender_ip: IpAddr) -> Option<GoveeLanScanReply> {
    let val: Value = serde_json::from_slice(bytes).ok()?;
    let msg = val.get("msg")?;
    if msg.get("cmd").and_then(Value::as_str) != Some("scan") {
        return None;
    }
    let data = msg.get("data")?;
    let device_id = data
        .get("device")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let ip = data
        .get("ip")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| sender_ip.to_string());
    let sku = data
        .get("sku")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Govee")
        .to_string();
    let wifi_version = data
        .get("wifiVersionSoft")
        .and_then(Value::as_str)
        .map(str::to_string);
    let ble_version = data
        .get("bleVersionSoft")
        .and_then(Value::as_str)
        .map(str::to_string);
    Some(GoveeLanScanReply {
        ip,
        device_id,
        sku,
        wifi_version,
        ble_version,
    })
}

#[must_use]
pub fn parse_govee_status_response(bytes: &[u8]) -> Option<GoveeLanStatus> {
    let val: Value = serde_json::from_slice(bytes).ok()?;
    let msg = val.get("msg")?;
    if msg.get("cmd").and_then(Value::as_str) != Some("devStatus") {
        return None;
    }
    let data = msg.get("data")?;
    let on = data.get("onOff").and_then(Value::as_i64).unwrap_or(0) != 0;
    let brightness = data
        .get("brightness")
        .and_then(Value::as_u64)
        .unwrap_or(if on { 100 } else { 0 })
        .min(100) as u8;
    let color = data.get("color");
    let r = color
        .and_then(|c| c.get("r"))
        .and_then(Value::as_u64)
        .unwrap_or(255)
        .min(255) as u8;
    let g = color
        .and_then(|c| c.get("g"))
        .and_then(Value::as_u64)
        .unwrap_or(255)
        .min(255) as u8;
    let b = color
        .and_then(|c| c.get("b"))
        .and_then(Value::as_u64)
        .unwrap_or(255)
        .min(255) as u8;
    let color_temp_k = data
        .get("colorTemInKelvin")
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;
    Some(GoveeLanStatus {
        on,
        brightness,
        r,
        g,
        b,
        color_temp_k,
    })
}

#[must_use]
pub fn hsv_to_rgb(hue_deg: f64, sat_pct: f64) -> (u8, u8, u8) {
    let h = hue_deg.rem_euclid(360.0);
    let s = (sat_pct / 100.0).clamp(0.0, 1.0);
    let c = s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = 1.0 - c;
    let (r1, g1, b1) = if h < 60.0 {
        (c, x, 0.0)
    } else if h < 120.0 {
        (x, c, 0.0)
    } else if h < 180.0 {
        (0.0, c, x)
    } else if h < 240.0 {
        (0.0, x, c)
    } else if h < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };
    (
        ((r1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
    )
}

#[must_use]
pub fn rgb_to_hsv(r: u8, g: u8, b: u8) -> (i64, i64) {
    let rf = f64::from(r) / 255.0;
    let gf = f64::from(g) / 255.0;
    let bf = f64::from(b) / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let delta = max - min;
    let hue = if delta <= f64::EPSILON {
        0.0
    } else if (max - rf).abs() <= f64::EPSILON {
        60.0 * (((gf - bf) / delta).rem_euclid(6.0))
    } else if (max - gf).abs() <= f64::EPSILON {
        60.0 * (((bf - rf) / delta) + 2.0)
    } else {
        60.0 * (((rf - gf) / delta) + 4.0)
    };
    let sat = if max <= f64::EPSILON {
        0.0
    } else {
        (delta / max) * 100.0
    };
    (
        hue.round() as i64 % 360,
        sat.round().clamp(0.0, 100.0) as i64,
    )
}

fn normalize_device_id(id: &str) -> String {
    id.trim().to_ascii_uppercase()
}

fn strip_external_prefix(external_id: &str) -> String {
    normalize_device_id(external_id.strip_prefix("govee:").unwrap_or(external_id))
}

fn non_empty_api_key(cfg: &GoveeConfig) -> Option<&str> {
    cfg.api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn friendly_sku_label(sku: &str) -> String {
    let upper = sku.trim().to_ascii_uppercase();
    let kind =
        match upper.as_str() {
            "H6072" | "H6076" | "H6078" | "H6079" | "H607C" => "Floor Lamp",
            "H6008" | "H6009" | "H600D" | "H6003" => "Smart Bulb",
            "H6159" | "H618A" | "H618C" | "H618E" | "H619A" | "H619C" | "H61A0" | "H61E1"
            | "H61F2" => "LED Strip",
            "H6056" | "H6046" | "H6047" => "Light Bars",
            "H6061" | "H6062" | "H6065" | "H6066" | "H6067" | "H606A" => "Wall Lights",
            "H705A" | "H705B" | "H705C" | "H705D" | "H705E" | "H705F" | "H706A" | "H706B"
            | "H706C" => "Outdoor Lights",
            "H6022" | "H6052" | "H6054" => "Table Lamp",
            "H6199" | "H605C" | "H6099" => "TV Backlight",
            _ => "Light",
        };
    format!("Govee {kind} ({upper})")
}

fn extract_sku_from_hostname(hostname: &str) -> Option<String> {
    let upper = hostname.to_ascii_uppercase();
    for token in upper.split(|c: char| !c.is_ascii_alphanumeric()) {
        if token.len() >= 5
            && token.len() <= 6
            && token.starts_with('H')
            && token
                .as_bytes()
                .get(1..5)
                .is_some_and(|b| b.iter().all(u8::is_ascii_digit))
        {
            return Some(token.to_string());
        }
    }
    None
}

fn friendly_name_from_hint_or_ip(
    ip: &str,
    sku: &str,
    hint: Option<&NormalizedLanClient>,
) -> String {
    if sku != "Govee" && !sku.is_empty() {
        return friendly_sku_label(sku);
    }
    if let Some(cl) = hint
        && let Some(host) = cl
            .hostname
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        if let Some(found_sku) = extract_sku_from_hostname(host) {
            return friendly_sku_label(&found_sku);
        }
        return host.to_string();
    }
    format!("Govee Light ({ip})")
}

/// Checks if a canonical UniFi LAN client looks like a Govee Wi-Fi light.
#[must_use]
pub fn is_likely_govee_lan_client(cl: &NormalizedLanClient) -> bool {
    let mac = cl.mac.to_ascii_lowercase();
    let host = cl.hostname.as_deref().unwrap_or("").to_ascii_lowercase();
    let vendor = cl.vendor.as_deref().unwrap_or("").to_ascii_lowercase();
    host.contains("govee")
        || host.contains("ihoment")
        || extract_sku_from_hostname(&host).is_some()
        || vendor.contains("govee")
        || vendor.contains("intellirocks")
        || vendor.contains("ihoment")
        || mac.starts_with("a4:c1:38")
        || mac.starts_with("d4:ad:fc")
        || mac.starts_with("60:74:f4")
        || mac.starts_with("c8:2e:47")
        || mac.starts_with("7c:a6:b0")
}

fn expand_slash24_hosts(cidr: &str) -> Vec<Ipv4Addr> {
    let trimmed = cidr.trim();
    let Some(base_str) = trimmed.strip_suffix("/24") else {
        return Vec::new();
    };
    let Ok(ip) = base_str.parse::<Ipv4Addr>() else {
        return Vec::new();
    };
    let [a, b, c, _] = ip.octets();
    (1u8..=254u8).map(|d| Ipv4Addr::new(a, b, c, d)).collect()
}

/// Binds the dedicated Govee reply listener on UDP `:4002` AND an ephemeral sender socket on `:0`.
/// Some Govee firmwares reply strictly to UDP port `4002` while others reply to the sender's
/// ephemeral source port — listening on both sockets simultaneously captures 100% of responses.
async fn bind_govee_sockets() -> IntegrationResult<(Option<UdpSocket>, UdpSocket)> {
    let listen_sock = match UdpSocket::bind(SocketAddrV4::new(
        Ipv4Addr::UNSPECIFIED,
        GOVEE_LISTEN_PORT,
    ))
    .await
    {
        Ok(s) => {
            let _ = s.set_broadcast(true);
            let _ = s.join_multicast_v4(GOVEE_MULTICAST_ADDR, Ipv4Addr::UNSPECIFIED);
            Some(s)
        }
        Err(e) => {
            warn!(
                error = %e,
                "Could not bind UDP :4002 for Govee replies; continuing with ephemeral socket only"
            );
            None
        }
    };
    let send_sock = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0))
        .await
        .map_err(|err| {
            IntegrationError::ConnectionFailed(format!("Govee UDP sender bind failed: {err}"))
        })?;
    let _ = send_sock.set_broadcast(true);
    let _ = send_sock.set_multicast_ttl_v4(4);
    Ok((listen_sock, send_sock))
}

async fn recv_either_socket(
    listen_sock: Option<&UdpSocket>,
    send_sock: &UdpSocket,
    buf_listen: &mut [u8],
    buf_send: &mut [u8],
    wait: Duration,
) -> Option<(usize, SocketAddr, bool)> {
    if let Some(ls) = listen_sock {
        tokio::time::timeout(wait, async {
            tokio::select! {
                res = ls.recv_from(buf_listen) => res.ok().map(|(n, src)| (n, src, true)),
                res = send_sock.recv_from(buf_send) => res.ok().map(|(n, src)| (n, src, false)),
            }
        })
        .await
        .ok()
        .flatten()
    } else {
        tokio::time::timeout(wait, send_sock.recv_from(buf_send))
            .await
            .ok()
            .and_then(Result::ok)
            .map(|(n, src)| (n, src, false))
    }
}

/// Sends a single fire-and-forget control packet to `<ip>:4003`.
async fn send_lan_udp_command(ip: &str, payload: &[u8]) -> IntegrationResult<()> {
    let target_ip: IpAddr = ip
        .parse()
        .map_err(|_| IntegrationError::InvalidConfig(format!("Invalid Govee device IP `{ip}`")))?;
    let sock = UdpSocket::bind("0.0.0.0:0").await.map_err(|e| {
        IntegrationError::ConnectionFailed(format!("Govee UDP control socket failed: {e}"))
    })?;
    let dest = SocketAddr::new(target_ip, GOVEE_CONTROL_PORT);
    sock.send_to(payload, dest).await.map_err(|e| {
        IntegrationError::ConnectionFailed(format!("Govee UDP send to {dest} failed: {e}"))
    })?;
    Ok(())
}

/// Queries live `devStatus` from a set of Govee LAN IPs in a single serialized `:4002` window.
async fn query_lan_statuses(
    ips: &[String],
    wait_window: Duration,
) -> HashMap<String, GoveeLanStatus> {
    let mut results = HashMap::new();
    if ips.is_empty() {
        return results;
    }
    let _guard = govee_udp_port_lock().lock().await;
    let Ok((listen_sock, send_sock)) = bind_govee_sockets().await else {
        return results;
    };
    let payload = govee_lan_status_payload();
    for ip_str in ips {
        if let Ok(ip) = ip_str.parse::<IpAddr>() {
            let dest = SocketAddr::new(ip, GOVEE_CONTROL_PORT);
            let _ = send_sock.send_to(&payload, dest).await;
            if let Some(ref ls) = listen_sock {
                let _ = ls.send_to(&payload, dest).await;
            }
        }
    }
    let deadline = Instant::now() + wait_window;
    let mut buf_l = [0u8; 4096];
    let mut buf_s = [0u8; 4096];
    while Instant::now() < deadline && results.len() < ips.len() {
        let rem = deadline.saturating_duration_since(Instant::now());
        let Some((len, src, from_listen)) = recv_either_socket(
            listen_sock.as_ref(),
            &send_sock,
            &mut buf_l,
            &mut buf_s,
            rem,
        )
        .await
        else {
            break;
        };
        let bytes = if from_listen {
            &buf_l[..len]
        } else {
            &buf_s[..len]
        };
        if let Some(st) = parse_govee_status_response(bytes) {
            results.insert(src.ip().to_string(), st);
        }
    }
    results
}

fn synthesize_reply_from_dev_status(
    ip: &str,
    lan_hints: &[NormalizedLanClient],
) -> GoveeLanScanReply {
    let hint = lan_hints.iter().find(|cl| cl.ip.as_deref() == Some(ip));
    let sku = hint
        .and_then(|cl| cl.hostname.as_deref())
        .and_then(extract_sku_from_hostname)
        .unwrap_or_else(|| "Govee".to_string());
    let device_id = hint
        .map(|cl| cl.mac.trim().to_ascii_uppercase())
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| format!("IP:{ip}"));
    GoveeLanScanReply {
        ip: ip.to_string(),
        device_id,
        sku,
        wifi_version: None,
        ble_version: None,
    }
}

/// Discovers Govee lights over Local LAN UDP (multicast + broadcast + cross-VLAN unicast
/// `scan` on `:4001` AND `devStatus` on `:4003` across all UniFi LAN/IoT clients & subnets).
pub async fn scan_govee_lan_with_status(
    target_ips: &[String],
    scan_subnets: &[String],
    lan_hints: &[NormalizedLanClient],
    listen_window: Duration,
) -> (Vec<GoveeLanScanReply>, HashMap<String, GoveeLanStatus>) {
    let _guard = govee_udp_port_lock().lock().await;
    let Ok((listen_sock, send_sock)) = bind_govee_sockets().await else {
        return (Vec::new(), HashMap::new());
    };
    let scan_payload = govee_lan_scan_payload();
    let status_payload = govee_lan_status_payload();

    // 1. Standard Govee multicast + LAN broadcast (from :4002 AND ephemeral sender)
    let mcast_dest = SocketAddr::V4(SocketAddrV4::new(
        GOVEE_MULTICAST_ADDR,
        GOVEE_DISCOVERY_PORT,
    ));
    let bcast_dest = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::BROADCAST, GOVEE_DISCOVERY_PORT));
    if let Some(ref ls) = listen_sock {
        let _ = ls.send_to(&scan_payload, mcast_dest).await;
        let _ = ls.send_to(&scan_payload, bcast_dest).await;
    }
    let _ = send_sock.send_to(&scan_payload, mcast_dest).await;
    let _ = send_sock.send_to(&scan_payload, bcast_dest).await;

    // 2. Explicit target IPs + ALL live UniFi LAN/IoT clients (catches cross-VLAN Govee lights
    //    regardless of MAC OUI or VLAN name, since Govee uses Espressif/Realtek/Telink chips).
    let mut unicast_targets: Vec<Ipv4Addr> = Vec::new();
    for ip_str in target_ips {
        if let Ok(v4) = ip_str.trim().parse::<Ipv4Addr>()
            && !unicast_targets.contains(&v4)
        {
            unicast_targets.push(v4);
        }
    }
    for cl in lan_hints {
        if let Some(ip_str) = cl.ip.as_deref()
            && let Ok(v4) = ip_str.trim().parse::<Ipv4Addr>()
            && !v4.is_loopback()
            && !unicast_targets.contains(&v4)
        {
            unicast_targets.push(v4);
        }
    }
    for ip in &unicast_targets {
        // Send BOTH `scan` (:4001) and `devStatus` (:4003) from UDP :4002 first so UniFi stateful
        // firewalls allow Govee's cross-VLAN reply back to `host:4002` as ESTABLISHED!
        let scan_dest = SocketAddr::V4(SocketAddrV4::new(*ip, GOVEE_DISCOVERY_PORT));
        let status_dest = SocketAddr::V4(SocketAddrV4::new(*ip, GOVEE_CONTROL_PORT));
        if let Some(ref ls) = listen_sock {
            let _ = ls.send_to(&scan_payload, scan_dest).await;
            let _ = ls.send_to(&status_payload, status_dest).await;
        }
        let _ = send_sock.send_to(&scan_payload, scan_dest).await;
        let _ = send_sock.send_to(&status_payload, status_dest).await;
    }

    // 3. Paced /24 subnet probes for cross-VLAN IoT networks
    for cidr in scan_subnets.iter().take(4) {
        let hosts = expand_slash24_hosts(cidr);
        for chunk in hosts.chunks(32) {
            for host in chunk {
                if unicast_targets.contains(host) {
                    continue;
                }
                let scan_dest = SocketAddr::V4(SocketAddrV4::new(*host, GOVEE_DISCOVERY_PORT));
                let status_dest = SocketAddr::V4(SocketAddrV4::new(*host, GOVEE_CONTROL_PORT));
                if let Some(ref ls) = listen_sock {
                    let _ = ls.send_to(&scan_payload, scan_dest).await;
                    let _ = ls.send_to(&status_payload, status_dest).await;
                }
                let _ = send_sock.send_to(&scan_payload, scan_dest).await;
                let _ = send_sock.send_to(&status_payload, status_dest).await;
            }
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
    }

    // Send a second ping halfway through for sleepy Wi-Fi radios
    let half = listen_window / 2;
    let first_deadline = Instant::now() + half;
    let final_deadline = Instant::now() + listen_window;
    let mut scan_by_ip: BTreeMap<String, GoveeLanScanReply> = BTreeMap::new();
    let mut status_by_ip: HashMap<String, GoveeLanStatus> = HashMap::new();
    let mut buf_l = [0u8; 4096];
    let mut buf_s = [0u8; 4096];
    let mut sent_retry = false;

    loop {
        let now = Instant::now();
        if now >= final_deadline {
            break;
        }
        if !sent_retry && now >= first_deadline {
            sent_retry = true;
            if let Some(ref ls) = listen_sock {
                let _ = ls.send_to(&scan_payload, mcast_dest).await;
            }
            let _ = send_sock.send_to(&scan_payload, mcast_dest).await;
            for ip in &unicast_targets {
                let status_dest = SocketAddr::V4(SocketAddrV4::new(*ip, GOVEE_CONTROL_PORT));
                if let Some(ref ls) = listen_sock {
                    let _ = ls.send_to(&status_payload, status_dest).await;
                }
                let _ = send_sock.send_to(&status_payload, status_dest).await;
            }
        }
        let next_stop = if !sent_retry {
            first_deadline
        } else {
            final_deadline
        };
        let wait = next_stop.saturating_duration_since(now);
        let Some((len, src, from_listen)) = recv_either_socket(
            listen_sock.as_ref(),
            &send_sock,
            &mut buf_l,
            &mut buf_s,
            wait,
        )
        .await
        else {
            continue;
        };
        let bytes = if from_listen {
            &buf_l[..len]
        } else {
            &buf_s[..len]
        };
        if let Some(reply) = parse_govee_scan_response(bytes, src.ip()) {
            scan_by_ip.insert(reply.ip.clone(), reply);
        } else if let Some(st) = parse_govee_status_response(bytes) {
            let ip_str = src.ip().to_string();
            status_by_ip.insert(ip_str, st);
        }
    }

    // Synthesize device entries for any cross-VLAN Govee light that replied to :4003 `devStatus`
    // even when multicast :4001 `scan` did not cross the VLAN boundary.
    for ip in status_by_ip.keys() {
        if !scan_by_ip.contains_key(ip) {
            scan_by_ip.insert(ip.clone(), synthesize_reply_from_dev_status(ip, lan_hints));
        }
    }

    // Deduplicate by normalized device_id
    let mut by_dev_id: BTreeMap<String, GoveeLanScanReply> = BTreeMap::new();
    for reply in scan_by_ip.into_values() {
        by_dev_id.insert(normalize_device_id(&reply.device_id), reply);
    }

    info!(
        port_4002_bound = listen_sock.is_some(),
        unicast_targets = unicast_targets.len(),
        scan_subnets = scan_subnets.len(),
        discovered = by_dev_id.len(),
        status_replies = status_by_ip.len(),
        "Completed Govee Local LAN scan"
    );

    (by_dev_id.into_values().collect(), status_by_ip)
}

/// Discovers Govee lights over Local LAN UDP (wrapper returning scan replies).
pub async fn scan_govee_lan(
    target_ips: &[String],
    scan_subnets: &[String],
    lan_hints: &[NormalizedLanClient],
    listen_window: Duration,
) -> Vec<GoveeLanScanReply> {
    scan_govee_lan_with_status(target_ips, scan_subnets, lan_hints, listen_window)
        .await
        .0
}

#[derive(Debug, Clone)]
struct OpenApiDevice {
    device_id: String,
    sku: String,
    name: String,
}

async fn fetch_open_api_devices(
    http: &reqwest::Client,
    api_key: &str,
) -> IntegrationResult<Vec<OpenApiDevice>> {
    let url = format!("{GOVEE_OPEN_API_BASE}/user/devices");
    let resp = http
        .get(&url)
        .header("Govee-API-Key", api_key)
        .send()
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("Govee Open API failed: {e}")))?;
    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
        return Err(IntegrationError::AuthFailed(
            "Invalid Govee Open API key".into(),
        ));
    }
    if !resp.status().is_success() {
        return Err(IntegrationError::ConnectionFailed(format!(
            "Govee Open API returned HTTP {}",
            resp.status()
        )));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| IntegrationError::Upstream(format!("Invalid Govee Open API response: {e}")))?;
    let mut out = Vec::new();
    if let Some(arr) = body.get("data").and_then(Value::as_array) {
        for item in arr {
            let Some(dev) = item.get("device").and_then(Value::as_str) else {
                continue;
            };
            let Some(sku) = item.get("sku").and_then(Value::as_str) else {
                continue;
            };
            let dev_type = item.get("type").and_then(Value::as_str).unwrap_or("");
            if !dev_type.is_empty() && !dev_type.contains("light") {
                continue;
            }
            let name = item
                .get("deviceName")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| friendly_sku_label(sku));
            out.push(OpenApiDevice {
                device_id: dev.trim().to_string(),
                sku: sku.trim().to_string(),
                name,
            });
        }
    }
    Ok(out)
}

async fn send_open_api_control(
    http: &reqwest::Client,
    api_key: &str,
    sku: &str,
    device_id: &str,
    cap_type: &str,
    instance: &str,
    value: Value,
) -> IntegrationResult<()> {
    let url = format!("{GOVEE_OPEN_API_BASE}/device/control");
    let body = json!({
        "requestId": Uuid::new_v4().to_string(),
        "payload": {
            "sku": sku,
            "device": device_id,
            "capability": {
                "type": cap_type,
                "instance": instance,
                "value": value,
            }
        }
    });
    let resp = http
        .post(&url)
        .header("Govee-API-Key", api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            IntegrationError::ConnectionFailed(format!("Govee Open API control failed: {e}"))
        })?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(IntegrationError::Upstream(format!(
            "Govee Open API rejected command ({status}): {text}"
        )));
    }
    Ok(())
}

/// Discovers Govee lights over Local LAN UDP + optional Govee Developer Open API.
pub async fn discover_govee_lights(
    cfg: &GoveeConfig,
    lan_hints: &[NormalizedLanClient],
) -> Vec<DiscoveredGoveeLight> {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    discover_govee_lights_with_http(&http, cfg, lan_hints).await
}

async fn discover_govee_lights_with_http(
    http: &reqwest::Client,
    cfg: &GoveeConfig,
    lan_hints: &[NormalizedLanClient],
) -> Vec<DiscoveredGoveeLight> {
    let (lan_replies, mut lan_statuses) = scan_govee_lan_with_status(
        &cfg.target_ips,
        &cfg.scan_subnets,
        lan_hints,
        Duration::from_millis(1600),
    )
    .await;

    // Only follow up with `devStatus` for devices that replied to `scan` without already giving status
    let missing_status_ips: Vec<String> = lan_replies
        .iter()
        .map(|r| r.ip.clone())
        .filter(|ip| !lan_statuses.contains_key(ip))
        .collect();
    if !missing_status_ips.is_empty() {
        let extra = query_lan_statuses(&missing_status_ips, Duration::from_millis(850)).await;
        lan_statuses.extend(extra);
    }

    let cloud_devices = if let Some(key) = non_empty_api_key(cfg) {
        match fetch_open_api_devices(http, key).await {
            Ok(list) => list,
            Err(e) => {
                warn!(error = %e, "Govee Open API discovery skipped");
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };

    let mut merged: BTreeMap<String, DiscoveredGoveeLight> = BTreeMap::new();

    for r in lan_replies {
        let key = normalize_device_id(&r.device_id);
        let st = lan_statuses.get(&r.ip);
        let (hue, sat, kelvin, r_val, g_val, b_val) = if let Some(st) = st {
            if st.color_temp_k > 0 {
                (
                    None,
                    None,
                    Some(i64::from(st.color_temp_k)),
                    None,
                    None,
                    None,
                )
            } else {
                let (h, s) = rgb_to_hsv(st.r, st.g, st.b);
                (Some(h), Some(s), None, Some(st.r), Some(st.g), Some(st.b))
            }
        } else {
            (None, None, Some(2700), None, None, None)
        };
        let hint = lan_hints
            .iter()
            .find(|cl| cl.ip.as_deref() == Some(r.ip.as_str()));
        let mac = hint.map(|cl| cl.mac.clone());
        merged.insert(
            key,
            DiscoveredGoveeLight {
                device_id: r.device_id.clone(),
                sku: r.sku.clone(),
                name: friendly_name_from_hint_or_ip(&r.ip, &r.sku, hint),
                ip: Some(r.ip),
                mac,
                lan_control: true,
                cloud_connected: false,
                on: st.is_some_and(|s| s.on),
                brightness: st.map(|s| i64::from(s.brightness)),
                color_temp_k: kelvin,
                hue,
                saturation: sat,
                r: r_val,
                g: g_val,
                b: b_val,
                wifi_version: r.wifi_version,
                ble_version: r.ble_version,
            },
        );
    }

    for cd in cloud_devices {
        let key = normalize_device_id(&cd.device_id);
        if let Some(existing) = merged.get_mut(&key) {
            existing.name = cd.name;
            existing.cloud_connected = true;
        } else {
            merged.insert(
                key,
                DiscoveredGoveeLight {
                    device_id: cd.device_id,
                    sku: cd.sku,
                    name: cd.name,
                    ip: None,
                    mac: None,
                    lan_control: false,
                    cloud_connected: true,
                    on: false,
                    brightness: Some(100),
                    color_temp_k: Some(2700),
                    hue: None,
                    saturation: None,
                    r: None,
                    g: None,
                    b: None,
                    wifi_version: None,
                    ble_version: None,
                },
            );
        }
    }

    merged.into_values().collect()
}

fn build_light_state_json(d: &DiscoveredGoveeLight) -> Value {
    let color_mode = if d.color_temp_k.unwrap_or(0) > 0 {
        "ct"
    } else if d.hue.is_some() {
        "hs"
    } else {
        "ct"
    };
    let mut state = json!({
        "on": d.on,
        "reachable": d.lan_control || d.cloud_connected,
        "brightness": d.brightness.unwrap_or(if d.on { 100 } else { 0 }),
        "color_mode": color_mode,
        "lan_control": d.lan_control,
    });
    if let Some(k) = d.color_temp_k
        && k > 0
    {
        state["color_temp_k"] = json!(k);
    }
    if let (Some(h), Some(s)) = (d.hue, d.saturation) {
        state["hue"] = json!(h);
        state["saturation"] = json!(s);
    }
    if let (Some(r), Some(g), Some(b)) = (d.r, d.g, d.b) {
        state["rgb"] = json!([r, g, b]);
    }
    if let Some(ref ip) = d.ip {
        state["ip"] = json!(ip);
    }
    state
}

#[async_trait]
impl IntegrationProvider for GoveeProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "govee".into(),
            display_name: "Govee Lights".into(),
            description: "Local LAN UDP control (zero cloud, sub-10ms) for Govee floor lamps, light strips, bulbs, and outdoor lights — plus optional Govee Developer API key for cloud-only models and friendly names.".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "api_key": {
                        "type": "string",
                        "title": "Govee API Key (Optional)",
                        "format": "password",
                        "description": "Optional. Leave blank for 100% Local LAN UDP control. Add a Govee Developer API key to import custom device names and control non-LAN models."
                    },
                    "target_ips": {
                        "type": "array",
                        "title": "Manual Device IPs (Optional)",
                        "items": { "type": "string" },
                        "description": "Optional explicit IPs for Govee lights on another VLAN."
                    },
                    "scan_subnets": {
                        "type": "array",
                        "title": "IoT VLAN Subnets (Optional)",
                        "items": { "type": "string" },
                        "description": "Optional /24 CIDRs (e.g. 192.168.20.0/24) to scan across VLANs."
                    },
                    "poll_interval_secs": {
                        "type": "integer",
                        "title": "Status Poll Interval (seconds)",
                        "default": 8,
                        "minimum": 3,
                        "maximum": 120
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorControl,
                CapabilityKind::ColorTempControl,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color".into(),
                "light.set_color_temp".into(),
                "light.identify".into(),
                "light.set_label".into(),
                "light.set_room".into(),
            ],
            ui_schema: json!({
                "category": "lighting",
                "submit_label": "Save Govee Settings",
                "supports_test_connection": true,
                "fields": [
                    { "key": "api_key", "label": "Govee API Key (Optional)", "type": "password" },
                    { "key": "poll_interval_secs", "label": "Status Poll Interval (sec)", "type": "number" }
                ]
            }),
            setup_flows: vec![
                SetupFlowDescriptor {
                    id: "govee_lan_scan".into(),
                    title: "Scan Local LAN".into(),
                    description: "Discovers Govee lights with LAN Control enabled in the Govee Home app over UDP multicast/unicast — no cloud required.".into(),
                    flow_type: "lan_scan".into(),
                    endpoint: Some("/api/v1/integrations/govee/discover".into()),
                    method: Some("POST".into()),
                    input_schema: json!({
                        "type": "object",
                        "properties": {
                            "api_key": { "type": "string" },
                            "target_ips": { "type": "array", "items": { "type": "string" } },
                            "scan_subnets": { "type": "array", "items": { "type": "string" } }
                        }
                    }),
                    ui_schema: json!({ "submit_label": "Scan for Govee Lights" }),
                },
                SetupFlowDescriptor {
                    id: "govee_connect".into(),
                    title: "Connect Govee".into(),
                    description: "Saves Local LAN settings and optional Govee Open API key.".into(),
                    flow_type: "api_key".into(),
                    endpoint: Some("/api/v1/integrations/govee/connect".into()),
                    method: Some("POST".into()),
                    input_schema: json!({
                        "type": "object",
                        "properties": {
                            "api_key": { "type": "string" },
                            "target_ips": { "type": "array", "items": { "type": "string" } },
                            "scan_subnets": { "type": "array", "items": { "type": "string" } }
                        }
                    }),
                    ui_schema: json!({ "submit_label": "Connect Govee" }),
                },
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::Partial,
            capabilities_exposed_by_sentinel: vec![
                "100% Local LAN UDP discovery & instant power, dimming, RGB color, and Kelvin control".into(),
                "Automatic cross-VLAN IoT discovery via UniFi LAN client observation".into(),
                "Optional Govee Open API support for friendly names and cloud-only fixtures".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Color, brightness, and power controls published via Sentinel's native HomeKit bridge".into(),
            ],
            vendor_app_dependencies: vec![
                "Enable 'LAN Control' once per device inside Govee Home app device settings for zero-cloud local control (or supply an optional Govee Developer API key).".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Local LAN API requires LAN Control toggled on in the Govee Home app (Wi-Fi models). Bluetooth-only Govee strips without Wi-Fi are not LAN-discoverable.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "bidirectional".into(),
                protocol: "UDP".into(),
                port: "4001 / 4002 / 4003".into(),
                multicast: true,
                target: "239.255.255.250 & Govee LAN/IoT Devices".into(),
                purpose: "Govee Local LAN discovery (4001/4002) and direct control/status (4003)".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let _cfg: GoveeConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(format!("Invalid Govee config: {e}")))?;
        Ok(())
    }

    fn observe_lan_clients(&self, clients: &[NormalizedLanClient]) {
        if let Ok(mut guard) = self.lan_clients.write() {
            *guard = clients.to_vec();
        }
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: GoveeConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let hints = self.lan_client_snapshot();
        let discovered = discover_govee_lights_with_http(&self.http, &cfg, &hints).await;

        {
            let mut cache = self.devices.write().await;
            for d in &discovered {
                cache.insert(
                    normalize_device_id(&d.device_id),
                    GoveeCachedDevice {
                        device_id: d.device_id.clone(),
                        sku: d.sku.clone(),
                        ip: d.ip.clone(),
                        name: d.name.clone(),
                        lan_control: d.lan_control,
                        last_on: d.on,
                        last_brightness: d.brightness.unwrap_or(100).clamp(1, 100) as u8,
                        last_r: d.r.unwrap_or(255),
                        last_g: d.g.unwrap_or(214),
                        last_b: d.b.unwrap_or(170),
                        last_kelvin: d.color_temp_k.unwrap_or(0).max(0) as u32,
                    },
                );
            }
        }

        let mut resources = Vec::with_capacity(discovered.len());
        for d in discovered {
            let dev_key = normalize_device_id(&d.device_id);
            let mut metadata: BTreeMap<String, Value> = BTreeMap::new();
            metadata.insert("protocol".into(), json!("govee"));
            metadata.insert("govee_device_id".into(), json!(d.device_id));
            metadata.insert("govee_sku".into(), json!(d.sku));
            metadata.insert("lan_control".into(), json!(d.lan_control));
            metadata.insert("cloud_connected".into(), json!(d.cloud_connected));
            if let Some(ref ip) = d.ip {
                metadata.insert("ip".into(), json!(ip));
            }
            if let Some(ref mac) = d.mac {
                metadata.insert("mac".into(), json!(mac));
            }
            if let Some(ref fw) = d.wifi_version {
                metadata.insert("wifi_version".into(), json!(fw));
            }
            if let Some(ref ble) = d.ble_version {
                metadata.insert("ble_version".into(), json!(ble));
            }
            if let Some(ip) = d.ip.as_deref()
                && let Some(cl) = hints.iter().find(|c| c.ip.as_deref() == Some(ip))
            {
                if let Some(ref ssid) = cl.ssid {
                    metadata.insert("wifi_ssid".into(), json!(ssid));
                }
                if let Some(ref vlan_name) = cl.vlan_name {
                    metadata.insert("wifi_network".into(), json!(vlan_name));
                }
                if let Some(vlan_id) = cl.vlan_id {
                    metadata.insert("wifi_vlan".into(), json!(vlan_id));
                }
            }

            resources.push(DiscoveredResource {
                external_id: format!("govee:{dev_key}"),
                name: d.name.clone(),
                kind: ResourceKind::Light,
                manufacturer: Some("Govee".into()),
                model: Some(d.sku.clone()),
                firmware_version: d.wifi_version.clone(),
                health: if d.lan_control || d.cloud_connected {
                    ResourceHealth::Healthy
                } else {
                    ResourceHealth::Unreachable
                },
                default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
                capabilities: vec![
                    Capability::new(CapabilityKind::Switchable).with_commands([
                        "switch.set_state",
                        "light.identify",
                        "light.set_label",
                        "light.set_room",
                    ]),
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                    Capability::new(CapabilityKind::ColorControl)
                        .with_commands(["light.set_color"]),
                    Capability::new(CapabilityKind::ColorTempControl)
                        .with_commands(["light.set_color_temp"]),
                ],
                state: build_light_state_json(&d),
                metadata,
            });
        }
        Ok(resources)
    }

    fn reconcile_discovery(
        &self,
        existing: &[Resource],
        _lan_clients: &[NormalizedLanClient],
        discovered: &mut Vec<DiscoveredResource>,
    ) -> Vec<String> {
        let existing_map: HashMap<&str, &Resource> = existing
            .iter()
            .map(|r| (r.external_id.as_str(), r))
            .collect();

        for item in discovered.iter_mut() {
            let Some(prev) = existing_map.get(item.external_id.as_str()).copied() else {
                continue;
            };
            // Preserve Sentinel-assigned custom name
            if let Some(custom_name) = prev
                .metadata
                .get("sentinel_custom_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                item.name = custom_name.to_string();
                item.metadata
                    .insert("sentinel_custom_name".into(), json!(custom_name));
            } else if !prev.name.trim().is_empty() && item.name.starts_with("Govee ") {
                item.name = prev.name.clone();
            }

            // Preserve Sentinel-assigned room (or explicit clear)
            let room_cleared = prev
                .metadata
                .get("sentinel_room_cleared")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if room_cleared {
                item.metadata
                    .insert("sentinel_room_cleared".into(), json!(true));
                item.metadata.insert("room_name".into(), json!(""));
                if let Some(obj) = item.state.as_object_mut() {
                    obj.insert("room_name".into(), json!(""));
                }
            } else if let Some(room) = prev
                .metadata
                .get("sentinel_room_name")
                .or_else(|| prev.metadata.get("room_name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                item.metadata
                    .insert("sentinel_room_name".into(), json!(room));
                item.metadata.insert("room_name".into(), json!(room));
                if let Some(obj) = item.state.as_object_mut() {
                    obj.insert("room_name".into(), json!(room));
                }
            }

            // Keep last known IP if LAN scan missed this cycle
            if !item.metadata.contains_key("ip")
                && let Some(prev_ip) = prev.metadata.get("ip").and_then(Value::as_str)
            {
                item.metadata.insert("ip".into(), json!(prev_ip));
            }
        }
        Vec::new()
    }

    async fn execute_command(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        resource_external_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg: GoveeConfig = serde_json::from_value(config.clone()).unwrap_or_default();

        // Room & label metadata updates succeed even if light is temporarily powered off at switch
        if command_name == "light.set_room" {
            let cleared = input
                .get("clear_room")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let room = if cleared {
                ""
            } else {
                input
                    .get("room_name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("")
            };
            return Ok(ProviderCommandResult {
                confirmed: true,
                output: json!({ "room_name": room }),
                state_patch: Some(json!({ "room_name": room })),
            });
        }
        if command_name == "light.set_label" {
            let name = input
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    IntegrationError::InvalidConfig(
                        "light.set_label requires a non-empty name".into(),
                    )
                })?;
            let dev_key = strip_external_prefix(resource_external_id);
            if let Some(entry) = self.devices.write().await.get_mut(&dev_key) {
                entry.name = name.to_string();
            }
            return Ok(ProviderCommandResult {
                confirmed: true,
                output: json!({ "name": name }),
                state_patch: None,
            });
        }

        let dev = self
            .resolve_device_entry(&cfg, resource_external_id)
            .await?;
        let dev_key = normalize_device_id(&dev.device_id);

        match command_name {
            "switch.set_state" => {
                let on = input.get("on").and_then(Value::as_bool).unwrap_or(true);
                self.send_lan_or_cloud_power(&cfg, &dev, on).await?;
                if let Some(entry) = self.devices.write().await.get_mut(&dev_key) {
                    entry.last_on = on;
                }
                Ok(ProviderCommandResult {
                    confirmed: true,
                    output: json!({ "on": on, "transport": if dev.ip.is_some() { "local_lan" } else { "open_api" } }),
                    state_patch: Some(json!({ "on": on, "reachable": true })),
                })
            }
            "light.set_brightness" => {
                let raw = input
                    .get("brightness")
                    .and_then(Value::as_f64)
                    .unwrap_or(100.0);
                let pct = raw.round().clamp(0.0, 100.0) as u8;
                if pct == 0 {
                    self.send_lan_or_cloud_power(&cfg, &dev, false).await?;
                    if let Some(entry) = self.devices.write().await.get_mut(&dev_key) {
                        entry.last_on = false;
                    }
                    Ok(ProviderCommandResult {
                        confirmed: true,
                        output: json!({ "on": false, "brightness": 0 }),
                        state_patch: Some(
                            json!({ "on": false, "brightness": 0, "reachable": true }),
                        ),
                    })
                } else {
                    self.send_lan_or_cloud_brightness(&cfg, &dev, pct).await?;
                    if let Some(entry) = self.devices.write().await.get_mut(&dev_key) {
                        entry.last_on = true;
                        entry.last_brightness = pct;
                    }
                    Ok(ProviderCommandResult {
                        confirmed: true,
                        output: json!({ "on": true, "brightness": pct }),
                        state_patch: Some(
                            json!({ "on": true, "brightness": pct, "reachable": true }),
                        ),
                    })
                }
            }
            "light.set_color" => {
                let (r, g, b, hue, sat) = if let (Some(r), Some(g), Some(b)) = (
                    input.get("r").and_then(Value::as_u64),
                    input.get("g").and_then(Value::as_u64),
                    input.get("b").and_then(Value::as_u64),
                ) {
                    let (ru, gu, bu) = (r.min(255) as u8, g.min(255) as u8, b.min(255) as u8);
                    let (h, s) = rgb_to_hsv(ru, gu, bu);
                    (ru, gu, bu, h, s)
                } else {
                    let hue = input.get("hue").and_then(Value::as_f64).unwrap_or(0.0);
                    let sat = input
                        .get("saturation")
                        .and_then(Value::as_f64)
                        .unwrap_or(100.0);
                    let (ru, gu, bu) = hsv_to_rgb(hue, sat);
                    (
                        ru,
                        gu,
                        bu,
                        hue.rem_euclid(360.0).round() as i64 % 360,
                        sat.clamp(0.0, 100.0).round() as i64,
                    )
                };
                self.send_lan_or_cloud_rgb(&cfg, &dev, r, g, b).await?;
                let mut brightness_patch = None;
                if let Some(bri) = input.get("brightness").and_then(Value::as_f64) {
                    let pct = bri.round().clamp(1.0, 100.0) as u8;
                    let _ = self.send_lan_or_cloud_brightness(&cfg, &dev, pct).await;
                    brightness_patch = Some(pct);
                }
                if let Some(entry) = self.devices.write().await.get_mut(&dev_key) {
                    entry.last_on = true;
                    entry.last_r = r;
                    entry.last_g = g;
                    entry.last_b = b;
                    entry.last_kelvin = 0;
                    if let Some(pct) = brightness_patch {
                        entry.last_brightness = pct;
                    }
                }
                let mut patch = json!({
                    "on": true,
                    "reachable": true,
                    "color_mode": "hs",
                    "hue": hue,
                    "saturation": sat,
                    "rgb": [r, g, b],
                });
                if let Some(pct) = brightness_patch {
                    patch["brightness"] = json!(pct);
                }
                Ok(ProviderCommandResult {
                    confirmed: true,
                    output: json!({ "rgb": [r, g, b], "hue": hue, "saturation": sat }),
                    state_patch: Some(patch),
                })
            }
            "light.set_color_temp" => {
                let kelvin = input
                    .get("color_temp_k")
                    .and_then(Value::as_f64)
                    .unwrap_or(2700.0)
                    .round()
                    .clamp(2000.0, 9000.0) as u32;
                self.send_lan_or_cloud_kelvin(&cfg, &dev, kelvin).await?;
                let mut brightness_patch = None;
                if let Some(bri) = input.get("brightness").and_then(Value::as_f64) {
                    let pct = bri.round().clamp(1.0, 100.0) as u8;
                    let _ = self.send_lan_or_cloud_brightness(&cfg, &dev, pct).await;
                    brightness_patch = Some(pct);
                }
                if let Some(entry) = self.devices.write().await.get_mut(&dev_key) {
                    entry.last_on = true;
                    entry.last_kelvin = kelvin;
                    if let Some(pct) = brightness_patch {
                        entry.last_brightness = pct;
                    }
                }
                let mut patch = json!({
                    "on": true,
                    "reachable": true,
                    "color_mode": "ct",
                    "color_temp_k": kelvin,
                });
                if let Some(pct) = brightness_patch {
                    patch["brightness"] = json!(pct);
                }
                Ok(ProviderCommandResult {
                    confirmed: true,
                    output: json!({ "color_temp_k": kelvin }),
                    state_patch: Some(patch),
                })
            }
            "light.identify" => {
                let was_on = dev.last_on;
                let prev_bri = dev.last_brightness.max(20);
                let _ = self.send_lan_or_cloud_power(&cfg, &dev, true).await;
                let _ = self.send_lan_or_cloud_brightness(&cfg, &dev, 100).await;
                tokio::time::sleep(Duration::from_millis(280)).await;
                let _ = self.send_lan_or_cloud_brightness(&cfg, &dev, 15).await;
                tokio::time::sleep(Duration::from_millis(280)).await;
                let _ = self
                    .send_lan_or_cloud_brightness(&cfg, &dev, prev_bri)
                    .await;
                if !was_on {
                    let _ = self.send_lan_or_cloud_power(&cfg, &dev, false).await;
                }
                Ok(ProviderCommandResult {
                    confirmed: true,
                    output: json!({ "identified": true }),
                    state_patch: Some(json!({ "reachable": true })),
                })
            }
            other => Err(IntegrationError::UnsupportedCommand(format!(
                "Unsupported Govee command `{other}`"
            ))),
        }
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: GoveeConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let interval_secs = cfg.poll_interval_secs.clamp(3, 120);
        let mut misses: HashMap<String, u8> = HashMap::new();
        let mut last_rescan = Instant::now();
        info!(interval_secs, "Starting Govee Local LAN status poller");

        loop {
            tokio::select! {
                () = cancel.cancelled() => break,
                () = tokio::time::sleep(Duration::from_secs(interval_secs)) => {}
            }

            if last_rescan.elapsed() >= Duration::from_secs(60) {
                last_rescan = Instant::now();
                let hints = self.lan_client_snapshot();
                let replies = scan_govee_lan(
                    &cfg.target_ips,
                    &cfg.scan_subnets,
                    &hints,
                    Duration::from_millis(900),
                )
                .await;
                let mut map = self.devices.write().await;
                for r in replies {
                    let key = normalize_device_id(&r.device_id);
                    if let Some(entry) = map.get_mut(&key) {
                        entry.ip = Some(r.ip);
                        entry.lan_control = true;
                    }
                }
            }

            let snapshot: Vec<(String, String)> = self
                .devices
                .read()
                .await
                .iter()
                .filter_map(|(k, d)| d.ip.as_ref().map(|ip| (k.clone(), ip.clone())))
                .collect();
            if snapshot.is_empty() {
                continue;
            }
            let ips: Vec<String> = snapshot.iter().map(|(_, ip)| ip.clone()).collect();
            let statuses = query_lan_statuses(&ips, Duration::from_millis(950)).await;

            for (dev_key, ip) in snapshot {
                let ext_id = format!("govee:{dev_key}");
                if let Some(st) = statuses.get(&ip) {
                    misses.insert(dev_key.clone(), 0);
                    if let Some(entry) = self.devices.write().await.get_mut(&dev_key) {
                        entry.last_on = st.on;
                        entry.last_brightness = st.brightness;
                        entry.last_r = st.r;
                        entry.last_g = st.g;
                        entry.last_b = st.b;
                        entry.last_kelvin = st.color_temp_k;
                    }
                    let mut patch = json!({
                        "on": st.on,
                        "reachable": true,
                        "brightness": st.brightness,
                        "ip": ip,
                        "lan_control": true,
                    });
                    if st.color_temp_k > 0 {
                        patch["color_mode"] = json!("ct");
                        patch["color_temp_k"] = json!(st.color_temp_k);
                    } else {
                        let (h, s) = rgb_to_hsv(st.r, st.g, st.b);
                        patch["color_mode"] = json!("hs");
                        patch["hue"] = json!(h);
                        patch["saturation"] = json!(s);
                        patch["rgb"] = json!([st.r, st.g, st.b]);
                    }
                    let _ = tx
                        .send(ProviderEvent {
                            external_resource_id: Some(ext_id),
                            event_type: "light.updated".into(),
                            state_patch: Some(patch),
                            health: Some(ResourceHealth::Healthy),
                            payload: json!({
                                "on": st.on,
                                "brightness": st.brightness,
                                "ip": ip,
                            }),
                        })
                        .await;
                } else {
                    let count = misses.entry(dev_key.clone()).or_insert(0);
                    *count = count.saturating_add(1);
                    if *count == 4 {
                        let _ = tx
                            .send(ProviderEvent {
                                external_resource_id: Some(ext_id),
                                event_type: "light.unreachable".into(),
                                state_patch: Some(json!({ "reachable": false })),
                                health: Some(ResourceHealth::Unreachable),
                                payload: json!({
                                    "reason": "Govee light did not reply to 4 LAN status polls",
                                    "ip": ip,
                                }),
                            })
                            .await;
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_govee_lan_json_payloads() {
        let turn_on: Value = match serde_json::from_slice(&govee_lan_turn_payload(true)) {
            Ok(v) => v,
            Err(e) => panic!("invalid turn json: {e}"),
        };
        assert_eq!(turn_on["msg"]["cmd"], "turn");
        assert_eq!(turn_on["msg"]["data"]["value"], 1);

        let bri: Value = match serde_json::from_slice(&govee_lan_brightness_payload(75)) {
            Ok(v) => v,
            Err(e) => panic!("invalid brightness json: {e}"),
        };
        assert_eq!(bri["msg"]["cmd"], "brightness");
        assert_eq!(bri["msg"]["data"]["value"], 75);

        let rgb: Value = match serde_json::from_slice(&govee_lan_color_rgb_payload(220, 38, 38)) {
            Ok(v) => v,
            Err(e) => panic!("invalid color json: {e}"),
        };
        assert_eq!(rgb["msg"]["cmd"], "colorwc");
        assert_eq!(rgb["msg"]["data"]["color"]["r"], 220);
        assert_eq!(rgb["msg"]["data"]["colorTemInKelvin"], 0);

        let ct: Value = match serde_json::from_slice(&govee_lan_color_temp_payload(2700)) {
            Ok(v) => v,
            Err(e) => panic!("invalid kelvin json: {e}"),
        };
        assert_eq!(ct["msg"]["cmd"], "colorwc");
        assert_eq!(ct["msg"]["data"]["colorTemInKelvin"], 2700);
    }

    #[test]
    fn parses_govee_scan_and_status_replies() {
        let scan_bytes = br#"{"msg":{"cmd":"scan","data":{"ip":"192.168.1.88","device":"1F:80:C5:32:32:36:72:4E","sku":"H6076","bleVersionSoft":"1.02","wifiVersionSoft":"1.05"}}}"#;
        let Some(scan) =
            parse_govee_scan_response(scan_bytes, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 88)))
        else {
            panic!("expected valid scan reply");
        };
        assert_eq!(scan.ip, "192.168.1.88");
        assert_eq!(scan.sku, "H6076");
        assert_eq!(scan.device_id, "1F:80:C5:32:32:36:72:4E");

        let status_bytes = br#"{"msg":{"cmd":"devStatus","data":{"onOff":1,"brightness":64,"color":{"r":22,"g":163,"b":74},"colorTemInKelvin":0}}}"#;
        let Some(status) = parse_govee_status_response(status_bytes) else {
            panic!("expected valid status reply");
        };
        assert!(status.on);
        assert_eq!(status.brightness, 64);
        assert_eq!((status.r, status.g, status.b), (22, 163, 74));
        assert_eq!(status.color_temp_k, 0);
    }

    #[test]
    fn hsv_rgb_roundtrip_accuracy() {
        let (r, g, b) = hsv_to_rgb(120.0, 100.0);
        assert_eq!((r, g, b), (0, 255, 0));
        let (h, s) = rgb_to_hsv(r, g, b);
        assert_eq!((h, s), (120, 100));

        let (r2, g2, b2) = hsv_to_rgb(0.0, 100.0);
        assert_eq!((r2, g2, b2), (255, 0, 0));
    }

    #[test]
    fn synthesizes_cross_vlan_govee_from_dev_status_and_unifi_hint() {
        let hint = NormalizedLanClient {
            mac: "a4:c1:38:11:22:33".into(),
            ip: Some("192.168.20.44".into()),
            hostname: Some("ihoment_H6076_4A2B".into()),
            vendor: Some("Espressif Inc.".into()),
            ssid: Some("IoT".into()),
            vlan_name: Some("IoT".into()),
            vlan_id: Some(20),
            rssi_dbm: Some(-52),
            wired: false,
            ap_or_switch_id: None,
            last_seen: chrono::Utc::now(),
            source_provider: "unifi_network".into(),
        };
        let reply = synthesize_reply_from_dev_status("192.168.20.44", std::slice::from_ref(&hint));
        assert_eq!(reply.ip, "192.168.20.44");
        assert_eq!(reply.device_id, "A4:C1:38:11:22:33");
        assert_eq!(reply.sku, "H6076");
        assert_eq!(
            friendly_name_from_hint_or_ip(&reply.ip, &reply.sku, Some(&hint)),
            "Govee Floor Lamp (H6076)"
        );
    }
}
