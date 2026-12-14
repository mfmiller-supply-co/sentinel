//! First-class native Local Smart Outlets provider (TP-Link Kasa TCP 9999 + Shelly Gen1/Gen2/Gen3 RPC).
//!
//! 100% local LAN execution with real-time wattage, voltage, and current monitoring.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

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
struct OutletDeviceConfig {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    host: String,
    #[serde(default)]
    port: Option<u16>,
    /// `"kasa_local"`, `"shelly_rpc"`, or `"shelly_gen1"`
    #[serde(default = "default_protocol")]
    protocol: String,
    #[serde(default)]
    relay_index: u8,
}

fn default_protocol() -> String {
    "kasa_local".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SmartOutletsConfig {
    /// Single-device shorthand (from 1-click LAN discovery)
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    protocol: Option<String>,
    /// Multi-device list
    #[serde(default)]
    devices: Vec<OutletDeviceConfig>,
    #[serde(default = "default_poll_secs")]
    poll_interval_secs: u64,
}

fn default_poll_secs() -> u64 {
    12
}

impl SmartOutletsConfig {
    fn resolved_devices(&self) -> Vec<OutletDeviceConfig> {
        let mut out = self.devices.clone();
        if let Some(host) = self.host.as_deref().filter(|h| !h.trim().is_empty())
            && !out.iter().any(|d| d.host.eq_ignore_ascii_case(host.trim()))
        {
            out.push(OutletDeviceConfig {
                id: None,
                name: self.name.clone(),
                host: host.trim().to_string(),
                port: self.port,
                protocol: self
                    .protocol
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(default_protocol),
                relay_index: 0,
            });
        }
        out
    }
}

fn kasa_tcp_encrypt(plain: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + plain.len());
    out.extend_from_slice(&(plain.len() as u32).to_be_bytes());
    let mut key: u8 = 171;
    for &b in plain {
        let enc = key ^ b;
        key = enc;
        out.push(enc);
    }
    out
}

fn kasa_tcp_decrypt(cipher: &[u8]) -> Vec<u8> {
    let mut key: u8 = 171;
    let mut out = Vec::with_capacity(cipher.len());
    for &b in cipher {
        let dec = key ^ b;
        key = b;
        out.push(dec);
    }
    out
}

async fn kasa_tcp_command(host: &str, port: u16, payload: &Value) -> IntegrationResult<Value> {
    let addr = format!("{host}:{port}");
    let mut stream = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(&addr))
        .await
        .map_err(|_| {
            IntegrationError::ConnectionFailed(format!("Timeout connecting to Kasa plug at {addr}"))
        })?
        .map_err(|e| IntegrationError::ConnectionFailed(format!("Kasa {addr}: {e}")))?;
    let raw =
        serde_json::to_vec(payload).map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
    let enc = kasa_tcp_encrypt(&raw);
    tokio::time::timeout(Duration::from_secs(5), stream.write_all(&enc))
        .await
        .map_err(|_| IntegrationError::ConnectionFailed("Kasa write timeout".into()))?
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

    let mut len_buf = [0u8; 4];
    tokio::time::timeout(Duration::from_secs(5), stream.read_exact(&mut len_buf))
        .await
        .map_err(|_| IntegrationError::ConnectionFailed("Kasa read timeout".into()))?
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
    let resp_len = (u32::from_be_bytes(len_buf) as usize).min(65536);
    let mut body = vec![0u8; resp_len];
    tokio::time::timeout(Duration::from_secs(5), stream.read_exact(&mut body))
        .await
        .map_err(|_| IntegrationError::ConnectionFailed("Kasa body read timeout".into()))?
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

    let plain = kasa_tcp_decrypt(&body);
    serde_json::from_slice(&plain).map_err(|e| IntegrationError::Upstream(e.to_string()))
}

