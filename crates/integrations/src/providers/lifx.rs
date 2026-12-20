//! First-class native LIFX Wi-Fi Local LAN provider (UDP port 56700, 100% local, zero cloud).
//!
//! Supports:
//! - Automatic LAN broadcast + cross-VLAN unicast / subnet discovery (`GetService`)
//! - Native LIFX bulb state (`GetColor` / `LightState`), firmware, and model detection
//! - On-bulb naming (`SetLabel`) and decentralized on-bulb Room grouping (`GetGroup` / `SetGroup`)
//! - Full RGB + tunable white (1500K–9000K) with smooth hardware transitions
//! - Native Room (`ResourceKind::LightGroup`) aggregation & built-in multi-color scenes
//! - Matter QR (`MT:...`) Base38 payload & manual setup code parsing

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, NormalizedLanClient,
    Resource, ResourceHealth, ResourceKind, SetupFlowDescriptor,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

pub const LIFX_PORT: u16 = 56700;
const LIFX_HEADER_LEN: usize = 36;

// Official LIFX LAN Protocol v2 message types
const MSG_GET_SERVICE: u16 = 2;
const MSG_STATE_SERVICE: u16 = 3;
const MSG_GET_HOST_FIRMWARE: u16 = 14;
const MSG_STATE_HOST_FIRMWARE: u16 = 15;
const MSG_SET_LABEL: u16 = 24;
const MSG_GET_VERSION: u16 = 32;
const MSG_STATE_VERSION: u16 = 33;
const MSG_ACKNOWLEDGEMENT: u16 = 45;
const MSG_GET_GROUP: u16 = 51;
const MSG_SET_GROUP: u16 = 52;
const MSG_STATE_GROUP: u16 = 53;
const MSG_GET_COLOR: u16 = 101;
const MSG_SET_COLOR: u16 = 102;
const MSG_SET_WAVEFORM: u16 = 103;
const MSG_LIGHT_STATE: u16 = 107;
const MSG_SET_LIGHT_POWER: u16 = 117;
/// LIFX SoftAP Wi-Fi onboarding packet (`SetAccessPoint`) sent to `172.16.0.1:56700`.
const MSG_SET_ACCESS_POINT: u16 = 305;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LifxConfig {
    /// Broadcast destinations (defaults to 255.255.255.255).
    pub broadcast_addrs: Vec<String>,
    /// Explicit bulb IPs (great for cross-VLAN IoT networks where UDP broadcast doesn't cross).
    pub target_ips: Vec<String>,
    /// Optional /24 CIDRs (e.g. "192.168.20.0/24") for fast cross-VLAN UDP discovery sweeps.
    pub scan_subnets: Vec<String>,
    /// Optional saved Matter QR setup codes keyed by LIFX bulb serial (`d073d5...`).
    pub bulb_matter_codes: BTreeMap<String, String>,
    /// Preferred target Wi-Fi SSID for LIFX onboarding / IoT moves.
    pub default_wifi_ssid: Option<String>,
    /// Saved Wi-Fi passphrases keyed by SSID (stored encrypted inside integration config).
    pub saved_wifi_passwords: BTreeMap<String, String>,
    /// Default transition duration in milliseconds (default 220ms).
    pub transition_ms: Option<u32>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredLifxBulb {
    pub serial: String,
    pub ip: String,
    pub port: u16,
    pub label: String,
    pub group_id: String,
    pub group_label: String,
    pub on: bool,
    pub brightness: i64,
    pub hue_deg: f64,
    pub saturation_pct: f64,
    pub kelvin: i64,
    pub product_id: Option<u32>,
    pub model: String,
    pub firmware_version: Option<String>,
    pub supports_color: bool,
    /// True only when the bulb actually replied to `GetColor` (prevents fallback `"LIFX XXXX"` from overwriting real names).
    #[serde(default = "default_true")]
    pub label_confirmed: bool,
    /// True only when the bulb actually replied to `GetColor` (prevents fallback `on=false, 3500K` from flickering real light state).
    #[serde(default = "default_true")]
    pub state_confirmed: bool,
    /// True only when the bulb actually replied to `GetGroup` (prevents timeout from dropping a bulb out of its room).
    #[serde(default = "default_true")]
    pub group_confirmed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedMatterQr {
    pub raw: String,
    pub kind: String,
    pub valid: bool,
    pub vendor_id: Option<u16>,
    pub vendor_name: Option<String>,
    pub product_id: Option<u16>,
    pub discriminator: Option<u16>,
    pub passcode: Option<u32>,
    pub formatted_manual_code: Option<String>,
    pub notes: String,
}

#[derive(Debug, Clone)]
struct LifxBulbEndpoint {
    serial: String,
    target: [u8; 8],
    addr: SocketAddr,
    hue: u16,
    sat: u16,
    bri: u16,
    kelvin: u16,
    power: u16,
    label: String,
    group_id: String,
    group_label: String,
}

type LifxBulbCache = Arc<Mutex<HashMap<String, LifxBulbEndpoint>>>;
type LifxRecentCommands = Arc<Mutex<HashMap<String, (Instant, bool)>>>;
type LifxRecentIdentity =
    Arc<Mutex<HashMap<String, (Instant, Option<String>, Option<(String, String)>)>>>;

#[derive(Debug, Default, Clone)]
pub struct LifxProvider {
    /// Maps `light:<serial>` -> live endpoint & last known HSBK so commands fire in <5ms
    /// without re-running full discovery on every tap.
    bulbs: LifxBulbCache,
    /// Maps `group:<group_id>` -> member `light:<serial>` list.
    group_members: Arc<Mutex<HashMap<String, Vec<String>>>>,
    /// Short guard so a 3s poll tick in flight doesn't briefly revert a command just sent.
    recent_commands: LifxRecentCommands,
    /// Short guard (20s) after `light.set_label` / `light.set_room` so bulb flash-write delay
    /// or Matter-firmware caching never reverts a freshly saved name or room on immediate resync.
    recent_identity: LifxRecentIdentity,
    /// Live normalized 12-hex MAC -> IPv4 map fed from the Main Bus LAN client registry.
    lan_ip_by_mac: Arc<Mutex<HashMap<String, Ipv4Addr>>>,
    /// Targeted cross-VLAN/IoT & LIFX-OUI candidate IPv4 addresses fed from the Main Bus.
    candidate_lan_ips: Arc<Mutex<Vec<Ipv4Addr>>>,
}

impl LifxProvider {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn live_ip_for_serial(&self, serial: &str) -> Option<Ipv4Addr> {
        let norm: String = serial
            .chars()
            .filter(char::is_ascii_hexdigit)
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if norm.len() != 12 {
            return None;
        }
        self.lan_ip_by_mac
            .lock()
            .ok()
            .and_then(|map| map.get(&norm).copied())
    }

    fn live_extra_ips(&self) -> Vec<String> {
        let mut seen: HashSet<Ipv4Addr> = HashSet::new();
        let mut out: Vec<String> = Vec::new();

        if let (Ok(bulbs), Ok(by_mac)) = (self.bulbs.lock(), self.lan_ip_by_mac.lock()) {
            for ep in bulbs.values() {
                if let Some(&ip) = by_mac.get(&ep.serial)
                    && seen.insert(ip)
                {
                    out.push(ip.to_string());
                }
                if let SocketAddr::V4(v4) = ep.addr
                    && seen.insert(*v4.ip())
                {
                    out.push(v4.ip().to_string());
                }
            }
        }
        if let Ok(candidates) = self.candidate_lan_ips.lock() {
            for &ip in candidates.iter() {
                if seen.insert(ip) {
                    out.push(ip.to_string());
                }
            }
        }
        out
    }

    fn record_recent_identity(
        &self,
        external_id: &str,
        label: Option<String>,
        group: Option<(String, String)>,
    ) {
        if let Ok(mut guard) = self.recent_identity.lock() {
            let now = Instant::now();
            guard.retain(|_, (ts, _, _)| now.duration_since(*ts) < Duration::from_secs(20));
            let entry = guard
                .entry(external_id.to_string())
                .or_insert_with(|| (now, None, None));
            entry.0 = now;
            if let Some(l) = label {
                entry.1 = Some(l);
            }
            if let Some(g) = group {
                entry.2 = Some(g);
            }
        }
    }

    fn recent_identity_for(&self, external_id: &str) -> (Option<String>, Option<(String, String)>) {
        if let Ok(guard) = self.recent_identity.lock()
            && let Some((ts, label, group)) = guard.get(external_id)
            && ts.elapsed() < Duration::from_secs(20)
        {
            return (label.clone(), group.clone());
        }
        (None, None)
    }

    fn record_recent_command(&self, external_id: &str, on: bool) {
        if let Ok(mut guard) = self.recent_commands.lock() {
            let now = Instant::now();
            guard.retain(|_, (ts, _)| now.duration_since(*ts) < Duration::from_secs(10));
            guard.insert(external_id.to_string(), (now, on));
        }
    }

    fn was_recently_commanded(&self, external_id: &str, window: Duration) -> bool {
        if let Ok(guard) = self.recent_commands.lock()
            && let Some((ts, _)) = guard.get(external_id)
        {
            return ts.elapsed() < window;
        }
        false
    }

    fn cache_bulb(&self, ep: LifxBulbEndpoint) {
        let ext = format!("light:{}", ep.serial);
        if let Ok(mut map) = self.bulbs.lock() {
            map.insert(ext, ep);
        }
    }

    fn update_group_membership(&self, group_ext: &str, members: &[String]) {
        if let Ok(mut gm) = self.group_members.lock() {
            gm.insert(group_ext.to_string(), members.to_vec());
        }
    }
}

// ── LIFX Binary Packet Codec ────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
fn build_lifx_packet(
    pkt_type: u16,
    tagged: bool,
    target: [u8; 8],
    source: u32,
    seq: u8,
    ack_required: bool,
    res_required: bool,
    payload: &[u8],
) -> Vec<u8> {
    let size = (LIFX_HEADER_LEN + payload.len()) as u16;
    let mut flags: u16 = 1024 | (1 << 12); // protocol=1024, addressable=1
    if tagged {
        flags |= 1 << 13;
    }
    let mut out = Vec::with_capacity(size as usize);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&flags.to_le_bytes());
    out.extend_from_slice(&source.to_le_bytes());
    out.extend_from_slice(&target);
    out.extend_from_slice(&[0u8; 6]);
    let ack_res = u8::from(res_required) | (u8::from(ack_required) << 1);
    out.push(ack_res);
    out.push(seq);
    out.extend_from_slice(&0u64.to_le_bytes());
    out.extend_from_slice(&pkt_type.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(payload);
    out
}

#[derive(Debug, Clone)]
struct LifxFrame {
    target: [u8; 8],
    pkt_type: u16,
    payload: Vec<u8>,
}

fn parse_lifx_packet(buf: &[u8]) -> Option<LifxFrame> {
    if buf.len() < LIFX_HEADER_LEN {
        return None;
    }
    let declared_size = u16::from_le_bytes([buf[0], buf[1]]) as usize;
    if declared_size < LIFX_HEADER_LEN || declared_size > buf.len() {
        return None;
    }
    let mut target = [0u8; 8];
    target.copy_from_slice(&buf[8..16]);
    let pkt_type = u16::from_le_bytes([buf[32], buf[33]]);
    let payload = buf[LIFX_HEADER_LEN..declared_size].to_vec();
    Some(LifxFrame {
        target,
        pkt_type,
        payload,
    })
}

fn target_to_serial(target: &[u8; 8]) -> String {
    format!(
        "{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        target[0], target[1], target[2], target[3], target[4], target[5]
    )
}

fn serial_to_target(serial: &str) -> Option<[u8; 8]> {
    let clean: String = serial
        .chars()
        .filter(char::is_ascii_hexdigit)
        .collect::<String>()
        .to_ascii_lowercase();
    if clean.len() != 12 {
        return None;
    }
    let mut out = [0u8; 8];
    for i in 0..6 {
        out[i] = u8::from_str_radix(&clean[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

fn decode_cstr32(slice: &[u8]) -> String {
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    String::from_utf8_lossy(&slice[..end]).trim().to_string()
}

fn encode_cstr32(s: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    let bytes = s.trim().as_bytes();
    let len = bytes.len().min(32);
    out[..len].copy_from_slice(&bytes[..len]);
    out
}

fn bytes16_to_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(32);
    for b in bytes.iter().take(16) {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn room_name_to_group_bytes(name: &str) -> [u8; 16] {
    // Deterministic 16-byte group UUID derived from normalized room name so multiple bulbs
    // assigned to "Master" share the exact same LIFX group UUID on-hardware.
    let norm = name.trim().to_ascii_lowercase();
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h2: u64 = 0x8422_2325_cbf2_9ce4;
    for &b in b"sentinel-lifx-room:".iter().chain(norm.as_bytes()) {
        h1 ^= u64::from(b);
        h1 = h1.wrapping_mul(0x0100_0000_01b3);
        h2 ^= u64::from(b).wrapping_mul(31);
        h2 = h2.wrapping_mul(0x0100_0000_01b3).rotate_left(7);
    }
    let mut out = [0u8; 16];
    out[0..8].copy_from_slice(&h1.to_be_bytes());
    out[8..16].copy_from_slice(&h2.to_be_bytes());
    // Set RFC 4122 version/variant bits for a valid UUID representation
    out[6] = (out[6] & 0x0f) | 0x50;
    out[8] = (out[8] & 0x3f) | 0x80;
    out
}

/// Deterministic 32-hex LIFX room group ID matching `room_name_to_group_bytes`.
#[must_use]
pub fn lifx_room_group_id_hex(room_name: &str) -> String {
    let trimmed = room_name.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        bytes16_to_hex(&room_name_to_group_bytes(trimmed))
    }
}

fn lifx_product_info(product_id: u32) -> (&'static str, bool) {
    match product_id {
        22 | 27 | 43 | 49 | 52 | 55 | 62 | 90 | 91 | 92 | 93 | 94 | 109 | 110 | 115 | 116 | 123
        | 124 | 125 | 126 | 127 | 128 | 137 | 138 | 161 | 162 | 163 | 164 | 165 | 166 | 167
        | 168 => ("LIFX Color A19", true),
        28 | 29 | 44 | 45 | 46 | 57 | 59 | 60 | 61 | 63 | 64 | 65 | 66 | 68 | 97 | 98 | 111
        | 112 | 117 | 118 | 121 | 122 | 141 | 142 | 143 | 144 => ("LIFX Color", true),
        31 | 32 | 38 | 96 | 113 | 114 | 129 | 130 | 131 | 132 => ("LIFX Lightstrip / Beam", true),
        50 | 51 | 60_000 => ("LIFX White", false),
        _ => ("LIFX Wi-Fi Bulb", true),
    }
}

fn hsv_to_cie_xy(hue_deg: f64, sat_pct: f64) -> (f64, f64) {
    let h = (hue_deg.rem_euclid(360.0)) / 60.0;
    let s = (sat_pct / 100.0).clamp(0.0, 1.0);
    let c = s;
    let x_c = c * (1.0 - (h % 2.0 - 1.0).abs());
    let m = 1.0 - c;
    let (r1, g1, b1) = match h as u32 {
        0 => (c, x_c, 0.0),
        1 => (x_c, c, 0.0),
        2 => (0.0, c, x_c),
        3 => (0.0, x_c, c),
        4 => (x_c, 0.0, c),
        _ => (c, 0.0, x_c),
    };
    let gamma = |v: f64| {
        if v > 0.04045 {
            ((v + 0.055) / 1.055).powf(2.4)
        } else {
            v / 12.92
        }
    };
    let r = gamma(r1 + m);
    let g = gamma(g1 + m);
    let b = gamma(b1 + m);
    let big_x = r * 0.664511 + g * 0.154324 + b * 0.162028;
    let big_y = r * 0.283881 + g * 0.668433 + b * 0.047685;
    let big_z = r * 0.000088 + g * 0.072310 + b * 0.986039;
    let sum = big_x + big_y + big_z;
    if sum <= 1e-6 {
        (0.3127, 0.3290)
    } else {
        (
            ((big_x / sum) * 10000.0).round() / 10000.0,
            ((big_y / sum) * 10000.0).round() / 10000.0,
        )
    }
}

fn builtin_lifx_scenes() -> Vec<Value> {
    vec![
        json!({ "id": "lifx:warm_glow", "name": "Warm Glow", "colors": ["#ffbe73", "#ffd987", "#fff0d6"] }),
        json!({ "id": "lifx:cozy_night", "name": "Cozy Night", "colors": ["#ff9b42", "#ff7c36", "#d96b27"] }),
        json!({ "id": "lifx:energize", "name": "Energize", "colors": ["#dceeff", "#fff6e5", "#b8dcff"] }),
        json!({ "id": "lifx:focus", "name": "Focus", "colors": ["#fff3dc", "#ffe7ba", "#e5f0ff"] }),
        json!({ "id": "lifx:sunset", "name": "Sunset", "colors": ["#fb4934", "#fe8019", "#fabd2f"] }),
        json!({ "id": "lifx:ocean", "name": "Ocean", "colors": ["#38bdf8", "#0ea5e9", "#0284c7"] }),
        json!({ "id": "lifx:eagles", "name": "Eagles", "colors": ["#008060", "#00a878", "#a1ff52"] }),
        json!({ "id": "lifx:movie", "name": "Movie", "colors": ["#6d28d9", "#4f46e5", "#312e81"] }),
    ]
}

fn scene_hsbk(scene_id: &str) -> Option<(u16, u16, u16, u16)> {
    // Returns (hue_u16, sat_u16, bri_u16, kelvin)
    let pct = |p: f64| ((p / 100.0).clamp(0.0, 1.0) * 65535.0).round() as u16;
    let deg = |d: f64| ((d.rem_euclid(360.0) / 360.0) * 65535.0).round() as u16;
    match scene_id {
        "lifx:warm_glow" => Some((0, 0, pct(75.0), 2700)),
        "lifx:cozy_night" => Some((0, 0, pct(22.0), 2200)),
        "lifx:energize" => Some((0, 0, pct(100.0), 5600)),
        "lifx:focus" => Some((0, 0, pct(90.0), 4200)),
        "lifx:sunset" => Some((deg(20.0), pct(88.0), pct(68.0), 3000)),
        "lifx:ocean" => Some((deg(205.0), pct(86.0), pct(75.0), 3500)),
        "lifx:eagles" => Some((deg(162.0), pct(94.0), pct(85.0), 3500)),
        "lifx:movie" => Some((deg(258.0), pct(80.0), pct(18.0), 2700)),
        _ => None,
    }
}

#[allow(clippy::too_many_arguments)]
fn build_light_state_json(
    on: bool,
    hue_u16: u16,
    sat_u16: u16,
    bri_u16: u16,
    kelvin: u16,
    reachable: bool,
    room_name: &str,
    ip: &str,
) -> Value {
    let hue_deg = ((hue_u16 as f64 / 65535.0) * 360.0).round();
    let sat_pct = ((sat_u16 as f64 / 65535.0) * 100.0).round();
    let bri_pct = ((bri_u16 as f64 / 65535.0) * 100.0).round() as i64;
    let kelvin_clamped = i64::from(kelvin.clamp(1500, 9000));
    let mut map = serde_json::Map::new();
    map.insert("on".into(), json!(on));
    map.insert("brightness".into(), json!(bri_pct));
    map.insert("reachable".into(), json!(reachable));
    map.insert("color_temp_k".into(), json!(kelvin_clamped));
    map.insert("hue".into(), json!(hue_deg));
    map.insert("saturation".into(), json!(sat_pct));
    map.insert("room_name".into(), json!(room_name));
    map.insert("ip".into(), json!(ip));
    if sat_pct > 5.0 {
        let (x, y) = hsv_to_cie_xy(hue_deg, sat_pct);
        map.insert("color_mode".into(), json!("xy"));
        map.insert("xy".into(), json!({ "x": x, "y": y }));
    } else {
        map.insert("color_mode".into(), json!("ct"));
    }
    Value::Object(map)
}

fn expand_subnet_ips(cidr: &str) -> Vec<Ipv4Addr> {
    let clean = cidr.trim();
    if let Some((ip_str, prefix_str)) = clean.split_once('/')
        && let (Ok(base), Ok(prefix)) = (ip_str.parse::<Ipv4Addr>(), prefix_str.parse::<u8>())
        && prefix == 24
    {
        let octs = base.octets();
        return (1u8..=254u8)
            .map(|host| Ipv4Addr::new(octs[0], octs[1], octs[2], host))
            .collect();
    }
    if let Ok(ip) = clean.parse::<Ipv4Addr>() {
        return vec![ip];
    }
    Vec::new()
}

/// Discovers LIFX bulbs on the local LAN (via UDP broadcast + optional cross-VLAN IPs/subnets)
/// and queries each bulb's color, label, room group, version, and firmware.
pub async fn discover_lifx_bulbs(
    cfg: &LifxConfig,
    extra_ips: &[String],
    timeout_ms: u64,
) -> IntegrationResult<Vec<DiscoveredLifxBulb>> {
    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("UDP bind failed: {e}")))?;
    let _ = socket.set_broadcast(true);

    let source: u32 = 0x5345_4e54; // "SENT"
    let get_service = build_lifx_packet(MSG_GET_SERVICE, true, [0; 8], source, 1, false, true, &[]);

    // 1. Broadcast on local subnet(s)
    let mut bcast_targets: Vec<String> = if cfg.broadcast_addrs.is_empty() {
        vec!["255.255.255.255".into()]
    } else {
        cfg.broadcast_addrs.clone()
    };
    if !bcast_targets.iter().any(|b| b == "255.255.255.255") {
        bcast_targets.push("255.255.255.255".into());
    }
    for b in &bcast_targets {
        if let Ok(ip) = b.trim().parse::<Ipv4Addr>() {
            let dest = SocketAddr::V4(SocketAddrV4::new(ip, LIFX_PORT));
            let _ = socket.send_to(&get_service, dest).await;
        }
    }

    // 2. Unicast probes: send priority IPs (explicit target_ips + live UniFi LAN/IoT IPs) FIRST,
    //    then pace any broad /24 scan_subnets so ARP/AP queues never drop packets.
    let mut priority_ips: HashSet<Ipv4Addr> = HashSet::new();
    for raw in cfg.target_ips.iter().chain(extra_ips.iter()) {
        if let Ok(ip) = raw.trim().parse::<Ipv4Addr>() {
            priority_ips.insert(ip);
        }
    }
    for ip in &priority_ips {
        let dest = SocketAddr::V4(SocketAddrV4::new(*ip, LIFX_PORT));
        let _ = socket.send_to(&get_service, dest).await;
    }

    let mut subnet_ips: Vec<Ipv4Addr> = Vec::new();
    let mut seen_subnet: HashSet<Ipv4Addr> = priority_ips.clone();
    for sub in &cfg.scan_subnets {
        for ip in expand_subnet_ips(sub) {
            if seen_subnet.insert(ip) {
                subnet_ips.push(ip);
            }
        }
    }
    for chunk in subnet_ips.chunks(32) {
        for ip in chunk {
            let dest = SocketAddr::V4(SocketAddrV4::new(*ip, LIFX_PORT));
            let _ = socket.send_to(&get_service, dest).await;
        }
        if subnet_ips.len() > 32 {
            tokio::time::sleep(Duration::from_millis(6)).await;
        }
    }

    // Send a second broadcast + priority unicast pass 150ms later so sleepy Wi-Fi / Matter 4.x
    // bulbs on both LAN and cross-VLAN IoT networks get a guaranteed second probe.
    tokio::time::sleep(Duration::from_millis(150)).await;
    for b in &bcast_targets {
        if let Ok(ip) = b.trim().parse::<Ipv4Addr>() {
            let dest = SocketAddr::V4(SocketAddrV4::new(ip, LIFX_PORT));
            let _ = socket.send_to(&get_service, dest).await;
        }
    }
    for ip in &priority_ips {
        let dest = SocketAddr::V4(SocketAddrV4::new(*ip, LIFX_PORT));
        let _ = socket.send_to(&get_service, dest).await;
    }

    // Collect responding bulbs
    let mut found: HashMap<String, ([u8; 8], SocketAddr)> = HashMap::new();
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(400, 4000));
    let mut rx_buf = [0u8; 512];
    while Instant::now() < deadline {
        let rem = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(rem, socket.recv_from(&mut rx_buf)).await {
            Ok(Ok((n, src))) => {
                if let Some(frame) = parse_lifx_packet(&rx_buf[..n])
                    && frame.pkt_type == MSG_STATE_SERVICE
                    && frame.payload.len() >= 5
                {
                    let service = frame.payload[0];
                    let port = u32::from_le_bytes([
                        frame.payload[1],
                        frame.payload[2],
                        frame.payload[3],
                        frame.payload[4],
                    ]);
                    if service == 1 && port > 0 && port <= 65535 {
                        let serial = target_to_serial(&frame.target);
                        let addr = SocketAddr::new(src.ip(), port as u16);
                        found.insert(serial, (frame.target, addr));
                    }
                }
            }
            _ => break,
        }
    }

    // Query ALL discovered bulbs' Color, Group, Version, and HostFirmware in parallel
    // so Wi-Fi replies for one bulb are never discarded while waiting on another bulb.
    struct BulbQueryAcc {
        target: [u8; 8],
        addr: SocketAddr,
        hue: u16,
        sat: u16,
        bri: u16,
        kelvin: u16,
        power: u16,
        label: String,
        group_id: String,
        group_label: String,
        product_id: Option<u32>,
        firmware_version: Option<String>,
        got_color: bool,
        got_group: bool,
        got_ver: bool,
        got_fw: bool,
    }

    let mut accs: HashMap<String, BulbQueryAcc> = HashMap::with_capacity(found.len());
    for (serial, (target, addr)) in found {
        let fallback_label = format!("LIFX {}", &serial[serial.len().saturating_sub(4)..]);
        accs.insert(
            serial,
            BulbQueryAcc {
                target,
                addr,
                hue: 0,
                sat: 0,
                bri: 65535,
                kelvin: 3500,
                power: 0,
                label: fallback_label,
                group_id: String::new(),
                group_label: String::new(),
                product_id: None,
                firmware_version: None,
                got_color: false,
                got_group: false,
                got_ver: false,
                got_fw: false,
            },
        );
    }

    if !accs.is_empty() {
        for attempt in 0..3u8 {
            let mut any_pending = false;
            for acc in accs.values() {
                if !acc.got_color {
                    any_pending = true;
                    let pkt = build_lifx_packet(
                        MSG_GET_COLOR,
                        false,
                        acc.target,
                        source,
                        2u8.wrapping_add(attempt * 4),
                        false,
                        true,
                        &[],
                    );
                    let _ = socket.send_to(&pkt, acc.addr).await;
                }
                if !acc.got_group {
                    any_pending = true;
                    let pkt = build_lifx_packet(
                        MSG_GET_GROUP,
                        false,
                        acc.target,
                        source,
                        3u8.wrapping_add(attempt * 4),
                        false,
                        true,
                        &[],
                    );
                    let _ = socket.send_to(&pkt, acc.addr).await;
                }
                if !acc.got_ver {
                    any_pending = true;
                    let pkt = build_lifx_packet(
                        MSG_GET_VERSION,
                        false,
                        acc.target,
                        source,
                        4u8.wrapping_add(attempt * 4),
                        false,
                        true,
                        &[],
                    );
                    let _ = socket.send_to(&pkt, acc.addr).await;
                }
                if !acc.got_fw {
                    any_pending = true;
                    let pkt = build_lifx_packet(
                        MSG_GET_HOST_FIRMWARE,
                        false,
                        acc.target,
                        source,
                        5u8.wrapping_add(attempt * 4),
                        false,
                        true,
                        &[],
                    );
                    let _ = socket.send_to(&pkt, acc.addr).await;
                }
            }
            if !any_pending {
                break;
            }
            let q_deadline = Instant::now() + Duration::from_millis(340);
            while Instant::now() < q_deadline {
                if accs
                    .values()
                    .all(|a| a.got_color && a.got_group && a.got_ver && a.got_fw)
                {
                    break;
                }
                let rem = q_deadline.saturating_duration_since(Instant::now());
                match tokio::time::timeout(rem, socket.recv_from(&mut rx_buf)).await {
                    Ok(Ok((n, _))) => {
                        let Some(frame) = parse_lifx_packet(&rx_buf[..n]) else {
                            continue;
                        };
                        let pkt_serial = target_to_serial(&frame.target);
                        let Some(acc) = accs.get_mut(&pkt_serial) else {
                            continue;
                        };
                        match frame.pkt_type {
                            MSG_LIGHT_STATE if frame.payload.len() >= 44 => {
                                acc.hue = u16::from_le_bytes([frame.payload[0], frame.payload[1]]);
                                acc.sat = u16::from_le_bytes([frame.payload[2], frame.payload[3]]);
                                acc.bri = u16::from_le_bytes([frame.payload[4], frame.payload[5]]);
                                acc.kelvin =
                                    u16::from_le_bytes([frame.payload[6], frame.payload[7]]);
                                acc.power =
                                    u16::from_le_bytes([frame.payload[10], frame.payload[11]]);
                                let decoded = decode_cstr32(&frame.payload[12..44]);
                                if !decoded.is_empty() {
                                    acc.label = decoded;
                                }
                                acc.got_color = true;
                            }
                            MSG_STATE_GROUP if frame.payload.len() >= 48 => {
                                acc.group_id = bytes16_to_hex(&frame.payload[0..16]);
                                acc.group_label = decode_cstr32(&frame.payload[16..48]);
                                acc.got_group = true;
                            }
                            MSG_STATE_VERSION if frame.payload.len() >= 8 => {
                                acc.product_id = Some(u32::from_le_bytes([
                                    frame.payload[4],
                                    frame.payload[5],
                                    frame.payload[6],
                                    frame.payload[7],
                                ]));
                                acc.got_ver = true;
                            }
                            MSG_STATE_HOST_FIRMWARE if frame.payload.len() >= 20 => {
                                let minor =
                                    u16::from_le_bytes([frame.payload[16], frame.payload[17]]);
                                let major =
                                    u16::from_le_bytes([frame.payload[18], frame.payload[19]]);
                                acc.firmware_version = Some(format!("{major}.{minor}"));
                                acc.got_fw = true;
                            }
                            _ => {}
                        }
                    }
                    _ => break,
                }
            }
        }
    }

    let mut results = Vec::with_capacity(accs.len());
    for (serial, acc) in accs {
        let (model, supports_color) = acc
            .product_id
            .map(lifx_product_info)
            .unwrap_or(("LIFX Wi-Fi Bulb", true));

        results.push(DiscoveredLifxBulb {
            serial,
            ip: acc.addr.ip().to_string(),
            port: acc.addr.port(),
            label: acc.label,
            group_id: acc.group_id,
            group_label: acc.group_label,
            on: acc.power > 0,
            brightness: ((acc.bri as f64 / 65535.0) * 100.0).round() as i64,
            hue_deg: ((acc.hue as f64 / 65535.0) * 360.0).round(),
            saturation_pct: ((acc.sat as f64 / 65535.0) * 100.0).round(),
            kelvin: i64::from(acc.kelvin.clamp(1500, 9000)),
            product_id: acc.product_id,
            model: model.into(),
            firmware_version: acc.firmware_version,
            supports_color,
            label_confirmed: acc.got_color,
            state_confirmed: acc.got_color,
            group_confirmed: acc.got_group,
        });
    }

    results.sort_by_key(|a| a.label.to_lowercase());
    Ok(results)
}

async fn send_lifx_udp(
    addr: SocketAddr,
    pkt: &[u8],
    expect_type: Option<u16>,
) -> IntegrationResult<Option<LifxFrame>> {
    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
    // Send twice (50ms apart if no immediate response) for rock-solid UDP delivery over Wi-Fi
    socket
        .send_to(pkt, addr)
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

    let Some(want) = expect_type else {
        // Return immediately after the primary UDP send and fire the reliability
        // re-send burst asynchronously so UI toggles never stall behind sleep timers.
        let retry_pkt = pkt.to_vec();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(25)).await;
            let _ = socket.send_to(&retry_pkt, addr).await;
        });
        return Ok(None);
    };

    let mut rx_buf = [0u8; 512];
    for attempt in 0..3 {
        if attempt > 0 {
            let _ = socket.send_to(pkt, addr).await;
        }
        let deadline = Instant::now() + Duration::from_millis(320);
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem, socket.recv_from(&mut rx_buf)).await {
                Ok(Ok((n, _))) => {
                    if let Some(frame) = parse_lifx_packet(&rx_buf[..n])
                        && frame.pkt_type == want
                    {
                        return Ok(Some(frame));
                    }
                }
                _ => break,
            }
        }
    }
    Ok(None)
}

