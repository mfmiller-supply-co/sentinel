//! Native Matter 1.4 Controller integration backed by Sentinel's local `sentinel-matter` sidecar.
//!
//! - Discovers and controls all commissioned Matter devices (lights, plugs, switches) over IPv6 CASE
//! - Subscribes to live attribute/reachability updates over WebSocket (`/events`)
//! - Supports end-to-end Matter-over-BLE commissioning via WebSocket BLE bridges (Chrome Web Bluetooth,
//!   ESP32 Wi-Fi BLE Proxies, or local BlueZ) and on-network Matter pairing codes
//! - Preserves Sentinel-owned `sentinel_room_name` and `sentinel_room_cleared` assignments cleanly

use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tracing::warn;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, NormalizedLanClient,
    Resource, ResourceHealth, ResourceKind, SetupFlowDescriptor,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

pub const DEFAULT_MATTER_SIDECAR_URL: &str = "http://127.0.0.1:5580";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatterConfig {
    #[serde(default = "default_matter_url")]
    pub controller_url: String,
    #[serde(default)]
    pub auth_token: Option<String>,
    #[serde(default)]
    pub wifi_ssid: Option<String>,
    #[serde(default)]
    pub wifi_password: Option<String>,
    #[serde(default)]
    pub default_vlan_id: Option<String>,
    #[serde(default)]
    pub default_vlan_name: Option<String>,
}