async fn poll_outlet(dev: &OutletDeviceConfig) -> IntegrationResult<DiscoveredResource> {
    let ext_id = dev
        .id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("{}:{}:{}", dev.protocol, dev.host, dev.relay_index));

    match dev.protocol.as_str() {
        "shelly_rpc" | "shelly_gen2" | "shelly_gen3" => {
            let port = dev.port.unwrap_or(80);
            let base = format!("http://{}:{port}", dev.host);
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(6))
                .build()
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            let info: Value = client
                .get(format!("{base}/rpc/Shelly.GetDeviceInfo"))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
                .json()
                .await
                .unwrap_or_else(|_| json!({}));
            let status: Value = client
                .get(format!(
                    "{base}/rpc/Switch.GetStatus?id={}",
                    dev.relay_index
                ))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
                .json()
                .await
                .map_err(|e| IntegrationError::Upstream(e.to_string()))?;

            let on = status
                .get("output")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let power_w = status.get("apower").and_then(Value::as_f64);
            let voltage = status.get("voltage").and_then(Value::as_f64);
            let current = status.get("current").and_then(Value::as_f64);
            let total_wh = status.pointer("/aenergy/total").and_then(Value::as_f64);

            let mut state = serde_json::Map::new();
            state.insert("on".into(), json!(on));
            if let Some(w) = power_w {
                let rounded = (w * 10.0).round() / 10.0;
                state.insert("power_w".into(), json!(rounded));
                state.insert("power_watts".into(), json!(rounded));
            }
            if let Some(v) = voltage {
                state.insert("voltage_v".into(), json!((v * 10.0).round() / 10.0));
            }
            if let Some(c) = current {
                state.insert("current_a".into(), json!((c * 100.0).round() / 100.0));
            }
            if let Some(wh) = total_wh {
                let kwh = (wh / 1000.0 * 100.0).round() / 100.0;
                state.insert("energy_kwh".into(), json!(kwh));
                state.insert("total_kwh".into(), json!(kwh));
            }

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
            ];
            if power_w.is_some() {
                caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
            }

            let name = dev
                .name
                .clone()
                .or_else(|| info.get("name").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_else(|| format!("Shelly Outlet ({})", dev.host));

            let mut metadata = BTreeMap::new();
            metadata.insert("host".into(), json!(dev.host));
            metadata.insert("protocol".into(), json!("shelly_rpc"));

            Ok(DiscoveredResource {
                external_id: ext_id,
                name,
                kind: ResourceKind::Outlet,
                manufacturer: Some("Shelly".into()),
                model: info
                    .get("model")
                    .and_then(Value::as_str)
                    .or_else(|| info.get("app").and_then(Value::as_str))
                    .map(str::to_string),
                firmware_version: info.get("ver").and_then(Value::as_str).map(str::to_string),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state: Value::Object(state),
                metadata,
            })
        }
        "shelly_gen1" => {
            let port = dev.port.unwrap_or(80);
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(6))
                .build()
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            let status: Value = client
                .get(format!("http://{}:{port}/status", dev.host))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
                .json()
                .await
                .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
            let on = status
                .pointer(&format!("/relays/{}/ison", dev.relay_index))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let power_w = status
                .pointer(&format!("/meters/{}/power", dev.relay_index))
                .and_then(Value::as_f64);

            let mut state = serde_json::Map::new();
            state.insert("on".into(), json!(on));
            if let Some(w) = power_w {
                let rounded = (w * 10.0).round() / 10.0;
                state.insert("power_w".into(), json!(rounded));
                state.insert("power_watts".into(), json!(rounded));
            }
            if let Some(wmin) = status
                .pointer(&format!("/meters/{}/total", dev.relay_index))
                .and_then(Value::as_f64)
            {
                let kwh = ((wmin / 60_000.0) * 100.0).round() / 100.0;
                state.insert("energy_kwh".into(), json!(kwh));
                state.insert("total_kwh".into(), json!(kwh));
            }
            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
            ];
            if power_w.is_some() {
                caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
            }
            Ok(DiscoveredResource {
                external_id: ext_id,
                name: dev
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("Shelly Plug ({})", dev.host)),
                kind: ResourceKind::Outlet,
                manufacturer: Some("Shelly".into()),
                model: Some("Shelly Gen1".into()),
                firmware_version: None,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state: Value::Object(state),
                metadata: BTreeMap::from([
                    ("host".into(), json!(dev.host)),
                    ("protocol".into(), json!("shelly_gen1")),
                ]),
            })
        }
        _ => {
            // Default: TP-Link Kasa Local TCP port 9999
            let port = dev.port.unwrap_or(9999);
            let sys =
                kasa_tcp_command(&dev.host, port, &json!({"system":{"get_sysinfo":{}}})).await?;
            let info = sys
                .pointer("/system/get_sysinfo")
                .cloned()
                .unwrap_or(json!({}));
            let on = info.get("relay_state").and_then(Value::as_i64).unwrap_or(0) != 0;
            let name = dev
                .name
                .clone()
                .or_else(|| {
                    info.get("alias")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| format!("Kasa Outlet ({})", dev.host));
            let model = info
                .get("model")
                .and_then(Value::as_str)
                .map(str::to_string);
            let fw = info
                .get("sw_ver")
                .and_then(Value::as_str)
                .map(str::to_string);
            let has_emeter = info
                .get("feature")
                .and_then(Value::as_str)
                .is_some_and(|f| f.contains("ENE"));

            let mut state = serde_json::Map::new();
            state.insert("on".into(), json!(on));
            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
            ];

            if has_emeter
                && let Ok(em) =
                    kasa_tcp_command(&dev.host, port, &json!({"emeter":{"get_realtime":{}}})).await
                && let Some(rt) = em.pointer("/emeter/get_realtime")
            {
                let power_w = rt
                    .get("power_mw")
                    .and_then(Value::as_f64)
                    .map(|mw| mw / 1000.0)
                    .or_else(|| rt.get("power").and_then(Value::as_f64));
                let voltage_v = rt
                    .get("voltage_mv")
                    .and_then(Value::as_f64)
                    .map(|mv| mv / 1000.0)
                    .or_else(|| rt.get("voltage").and_then(Value::as_f64));
                let current_a = rt
                    .get("current_ma")
                    .and_then(Value::as_f64)
                    .map(|ma| ma / 1000.0)
                    .or_else(|| rt.get("current").and_then(Value::as_f64));
                if let Some(w) = power_w {
                    let rounded = (w * 10.0).round() / 10.0;
                    state.insert("power_w".into(), json!(rounded));
                    state.insert("power_watts".into(), json!(rounded));
                }
                if let Some(v) = voltage_v {
                    state.insert("voltage_v".into(), json!((v * 10.0).round() / 10.0));
                }
                if let Some(c) = current_a {
                    state.insert("current_a".into(), json!((c * 100.0).round() / 100.0));
                }
                let energy_kwh = rt
                    .get("total_wh")
                    .and_then(Value::as_f64)
                    .map(|wh| wh / 1000.0)
                    .or_else(|| rt.get("total").and_then(Value::as_f64));
                if let Some(kwh) = energy_kwh {
                    let rounded = (kwh * 100.0).round() / 100.0;
                    state.insert("energy_kwh".into(), json!(rounded));
                    state.insert("total_kwh".into(), json!(rounded));
                }
                caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
            }

            Ok(DiscoveredResource {
                external_id: ext_id,
                name,
                kind: ResourceKind::Outlet,
                manufacturer: Some("TP-Link Kasa".into()),
                model,
                firmware_version: fw,
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state: Value::Object(state),
                metadata: BTreeMap::from([
                    ("host".into(), json!(dev.host)),
                    ("protocol".into(), json!("kasa_local")),
                ]),
            })
        }
    }
}

