//! First-class native LG ThinQ Connect API provider (Official Personal Access Token API).

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind, SetupFlowDescriptor,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

/// Official LG ThinQ Connect public API key header documented by LG Electronics.
const LG_THINQ_PUBLIC_API_KEY: &str = "v6GFvkweNo7DK7yD3ylIZ9w52aKBU0eJ7wLXkSR3";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LgThinQConfig {
    pat_token: String,
    #[serde(default = "default_country")]
    country: String,
    #[serde(default = "default_region")]
    region: String,
    #[serde(default = "default_client_id")]
    client_id: String,
    #[serde(default = "default_poll_secs")]
    poll_interval_secs: u64,
}

fn default_country() -> String {
    "US".into()
}

fn default_region() -> String {
    "aic".into()
}

fn default_client_id() -> String {
    "sentinel-control-plane".into()
}

fn default_poll_secs() -> u64 {
    30
}

fn thinq_base_url(region: &str) -> &'static str {
    match region.trim().to_ascii_lowercase().as_str() {
        "eic" | "eu" => "https://api-eic.lgthinq.com",
        "kic" | "kr" => "https://api-kic.lgthinq.com",
        _ => "https://api-aic.lgthinq.com",
    }
}

#[derive(Debug, Default, Clone)]
pub struct LgThinQProvider;

impl LgThinQProvider {
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    fn build_request(
        client: &reqwest::Client,
        method: reqwest::Method,
        cfg: &LgThinQConfig,
        path: &str,
    ) -> reqwest::RequestBuilder {
        let base = thinq_base_url(&cfg.region);
        let msg_id = Uuid::new_v4().to_string();
        client
            .request(method, format!("{base}{path}"))
            .bearer_auth(cfg.pat_token.trim())
            .header("x-api-key", LG_THINQ_PUBLIC_API_KEY)
            .header("x-country", cfg.country.trim().to_ascii_uppercase())
            .header("x-client-id", cfg.client_id.trim())
            .header("x-message-id", msg_id)
    }
}

