//! First-class native Philips Hue Bridge API v2 provider (100% local LAN + real-time SSE).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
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

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HueConfig {
    host: String,
    api_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HuePairingResult {
    pub host: String,
    pub api_key: String,
    pub client_key: Option<String>,
}

fn build_hue_client() -> IntegrationResult<reqwest::Client> {
    reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .tcp_nodelay(true)
        .pool_idle_timeout(Duration::from_secs(20))
        .pool_max_idle_per_host(2)
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))
}

/// Dedicated HTTP/1.1 client for interactive Hue commands so light toggles never
/// share an HTTP/2 stream or pool with background polling GETs and never hang on
/// Hue Bridge's aggressive idle keep-alive timeouts.
fn build_hue_command_client() -> IntegrationResult<reqwest::Client> {
    reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .http1_only()
        .tcp_nodelay(true)
        .pool_idle_timeout(Duration::from_secs(12))
        .pool_max_idle_per_host(2)
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))
}

fn normalize_bridge_host(host: &str) -> String {
    host.trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string()
}

/// Performs 1-tap Philips Hue Bridge Link-Button pairing (`POST https://{host}/api`).
pub async fn pair_hue_bridge(host: &str) -> IntegrationResult<HuePairingResult> {
    let clean_host = normalize_bridge_host(host);
    if clean_host.is_empty() {
        return Err(IntegrationError::InvalidConfig(
            "Hue Bridge IP/hostname is required".into(),
        ));
    }
    let client = build_hue_client()?;
    let resp = client
        .post(format!("https://{clean_host}/api"))
        .json(&json!({
            "devicetype": "sentinel#control-plane",
            "generateclientkey": true
        }))
        .send()
        .await
        .map_err(|e| {
            IntegrationError::ConnectionFailed(format!(
                "Cannot reach Hue Bridge at {clean_host}: {e}"
            ))
        })?;

    let items: Vec<Value> = resp
        .json()
        .await
        .map_err(|e| IntegrationError::Upstream(format!("Invalid Hue pairing response: {e}")))?;

    for item in items {
        if let Some(success) = item.get("success")
            && let Some(username) = success.get("username").and_then(Value::as_str)
        {
            return Ok(HuePairingResult {
                host: clean_host,
                api_key: username.to_string(),
                client_key: success
                    .get("clientkey")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            });
        }
        if let Some(err) = item.get("error") {
            let code = err.get("type").and_then(Value::as_i64).unwrap_or(0);
            if code == 101 {
                return Err(IntegrationError::AuthFailed(
                    "Link button not pressed yet — press the physical round button on top of your Philips Hue Bridge, then tap Pair within 30 seconds.".into(),
                ));
            }
            let desc = err
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("Hue pairing rejected");
            return Err(IntegrationError::AuthFailed(desc.to_string()));
        }
    }

    Err(IntegrationError::Upstream(
        "Unexpected empty response from Hue Bridge".into(),
    ))
}

/// Converts HSV hue (0..360) and saturation (0..100) into CIE 1931 xy color coordinates for Hue v2.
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

/// Converts CIE 1931 xy coordinates into a display sRGB `#rrggbb` hex swatch.
fn cie_xy_to_hex(x: f64, y: f64) -> String {
    let y_safe = y.max(0.001);
    let big_y = 1.0;
    let big_x = (big_y / y_safe) * x;
    let big_z = (big_y / y_safe) * (1.0 - x - y_safe).max(0.0);

    let r_lin = big_x * 1.656492 - big_y * 0.354851 - big_z * 0.255038;
    let g_lin = -big_x * 0.707196 + big_y * 1.655397 + big_z * 0.036152;
    let b_lin = big_x * 0.051713 - big_y * 0.121364 + big_z * 1.011530;

    let max_c = r_lin.max(g_lin).max(b_lin).max(1.0);
    let to_srgb = |c: f64| -> u8 {
        let v = (c / max_c).clamp(0.0, 1.0);
        let g = if v <= 0.0031308 {
            12.92 * v
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        };
        (g.clamp(0.0, 1.0) * 255.0).round() as u8
    };
    format!(
        "#{:02x}{:02x}{:02x}",
        to_srgb(r_lin),
        to_srgb(g_lin),
        to_srgb(b_lin)
    )
}

/// Approximates a color temperature in mirek (153..500) to a warm/cool `#rrggbb` hex swatch.
fn mirek_to_hex(mirek: i64) -> String {
    let k = (1_000_000 / mirek.clamp(153, 500)) as f64;
    if k <= 2300.0 {
        "#ff9b42".into()
    } else if k <= 2900.0 {
        "#ffbe73".into()
    } else if k <= 3800.0 {
        "#ffdfb0".into()
    } else if k <= 4800.0 {
        "#fff3dc".into()
    } else {
        "#dceeff".into()
    }
}

fn infer_hue_room_archetype(room_name: &str) -> &'static str {
    let lower = room_name.trim().to_ascii_lowercase();
    if lower.contains("nursery") || lower.contains("kid") || lower.contains("baby") {
        "nursery"
    } else if lower.contains("bed") || lower.contains("master") || lower.contains("guest") {
        "bedroom"
    } else if lower.contains("living") || lower.contains("family") || lower.contains("den") {
        "living_room"
    } else if lower.contains("kitchen") {
        "kitchen"
    } else if lower.contains("dining") {
        "dining"
    } else if lower.contains("office") || lower.contains("study") || lower.contains("desk") {
        "office"
    } else if lower.contains("bath") {
        "bathroom"
    } else if lower.contains("hall")
        || lower.contains("entry")
        || lower.contains("foyer")
        || lower.contains("stair")
    {
        "hallway"
    } else if lower.contains("garage") {
        "garage"
    } else if lower.contains("basement") {
        "downstairs"
    } else if lower.contains("porch")
        || lower.contains("patio")
        || lower.contains("deck")
        || lower.contains("outdoor")
    {
        "porch"
    } else if lower.contains("laundry") {
        "laundry_room"
    } else if lower.contains("closet") {
        "closet"
    } else {
        "other"
    }
}

fn is_zigbee_status_reachable(status: Option<&str>) -> bool {
    // Hue CLIP v2 reports "connectivity_issue" for transient mesh retries / weak Zigbee
    // hops even while bulbs are powered on and actively responding to commands.
    // Only explicit "disconnected" indicates a truly offline/unpowered light.
    !status.is_some_and(|s| s.eq_ignore_ascii_case("disconnected"))
}

type HueLightSnapshotMap = Arc<Mutex<HashMap<String, (bool, Option<i64>)>>>;

#[derive(Debug, Clone)]
pub struct PhilipsHueProvider {
    /// Persistent HTTPS client for background catalog sync and SSE reconciliation.
    http_client: reqwest::Client,
    /// Dedicated HTTP/1.1 low-latency client exclusively for interactive light commands.
    cmd_client: reqwest::Client,
    /// Tracks recent `on` commands per Hue `external_id` so stale ~1s delayed
    /// Hue `light` or `grouped_light` SSE echoes from an earlier toggle cannot revert a newer command.
    recent_commands: Arc<Mutex<HashMap<String, (Instant, bool)>>>,
    /// Maps `grouped_light:<id>` -> member `light:<id>` list for bidirectional echo protection.
    room_members: Arc<Mutex<HashMap<String, Vec<String>>>>,
    /// Maps `light:<id>` -> owning `grouped_light:<id>` list.
    light_to_groups: Arc<Mutex<HashMap<String, Vec<String>>>>,
    /// Shared last-observed `(on, brightness)` per Hue `external_id` so `execute_command`
    /// and the periodic reconciler share the same view and detect any hardware drift.
    last_known: HueLightSnapshotMap,
}

impl Default for PhilipsHueProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl PhilipsHueProvider {
    #[must_use]
    pub fn new() -> Self {
        Self {
            http_client: build_hue_client().unwrap_or_else(|_| reqwest::Client::new()),
            cmd_client: build_hue_command_client().unwrap_or_else(|_| reqwest::Client::new()),
            recent_commands: Arc::new(Mutex::new(HashMap::new())),
            room_members: Arc::new(Mutex::new(HashMap::new())),
            light_to_groups: Arc::new(Mutex::new(HashMap::new())),
            last_known: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    async fn put_v2_command(
        &self,
        host: &str,
        api_key: &str,
        path: &str,
        payload: &Value,
    ) -> IntegrationResult<reqwest::Response> {
        let url = format!("https://{host}/clip/v2/resource/{path}");
        match self
            .cmd_client
            .put(&url)
            .header("hue-application-key", api_key)
            .json(payload)
            .send()
            .await
        {
            Ok(resp) => Ok(resp),
            Err(first_err)
                if first_err.is_connect() || first_err.is_request() || first_err.is_body() =>
            {
                // Retry once on a fresh TCP/TLS connection if the Hue Bridge dropped an idle keep-alive socket.
                self.cmd_client
                    .put(&url)
                    .header("hue-application-key", api_key)
                    .header("Connection", "close")
                    .json(payload)
                    .send()
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))
            }
            Err(e) => Err(IntegrationError::ConnectionFailed(e.to_string())),
        }
    }

