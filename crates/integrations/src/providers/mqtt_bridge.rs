//! Native pure-Rust MQTT 3.1.1 Bridge Provider for Sentinel.
//!
//! Unlocks Zigbee2MQTT, Z-Wave JS, ESPHome, Shelly, Ratgdo garage controllers,
//! water leak sensors, contact sensors, switches, lights, and smart locks over a single
//! local TCP broker connection with zero external C dependencies.

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind,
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

pub struct MqttBridgeProvider;

impl Default for MqttBridgeProvider {
    fn default() -> Self {
        Self
    }
}

impl MqttBridgeProvider {
    #[must_use]
    pub fn new() -> Self {
        Self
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

pub(crate) fn encode_connect(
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

pub(crate) fn encode_subscribe(packet_id: u16, topics: &[String]) -> Vec<u8> {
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

pub(crate) fn encode_publish(topic: &str, payload: &[u8], retain: bool) -> Vec<u8> {
    let mut body = Vec::with_capacity(topic.len() + payload.len() + 4);
    push_mqtt_str(&mut body, topic);
    body.extend_from_slice(payload);
    let mut pkt = Vec::with_capacity(body.len() + 5);
    pkt.push(if retain { 0x31 } else { 0x30 }); // PUBLISH QoS 0
    encode_remaining_length(body.len(), &mut pkt);
    pkt.extend_from_slice(&body);
    pkt
}

pub(crate) fn decode_publish_body(flags: u8, body: &[u8]) -> Option<(String, Vec<u8>)> {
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
        "sensor" => (
            ResourceKind::Sensor,
            vec![
                Capability::new(CapabilityKind::TemperatureSensing),
                Capability::new(CapabilityKind::HumiditySensing),
            ],
        ),
        _ => {
            let mut caps = vec![Capability::new(CapabilityKind::HealthReporting)];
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

fn parse_ha_discovery_message(topic: &str, payload: &[u8]) -> Option<DiscoveredResource> {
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
        .unwrap_or("")
        .to_string();
    let command_topic = obj
        .get("command_topic")
        .or_else(|| obj.get("cmd_t"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let dev_class = obj
        .get("device_class")
        .or_else(|| obj.get("dev_cla"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let mapped_kind = match (component, dev_class) {
        ("light", _) => "light",
        ("lock", _) => "lock",
        ("cover", _) => "garage_door",
        ("binary_sensor", "moisture" | "water") => "leak_sensor",
        ("binary_sensor", _) => "contact_sensor",
        ("sensor", _) => "sensor",
        _ => "switch",
    };
    let (kind, capabilities) = map_kind_and_caps(mapped_kind, command_topic.is_some());
    let mut metadata = BTreeMap::new();
    metadata.insert("provider".into(), json!("mqtt_bridge"));
    metadata.insert("protocol".into(), json!("mqtt"));
    metadata.insert("state_topic".into(), json!(state_topic));
    if let Some(ref ct) = command_topic {
        metadata.insert("command_topic".into(), json!(ct));
    }
    metadata.insert("ha_component".into(), json!(component));
    if !dev_class.is_empty() {
        metadata.insert("device_class".into(), json!(dev_class));
    }
    Some(DiscoveredResource {
        external_id: format!("mqtt:{unique_id}"),
        name,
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
    })
}

fn parse_mqtt_payload_to_state_patch(kind: &str, raw: &[u8], value_key: Option<&str>) -> Value {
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
    } else {
        text.clone()
    };
    let upper = extracted.to_ascii_uppercase();
    let mut patch = serde_json::Map::new();
    patch.insert("reachable".into(), json!(true));
    patch.insert("raw_payload".into(), json!(text));

    if let Some(Value::Object(map)) = parsed_json {
        if let Some(t) = map.get("temperature").and_then(Value::as_f64) {
            patch.insert("temperature".into(), json!(t));
        }
        if let Some(h) = map.get("humidity").and_then(Value::as_f64) {
            patch.insert("humidity".into(), json!(h));
        }
        if let Some(b) = map.get("battery").and_then(Value::as_f64) {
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
                    "port": { "type": "integer", "default": 1883 },
                    "username": { "type": "string" },
                    "password": { "type": "string" },
                    "discovery_prefix": { "type": "string", "default": "homeassistant" },
                    "enable_ha_discovery": { "type": "boolean", "default": true },
                    "enable_zigbee2mqtt": { "type": "boolean", "default": true },
                    "devices": { "type": "array" }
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
                "Live topic state streaming for switches, lights, locks, garage doors, leak & contact sensors".into(),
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
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let _ = Self::parse_config(config)?;
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg = Self::parse_config(config)?;
        let mut resources: Vec<DiscoveredResource> = Vec::new();
        let mut seen_ids = std::collections::HashSet::new();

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
                        if let Some(disc) = parse_ha_discovery_message(&topic, &payload)
                            && seen_ids.insert(disc.external_id.clone())
                        {
                            resources.push(disc);
                        }
                    } else if topic == "zigbee2mqtt/bridge/devices"
                        && let Ok(Value::Array(zdevs)) = serde_json::from_slice::<Value>(&payload)
                    {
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
                            if !seen_ids.insert(ext_id.clone()) {
                                continue;
                            }
                            let mut metadata = BTreeMap::new();
                            metadata.insert("provider".into(), json!("mqtt_bridge"));
                            metadata.insert("protocol".into(), json!("zigbee2mqtt"));
                            metadata.insert(
                                "state_topic".into(),
                                json!(format!("zigbee2mqtt/{fname}")),
                            );
                            metadata.insert(
                                "command_topic".into(),
                                json!(format!("zigbee2mqtt/{fname}/set")),
                            );
                            let (kind, caps) = map_kind_and_caps("switch", true);
                            resources.push(DiscoveredResource {
                                external_id: ext_id,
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
                            });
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
                                    ResourceKind::Lock => "lock",
                                    ResourceKind::GarageDoor => "garage_door",
                                    _ => "switch",
                                };
                                res.state =
                                    parse_mqtt_payload_to_state_patch(kind_str, &payload, vk);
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
        _instance_id: IntegrationInstanceId,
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
                    let mut topics: Vec<String> = cfg
                        .devices
                        .iter()
                        .map(|d| d.state_topic.trim().to_string())
                        .filter(|t| !t.is_empty())
                        .collect();
                    if cfg.enable_zigbee2mqtt {
                        topics.push("zigbee2mqtt/+".into());
                    }
                    if !topics.is_empty() {
                        let _ = stream.write_all(&encode_subscribe(2, &topics)).await;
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
                                if let Some((topic, payload)) = decode_publish_body(hdr & 0x0f, &body) {
                                    for dev in &cfg.devices {
                                        if dev.state_topic.trim() == topic {
                                            let patch = parse_mqtt_payload_to_state_patch(
                                                &dev.kind,
                                                &payload,
                                                dev.value_key.as_deref(),
                                            );
                                            let _ = tx.send(ProviderEvent {
                                                external_resource_id: Some(format!("mqtt:{}", dev.id.trim())),
                                                event_type: "mqtt.state_changed".into(),
                                                state_patch: Some(patch),
                                                health: Some(ResourceHealth::Healthy),
                                                payload: json!({ "topic": topic }),
                                            }).await;
                                        }
                                    }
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
        let bare_id = external_resource_id.trim_start_matches("mqtt:");
        let mapped = cfg.devices.iter().find(|d| d.id.trim() == bare_id);

        let (topic, payload_str, state_patch) = match command_name {
            "mqtt.publish" => {
                let topic = input
                    .get("topic")
                    .and_then(Value::as_str)
                    .or_else(|| mapped.and_then(|m| m.command_topic.as_deref()))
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
                    .and_then(|m| m.command_topic.clone())
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "device has no MQTT command_topic configured".into(),
                        )
                    })?;
                let payload = if on {
                    mapped
                        .map(|m| m.payload_on.clone())
                        .unwrap_or_else(|| "ON".into())
                } else {
                    mapped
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
}
