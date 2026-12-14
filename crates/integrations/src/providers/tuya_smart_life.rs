//! First-class native Tuya / Smart Life provider (Official Tuya OpenAPI v2.0 with pure-Rust HMAC-SHA256).
//!
//! Discovers Smart Life / Tuya Wi-Fi smart plugs, power strips, switches, and lights across VLANs,
//! tracks real-time switch state and energy wattage (`cur_power`), and publishes plugs to Apple Home
//! via Sentinel's HomeKit Bridge.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{RwLock, mpsc};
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
struct TuyaConfig {
    access_id: String,
    access_secret: String,
    #[serde(default = "default_region")]
    region: String,
    #[serde(default)]
    uid: Option<String>,
    #[serde(default = "default_poll_secs")]
    poll_interval_secs: u64,
}

fn default_region() -> String {
    "us".into()
}

fn default_poll_secs() -> u64 {
    15
}

fn tuya_endpoint(region: &str) -> &'static str {
    match region.trim().to_ascii_lowercase().as_str() {
        "eu" | "europe" => "https://openapi.tuyaeu.com",
        "in" | "india" => "https://openapi.tuyain.com",
        "cn" | "china" => "https://openapi.tuyacn.com",
        "us-east" => "https://openapi-ueaz.tuyaus.com",
        "eu-west" => "https://openapi-weaz.tuyaeu.com",
        _ => "https://openapi.tuyaus.com",
    }
}

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

