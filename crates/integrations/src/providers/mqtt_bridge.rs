//! Native pure-Rust MQTT 3.1.1 Bridge Provider for Sentinel.
//!
//! Unlocks Zigbee2MQTT, Z-Wave JS, ESPHome, Shelly, Ratgdo garage controllers,
//! water leak sensors, contact sensors, switches, lights, and smart locks over a single
//! local TCP broker connection with zero external C dependencies.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{RwLock, mpsc};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, MetricValue, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind, SetupFlowDescriptor, TelemetrySample, metrics,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MqttMappedDevice {
    pub id: String,
    pub name: String,
    /// "switch" | "light" | "lock" | "garage_door" | "leak_sensor" | "contact_sensor" | "sensor"
    #[serde(default = "default_switch_kind")]
    pub kind: String,
    pub state_topic: String,
    #[serde(default)]
    pub command_topic: Option<String>,
    #[serde(default = "default_payload_on")]
    pub payload_on: String,
    #[serde(default = "default_payload_off")]
    pub payload_off: String,
    /// Optional JSON property path to read from JSON payloads (e.g. "state" or "temperature")
    #[serde(default)]
    pub value_key: Option<String>,
    #[serde(default)]
    pub manufacturer: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

fn default_switch_kind() -> String {
    "switch".into()
}
fn default_payload_on() -> String {
    "ON".into()
}
fn default_payload_off() -> String {
    "OFF".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MqttBridgeConfig {
    pub host: String,
    #[serde(default = "default_mqtt_port")]
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default = "default_client_id")]
    pub client_id: String,
    #[serde(default = "default_discovery_prefix")]
    pub discovery_prefix: String,
    #[serde(default = "default_true")]
    pub enable_ha_discovery: bool,
    #[serde(default = "default_true")]
    pub enable_zigbee2mqtt: bool,
    #[serde(default)]
    pub devices: Vec<MqttMappedDevice>,
}

fn default_mqtt_port() -> u16 {
    1883
}
fn default_client_id() -> String {
    "sentinel-mqtt-bridge".into()
}
fn default_discovery_prefix() -> String {
    "homeassistant".into()
}
fn default_true() -> bool {
    true
}

/// Cached topic mapping for both statically configured and dynamically discovered MQTT devices
/// (Home Assistant Discovery & Zigbee2MQTT).
#[derive(Debug, Clone)]
pub struct DiscoveredMqttTopicEntry {
    pub external_id: String,
    pub name: String,
    pub kind: String,
    pub state_topic: String,
    pub command_topic: Option<String>,
    pub payload_on: String,
    pub payload_off: String,
    pub value_key: Option<String>,
    pub value_template: Option<String>,
    pub availability_topic: Option<String>,
}

#[derive(Clone, Default)]
pub struct MqttBridgeProvider {
    discovered_topics: Arc<RwLock<HashMap<String, DiscoveredMqttTopicEntry>>>,
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
}

impl MqttBridgeProvider {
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

    async fn upsert_topic_entry(&self, entry: DiscoveredMqttTopicEntry) {
        if entry.state_topic.trim().is_empty() {
            return;
        }
        let mut guard = self.discovered_topics.write().await;
        guard.insert(entry.state_topic.clone(), entry);
    }

    async fn find_entry_for_command(
        &self,
        cfg: &MqttBridgeConfig,
        external_resource_id: &str,
    ) -> Option<DiscoveredMqttTopicEntry> {
        let bare_id = external_resource_id.trim_start_matches("mqtt:");
        if let Some(dev) = cfg.devices.iter().find(|d| d.id.trim() == bare_id) {
            return Some(DiscoveredMqttTopicEntry {
                external_id: format!("mqtt:{}", dev.id.trim()),
                name: dev.name.clone(),
                kind: dev.kind.clone(),
                state_topic: dev.state_topic.trim().to_string(),
                command_topic: dev.command_topic.clone(),
                payload_on: dev.payload_on.clone(),
                payload_off: dev.payload_off.clone(),
                value_key: dev.value_key.clone(),
                value_template: None,
                availability_topic: None,
            });
        }
        let guard = self.discovered_topics.read().await;
        guard
            .values()
            .find(|entry| {
                entry.external_id == external_resource_id
                    || entry.external_id.trim_start_matches("mqtt:") == bare_id
            })
            .cloned()
    }

    fn parse_config(config: &Value) -> IntegrationResult<MqttBridgeConfig> {
        let cfg: MqttBridgeConfig = serde_json::from_value(config.clone()).map_err(|e| {
            IntegrationError::InvalidConfig(format!("invalid mqtt_bridge config: {e}"))
        })?;
        if cfg.host.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "MQTT broker host is required".into(),
            ));
        }
        if cfg.port == 0 {
            return Err(IntegrationError::InvalidConfig(
                "MQTT broker port must be non-zero".into(),
            ));
        }
        Ok(cfg)
    }
}

// ── Minimal Pure-Rust MQTT 3.1.1 Wire Codec ──────────────────────────────────

fn encode_remaining_length(mut len: usize, out: &mut Vec<u8>) {
    loop {
        let mut byte = (len % 128) as u8;
        len /= 128;
        if len > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if len == 0 {
            break;
        }
    }
}

fn push_mqtt_str(out: &mut Vec<u8>, s: &str) {
    let bytes = s.as_bytes();
    let len = bytes.len().min(u16::MAX as usize) as u16;
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&bytes[..len as usize]);
}

pub fn encode_connect(
    client_id: &str,
    username: Option<&str>,
    password: Option<&str>,
    keep_alive_secs: u16,
) -> Vec<u8> {
    let mut vh_payload = Vec::with_capacity(64);
    push_mqtt_str(&mut vh_payload, "MQTT");
    vh_payload.push(4); // MQTT 3.1.1

    let has_user = username.is_some_and(|u| !u.is_empty());
    let has_pass = has_user && password.is_some_and(|p| !p.is_empty());
    let mut flags: u8 = 0x02; // CleanSession
    if has_user {
        flags |= 0x80;
    }
    if has_pass {
        flags |= 0x40;
    }
    vh_payload.push(flags);
    vh_payload.extend_from_slice(&keep_alive_secs.to_be_bytes());
    push_mqtt_str(&mut vh_payload, client_id);
    if has_user && let Some(u) = username {
        push_mqtt_str(&mut vh_payload, u);
    }
    if has_pass && let Some(p) = password {
        push_mqtt_str(&mut vh_payload, p);
    }

    let mut pkt = Vec::with_capacity(vh_payload.len() + 5);
    pkt.push(0x10); // CONNECT
    encode_remaining_length(vh_payload.len(), &mut pkt);
    pkt.extend_from_slice(&vh_payload);
    pkt
}