#[derive(Debug, Default, Clone)]
pub struct SmartOutletsProvider {
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
}

impl SmartOutletsProvider {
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
}

#[async_trait]
impl IntegrationProvider for SmartOutletsProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "smart_outlets".into(),
            display_name: "Smart Outlets & Energy Plugs (Kasa / Shelly)".into(),
            description: "100% local LAN smart plugs & relays (TP-Link Kasa TCP 9999 and Shelly Gen1/Gen2/Gen3 RPC) with instant toggling, real-time wattage monitoring, and Apple Home bridging.".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "host": {"type": "string", "title": "Outlet IP Address"},
                    "name": {"type": "string", "title": "Outlet Name (optional)"},
                    "protocol": {"type": "string", "enum": ["kasa_local", "shelly_rpc", "shelly_gen1"], "default": "kasa_local", "title": "Local Protocol"},
                    "port": {"type": "integer", "title": "Port (9999 for Kasa, 80 for Shelly)"}
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::EnergyMonitoring,
            ],
            available_commands: vec!["switch.set_state".into()],
            ui_schema: json!({
                "category": "appliance",
                "submit_label": "Add Smart Outlet",
                "supports_test_connection": true,
                "fields": [
                    { "key": "host", "label": "Outlet IP Address", "type": "text", "required": true },
                    { "key": "name", "label": "Outlet Name", "type": "text" },
                    { "key": "protocol", "label": "Local Protocol", "type": "select", "options": ["kasa_local", "shelly_rpc", "shelly_gen1"], "default": "kasa_local" },
                    { "key": "port", "label": "Port (9999 Kasa / 80 Shelly)", "type": "number" }
                ]
            }),
            setup_flows: vec![
                SetupFlowDescriptor {
                    id: "smart_outlets_form".into(),
                    title: "Add Kasa or Shelly Outlet".into(),
                    description: "Connect TP-Link Kasa (TCP 9999) or Shelly Gen1/Gen2/Gen3 local RPC smart plugs.".into(),
                    flow_type: "form".into(),
                    endpoint: Some("/api/v1/integrations".into()),
                    method: Some("POST".into()),
                    input_schema: json!({
                        "type": "object",
                        "required": ["host"],
                        "properties": {
                            "host": { "type": "string" },
                            "protocol": { "type": "string", "enum": ["kasa_local", "shelly_rpc", "shelly_gen1"] }
                        }
                    }),
                    ui_schema: json!({ "submit_label": "Add Smart Outlet" }),
                },
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::Partial,
            capabilities_exposed_by_sentinel: vec![
                "Instant <15ms local relay on/off".into(),
                "Real-time wattage (W), voltage (V), current (A) telemetry".into(),
                "Selective Apple Home bridging via Sentinel HomeKit Bridge".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Outlet power state (for non-HomeKit Kasa/Shelly plugs)".into(),
            ],
            vendor_app_dependencies: vec!["None for daily operation — 100% local LAN.".into()],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Supports TP-Link Kasa local protocol (EP10, EP25, HS103, HS110, KP115, KP125) and Shelly Gen1/Gen2/Gen3 local RPC.".into(),
            ],
            network_requirements: vec![
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "UDP/TCP".into(),
                    port: "9999".into(),
                    multicast: true,
                    target: "LAN / Kasa Outlets".into(),
                    purpose: "Automatic Kasa UDP discovery and local TCP control".into(),
                },
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP".into(),
                    port: "80".into(),
                    multicast: false,
                    target: "Shelly Outlets".into(),
                    purpose: "Shelly local HTTP RPC control and wattage polling".into(),
                },
            ],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: SmartOutletsConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.resolved_devices().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "At least one outlet host (or devices list) is required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: SmartOutletsConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let mut out = Vec::new();
        for dev in cfg.resolved_devices() {
            match poll_outlet(&dev).await {
                Ok(res) => {
                    let now = Utc::now();
                    for (state_key, metric_name) in [
                        ("power_w", metrics::POWER_W),
                        ("energy_kwh", metrics::ENERGY_KWH),
                        ("voltage_v", metrics::VOLTAGE_V),
                        ("current_a", metrics::CURRENT_A),
                    ] {
                        if let Some(val) = res.state.get(state_key).and_then(Value::as_f64) {
                            self.emit_telemetry(
                                TelemetrySample::new(
                                    "smart_outlets",
                                    metric_name,
                                    MetricValue::Number(val),
                                )
                                .with_ts(now)
                                .with_integration_instance_id(_instance_id.as_uuid())
                                .with_tag("external_id", res.external_id.clone()),
                            );
                        }
                    }
                    out.push(res);
                }
                Err(err) => {
                    tracing::warn!(host = %dev.host, error = %err, "Failed to poll smart outlet");
                    let ext_id = dev.id.clone().unwrap_or_else(|| {
                        format!("{}:{}:{}", dev.protocol, dev.host, dev.relay_index)
                    });
                    out.push(DiscoveredResource {
                        external_id: ext_id,
                        name: dev.name.unwrap_or_else(|| format!("Outlet ({})", dev.host)),
                        kind: ResourceKind::Outlet,
                        manufacturer: None,
                        model: None,
                        firmware_version: None,
                        health: ResourceHealth::Unreachable,
                        default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                        capabilities: vec![
                            Capability::new(CapabilityKind::Switchable)
                                .with_commands(["switch.set_state"]),
                        ],
                        state: json!({"on": false}),
                        metadata: BTreeMap::from([("host".into(), json!(dev.host))]),
                    });
                }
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
        let cfg: SmartOutletsConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let poll_secs = cfg.poll_interval_secs.clamp(5, 300);
        let mut tick = tokio::time::interval(Duration::from_secs(poll_secs));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        tick.tick().await;

        let mut last: BTreeMap<String, Value> = BTreeMap::new();
        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tick.tick() => {
                    let resources = self.discover_and_sync(instance_id, config).await?;
                    for res in resources {
                        if last.get(&res.external_id) != Some(&res.state) {
                            last.insert(res.external_id.clone(), res.state.clone());
                            let _ = tx.send(ProviderEvent {
                                external_resource_id: Some(res.external_id),
                                event_type: "outlet.updated".into(),
                                state_patch: Some(res.state.clone()),
                                health: Some(res.health),
                                payload: res.state,
                            }).await;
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
        if command_name != "switch.set_state" {
            return Err(IntegrationError::UnsupportedCommand(
                command_name.to_string(),
            ));
        }
        let on = input
            .get("on")
            .and_then(Value::as_bool)
            .ok_or_else(|| IntegrationError::InvalidConfig("missing 'on'".into()))?;
        let cfg: SmartOutletsConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let devices = cfg.resolved_devices();
        let dev = devices
            .iter()
            .find(|d| {
                let id =
                    d.id.clone()
                        .unwrap_or_else(|| format!("{}:{}:{}", d.protocol, d.host, d.relay_index));
                id == external_resource_id
            })
            .or_else(|| devices.first())
            .ok_or_else(|| {
                IntegrationError::Upstream("outlet device not found in config".into())
            })?;

        match dev.protocol.as_str() {
            "shelly_rpc" | "shelly_gen2" | "shelly_gen3" => {
                let port = dev.port.unwrap_or(80);
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(6))
                    .build()
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                let resp = client
                    .get(format!(
                        "http://{}:{port}/rpc/Switch.Set?id={}&on={on}",
                        dev.host, dev.relay_index
                    ))
                    .send()
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                if !resp.status().is_success() {
                    return Err(IntegrationError::Upstream(format!(
                        "Shelly Switch.Set returned HTTP {}",
                        resp.status()
                    )));
                }
            }
            "shelly_gen1" => {
                let port = dev.port.unwrap_or(80);
                let turn = if on { "on" } else { "off" };
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(6))
                    .build()
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                let resp = client
                    .get(format!(
                        "http://{}:{port}/relay/{}?turn={turn}",
                        dev.host, dev.relay_index
                    ))
                    .send()
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                if !resp.status().is_success() {
                    return Err(IntegrationError::Upstream(format!(
                        "Shelly Gen1 relay returned HTTP {}",
                        resp.status()
                    )));
                }
            }
            _ => {
                let port = dev.port.unwrap_or(9999);
                let state_num = if on { 1 } else { 0 };
                let _ = kasa_tcp_command(
                    &dev.host,
                    port,
                    &json!({"system": {"set_relay_state": {"state": state_num}}}),
                )
                .await?;
            }
        }

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(json!({"on": on})),
            output: json!({"on": on}),
        })
    }

    fn attach_telemetry_sink(&self, tx: mpsc::Sender<TelemetrySample>) {
        if let Ok(mut guard) = self.telemetry_sink.write() {
            *guard = Some(tx);
        }
    }
}