    fn record_recent_command(&self, external_id: &str, on: bool) {
        if let Ok(mut guard) = self.recent_commands.lock() {
            let now = Instant::now();
            guard.retain(|_, (ts, _)| now.duration_since(*ts) < Duration::from_secs(10));
            guard.insert(external_id.to_string(), (now, on));
        }
    }

    fn record_cascaded_command(&self, external_id: &str, on: bool) {
        self.record_recent_command(external_id, on);
        if external_id.starts_with("grouped_light:") {
            let members = self
                .room_members
                .lock()
                .ok()
                .and_then(|g| g.get(external_id).cloned())
                .unwrap_or_default();
            for m in members {
                self.record_recent_command(&m, on);
            }
        } else if external_id.starts_with("light:") && on {
            let groups = self
                .light_to_groups
                .lock()
                .ok()
                .and_then(|g| g.get(external_id).cloned())
                .unwrap_or_default();
            for grp in groups {
                self.record_recent_command(&grp, true);
            }
        }
    }

    fn update_group_membership(&self, group_ext: &str, member_exts: &[String]) {
        if let Ok(mut rm) = self.room_members.lock() {
            rm.insert(group_ext.to_string(), member_exts.to_vec());
        }
        if let Ok(mut ltg) = self.light_to_groups.lock() {
            for m in member_exts {
                let entry = ltg.entry(m.clone()).or_default();
                if !entry.iter().any(|g| g == group_ext) {
                    entry.push(group_ext.to_string());
                }
            }
        }
    }

    fn set_last_known(&self, external_id: &str, on: bool, bri: Option<i64>) {
        if let Ok(mut lk) = self.last_known.lock() {
            let prev_bri = lk.get(external_id).and_then(|p| p.1);
            lk.insert(external_id.to_string(), (on, bri.or(prev_bri)));
        }
    }

    fn get_last_known(&self, external_id: &str) -> Option<(bool, Option<i64>)> {
        self.last_known
            .lock()
            .ok()
            .and_then(|lk| lk.get(external_id).copied())
    }

    fn is_stale_command_echo(
        &self,
        external_id: &str,
        incoming_on: bool,
        window: Duration,
    ) -> bool {
        if let Ok(guard) = self.recent_commands.lock()
            && let Some((ts, cmd_on)) = guard.get(external_id)
        {
            return ts.elapsed() < window && incoming_on != *cmd_on;
        }
        false
    }

    fn was_recently_commanded(&self, external_id: &str, window: Duration) -> bool {
        if let Ok(guard) = self.recent_commands.lock()
            && let Some((ts, _)) = guard.get(external_id)
        {
            return ts.elapsed() < window;
        }
        false
    }

    async fn get_v2(
        client: &reqwest::Client,
        host: &str,
        api_key: &str,
        resource: &str,
    ) -> IntegrationResult<Vec<Value>> {
        let url = format!("https://{host}/clip/v2/resource/{resource}");
        let resp = client
            .get(&url)
            .header("hue-application-key", api_key)
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        if resp.status().as_u16() == 403 || resp.status().as_u16() == 401 {
            return Err(IntegrationError::AuthFailed(
                "Hue Bridge rejected application key — re-pair with Link button".into(),
            ));
        }
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Hue v2 GET /{resource} returned HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        Ok(body
            .get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default())
    }
}