async fn send_lifx_udp_batch(packets: Vec<(SocketAddr, Vec<u8>)>) -> IntegrationResult<()> {
    if packets.is_empty() {
        return Ok(());
    }
    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
    for (addr, pkt) in &packets {
        socket
            .send_to(pkt, addr)
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
    }
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(25)).await;
        for (addr, pkt) in &packets {
            let _ = socket.send_to(pkt, addr).await;
        }
    });
    Ok(())
}

type LifxStateSig = (bool, u16, u16, u16, u16, bool, String);

fn lifx_state_sig(
    on: bool,
    hue: u16,
    sat: u16,
    bri: u16,
    kelvin: u16,
    reachable: bool,
    ip: &str,
) -> LifxStateSig {
    (
        on,
        hue / 64,
        sat / 64,
        bri / 64,
        kelvin,
        reachable,
        ip.trim().to_string(),
    )
}

// ── Matter QR (Base38 `MT:...`) & Manual Pairing Code Parser ────────────────

const MATTER_BASE38: &[u8; 38] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.";

fn decode_matter_base38(encoded: &str) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    let chars: Vec<u8> = encoded.as_bytes().to_vec();
    let mut i = 0;
    while i < chars.len() {
        let rem = chars.len() - i;
        let (chunk_len, out_bytes) = match rem {
            0 => break,
            1 => return None,
            2 => (2, 1),
            3 => (3, 1),
            4 => (4, 2),
            _ => (5, 3),
        };
        let mut val: u32 = 0;
        let mut mult: u32 = 1;
        for &ch in &chars[i..i + chunk_len] {
            let pos = MATTER_BASE38.iter().position(|&c| c == ch)? as u32;
            val = val.checked_add(pos.checked_mul(mult)?)?;
            mult = mult.saturating_mul(38);
        }
        for b in 0..out_bytes {
            bytes.push(((val >> (b * 8)) & 0xff) as u8);
        }
        i += chunk_len;
    }
    Some(bytes)
}