pub fn encode_subscribe(packet_id: u16, topics: &[String]) -> Vec<u8> {
    let mut body = Vec::with_capacity(64);
    body.extend_from_slice(&packet_id.to_be_bytes());
    for topic in topics {
        push_mqtt_str(&mut body, topic);
        body.push(0x00); // QoS 0
    }
    let mut pkt = Vec::with_capacity(body.len() + 5);
    pkt.push(0x82); // SUBSCRIBE
    encode_remaining_length(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

pub fn encode_publish(topic: &str, payload: &[u8], retain: bool) -> Vec<u8> {
    let mut body = Vec::with_capacity(topic.len() + payload.len() + 4);
    push_mqtt_str(&mut body, topic);
    body.extend_from_slice(payload);
    let mut pkt = Vec::with_capacity(body.len() + 5);
    pkt.push(if retain { 0x31 } else { 0x30 }); // PUBLISH QoS 0
    encode_remaining_length(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

pub fn decode_publish_body(flags: u8, body: &[u8]) -> Option<(String, Vec<u8>)> {
    if body.len() < 2 {
        return None;
    }
    let topic_len = u16::from_be_bytes([body[0], body[1]]) as usize;
    if body.len() < 2 + topic_len {
        return None;
    }
    let topic = String::from_utf8_lossy(&body[2..2 + topic_len]).to_string();
    let qos = (flags >> 1) & 0x03;
    let payload_offset = 2 + topic_len + if qos > 0 { 2 } else { 0 };
    if body.len() < payload_offset {
        return None;
    }
    Some((topic, body[payload_offset..].to_vec()))
}

async fn read_mqtt_packet(stream: &mut TcpStream) -> std::io::Result<(u8, Vec<u8>)> {
    let mut first = [0u8; 1];
    stream.read_exact(&mut first).await?;
    let header = first[0];
    let mut mult: usize = 1;
    let mut rem_len: usize = 0;
    for _ in 0..4 {
        let mut b = [0u8; 1];
        stream.read_exact(&mut b).await?;
        rem_len += ((b[0] & 0x7f) as usize) * mult;
        if (b[0] & 0x80) == 0 {
            break;
        }
        mult *= 128;
    }
    if rem_len > 2 * 1024 * 1024 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "MQTT packet exceeds 2MB safety cap",
        ));
    }
    let mut body = vec![0u8; rem_len];
    if rem_len > 0 {
        stream.read_exact(&mut body).await?;
    }
    Ok((header, body))
}

async fn mqtt_connect(cfg: &MqttBridgeConfig, suffix: &str) -> IntegrationResult<TcpStream> {
    let addr = format!("{}:{}", cfg.host.trim(), cfg.port);
    let mut stream = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(&addr))
        .await
        .map_err(|_| {
            IntegrationError::ConnectionFailed(format!("MQTT connect timed out ({addr})"))
        })?
        .map_err(|e| {
            IntegrationError::ConnectionFailed(format!("MQTT TCP connect failed ({addr}): {e}"))
        })?;

    let cid = format!("{}-{suffix}", cfg.client_id.trim());
    let connect_pkt = encode_connect(&cid, cfg.username.as_deref(), cfg.password.as_deref(), 45);
    stream
        .write_all(&connect_pkt)
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("MQTT write CONNECT: {e}")))?;

    let (hdr, body) = tokio::time::timeout(Duration::from_secs(5), read_mqtt_packet(&mut stream))
        .await
        .map_err(|_| IntegrationError::ConnectionFailed("MQTT CONNACK timeout".into()))?
        .map_err(|e| IntegrationError::ConnectionFailed(format!("MQTT read CONNACK: {e}")))?;

    if (hdr >> 4) != 2 || body.len() < 2 {
        return Err(IntegrationError::ConnectionFailed(
            "unexpected MQTT handshake response".into(),
        ));
    }
    if body[1] != 0 {
        return Err(IntegrationError::AuthFailed(format!(
            "MQTT broker rejected connection (code {})",
            body[1]
        )));
    }
    Ok(stream)
}

fn map_kind_and_caps(kind_str: &str, has_cmd: bool) -> (ResourceKind, Vec<Capability>) {
    match kind_str.to_ascii_lowercase().as_str() {
        "light" => (
            ResourceKind::Light,
            vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::Dimmable).with_commands(["light.set_brightness"]),
            ],
        ),
        "lock" => (
            ResourceKind::Lock,
            vec![
                Capability::new(CapabilityKind::LockControl)
                    .with_commands(["lock.lock", "lock.unlock"]),
            ],
        ),
        "garage_door" | "cover" | "garage" => (
            ResourceKind::GarageDoor,
            vec![
                Capability::new(CapabilityKind::CoverControl).with_commands([
                    "garage.open",
                    "garage.close",
                    "garage.stop",
                ]),
            ],
        ),
        "leak_sensor" | "moisture" | "water_leak" => (
            ResourceKind::Sensor,
            vec![
                Capability::new(CapabilityKind::LeakSensing),
                Capability::new(CapabilityKind::BatteryMonitoring),
            ],
        ),
        "contact_sensor" | "door" | "window" | "binary_sensor" => (
            ResourceKind::Sensor,
            vec![
                Capability::new(CapabilityKind::ContactSensing),
                Capability::new(CapabilityKind::BatteryMonitoring),
            ],
        ),
        "energy_sensor" => (
            ResourceKind::Sensor,
            vec![
                Capability::new(CapabilityKind::EnergyMonitoring),
                Capability::new(CapabilityKind::HealthReporting),
            ],
        ),
        "sensor" => (
            ResourceKind::Sensor,
            vec![
                Capability::new(CapabilityKind::TemperatureSensing),
                Capability::new(CapabilityKind::HumiditySensing),
                Capability::new(CapabilityKind::EnergyMonitoring),
            ],
        ),
        _ => {
            let mut caps = vec![
                Capability::new(CapabilityKind::HealthReporting),
                Capability::new(CapabilityKind::EnergyMonitoring),
            ];
            if has_cmd {
                caps.push(
                    Capability::new(CapabilityKind::Switchable)
                        .with_commands(["switch.set_state", "mqtt.publish"]),
                );
            }
            (ResourceKind::Switch, caps)
        }
    }
}