#[async_trait]
impl IntegrationProvider for PhilipsHueProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "philips_hue".into(),
            display_name: "Philips Hue Bridge (Local v2)".into(),
            description: "100% local Philips Hue Bridge CLIP API v2 integration with 1-tap Link button pairing, real-time SSE state updates, rooms, scenes, color & color-temperature control.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["host", "api_key"],
                "properties": {
                    "host": {"type": "string", "title": "Hue Bridge IP"},
                    "api_key": {"type": "string", "format": "password", "title": "Hue Application Key (auto-filled by Link Button Pair)"}
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorControl,
                CapabilityKind::ColorTempControl,
                CapabilityKind::SceneActivatable,
                CapabilityKind::MotionSensing,
                CapabilityKind::TemperatureSensing,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color".into(),
                "light.set_color_temp".into(),
                "light.identify".into(),
                "light.set_label".into(),
                "light.set_room".into(),
                "scene.activate".into(),
            ],
            ui_schema: json!({
                "category": "lighting",
                "submit_label": "Connect Hue Bridge",
                "supports_test_connection": true,
                "fields": [
                    { "key": "host", "label": "Hue Bridge IP", "type": "text", "required": true },
                    { "key": "api_key", "label": "Hue Application Key", "type": "password", "required": true }
                ]
            }),
            setup_flows: vec![
                SetupFlowDescriptor {
                    id: "hue_pair_button".into(),
                    title: "Pair with Bridge Link Button".into(),
                    description: "Press the physical Link button on your Philips Hue Bridge, then tap Pair to generate a local CLIP v2 application key.".into(),
                    flow_type: "pair_button".into(),
                    endpoint: Some("/api/v1/integrations/hue/pair".into()),
                    method: Some("POST".into()),
                    input_schema: json!({
                        "type": "object",
                        "required": ["host"],
                        "properties": { "host": { "type": "string" } }
                    }),
                    ui_schema: json!({ "submit_label": "Pair Hue Bridge" }),
                },
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::Full,
            capabilities_exposed_by_sentinel: vec![
                "Individual lights, rooms & zones".into(),
                "Smooth brightness, color temperature (K), and full RGB/CIE color".into(),
                "1-tap Hue scene activation".into(),
                "Real-time Server-Sent Events (/eventstream/clip/v2)".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Hue Bridge already exposes native Apple Home & Matter directly".into(),
            ],
            vendor_app_dependencies: vec![
                "None for daily operation (100% local LAN). Use Hue app only for initial Zigbee bulb adoption.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Communicates directly with the Hue Bridge over local HTTPS CLIP v2 with zero cloud roundtrips.".into(),
            ],
            network_requirements: vec![
                NetworkRequirement {
                    direction: "inbound".into(),
                    protocol: "UDP".into(),
                    port: "5353".into(),
                    multicast: true,
                    target: "LAN (_hue._tcp.local.)".into(),
                    purpose: "Automatic mDNS discovery of Philips Hue Bridges".into(),
                },
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP".into(),
                    port: "443".into(),
                    multicast: false,
                    target: "Philips Hue Bridge LAN IP".into(),
                    purpose: "Local CLIP v2 REST control and SSE eventstream".into(),
                },
            ],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: HueConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if normalize_bridge_host(&cfg.host).is_empty() || cfg.api_key.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Hue Bridge host and api_key are required (use Pair with Link Button)".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: HueConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let host = normalize_bridge_host(&cfg.host);
        let client = &self.http_client;

        let lights = Self::get_v2(client, &host, &cfg.api_key, "light").await?;
        let rooms = Self::get_v2(client, &host, &cfg.api_key, "room")
            .await
            .unwrap_or_default();
        let zones = Self::get_v2(client, &host, &cfg.api_key, "zone")
            .await
            .unwrap_or_default();
        let grouped_lights = Self::get_v2(client, &host, &cfg.api_key, "grouped_light")
            .await
            .unwrap_or_default();
        let scenes = Self::get_v2(client, &host, &cfg.api_key, "scene")
            .await
            .unwrap_or_default();
        let devices = Self::get_v2(client, &host, &cfg.api_key, "device")
            .await
            .unwrap_or_default();
        let zigbee_conns = Self::get_v2(client, &host, &cfg.api_key, "zigbee_connectivity")
            .await
            .unwrap_or_default();

        // Map owning device_id -> zigbee_connectivity status ("connected", "connectivity_issue", "disconnected", ...)
        let mut device_zigbee_status: BTreeMap<String, String> = BTreeMap::new();
        for zc in &zigbee_conns {
            if let (Some(owner), Some(status)) = (
                zc.pointer("/owner/rid").and_then(Value::as_str),
                zc.get("status").and_then(Value::as_str),
            ) {
                device_zigbee_status.insert(owner.to_string(), status.to_string());
            }
        }

        // Map device_id -> (model, product_name)
        let mut device_info: BTreeMap<String, (Option<String>, Option<String>)> = BTreeMap::new();
        for d in &devices {
            if let Some(id) = d.get("id").and_then(Value::as_str) {
                let model = d
                    .pointer("/product_data/product_name")
                    .and_then(Value::as_str)
                    .or_else(|| d.pointer("/product_data/model_id").and_then(Value::as_str))
                    .map(str::to_string);
                let fw = d
                    .pointer("/product_data/software_version")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                device_info.insert(id.to_string(), (model, fw));
            }
        }

        // Map grouped_light_id -> grouped_light JSON
        let mut gl_map: BTreeMap<String, &Value> = BTreeMap::new();
        for gl in &grouped_lights {
            if let Some(id) = gl.get("id").and_then(Value::as_str) {
                gl_map.insert(id.to_string(), gl);
            }
        }

        // Map group_id (room or zone id) -> Vec<{id, name, colors}> and active scene_id
        let mut scenes_by_group: BTreeMap<String, Vec<Value>> = BTreeMap::new();
        let mut active_scene_by_group: BTreeMap<String, String> = BTreeMap::new();
        for sc in &scenes {
            if let (Some(sid), Some(gid), Some(sname)) = (
                sc.get("id").and_then(Value::as_str),
                sc.pointer("/group/rid").and_then(Value::as_str),
                sc.pointer("/metadata/name").and_then(Value::as_str),
            ) {
                if let Some(active_state) = sc.pointer("/status/active").and_then(Value::as_str)
                    && (active_state == "static" || active_state == "dynamic_palette")
                {
                    active_scene_by_group.insert(gid.to_string(), sid.to_string());
                }
                let mut palette_hex: Vec<String> = Vec::new();
                if let Some(pcols) = sc.pointer("/palette/color").and_then(Value::as_array) {
                    for pc in pcols.iter().take(4) {
                        if let (Some(x), Some(y)) = (
                            pc.pointer("/color/xy/x").and_then(Value::as_f64),
                            pc.pointer("/color/xy/y").and_then(Value::as_f64),
                        ) {
                            palette_hex.push(cie_xy_to_hex(x, y));
                        }
                    }
                }
                if palette_hex.is_empty()
                    && let Some(actions) = sc.get("actions").and_then(Value::as_array)
                {
                    for act in actions.iter().take(4) {
                        if let (Some(x), Some(y)) = (
                            act.pointer("/action/color/xy/x").and_then(Value::as_f64),
                            act.pointer("/action/color/xy/y").and_then(Value::as_f64),
                        ) {
                            palette_hex.push(cie_xy_to_hex(x, y));
                        } else if let Some(m) = act
                            .pointer("/action/color_temperature/mirek")
                            .and_then(Value::as_i64)
                        {
                            palette_hex.push(mirek_to_hex(m));
                        }
                    }
                }
                if palette_hex.is_empty()
                    && let Some(pcts) = sc
                        .pointer("/palette/color_temperature")
                        .and_then(Value::as_array)
                {
                    for pc in pcts.iter().take(3) {
                        if let Some(m) = pc
                            .pointer("/color_temperature/mirek")
                            .and_then(Value::as_i64)
                        {
                            palette_hex.push(mirek_to_hex(m));
                        }
                    }
                }
                scenes_by_group
                    .entry(gid.to_string())
                    .or_default()
                    .push(json!({"id": sid, "name": sname, "colors": palette_hex}));
            }
        }

        // Index lights by owning device_id + record light capability flags for accurate room capabilities
        let mut lights_by_device: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut room_name_by_light: BTreeMap<String, String> = BTreeMap::new();
        let mut light_has_color: BTreeMap<String, bool> = BTreeMap::new();
        let mut light_has_ct: BTreeMap<String, bool> = BTreeMap::new();
        for l in &lights {
            if let Some(lid) = l.get("id").and_then(Value::as_str) {
                let ext = format!("light:{lid}");
                light_has_color.insert(ext.clone(), l.get("color").is_some());
                light_has_ct.insert(ext.clone(), l.get("color_temperature").is_some());
                if let Some(owner) = l.pointer("/owner/rid").and_then(Value::as_str) {
                    lights_by_device
                        .entry(owner.to_string())
                        .or_default()
                        .push(ext);
                }
            }
        }

        let mut out = Vec::new();

        // 1. Rooms & Zones (LightGroups)
        for (group_kind, list) in [("room", rooms), ("zone", zones)] {
            for grp in list {
                let Some(gid) = grp.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let name = grp
                    .pointer("/metadata/name")
                    .and_then(Value::as_str)
                    .unwrap_or("Hue Room")
                    .to_string();
                let gl_id = grp
                    .get("services")
                    .and_then(Value::as_array)
                    .and_then(|svcs| {
                        svcs.iter().find_map(|s| {
                            if s.get("rtype").and_then(Value::as_str) == Some("grouped_light") {
                                s.get("rid").and_then(Value::as_str)
                            } else {
                                None
                            }
                        })
                    });
                let Some(gl_id) = gl_id else {
                    continue;
                };

                // Resolve member light external IDs belonging to this room/zone
                let mut member_light_ids: Vec<String> = Vec::new();
                if let Some(children) = grp.get("children").and_then(Value::as_array) {
                    for ch in children {
                        let rtype = ch.get("rtype").and_then(Value::as_str).unwrap_or("");
                        let rid = ch.get("rid").and_then(Value::as_str).unwrap_or("");
                        if rtype == "device" {
                            if let Some(lids) = lights_by_device.get(rid) {
                                member_light_ids.extend(lids.iter().cloned());
                            }
                        } else if rtype == "light" && !rid.is_empty() {
                            member_light_ids.push(format!("light:{rid}"));
                        }
                    }
                }
                let any_color = member_light_ids
                    .iter()
                    .any(|id| light_has_color.get(id).copied().unwrap_or(false));
                let any_ct = member_light_ids
                    .iter()
                    .any(|id| light_has_ct.get(id).copied().unwrap_or(false));

                let gl = gl_map.get(gl_id).copied();
                let on = gl
                    .and_then(|v| v.pointer("/on/on"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let brightness = gl
                    .and_then(|v| v.pointer("/dimming/brightness"))
                    .and_then(Value::as_f64)
                    .map(|b| b.round() as i64)
                    .unwrap_or(if on { 100 } else { 0 });
                let grp_scenes = scenes_by_group.get(gid).cloned().unwrap_or_default();
                let active_scene = active_scene_by_group.get(gid).cloned();

                let mut caps = vec![
                    Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                ];
                if any_ct {
                    caps.push(
                        Capability::new(CapabilityKind::ColorTempControl)
                            .with_commands(["light.set_color_temp"]),
                    );
                }
                if any_color {
                    caps.push(
                        Capability::new(CapabilityKind::ColorControl)
                            .with_commands(["light.set_color"]),
                    );
                }
                if !grp_scenes.is_empty() {
                    caps.push(
                        Capability::new(CapabilityKind::SceneActivatable)
                            .with_commands(["scene.activate"]),
                    );
                }

                let mut metadata = BTreeMap::new();
                metadata.insert("hue_rtype".into(), json!("grouped_light"));
                metadata.insert("hue_group_kind".into(), json!(group_kind));
                metadata.insert("hue_group_id".into(), json!(gid));
                metadata.insert("member_light_external_ids".into(), json!(member_light_ids));

                let gl_ext = format!("grouped_light:{gl_id}");
                if group_kind == "room" {
                    for m in &member_light_ids {
                        room_name_by_light.insert(m.clone(), name.clone());
                    }
                }
                self.update_group_membership(&gl_ext, &member_light_ids);
                self.set_last_known(&gl_ext, on, Some(brightness));

                out.push(DiscoveredResource {
                    external_id: gl_ext,
                    name,
                    kind: ResourceKind::LightGroup,
                    manufacturer: Some("Signify / Philips Hue".into()),
                    model: Some(if group_kind == "room" {
                        "Hue Room".into()
                    } else {
                        "Hue Zone".into()
                    }),
                    firmware_version: None,
                    health: ResourceHealth::Healthy,
                    default_apple_home_mode: AppleHomeMode::NativeDirect,
                    capabilities: caps,
                    state: json!({
                        "on": on,
                        "brightness": brightness,
                        "group_kind": group_kind,
                        "scenes": grp_scenes,
                        "active_scene": active_scene,
                    }),
                    metadata,
                });
            }
        }

        // 2. Individual Lights
        for l in lights {
            let Some(lid) = l.get("id").and_then(Value::as_str) else {
                continue;
            };
            let name = l
                .pointer("/metadata/name")
                .and_then(Value::as_str)
                .unwrap_or("Hue Light")
                .to_string();
            let on = l
                .pointer("/on/on")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let brightness = l
                .pointer("/dimming/brightness")
                .and_then(Value::as_f64)
                .map(|b| b.round() as i64);
            let mirek = l
                .pointer("/color_temperature/mirek")
                .and_then(Value::as_i64);
            let mirek_valid = l
                .pointer("/color_temperature/mirek_valid")
                .and_then(Value::as_bool);
            let color_temp_k = mirek.filter(|&m| m > 0).map(|m| 1_000_000 / m);
            let has_color = l.get("color").is_some();
            let has_ct = l.get("color_temperature").is_some();
            let color_mode = if mirek_valid == Some(true) && mirek.is_some_and(|m| m > 0) {
                "ct"
            } else if l.pointer("/color/xy").is_some() {
                "xy"
            } else if mirek.is_some_and(|m| m > 0) {
                "ct"
            } else {
                "dim"
            };
            let owner_dev = l.pointer("/owner/rid").and_then(Value::as_str);
            let (model, firmware) = owner_dev
                .and_then(|id| device_info.get(id).cloned())
                .unwrap_or((Some("Hue Light".into()), None));
            let zigbee_status = owner_dev
                .and_then(|id| device_zigbee_status.get(id))
                .map(String::as_str);
            // Hue CLIP v2 emits "connectivity_issue" for transient mesh retries even while
            // bulbs are powered on and controllable; only "disconnected" means truly offline.
            let reachable = is_zigbee_status_reachable(zigbee_status);
            let health = if reachable {
                ResourceHealth::Healthy
            } else {
                ResourceHealth::Unreachable
            };

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
            ];
            if brightness.is_some() {
                caps.push(
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                );
            }
            if has_ct {
                caps.push(
                    Capability::new(CapabilityKind::ColorTempControl)
                        .with_commands(["light.set_color_temp"]),
                );
            }
            if has_color {
                caps.push(
                    Capability::new(CapabilityKind::ColorControl)
                        .with_commands(["light.set_color"]),
                );
            }

            let mut state_map = serde_json::Map::new();
            state_map.insert("on".into(), json!(on));
            state_map.insert("reachable".into(), json!(reachable));
            state_map.insert("color_mode".into(), json!(color_mode));
            if let Some(status) = zigbee_status {
                state_map.insert("zigbee_status".into(), json!(status));
            }
            if let Some(b) = brightness {
                state_map.insert("brightness".into(), json!(b));
            }
            if let Some(m) = mirek {
                state_map.insert("mirek".into(), json!(m));
            }
            if let Some(k) = color_temp_k {
                state_map.insert("color_temp_k".into(), json!(k));
            }
            if let Some(xy) = l.pointer("/color/xy") {
                state_map.insert("xy".into(), xy.clone());
            }

            let mut metadata = BTreeMap::new();
            metadata.insert("hue_rtype".into(), json!("light"));
            metadata.insert("hue_light_id".into(), json!(lid));
            if let Some(dev_id) = owner_dev {
                metadata.insert("hue_device_id".into(), json!(dev_id));
            }
            let light_ext = format!("light:{lid}");
            if let Some(rm_name) = room_name_by_light.get(&light_ext) {
                metadata.insert("hue_room".into(), json!(rm_name));
            }
            self.set_last_known(&light_ext, on, brightness);

            out.push(DiscoveredResource {
                external_id: light_ext,
                name,
                kind: ResourceKind::Light,
                manufacturer: Some("Signify / Philips Hue".into()),
                model,
                firmware_version: firmware,
                health,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: caps,
                state: Value::Object(state_map),
                metadata,
            });
        }

        Ok(out)
    }

    fn reconcile_discovery(
        &self,
        existing: &[Resource],
        _lan_clients: &[NormalizedLanClient],
        discovered: &mut Vec<DiscoveredResource>,
    ) -> Vec<String> {
        if !discovered.iter().any(|r| r.kind == ResourceKind::Light) {
            return Vec::new();
        }
        let synced_group_ext_ids: HashSet<&str> = discovered
            .iter()
            .filter(|r| r.kind == ResourceKind::LightGroup)
            .map(|r| r.external_id.as_str())
            .collect();
        existing
            .iter()
            .filter(|old| {
                old.kind == ResourceKind::LightGroup
                    && !synced_group_ext_ids.contains(old.external_id.as_str())
            })
            .map(|old| old.external_id.clone())
            .collect()
    }

    fn prepare_command_input(
        &self,
        _target: &Resource,
        _instance_resources: &[Resource],
        _lan_clients: &[NormalizedLanClient],
        command_name: &str,
        input: &mut Value,
    ) {
        if command_name == "light.set_label"
            && let Some(obj) = input.as_object_mut()
            && !obj.contains_key("name")
            && let Some(label) = obj.get("label").cloned()
        {
            obj.insert("name".into(), label);
        }
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: HueConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let host = normalize_bridge_host(&cfg.host);
        let client = reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        // Build zigbee_connectivity_id / device_id -> light external_ids index so real-time
        // Zigbee reachability SSE events immediately flag physically switched-off bulbs.
        let mut lights_by_device: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut lights_by_zc: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut group_ext_by_scene: BTreeMap<String, String> = BTreeMap::new();
        let refresh_connectivity_index =
            |lights: &[Value],
             zcs: &[Value],
             by_dev: &mut BTreeMap<String, Vec<String>>,
             by_zc: &mut BTreeMap<String, Vec<String>>| {
                by_dev.clear();
                by_zc.clear();
                for l in lights {
                    if let (Some(lid), Some(dev)) = (
                        l.get("id").and_then(Value::as_str),
                        l.pointer("/owner/rid").and_then(Value::as_str),
                    ) {
                        by_dev
                            .entry(dev.to_string())
                            .or_default()
                            .push(format!("light:{lid}"));
                    }
                }
                for zc in zcs {
                    if let (Some(zc_id), Some(dev)) = (
                        zc.get("id").and_then(Value::as_str),
                        zc.pointer("/owner/rid").and_then(Value::as_str),
                    ) && let Some(ext_ids) = by_dev.get(dev)
                    {
                        by_zc.insert(zc_id.to_string(), ext_ids.clone());
                    }
                }
            };
        let mut last_zigbee_status: HashMap<String, String> = HashMap::new();
        {
            let rest_client = &self.http_client;
            let init_lights = Self::get_v2(rest_client, &host, &cfg.api_key, "light")
                .await
                .unwrap_or_default();
            let init_grouped_lights =
                Self::get_v2(rest_client, &host, &cfg.api_key, "grouped_light")
                    .await
                    .unwrap_or_default();
            for l in &init_lights {
                if let Some(lid) = l.get("id").and_then(Value::as_str) {
                    let ext_id = format!("light:{lid}");
                    let on = l
                        .pointer("/on/on")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let bri = l
                        .pointer("/dimming/brightness")
                        .and_then(Value::as_f64)
                        .map(|b| b.round() as i64);
                    let prev = self.get_last_known(&ext_id);
                    let changed = match prev {
                        Some((po, pb)) => po != on || (bri.is_some() && pb != bri),
                        None => true,
                    };
                    self.set_last_known(&ext_id, on, bri);
                    if changed {
                        let mut patch = serde_json::Map::new();
                        patch.insert("on".into(), json!(on));
                        if let Some(b) = bri {
                            patch.insert("brightness".into(), json!(b));
                        }
                        let _ = tx
                            .send(ProviderEvent {
                                external_resource_id: Some(ext_id),
                                event_type: "light.updated".into(),
                                state_patch: Some(Value::Object(patch)),
                                health: None,
                                payload: l.clone(),
                            })
                            .await;
                    }
                }
            }
            for gl in &init_grouped_lights {
                if let Some(gid) = gl.get("id").and_then(Value::as_str) {
                    let ext_id = format!("grouped_light:{gid}");
                    let on = gl
                        .pointer("/on/on")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let bri = gl
                        .pointer("/dimming/brightness")
                        .and_then(Value::as_f64)
                        .map(|b| b.round() as i64)
                        .filter(|&b| on || b > 0);
                    let prev = self.get_last_known(&ext_id);
                    let changed = match prev {
                        Some((po, pb)) => po != on || (bri.is_some() && pb != bri),
                        None => true,
                    };
                    self.set_last_known(&ext_id, on, bri);
                    if changed {
                        let mut patch = serde_json::Map::new();
                        patch.insert("on".into(), json!(on));
                        if let Some(b) = bri {
                            patch.insert("brightness".into(), json!(b));
                        }
                        let _ = tx
                            .send(ProviderEvent {
                                external_resource_id: Some(ext_id),
                                event_type: "light.updated".into(),
                                state_patch: Some(Value::Object(patch)),
                                health: None,
                                payload: gl.clone(),
                            })
                            .await;
                    }
                }
            }
            let init_zcs = Self::get_v2(rest_client, &host, &cfg.api_key, "zigbee_connectivity")
                .await
                .unwrap_or_default();
            refresh_connectivity_index(
                &init_lights,
                &init_zcs,
                &mut lights_by_device,
                &mut lights_by_zc,
            );
            for zc in &init_zcs {
                if let (Some(zc_id), Some(status)) = (
                    zc.get("id").and_then(Value::as_str),
                    zc.get("status").and_then(Value::as_str),
                ) && let Some(ext_ids) = lights_by_zc.get(zc_id)
                {
                    let reachable = is_zigbee_status_reachable(Some(status));
                    let health = if reachable {
                        ResourceHealth::Healthy
                    } else {
                        ResourceHealth::Unreachable
                    };
                    for ext_id in ext_ids {
                        last_zigbee_status.insert(ext_id.clone(), status.to_string());
                        let _ = tx
                            .send(ProviderEvent {
                                external_resource_id: Some(ext_id.clone()),
                                event_type: if reachable {
                                    "light.reachable".into()
                                } else {
                                    "light.unreachable".into()
                                },
                                state_patch: Some(json!({
                                    "reachable": reachable,
                                    "zigbee_status": status,
                                })),
                                health: Some(health),
                                payload: zc.clone(),
                            })
                            .await;
                    }
                }
            }
            let init_rooms = Self::get_v2(rest_client, &host, &cfg.api_key, "room")
                .await
                .unwrap_or_default();
            let init_zones = Self::get_v2(rest_client, &host, &cfg.api_key, "zone")
                .await
                .unwrap_or_default();
            let init_scenes = Self::get_v2(rest_client, &host, &cfg.api_key, "scene")
                .await
                .unwrap_or_default();
            let mut gl_by_group: BTreeMap<String, String> = BTreeMap::new();
            for grp in init_rooms.iter().chain(init_zones.iter()) {
                if let Some(gid) = grp.get("id").and_then(Value::as_str)
                    && let Some(gl_id) =
                        grp.get("services")
                            .and_then(Value::as_array)
                            .and_then(|svcs| {
                                svcs.iter().find_map(|s| {
                                    if s.get("rtype").and_then(Value::as_str)
                                        == Some("grouped_light")
                                    {
                                        s.get("rid").and_then(Value::as_str)
                                    } else {
                                        None
                                    }
                                })
                            })
                {
                    let gl_ext = format!("grouped_light:{gl_id}");
                    gl_by_group.insert(gid.to_string(), gl_ext.clone());
                    let mut member_exts: Vec<String> = Vec::new();
                    if let Some(children) = grp.get("children").and_then(Value::as_array) {
                        for ch in children {
                            let rtype = ch.get("rtype").and_then(Value::as_str).unwrap_or("");
                            let rid = ch.get("rid").and_then(Value::as_str).unwrap_or("");
                            if rtype == "device" {
                                if let Some(lids) = lights_by_device.get(rid) {
                                    member_exts.extend(lids.iter().cloned());
                                }
                            } else if rtype == "light" && !rid.is_empty() {
                                member_exts.push(format!("light:{rid}"));
                            }
                        }
                    }
                    self.update_group_membership(&gl_ext, &member_exts);
                }
            }
            for sc in &init_scenes {
                if let (Some(sid), Some(gid)) = (
                    sc.get("id").and_then(Value::as_str),
                    sc.pointer("/group/rid").and_then(Value::as_str),
                ) && let Some(gl_ext) = gl_by_group.get(gid)
                {
                    group_ext_by_scene.insert(sid.to_string(), gl_ext.clone());
                }
            }
        }

        let resp = client
            .get(format!("https://{host}/eventstream/clip/v2"))
            .header("hue-application-key", &cfg.api_key)
            .header("Accept", "text/event-stream")
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Hue SSE stream returned HTTP {}",
                resp.status()
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf = String::new();
        let mut reconcile_tick = tokio::time::interval(Duration::from_secs(45));
        reconcile_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        reconcile_tick.tick().await; // skip immediate tick at t=0
        let mut last_sse_bytes = Instant::now();

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = reconcile_tick.tick() => {
                    // Periodic lightweight reconciliation catches physical wall-switch
                    // power cycles, Hue app edits, or dropped SSE frames.
                    let rest_client = &self.http_client;
                    {
                        for rtype in ["light", "grouped_light"] {
                            let Ok(items) = Self::get_v2(rest_client, &host, &cfg.api_key, rtype).await else {
                                continue;
                            };
                            for item in items {
                                let Some(rid) = item.get("id").and_then(Value::as_str) else {
                                    continue;
                                };
                                let ext_id = format!("{rtype}:{rid}");
                                if self.was_recently_commanded(&ext_id, Duration::from_secs(4)) {
                                    continue;
                                }
                                let on = item.pointer("/on/on").and_then(Value::as_bool).unwrap_or(false);
                                let bri = item
                                    .pointer("/dimming/brightness")
                                    .and_then(Value::as_f64)
                                    .map(|b| b.round() as i64)
                                    .filter(|&b| rtype == "light" || on || b > 0);
                                let prev = self.get_last_known(&ext_id);
                                let changed = match prev {
                                    Some((prev_on, prev_bri)) => {
                                        prev_on != on || (bri.is_some() && prev_bri != bri)
                                    }
                                    None => true,
                                };
                                self.set_last_known(&ext_id, on, bri);
                                if changed {
                                    let mut patch = serde_json::Map::new();
                                    patch.insert("on".into(), json!(on));
                                    if let Some(b) = bri {
                                        patch.insert("brightness".into(), json!(b));
                                    }
                                    if rtype == "light" {
                                        let mirek_valid = item
                                            .pointer("/color_temperature/mirek_valid")
                                            .and_then(Value::as_bool);
                                        let mirek_val = item
                                            .pointer("/color_temperature/mirek")
                                            .and_then(Value::as_i64);
                                        let xy_val = item.pointer("/color/xy");
                                        if let Some(m) = mirek_val {
                                            patch.insert("mirek".into(), json!(m));
                                            if m > 0 {
                                                patch.insert("color_temp_k".into(), json!(1_000_000 / m));
                                            }
                                        }
                                        if let Some(xy) = xy_val {
                                            patch.insert("xy".into(), xy.clone());
                                        }
                                        if mirek_valid == Some(true)
                                            || (mirek_val.is_some_and(|m| m > 0)
                                                && mirek_valid != Some(false)
                                                && xy_val.is_none())
                                        {
                                            patch.insert("color_mode".into(), json!("ct"));
                                        } else if mirek_valid == Some(false) || xy_val.is_some() {
                                            patch.insert("color_mode".into(), json!("xy"));
                                        }
                                    }
                                    let _ = tx.send(ProviderEvent {
                                        external_resource_id: Some(ext_id),
                                        event_type: "light.updated".into(),
                                        state_patch: Some(Value::Object(patch)),
                                        health: None,
                                        payload: item,
                                    }).await;
                                }
                            }
                        }

                        // Also reconcile zigbee_connectivity so physical wall-switch power cycles
                        // and unreachable bulbs stay accurate even if an SSE event was missed.
                        if let Ok(zcs) =
                            Self::get_v2(rest_client, &host, &cfg.api_key, "zigbee_connectivity").await
                        {
                            for zc in zcs {
                                let Some(zc_id) = zc.get("id").and_then(Value::as_str) else {
                                    continue;
                                };
                                let Some(status) = zc.get("status").and_then(Value::as_str) else {
                                    continue;
                                };
                                let targets = lights_by_zc
                                    .get(zc_id)
                                    .or_else(|| {
                                        zc.pointer("/owner/rid")
                                            .and_then(Value::as_str)
                                            .and_then(|dev| lights_by_device.get(dev))
                                    })
                                    .cloned()
                                    .unwrap_or_default();
                                let reachable = is_zigbee_status_reachable(Some(status));
                                let health = if reachable {
                                    ResourceHealth::Healthy
                                } else {
                                    ResourceHealth::Unreachable
                                };
                                for ext_id in targets {
                                    if last_zigbee_status.get(&ext_id).map(String::as_str) == Some(status) {
                                        continue;
                                    }
                                    let prev_status =
                                        last_zigbee_status.insert(ext_id.clone(), status.to_string());
                                    let mut patch = serde_json::Map::new();
                                    patch.insert("reachable".into(), json!(reachable));
                                    patch.insert("zigbee_status".into(), json!(status));
                                    if reachable
                                        && !is_zigbee_status_reachable(prev_status.as_deref())
                                        && let Some(light_rid) = ext_id.strip_prefix("light:")
                                        && let Ok(items) = Self::get_v2(
                                            rest_client,
                                            &host,
                                            &cfg.api_key,
                                            &format!("light/{light_rid}"),
                                        )
                                        .await
                                        && let Some(l) = items.first()
                                    {
                                        let on = l
                                            .pointer("/on/on")
                                            .and_then(Value::as_bool)
                                            .unwrap_or(true);
                                        let bri = l
                                            .pointer("/dimming/brightness")
                                            .and_then(Value::as_f64)
                                            .map(|b| b.round() as i64);
                                        self.set_last_known(&ext_id, on, bri);
                                        patch.insert("on".into(), json!(on));
                                        if let Some(b) = bri {
                                            patch.insert("brightness".into(), json!(b));
                                        }
                                    }
                                    let _ = tx
                                        .send(ProviderEvent {
                                            external_resource_id: Some(ext_id),
                                            event_type: if reachable {
                                                "light.reachable".into()
                                            } else {
                                                "light.unreachable".into()
                                            },
                                            state_patch: Some(Value::Object(patch)),
                                            health: Some(health),
                                            payload: zc.clone(),
                                        })
                                        .await;
                                }
                            }
                        }
                    }
                    // Self-heal silently stalled Hue Bridge TCP SSE streams after 10 min of silence
                    if last_sse_bytes.elapsed() > Duration::from_secs(600) {
                        tracing::info!(host = %host, "Recycling idle Philips Hue SSE stream");
                        break;
                    }
                }
                chunk = stream.next() => {
                    let Some(res) = chunk else { break };
                    let bytes = res.map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                    last_sse_bytes = Instant::now();
                    buf.push_str(&String::from_utf8_lossy(&bytes).replace("\r\n", "\n"));
                    while let Some(pos) = buf.find("\n\n") {
                        let frame = buf[..pos].to_string();
                        buf.drain(..pos + 2);
                        for line in frame.lines() {
                            if let Some(json_str) = line.strip_prefix("data:")
                                && let Ok(events) = serde_json::from_str::<Vec<Value>>(json_str.trim())
                            {
                                for ev in events {
                                    if let Some(data_arr) = ev.get("data").and_then(Value::as_array) {
                                        for item in data_arr {
                                            let rtype = item.get("type").and_then(Value::as_str).unwrap_or("");
                                            let rid = item.get("id").and_then(Value::as_str).unwrap_or("");
                                            if (rtype == "light" || rtype == "grouped_light") && !rid.is_empty() {
                                                let ext_id = format!("{rtype}:{rid}");
                                                let incoming_on = item.pointer("/on/on").and_then(Value::as_bool);
                                                if let Some(ev_on) = incoming_on
                                                    && self.is_stale_command_echo(&ext_id, ev_on, Duration::from_millis(2500))
                                                {
                                                    // Ignore delayed Hue SSE echoes from an earlier opposite toggle
                                                    // on both individual lights and grouped_lights so UI never snaps back.
                                                    continue;
                                                }
                                                let mut patch = serde_json::Map::new();
                                                if let Some(on) = incoming_on {
                                                    patch.insert("on".into(), json!(on));
                                                }
                                                if let Some(b) = item.pointer("/dimming/brightness").and_then(Value::as_f64) {
                                                    let rounded = b.round() as i64;
                                                    // Hue reports brightness=0.0 on grouped_light when off;
                                                    // preserve last non-zero room brightness instead of wiping it.
                                                    if rtype == "light" || rounded > 0 || incoming_on == Some(true) {
                                                        patch.insert("brightness".into(), json!(rounded));
                                                    }
                                                }
                                                let prev_entry = self.get_last_known(&ext_id);
                                                let next_on = incoming_on.unwrap_or_else(|| prev_entry.map(|p| p.0).unwrap_or(false));
                                                let next_bri = patch
                                                    .get("brightness")
                                                    .and_then(Value::as_i64)
                                                    .or_else(|| prev_entry.and_then(|p| p.1));
                                                self.set_last_known(&ext_id, next_on, next_bri);
                                                let mirek_valid = item
                                                    .pointer("/color_temperature/mirek_valid")
                                                    .and_then(Value::as_bool);
                                                let mirek_val = item
                                                    .pointer("/color_temperature/mirek")
                                                    .and_then(Value::as_i64);
                                                let xy_val = item.pointer("/color/xy");
                                                if let Some(m) = mirek_val {
                                                    patch.insert("mirek".into(), json!(m));
                                                    if m > 0 {
                                                        patch.insert("color_temp_k".into(), json!(1_000_000 / m));
                                                    }
                                                }
                                                if let Some(xy) = xy_val {
                                                    patch.insert("xy".into(), xy.clone());
                                                }
                                                if mirek_valid == Some(true)
                                                    || (mirek_val.is_some_and(|m| m > 0)
                                                        && mirek_valid != Some(false)
                                                        && xy_val.is_none())
                                                {
                                                    patch.insert("color_mode".into(), json!("ct"));
                                                    if xy_val.is_none() {
                                                        patch.insert("xy".into(), Value::Null);
                                                    }
                                                } else if mirek_valid == Some(false) || xy_val.is_some() {
                                                    patch.insert("color_mode".into(), json!("xy"));
                                                }
                                                if !patch.is_empty() {
                                                    let ext_full = format!("{rtype}:{rid}");
                                                    if rtype == "light" {
                                                        patch.insert("reachable".into(), json!(true));
                                                        last_zigbee_status.insert(
                                                            ext_full.clone(),
                                                            "connected".into(),
                                                        );
                                                    }
                                                    let _ = tx.send(ProviderEvent {
                                                        external_resource_id: Some(ext_full),
                                                        event_type: "light.updated".into(),
                                                        state_patch: Some(Value::Object(patch)),
                                                        health: if rtype == "light" {
                                                            Some(ResourceHealth::Healthy)
                                                        } else {
                                                            None
                                                        },
                                                        payload: item.clone(),
                                                    }).await;
                                                }
                                            } else if rtype == "scene"
                                                && !rid.is_empty()
                                                && let Some(active_state) =
                                                    item.pointer("/status/active").and_then(Value::as_str)
                                                && let Some(gl_ext) = group_ext_by_scene.get(rid)
                                            {
                                                let is_active = active_state == "static"
                                                    || active_state == "dynamic_palette";
                                                let _ = tx.send(ProviderEvent {
                                                    external_resource_id: Some(gl_ext.clone()),
                                                    event_type: if is_active {
                                                        "scene.activated".into()
                                                    } else {
                                                        "scene.deactivated".into()
                                                    },
                                                    state_patch: Some(json!({
                                                        "active_scene": if is_active { Value::String(rid.to_string()) } else { Value::Null },
                                                    })),
                                                    health: None,
                                                    payload: item.clone(),
                                                }).await;
                                            } else if rtype == "zigbee_connectivity"
                                                && !rid.is_empty()
                                                && let Some(status) = item.get("status").and_then(Value::as_str)
                                            {
                                                let mut targets = lights_by_zc
                                                    .get(rid)
                                                    .or_else(|| {
                                                        item.pointer("/owner/rid")
                                                            .and_then(Value::as_str)
                                                            .and_then(|dev| lights_by_device.get(dev))
                                                    })
                                                    .cloned()
                                                    .unwrap_or_default();
                                                if targets.is_empty() {
                                                    let rest_client = &self.http_client;
                                                    let fresh_lights = Self::get_v2(rest_client, &host, &cfg.api_key, "light")
                                                        .await
                                                        .unwrap_or_default();
                                                    let fresh_zcs = Self::get_v2(rest_client, &host, &cfg.api_key, "zigbee_connectivity")
                                                        .await
                                                        .unwrap_or_default();
                                                    refresh_connectivity_index(
                                                        &fresh_lights,
                                                        &fresh_zcs,
                                                        &mut lights_by_device,
                                                        &mut lights_by_zc,
                                                    );
                                                    targets = lights_by_zc
                                                        .get(rid)
                                                        .or_else(|| {
                                                            item.pointer("/owner/rid")
                                                                .and_then(Value::as_str)
                                                                .and_then(|dev| lights_by_device.get(dev))
                                                        })
                                                        .cloned()
                                                        .unwrap_or_default();
                                                }
                                                let reachable = is_zigbee_status_reachable(Some(status));
                                                let health = if reachable {
                                                    ResourceHealth::Healthy
                                                } else {
                                                    ResourceHealth::Unreachable
                                                };
                                                for ext_id in targets {
                                                    let prev_status = last_zigbee_status
                                                        .insert(ext_id.clone(), status.to_string());
                                                    let mut patch = serde_json::Map::new();
                                                    patch.insert("reachable".into(), json!(reachable));
                                                    patch.insert("zigbee_status".into(), json!(status));
                                                    // When a bulb powers back on after a manual wall-switch flip,
                                                    // immediately fetch its live on/brightness state from the Bridge
                                                    // so the UI updates reachability + power atomically.
                                                    if reachable
                                                        && !is_zigbee_status_reachable(
                                                            prev_status.as_deref(),
                                                        )
                                                        && let Some(light_rid) =
                                                            ext_id.strip_prefix("light:")
                                                        && let Ok(items) = Self::get_v2(
                                                            &self.http_client,
                                                            &host,
                                                            &cfg.api_key,
                                                            &format!("light/{light_rid}"),
                                                        )
                                                        .await
                                                        && let Some(l) = items.first()
                                                    {
                                                        let on = l
                                                            .pointer("/on/on")
                                                            .and_then(Value::as_bool)
                                                            .unwrap_or(true);
                                                        let bri = l
                                                            .pointer("/dimming/brightness")
                                                            .and_then(Value::as_f64)
                                                            .map(|b| b.round() as i64);
                                                        self.set_last_known(&ext_id, on, bri);
                                                        patch.insert("on".into(), json!(on));
                                                        if let Some(b) = bri {
                                                            patch.insert("brightness".into(), json!(b));
                                                        }
                                                    }
                                                    let _ = tx.send(ProviderEvent {
                                                        external_resource_id: Some(ext_id),
                                                        event_type: if reachable {
                                                            "light.reachable".into()
                                                        } else {
                                                            "light.unreachable".into()
                                                        },
                                                        state_patch: Some(Value::Object(patch)),
                                                        health: Some(health),
                                                        payload: item.clone(),
                                                    }).await;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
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
        let cfg: HueConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let host = normalize_bridge_host(&cfg.host);
        let client = &self.http_client;

        let (rtype, rid) = external_resource_id
            .split_once(':')
            .ok_or_else(|| IntegrationError::InvalidConfig("invalid Hue resource ID".into()))?;

        if command_name == "light.identify" {
            let resp = client
                .put(format!("https://{host}/clip/v2/resource/{rtype}/{rid}"))
                .header("hue-application-key", &cfg.api_key)
                .json(&json!({"alert": {"action": "breathe"}}))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            if !resp.status().is_success() {
                return Err(IntegrationError::Upstream(format!(
                    "Hue identify returned HTTP {}",
                    resp.status()
                )));
            }
            return Ok(ProviderCommandResult {
                confirmed: true,
                state_patch: None,
                output: json!({"identified": true}),
            });
        }

        if command_name == "light.set_label" {
            let new_name = input
                .get("name")
                .or_else(|| input.get("label"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| IntegrationError::InvalidConfig("missing 'name'".into()))?;
            let resp = client
                .put(format!("https://{host}/clip/v2/resource/{rtype}/{rid}"))
                .header("hue-application-key", &cfg.api_key)
                .json(&json!({"metadata": {"name": new_name}}))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            if !resp.status().is_success() {
                return Err(IntegrationError::Upstream(format!(
                    "Hue rename /{rtype}/{rid} returned HTTP {}",
                    resp.status()
                )));
            }
            // Also rename the owning Hue device so Apple Home & Hue Bridge stay 100% aligned
            if rtype == "light"
                && let Ok(light_rows) =
                    Self::get_v2(client, &host, &cfg.api_key, &format!("light/{rid}")).await
                && let Some(owner_id) = light_rows
                    .first()
                    .and_then(|v| v.pointer("/owner/rid"))
                    .and_then(Value::as_str)
            {
                let _ = client
                    .put(format!("https://{host}/clip/v2/resource/device/{owner_id}"))
                    .header("hue-application-key", &cfg.api_key)
                    .json(&json!({"metadata": {"name": new_name}}))
                    .send()
                    .await;
            }
            return Ok(ProviderCommandResult {
                confirmed: true,
                state_patch: None,
                output: json!({"name": new_name, "updated": true}),
            });
        }

        if command_name == "light.set_room" {
            if rtype != "light" {
                return Err(IntegrationError::InvalidConfig(
                    "light.set_room only applies to individual Hue lights".into(),
                ));
            }
            let clear_room = input
                .get("clear_room")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let target_room_name = input
                .get("room_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if !clear_room && target_room_name.is_none() {
                return Err(IntegrationError::InvalidConfig(
                    "missing 'room_name' (or set clear_room: true to remove from room)".into(),
                ));
            }

            let light_rows =
                Self::get_v2(client, &host, &cfg.api_key, &format!("light/{rid}")).await?;
            let device_id = light_rows
                .first()
                .and_then(|v| v.pointer("/owner/rid"))
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    IntegrationError::Upstream(
                        "Could not resolve Hue owning device for this light".into(),
                    )
                })?
                .to_string();

            let rooms = Self::get_v2(client, &host, &cfg.api_key, "room").await?;
            let mut target_room_id: Option<String> = None;
            let mut target_children: Vec<Value> = Vec::new();

            for rm in &rooms {
                let Some(rm_id) = rm.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let rm_name = rm
                    .pointer("/metadata/name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let children = rm
                    .get("children")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let matches_this_light = |c: &Value| {
                    let rt = c.get("rtype").and_then(Value::as_str);
                    let r = c.get("rid").and_then(Value::as_str);
                    (rt == Some("device") && r == Some(device_id.as_str()))
                        || (rt == Some("light") && r == Some(rid))
                };
                let contains_dev = children.iter().any(matches_this_light);

                if !clear_room
                    && let Some(want_room) = target_room_name
                    && rm_name.eq_ignore_ascii_case(want_room)
                {
                    target_room_id = Some(rm_id.to_string());
                    target_children = children;
                    continue;
                }

                // Remove the device from its previous Hue Room (Hue devices belong to 0 or 1 room)
                if contains_dev {
                    let filtered: Vec<Value> = children
                        .into_iter()
                        .filter(|c| !matches_this_light(c))
                        .collect();
                    let resp = client
                        .put(format!("https://{host}/clip/v2/resource/room/{rm_id}"))
                        .header("hue-application-key", &cfg.api_key)
                        .json(&json!({"children": filtered}))
                        .send()
                        .await
                        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                    if !resp.status().is_success() {
                        return Err(IntegrationError::Upstream(format!(
                            "Failed removing Hue light from old room '{rm_name}' (HTTP {})",
                            resp.status()
                        )));
                    }
                }
            }

            if clear_room {
                return Ok(ProviderCommandResult {
                    confirmed: true,
                    state_patch: None,
                    output: json!({
                        "room_name": "",
                        "cleared_room": true,
                        "device_id": device_id,
                        "created_room": false,
                    }),
                });
            }

            let target_room_name = target_room_name.unwrap_or_default();
            let created_room = if let Some(dest_id) = target_room_id {
                let already_in = target_children.iter().any(|c| {
                    c.get("rtype").and_then(Value::as_str) == Some("device")
                        && c.get("rid").and_then(Value::as_str) == Some(device_id.as_str())
                });
                if !already_in {
                    target_children.push(json!({"rid": device_id, "rtype": "device"}));
                    let resp = client
                        .put(format!("https://{host}/clip/v2/resource/room/{dest_id}"))
                        .header("hue-application-key", &cfg.api_key)
                        .json(&json!({"children": target_children}))
                        .send()
                        .await
                        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                    if !resp.status().is_success() {
                        return Err(IntegrationError::Upstream(format!(
                            "Failed adding Hue light to room '{target_room_name}' (HTTP {})",
                            resp.status()
                        )));
                    }
                }
                false
            } else {
                let archetype = infer_hue_room_archetype(target_room_name);
                let resp = client
                    .post(format!("https://{host}/clip/v2/resource/room"))
                    .header("hue-application-key", &cfg.api_key)
                    .json(&json!({
                        "metadata": {
                            "name": target_room_name,
                            "archetype": archetype,
                        },
                        "children": [{"rid": device_id, "rtype": "device"}]
                    }))
                    .send()
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                if !resp.status().is_success() {
                    return Err(IntegrationError::Upstream(format!(
                        "Failed creating Hue room '{target_room_name}' (HTTP {})",
                        resp.status()
                    )));
                }
                true
            };

            return Ok(ProviderCommandResult {
                confirmed: true,
                state_patch: None,
                output: json!({
                    "room_name": target_room_name,
                    "device_id": device_id,
                    "created_room": created_room,
                }),
            });
        }

        if command_name == "scene.activate" {
            let scene_id = input
                .get("scene_id")
                .and_then(Value::as_str)
                .ok_or_else(|| IntegrationError::InvalidConfig("missing 'scene_id'".into()))?;
            let resp = self
                .put_v2_command(
                    &host,
                    &cfg.api_key,
                    &format!("scene/{scene_id}"),
                    &json!({"recall": {"action": "active", "duration": 200}}),
                )
                .await?;
            if !resp.status().is_success() {
                return Err(IntegrationError::Upstream(format!(
                    "Hue scene recall returned HTTP {}",
                    resp.status()
                )));
            }
            return Ok(ProviderCommandResult {
                confirmed: true,
                state_patch: Some(json!({"on": true, "active_scene": scene_id})),
                output: json!({"scene_id": scene_id, "activated": true}),
            });
        }

        let mut body = serde_json::Map::new();
        let mut patch = serde_json::Map::new();

        match command_name {
            "switch.set_state" => {
                let on = input
                    .get("on")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'on'".into()))?;
                body.insert("on".into(), json!({"on": on}));
                body.insert("dynamics".into(), json!({"duration": 100}));
                patch.insert("on".into(), json!(on));
            }
            "light.set_brightness" => {
                let brightness = input
                    .get("brightness")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'brightness'".into()))?
                    .clamp(0, 100);
                body.insert("on".into(), json!({"on": brightness > 0}));
                if brightness > 0 {
                    body.insert("dimming".into(), json!({"brightness": brightness as f64}));
                }
                body.insert("dynamics".into(), json!({"duration": 100}));
                patch.insert("on".into(), json!(brightness > 0));
                patch.insert("brightness".into(), json!(brightness));
            }
            "light.set_color_temp" => {
                let mirek = if let Some(m) = input.get("mirek").and_then(Value::as_i64) {
                    m.clamp(153, 500)
                } else if let Some(k) = input.get("color_temp_k").and_then(Value::as_i64) {
                    (1_000_000 / k.clamp(2000, 6500)).clamp(153, 500)
                } else {
                    return Err(IntegrationError::InvalidConfig(
                        "provide color_temp_k or mirek".into(),
                    ));
                };
                body.insert("on".into(), json!({"on": true}));
                body.insert("color_temperature".into(), json!({"mirek": mirek}));
                if let Some(b) = input.get("brightness").and_then(Value::as_i64) {
                    let b = b.clamp(1, 100);
                    body.insert("dimming".into(), json!({"brightness": b as f64}));
                    patch.insert("brightness".into(), json!(b));
                }
                body.insert("dynamics".into(), json!({"duration": 120}));
                patch.insert("on".into(), json!(true));
                patch.insert("color_mode".into(), json!("ct"));
                patch.insert("mirek".into(), json!(mirek));
                patch.insert("color_temp_k".into(), json!(1_000_000 / mirek));
                patch.insert("xy".into(), Value::Null);
            }
            "light.set_color" => {
                let (x, y) = if let (Some(x), Some(y)) = (
                    input.get("x").and_then(Value::as_f64),
                    input.get("y").and_then(Value::as_f64),
                ) {
                    (x.clamp(0.0, 1.0), y.clamp(0.0, 1.0))
                } else {
                    let h = input.get("hue").and_then(Value::as_f64).unwrap_or(30.0);
                    let s = input
                        .get("saturation")
                        .and_then(Value::as_f64)
                        .unwrap_or(80.0);
                    hsv_to_cie_xy(h, s)
                };
                body.insert("on".into(), json!({"on": true}));
                body.insert("color".into(), json!({"xy": {"x": x, "y": y}}));
                if let Some(b) = input.get("brightness").and_then(Value::as_i64) {
                    let b = b.clamp(1, 100);
                    body.insert("dimming".into(), json!({"brightness": b as f64}));
                    patch.insert("brightness".into(), json!(b));
                }
                body.insert("dynamics".into(), json!({"duration": 120}));
                patch.insert("on".into(), json!(true));
                patch.insert("color_mode".into(), json!("xy"));
                patch.insert("xy".into(), json!({"x": x, "y": y}));
            }
            other => return Err(IntegrationError::UnsupportedCommand(other.to_string())),
        }

        let commanded_on = patch.get("on").and_then(Value::as_bool);
        let commanded_bri = patch.get("brightness").and_then(Value::as_i64);
        if let Some(on) = commanded_on {
            self.record_cascaded_command(external_resource_id, on);
        }

        let resp = self
            .put_v2_command(
                &host,
                &cfg.api_key,
                &format!("{rtype}/{rid}"),
                &Value::Object(body),
            )
            .await?;

        let status = resp.status();
        let resp_body = resp.json::<Value>().await.ok();
        if !status.is_success() {
            let err_desc = resp_body
                .as_ref()
                .and_then(|v| v.get("errors"))
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(|e| e.get("description"))
                .and_then(Value::as_str)
                .unwrap_or("");
            return Err(IntegrationError::Upstream(format!(
                "Hue v2 PUT /{rtype}/{rid} returned HTTP {status}{}",
                if err_desc.is_empty() {
                    String::new()
                } else {
                    format!(": {err_desc}")
                }
            )));
        }

        // Hue CLIP v2 can return HTTP 200 with a non-empty `errors` array when a single
        // light is rejected or unreachable on the Zigbee mesh (unless `data` also succeeded).
        if let Some(ref v) = resp_body {
            let data_empty = v
                .get("data")
                .and_then(Value::as_array)
                .is_none_or(Vec::is_empty);
            if data_empty
                && let Some(err_desc) = v
                    .get("errors")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|e| e.get("description"))
                    .and_then(Value::as_str)
            {
                return Err(IntegrationError::Upstream(format!(
                    "Hue Bridge rejected /{rtype}/{rid}: {err_desc}"
                )));
            }
        }

        if let Some(on) = commanded_on {
            self.record_cascaded_command(external_resource_id, on);
            self.set_last_known(external_resource_id, on, commanded_bri);
        }

        if rtype == "light" {
            patch.insert("reachable".into(), json!(true));
        }
        let patch_val = Value::Object(patch);
        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(patch_val.clone()),
            output: json!({"applied": patch_val}),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::is_zigbee_status_reachable;

    #[test]
    fn only_disconnected_is_unreachable_connectivity_issue_stays_controllable() {
        assert!(is_zigbee_status_reachable(Some("connected")));
        assert!(is_zigbee_status_reachable(Some("connectivity_issue")));
        assert!(is_zigbee_status_reachable(None));
        assert!(!is_zigbee_status_reachable(Some("disconnected")));
    }

    #[test]
    fn reconcile_discovery_prunes_orphaned_hue_light_groups() {
        use super::*;
        use crate::IntegrationProvider;
        let provider = PhilipsHueProvider::new();
        let make_res = |ext: &str, kind: ResourceKind| Resource {
            id: sentinel_core::ResourceId::new(),
            integration_instance_id: IntegrationInstanceId::new(),
            external_id: ext.into(),
            name: ext.into(),
            kind,
            manufacturer: None,
            model: None,
            firmware_version: None,
            health: ResourceHealth::Healthy,
            trust_state: sentinel_core::TrustState::Authorized,
            apple_home_mode: AppleHomeMode::NativeDirect,
            capabilities: vec![],
            state: json!({}),
            metadata: BTreeMap::new(),
            last_seen_at: None,
            created_at: chrono::Utc::now(),
            updated_at: chrono::Utc::now(),
        };
        let existing = vec![
            make_res("light:l1", ResourceKind::Light),
            make_res("grouped_light:g1", ResourceKind::LightGroup),
            make_res("grouped_light:g-empty", ResourceKind::LightGroup),
        ];
        let mut discovered = vec![
            DiscoveredResource {
                external_id: "light:l1".into(),
                name: "Bulb".into(),
                kind: ResourceKind::Light,
                manufacturer: None,
                model: None,
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![],
                state: json!({}),
                metadata: BTreeMap::new(),
            },
            DiscoveredResource {
                external_id: "grouped_light:g1".into(),
                name: "Living Room".into(),
                kind: ResourceKind::LightGroup,
                manufacturer: None,
                model: None,
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![],
                state: json!({}),
                metadata: BTreeMap::new(),
            },
        ];
        let pruned = provider.reconcile_discovery(&existing, &[], &mut discovered);
        assert_eq!(pruned, vec!["grouped_light:g-empty".to_string()]);
    }
}