/// Pure-Rust RFC 2104 HMAC-SHA256 returning uppercase hex as required by Tuya OpenAPI v2.0.
fn hmac_sha256_upper(key: &[u8], msg: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let mut h = Sha256::new();
        h.update(key);
        let digest = h.finalize();
        key_block[..32].copy_from_slice(&digest);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut o_key_pad = [0x5cu8; BLOCK_SIZE];
    let mut i_key_pad = [0x36u8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        o_key_pad[i] ^= key_block[i];
        i_key_pad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(i_key_pad);
    inner.update(msg);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(o_key_pad);
    outer.update(inner_digest);
    hex::encode_upper(outer.finalize())
}

fn sign_tuya_request(
    access_id: &str,
    access_secret: &str,
    access_token: Option<&str>,
    timestamp_ms: i64,
    method: &str,
    path_and_query: &str,
    body_bytes: &[u8],
) -> String {
    let content_sha256 = sha256_hex(body_bytes);
    let string_to_sign = format!("{method}\n{content_sha256}\n\n{path_and_query}");
    let payload = match access_token {
        Some(tok) => format!("{access_id}{tok}{timestamp_ms}{string_to_sign}"),
        None => format!("{access_id}{timestamp_ms}{string_to_sign}"),
    };
    hmac_sha256_upper(access_secret.as_bytes(), payload.as_bytes())
}

#[derive(Clone)]
struct CachedTuyaToken {
    access_token: String,
    uid: Option<String>,
    expires_at: Instant,
}

#[derive(Default, Clone)]
pub struct TuyaSmartLifeProvider {
    tokens: Arc<RwLock<HashMap<IntegrationInstanceId, CachedTuyaToken>>>,
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
}

impl TuyaSmartLifeProvider {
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

    async fn get_token(
        &self,
        client: &reqwest::Client,
        instance_id: IntegrationInstanceId,
        cfg: &TuyaConfig,
        force_refresh: bool,
    ) -> IntegrationResult<CachedTuyaToken> {
        if !force_refresh
            && let Some(cached) = self.tokens.read().await.get(&instance_id).cloned()
            && cached.expires_at > Instant::now() + Duration::from_secs(60)
        {
            return Ok(cached);
        }

        let base = tuya_endpoint(&cfg.region);
        let path = "/v1.0/token?grant_type=1";
        let ts = Utc::now().timestamp_millis();
        let sign = sign_tuya_request(
            cfg.access_id.trim(),
            cfg.access_secret.trim(),
            None,
            ts,
            "GET",
            path,
            b"",
        );
        let resp = client
            .get(format!("{base}{path}"))
            .header("client_id", cfg.access_id.trim())
            .header("sign", sign)
            .header("t", ts.to_string())
            .header("sign_method", "HMAC-SHA256")
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(IntegrationError::AuthFailed(format!(
                "Tuya token endpoint returned HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        if body.get("success").and_then(Value::as_bool) != Some(true) {
            let msg = body
                .get("msg")
                .and_then(Value::as_str)
                .unwrap_or("Tuya authentication failed");
            return Err(IntegrationError::AuthFailed(msg.to_string()));
        }
        let token = body
            .pointer("/result/access_token")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                IntegrationError::AuthFailed("Tuya response missing access_token".into())
            })?
            .to_string();
        let uid = body
            .pointer("/result/uid")
            .and_then(Value::as_str)
            .map(str::to_string);
        let expire_secs = body
            .pointer("/result/expire_time")
            .and_then(Value::as_u64)
            .unwrap_or(7200);

        let cached = CachedTuyaToken {
            access_token: token,
            uid,
            expires_at: Instant::now() + Duration::from_secs(expire_secs),
        };
        self.tokens
            .write()
            .await
            .insert(instance_id, cached.clone());
        Ok(cached)
    }

    async fn signed_request(
        &self,
        client: &reqwest::Client,
        instance_id: IntegrationInstanceId,
        cfg: &TuyaConfig,
        method: &str,
        path: &str,
        json_body: Option<&Value>,
    ) -> IntegrationResult<Value> {
        let tok = self.get_token(client, instance_id, cfg, false).await?;
        let base = tuya_endpoint(&cfg.region);
        let body_bytes = match json_body {
            Some(v) => serde_json::to_vec(v).unwrap_or_default(),
            None => Vec::new(),
        };
        let ts = Utc::now().timestamp_millis();
        let sign = sign_tuya_request(
            cfg.access_id.trim(),
            cfg.access_secret.trim(),
            Some(&tok.access_token),
            ts,
            method,
            path,
            &body_bytes,
        );
        let req_method = reqwest::Method::from_bytes(method.as_bytes())
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        let mut req = client
            .request(req_method, format!("{base}{path}"))
            .header("client_id", cfg.access_id.trim())
            .header("access_token", &tok.access_token)
            .header("sign", sign)
            .header("t", ts.to_string())
            .header("sign_method", "HMAC-SHA256");
        if !body_bytes.is_empty() {
            req = req
                .header("Content-Type", "application/json")
                .body(body_bytes);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let body: Value = resp
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        if body.get("success").and_then(Value::as_bool) != Some(true) {
            let code = body.get("code").and_then(Value::as_i64).unwrap_or(0);
            let msg = body
                .get("msg")
                .and_then(Value::as_str)
                .unwrap_or("Tuya API request failed");
            if code == 1010 {
                // Token invalid/expired — retry once with fresh token
                let fresh = self.get_token(client, instance_id, cfg, true).await?;
                let retry_ts = Utc::now().timestamp_millis();
                let retry_bytes = match json_body {
                    Some(v) => serde_json::to_vec(v).unwrap_or_default(),
                    None => Vec::new(),
                };
                let retry_sign = sign_tuya_request(
                    cfg.access_id.trim(),
                    cfg.access_secret.trim(),
                    Some(&fresh.access_token),
                    retry_ts,
                    method,
                    path,
                    &retry_bytes,
                );
                let retry_method = reqwest::Method::from_bytes(method.as_bytes())
                    .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
                let mut r2 = client
                    .request(retry_method, format!("{base}{path}"))
                    .header("client_id", cfg.access_id.trim())
                    .header("access_token", &fresh.access_token)
                    .header("sign", retry_sign)
                    .header("t", retry_ts.to_string())
                    .header("sign_method", "HMAC-SHA256");
                if !retry_bytes.is_empty() {
                    r2 = r2
                        .header("Content-Type", "application/json")
                        .body(retry_bytes);
                }
                let resp2 = r2
                    .send()
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                return resp2
                    .json()
                    .await
                    .map_err(|e| IntegrationError::Upstream(e.to_string()));
            }
            return Err(IntegrationError::Upstream(format!("Tuya ({code}): {msg}")));
        }
        Ok(body)
    }

    async fn fetch_devices_list(
        &self,
        client: &reqwest::Client,
        instance_id: IntegrationInstanceId,
        cfg: &TuyaConfig,
    ) -> IntegrationResult<Vec<Value>> {
        // 1. If user supplied a Smart Life App UID, fetch their user devices directly
        if let Some(uid) = cfg.uid.as_deref().filter(|s| !s.trim().is_empty()) {
            let body = self
                .signed_request(
                    client,
                    instance_id,
                    cfg,
                    "GET",
                    &format!("/v1.0/users/{}/devices", uid.trim()),
                    None,
                )
                .await?;
            if let Some(arr) = body.get("result").and_then(Value::as_array) {
                return Ok(arr.clone());
            }
        }

        // 2. Try Tuya Cloud v2.0 project device listing (works automatically with Smart Life linked apps!)
        if let Ok(body) = self
            .signed_request(
                client,
                instance_id,
                cfg,
                "GET",
                "/v2.0/cloud/thing/device?page_size=20",
                None,
            )
            .await
            && let Some(arr) = body.get("result").and_then(Value::as_array)
        {
            return Ok(arr.clone());
        }

        // 3. Fallback: associated-users devices
        let tok = self.get_token(client, instance_id, cfg, false).await?;
        if let Some(uid) = tok.uid {
            let body = self
                .signed_request(
                    client,
                    instance_id,
                    cfg,
                    "GET",
                    &format!("/v1.0/users/{uid}/devices"),
                    None,
                )
                .await?;
            if let Some(arr) = body.get("result").and_then(Value::as_array) {
                return Ok(arr.clone());
            }
        }
        Ok(Vec::new())
    }
}

fn parse_tuya_status(status_list: &[Value]) -> (Option<String>, bool, Option<f64>, Option<f64>) {
    let mut switch_dp: Option<String> = None;
    let mut is_on = false;
    let mut power_watts: Option<f64> = None;
    let mut voltage_v: Option<f64> = None;

    for item in status_list {
        let Some(code) = item.get("code").and_then(Value::as_str) else {
            continue;
        };
        let val = item.get("value");
        if switch_dp.is_none()
            && (code == "switch_1" || code == "switch" || code == "switch_led" || code == "power")
            && let Some(b) = val.and_then(Value::as_bool)
        {
            switch_dp = Some(code.to_string());
            is_on = b;
        } else if code == "cur_power"
            && let Some(raw) = val.and_then(Value::as_f64)
        {
            power_watts = Some((raw / 10.0 * 10.0).round() / 10.0);
        } else if code == "cur_voltage"
            && let Some(raw) = val.and_then(Value::as_f64)
        {
            voltage_v = Some((raw / 10.0 * 10.0).round() / 10.0);
        }
    }
    (switch_dp, is_on, power_watts, voltage_v)
}

#[async_trait]
impl IntegrationProvider for TuyaSmartLifeProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "tuya_smart_life".into(),
            display_name: "Smart Life / Tuya Smart Plugs".into(),
            description: "Native Smart Life & Tuya OpenAPI integration for Wi-Fi smart plugs, switches, power strips, and bulbs — with power monitoring, automations, and optional Apple HomeKit bridging.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["access_id", "access_secret"],
                "properties": {
                    "access_id": {"type": "string", "title": "Tuya Access ID / Client ID"},
                    "access_secret": {"type": "string", "format": "password", "title": "Tuya Access Secret / Client Secret"},
                    "region": {"type": "string", "enum": ["us", "eu", "in", "cn"], "default": "us", "title": "Data Center Region"},
                    "uid": {"type": "string", "title": "Smart Life App UID (optional — auto-detected when linked)"}
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::EnergyMonitoring,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec!["switch.set_state".into()],
            ui_schema: json!({
                "category": "appliance",
                "submit_label": "Connect Smart Life",
                "supports_test_connection": true,
                "fields": [
                    { "key": "access_id", "label": "Tuya Access ID / Client ID", "type": "text", "required": true },
                    { "key": "access_secret", "label": "Tuya Access Secret / Client Secret", "type": "password", "required": true },
                    { "key": "region", "label": "Data Center Region", "type": "select", "options": ["us", "eu", "in", "cn"], "default": "us" },
                    { "key": "uid", "label": "Smart Life App UID (optional)", "type": "text" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "tuya_smart_life_form".into(),
                title: "Connect Tuya / Smart Life OpenAPI".into(),
                description: "Link a Tuya IoT Platform project (Access ID & Secret) to control Smart Life plugs and energy monitors.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["access_id", "access_secret"],
                    "properties": {
                        "access_id": { "type": "string" },
                        "access_secret": { "type": "string", "format": "password" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Smart Life" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Smart Life / Tuya smart plug On/Off control across VLANs".into(),
                "Live Wattage & Voltage energy monitoring where hardware supports it".into(),
                "Publish Smart Life plugs natively into Apple Home via Sentinel Bridge".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Bridges Smart Life outlets as native Apple Home switches".into(),
            ],
            vendor_app_dependencies: vec![
                "Link your Smart Life app once to a free Tuya IoT Platform project (iot.tuya.com) to obtain Access ID & Secret.".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Works reliably even when smart plugs sit on an isolated IoT VLAN.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "openapi.tuyaus.com".into(),
                purpose: "Tuya / Smart Life OpenAPI v2.0 device control and telemetry".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: TuyaConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.access_id.trim().is_empty() || cfg.access_secret.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Tuya access_id and access_secret are required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: TuyaConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        let devices = self.fetch_devices_list(&client, instance_id, &cfg).await?;
        let mut out = Vec::new();

        for dev in devices {
            let Some(dev_id) = dev.get("id").and_then(Value::as_str) else {
                continue;
            };
            let name = dev
                .get("custom_name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| dev.get("name").and_then(Value::as_str))
                .unwrap_or("Smart Life Plug")
                .to_string();
            let product_name = dev
                .get("product_name")
                .and_then(Value::as_str)
                .map(str::to_string);
            let category = dev.get("category").and_then(Value::as_str).unwrap_or("cz");
            let online = dev
                .get("online")
                .or_else(|| dev.get("is_online"))
                .and_then(Value::as_bool)
                .unwrap_or(true);

            // Fetch live DP status for this device
            let status_arr = if let Some(s) = dev.get("status").and_then(Value::as_array) {
                s.clone()
            } else {
                self.signed_request(
                    &client,
                    instance_id,
                    &cfg,
                    "GET",
                    &format!("/v1.0/iot-03/devices/{dev_id}/status"),
                    None,
                )
                .await
                .ok()
                .and_then(|v| v.get("result").and_then(Value::as_array).cloned())
                .unwrap_or_default()
            };

            let (switch_dp, is_on, power_watts, voltage_v) = parse_tuya_status(&status_arr);
            let dp_code = switch_dp.unwrap_or_else(|| {
                if category == "dj" || category == "dd" {
                    "switch_led".into()
                } else {
                    "switch_1".into()
                }
            });

            let kind = if category == "dj" || category == "dd" {
                ResourceKind::Light
            } else {
                ResourceKind::Outlet
            };

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            if power_watts.is_some() {
                caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
            }

            let mut state_map = serde_json::Map::new();
            state_map.insert("on".into(), json!(is_on));
            state_map.insert("online".into(), json!(online));
            state_map.insert("switch_dp_code".into(), json!(dp_code));
            if let Some(w) = power_watts {
                state_map.insert("power_w".into(), json!(w));
                state_map.insert("power_watts".into(), json!(w));
            }
            if let Some(v) = voltage_v {
                state_map.insert("voltage_v".into(), json!(v));
            }
            let current_a = status_arr
                .iter()
                .find(|s| s.get("code").and_then(Value::as_str) == Some("cur_current"))
                .and_then(|s| s.get("value").and_then(Value::as_f64))
                .map(|ma| ((ma / 1000.0) * 100.0).round() / 100.0);
            if let Some(a) = current_a {
                state_map.insert("current_a".into(), json!(a));
            }
            let energy_kwh = status_arr
                .iter()
                .find(|s| {
                    matches!(
                        s.get("code").and_then(Value::as_str),
                        Some("add_ele" | "total_forward_energy")
                    )
                })
                .and_then(|s| s.get("value").and_then(Value::as_f64))
                .map(|raw| ((raw / 1000.0) * 100.0).round() / 100.0);
            if let Some(kwh) = energy_kwh {
                state_map.insert("energy_kwh".into(), json!(kwh));
            }

            let ext_id = format!("tuya:{dev_id}:{dp_code}");
            let now = Utc::now();
            for (state_key, metric_name) in [
                ("power_w", metrics::POWER_W),
                ("energy_kwh", metrics::ENERGY_KWH),
                ("voltage_v", metrics::VOLTAGE_V),
                ("current_a", metrics::CURRENT_A),
            ] {
                if let Some(val) = state_map.get(state_key).and_then(Value::as_f64) {
                    self.emit_telemetry(
                        TelemetrySample::new(
                            "tuya_smart_life",
                            metric_name,
                            MetricValue::Number(val),
                        )
                        .with_ts(now)
                        .with_integration_instance_id(instance_id.as_uuid())
                        .with_tag("external_id", ext_id.clone()),
                    );
                }
            }

            let mut metadata = BTreeMap::new();
            metadata.insert("tuya_device_id".into(), json!(dev_id));
            metadata.insert("tuya_category".into(), json!(category));
            metadata.insert("switch_dp_code".into(), json!(dp_code));
            if let Some(ip) = dev.get("ip").and_then(Value::as_str) {
                metadata.insert("ip".into(), json!(ip));
            }

            out.push(DiscoveredResource {
                external_id: ext_id,
                name,
                kind,
                manufacturer: Some("Smart Life / Tuya".into()),
                model: product_name.or_else(|| Some(format!("Tuya ({category})"))),
                firmware_version: None,
                health: if online {
                    ResourceHealth::Healthy
                } else {
                    ResourceHealth::Unreachable
                },
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: caps,
                state: Value::Object(state_map),
                metadata,
            });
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
        let cfg: TuyaConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let mut interval =
            tokio::time::interval(Duration::from_secs(cfg.poll_interval_secs.max(10)));
        interval.tick().await;
        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = interval.tick() => {
                    if let Ok(resources) = self.discover_and_sync(instance_id, config).await {
                        for r in resources {
                            let _ = tx.send(ProviderEvent {
                                external_resource_id: Some(r.external_id),
                                event_type: "outlet.updated".into(),
                                state_patch: Some(r.state.clone()),
                                health: Some(r.health),
                                payload: r.state,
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
        instance_id: IntegrationInstanceId,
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
        let cfg: TuyaConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let on = input
            .get("on")
            .and_then(Value::as_bool)
            .ok_or_else(|| IntegrationError::InvalidConfig("missing boolean 'on'".into()))?;

        // external_id format: "tuya:<dev_id>:<dp_code>"
        let parts: Vec<&str> = external_resource_id.split(':').collect();
        let dev_id = parts
            .get(1)
            .copied()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| IntegrationError::InvalidConfig("invalid Tuya external_id".into()))?;
        let dp_code = parts.get(2).copied().unwrap_or("switch_1");

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        let cmd_body = json!({
            "commands": [
                { "code": dp_code, "value": on }
            ]
        });
        self.signed_request(
            &client,
            instance_id,
            &cfg,
            "POST",
            &format!("/v1.0/iot-03/devices/{dev_id}/commands"),
            Some(&cmd_body),
        )
        .await?;

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(json!({ "on": on })),
            output: json!({ "device_id": dev_id, "code": dp_code, "on": on }),
        })
    }

    fn attach_telemetry_sink(&self, tx: mpsc::Sender<TelemetrySample>) {
        if let Ok(mut guard) = self.telemetry_sink.write() {
            *guard = Some(tx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tuya_hmac_sha256_matches_rfc2104_vector() {
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        let mac = hmac_sha256_upper(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            mac,
            "5BDCC146BF60754E6A042426089575C75A003F089D2739839DEC58B964EC3843"
        );
    }

    #[test]
    fn parses_tuya_plug_dp_status() {
        let status = vec![
            json!({"code": "switch_1", "value": true}),
            json!({"code": "cur_power", "value": 425}),
            json!({"code": "cur_voltage", "value": 1205}),
        ];
        let (dp, on, watts, volts) = parse_tuya_status(&status);
        assert_eq!(dp.as_deref(), Some("switch_1"));
        assert!(on);
        assert_eq!(watts, Some(42.5));
        assert_eq!(volts, Some(120.5));
    }
}