fn default_matter_url() -> String {
    std::env::var("SENTINEL_MATTER_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_MATTER_SIDECAR_URL.to_string())
}

impl Default for MatterConfig {
    fn default() -> Self {
        Self {
            controller_url: default_matter_url(),
            auth_token: None,
            wifi_ssid: None,
            wifi_password: None,
            default_vlan_id: None,
            default_vlan_name: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatterBleBridgeInfo {
    #[serde(rename = "bridgeId", alias = "bridge_id")]
    pub bridge_id: String,
    pub label: String,
    pub kind: String,
    #[serde(rename = "connectedAt", alias = "connected_at", default)]
    pub connected_at: String,
    #[serde(rename = "deviceCount", alias = "device_count", default)]
    pub device_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatterSidecarHealth {
    pub ok: bool,
    pub ready: bool,
    #[serde(default)]
    pub node_count: usize,
    #[serde(default)]
    pub ble_bridges: Vec<MatterBleBridgeInfo>,
    #[serde(default)]
    pub storage_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatterNodeSummary {
    pub node_id: String,
    pub name: String,
    pub vendor_name: Option<String>,
    pub vendor_id: Option<u32>,
    pub product_name: Option<String>,
    pub product_id: Option<u32>,
    pub serial_number: Option<String>,
    pub firmware_version: Option<String>,
    pub kind: String,
    pub reachable: bool,
    pub on: bool,
    pub brightness: Option<i64>,
    pub color_temp_k: Option<i64>,
    pub hue: Option<i64>,
    pub saturation: Option<i64>,
    #[serde(default)]
    pub supports_dimming: bool,
    #[serde(default)]
    pub supports_color_temp: bool,
    #[serde(default)]
    pub supports_color: bool,
    #[serde(default = "default_ep")]
    pub endpoint_id: u16,
}

fn default_ep() -> u16 {
    1
}

#[derive(Debug, Clone)]
pub struct MatterProvider {
    http: reqwest::Client,
}

impl Default for MatterProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl MatterProvider {
    #[must_use]
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self { http }
    }

    #[must_use]
    pub fn base_url(cfg: &MatterConfig) -> String {
        let clean = cfg.controller_url.trim().trim_end_matches('/');
        if clean.is_empty() {
            default_matter_url()
        } else {
            clean.to_string()
        }
    }

    #[must_use]
    pub fn ws_url(cfg: &MatterConfig, path: &str) -> String {
        let base = Self::base_url(cfg);
        let ws_base = if let Some(rest) = base.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = base.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            format!("ws://{base}")
        };
        let suffix = path.trim_start_matches('/');
        if let Some(ref tok) = cfg.auth_token
            && !tok.trim().is_empty()
        {
            format!("{ws_base}/{suffix}?token={}", tok.trim())
        } else {
            format!("{ws_base}/{suffix}")
        }
    }

    fn apply_auth(
        &self,
        req: reqwest::RequestBuilder,
        cfg: &MatterConfig,
    ) -> reqwest::RequestBuilder {
        if let Some(ref tok) = cfg.auth_token
            && !tok.trim().is_empty()
        {
            req.bearer_auth(tok.trim())
        } else {
            req
        }
    }

    pub async fn fetch_health(&self, cfg: &MatterConfig) -> IntegrationResult<MatterSidecarHealth> {
        let url = format!("{}/health", Self::base_url(cfg));
        let resp = self
            .apply_auth(self.http.get(&url), cfg)
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "sentinel-matter sidecar unreachable at {url}: {e}"
                ))
            })?;
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "sentinel-matter health returned HTTP {}",
                resp.status()
            )));
        }
        resp.json::<MatterSidecarHealth>()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("invalid matter health JSON: {e}")))
    }

    pub async fn fetch_nodes(
        &self,
        cfg: &MatterConfig,
    ) -> IntegrationResult<Vec<MatterNodeSummary>> {
        let url = format!("{}/nodes", Self::base_url(cfg));
        let resp = self
            .apply_auth(self.http.get(&url), cfg)
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "sentinel-matter unreachable at {url}: {e}"
                ))
            })?;
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "sentinel-matter /nodes returned HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("invalid /nodes JSON: {e}")))?;
        let nodes_val = body.get("nodes").cloned().unwrap_or_else(|| json!([]));
        serde_json::from_value(nodes_val)
            .map_err(|e| IntegrationError::Upstream(format!("invalid matter nodes payload: {e}")))
    }

    pub async fn start_commission(
        &self,
        cfg: &MatterConfig,
        payload: &Value,
    ) -> IntegrationResult<Value> {
        let url = format!("{}/commission", Self::base_url(cfg));
        let resp = self
            .apply_auth(self.http.post(&url).json(payload), cfg)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "sentinel-matter unreachable at {url}: {e}"
                ))
            })?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .unwrap_or_else(|_| json!({ "error": format!("HTTP {status}") }));
        if !status.is_success() {
            let msg = body
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Matter commissioning failed to start");
            return Err(IntegrationError::Upstream(msg.to_string()));
        }
        Ok(body)
    }

    pub async fn get_commission_job(
        &self,
        cfg: &MatterConfig,
        job_id: &str,
    ) -> IntegrationResult<Value> {
        let url = format!("{}/commission/{job_id}", Self::base_url(cfg));
        let resp = self
            .apply_auth(self.http.get(&url), cfg)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .unwrap_or_else(|_| json!({ "error": format!("HTTP {status}") }));
        if !status.is_success() {
            let msg = body
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Matter commission job not found");
            return Err(IntegrationError::Upstream(msg.to_string()));
        }
        Ok(body)
    }

    fn node_to_discovered(node: &MatterNodeSummary) -> DiscoveredResource {
        let kind = match node.kind.as_str() {
            "outlet" => ResourceKind::Outlet,
            _ => ResourceKind::Light,
        };
        let mut caps = vec![Capability::new(CapabilityKind::Switchable).with_commands([
            "switch.set_state",
            "light.identify",
            "light.set_label",
            "light.set_room",
            "matter.open_commissioning_window",
        ])];
        if node.supports_dimming {
            caps.push(
                Capability::new(CapabilityKind::Dimmable).with_commands(["light.set_brightness"]),
            );
        }
        if node.supports_color_temp {
            caps.push(
                Capability::new(CapabilityKind::ColorTempControl)
                    .with_commands(["light.set_color_temp"]),
            );
        }
        if node.supports_color {
            caps.push(
                Capability::new(CapabilityKind::ColorControl).with_commands(["light.set_color"]),
            );
        }

        let mut state_map = serde_json::Map::new();
        state_map.insert("on".into(), json!(node.on));
        state_map.insert("reachable".into(), json!(node.reachable));
        if let Some(bri) = node.brightness {
            state_map.insert("brightness".into(), json!(bri));
        }
        if let Some(ct) = node.color_temp_k {
            state_map.insert("color_temp_k".into(), json!(ct));
        }
        if let Some(h) = node.hue {
            state_map.insert("hue".into(), json!(h));
        }
        if let Some(s) = node.saturation {
            state_map.insert("saturation".into(), json!(s));
        }
        state_map.insert("matter_node_id".into(), json!(node.node_id));

        let mut metadata = BTreeMap::new();
        metadata.insert("protocol".into(), json!("matter"));
        metadata.insert("matter_node_id".into(), json!(node.node_id));
        metadata.insert("matter_endpoint_id".into(), json!(node.endpoint_id));
        if let Some(vid) = node.vendor_id {
            metadata.insert("vendor_id".into(), json!(vid));
        }
        if let Some(pid) = node.product_id {
            metadata.insert("product_id".into(), json!(pid));
        }
        if let Some(ref serial) = node.serial_number
            && !serial.trim().is_empty()
        {
            metadata.insert("serial".into(), json!(serial.trim().to_ascii_lowercase()));
        }

        DiscoveredResource {
            external_id: format!("matter:{}", node.node_id),
            name: node.name.clone(),
            kind,
            manufacturer: node.vendor_name.clone().or_else(|| Some("Matter".into())),
            model: node
                .product_name
                .clone()
                .or_else(|| Some("Matter Light".into())),
            firmware_version: node.firmware_version.clone(),
            health: if node.reachable {
                ResourceHealth::Healthy
            } else {
                ResourceHealth::Unreachable
            },
            default_apple_home_mode: AppleHomeMode::NativeDirect,
            capabilities: caps,
            state: Value::Object(state_map),
            metadata,
        }
    }
}