#[async_trait]
impl IntegrationProvider for LgThinQProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "lg_thinq".into(),
            display_name: "LG ThinQ Connect Appliances".into(),
            description: "Official LG ThinQ Connect Personal Access Token (PAT) integration for LG washers, dryers, refrigerators, and dishwashers with live cycle status and remaining time.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["pat_token"],
                "properties": {
                    "pat_token": {"type": "string", "format": "password", "title": "LG ThinQ Personal Access Token (PAT)"},
                    "country": {"type": "string", "default": "US", "title": "Country Code (ISO-2)"},
                    "region": {"type": "string", "enum": ["aic", "eic", "kic"], "default": "aic", "title": "Region (aic=Americas, eic=Europe, kic=Korea)"}
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::ApplianceControl,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec!["appliance.control".into()],
            ui_schema: json!({
                "category": "appliance",
                "submit_label": "Connect LG ThinQ",
                "supports_test_connection": true,
                "fields": [
                    { "key": "pat_token", "label": "LG ThinQ Personal Access Token", "type": "password", "required": true },
                    { "key": "country", "label": "Country Code (ISO-2)", "type": "text", "default": "US" },
                    { "key": "region", "label": "Region", "type": "select", "options": ["aic", "eic", "kic"], "default": "aic" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "lg_thinq_form".into(),
                title: "Connect LG ThinQ Connect PAT".into(),
                description: "Enter an official Personal Access Token generated at connect-pat.lgthinq.com.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["pat_token"],
                    "properties": {
                        "pat_token": { "type": "string", "format": "password" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect LG ThinQ" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Washer / Dryer / Dishwasher active cycle & time remaining".into(),
                "Refrigerator / Freezer temperatures and door state".into(),
                "Remote appliance control where supported by LG ThinQ Connect".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec![
                "Generate a free Personal Access Token at connect-pat.lgthinq.com using your LG account.".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Uses LG's official ThinQ Connect API (no reverse-engineered mobile tokens).".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "api-aic.lgthinq.com".into(),
                purpose: "Official LG ThinQ Connect REST API".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: LgThinQConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.pat_token.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "LG ThinQ Personal Access Token (pat_token) is required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: LgThinQConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        let resp = Self::build_request(&client, reqwest::Method::GET, &cfg, "/devices")
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
            return Err(IntegrationError::AuthFailed(
                "LG ThinQ PAT rejected — verify token and country code".into(),
            ));
        }
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "LG ThinQ GET /devices returned HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;

        let mut out = Vec::new();
        if let Some(devices) = body.get("response").and_then(Value::as_array) {
            for dev in devices {
                let Some(device_id) = dev.get("deviceId").and_then(Value::as_str) else {
                    continue;
                };
                let info = dev.get("deviceInfo").unwrap_or(dev);
                let name = info
                    .get("alias")
                    .and_then(Value::as_str)
                    .unwrap_or("LG Appliance")
                    .to_string();
                let dtype = info
                    .get("deviceType")
                    .and_then(Value::as_str)
                    .unwrap_or("APPLIANCE")
                    .to_string();
                let model = info
                    .get("modelName")
                    .and_then(Value::as_str)
                    .map(str::to_string);

                let mut state = serde_json::Map::new();
                state.insert("appliance_type".into(), json!(dtype));
                state.insert("operation_state".into(), json!("ready"));

                // Fetch live device state
                if let Ok(st_resp) = Self::build_request(
                    &client,
                    reqwest::Method::GET,
                    &cfg,
                    &format!("/devices/{device_id}/state"),
                )
                .send()
                .await
                    && st_resp.status().is_success()
                    && let Ok(st_json) = st_resp.json::<Value>().await
                    && let Some(r) = st_json.get("response")
                {
                    if let Some(run_st) =
                        r.pointer("/runState/currentState").and_then(Value::as_str)
                    {
                        state.insert("operation_state".into(), json!(run_st.to_ascii_lowercase()));
                    }
                    let rem_h = r
                        .pointer("/timer/remainHour")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    let rem_m = r
                        .pointer("/timer/remainMinute")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    if rem_h > 0 || rem_m > 0 {
                        state.insert("remaining_seconds".into(), json!(rem_h * 3600 + rem_m * 60));
                    }
                    if let Some(temps) = r.get("temperature").and_then(Value::as_array) {
                        for t in temps {
                            if let (Some(loc), Some(val)) = (
                                t.get("locationName").and_then(Value::as_str),
                                t.get("targetTemperature").and_then(Value::as_f64),
                            ) {
                                state.insert(
                                    format!("{}_temp", loc.to_ascii_lowercase()),
                                    json!(val),
                                );
                            }
                        }
                    }
                    if let Some(doors) = r.get("doorStatus").and_then(Value::as_array) {
                        let any_open = doors.iter().any(|d| {
                            d.get("doorState")
                                .and_then(Value::as_str)
                                .is_some_and(|s| s.eq_ignore_ascii_case("OPEN"))
                        });
                        state.insert("door_open".into(), json!(any_open));
                    }
                }

                out.push(DiscoveredResource {
                    external_id: device_id.to_string(),
                    name,
                    kind: ResourceKind::Appliance,
                    manufacturer: Some("LG".into()),
                    model,
                    firmware_version: None,
                    health: ResourceHealth::Healthy,
                    default_apple_home_mode: AppleHomeMode::NotApplicable,
                    capabilities: vec![
                        Capability::new(CapabilityKind::ApplianceControl)
                            .with_commands(["appliance.control"]),
                        Capability::new(CapabilityKind::HealthReporting),
                    ],
                    state: Value::Object(state),
                    metadata: BTreeMap::from([("device_type".into(), json!(dtype))]),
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
        let cfg: LgThinQConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let poll_secs = cfg.poll_interval_secs.clamp(15, 300);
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
                                event_type: "appliance.updated".into(),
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
        if command_name != "appliance.control" {
            return Err(IntegrationError::UnsupportedCommand(
                command_name.to_string(),
            ));
        }
        let action = input
            .get("action")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::InvalidConfig("missing 'action'".into()))?;
        let cfg: LgThinQConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        let op_mode = match action {
            "start" => "START",
            "stop" => "STOP",
            "pause" => "PAUSE",
            "power_on" => "WAKE_UP",
            "power_off" => "POWER_OFF",
            other => return Err(IntegrationError::UnsupportedCommand(other.to_string())),
        };

        let resp = Self::build_request(
            &client,
            reqwest::Method::POST,
            &cfg,
            &format!("/devices/{external_resource_id}/control"),
        )
        .json(&json!({"operation": {"washerOperationMode": op_mode}}))
        .send()
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "LG ThinQ control returned HTTP {}",
                resp.status()
            )));
        }

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(json!({"last_action": action})),
            output: json!({"action": action, "applied": true}),
        })
    }
}