fn read_bits_le(bytes: &[u8], start_bit: usize, bit_len: usize) -> u64 {
    let mut out = 0u64;
    for i in 0..bit_len {
        let bit_idx = start_bit + i;
        let byte_idx = bit_idx / 8;
        let bit_off = bit_idx % 8;
        if let Some(&b) = bytes.get(byte_idx)
            && ((b >> bit_off) & 1) == 1
        {
            out |= 1u64 << i;
        }
    }
    out
}

fn known_matter_vendor(vid: u16) -> Option<&'static str> {
    match vid {
        0x1317 | 0x115F => Some("LIFX / Feit Electric"),
        0x100B => Some("Signify / Philips Hue"),
        0x1209 | 0x1349 => Some("Nanoleaf / Eve"),
        0x130A => Some("TP-Link Tapo / Kasa"),
        0x1490 => Some("Shelly"),
        _ => None,
    }
}

/// Decodes a Matter QR code (`MT:...`), 11/21-digit Matter manual pairing code,
/// or LIFX HomeKit code into structured pairing metadata.
pub fn parse_matter_qr_payload(raw: &str) -> ParsedMatterQr {
    let trimmed = raw.trim();
    let upper = trimmed.to_ascii_uppercase();

    if let Some(body) = upper.strip_prefix("MT:") {
        if let Some(bytes) = decode_matter_base38(body)
            && bytes.len() >= 11
        {
            let _version = read_bits_le(&bytes, 0, 3);
            let vendor_id = read_bits_le(&bytes, 3, 16) as u16;
            let product_id = read_bits_le(&bytes, 19, 16) as u16;
            let discriminator = read_bits_le(&bytes, 45, 12) as u16;
            let passcode = read_bits_le(&bytes, 57, 27) as u32;
            let vendor_name = known_matter_vendor(vendor_id)
                .map(str::to_string)
                .or_else(|| Some(format!("Matter Vendor 0x{vendor_id:04X}")));
            return ParsedMatterQr {
                raw: trimmed.to_string(),
                kind: "matter_qr".into(),
                valid: passcode > 0,
                vendor_id: Some(vendor_id),
                vendor_name,
                product_id: Some(product_id),
                discriminator: Some(discriminator),
                passcode: Some(passcode),
                formatted_manual_code: Some(format!("{passcode:08}")),
                notes: "Matter QR decoded! Sentinel is listening on LAN & IoT for this bulb — join it to Wi-Fi directly (no Apple Home required) or wait a few seconds if it is already powered on.".into(),
            };
        }
        return ParsedMatterQr {
            raw: trimmed.to_string(),
            kind: "matter_qr".into(),
            valid: false,
            vendor_id: None,
            vendor_name: None,
            product_id: None,
            discriminator: None,
            passcode: None,
            formatted_manual_code: None,
            notes: "Could not decode Matter Base38 payload — try scanning again in brighter light."
                .into(),
        };
    }

    let digits: String = trimmed.chars().filter(char::is_ascii_digit).collect();
    if digits.len() == 11 || digits.len() == 21 {
        let formatted = if digits.len() == 11 {
            format!("{}-{}-{}", &digits[0..4], &digits[4..7], &digits[7..11])
        } else {
            format!(
                "{}-{}-{}-{}-{}",
                &digits[0..4],
                &digits[4..7],
                &digits[7..11],
                &digits[11..15],
                &digits[15..21]
            )
        };
        return ParsedMatterQr {
            raw: trimmed.to_string(),
            kind: "matter_manual_code".into(),
            valid: true,
            vendor_id: None,
            vendor_name: Some("Matter Device".into()),
            product_id: None,
            discriminator: None,
            passcode: None,
            formatted_manual_code: Some(formatted),
            notes: "Manual Matter pairing code decoded! Sentinel is listening on LAN & IoT for this bulb — no Apple Home setup required.".into(),
        };
    }

    if digits.len() == 8 {
        let formatted = format!("{}-{}-{}", &digits[0..3], &digits[3..5], &digits[5..8]);
        return ParsedMatterQr {
            raw: trimmed.to_string(),
            kind: "homekit_code".into(),
            valid: true,
            vendor_id: None,
            vendor_name: Some("LIFX / HomeKit".into()),
            product_id: None,
            discriminator: None,
            passcode: digits.parse::<u32>().ok(),
            formatted_manual_code: Some(formatted),
            notes:
                "8-digit LIFX setup code decoded! Sentinel is listening on LAN & IoT for this bulb."
                    .into(),
        };
    }

    ParsedMatterQr {
        raw: trimmed.to_string(),
        kind: "unknown".into(),
        valid: false,
        vendor_id: None,
        vendor_name: None,
        product_id: None,
        discriminator: None,
        passcode: None,
        formatted_manual_code: None,
        notes: "Scan a Matter QR (MT:...), 11/21-digit Matter code, or 8-digit LIFX setup code."
            .into(),
    }
}