fn parse_ha_discovery_with_entry(
    topic: &str,
    payload: &[u8],
) -> Option<(DiscoveredResource, DiscoveredMqttTopicEntry)> {
    let parts: Vec<&str> = topic.split('/').collect();
    if parts.len() < 4 || parts.last() != Some(&"config") {
        return None;
    }
    let component = parts[1];
    let val: Value = serde_json::from_slice(payload).ok()?;
    let obj = val.as_object()?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .or_else(|| val.pointer("/device/name").and_then(Value::as_str))?
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    let unique_id = obj
        .get("unique_id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format!("{}_{}", component, parts[2]));
    let state_topic = obj
        .get("state_topic")
        .or_else(|| obj.get("stat_t"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let command_topic = obj
        .get("command_topic")
        .or_else(|| obj.get("cmd_t"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let dev_class = obj
        .get("device_class")
        .or_else(|| obj.get("dev_cla"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let payload_on = obj
        .get("payload_on")
        .or_else(|| obj.get("pl_on"))
        .and_then(Value::as_str)
        .unwrap_or("ON")
        .to_string();
    let payload_off = obj
        .get("payload_off")
        .or_else(|| obj.get("pl_off"))
        .and_then(Value::as_str)
        .unwrap_or("OFF")
        .to_string();
    let value_template = obj
        .get("value_template")
        .or_else(|| obj.get("val_tpl"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let availability_topic = obj
        .get("availability_topic")
        .or_else(|| obj.get("avty_t"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mapped_kind = match (component, dev_class) {
        ("light", _) => "light",
        ("lock", _) => "lock",
        ("cover", _) => "garage_door",
        ("binary_sensor", "moisture" | "water") => "leak_sensor",
        ("binary_sensor", _) => "contact_sensor",
        ("sensor", "power" | "energy" | "voltage" | "current") => "energy_sensor",
        ("sensor", _) => "sensor",
        _ => "switch",
    };
    let (kind, capabilities) = map_kind_and_caps(mapped_kind, command_topic.is_some());
    let external_id = format!("mqtt:{unique_id}");
    let mut metadata = BTreeMap::new();
    metadata.insert("provider".into(), json!("mqtt_bridge"));
    metadata.insert("protocol".into(), json!("mqtt"));
    metadata.insert("state_topic".into(), json!(state_topic));
    if let Some(ref ct) = command_topic {
        metadata.insert("command_topic".into(), json!(ct));
    }
    if let Some(ref av) = availability_topic {
        metadata.insert("availability_topic".into(), json!(av));
    }
    metadata.insert("ha_component".into(), json!(component));
    if !dev_class.is_empty() {
        metadata.insert("device_class".into(), json!(dev_class));
    }
    let resource = DiscoveredResource {
        external_id: external_id.clone(),
        name: name.clone(),
        kind,
        manufacturer: val
            .pointer("/device/manufacturer")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| Some("MQTT".into())),
        model: val
            .pointer("/device/model")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| Some(format!("HA Discovery ({component})"))),
        firmware_version: val
            .pointer("/device/sw_version")
            .and_then(Value::as_str)
            .map(str::to_string),
        health: ResourceHealth::Healthy,
        default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
        capabilities,
        state: json!({ "reachable": true, "protocol": "mqtt" }),
        metadata,
    };
    let entry = DiscoveredMqttTopicEntry {
        external_id,
        name,
        kind: mapped_kind.to_string(),
        state_topic,
        command_topic,
        payload_on,
        payload_off,
        value_key: None,
        value_template,
        availability_topic,
    };
    Some((resource, entry))
}

pub fn parse_ha_discovery_message(topic: &str, payload: &[u8]) -> Option<DiscoveredResource> {
    parse_ha_discovery_with_entry(topic, payload).map(|(res, _)| res)
}

fn parse_z2m_bridge_devices(payload: &[u8]) -> Vec<(DiscoveredResource, DiscoveredMqttTopicEntry)> {
    let Ok(Value::Array(zdevs)) = serde_json::from_slice::<Value>(payload) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(zdevs.len());
    for zd in zdevs {
        let fname = zd
            .get("friendly_name")
            .and_then(Value::as_str)
            .unwrap_or("");
        let dtype = zd.get("type").and_then(Value::as_str).unwrap_or("");
        if fname.is_empty() || dtype.eq_ignore_ascii_case("Coordinator") {
            continue;
        }
        let ieee = zd
            .get("ieee_address")
            .and_then(Value::as_str)
            .unwrap_or(fname);
        let ext_id = format!("mqtt:z2m:{ieee}");
        let state_topic = format!("zigbee2mqtt/{fname}");
        let command_topic = format!("zigbee2mqtt/{fname}/set");

        let mut metadata = BTreeMap::new();
        metadata.insert("provider".into(), json!("mqtt_bridge"));
        metadata.insert("protocol".into(), json!("zigbee2mqtt"));
        metadata.insert("state_topic".into(), json!(state_topic));
        metadata.insert("command_topic".into(), json!(command_topic));

        // Infer richer kind if Z2M exposes definition exposes
        let exposes_str = zd
            .pointer("/definition/exposes")
            .map(ToString::to_string)
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mapped_kind = if exposes_str.contains("\"type\":\"light\"") {
            "light"
        } else if exposes_str.contains("\"type\":\"lock\"") {
            "lock"
        } else if exposes_str.contains("water_leak") {
            "leak_sensor"
        } else if exposes_str.contains("\"contact\"") {
            "contact_sensor"
        } else if exposes_str.contains("\"type\":\"switch\"") || exposes_str.contains("\"state\"") {
            "switch"
        } else {
            "sensor"
        };
        let (kind, caps) = map_kind_and_caps(mapped_kind, true);
        let resource = DiscoveredResource {
            external_id: ext_id.clone(),
            name: fname.to_string(),
            kind,
            manufacturer: zd
                .get("manufacturer")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| Some("Zigbee2MQTT".into())),
            model: zd
                .pointer("/definition/model")
                .and_then(Value::as_str)
                .map(str::to_string),
            firmware_version: None,
            health: ResourceHealth::Healthy,
            default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
            capabilities: caps,
            state: json!({ "reachable": true, "protocol": "zigbee2mqtt" }),
            metadata,
        };
        let entry = DiscoveredMqttTopicEntry {
            external_id: ext_id,
            name: fname.to_string(),
            kind: mapped_kind.to_string(),
            state_topic,
            command_topic: Some(command_topic),
            payload_on: "ON".into(),
            payload_off: "OFF".into(),
            value_key: None,
            value_template: None,
            availability_topic: None,
        };
        out.push((resource, entry));
    }
    out
}

fn json_numeric(map: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<f64> {
    for k in keys {
        if let Some(v) = map.get(*k) {
            if let Some(n) = v.as_f64()
                && n.is_finite()
            {
                return Some(n);
            }
            if let Some(s) = v.as_str()
                && let Ok(n) = s.trim().parse::<f64>()
                && n.is_finite()
            {
                return Some(n);
            }
        }
    }
    None
}

pub fn parse_mqtt_payload_to_state_patch(kind: &str, raw: &[u8], value_key: Option<&str>) -> Value {
    let text = String::from_utf8_lossy(raw).trim().to_string();
    let parsed_json = serde_json::from_str::<Value>(&text).ok();
    let extracted = if let (Some(key), Some(Value::Object(map))) = (value_key, parsed_json.as_ref())
    {
        map.get(key)
            .and_then(|v| {
                v.as_str()
                    .map(str::to_string)
                    .or_else(|| Some(v.to_string()))
            })
            .unwrap_or_else(|| text.clone())
    } else if let Some(Value::Object(map)) = parsed_json.as_ref()
        && let Some(state_val) = map.get("state").and_then(Value::as_str)
    {
        state_val.to_string()
    } else {
        text.clone()
    };
    let upper = extracted.to_ascii_uppercase();
    let mut patch = serde_json::Map::new();
    patch.insert("reachable".into(), json!(true));
    patch.insert("raw_payload".into(), json!(text));

    if let Some(Value::Object(map)) = parsed_json.as_ref() {
        if let Some(t) = json_numeric(map, &["temperature", "temp_f", "temperature_f"]) {
            patch.insert("temperature".into(), json!(t));
        }
        if let Some(h) = json_numeric(map, &["humidity", "humidity_pct"]) {
            patch.insert("humidity".into(), json!(h));
            patch.insert("humidity_pct".into(), json!(h));
        }
        if let Some(b) = json_numeric(map, &["battery", "battery_pct"]) {
            patch.insert("battery_pct".into(), json!(b));
        }
        if let Some(wl) = map.get("water_leak").and_then(Value::as_bool) {
            patch.insert("leak_detected".into(), json!(wl));
        }
        if let Some(c) = map.get("contact").and_then(Value::as_bool) {
            patch.insert("contact_closed".into(), json!(c));
        }
        if let Some(bri) = map.get("brightness").and_then(Value::as_u64) {
            patch.insert("brightness".into(), json!((bri * 100 / 255).min(100)));
        }
        if let Some(power_w) = json_numeric(
            map,
            &[
                "power_w",
                "power",
                "watts",
                "active_power",
                "active_power_w",
            ],
        ) {
            patch.insert("power_w".into(), json!(power_w));
        }
        if let Some(energy_kwh) =
            json_numeric(map, &["energy_kwh", "energy", "total_energy", "kwh"])
        {
            patch.insert("energy_kwh".into(), json!(energy_kwh));
        }
        if let Some(voltage_v) = json_numeric(map, &["voltage_v", "voltage"]) {
            patch.insert("voltage_v".into(), json!(voltage_v));
        }
        if let Some(current_a) = json_numeric(map, &["current_a", "current"]) {
            patch.insert("current_a".into(), json!(current_a));
        }
    }

    match kind {
        "lock" => {
            if matches!(upper.as_str(), "LOCK" | "LOCKED" | "TRUE" | "1") {
                patch.insert("locked".into(), json!(true));
            } else if matches!(upper.as_str(), "UNLOCK" | "UNLOCKED" | "FALSE" | "0") {
                patch.insert("locked".into(), json!(false));
            }
        }
        "garage_door" | "cover" | "garage" => {
            let lower = extracted.to_ascii_lowercase();
            if matches!(lower.as_str(), "open" | "closed" | "opening" | "closing") {
                patch.insert("door_state".into(), json!(lower));
                patch.insert(
                    "is_open".into(),
                    json!(lower == "open" || lower == "opening"),
                );
            }
        }
        "leak_sensor" => {
            if matches!(upper.as_str(), "ON" | "WET" | "LEAK" | "TRUE" | "1") {
                patch.insert("leak_detected".into(), json!(true));
            } else if matches!(upper.as_str(), "OFF" | "DRY" | "FALSE" | "0") {
                patch.insert("leak_detected".into(), json!(false));
            }
        }
        "contact_sensor" => {
            if matches!(upper.as_str(), "OPEN" | "ON" | "TRUE" | "1") {
                patch.insert("contact_closed".into(), json!(false));
            } else if matches!(upper.as_str(), "CLOSED" | "OFF" | "FALSE" | "0") {
                patch.insert("contact_closed".into(), json!(true));
            }
        }
        _ => {
            if matches!(upper.as_str(), "ON" | "TRUE" | "1") {
                patch.insert("on".into(), json!(true));
            } else if matches!(upper.as_str(), "OFF" | "FALSE" | "0") {
                patch.insert("on".into(), json!(false));
            }
        }
    }

    Value::Object(patch)
}

pub fn extract_mqtt_telemetry_samples(
    patch: &Value,
    external_id: &str,
    topic: &str,
    instance_id: Option<IntegrationInstanceId>,
) -> Vec<TelemetrySample> {
    let Some(obj) = patch.as_object() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let specs = [
        ("power_w", metrics::POWER_W, "W"),
        ("energy_kwh", metrics::ENERGY_KWH, "kWh"),
        ("voltage_v", metrics::VOLTAGE_V, "V"),
        ("current_a", metrics::CURRENT_A, "A"),
        ("humidity_pct", metrics::HUMIDITY_PCT, "%"),
        ("battery_pct", metrics::BATTERY_PCT, "%"),
        ("temperature", metrics::TEMP_F, "°F"),
    ];
    for (field, metric, unit) in specs {
        if let Some(val) = obj.get(field).and_then(Value::as_f64)
            && val.is_finite()
        {
            let mut sample = TelemetrySample::new("mqtt_bridge", metric, MetricValue::Number(val))
                .with_unit(unit)
                .with_tag("external_id", external_id)
                .with_tag("topic", topic);
            if let Some(iid) = instance_id {
                sample = sample.with_integration_instance_id(iid.as_uuid());
            }
            out.push(sample);
        }
    }
    out
}

#[async_trait]
impl IntegrationProvider for MqttBridgeProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "mqtt_bridge".into(),
            display_name: "MQTT Bridge (Zigbee2MQTT · ESPHome · Shelly · Ratgdo)".into(),
            description: "Native pure-Rust MQTT broker bridge with automatic Home Assistant & Zigbee2MQTT discovery plus custom topic-mapped locks, garage doors, leak sensors, lights, and switches.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["host"],
                "properties": {
                    "host": { "type": "string", "title": "MQTT Broker Host / IP" },
                    "port": { "type": "integer", "default": 1883, "minimum": 1, "maximum": 65535, "title": "Port" },
                    "username": { "type": "string", "title": "Username (optional)" },
                    "password": { "type": "string", "format": "password", "title": "Password (optional)" },
                    "client_id": { "type": "string", "default": "sentinel-mqtt-bridge", "title": "MQTT Client ID" },
                    "discovery_prefix": { "type": "string", "default": "homeassistant", "title": "HA Discovery Prefix" },
                    "enable_ha_discovery": { "type": "boolean", "default": true, "title": "Enable Home Assistant Discovery" },
                    "enable_zigbee2mqtt": { "type": "boolean", "default": true, "title": "Enable Zigbee2MQTT Auto-Import" },
                    "devices": {
                        "type": "array",
                        "title": "Custom Topic-Mapped Devices",
                        "items": {
                            "type": "object",
                            "required": ["id", "name", "state_topic"],
                            "properties": {
                                "id": { "type": "string", "title": "Device ID" },
                                "name": { "type": "string", "title": "Name" },
                                "kind": { "type": "string", "enum": ["switch", "light", "lock", "garage_door", "leak_sensor", "contact_sensor", "sensor"], "default": "switch" },
                                "state_topic": { "type": "string", "title": "State Topic" },
                                "command_topic": { "type": "string", "title": "Command Topic (optional)" },
                                "payload_on": { "type": "string", "default": "ON" },
                                "payload_off": { "type": "string", "default": "OFF" },
                                "value_key": { "type": "string", "title": "JSON Value Key (optional)" }
                            }
                        }
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::LockControl,
                CapabilityKind::CoverControl,
                CapabilityKind::LeakSensing,
                CapabilityKind::ContactSensing,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HumiditySensing,
                CapabilityKind::EnergyMonitoring,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "lock.lock".into(),
                "lock.unlock".into(),
                "garage.open".into(),
                "garage.close".into(),
                "garage.stop".into(),
                "mqtt.publish".into(),
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Home Assistant MQTT Discovery & Zigbee2MQTT auto-import".into(),
                "Live topic state streaming & power telemetry for switches, lights, locks, garage doors, leak & contact sensors".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Switch, light, and sensor states bridgeable via Sentinel HomeKit".into(),
            ],
            vendor_app_dependencies: vec![
                "Point Sentinel at your local Mosquitto / EMQX / Home Assistant MQTT broker (default TCP port 1883).".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Uses pure-Rust MQTT 3.1.1 over local LAN TCP with automatic reconnect and zero cloud dependencies.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "1883".into(),
                multicast: false,
                target: "Local MQTT Broker".into(),
                purpose: "MQTT discovery, live sensor subscriptions, and device control publish".into(),
            }],
            ui_schema: json!({
                "category": "bridge",
                "submit_label": "Connect MQTT Broker",
                "supports_test_connection": true,
                "fields": {
                    "host": { "widget": "host", "placeholder": "192.168.1.50", "order": 1, "group": "Broker" },
                    "port": { "widget": "number", "placeholder": "1883", "order": 2, "group": "Broker" },
                    "username": { "widget": "text", "order": 3, "group": "Authentication" },
                    "password": { "widget": "password", "sensitive": true, "order": 4, "group": "Authentication" },
                    "discovery_prefix": { "widget": "text", "order": 5, "group": "Discovery" },
                    "enable_ha_discovery": { "widget": "toggle", "order": 6, "group": "Discovery" },
                    "enable_zigbee2mqtt": { "widget": "toggle", "order": 7, "group": "Discovery" },
                    "devices": { "widget": "array", "order": 8, "group": "Custom Devices" }
                }
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "mqtt_broker_form".into(),
                title: "Connect Local MQTT Broker".into(),
                description: "Connect to Mosquitto, EMQX, Zigbee2MQTT, or ESPHome MQTT on your LAN.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["host"],
                    "properties": {
                        "host": { "type": "string" },
                        "port": { "type": "integer", "default": 1883 },
                        "username": { "type": "string" },
                        "password": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Broker" }),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let _ = Self::parse_config(config)?;
        Ok(())
    }

    fn attach_telemetry_sink(&self, tx: mpsc::Sender<TelemetrySample>) {
        if let Ok(mut guard) = self.telemetry_sink.write() {
            *guard = Some(tx);
        }
    }

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg = Self::parse_config(config)?;
        let mut resources: Vec<DiscoveredResource> = Vec::new();
        let mut seen_ids = HashSet::new();

        // 1. Add explicit user-mapped MQTT devices
        for dev in &cfg.devices {
            let ext_id = format!("mqtt:{}", dev.id.trim());
            let (kind, capabilities) = map_kind_and_caps(&dev.kind, dev.command_topic.is_some());
            let mut metadata = BTreeMap::new();
            metadata.insert("provider".into(), json!("mqtt_bridge"));
            metadata.insert("protocol".into(), json!("mqtt"));
            metadata.insert("state_topic".into(), json!(dev.state_topic));
            if let Some(ref ct) = dev.command_topic {
                metadata.insert("command_topic".into(), json!(ct));
            }
            metadata.insert("payload_on".into(), json!(dev.payload_on));
            metadata.insert("payload_off".into(), json!(dev.payload_off));
            if let Some(ref vk) = dev.value_key {
                metadata.insert("value_key".into(), json!(vk));
            }
            self.upsert_topic_entry(DiscoveredMqttTopicEntry {
                external_id: ext_id.clone(),
                name: dev.name.clone(),
                kind: dev.kind.clone(),
                state_topic: dev.state_topic.trim().to_string(),
                command_topic: dev.command_topic.clone(),
                payload_on: dev.payload_on.clone(),
                payload_off: dev.payload_off.clone(),
                value_key: dev.value_key.clone(),
                value_template: None,
                availability_topic: None,
            })
            .await;
            seen_ids.insert(ext_id.clone());
            resources.push(DiscoveredResource {
                external_id: ext_id,
                name: dev.name.clone(),
                kind,
                manufacturer: dev.manufacturer.clone().or_else(|| Some("MQTT".into())),
                model: dev.model.clone().or_else(|| Some(dev.kind.clone())),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
                capabilities,
                state: json!({ "reachable": true, "protocol": "mqtt" }),
                metadata,
            });
        }

        // 2. Connect to MQTT broker & harvest retained HA Discovery / Zigbee2MQTT topics
        let mut stream = mqtt_connect(&cfg, "sync").await?;
        let mut subs = Vec::new();
        if cfg.enable_ha_discovery {
            let pfx = cfg.discovery_prefix.trim().trim_matches('/');
            subs.push(format!("{pfx}/+/+/config"));
            subs.push(format!("{pfx}/+/+/+/config"));
        }
        if cfg.enable_zigbee2mqtt {
            subs.push("zigbee2mqtt/bridge/devices".into());
        }
        for dev in &cfg.devices {
            if !dev.state_topic.trim().is_empty() {
                subs.push(dev.state_topic.trim().to_string());
            }
        }
        if !subs.is_empty() {
            let sub_pkt = encode_subscribe(1, &subs);
            let _ = stream.write_all(&sub_pkt).await;

            let mut subscribed_topics: HashSet<String> = subs.iter().cloned().collect();
            let mut pkt_id: u16 = 2;
            let deadline = tokio::time::Instant::now() + Duration::from_millis(2200);
            while tokio::time::Instant::now() < deadline {
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                let Ok(Ok((hdr, body))) = tokio::time::timeout(
                    remaining.min(Duration::from_millis(500)),
                    read_mqtt_packet(&mut stream),
                )
                .await
                else {
                    break;
                };
                if (hdr >> 4) != 3 {
                    continue;
                }
                if let Some((topic, payload)) = decode_publish_body(hdr & 0x0f, &body) {
                    if topic.ends_with("/config") {
                        if let Some((disc, entry)) = parse_ha_discovery_with_entry(&topic, &payload)
                        {
                            if !entry.state_topic.is_empty()
                                && subscribed_topics.insert(entry.state_topic.clone())
                            {
                                let _ = stream
                                    .write_all(&encode_subscribe(
                                        pkt_id,
                                        std::slice::from_ref(&entry.state_topic),
                                    ))
                                    .await;
                                pkt_id = pkt_id.wrapping_add(1).max(1);
                            }
                            self.upsert_topic_entry(entry).await;
                            if seen_ids.insert(disc.external_id.clone()) {
                                resources.push(disc);
                            }
                        }
                    } else if topic == "zigbee2mqtt/bridge/devices" {
                        for (disc, entry) in parse_z2m_bridge_devices(&payload) {
                            if !entry.state_topic.is_empty()
                                && subscribed_topics.insert(entry.state_topic.clone())
                            {
                                let _ = stream
                                    .write_all(&encode_subscribe(
                                        pkt_id,
                                        std::slice::from_ref(&entry.state_topic),
                                    ))
                                    .await;
                                pkt_id = pkt_id.wrapping_add(1).max(1);
                            }
                            self.upsert_topic_entry(entry).await;
                            if seen_ids.insert(disc.external_id.clone()) {
                                resources.push(disc);
                            }
                        }
                    } else {
                        for res in &mut resources {
                            if res
                                .metadata
                                .get("state_topic")
                                .and_then(Value::as_str)
                                .is_some_and(|st| st == topic)
                            {
                                let vk = res.metadata.get("value_key").and_then(Value::as_str);
                                let kind_str = match res.kind {
                                    ResourceKind::Light => "light",
                                    ResourceKind::Lock => "lock",
                                    ResourceKind::GarageDoor => "garage_door",
                                    _ => "switch",
                                };
                                let patch =
                                    parse_mqtt_payload_to_state_patch(kind_str, &payload, vk);
                                for sample in extract_mqtt_telemetry_samples(
                                    &patch,
                                    &res.external_id,
                                    &topic,
                                    Some(instance_id),
                                ) {
                                    self.emit_telemetry(sample);
                                }
                                res.state = patch;
                            }
                        }
                    }
                }
            }
        }
        let _ = stream.write_all(&[0xE0, 0x00]).await; // DISCONNECT
        info!(count = resources.len(), broker = %cfg.host, "MQTT bridge sync completed");
        Ok(resources)
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg = Self::parse_config(config)?;
        loop {
            if cancel.is_cancelled() {
                return Ok(());
            }
            match mqtt_connect(&cfg, "sub").await {
                Ok(mut stream) => {
                    // Seed discovered_topics with static devices so lookups are unified.
                    for dev in &cfg.devices {
                        self.upsert_topic_entry(DiscoveredMqttTopicEntry {
                            external_id: format!("mqtt:{}", dev.id.trim()),
                            name: dev.name.clone(),
                            kind: dev.kind.clone(),
                            state_topic: dev.state_topic.trim().to_string(),
                            command_topic: dev.command_topic.clone(),
                            payload_on: dev.payload_on.clone(),
                            payload_off: dev.payload_off.clone(),
                            value_key: dev.value_key.clone(),
                            value_template: None,
                            availability_topic: None,
                        })
                        .await;
                    }

                    let mut topics: Vec<String> = Vec::new();
                    let mut subscribed_set: HashSet<String> = HashSet::new();
                    let mut push_topic = |t: String| {
                        let clean = t.trim().to_string();
                        if !clean.is_empty() && subscribed_set.insert(clean.clone()) {
                            topics.push(clean);
                        }
                    };

                    if cfg.enable_ha_discovery {
                        let pfx = cfg.discovery_prefix.trim().trim_matches('/');
                        push_topic(format!("{pfx}/+/+/config"));
                        push_topic(format!("{pfx}/+/+/+/config"));
                    }
                    if cfg.enable_zigbee2mqtt {
                        push_topic("zigbee2mqtt/bridge/devices".into());
                        push_topic("zigbee2mqtt/+".into());
                    }
                    for dev in &cfg.devices {
                        push_topic(dev.state_topic.clone());
                    }
                    {
                        let guard = self.discovered_topics.read().await;
                        for entry in guard.values() {
                            push_topic(entry.state_topic.clone());
                            if let Some(ref av) = entry.availability_topic {
                                push_topic(av.clone());
                            }
                        }
                    }

                    let mut next_pkt_id: u16 = 2;
                    if !topics.is_empty() {
                        let _ = stream
                            .write_all(&encode_subscribe(next_pkt_id, &topics))
                            .await;
                        next_pkt_id = next_pkt_id.wrapping_add(1).max(1);
                    }

                    let mut ping_interval = tokio::time::interval(Duration::from_secs(30));
                    loop {
                        tokio::select! {
                            _ = cancel.cancelled() => {
                                let _ = stream.write_all(&[0xE0, 0x00]).await;
                                return Ok(());
                            }
                            _ = ping_interval.tick() => {
                                if stream.write_all(&[0xC0, 0x00]).await.is_err() {
                                    break;
                                }
                            }
                            pkt = read_mqtt_packet(&mut stream) => {
                                let Ok((hdr, body)) = pkt else {
                                    break;
                                };
                                if (hdr >> 4) != 3 {
                                    continue;
                                }
                                let Some((topic, payload)) = decode_publish_body(hdr & 0x0f, &body) else {
                                    continue;
                                };

                                // 1. Dynamic HA Discovery registration + immediate live subscription
                                if cfg.enable_ha_discovery && topic.ends_with("/config") {
                                    if let Some((disc, entry)) =
                                        parse_ha_discovery_with_entry(&topic, &payload)
                                    {
                                        let mut new_subs = Vec::new();
                                        if !entry.state_topic.is_empty()
                                            && subscribed_set.insert(entry.state_topic.clone())
                                        {
                                            new_subs.push(entry.state_topic.clone());
                                        }
                                        if let Some(ref av) = entry.availability_topic
                                            && subscribed_set.insert(av.clone())
                                        {
                                            new_subs.push(av.clone());
                                        }
                                        self.upsert_topic_entry(entry).await;
                                        if !new_subs.is_empty() {
                                            let _ = stream
                                                .write_all(&encode_subscribe(next_pkt_id, &new_subs))
                                                .await;
                                            next_pkt_id = next_pkt_id.wrapping_add(1).max(1);
                                        }
                                        let _ = tx
                                            .send(ProviderEvent {
                                                external_resource_id: Some(disc.external_id),
                                                event_type: "mqtt.device_discovered".into(),
                                                state_patch: Some(disc.state),
                                                health: Some(disc.health),
                                                payload: json!({ "topic": topic }),
                                            })
                                            .await;
                                    }
                                    continue;
                                }

                                // 2. Dynamic Zigbee2MQTT device catalog registration + topic subscription
                                if cfg.enable_zigbee2mqtt && topic == "zigbee2mqtt/bridge/devices" {
                                    let z2m_items = parse_z2m_bridge_devices(&payload);
                                    let mut new_subs = Vec::new();
                                    for (disc, entry) in z2m_items {
                                        if !entry.state_topic.is_empty()
                                            && subscribed_set.insert(entry.state_topic.clone())
                                        {
                                            new_subs.push(entry.state_topic.clone());
                                        }
                                        self.upsert_topic_entry(entry).await;
                                        let _ = tx
                                            .send(ProviderEvent {
                                                external_resource_id: Some(disc.external_id),
                                                event_type: "mqtt.device_discovered".into(),
                                                state_patch: Some(disc.state),
                                                health: Some(disc.health),
                                                payload: json!({ "topic": topic }),
                                            })
                                            .await;
                                    }
                                    if !new_subs.is_empty() {
                                        let _ = stream
                                            .write_all(&encode_subscribe(next_pkt_id, &new_subs))
                                            .await;
                                        next_pkt_id = next_pkt_id.wrapping_add(1).max(1);
                                    }
                                    continue;
                                }

                                // 3. Collect all matching configured & auto-discovered entries
                                let mut matched_entries: Vec<DiscoveredMqttTopicEntry> = Vec::new();
                                let mut seen_exts: HashSet<String> = HashSet::new();

                                for dev in &cfg.devices {
                                    if dev.state_topic.trim() == topic {
                                        let ext = format!("mqtt:{}", dev.id.trim());
                                        if seen_exts.insert(ext.clone()) {
                                            matched_entries.push(DiscoveredMqttTopicEntry {
                                                external_id: ext,
                                                name: dev.name.clone(),
                                                kind: dev.kind.clone(),
                                                state_topic: dev.state_topic.trim().to_string(),
                                                command_topic: dev.command_topic.clone(),
                                                payload_on: dev.payload_on.clone(),
                                                payload_off: dev.payload_off.clone(),
                                                value_key: dev.value_key.clone(),
                                                value_template: None,
                                                availability_topic: None,
                                            });
                                        }
                                    }
                                }

                                let mut availability_matches: Vec<(String, bool)> = Vec::new();
                                {
                                    let guard = self.discovered_topics.read().await;
                                    for entry in guard.values() {
                                        if entry.state_topic == topic
                                            && seen_exts.insert(entry.external_id.clone())
                                        {
                                            matched_entries.push(entry.clone());
                                        }
                                        if entry.availability_topic.as_deref() == Some(topic.as_str())
                                        {
                                            let av_text = String::from_utf8_lossy(&payload)
                                                .trim()
                                                .to_ascii_lowercase();
                                            let is_online = matches!(
                                                av_text.as_str(),
                                                "online" | "true" | "1" | "available"
                                            );
                                            availability_matches
                                                .push((entry.external_id.clone(), is_online));
                                        }
                                    }
                                }

                                for (ext_id, is_online) in availability_matches {
                                    let _ = tx
                                        .send(ProviderEvent {
                                            external_resource_id: Some(ext_id),
                                            event_type: if is_online {
                                                "mqtt.online".into()
                                            } else {
                                                "mqtt.offline".into()
                                            },
                                            state_patch: Some(json!({ "reachable": is_online })),
                                            health: Some(if is_online {
                                                ResourceHealth::Healthy
                                            } else {
                                                ResourceHealth::Unreachable
                                            }),
                                            payload: json!({ "topic": topic }),
                                        })
                                        .await;
                                }

                                // Fallback for Z2M device messages received before bridge/devices catalog arrived
                                if matched_entries.is_empty()
                                    && cfg.enable_zigbee2mqtt
                                    && let Some(fname) = topic.strip_prefix("zigbee2mqtt/")
                                    && !fname.starts_with("bridge/")
                                    && !fname.ends_with("/set")
                                    && !fname.ends_with("/get")
                                    && !fname.is_empty()
                                {
                                    let entry = DiscoveredMqttTopicEntry {
                                        external_id: format!("mqtt:z2m:{fname}"),
                                        name: fname.to_string(),
                                        kind: "switch".into(),
                                        state_topic: topic.clone(),
                                        command_topic: Some(format!("zigbee2mqtt/{fname}/set")),
                                        payload_on: "ON".into(),
                                        payload_off: "OFF".into(),
                                        value_key: None,
                                        value_template: None,
                                        availability_topic: None,
                                    };
                                    self.upsert_topic_entry(entry.clone()).await;
                                    matched_entries.push(entry);
                                }

                                for entry in matched_entries {
                                    let patch = parse_mqtt_payload_to_state_patch(
                                        &entry.kind,
                                        &payload,
                                        entry.value_key.as_deref(),
                                    );
                                    for sample in extract_mqtt_telemetry_samples(
                                        &patch,
                                        &entry.external_id,
                                        &topic,
                                        Some(instance_id),
                                    ) {
                                        self.emit_telemetry(sample);
                                    }
                                    let _ = tx
                                        .send(ProviderEvent {
                                            external_resource_id: Some(entry.external_id),
                                            event_type: "mqtt.state_changed".into(),
                                            state_patch: Some(patch),
                                            health: Some(ResourceHealth::Healthy),
                                            payload: json!({ "topic": topic }),
                                        })
                                        .await;
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!(error = %e, broker = %cfg.host, "MQTT subscriber reconnect backoff");
                }
            }
            tokio::select! {
                _ = cancel.cancelled() => return Ok(()),
                _ = tokio::time::sleep(Duration::from_secs(10)) => {}
            }
        }
    }

    async fn execute_command(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg = Self::parse_config(config)?;
        let mapped = self
            .find_entry_for_command(&cfg, external_resource_id)
            .await;

        let (topic, payload_str, state_patch) = match command_name {
            "mqtt.publish" => {
                let topic = input
                    .get("topic")
                    .and_then(Value::as_str)
                    .or_else(|| mapped.as_ref().and_then(|m| m.command_topic.as_deref()))
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig("mqtt.publish requires 'topic'".into())
                    })?
                    .to_string();
                let payload = input
                    .get("payload")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| input.get("payload").unwrap_or(&json!("")).to_string());
                (topic, payload, None)
            }
            "switch.set_state" => {
                let on = input.get("on").and_then(Value::as_bool).unwrap_or(false);
                let ct = mapped
                    .as_ref()
                    .and_then(|m| m.command_topic.clone())
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "device has no MQTT command_topic configured".into(),
                        )
                    })?;
                let payload = if on {
                    mapped
                        .as_ref()
                        .map(|m| m.payload_on.clone())
                        .unwrap_or_else(|| "ON".into())
                } else {
                    mapped
                        .as_ref()
                        .map(|m| m.payload_off.clone())
                        .unwrap_or_else(|| "OFF".into())
                };
                (ct, payload, Some(json!({ "on": on })))
            }
            "light.set_brightness" => {
                let pct = input
                    .get("brightness")
                    .and_then(Value::as_u64)
                    .unwrap_or(100)
                    .min(100);
                let ct = mapped
                    .as_ref()
                    .and_then(|m| m.command_topic.clone())
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "light has no MQTT command_topic configured".into(),
                        )
                    })?;
                let payload = json!({
                    "state": if pct > 0 { "ON" } else { "OFF" },
                    "brightness": (pct * 255 / 100),
                })
                .to_string();
                (
                    ct,
                    payload,
                    Some(json!({ "on": pct > 0, "brightness": pct })),
                )
            }
            "lock.lock" | "lock.unlock" => {
                let lock = command_name == "lock.lock";
                let ct = mapped
                    .as_ref()
                    .and_then(|m| m.command_topic.clone())
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "lock has no MQTT command_topic".into(),
                        )
                    })?;
                let payload = if lock { "LOCK" } else { "UNLOCK" }.to_string();
                (ct, payload, Some(json!({ "locked": lock })))
            }
            "garage.open" | "garage.close" | "garage.stop" => {
                let ct = mapped
                    .as_ref()
                    .and_then(|m| m.command_topic.clone())
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "garage door has no MQTT command_topic".into(),
                        )
                    })?;
                let (payload, door_state) = match command_name {
                    "garage.open" => ("OPEN", "opening"),
                    "garage.close" => ("CLOSE", "closing"),
                    _ => ("STOP", "stopped"),
                };
                (
                    ct,
                    payload.to_string(),
                    Some(
                        json!({ "door_state": door_state, "is_open": command_name == "garage.open" }),
                    ),
                )
            }
            _ => {
                return Err(IntegrationError::UnsupportedCommand(format!(
                    "mqtt_bridge does not support command '{command_name}'"
                )));
            }
        };

        let mut stream = mqtt_connect(&cfg, "cmd").await?;
        let retain = input
            .get("retain")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let pub_pkt = encode_publish(&topic, payload_str.as_bytes(), retain);
        stream
            .write_all(&pub_pkt)
            .await
            .map_err(|e| IntegrationError::Upstream(format!("MQTT publish failed: {e}")))?;
        let _ = stream.write_all(&[0xE0, 0x00]).await;
        debug!(topic = %topic, command = %command_name, "Published MQTT command");

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch,
            output: json!({ "published": true, "topic": topic, "payload": payload_str }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_decodes_mqtt_packets_and_ha_discovery() {
        let pkt = encode_publish("home/garage/set", b"OPEN", false);
        assert_eq!(pkt[0], 0x30);
        let Some((topic, payload)) = decode_publish_body(pkt[0] & 0x0f, &pkt[2..]) else {
            panic!("failed to decode publish body");
        };
        assert_eq!(topic, "home/garage/set");
        assert_eq!(payload, b"OPEN");

        let ha_json = br#"{"name":"Garage Door","unique_id":"ratgdo_main","state_topic":"ratgdo/door/state","command_topic":"ratgdo/door/cmd","device":{"manufacturer":"Ratgdo","model":"v2.5i"}}"#;
        let Some(disc) = parse_ha_discovery_message("homeassistant/cover/ratgdo/config", ha_json)
        else {
            panic!("failed to parse HA discovery message");
        };
        assert_eq!(disc.kind, ResourceKind::GarageDoor);
        assert_eq!(disc.external_id, "mqtt:ratgdo_main");
    }

    #[test]
    fn extracts_electrical_metrics_into_canonical_patch_and_telemetry() {
        let payload =
            br#"{"state":"ON","power":142.5,"energy":12.34,"voltage":120.4,"current":1.18}"#;
        let patch = parse_mqtt_payload_to_state_patch("switch", payload, None);
        assert_eq!(patch["on"], json!(true));
        assert_eq!(patch["power_w"], json!(142.5));
        assert_eq!(patch["energy_kwh"], json!(12.34));
        assert_eq!(patch["voltage_v"], json!(120.4));
        assert_eq!(patch["current_a"], json!(1.18));

        let samples = extract_mqtt_telemetry_samples(&patch, "mqtt:plug_1", "z2m/plug", None);
        assert!(
            samples
                .iter()
                .any(|s| s.metric == metrics::POWER_W && s.value == MetricValue::Number(142.5))
        );
        assert!(
            samples
                .iter()
                .any(|s| s.metric == metrics::ENERGY_KWH && s.value == MetricValue::Number(12.34))
        );
        assert!(
            samples
                .iter()
                .any(|s| s.metric == metrics::VOLTAGE_V && s.value == MetricValue::Number(120.4))
        );
        assert!(
            samples
                .iter()
                .any(|s| s.metric == metrics::CURRENT_A && s.value == MetricValue::Number(1.18))
        );
    }
}