#[async_trait]
impl IntegrationProvider for MatterProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "matter".into(),
            display_name: "Matter Local Controller".into(),
            description: "Direct local Matter 1.4 controller for commissioning and controlling Matter Wi-Fi lights, plugs, and switches straight from Sentinel without Apple Home or cloud hubs.".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "controller_url": {
                        "type": "string",
                        "title": "Sentinel Matter Controller URL",
                        "default": DEFAULT_MATTER_SIDECAR_URL
                    },
                    "auth_token": {
                        "type": "string",
                        "title": "Optional Shared Token",
                        "format": "password"
                    },
                    "wifi_ssid": {
                        "type": "string",
                        "title": "Default Matter Wi-Fi SSID (e.g. IoT)"
                    },
                    "wifi_password": {
                        "type": "string",
                        "title": "Default Matter Wi-Fi Password",
                        "format": "password"
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorTempControl,
                CapabilityKind::ColorControl,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color_temp".into(),
                "light.set_color".into(),
                "light.identify".into(),
                "light.set_label".into(),
                "light.set_room".into(),
                "matter.open_commissioning_window".into(),
            ],
            ui_schema: json!({
                "category": "lighting",
                "submit_label": "Save Matter Config",
                "supports_test_connection": true,
                "fields": [
                    { "key": "controller_url", "label": "Controller URL", "type": "text" },
                    { "key": "wifi_ssid", "label": "IoT Wi-Fi SSID", "type": "text" },
                    { "key": "wifi_password", "label": "IoT Wi-Fi Password", "type": "password" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "matter_commission".into(),
                title: "Commission Matter Device".into(),
                description: "Scan a Matter QR code to push IoT Wi-Fi credentials over BLE and join Sentinel's local Matter fabric.".into(),
                flow_type: "qr_code".into(),
                endpoint: Some("/api/v1/matter/commission".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["pairing_code"],
                    "properties": {
                        "pairing_code": { "type": "string" },
                        "name": { "type": "string" },
                        "room_name": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Commission Matter Device" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::Full,
            capabilities_exposed_by_sentinel: vec![
                "Full Matter 1.4 commissioning over WebSocket BLE bridge or on-network pairing".into(),
                "Local IPv6 CASE control for lights, plugs, and switches (OnOff, Level, ColorTemp, RGB)".into(),
                "Authoritative Sentinel room ownership & optional 1-tap Matter Multi-Admin sharing".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Matter devices can optionally open a Multi-Admin commissioning window for Apple Home".into(),
            ],
            vendor_app_dependencies: vec![
                "Zero vendor app or Apple Home required. Uses sentinel-matter sidecar on vulcan plus Browser Web Bluetooth or an ESP32 BLE Proxy.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Works with any Matter-over-Wi-Fi device (LIFX, Nanoleaf, Eve, Tapo, Wiz, Aqara). BLE commissioning uses Browser Web Bluetooth (Chrome/Mac/Android) or an ESP32 Wi-Fi BLE Proxy.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "bidirectional".into(),
                protocol: "UDP/TCP".into(),
                port: "5540 / 5353".into(),
                multicast: true,
                target: "LAN / IoT IPv6 Matter Devices".into(),
                purpose: "mDNS discovery and encrypted local Matter CASE sessions".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let _cfg: MatterConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: MatterConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let nodes = self.fetch_nodes(&cfg).await?;
        Ok(nodes.iter().map(Self::node_to_discovered).collect())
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
            // Preserve Sentinel user-owned room & name assignments across Matter syncs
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
            } else if !prev.name.trim().is_empty() && item.name.starts_with("Matter Light ") {
                item.name = prev.name.clone();
            }
            if let Some(code) = prev.metadata.get("matter_setup_code") {
                item.metadata
                    .insert("matter_setup_code".into(), code.clone());
            }
            let cleared = prev
                .metadata
                .get("sentinel_room_cleared")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if cleared {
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
        }
        Vec::new()
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: MatterConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let ws_url = Self::ws_url(&cfg, "/events");

        loop {
            if cancel.is_cancelled() {
                break;
            }
            match tokio_tungstenite::connect_async(&ws_url).await {
                Ok((mut ws, _)) => loop {
                    tokio::select! {
                        _ = cancel.cancelled() => return Ok(()),
                        maybe_msg = ws.next() => {
                            let Some(Ok(msg)) = maybe_msg else {
                                break;
                            };
                            let Ok(text) = msg.to_text() else {
                                continue;
                            };
                            let Ok(ev) = serde_json::from_str::<Value>(text) else {
                                continue;
                            };
                            if ev.get("type").and_then(Value::as_str) == Some("node.updated")
                                && let Some(node_val) = ev.get("node")
                                && let Ok(node) = serde_json::from_value::<MatterNodeSummary>(node_val.clone())
                            {
                                let disc = Self::node_to_discovered(&node);
                                let _ = tx.send(ProviderEvent {
                                    external_resource_id: Some(disc.external_id),
                                    event_type: "light.updated".into(),
                                    state_patch: Some(disc.state),
                                    health: Some(disc.health),
                                    payload: json!({
                                        "node_id": node.node_id,
                                        "on": node.on,
                                        "reachable": node.reachable,
                                    }),
                                }).await;
                            }
                        }
                    }
                },
                Err(err) => {
                    warn!(error = %err, "sentinel-matter /events WebSocket connect failed; retrying");
                }
            }

            tokio::select! {
                _ = cancel.cancelled() => break,
                () = tokio::time::sleep(Duration::from_secs(5)) => {}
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
        let cfg: MatterConfig = serde_json::from_value(config.clone()).unwrap_or_default();
        let node_id = external_resource_id
            .strip_prefix("matter:")
            .unwrap_or(external_resource_id);

        // Room assignment is owned by Sentinel's metadata bus for Matter nodes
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
                state_patch: Some(json!({ "room_name": room })),
                output: json!({ "room_name": room }),
            });
        }

        let url = format!("{}/nodes/{node_id}/command", Self::base_url(&cfg));
        let resp = self
            .apply_auth(
                self.http
                    .post(&url)
                    .json(&json!({ "command": command_name, "input": input })),
                &cfg,
            )
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!("sentinel-matter command failed: {e}"))
            })?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .unwrap_or_else(|_| json!({ "error": format!("HTTP {status}") }));
        if !status.is_success() {
            let msg = body
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Matter command failed");
            return Err(IntegrationError::Upstream(msg.to_string()));
        }

        let patch = body.get("state_patch").cloned();
        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: patch,
            output: body,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matter_node_summary_maps_to_light_resource_with_capabilities() {
        let node = MatterNodeSummary {
            node_id: "12345".into(),
            name: "Gym Ceiling".into(),
            vendor_name: Some("LIFX".into()),
            vendor_id: Some(4969),
            product_name: Some("LIFX Ceiling".into()),
            product_id: Some(176),
            serial_number: Some("D073D5AA1122".into()),
            firmware_version: Some("4.10".into()),
            kind: "light".into(),
            reachable: true,
            on: true,
            brightness: Some(80),
            color_temp_k: Some(3200),
            hue: Some(210),
            saturation: Some(40),
            supports_dimming: true,
            supports_color_temp: true,
            supports_color: true,
            endpoint_id: 1,
        };
        let res = MatterProvider::node_to_discovered(&node);
        assert_eq!(res.external_id, "matter:12345");
        assert_eq!(res.kind, ResourceKind::Light);
        assert_eq!(res.health, ResourceHealth::Healthy);
        assert_eq!(res.state.get("on"), Some(&json!(true)));
        assert_eq!(res.state.get("brightness"), Some(&json!(80)));
        assert_eq!(res.metadata.get("serial"), Some(&json!("d073d5aa1122")));
        assert!(
            res.capabilities
                .iter()
                .any(|c| c.kind == CapabilityKind::ColorControl)
        );
    }
}