#[async_trait]
impl IntegrationProvider for LifxProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "lifx".into(),
            display_name: "LIFX Wi-Fi Lights (Local LAN)".into(),
            description: "100% local hubless LIFX Wi-Fi lighting over UDP port 56700 with full RGB + tunable white, on-bulb rooms & renaming, Matter QR onboarding backup, and zero cloud dependency.".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "broadcast_addrs": { "type": "array", "items": { "type": "string" }, "title": "Broadcast Addresses (optional)" },
                    "target_ips": { "type": "array", "items": { "type": "string" }, "title": "Explicit Bulb IPs (for cross-VLAN IoT networks)" },
                    "scan_subnets": { "type": "array", "items": { "type": "string" }, "title": "Subnets to Scan (e.g. 192.168.20.0/24)" }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorControl,
                CapabilityKind::ColorTempControl,
                CapabilityKind::SceneActivatable,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color".into(),
                "light.set_color_temp".into(),
                "light.identify".into(),
                "scene.activate".into(),
                "light.set_label".into(),
                "light.set_room".into(),
            ],
            ui_schema: json!({
                "category": "lighting",
                "submit_label": "Save LIFX Config",
                "supports_test_connection": true,
                "fields": [
                    { "key": "broadcast_addrs", "label": "Broadcast Addresses", "type": "string_list" },
                    { "key": "target_ips", "label": "Explicit Bulb IPs", "type": "string_list" },
                    { "key": "scan_subnets", "label": "Scan Subnets (CIDR)", "type": "string_list" }
                ]
            }),
            setup_flows: vec![
                SetupFlowDescriptor {
                    id: "lifx_qr_code".into(),
                    title: "Scan Matter QR Code".into(),
                    description: "Decode a Matter MT:... QR payload or 11/21-digit setup code into the LIFX vault.".into(),
                    flow_type: "qr_code".into(),
                    endpoint: Some("/api/v1/integrations/lifx/parse-qr".into()),
                    method: Some("POST".into()),
                    input_schema: json!({
                        "type": "object",
                        "required": ["payload"],
                        "properties": { "payload": { "type": "string" } }
                    }),
                    ui_schema: json!({ "submit_label": "Decode Matter QR" }),
                },
                SetupFlowDescriptor {
                    id: "lifx_lan_discover".into(),
                    title: "Scan LAN / IoT Subnets".into(),
                    description: "Broadcast and unicast UDP port 56700 discovery across configured VLAN subnets.".into(),
                    flow_type: "lan_discover".into(),
                    endpoint: Some("/api/v1/integrations/lifx/discover".into()),
                    method: Some("POST".into()),
                    input_schema: json!({ "type": "object", "properties": {} }),
                    ui_schema: json!({ "submit_label": "Discover LIFX Bulbs" }),
                },
                SetupFlowDescriptor {
                    id: "lifx_wifi_migrate".into(),
                    title: "Migrate Bulb Wi-Fi / VLAN".into(),
                    description: "Provision or migrate a LIFX bulb onto a target SSID or IoT VLAN.".into(),
                    flow_type: "wifi_migrate".into(),
                    endpoint: Some("/api/v1/integrations/lifx/migrate-wifi".into()),
                    method: Some("POST".into()),
                    input_schema: json!({
                        "type": "object",
                        "required": ["ssid", "password"],
                        "properties": {
                            "ssid": { "type": "string" },
                            "password": { "type": "string", "format": "password" }
                        }
                    }),
                    ui_schema: json!({ "submit_label": "Migrate Wi-Fi" }),
                },
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::Full,
            capabilities_exposed_by_sentinel: vec![
                "Hubless Wi-Fi discovery (same-VLAN broadcast + cross-VLAN IoT unicast)".into(),
                "Full RGB color, 1500K–9000K white temperature, and smooth dimming".into(),
                "On-bulb renaming & Room grouping synced straight into Sentinel Lights".into(),
                "Matter QR code scanner & backup vault".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "LIFX Matter bulbs pair natively with Apple Home (no duplicate bridge needed)".into(),
            ],
            vendor_app_dependencies: vec![
                "None required. Onboard directly via LIFX SoftAP Wi-Fi (or LIFX app Wi-Fi join without Apple Home) — Sentinel discovers bulbs locally over UDP 56700 and automatically bridges them into Apple Home.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Zero hub, zero cloud, zero Zigbee mesh — runs directly over your Wi-Fi APs via LIFX LAN UDP 56700.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "UDP".into(),
                port: "56700".into(),
                multicast: true,
                target: "LAN / IoT VLAN LIFX Bulbs".into(),
                purpose: "Local LIFX LAN v2 discovery, control, and 3s state sync".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let _cfg: LifxConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: LifxConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let extra_ips = self.live_extra_ips();
        let mut bulbs = discover_lifx_bulbs(&cfg, &extra_ips, 1200).await?;

        // Preserve cached label & room if a bulb's GetColor or GetGroup UDP reply timed out,
        // and honor freshly saved `light.set_label` / `light.set_room` overrides for 20s while
        // the bulb commits to NVRAM so editing info NEVER renames a bulb or drops it from its room!
        if let Ok(cached_map) = self.bulbs.lock() {
            for b in &mut bulbs {
                let key = format!("light:{}", b.serial);
                if let Some(prev) = cached_map.get(&key) {
                    if !b.label_confirmed && !prev.label.trim().is_empty() {
                        b.label = prev.label.clone();
                        b.label_confirmed = true;
                    }
                    if !b.state_confirmed {
                        b.on = prev.power > 0;
                        b.hue_deg = ((prev.hue as f64 / 65535.0) * 360.0).round();
                        b.saturation_pct = ((prev.sat as f64 / 65535.0) * 100.0).round();
                        b.brightness = ((prev.bri as f64 / 65535.0) * 100.0).round() as i64;
                        b.kelvin = i64::from(prev.kelvin.clamp(1500, 9000));
                    }
                    if !b.group_confirmed && !prev.group_label.trim().is_empty() {
                        b.group_label = prev.group_label.clone();
                        b.group_id = prev.group_id.clone();
                        b.group_confirmed = true;
                    }
                }
            }
        }
        for b in &mut bulbs {
            let key = format!("light:{}", b.serial);
            let (recent_label, recent_group) = self.recent_identity_for(&key);
            if let Some(lbl) = recent_label {
                b.label = lbl;
                b.label_confirmed = true;
            }
            if let Some((gid, glbl)) = recent_group {
                b.group_id = gid;
                b.group_label = glbl;
                b.group_confirmed = true;
            }
        }

        // Group bulbs by their LIFX on-bulb Room (`group_label`)
        let mut rooms: BTreeMap<String, (String, Vec<&DiscoveredLifxBulb>)> = BTreeMap::new();
        for b in &bulbs {
            if let Ok(ip) = b.ip.parse::<Ipv4Addr>()
                && let Some(target) = serial_to_target(&b.serial)
            {
                let hue = ((b.hue_deg / 360.0) * 65535.0).round() as u16;
                let sat = ((b.saturation_pct / 100.0) * 65535.0).round() as u16;
                let bri = ((b.brightness as f64 / 100.0) * 65535.0).round() as u16;
                self.cache_bulb(LifxBulbEndpoint {
                    serial: b.serial.clone(),
                    target,
                    addr: SocketAddr::V4(SocketAddrV4::new(ip, b.port)),
                    hue,
                    sat,
                    bri,
                    kelvin: b.kelvin.clamp(1500, 9000) as u16,
                    power: if b.on { 65535 } else { 0 },
                    label: b.label.clone(),
                    group_id: b.group_id.clone(),
                    group_label: b.group_label.clone(),
                });
            }
            let room_name = b.group_label.trim();
            if !room_name.is_empty() {
                let gid =
                    if b.group_id.is_empty() || b.group_id == "00000000000000000000000000000000" {
                        bytes16_to_hex(&room_name_to_group_bytes(room_name))
                    } else {
                        b.group_id.clone()
                    };
                rooms
                    .entry(room_name.to_string())
                    .or_insert_with(|| (gid, Vec::new()))
                    .1
                    .push(b);
            }
        }

        let mut out = Vec::new();
        let scenes = builtin_lifx_scenes();

        // 1. LIFX Rooms (LightGroups)
        for (room_name, (gid, members)) in rooms {
            let member_ext_ids: Vec<String> = members
                .iter()
                .map(|m| format!("light:{}", m.serial))
                .collect();
            let group_ext = format!("group:{gid}");
            self.update_group_membership(&group_ext, &member_ext_ids);

            let lit: Vec<&&DiscoveredLifxBulb> = members.iter().filter(|m| m.on).collect();
            let any_on = !lit.is_empty();
            let avg_bri = if any_on {
                (lit.iter().map(|m| m.brightness).sum::<i64>() + (lit.len() as i64 / 2))
                    / lit.len() as i64
            } else {
                members
                    .first()
                    .map(|m| m.brightness)
                    .filter(|&b| b > 0)
                    .unwrap_or(100)
            };
            let any_color = members.iter().any(|m| m.supports_color);

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::Dimmable).with_commands(["light.set_brightness"]),
                Capability::new(CapabilityKind::ColorTempControl)
                    .with_commands(["light.set_color_temp"]),
                Capability::new(CapabilityKind::SceneActivatable).with_commands(["scene.activate"]),
            ];
            if any_color {
                caps.push(
                    Capability::new(CapabilityKind::ColorControl)
                        .with_commands(["light.set_color"]),
                );
            }

            let mut metadata = BTreeMap::new();
            metadata.insert("provider_kind".into(), json!("lifx_group"));
            metadata.insert("lifx_group_id".into(), json!(gid));
            metadata.insert("member_light_external_ids".into(), json!(member_ext_ids));

            out.push(DiscoveredResource {
                external_id: group_ext,
                name: room_name,
                kind: ResourceKind::LightGroup,
                manufacturer: Some("LIFX".into()),
                model: Some("LIFX Room".into()),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: caps,
                state: json!({
                    "on": any_on,
                    "brightness": avg_bri,
                    "group_kind": "room",
                    "scenes": scenes,
                    "active_scene": Value::Null,
                }),
                metadata,
            });
        }

        // 2. Individual LIFX Bulbs
        for b in bulbs {
            let hue_u16 = ((b.hue_deg / 360.0) * 65535.0).round() as u16;
            let sat_u16 = ((b.saturation_pct / 100.0) * 65535.0).round() as u16;
            let bri_u16 = ((b.brightness as f64 / 100.0) * 65535.0).round() as u16;

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands([
                    "switch.set_state",
                    "light.identify",
                    "light.set_label",
                    "light.set_room",
                ]),
                Capability::new(CapabilityKind::Dimmable).with_commands(["light.set_brightness"]),
                Capability::new(CapabilityKind::ColorTempControl)
                    .with_commands(["light.set_color_temp"]),
            ];
            if b.supports_color {
                caps.push(
                    Capability::new(CapabilityKind::ColorControl)
                        .with_commands(["light.set_color"]),
                );
            }

            let mut metadata = BTreeMap::new();
            metadata.insert("serial".into(), json!(b.serial));
            metadata.insert("ip".into(), json!(b.ip));
            metadata.insert("room_name".into(), json!(b.group_label));
            metadata.insert("lifx_serial".into(), json!(b.serial));
            metadata.insert("lifx_ip".into(), json!(b.ip));
            metadata.insert("lifx_port".into(), json!(b.port));
            metadata.insert("lifx_room".into(), json!(b.group_label));
            metadata.insert("lifx_group_id".into(), json!(b.group_id));
            metadata.insert("lifx_label_confirmed".into(), json!(b.label_confirmed));
            metadata.insert("lifx_group_confirmed".into(), json!(b.group_confirmed));
            if let Some(code) = cfg.bulb_matter_codes.get(&b.serial) {
                metadata.insert("matter_setup_code".into(), json!(code));
            }

            out.push(DiscoveredResource {
                external_id: format!("light:{}", b.serial),
                name: b.label,
                kind: ResourceKind::Light,
                manufacturer: Some("LIFX".into()),
                model: Some(b.model),
                firmware_version: b.firmware_version,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: caps,
                state: build_light_state_json(
                    b.on,
                    hue_u16,
                    sat_u16,
                    bri_u16,
                    b.kelvin.clamp(1500, 9000) as u16,
                    true,
                    &b.group_label,
                    &b.ip,
                ),
                metadata,
            });
        }

        Ok(out)
    }

    fn reconcile_discovery(
        &self,
        existing: &[Resource],
        lan_clients: &[NormalizedLanClient],
        discovered: &mut Vec<DiscoveredResource>,
    ) -> Vec<String> {
        let mut wifi_by_mac: HashMap<String, (String, String, Option<i64>, Option<i64>)> =
            HashMap::new();
        let mut wifi_by_ip: HashMap<String, (String, String, Option<i64>, Option<i64>)> =
            HashMap::new();
        for client in lan_clients {
            let ssid = client.ssid.as_deref().unwrap_or("").trim().to_string();
            let network = client.vlan_name.as_deref().unwrap_or("").trim().to_string();
            if ssid.is_empty() && network.is_empty() {
                continue;
            }
            let info = (
                ssid,
                network,
                client.vlan_id.map(i64::from),
                client.rssi_dbm.map(i64::from),
            );
            let norm_mac: String = client
                .mac
                .chars()
                .filter(char::is_ascii_hexdigit)
                .map(|ch| ch.to_ascii_lowercase())
                .collect();
            if norm_mac.len() == 12 {
                wifi_by_mac.insert(norm_mac, info.clone());
            }
            if let Some(ip) = client
                .ip
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                wifi_by_ip.insert(ip.to_string(), info);
            }
        }

        let existing_for_inst: HashMap<&str, &Resource> = existing
            .iter()
            .map(|res| (res.external_id.as_str(), res))
            .collect();

        let mut confirmed_lifx_light_groups: HashMap<String, String> = HashMap::new();
        let mut restored_room_members: HashMap<String, (String, Vec<String>)> = HashMap::new();
        let mut cleared_room_lights: HashSet<String> = HashSet::new();
        // Lights with an authoritative Sentinel room override (`sentinel_room_name`) that must be
        // removed from any conflicting Matter/firmware-reported LightGroup and placed into their
        // chosen room.
        let mut overridden_room_lights: HashMap<String, String> = HashMap::new();

        for item in discovered.iter_mut() {
            if item.kind != ResourceKind::Light {
                continue;
            }
            let prev = existing_for_inst.get(item.external_id.as_str()).copied();
            let label_confirmed = item
                .metadata
                .get("lifx_label_confirmed")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let group_confirmed = item
                .metadata
                .get("lifx_group_confirmed")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let user_cleared_room = prev.is_some_and(|p| {
                p.metadata
                    .get("sentinel_room_cleared")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            });
            let user_assigned_room = if user_cleared_room {
                None
            } else {
                prev.and_then(|p| {
                    p.metadata
                        .get("sentinel_room_name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
            };

            if !label_confirmed
                && let Some(prev_res) = prev
                && !prev_res.name.trim().is_empty()
            {
                item.name = prev_res.name.clone();
            }

            if user_cleared_room {
                item.metadata
                    .insert("sentinel_room_cleared".into(), json!(true));
                item.metadata.insert("room_name".into(), json!(""));
                item.metadata.insert("lifx_room".into(), json!(""));
                item.metadata.insert("lifx_group_id".into(), json!(""));
                if let Some(obj) = item.state.as_object_mut() {
                    obj.insert("room_name".into(), json!(""));
                }
                cleared_room_lights.insert(item.external_id.clone());
                confirmed_lifx_light_groups.insert(item.external_id.clone(), String::new());
            } else if let Some(auth_room) = user_assigned_room {
                // Honor Sentinel's user-owned room assignment even when Matter 4.x firmware
                // ignores `SetGroup` or reverts `StateGroup` after a VLAN move / power cycle.
                let auth_gid = lifx_room_group_id_hex(&auth_room);
                let reported_room = item
                    .metadata
                    .get("lifx_room")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let reported_gid = item
                    .metadata
                    .get("lifx_group_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let target_gid =
                    if reported_room.eq_ignore_ascii_case(&auth_room) && !reported_gid.is_empty() {
                        reported_gid.to_string()
                    } else {
                        auth_gid
                    };
                item.metadata
                    .insert("sentinel_room_name".into(), json!(auth_room));
                item.metadata.insert("room_name".into(), json!(auth_room));
                item.metadata.insert("lifx_room".into(), json!(auth_room));
                item.metadata
                    .insert("lifx_group_id".into(), json!(target_gid));
                if let Some(obj) = item.state.as_object_mut() {
                    obj.insert("room_name".into(), json!(auth_room));
                }
                let group_ext = format!("group:{target_gid}");
                overridden_room_lights.insert(item.external_id.clone(), group_ext.clone());
                restored_room_members
                    .entry(group_ext)
                    .or_insert_with(|| (auth_room.clone(), Vec::new()))
                    .1
                    .push(item.external_id.clone());
                confirmed_lifx_light_groups.insert(item.external_id.clone(), target_gid.clone());
                if let Ok(mut map) = self.bulbs.lock()
                    && let Some(entry) = map.get_mut(&item.external_id)
                {
                    entry.group_id = target_gid;
                    entry.group_label = auth_room;
                }
            } else if !group_confirmed
                && let Some(prev_res) = prev
                && let Some(prev_room) = prev_res
                    .metadata
                    .get("lifx_room")
                    .or_else(|| prev_res.metadata.get("room_name"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                let prev_gid = prev_res
                    .metadata
                    .get("lifx_group_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| lifx_room_group_id_hex(prev_room));
                item.metadata.insert("room_name".into(), json!(prev_room));
                item.metadata.insert("lifx_room".into(), json!(prev_room));
                if !prev_gid.is_empty() {
                    item.metadata
                        .insert("lifx_group_id".into(), json!(prev_gid));
                    restored_room_members
                        .entry(format!("group:{prev_gid}"))
                        .or_insert_with(|| (prev_room.to_string(), Vec::new()))
                        .1
                        .push(item.external_id.clone());
                }
                if let Some(obj) = item.state.as_object_mut() {
                    obj.insert("room_name".into(), json!(prev_room));
                }
            } else if group_confirmed {
                let cur_gid = item
                    .metadata
                    .get("lifx_group_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                confirmed_lifx_light_groups.insert(item.external_id.clone(), cur_gid);
            }

            let serial_hex = item
                .metadata
                .get("lifx_serial")
                .or_else(|| item.metadata.get("serial"))
                .and_then(Value::as_str)
                .or_else(|| item.external_id.strip_prefix("light:"))
                .unwrap_or("")
                .to_ascii_lowercase();
            if !serial_hex.is_empty() && !item.metadata.contains_key("serial") {
                item.metadata.insert("serial".into(), json!(serial_hex));
            }
            let ip_str = item
                .metadata
                .get("lifx_ip")
                .and_then(Value::as_str)
                .or_else(|| item.state.get("ip").and_then(Value::as_str))
                .unwrap_or("")
                .trim();
            if let Some((essid, network, vlan, signal)) = wifi_by_mac
                .get(&serial_hex)
                .or_else(|| wifi_by_ip.get(ip_str))
            {
                if !essid.is_empty() {
                    item.metadata.insert("wifi_ssid".into(), json!(essid));
                    if let Some(obj) = item.state.as_object_mut() {
                        obj.insert("wifi_ssid".into(), json!(essid));
                    }
                }
                if !network.is_empty() {
                    item.metadata.insert("wifi_network".into(), json!(network));
                    if let Some(obj) = item.state.as_object_mut() {
                        obj.insert("wifi_network".into(), json!(network));
                    }
                }
                if let Some(v) = vlan {
                    item.metadata.insert("wifi_vlan".into(), json!(v));
                }
                if let Some(sig) = signal {
                    item.metadata.insert("wifi_signal_dbm".into(), json!(sig));
                }
            } else if let Some(prev_res) = prev {
                for key in ["wifi_ssid", "wifi_network", "wifi_vlan", "wifi_signal_dbm"] {
                    if let Some(val) = prev_res.metadata.get(key) {
                        item.metadata.insert(key.into(), val.clone());
                    }
                }
            }
        }

        if !cleared_room_lights.is_empty() || !overridden_room_lights.is_empty() {
            discovered.retain_mut(|item| {
                if item.kind != ResourceKind::LightGroup {
                    return true;
                }
                let filtered: Vec<String> = item
                    .metadata
                    .get("member_light_external_ids")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .filter(|ext| {
                                if cleared_room_lights.contains(ext) {
                                    return false;
                                }
                                if let Some(target_group_ext) = overridden_room_lights.get(ext)
                                    && target_group_ext != &item.external_id
                                {
                                    return false;
                                }
                                true
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                if filtered.is_empty() {
                    return false;
                }
                item.metadata
                    .insert("member_light_external_ids".into(), json!(filtered));
                true
            });
        }

        let discovered_light_exts: HashSet<String> = discovered
            .iter()
            .filter(|i| i.kind == ResourceKind::Light)
            .map(|i| i.external_id.clone())
            .collect();
        for (prev_ext, prev_res) in &existing_for_inst {
            if prev_res.kind != ResourceKind::Light || discovered_light_exts.contains(*prev_ext) {
                continue;
            }
            if prev_res
                .metadata
                .get("sentinel_room_cleared")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                continue;
            }
            let prev_room = prev_res
                .metadata
                .get("sentinel_room_name")
                .or_else(|| prev_res.metadata.get("room_name"))
                .or_else(|| prev_res.metadata.get("lifx_room"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let prev_gid = prev_res
                .metadata
                .get("lifx_group_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| lifx_room_group_id_hex(prev_room));
            if !prev_gid.is_empty() && !prev_room.is_empty() {
                restored_room_members
                    .entry(format!("group:{prev_gid}"))
                    .or_insert_with(|| (prev_room.to_string(), Vec::new()))
                    .1
                    .push((*prev_ext).to_string());
            }
        }

        if !restored_room_members.is_empty() {
            let mut matched_group_exts: HashSet<String> = HashSet::new();
            for item in discovered.iter_mut() {
                if item.kind != ResourceKind::LightGroup {
                    continue;
                }
                if let Some((_, extra)) = restored_room_members.get(&item.external_id) {
                    matched_group_exts.insert(item.external_id.clone());
                    let mut list: Vec<String> = item
                        .metadata
                        .get("member_light_external_ids")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| v.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    for ext in extra {
                        if !list.contains(ext) {
                            list.push(ext.clone());
                        }
                    }
                    self.update_group_membership(&item.external_id, &list);
                    item.metadata
                        .insert("member_light_external_ids".into(), json!(list));
                }
            }
            // Synthesize any room LightGroup that only contains user-overridden or offline lights
            // so assigned rooms never vanish during sync.
            let scenes = builtin_lifx_scenes();
            for (group_ext, (room_name, extra)) in &restored_room_members {
                if matched_group_exts.contains(group_ext) || extra.is_empty() {
                    continue;
                }
                // If another LightGroup in `discovered` already has the exact same room name,
                // merge into it instead of creating a duplicate room.
                if let Some(existing_same_name) = discovered.iter_mut().find(|i| {
                    i.kind == ResourceKind::LightGroup && i.name.eq_ignore_ascii_case(room_name)
                }) {
                    let mut list: Vec<String> = existing_same_name
                        .metadata
                        .get("member_light_external_ids")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| v.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    for ext in extra {
                        if !list.contains(ext) {
                            list.push(ext.clone());
                        }
                    }
                    self.update_group_membership(&existing_same_name.external_id, &list);
                    existing_same_name
                        .metadata
                        .insert("member_light_external_ids".into(), json!(list));
                    continue;
                }
                let gid = group_ext.strip_prefix("group:").unwrap_or("").to_string();
                let mut member_ext_ids: Vec<String> = Vec::new();
                for ext in extra {
                    if !member_ext_ids.contains(ext) {
                        member_ext_ids.push(ext.clone());
                    }
                }
                let any_on = discovered.iter().any(|d| {
                    d.kind == ResourceKind::Light
                        && member_ext_ids.contains(&d.external_id)
                        && d.state.get("on").and_then(Value::as_bool) == Some(true)
                });
                let any_color = discovered.iter().any(|d| {
                    d.kind == ResourceKind::Light
                        && member_ext_ids.contains(&d.external_id)
                        && d.capabilities
                            .iter()
                            .any(|c| c.kind == CapabilityKind::ColorControl)
                });
                let mut caps = vec![
                    Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                    Capability::new(CapabilityKind::ColorTempControl)
                        .with_commands(["light.set_color_temp"]),
                    Capability::new(CapabilityKind::SceneActivatable)
                        .with_commands(["scene.activate"]),
                ];
                if any_color {
                    caps.push(
                        Capability::new(CapabilityKind::ColorControl)
                            .with_commands(["light.set_color"]),
                    );
                }
                let mut metadata = BTreeMap::new();
                metadata.insert("provider_kind".into(), json!("lifx_group"));
                metadata.insert("lifx_group_id".into(), json!(gid));
                metadata.insert("member_light_external_ids".into(), json!(member_ext_ids));
                self.update_group_membership(group_ext, &member_ext_ids);
                discovered.push(DiscoveredResource {
                    external_id: group_ext.clone(),
                    name: room_name.clone(),
                    kind: ResourceKind::LightGroup,
                    manufacturer: Some("LIFX".into()),
                    model: Some("LIFX Room".into()),
                    firmware_version: None,
                    health: ResourceHealth::Healthy,
                    default_apple_home_mode: AppleHomeMode::NotApplicable,
                    capabilities: caps,
                    state: json!({
                        "on": any_on,
                        "brightness": 100,
                        "group_kind": "room",
                        "scenes": scenes,
                        "active_scene": Value::Null,
                    }),
                    metadata,
                });
            }
        }

        if confirmed_lifx_light_groups.is_empty() {
            return Vec::new();
        }
        let synced_group_ext_ids: HashSet<&str> = discovered
            .iter()
            .filter(|i| i.kind == ResourceKind::LightGroup)
            .map(|i| i.external_id.as_str())
            .collect();
        let mut stale_groups = Vec::new();
        for (ext_id, old_res) in &existing_for_inst {
            if old_res.kind != ResourceKind::LightGroup || synced_group_ext_ids.contains(ext_id) {
                continue;
            }
            let old_gid = old_res
                .metadata
                .get("lifx_group_id")
                .and_then(Value::as_str)
                .unwrap_or("");
            let old_members: Vec<&str> = old_res
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let all_members_moved = old_members.is_empty()
                || old_members.iter().all(|member_ext| {
                    confirmed_lifx_light_groups
                        .get(*member_ext)
                        .is_some_and(|new_gid| new_gid != old_gid)
                });
            if all_members_moved {
                stale_groups.push((*ext_id).to_string());
            }
        }
        stale_groups
    }

    fn prepare_command_input(
        &self,
        target: &Resource,
        instance_resources: &[Resource],
        lan_clients: &[NormalizedLanClient],
        command_name: &str,
        input: &mut Value,
    ) {
        let Some(obj) = input.as_object_mut() else {
            return;
        };

        if command_name == "light.set_label"
            && !obj.contains_key("name")
            && let Some(label) = obj.get("label").cloned()
        {
            obj.insert("name".into(), label);
        }

        let ip_for_serial = |serial: &str| -> Option<String> {
            let norm_serial: String = serial
                .chars()
                .filter(char::is_ascii_hexdigit)
                .map(|c| c.to_ascii_lowercase())
                .collect();
            if norm_serial.len() != 12 {
                return None;
            }
            lan_clients.iter().find_map(|c| {
                let norm_mac: String = c
                    .mac
                    .chars()
                    .filter(char::is_ascii_hexdigit)
                    .map(|ch| ch.to_ascii_lowercase())
                    .collect();
                if norm_mac == norm_serial {
                    c.ip.as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                } else {
                    None
                }
            })
        };

        if target.kind == ResourceKind::Light {
            let serial = target
                .metadata
                .get("lifx_serial")
                .or_else(|| target.metadata.get("serial"))
                .and_then(Value::as_str)
                .or_else(|| target.external_id.strip_prefix("light:"));
            // Prefer the live gateway LAN client IP (e.g. immediately after an IoT VLAN move)
            // over older cached DB metadata so commands never stall on a dead previous-subnet IP.
            let live_ip = serial.and_then(ip_for_serial);
            let ip = live_ip.clone().or_else(|| {
                target
                    .state
                    .get("ip")
                    .and_then(Value::as_str)
                    .or_else(|| target.metadata.get("ip").and_then(Value::as_str))
                    .or_else(|| target.metadata.get("lifx_ip").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            });
            if let (Some(serial), Some(ip)) = (serial, ip) {
                obj.insert(
                    "_sentinel_bulb_hint".into(),
                    json!({
                        "serial": serial,
                        "ip": ip,
                        "live_lan": live_ip.is_some(),
                        "port": target.metadata.get("lifx_port").and_then(Value::as_u64),
                        "label": target.name,
                    }),
                );
            }
        } else if target.kind == ResourceKind::LightGroup {
            let mut wanted_exts: HashSet<String> = target
                .metadata
                .get("member_light_external_ids")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(ToOwned::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let group_id = target
                .metadata
                .get("lifx_group_id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let room_name_lower = target.name.trim().to_ascii_lowercase();

            let mut members_meta = Vec::new();
            for r in instance_resources {
                if r.integration_instance_id != target.integration_instance_id
                    || r.kind != ResourceKind::Light
                {
                    continue;
                }
                if r.metadata
                    .get("sentinel_room_cleared")
                    .and_then(Value::as_bool)
                    == Some(true)
                {
                    continue;
                }
                let r_gid = r
                    .metadata
                    .get("lifx_group_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let r_room = r
                    .metadata
                    .get("sentinel_room_name")
                    .or_else(|| r.metadata.get("room_name"))
                    .or_else(|| r.metadata.get("lifx_room"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                if !r_room.is_empty() && !room_name_lower.is_empty() && r_room != room_name_lower {
                    continue;
                }
                let is_member = wanted_exts.contains(&r.external_id)
                    || (!group_id.is_empty() && r_gid == group_id)
                    || (!room_name_lower.is_empty() && r_room == room_name_lower);
                if is_member {
                    wanted_exts.insert(r.external_id.clone());
                    let serial = r
                        .metadata
                        .get("lifx_serial")
                        .or_else(|| r.metadata.get("serial"))
                        .and_then(Value::as_str)
                        .or_else(|| r.external_id.strip_prefix("light:"));
                    let live_ip = serial.and_then(ip_for_serial);
                    let ip = live_ip.clone().or_else(|| {
                        r.state
                            .get("ip")
                            .and_then(Value::as_str)
                            .or_else(|| r.metadata.get("ip").and_then(Value::as_str))
                            .or_else(|| r.metadata.get("lifx_ip").and_then(Value::as_str))
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    });
                    members_meta.push(json!({
                        "external_id": r.external_id,
                        "serial": serial,
                        "ip": ip,
                        "live_lan": live_ip.is_some(),
                        "port": r.metadata.get("lifx_port").and_then(Value::as_u64),
                        "label": r.name,
                    }));
                }
            }
            if !members_meta.is_empty() {
                obj.insert("_sentinel_group_members".into(), Value::Array(members_meta));
            }
        }
    }

    fn observe_lan_clients(&self, lan_clients: &[NormalizedLanClient]) {
        if lan_clients.is_empty() {
            return;
        }
        let tracked_serials: HashSet<String> = self
            .bulbs
            .lock()
            .map(|m| m.values().map(|ep| ep.serial.clone()).collect())
            .unwrap_or_default();

        let mut next_by_mac: HashMap<String, Ipv4Addr> = HashMap::new();
        let mut next_candidates: Vec<Ipv4Addr> = Vec::new();
        let mut seen_candidates: HashSet<Ipv4Addr> = HashSet::new();

        for client in lan_clients {
            let Some(ip) = client
                .ip
                .as_deref()
                .map(str::trim)
                .and_then(|s| s.parse::<Ipv4Addr>().ok())
            else {
                continue;
            };
            let norm_mac: String = client
                .mac
                .chars()
                .filter(char::is_ascii_hexdigit)
                .map(|c| c.to_ascii_lowercase())
                .collect();
            if norm_mac.len() == 12 {
                next_by_mac.insert(norm_mac.clone(), ip);
            }

            let is_tracked = tracked_serials.contains(&norm_mac);
            let is_lifx_oui = norm_mac.starts_with("d073d5");
            let is_lifx_named = client
                .hostname
                .as_deref()
                .is_some_and(|h| h.to_ascii_lowercase().contains("lifx"))
                || client
                    .vendor
                    .as_deref()
                    .is_some_and(|v| v.to_ascii_lowercase().contains("lifx"));
            let is_iot_vlan = client.vlan_id.is_some_and(|v| v > 1)
                || client.vlan_name.as_deref().is_some_and(|n| {
                    let lower = n.to_ascii_lowercase();
                    lower.contains("iot") || lower.contains("smart") || lower.contains("vlan")
                });
            if (is_tracked || is_lifx_oui || is_lifx_named || is_iot_vlan)
                && seen_candidates.insert(ip)
            {
                next_candidates.push(ip);
            }
        }

        if let Ok(mut guard) = self.lan_ip_by_mac.lock() {
            *guard = next_by_mac;
        }
        if let Ok(mut guard) = self.candidate_lan_ips.lock() {
            *guard = next_candidates;
        }
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: LifxConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let socket = UdpSocket::bind("0.0.0.0:0")
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let source: u32 = 0x5345_4e55;

        let mut poll_tick = tokio::time::interval(Duration::from_secs(4));
        poll_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        poll_tick.tick().await;

        let mut missed_counts: HashMap<String, u8> = HashMap::new();
        // Signature: (on, hue/64, sat/64, bri/64, kelvin, reachable, ip)
        let mut last_state: HashMap<String, LifxStateSig> = HashMap::new();
        let mut rediscover_counter: u32 = 0;

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = poll_tick.tick() => {
                    rediscover_counter = rediscover_counter.wrapping_add(1);
                    let cached_list: Vec<(String, LifxBulbEndpoint)> = self
                        .bulbs
                        .lock()
                        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                        .unwrap_or_default();

                    let has_offline_or_missing = cached_list.is_empty()
                        || last_state.values().any(|sig| !sig.5)
                        || (!cfg.target_ips.is_empty() && cached_list.len() < cfg.target_ips.len());
                    let should_rediscover = cached_list.is_empty()
                        || (has_offline_or_missing && rediscover_counter.is_multiple_of(4))
                        || rediscover_counter.is_multiple_of(22);

                    // Fast ~16s rediscovery only while any bulb is offline/moving VLANs (~88s when
                    // all bulbs are healthy) so Wi-Fi bulbs are not flooded with broadcast sweeps.
                    if should_rediscover {
                        let extra_ips = self.live_extra_ips();
                        if let Ok(fresh) = discover_lifx_bulbs(&cfg, &extra_ips, 950).await {
                            for mut b in fresh {
                                let ext = format!("light:{}", b.serial);
                                let prev_cached = self
                                    .bulbs
                                    .lock()
                                    .ok()
                                    .and_then(|map| map.get(&ext).cloned());
                                if let Some(ref prev) = prev_cached {
                                    if !b.label_confirmed && !prev.label.trim().is_empty() {
                                        b.label = prev.label.clone();
                                    }
                                    if !b.group_confirmed && !prev.group_label.trim().is_empty() {
                                        b.group_label = prev.group_label.clone();
                                        b.group_id = prev.group_id.clone();
                                    }
                                }
                                let (recent_label, recent_group) = self.recent_identity_for(&ext);
                                if let Some(lbl) = recent_label {
                                    b.label = lbl;
                                }
                                if let Some((gid, glbl)) = recent_group {
                                    b.group_id = gid;
                                    b.group_label = glbl;
                                }
                                if let Ok(ip) = b.ip.parse::<Ipv4Addr>()
                                    && let Some(target) = serial_to_target(&b.serial)
                                {
                                    let new_addr = SocketAddr::V4(SocketAddrV4::new(ip, b.port));
                                    // CRITICAL: If `GetColor` timed out during rediscovery (`!state_confirmed`),
                                    // NEVER overwrite cached power/color or emit a fabricated `on=false, 3500K`
                                    // event! Only refresh its socket address so the 2s unicast poll reads truth.
                                    if !b.state_confirmed {
                                        if let Some(mut prev) = prev_cached {
                                            prev.addr = new_addr;
                                            prev.label = b.label;
                                            prev.group_id = b.group_id;
                                            prev.group_label = b.group_label;
                                            self.cache_bulb(prev);
                                        } else {
                                            self.cache_bulb(LifxBulbEndpoint {
                                                serial: b.serial.clone(),
                                                target,
                                                addr: new_addr,
                                                hue: 0,
                                                sat: 0,
                                                bri: 65535,
                                                kelvin: 3500,
                                                power: 0,
                                                label: b.label,
                                                group_id: b.group_id,
                                                group_label: b.group_label,
                                            });
                                        }
                                        continue;
                                    }

                                    let hue = ((b.hue_deg / 360.0) * 65535.0).round() as u16;
                                    let sat = ((b.saturation_pct / 100.0) * 65535.0).round() as u16;
                                    let bri = ((b.brightness as f64 / 100.0) * 65535.0).round() as u16;
                                    let kelvin = b.kelvin.clamp(1500, 9000) as u16;
                                    self.cache_bulb(LifxBulbEndpoint {
                                        serial: b.serial.clone(),
                                        target,
                                        addr: new_addr,
                                        hue,
                                        sat,
                                        bri,
                                        kelvin,
                                        power: if b.on { 65535 } else { 0 },
                                        label: b.label.clone(),
                                        group_id: b.group_id.clone(),
                                        group_label: b.group_label.clone(),
                                    });
                                    missed_counts.insert(ext.clone(), 0);
                                    if !self.was_recently_commanded(&ext, Duration::from_secs(2)) {
                                        let sig = lifx_state_sig(
                                            b.on, hue, sat, bri, kelvin, true, &b.ip,
                                        );
                                        if last_state.get(&ext) != Some(&sig) {
                                            last_state.insert(ext.clone(), sig);
                                            let patch = build_light_state_json(
                                                b.on,
                                                hue,
                                                sat,
                                                bri,
                                                kelvin,
                                                true,
                                                &b.group_label,
                                                &b.ip,
                                            );
                                            let _ = tx
                                                .send(ProviderEvent {
                                                    external_resource_id: Some(ext),
                                                    event_type: "light.updated".into(),
                                                    state_patch: Some(patch),
                                                    health: Some(ResourceHealth::Healthy),
                                                    payload: json!({
                                                        "serial": b.serial,
                                                        "ip": b.ip,
                                                        "on": b.on,
                                                    }),
                                                })
                                                .await;
                                        }
                                    }
                                }
                            }
                        }
                        if cached_list.is_empty() {
                            continue;
                        }
                    }

                    // Re-read cached_list so any newly discovered IPs are polled cleanly
                    let cached_list: Vec<(String, LifxBulbEndpoint)> = self
                        .bulbs
                        .lock()
                        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                        .unwrap_or_default();

                    let mut polled_eps: Vec<(String, LifxBulbEndpoint, Option<SocketAddr>)> =
                        Vec::with_capacity(cached_list.len());
                    for (ext_id, ep) in cached_list {
                        if self.was_recently_commanded(&ext_id, Duration::from_secs(2)) {
                            continue;
                        }
                        let pkt = build_lifx_packet(
                            MSG_GET_COLOR,
                            false,
                            ep.target,
                            source,
                            (rediscover_counter & 0xff) as u8,
                            false,
                            true,
                            &[],
                        );
                        let _ = socket.send_to(&pkt, ep.addr).await;
                        // If the Main Bus LAN table reports a newer IP for this bulb's MAC
                        // (e.g. right after moving to IoT VLAN or renewing DHCP), probe that
                        // IP in the same tick so the bulb never flickers offline.
                        let alt_addr = self
                            .live_ip_for_serial(&ep.serial)
                            .map(|ip| SocketAddr::V4(SocketAddrV4::new(ip, ep.addr.port())))
                            .filter(|addr| *addr != ep.addr);
                        if let Some(live_addr) = alt_addr {
                            let _ = socket.send_to(&pkt, live_addr).await;
                        }
                        polled_eps.push((ext_id, ep, alt_addr));
                    }

                    let mut rx_buf = [0u8; 512];
                    let mut responded: HashSet<String> = HashSet::new();
                    let expected_count = polled_eps.len();
                    let mut retried_silent = false;
                    let poll_start = Instant::now();
                    let retry_at = poll_start + Duration::from_millis(380);
                    let rx_deadline = poll_start + Duration::from_millis(950);
                    while Instant::now() < rx_deadline {
                        if expected_count > 0 && responded.len() >= expected_count {
                            break;
                        }
                        let now = Instant::now();
                        if !retried_silent && now >= retry_at {
                            retried_silent = true;
                            for (ext_id, ep, alt_addr) in &polled_eps {
                                if responded.contains(ext_id) {
                                    continue;
                                }
                                let retry_pkt = build_lifx_packet(
                                    MSG_GET_COLOR,
                                    false,
                                    ep.target,
                                    source,
                                    (rediscover_counter.wrapping_add(128) & 0xff) as u8,
                                    false,
                                    true,
                                    &[],
                                );
                                let _ = socket.send_to(&retry_pkt, ep.addr).await;
                                if let Some(live_addr) = alt_addr {
                                    let _ = socket.send_to(&retry_pkt, *live_addr).await;
                                }
                            }
                        }
                        let next_stop = if !retried_silent && retry_at < rx_deadline {
                            retry_at
                        } else {
                            rx_deadline
                        };
                        let rem = next_stop.saturating_duration_since(Instant::now());
                        match tokio::time::timeout(rem, socket.recv_from(&mut rx_buf)).await {
                            Ok(Ok((n, src))) => {
                                let Some(frame) = parse_lifx_packet(&rx_buf[..n]) else {
                                    continue;
                                };
                                if frame.pkt_type != MSG_LIGHT_STATE || frame.payload.len() < 44 {
                                    continue;
                                }
                                let serial = target_to_serial(&frame.target);
                                let ext_id = format!("light:{serial}");
                                responded.insert(ext_id.clone());
                                missed_counts.insert(ext_id.clone(), 0);
                                if self.was_recently_commanded(&ext_id, Duration::from_secs(2)) {
                                    continue;
                                }

                                let hue = u16::from_le_bytes([frame.payload[0], frame.payload[1]]);
                                let sat = u16::from_le_bytes([frame.payload[2], frame.payload[3]]);
                                let bri = u16::from_le_bytes([frame.payload[4], frame.payload[5]]);
                                let kelvin = u16::from_le_bytes([frame.payload[6], frame.payload[7]]);
                                let power = u16::from_le_bytes([frame.payload[10], frame.payload[11]]);
                                let on = power > 0;
                                let ip_str = src.ip().to_string();

                                let room_name = self
                                    .bulbs
                                    .lock()
                                    .ok()
                                    .and_then(|mut m| {
                                        let entry = m.get_mut(&ext_id)?;
                                        entry.hue = hue;
                                        entry.sat = sat;
                                        entry.bri = bri;
                                        entry.kelvin = kelvin;
                                        entry.power = power;
                                        entry.addr = src;
                                        Some(entry.group_label.clone())
                                    })
                                    .unwrap_or_default();

                                let sig = lifx_state_sig(on, hue, sat, bri, kelvin, true, &ip_str);
                                if last_state.get(&ext_id) != Some(&sig) {
                                    last_state.insert(ext_id.clone(), sig);
                                    let patch = build_light_state_json(
                                        on, hue, sat, bri, kelvin, true, &room_name, &ip_str,
                                    );
                                    let _ = tx
                                        .send(ProviderEvent {
                                            external_resource_id: Some(ext_id),
                                            event_type: "light.updated".into(),
                                            state_patch: Some(patch),
                                            health: Some(ResourceHealth::Healthy),
                                            payload: json!({
                                                "serial": serial,
                                                "ip": ip_str,
                                                "on": on,
                                            }),
                                        })
                                        .await;
                                }
                            }
                            Err(_) if !retried_silent => continue,
                            _ => break,
                        }
                    }

                    // Before marking a bulb unreachable after 5 consecutive missed ticks (~20s /
                    // 10 unanswered unicast probes), run a targeted rediscovery sweep using live
                    // UniFi IPs in case the bulb moved VLANs or renewed DHCP!
                    let tracked_keys: Vec<String> = self
                        .bulbs
                        .lock()
                        .map(|m| m.keys().cloned().collect())
                        .unwrap_or_default();
                    let mut newly_missing: Vec<String> = Vec::new();
                    for ext_id in &tracked_keys {
                        if responded.contains(ext_id)
                            || self.was_recently_commanded(ext_id, Duration::from_secs(3))
                        {
                            continue;
                        }
                        let misses = missed_counts.entry(ext_id.clone()).or_insert(0);
                        *misses = misses.saturating_add(1);
                        if *misses == 5 {
                            newly_missing.push(ext_id.clone());
                        }
                    }

                    if !newly_missing.is_empty() {
                        let extra_ips = self.live_extra_ips();
                        if let Ok(fresh) = discover_lifx_bulbs(&cfg, &extra_ips, 1000).await {
                            for mut b in fresh {
                                let ext = format!("light:{}", b.serial);
                                let prev_cached = self
                                    .bulbs
                                    .lock()
                                    .ok()
                                    .and_then(|map| map.get(&ext).cloned());
                                if let Some(ref prev) = prev_cached {
                                    if !b.label_confirmed && !prev.label.trim().is_empty() {
                                        b.label = prev.label.clone();
                                    }
                                    if !b.group_confirmed && !prev.group_label.trim().is_empty() {
                                        b.group_label = prev.group_label.clone();
                                        b.group_id = prev.group_id.clone();
                                    }
                                }
                                if let Ok(ip) = b.ip.parse::<Ipv4Addr>()
                                    && let Some(target) = serial_to_target(&b.serial)
                                {
                                    let new_addr = SocketAddr::V4(SocketAddrV4::new(ip, b.port));
                                    responded.insert(ext.clone());
                                    missed_counts.insert(ext.clone(), 0);
                                    if !b.state_confirmed {
                                        if let Some(mut prev) = prev_cached {
                                            prev.addr = new_addr;
                                            self.cache_bulb(prev);
                                        }
                                        continue;
                                    }
                                    let hue = ((b.hue_deg / 360.0) * 65535.0).round() as u16;
                                    let sat = ((b.saturation_pct / 100.0) * 65535.0).round() as u16;
                                    let bri = ((b.brightness as f64 / 100.0) * 65535.0).round() as u16;
                                    let kelvin = b.kelvin.clamp(1500, 9000) as u16;
                                    self.cache_bulb(LifxBulbEndpoint {
                                        serial: b.serial.clone(),
                                        target,
                                        addr: new_addr,
                                        hue,
                                        sat,
                                        bri,
                                        kelvin,
                                        power: if b.on { 65535 } else { 0 },
                                        label: b.label.clone(),
                                        group_id: b.group_id.clone(),
                                        group_label: b.group_label.clone(),
                                    });
                                    let sig = lifx_state_sig(b.on, hue, sat, bri, kelvin, true, &b.ip);
                                    if last_state.get(&ext) != Some(&sig) {
                                        last_state.insert(ext.clone(), sig);
                                        let patch = build_light_state_json(
                                            b.on,
                                            hue,
                                            sat,
                                            bri,
                                            kelvin,
                                            true,
                                            &b.group_label,
                                            &b.ip,
                                        );
                                        let _ = tx
                                            .send(ProviderEvent {
                                                external_resource_id: Some(ext),
                                                event_type: "light.updated".into(),
                                                state_patch: Some(patch),
                                                health: Some(ResourceHealth::Healthy),
                                                payload: json!({
                                                    "serial": b.serial,
                                                    "ip": b.ip,
                                                    "on": b.on,
                                                }),
                                            })
                                            .await;
                                    }
                                }
                            }
                        }
                    }

                    for ext_id in newly_missing {
                        if responded.contains(&ext_id) {
                            continue;
                        }
                        last_state
                            .entry(ext_id.clone())
                            .and_modify(|prev| prev.5 = false)
                            .or_insert_with(|| lifx_state_sig(false, 0, 0, 0, 0, false, ""));
                        let _ = tx
                            .send(ProviderEvent {
                                external_resource_id: Some(ext_id),
                                event_type: "light.unreachable".into(),
                                state_patch: Some(json!({ "reachable": false, "on": false })),
                                health: Some(ResourceHealth::Unreachable),
                                payload: json!({ "reason": "udp_timeout" }),
                            })
                            .await;
                    }
                }
            }
        }
        Ok(())
    }

    async fn execute_command(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg: LifxConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let duration_ms = cfg.transition_ms.unwrap_or(100);
        let source: u32 = 0x5345_4e56;

        // Resolve target bulb(s): either a single `light:<serial>` or a `group:<gid>` room!
        let mut target_eps: Vec<LifxBulbEndpoint> = Vec::new();
        let is_group = external_resource_id.starts_with("group:");

        if is_group {
            let mut member_exts = self
                .group_members
                .lock()
                .ok()
                .and_then(|gm| gm.get(external_resource_id).cloned())
                .unwrap_or_default();

            // Merge authoritative Sentinel DB group members (recovers bulbs whose UDP GetGroup
            // timed out or had `lifx_group_confirmed=false` during discovery).
            let mut db_hints: HashMap<String, (String, Ipv4Addr, u16, String)> = HashMap::new();
            if let Some(arr) = input
                .get("_sentinel_group_members")
                .and_then(Value::as_array)
            {
                for item in arr {
                    let Some(ext) = item.get("external_id").and_then(Value::as_str) else {
                        continue;
                    };
                    if !member_exts.iter().any(|existing| existing == ext) {
                        member_exts.push(ext.to_string());
                    }
                    if let (Some(serial), Some(ip_s)) = (
                        item.get("serial").and_then(Value::as_str),
                        item.get("ip").and_then(Value::as_str),
                    ) && let Ok(ip) = ip_s.parse::<Ipv4Addr>()
                    {
                        let port = item
                            .get("port")
                            .and_then(Value::as_u64)
                            .and_then(|p| u16::try_from(p).ok())
                            .unwrap_or(LIFX_PORT);
                        let label = item
                            .get("label")
                            .and_then(Value::as_str)
                            .unwrap_or(serial)
                            .to_string();
                        db_hints.insert(ext.to_string(), (serial.to_string(), ip, port, label));
                    }
                }
            }

            let resolve_group_eps = |exts: &[String]| -> Vec<LifxBulbEndpoint> {
                let mut resolved = Vec::new();
                let cached = self
                    .bulbs
                    .lock()
                    .ok()
                    .map(|m| m.clone())
                    .unwrap_or_default();
                for mext in exts {
                    if let Some(ep) = cached.get(mext) {
                        let mut ep = ep.clone();
                        // If UniFi / gateway reports a fresh live IP (e.g. after VLAN move), update cached socket immediately
                        if let Some((_, hint_ip, hint_port, _)) = db_hints.get(mext) {
                            let hint_addr = SocketAddr::V4(SocketAddrV4::new(*hint_ip, *hint_port));
                            if ep.addr != hint_addr {
                                ep.addr = hint_addr;
                                self.cache_bulb(ep.clone());
                            }
                        }
                        resolved.push(ep);
                    } else if let Some((serial, ip, port, label)) = db_hints.get(mext)
                        && let Some(target) = serial_to_target(serial)
                    {
                        let ep = LifxBulbEndpoint {
                            serial: serial.clone(),
                            target,
                            addr: SocketAddr::V4(SocketAddrV4::new(*ip, *port)),
                            hue: 0,
                            sat: 0,
                            bri: 65535,
                            kelvin: 3500,
                            power: 0,
                            label: label.clone(),
                            group_id: external_resource_id
                                .strip_prefix("group:")
                                .unwrap_or("")
                                .to_string(),
                            group_label: String::new(),
                        };
                        self.cache_bulb(ep.clone());
                        resolved.push(ep);
                    }
                }
                resolved
            };

            target_eps = resolve_group_eps(&member_exts);
            if target_eps.is_empty() {
                // Lazy rediscovery if cache wasn't primed yet
                let _ = self
                    .discover_and_sync(IntegrationInstanceId::new(), config)
                    .await;
                if let Some(fresh) = self
                    .group_members
                    .lock()
                    .ok()
                    .and_then(|gm| gm.get(external_resource_id).cloned())
                {
                    for f in fresh {
                        if !member_exts.iter().any(|existing| existing == &f) {
                            member_exts.push(f);
                        }
                    }
                }
                target_eps = resolve_group_eps(&member_exts);
            }

            if !member_exts.is_empty() {
                self.update_group_membership(external_resource_id, &member_exts);
            }
        } else {
            let hint_ep = input.get("_sentinel_bulb_hint").and_then(|hint| {
                let serial = hint.get("serial").and_then(Value::as_str)?;
                let ip = hint
                    .get("ip")
                    .and_then(Value::as_str)?
                    .parse::<Ipv4Addr>()
                    .ok()?;
                let target = serial_to_target(serial)?;
                let port = hint
                    .get("port")
                    .and_then(Value::as_u64)
                    .and_then(|p| u16::try_from(p).ok())
                    .unwrap_or(LIFX_PORT);
                let live_lan = hint
                    .get("live_lan")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let label = hint
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or(serial)
                    .to_string();
                Some((
                    live_lan,
                    LifxBulbEndpoint {
                        serial: serial.to_string(),
                        target,
                        addr: SocketAddr::V4(SocketAddrV4::new(ip, port)),
                        hue: 0,
                        sat: 0,
                        bri: 65535,
                        kelvin: 3500,
                        power: 0,
                        label,
                        group_id: String::new(),
                        group_label: String::new(),
                    },
                ))
            });

            if let Some(mut ep) = self
                .bulbs
                .lock()
                .ok()
                .and_then(|m| m.get(external_resource_id).cloned())
            {
                // If live gateway LAN telemetry reports the bulb moved to a new IP (e.g. IoT VLAN),
                // heal the cached socket address immediately before sending UDP packets!
                if let Some((true, ref fresh)) = hint_ep
                    && ep.addr != fresh.addr
                {
                    ep.addr = fresh.addr;
                    self.cache_bulb(ep.clone());
                }
                target_eps.push(ep);
            } else if let Some((_, ep)) = hint_ep {
                self.cache_bulb(ep.clone());
                target_eps.push(ep);
            } else {
                let _ = self
                    .discover_and_sync(IntegrationInstanceId::new(), config)
                    .await;
                if let Some(ep) = self
                    .bulbs
                    .lock()
                    .ok()
                    .and_then(|m| m.get(external_resource_id).cloned())
                {
                    target_eps.push(ep);
                }
            }
        }

        if target_eps.is_empty() {
            return Err(IntegrationError::ConnectionFailed(format!(
                "LIFX bulb or room '{external_resource_id}' not found on LAN (check bulb power or IoT subnet config)"
            )));
        }

        let mut patch = serde_json::Map::new();

        match command_name {
            "switch.set_state" => {
                let on = input
                    .get("on")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'on'".into()))?;
                let level: u16 = if on { 65535 } else { 0 };
                let mut payload = Vec::with_capacity(6);
                payload.extend_from_slice(&level.to_le_bytes());
                payload.extend_from_slice(&duration_ms.to_le_bytes());

                self.record_recent_command(external_resource_id, on);
                let mut batch = Vec::with_capacity(target_eps.len());
                for ep in &target_eps {
                    self.record_recent_command(&format!("light:{}", ep.serial), on);
                    let pkt = build_lifx_packet(
                        MSG_SET_LIGHT_POWER,
                        false,
                        ep.target,
                        source,
                        10,
                        false,
                        false,
                        &payload,
                    );
                    batch.push((ep.addr, pkt));
                }
                send_lifx_udp_batch(batch).await?;
                if let Ok(mut map) = self.bulbs.lock() {
                    for ep in &target_eps {
                        if let Some(entry) = map.get_mut(&format!("light:{}", ep.serial)) {
                            entry.power = level;
                        }
                    }
                }
                patch.insert("on".into(), json!(on));
            }
            "light.set_brightness" => {
                let brightness = input
                    .get("brightness")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'brightness'".into()))?
                    .clamp(0, 100);
                let on = brightness > 0;
                let bri_u16 = ((brightness as f64 / 100.0) * 65535.0).round() as u16;
                let level: u16 = if on { 65535 } else { 0 };
                self.record_recent_command(external_resource_id, on);

                let mut batch = Vec::with_capacity(target_eps.len() * 2);
                for ep in &target_eps {
                    self.record_recent_command(&format!("light:{}", ep.serial), on);
                    if on {
                        let mut c_payload = Vec::with_capacity(13);
                        c_payload.push(0);
                        c_payload.extend_from_slice(&ep.hue.to_le_bytes());
                        c_payload.extend_from_slice(&ep.sat.to_le_bytes());
                        c_payload.extend_from_slice(&bri_u16.to_le_bytes());
                        let safe_kelvin = if ep.kelvin >= 1500 {
                            ep.kelvin.clamp(1500, 9000)
                        } else {
                            3500
                        };
                        c_payload.extend_from_slice(&safe_kelvin.to_le_bytes());
                        c_payload.extend_from_slice(&duration_ms.to_le_bytes());
                        let cpkt = build_lifx_packet(
                            MSG_SET_COLOR,
                            false,
                            ep.target,
                            source,
                            11,
                            false,
                            false,
                            &c_payload,
                        );
                        batch.push((ep.addr, cpkt));
                    }
                    let mut p_payload = Vec::with_capacity(6);
                    p_payload.extend_from_slice(&level.to_le_bytes());
                    p_payload.extend_from_slice(&duration_ms.to_le_bytes());
                    let ppkt = build_lifx_packet(
                        MSG_SET_LIGHT_POWER,
                        false,
                        ep.target,
                        source,
                        12,
                        false,
                        false,
                        &p_payload,
                    );
                    batch.push((ep.addr, ppkt));
                }
                send_lifx_udp_batch(batch).await?;
                if let Ok(mut map) = self.bulbs.lock() {
                    for ep in &target_eps {
                        if let Some(entry) = map.get_mut(&format!("light:{}", ep.serial)) {
                            entry.power = level;
                            if on {
                                entry.bri = bri_u16;
                            }
                        }
                    }
                }
                patch.insert("on".into(), json!(on));
                patch.insert("brightness".into(), json!(brightness));
            }
            "light.set_color_temp" => {
                let k = input
                    .get("color_temp_k")
                    .and_then(Value::as_i64)
                    .or_else(|| {
                        input
                            .get("mirek")
                            .and_then(Value::as_i64)
                            .filter(|&m| m > 0)
                            .map(|m| 1_000_000 / m)
                    })
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig("provide color_temp_k or mirek".into())
                    })?
                    .clamp(1500, 9000) as u16;
                let opt_bri = input.get("brightness").and_then(Value::as_i64);
                self.record_recent_command(external_resource_id, true);

                let mut batch = Vec::with_capacity(target_eps.len() * 2);
                let mut updated_bris = Vec::with_capacity(target_eps.len());
                for ep in &target_eps {
                    self.record_recent_command(&format!("light:{}", ep.serial), true);
                    let bri_u16 = opt_bri
                        .map(|b| ((b.clamp(1, 100) as f64 / 100.0) * 65535.0).round() as u16)
                        .unwrap_or_else(|| if ep.bri > 0 { ep.bri } else { 65535 });
                    updated_bris.push((ep.serial.clone(), bri_u16));
                    let mut c_payload = Vec::with_capacity(13);
                    c_payload.push(0);
                    c_payload.extend_from_slice(&0u16.to_le_bytes()); // hue=0
                    c_payload.extend_from_slice(&0u16.to_le_bytes()); // sat=0 (pure white CT)
                    c_payload.extend_from_slice(&bri_u16.to_le_bytes());
                    c_payload.extend_from_slice(&k.to_le_bytes());
                    c_payload.extend_from_slice(&duration_ms.to_le_bytes());
                    let cpkt = build_lifx_packet(
                        MSG_SET_COLOR,
                        false,
                        ep.target,
                        source,
                        13,
                        false,
                        false,
                        &c_payload,
                    );
                    batch.push((ep.addr, cpkt));

                    let mut p_payload = Vec::with_capacity(6);
                    p_payload.extend_from_slice(&65535u16.to_le_bytes());
                    p_payload.extend_from_slice(&duration_ms.to_le_bytes());
                    let ppkt = build_lifx_packet(
                        MSG_SET_LIGHT_POWER,
                        false,
                        ep.target,
                        source,
                        14,
                        false,
                        false,
                        &p_payload,
                    );
                    batch.push((ep.addr, ppkt));
                }
                send_lifx_udp_batch(batch).await?;
                if let Ok(mut map) = self.bulbs.lock() {
                    for (serial, bri_u16) in updated_bris {
                        if let Some(entry) = map.get_mut(&format!("light:{serial}")) {
                            entry.sat = 0;
                            entry.kelvin = k;
                            entry.bri = bri_u16;
                            entry.power = 65535;
                        }
                    }
                }
                patch.insert("on".into(), json!(true));
                patch.insert("color_mode".into(), json!("ct"));
                patch.insert("color_temp_k".into(), json!(k));
                patch.insert("xy".into(), Value::Null);
                if let Some(b) = opt_bri {
                    patch.insert("brightness".into(), json!(b.clamp(1, 100)));
                }
            }
            "light.set_color" => {
                let h = input
                    .get("hue")
                    .and_then(Value::as_f64)
                    .unwrap_or(30.0)
                    .rem_euclid(360.0);
                let s = input
                    .get("saturation")
                    .and_then(Value::as_f64)
                    .unwrap_or(90.0)
                    .clamp(0.0, 100.0);
                let opt_bri = input.get("brightness").and_then(Value::as_i64);
                let hue_u16 = ((h / 360.0) * 65535.0).round() as u16;
                let sat_u16 = ((s / 100.0) * 65535.0).round() as u16;
                self.record_recent_command(external_resource_id, true);

                let mut batch = Vec::with_capacity(target_eps.len() * 2);
                let mut updated_bris = Vec::with_capacity(target_eps.len());
                for ep in &target_eps {
                    self.record_recent_command(&format!("light:{}", ep.serial), true);
                    let bri_u16 = opt_bri
                        .map(|b| ((b.clamp(1, 100) as f64 / 100.0) * 65535.0).round() as u16)
                        .unwrap_or_else(|| if ep.bri > 0 { ep.bri } else { 65535 });
                    updated_bris.push((ep.serial.clone(), bri_u16));
                    let mut c_payload = Vec::with_capacity(13);
                    c_payload.push(0);
                    c_payload.extend_from_slice(&hue_u16.to_le_bytes());
                    c_payload.extend_from_slice(&sat_u16.to_le_bytes());
                    c_payload.extend_from_slice(&bri_u16.to_le_bytes());
                    c_payload.extend_from_slice(&3500u16.to_le_bytes());
                    c_payload.extend_from_slice(&duration_ms.to_le_bytes());
                    let cpkt = build_lifx_packet(
                        MSG_SET_COLOR,
                        false,
                        ep.target,
                        source,
                        15,
                        false,
                        false,
                        &c_payload,
                    );
                    batch.push((ep.addr, cpkt));

                    let mut p_payload = Vec::with_capacity(6);
                    p_payload.extend_from_slice(&65535u16.to_le_bytes());
                    p_payload.extend_from_slice(&duration_ms.to_le_bytes());
                    let ppkt = build_lifx_packet(
                        MSG_SET_LIGHT_POWER,
                        false,
                        ep.target,
                        source,
                        16,
                        false,
                        false,
                        &p_payload,
                    );
                    batch.push((ep.addr, ppkt));
                }
                send_lifx_udp_batch(batch).await?;
                if let Ok(mut map) = self.bulbs.lock() {
                    for (serial, bri_u16) in updated_bris {
                        if let Some(entry) = map.get_mut(&format!("light:{serial}")) {
                            entry.hue = hue_u16;
                            entry.sat = sat_u16;
                            entry.bri = bri_u16;
                            entry.power = 65535;
                        }
                    }
                }
                let (x, y) = hsv_to_cie_xy(h, s);
                patch.insert("on".into(), json!(true));
                patch.insert("color_mode".into(), json!("xy"));
                patch.insert("hue".into(), json!(h.round()));
                patch.insert("saturation".into(), json!(s.round()));
                patch.insert("xy".into(), json!({ "x": x, "y": y }));
                if let Some(b) = opt_bri {
                    patch.insert("brightness".into(), json!(b.clamp(1, 100)));
                }
            }
            "scene.activate" => {
                let scene_id = input
                    .get("scene_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'scene_id'".into()))?;
                let (hue_u16, sat_u16, bri_u16, kelvin) =
                    scene_hsbk(scene_id).ok_or_else(|| {
                        IntegrationError::InvalidConfig(format!("unknown LIFX scene '{scene_id}'"))
                    })?;
                self.record_recent_command(external_resource_id, true);

                let mut batch = Vec::with_capacity(target_eps.len() * 2);
                for ep in &target_eps {
                    self.record_recent_command(&format!("light:{}", ep.serial), true);
                    let mut c_payload = Vec::with_capacity(13);
                    c_payload.push(0);
                    c_payload.extend_from_slice(&hue_u16.to_le_bytes());
                    c_payload.extend_from_slice(&sat_u16.to_le_bytes());
                    c_payload.extend_from_slice(&bri_u16.to_le_bytes());
                    c_payload.extend_from_slice(&kelvin.to_le_bytes());
                    c_payload.extend_from_slice(&200u32.to_le_bytes());
                    let cpkt = build_lifx_packet(
                        MSG_SET_COLOR,
                        false,
                        ep.target,
                        source,
                        17,
                        false,
                        false,
                        &c_payload,
                    );
                    batch.push((ep.addr, cpkt));

                    let mut p_payload = Vec::with_capacity(6);
                    p_payload.extend_from_slice(&65535u16.to_le_bytes());
                    p_payload.extend_from_slice(&200u32.to_le_bytes());
                    let ppkt = build_lifx_packet(
                        MSG_SET_LIGHT_POWER,
                        false,
                        ep.target,
                        source,
                        18,
                        false,
                        false,
                        &p_payload,
                    );
                    batch.push((ep.addr, ppkt));
                }
                send_lifx_udp_batch(batch).await?;
                if let Ok(mut map) = self.bulbs.lock() {
                    for ep in &target_eps {
                        if let Some(entry) = map.get_mut(&format!("light:{}", ep.serial)) {
                            entry.hue = hue_u16;
                            entry.sat = sat_u16;
                            entry.bri = bri_u16;
                            entry.kelvin = kelvin;
                            entry.power = 65535;
                        }
                    }
                }
                let bri_pct = ((bri_u16 as f64 / 65535.0) * 100.0).round() as i64;
                patch.insert("on".into(), json!(true));
                patch.insert("brightness".into(), json!(bri_pct));
                patch.insert("active_scene".into(), json!(scene_id));
                if sat_u16 > 3000 {
                    let h = (hue_u16 as f64 / 65535.0) * 360.0;
                    let s = (sat_u16 as f64 / 65535.0) * 100.0;
                    let (x, y) = hsv_to_cie_xy(h, s);
                    patch.insert("color_mode".into(), json!("xy"));
                    patch.insert("xy".into(), json!({ "x": x, "y": y }));
                } else {
                    patch.insert("color_mode".into(), json!("ct"));
                    patch.insert("color_temp_k".into(), json!(kelvin));
                    patch.insert("xy".into(), Value::Null);
                }
            }
            "light.identify" => {
                // Visual identify pulse (transient sine flash that restores exact original state)
                let mut payload = Vec::with_capacity(21);
                payload.push(0); // reserved
                payload.push(1); // transient = true
                payload.extend_from_slice(&0u16.to_le_bytes()); // hue
                payload.extend_from_slice(&0u16.to_le_bytes()); // sat (white)
                payload.extend_from_slice(&65535u16.to_le_bytes()); // full brightness
                payload.extend_from_slice(&4000u16.to_le_bytes()); // crisp white 4000K
                payload.extend_from_slice(&550u32.to_le_bytes()); // 550ms per cycle
                payload.extend_from_slice(&2.0f32.to_le_bytes()); // 2 pulses
                payload.extend_from_slice(&0i16.to_le_bytes()); // 50% duty
                payload.push(1); // SINE waveform

                for ep in &target_eps {
                    let was_off = ep.power == 0;
                    if was_off {
                        let mut on_p = Vec::with_capacity(6);
                        on_p.extend_from_slice(&65535u16.to_le_bytes());
                        on_p.extend_from_slice(&120u32.to_le_bytes());
                        let on_pkt = build_lifx_packet(
                            MSG_SET_LIGHT_POWER,
                            false,
                            ep.target,
                            source,
                            21,
                            false,
                            false,
                            &on_p,
                        );
                        let _ = send_lifx_udp(ep.addr, &on_pkt, None).await;
                    }
                    let pkt = build_lifx_packet(
                        MSG_SET_WAVEFORM,
                        false,
                        ep.target,
                        source,
                        22,
                        false,
                        false,
                        &payload,
                    );
                    send_lifx_udp(ep.addr, &pkt, None).await?;
                    if was_off {
                        let addr = ep.addr;
                        let target = ep.target;
                        tokio::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(1200)).await;
                            let mut off_p = Vec::with_capacity(6);
                            off_p.extend_from_slice(&0u16.to_le_bytes());
                            off_p.extend_from_slice(&200u32.to_le_bytes());
                            let off_pkt = build_lifx_packet(
                                MSG_SET_LIGHT_POWER,
                                false,
                                target,
                                source,
                                23,
                                false,
                                false,
                                &off_p,
                            );
                            let _ = send_lifx_udp(addr, &off_pkt, None).await;
                        });
                    }
                }
                return Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({ "identified": true }),
                });
            }
            "light.set_label" => {
                let name = input
                    .get("name")
                    .or_else(|| input.get("label"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'name'".into()))?;
                let payload = encode_cstr32(name);
                for ep in &target_eps {
                    let pkt = build_lifx_packet(
                        MSG_SET_LABEL,
                        false,
                        ep.target,
                        source,
                        19,
                        true,
                        false,
                        &payload,
                    );
                    let ext = format!("light:{}", ep.serial);
                    if send_lifx_udp(ep.addr, &pkt, Some(MSG_ACKNOWLEDGEMENT))
                        .await
                        .is_err()
                    {
                        // Self-heal if bulb changed IP (e.g. after moving to IoT VLAN)
                        let _ = self
                            .discover_and_sync(IntegrationInstanceId::new(), config)
                            .await;
                        let retry_addr = self
                            .bulbs
                            .lock()
                            .ok()
                            .and_then(|m| m.get(&ext).map(|e| e.addr))
                            .unwrap_or(ep.addr);
                        let _ = send_lifx_udp(retry_addr, &pkt, Some(MSG_ACKNOWLEDGEMENT)).await?;
                    }
                    self.record_recent_identity(&ext, Some(name.to_string()), None);
                    if let Ok(mut map) = self.bulbs.lock()
                        && let Some(entry) = map.get_mut(&ext)
                    {
                        entry.label = name.to_string();
                    }
                }
                return Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({ "name": name }),
                });
            }
            "light.set_room" => {
                let clear_room = input
                    .get("clear_room")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let room_name = input
                    .get("room_name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if room_name.is_empty() && !clear_room {
                    return Err(IntegrationError::InvalidConfig(
                        "room_name cannot be empty unless clear_room is true".into(),
                    ));
                }
                let effective_room = if clear_room { "" } else { room_name };
                let group_bytes = if effective_room.is_empty() {
                    [0u8; 16]
                } else {
                    room_name_to_group_bytes(effective_room)
                };
                let label_bytes = encode_cstr32(effective_room);
                let updated_at_ns = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_nanos() as u64)
                    .unwrap_or(0);
                let mut payload = Vec::with_capacity(56);
                payload.extend_from_slice(&group_bytes);
                payload.extend_from_slice(&label_bytes);
                payload.extend_from_slice(&updated_at_ns.to_le_bytes());

                let group_hex = bytes16_to_hex(&group_bytes);
                for ep in &target_eps {
                    let pkt = build_lifx_packet(
                        MSG_SET_GROUP,
                        false,
                        ep.target,
                        source,
                        20,
                        true,
                        false,
                        &payload,
                    );
                    let ext = format!("light:{}", ep.serial);
                    if send_lifx_udp(ep.addr, &pkt, Some(MSG_ACKNOWLEDGEMENT))
                        .await
                        .is_err()
                    {
                        // Self-heal if bulb changed IP (e.g. after moving to IoT VLAN)
                        let _ = self
                            .discover_and_sync(IntegrationInstanceId::new(), config)
                            .await;
                        let retry_addr = self
                            .bulbs
                            .lock()
                            .ok()
                            .and_then(|m| m.get(&ext).map(|e| e.addr))
                            .unwrap_or(ep.addr);
                        let _ = send_lifx_udp(retry_addr, &pkt, Some(MSG_ACKNOWLEDGEMENT)).await?;
                    }
                    self.record_recent_identity(
                        &ext,
                        None,
                        Some((group_hex.clone(), effective_room.to_string())),
                    );
                    if let Ok(mut map) = self.bulbs.lock()
                        && let Some(entry) = map.get_mut(&ext)
                    {
                        entry.group_id = group_hex.clone();
                        entry.group_label = effective_room.to_string();
                    }
                }
                patch.insert("room_name".into(), json!(effective_room));
            }
            other => return Err(IntegrationError::UnsupportedCommand(other.to_string())),
        }

        if !is_group {
            patch.insert("reachable".into(), json!(true));
        }
        let patch_val = Value::Object(patch);
        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(patch_val.clone()),
            output: json!({ "applied": patch_val }),
        })
    }
}

/// Builds a binary LIFX `SetAccessPoint` (type 305) packet targeting either a specific bulb
/// over LAN (`tagged = false`) or a factory-new bulb in SoftAP mode (`tagged = true`).
///
/// Security values: `1` = Open, `2` = WEP, `3` = WPA_TKIP, `4` = WPA_AES, `5` = WPA2_AES (default), `6` = WPA2_TKIP.
#[must_use]
pub fn build_set_access_point_packet_for_target(
    target: [u8; 8],
    tagged: bool,
    ssid: &str,
    password: &str,
    security: u8,
) -> Vec<u8> {
    let mut payload = Vec::with_capacity(98);
    // Interface: 2 = Station (connect bulb to home/IoT Wi-Fi AP)
    payload.push(2u8);
    // 32-byte null-padded SSID
    let mut ssid_buf = [0u8; 32];
    let ssid_bytes = ssid.as_bytes();
    let ssid_len = ssid_bytes.len().min(32);
    ssid_buf[..ssid_len].copy_from_slice(&ssid_bytes[..ssid_len]);
    payload.extend_from_slice(&ssid_buf);
    // 64-byte null-padded Wi-Fi passphrase
    let mut pass_buf = [0u8; 64];
    let pass_bytes = password.as_bytes();
    let pass_len = pass_bytes.len().min(64);
    pass_buf[..pass_len].copy_from_slice(&pass_bytes[..pass_len]);
    payload.extend_from_slice(&pass_buf);
    // 1-byte security protocol (5 = WPA2_AES)
    payload.push(if security == 0 { 5 } else { security });

    build_lifx_packet(
        MSG_SET_ACCESS_POINT,
        tagged,
        target,
        0x5345_4e54,
        1,
        true,
        false,
        &payload,
    )
}

/// Builds a broadcast/SoftAP LIFX `SetAccessPoint` (type 305) packet for `172.16.0.1:56700`.
#[must_use]
pub fn build_set_access_point_packet(ssid: &str, password: &str, security: u8) -> Vec<u8> {
    build_set_access_point_packet_for_target([0u8; 8], true, ssid, password, security)
}

/// Attempts to move an existing LIFX bulb to a new Wi-Fi SSID (e.g. IoT VLAN) over LAN UDP 56700
/// using LIFX `SetAccessPoint` (type 305) and listens for an explicit LIFX `Acknowledgement` (type 45).
/// When targeting SoftAP (`172.16.0.1`), also attempts TCP 56700.
pub async fn migrate_lifx_bulb_wifi(
    serial: Option<&str>,
    bulb_ip: Option<&str>,
    ssid: &str,
    password: &str,
    security: u8,
) -> IntegrationResult<Value> {
    let clean_ssid = ssid.trim();
    if clean_ssid.is_empty() || clean_ssid.len() > 32 {
        return Err(IntegrationError::InvalidConfig(
            "Wi-Fi SSID must be 1–32 bytes".into(),
        ));
    }
    if password.len() > 64 {
        return Err(IntegrationError::InvalidConfig(
            "Wi-Fi passphrase must be at most 64 bytes".into(),
        ));
    }
    let ip_str = bulb_ip
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("172.16.0.1");
    let ip: Ipv4Addr = ip_str
        .parse()
        .map_err(|_| IntegrationError::InvalidConfig(format!("invalid bulb IP '{ip_str}'")))?;
    let is_softap = ip_str == "172.16.0.1";
    let target = serial.and_then(serial_to_target).unwrap_or([0u8; 8]);
    let tagged = target == [0u8; 8];
    let addr = SocketAddr::V4(SocketAddrV4::new(ip, LIFX_PORT));
    let pkt =
        build_set_access_point_packet_for_target(target, tagged, clean_ssid, password, security);

    let mut acknowledged = false;
    let mut moved_live = false;
    let mut bulb_unreachable = false;
    let mut transport = "udp";

    if is_softap {
        match tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(addr))
            .await
        {
            Ok(Ok(mut stream)) => {
                use tokio::io::AsyncWriteExt;
                stream
                    .write_all(&pkt)
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                let _ = stream.flush().await;
                transport = "tcp";
                acknowledged = true;
                moved_live = true;
            }
            _ => {
                if let Ok(Some(_)) = send_lifx_udp(addr, &pkt, Some(MSG_ACKNOWLEDGEMENT)).await {
                    acknowledged = true;
                    moved_live = true;
                }
            }
        }
    } else {
        // First verify the bulb is actually powered on & reachable on LAN before attempting Wi-Fi transfer
        let ping_pkt = build_lifx_packet(
            MSG_GET_SERVICE,
            tagged,
            target,
            0x5345_4e54,
            0,
            false,
            true,
            &[],
        );
        let online_before = matches!(
            send_lifx_udp(addr, &ping_pkt, Some(MSG_STATE_SERVICE)).await,
            Ok(Some(_))
        );
        if !online_before {
            bulb_unreachable = true;
        } else {
            let got_ack = matches!(
                send_lifx_udp(addr, &pkt, Some(MSG_ACKNOWLEDGEMENT)).await,
                Ok(Some(_))
            );
            acknowledged = got_ack;
            // LIFX firmware 2.80+ / 4.x sends a generic frame ACK (type 45) even when it ignores
            // unencrypted LAN SetAccessPoint (type 305) for security. Verify whether the bulb
            // actually disconnected/rebooted off its old IP instead of reporting a false success!
            if got_ack {
                tokio::time::sleep(Duration::from_millis(1800)).await;
                let still_on_old_ip = matches!(
                    send_lifx_udp(addr, &ping_pkt, Some(MSG_STATE_SERVICE)).await,
                    Ok(Some(_))
                );
                moved_live = !still_on_old_ip;
            }
        }
    }

    let note = if bulb_unreachable {
        format!(
            "Bulb is powered off or unreachable at {ip_str} — a bulb flipped off at the switch has no Wi-Fi radio. Turn power on first, or power-cycle it 5× to enter LIFX-XXXXXX SoftAP setup mode (Sentinel already saved your IoT subnet)."
        )
    } else if moved_live {
        format!(
            "Bulb accepted '{clean_ssid}' and is rebooting onto the new Wi-Fi! Sentinel will reconnect automatically in ~10s."
        )
    } else if is_softap {
        format!(
            "Could not reach LIFX SoftAP at {ip_str}:56700 from this server. Join the bulb's LIFX-XXXXXX Wi-Fi on a Mac/laptop and run the 1-tap SoftAP command."
        )
    } else {
        format!(
            "LIFX firmware 4.x blocks Wi-Fi changes over regular LAN UDP for security (the bulb stayed on {ip_str}). Power-cycle it 5× until it flashes to enter LIFX-XXXXXX SoftAP mode, then run the 1-tap command below — Sentinel already saved your IoT subnet so its Name, Room & Apple Home ID stay intact."
        )
    };

    Ok(json!({
        "provisioned": moved_live,
        "acknowledged": moved_live,
        "frame_acked": acknowledged,
        "bulb_unreachable": bulb_unreachable,
        "needs_softap": !moved_live,
        "ssid": clean_ssid,
        "bulb_ip": ip.to_string(),
        "transport": transport,
        "note": note,
    }))
}

/// Sends a LIFX `SetAccessPoint` packet directly to a bulb in SoftAP mode (`172.16.0.1:56700`).
pub async fn provision_lifx_softap_wifi(
    ssid: &str,
    password: &str,
    security: u8,
    bulb_ap_ip: Option<&str>,
) -> IntegrationResult<Value> {
    migrate_lifx_bulb_wifi(None, bulb_ap_ip, ssid, password, security).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifx_packet_roundtrips_cleanly() {
        let Some(target) = serial_to_target("d073d5112233") else {
            panic!("valid LIFX serial must parse");
        };
        let pkt = build_lifx_packet(
            MSG_SET_LIGHT_POWER,
            false,
            target,
            0x1234_5678,
            7,
            true,
            false,
            &[0xff, 0xff, 0xdc, 0x00, 0x00, 0x00],
        );
        assert_eq!(pkt.len(), LIFX_HEADER_LEN + 6);
        let Some(parsed) = parse_lifx_packet(&pkt) else {
            panic!("valid LIFX packet must parse");
        };
        assert_eq!(parsed.pkt_type, MSG_SET_LIGHT_POWER);
        assert_eq!(target_to_serial(&parsed.target), "d073d5112233");
        assert_eq!(parsed.payload, vec![0xff, 0xff, 0xdc, 0x00, 0x00, 0x00]);
    }

    #[test]
    fn matter_qr_and_manual_codes_decode() {
        // Official Matter spec test QR payload ("MT:Y.K9042C00KA0648G00": VID 0xFFF1, PID 0x8000, Disc 3840, PIN 20202021)
        let qr = parse_matter_qr_payload("MT:Y.K9042C00KA0648G00");
        assert!(qr.valid);
        assert_eq!(qr.kind, "matter_qr");
        assert_eq!(qr.vendor_id, Some(0xFFF1));
        assert_eq!(qr.product_id, Some(0x8000));
        assert_eq!(qr.discriminator, Some(3840));
        assert_eq!(qr.passcode, Some(20202021));
        assert!(
            !qr.notes
                .contains("Add the bulb to Wi-Fi once via Apple Home")
        );

        let manual = parse_matter_qr_payload("3497-011-2332");
        assert!(manual.valid);
        assert_eq!(manual.kind, "matter_manual_code");
        assert_eq!(
            manual.formatted_manual_code.as_deref(),
            Some("3497-011-2332")
        );
    }

    #[test]
    fn lifx_state_sig_detects_ip_and_reachability_transitions() {
        let offline = lifx_state_sig(true, 1000, 2000, 65535, 3000, false, "192.168.1.227");
        let back_online_same_ip =
            lifx_state_sig(true, 1000, 2000, 65535, 3000, true, "192.168.1.227");
        let moved_vlan_ip = lifx_state_sig(true, 1000, 2000, 65535, 3000, true, "192.168.20.227");
        assert_ne!(offline, back_online_same_ip);
        assert_ne!(back_online_same_ip, moved_vlan_ip);
    }

    #[test]
    fn room_name_hashes_deterministically_case_insensitive() {
        assert_eq!(
            room_name_to_group_bytes("Master"),
            room_name_to_group_bytes("  master ")
        );
    }

    #[test]
    fn set_access_point_packet_has_exact_lifx_softap_layout() {
        let pkt = build_set_access_point_packet("HomeIoT", "supersecret", 5);
        assert_eq!(pkt.len(), LIFX_HEADER_LEN + 98);
        let Some(parsed) = parse_lifx_packet(&pkt) else {
            panic!("SetAccessPoint packet must parse");
        };
        assert_eq!(parsed.pkt_type, MSG_SET_ACCESS_POINT);
        assert_eq!(parsed.payload[0], 2); // Station interface
        assert_eq!(&parsed.payload[1..8], b"HomeIoT");
        assert_eq!(parsed.payload[8], 0);
        assert_eq!(&parsed.payload[33..44], b"supersecret");
        assert_eq!(parsed.payload[97], 5); // WPA2_AES
    }

    fn make_existing_resource(
        external_id: &str,
        name: &str,
        kind: ResourceKind,
        metadata: BTreeMap<String, Value>,
    ) -> Resource {
        Resource {
            id: sentinel_core::ResourceId::new(),
            integration_instance_id: IntegrationInstanceId::new(),
            external_id: external_id.into(),
            name: name.into(),
            kind,
            manufacturer: Some("LIFX".into()),
            model: Some("LIFX A19".into()),
            firmware_version: None,
            health: ResourceHealth::Healthy,
            trust_state: sentinel_core::TrustState::Authorized,
            apple_home_mode: AppleHomeMode::NativeDirect,
            capabilities: vec![],
            state: json!({ "ip": "192.168.20.42" }),
            metadata,
            last_seen_at: None,
            created_at: chrono::Utc::now(),
            updated_at: chrono::Utc::now(),
        }
    }

    #[test]
    fn reconcile_discovery_preserves_identity_enriches_wifi_and_prunes_empty_groups() {
        let provider = LifxProvider::new();
        let mut prev_meta = BTreeMap::new();
        prev_meta.insert("lifx_serial".into(), json!("d073d5aa1122"));
        prev_meta.insert("lifx_ip".into(), json!("192.168.20.42"));
        prev_meta.insert("lifx_group_id".into(), json!("grp-1"));
        prev_meta.insert("sentinel_room_cleared".into(), json!(true));

        let existing_light = make_existing_resource(
            "light:d073d5aa1122",
            "Saved Desk Lamp",
            ResourceKind::Light,
            prev_meta,
        );
        let mut old_group_meta = BTreeMap::new();
        old_group_meta.insert("lifx_group_id".into(), json!("grp-1"));
        old_group_meta.insert(
            "member_light_external_ids".into(),
            json!(["light:d073d5aa1122"]),
        );
        let existing_group = make_existing_resource(
            "group:grp-1",
            "Office",
            ResourceKind::LightGroup,
            old_group_meta,
        );

        let lan_clients = vec![NormalizedLanClient {
            mac: "D0:73:D5:AA:11:22".into(),
            ip: Some("192.168.20.42".into()),
            hostname: Some("lifx-desk".into()),
            vendor: Some("LIFX".into()),
            ssid: Some("IoT-WiFi".into()),
            vlan_id: Some(20),
            vlan_name: Some("IoT".into()),
            rssi_dbm: Some(-52),
            wired: false,
            ap_or_switch_id: None,
            last_seen: chrono::Utc::now(),
            source_provider: "unifi_network".into(),
        }];

        let mut bulb_meta = BTreeMap::new();
        bulb_meta.insert("lifx_serial".into(), json!("d073d5aa1122"));
        bulb_meta.insert("lifx_ip".into(), json!("192.168.20.42"));
        bulb_meta.insert("lifx_room".into(), json!("Office"));
        bulb_meta.insert("lifx_group_id".into(), json!("grp-1"));
        bulb_meta.insert("lifx_label_confirmed".into(), json!(false));
        bulb_meta.insert("lifx_group_confirmed".into(), json!(true));

        let mut grp_meta = BTreeMap::new();
        grp_meta.insert("lifx_group_id".into(), json!("grp-1"));
        grp_meta.insert(
            "member_light_external_ids".into(),
            json!(["light:d073d5aa1122"]),
        );

        let mut discovered = vec![
            DiscoveredResource {
                external_id: "light:d073d5aa1122".into(),
                name: "LIFX Light D073D5".into(),
                kind: ResourceKind::Light,
                manufacturer: Some("LIFX".into()),
                model: Some("LIFX A19".into()),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![],
                state: json!({ "room_name": "Office", "ip": "192.168.20.42" }),
                metadata: bulb_meta,
            },
            DiscoveredResource {
                external_id: "group:grp-1".into(),
                name: "Office".into(),
                kind: ResourceKind::LightGroup,
                manufacturer: Some("LIFX".into()),
                model: Some("LIFX Room".into()),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![],
                state: json!({}),
                metadata: grp_meta,
            },
        ];

        let stale = provider.reconcile_discovery(
            &[existing_light, existing_group],
            &lan_clients,
            &mut discovered,
        );
        // Group became empty after stripping room-cleared light, so it was dropped & pruned!
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].name, "Saved Desk Lamp");
        assert_eq!(
            discovered[0].metadata.get("wifi_ssid"),
            Some(&json!("IoT-WiFi"))
        );
        assert_eq!(discovered[0].metadata.get("wifi_vlan"), Some(&json!(20)));
        assert_eq!(discovered[0].metadata.get("lifx_room"), Some(&json!("")));
        assert_eq!(stale, vec!["group:grp-1".to_string()]);
    }

    #[test]
    fn prepare_command_input_enriches_bulb_hint_and_label_alias() {
        let provider = LifxProvider::new();
        let mut meta = BTreeMap::new();
        meta.insert("serial".into(), json!("d073d5aa1122"));
        let mut light =
            make_existing_resource("light:d073d5aa1122", "Desk", ResourceKind::Light, meta);
        light.state = json!({});
        let lan_clients = vec![NormalizedLanClient {
            mac: "d0:73:d5:aa:11:22".into(),
            ip: Some("192.168.20.77".into()),
            hostname: None,
            vendor: None,
            ssid: None,
            vlan_id: None,
            vlan_name: None,
            rssi_dbm: None,
            wired: false,
            ap_or_switch_id: None,
            last_seen: chrono::Utc::now(),
            source_provider: "unifi_network".into(),
        }];
        let mut input = json!({ "label": "Studio Key" });
        provider.prepare_command_input(&light, &[], &lan_clients, "light.set_label", &mut input);
        assert_eq!(input.get("name"), Some(&json!("Studio Key")));
        assert_eq!(
            input.get("_sentinel_bulb_hint").and_then(|h| h.get("ip")),
            Some(&json!("192.168.20.77"))
        );
        assert_eq!(
            input
                .get("_sentinel_bulb_hint")
                .and_then(|h| h.get("live_lan")),
            Some(&json!(true))
        );
    }

    #[test]
    fn prepare_command_input_prefers_live_lan_ip_over_stale_metadata_after_vlan_move() {
        let provider = LifxProvider::new();
        let mut meta = BTreeMap::new();
        meta.insert("lifx_serial".into(), json!("d073d5bb3344"));
        meta.insert("lifx_ip".into(), json!("192.168.1.44"));
        let mut light =
            make_existing_resource("light:d073d5bb3344", "Gym", ResourceKind::Light, meta);
        light.state = json!({ "ip": "192.168.1.44" });
        let lan_clients = vec![NormalizedLanClient {
            mac: "d0:73:d5:bb:33:44".into(),
            ip: Some("192.168.20.88".into()),
            hostname: Some("Gym".into()),
            vendor: Some("LIFX".into()),
            ssid: Some("IoT-WiFi".into()),
            vlan_id: Some(20),
            vlan_name: Some("IoT".into()),
            rssi_dbm: Some(-56),
            wired: false,
            ap_or_switch_id: None,
            last_seen: chrono::Utc::now(),
            source_provider: "unifi_network".into(),
        }];
        let mut input = json!({ "room_name": "Gym" });
        provider.prepare_command_input(&light, &[], &lan_clients, "light.set_room", &mut input);
        assert_eq!(
            input.get("_sentinel_bulb_hint").and_then(|h| h.get("ip")),
            Some(&json!("192.168.20.88"))
        );
        assert_eq!(
            input
                .get("_sentinel_bulb_hint")
                .and_then(|h| h.get("live_lan")),
            Some(&json!(true))
        );
    }

    #[test]
    fn reconcile_discovery_honors_sentinel_room_name_over_conflicting_matter_group() {
        let provider = LifxProvider::new();
        let mut prev_meta = BTreeMap::new();
        prev_meta.insert("sentinel_room_name".into(), json!("Gym"));
        prev_meta.insert("room_name".into(), json!("Gym"));
        prev_meta.insert("lifx_room".into(), json!("Gym"));
        let existing_bulb =
            make_existing_resource("light:d073d5aa9988", "Gym", ResourceKind::Light, prev_meta);

        let mut old_group_meta = BTreeMap::new();
        old_group_meta.insert("lifx_group_id".into(), json!("oldgroup1111"));
        old_group_meta.insert(
            "member_light_external_ids".into(),
            json!(["light:d073d5aa9988"]),
        );
        let existing_old_group = make_existing_resource(
            "group:oldgroup1111",
            "My Room",
            ResourceKind::LightGroup,
            old_group_meta,
        );

        let mut disc_bulb_meta = BTreeMap::new();
        disc_bulb_meta.insert("lifx_serial".into(), json!("d073d5aa9988"));
        disc_bulb_meta.insert("lifx_room".into(), json!("My Room"));
        disc_bulb_meta.insert("lifx_group_id".into(), json!("oldgroup1111"));
        disc_bulb_meta.insert("lifx_group_confirmed".into(), json!(true));
        let disc_bulb = DiscoveredResource {
            external_id: "light:d073d5aa9988".into(),
            name: "Gym".into(),
            kind: ResourceKind::Light,
            manufacturer: Some("LIFX".into()),
            model: Some("LIFX Color A19".into()),
            firmware_version: Some("4.10".into()),
            health: ResourceHealth::Healthy,
            default_apple_home_mode: AppleHomeMode::NativeDirect,
            capabilities: vec![],
            state: json!({ "on": true, "reachable": true, "room_name": "My Room" }),
            metadata: disc_bulb_meta,
        };

        let mut disc_old_group_meta = BTreeMap::new();
        disc_old_group_meta.insert("lifx_group_id".into(), json!("oldgroup1111"));
        disc_old_group_meta.insert(
            "member_light_external_ids".into(),
            json!(["light:d073d5aa9988"]),
        );
        let disc_old_group = DiscoveredResource {
            external_id: "group:oldgroup1111".into(),
            name: "My Room".into(),
            kind: ResourceKind::LightGroup,
            manufacturer: Some("LIFX".into()),
            model: Some("LIFX Room".into()),
            firmware_version: None,
            health: ResourceHealth::Healthy,
            default_apple_home_mode: AppleHomeMode::NotApplicable,
            capabilities: vec![],
            state: json!({ "on": true }),
            metadata: disc_old_group_meta,
        };

        let mut discovered = vec![disc_old_group, disc_bulb];
        let stale = provider.reconcile_discovery(
            &[existing_old_group, existing_bulb],
            &[],
            &mut discovered,
        );

        assert_eq!(stale, vec!["group:oldgroup1111".to_string()]);
        let Some(bulb) = discovered
            .iter()
            .find(|r| r.external_id == "light:d073d5aa9988")
        else {
            panic!("bulb present");
        };
        assert_eq!(bulb.metadata.get("room_name"), Some(&json!("Gym")));
        assert_eq!(bulb.metadata.get("lifx_room"), Some(&json!("Gym")));
        assert_eq!(bulb.state.get("room_name"), Some(&json!("Gym")));

        let Some(gym_group) = discovered
            .iter()
            .find(|r| r.kind == ResourceKind::LightGroup && r.name == "Gym")
        else {
            panic!("synthesized Gym LightGroup");
        };
        assert_eq!(
            gym_group.metadata.get("member_light_external_ids"),
            Some(&json!(["light:d073d5aa9988"]))
        );
        assert!(
            !discovered
                .iter()
                .any(|r| r.external_id == "group:oldgroup1111")
        );
    }

    #[test]
    fn observe_lan_clients_tracks_live_iot_and_lifx_ips() {
        let provider = LifxProvider::new();
        let clients = vec![
            NormalizedLanClient {
                mac: "d0:73:d5:cc:44:55".into(),
                ip: Some("192.168.20.41".into()),
                hostname: Some("Gym-Light".into()),
                vendor: Some("LIFX".into()),
                ssid: Some("Home-IoT".into()),
                vlan_id: Some(20),
                vlan_name: Some("IoT".into()),
                rssi_dbm: Some(-52),
                wired: false,
                ap_or_switch_id: None,
                last_seen: chrono::Utc::now(),
                source_provider: "unifi_network".into(),
            },
            NormalizedLanClient {
                mac: "aa:bb:cc:dd:ee:ff".into(),
                ip: Some("192.168.1.99".into()),
                hostname: Some("MacBook".into()),
                vendor: Some("Apple".into()),
                ssid: Some("Home".into()),
                vlan_id: Some(1),
                vlan_name: Some("Default".into()),
                rssi_dbm: Some(-45),
                wired: false,
                ap_or_switch_id: None,
                last_seen: chrono::Utc::now(),
                source_provider: "unifi_network".into(),
            },
        ];
        provider.observe_lan_clients(&clients);
        assert_eq!(
            provider.live_ip_for_serial("d073d5cc4455"),
            Some(Ipv4Addr::new(192, 168, 20, 41))
        );
        let extra = provider.live_extra_ips();
        assert!(extra.contains(&"192.168.20.41".to_string()));
        assert!(!extra.contains(&"192.168.1.99".to_string()));
    }
}
