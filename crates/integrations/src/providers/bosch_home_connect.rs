//! First-class native Bosch Home Connect provider (Official OAuth2 REST + Real-Time SSE).

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, ExecutionLocality, IntegrationDescriptor,
    IntegrationInstanceId, NativeAppleHomeSupport, NetworkRequirement, ResourceHealth,
    ResourceKind, SetupFlowDescriptor,
};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BoschConfig {
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    client_secret: Option<String>,
    #[serde(default = "default_base_url")]
    base_url: String,
}

fn default_base_url() -> String {
    "https://api.home-connect.com".into()
}

fn short_hc_label(raw: &str) -> String {
    raw.rsplit('.')
        .next()
        .unwrap_or(raw)
        .replace('_', " ")
        .to_string()
}

#[derive(Debug, Default, Clone)]
pub struct BoschHomeConnectProvider;

impl BoschHomeConnectProvider {
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    async fn refresh_bearer(
        client: &reqwest::Client,
        cfg: &BoschConfig,
    ) -> IntegrationResult<Option<String>> {
        if let (Some(rt), Some(cid)) = (
            cfg.refresh_token
                .as_deref()
                .filter(|s| !s.trim().is_empty()),
            cfg.client_id.as_deref().filter(|s| !s.trim().is_empty()),
        ) {
            let mut form_body = format!(
                "grant_type=refresh_token&refresh_token={}&client_id={}",
                rt.trim(),
                cid.trim()
            );
            if let Some(sec) = cfg
                .client_secret
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                form_body.push_str("&client_secret=");
                form_body.push_str(sec.trim());
            }
            let base = cfg.base_url.trim_end_matches('/');
            let resp = client
                .post(format!("{base}/security/oauth/token"))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form_body)
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            if !resp.status().is_success() {
                return Err(IntegrationError::AuthFailed(format!(
                    "Home Connect token refresh returned HTTP {}",
                    resp.status()
                )));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
            if let Some(tok) = body.get("access_token").and_then(Value::as_str) {
                return Ok(Some(tok.to_string()));
            }
        }
        Ok(None)
    }

    async fn resolve_bearer(
        client: &reqwest::Client,
        cfg: &BoschConfig,
    ) -> IntegrationResult<String> {
        if !cfg.access_token.trim().is_empty() {
            return Ok(cfg.access_token.trim().to_string());
        }
        if let Some(tok) = Self::refresh_bearer(client, cfg).await? {
            return Ok(tok);
        }
        Err(IntegrationError::AuthFailed(
            "missing valid Home Connect OAuth access_token".into(),
        ))
    }
}

#[async_trait]
impl IntegrationProvider for BoschHomeConnectProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "bosch_home_connect".into(),
            display_name: "Bosch / Thermador Home Connect".into(),
            description: "Official Home Connect API integration for Bosch & Thermador dishwashers, ovens, cooktops, and laundry with real-time SSE cycle progress, remaining time, and door state.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["access_token"],
                "properties": {
                    "access_token": {"type": "string", "format": "password", "title": "OAuth2 Access Token"},
                    "refresh_token": {"type": "string", "format": "password", "title": "OAuth2 Refresh Token (optional)"},
                    "client_id": {"type": "string", "title": "Home Connect Client ID (optional)"},
                    "client_secret": {"type": "string", "format": "password", "title": "Home Connect Client Secret (optional)"},
                    "base_url": {"type": "string", "default": "https://api.home-connect.com", "title": "API Base URL"}
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::ApplianceControl,
                CapabilityKind::ContactSensing,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec!["appliance.control".into()],
            ui_schema: json!({
                "category": "appliance",
                "submit_label": "Connect Home Connect",
                "supports_test_connection": true,
                "fields": [
                    { "key": "access_token", "label": "OAuth2 Access Token", "type": "password", "required": true },
                    { "key": "refresh_token", "label": "OAuth2 Refresh Token", "type": "password" },
                    { "key": "client_id", "label": "Client ID", "type": "text" },
                    { "key": "client_secret", "label": "Client Secret", "type": "password" },
                    { "key": "base_url", "label": "API Base URL", "type": "url", "default": "https://api.home-connect.com" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "bosch_home_connect_form".into(),
                title: "Connect Bosch / Thermador Home Connect".into(),
                description: "Enter your Home Connect Developer OAuth2 token to stream cycle status, door state, and remote start/pause.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["access_token"],
                    "properties": {
                        "access_token": { "type": "string", "format": "password" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Home Connect" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Dishwasher / Oven / Laundry cycle progress (%) and time remaining".into(),
                "Door open/closed sensor state".into(),
                "Real-time Home Connect Server-Sent Events (/api/homeappliances/events)".into(),
                "Remote Stop / Pause / Power control (when Remote Control enabled on appliance)".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec![
                "Requires a free Home Connect Developer account (developer.home-connect.com) OAuth2 token.".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Home Connect enforces cloud API access; Sentinel streams real-time SSE events with automatic reconnect.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "api.home-connect.com".into(),
                purpose: "Home Connect REST API and SSE event stream".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: BoschConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.access_token.trim().is_empty()
            && cfg
                .refresh_token
                .as_deref()
                .is_none_or(|s| s.trim().is_empty())
        {
            return Err(IntegrationError::InvalidConfig(
                "provide a Home Connect OAuth2 access_token (or refresh_token + client_id)".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: BoschConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let mut token = Self::resolve_bearer(&client, &cfg).await?;
        let base = cfg.base_url.trim_end_matches('/');

        let mut resp = client
            .get(format!("{base}/api/homeappliances"))
            .bearer_auth(&token)
            .header("Accept", "application/vnd.bsh.sdk.v1+json")
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        if resp.status().as_u16() == 401
            && let Some(refreshed) = Self::refresh_bearer(&client, &cfg).await?
        {
            token = refreshed;
            resp = client
                .get(format!("{base}/api/homeappliances"))
                .bearer_auth(&token)
                .header("Accept", "application/vnd.bsh.sdk.v1+json")
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        }
        if resp.status().as_u16() == 401 {
            return Err(IntegrationError::AuthFailed(
                "Home Connect access token expired or invalid".into(),
            ));
        }
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Home Connect returned HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;

        let mut out = Vec::new();
        if let Some(items) = body
            .pointer("/data/homeappliances")
            .and_then(Value::as_array)
        {
            for item in items {
                let Some(ha_id) = item.get("haId").and_then(Value::as_str) else {
                    continue;
                };
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Bosch Appliance")
                    .to_string();
                let brand = item
                    .get("brand")
                    .and_then(Value::as_str)
                    .unwrap_or("Bosch")
                    .to_string();
                let app_type = item
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("Appliance")
                    .to_string();
                let model = item.get("vib").and_then(Value::as_str).map(str::to_string);
                let connected = item
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

                let mut state = serde_json::Map::new();
                state.insert("appliance_type".into(), json!(app_type));
                state.insert("connected".into(), json!(connected));
                state.insert(
                    "operation_state".into(),
                    json!(if connected { "ready" } else { "offline" }),
                );

                // Fetch status & active program if connected
                if connected {
                    if let Ok(st_resp) = client
                        .get(format!("{base}/api/homeappliances/{ha_id}/status"))
                        .bearer_auth(&token)
                        .header("Accept", "application/vnd.bsh.sdk.v1+json")
                        .send()
                        .await
                        && st_resp.status().is_success()
                        && let Ok(st_json) = st_resp.json::<Value>().await
                        && let Some(arr) = st_json.pointer("/data/status").and_then(Value::as_array)
                    {
                        for entry in arr {
                            let key = entry.get("key").and_then(Value::as_str).unwrap_or("");
                            let val = entry.get("value");
                            match key {
                                "BSH.Common.Status.OperationState" => {
                                    if let Some(s) = val.and_then(Value::as_str) {
                                        state.insert(
                                            "operation_state".into(),
                                            json!(short_hc_label(s).to_ascii_lowercase()),
                                        );
                                    }
                                }
                                "BSH.Common.Status.DoorState" => {
                                    if let Some(s) = val.and_then(Value::as_str) {
                                        let label = short_hc_label(s).to_ascii_lowercase();
                                        state.insert("door_open".into(), json!(label == "open"));
                                        state.insert("door_state".into(), json!(label));
                                    }
                                }
                                "BSH.Common.Status.RemoteControlActive" => {
                                    if let Some(b) = val.and_then(Value::as_bool) {
                                        state.insert("remote_control_active".into(), json!(b));
                                    }
                                }
                                _ => {}
                            }
                        }
                    }

                    if let Ok(pg_resp) = client
                        .get(format!("{base}/api/homeappliances/{ha_id}/programs/active"))
                        .bearer_auth(&token)
                        .header("Accept", "application/vnd.bsh.sdk.v1+json")
                        .send()
                        .await
                        && pg_resp.status().is_success()
                        && let Ok(pg_json) = pg_resp.json::<Value>().await
                    {
                        if let Some(pkey) = pg_json.pointer("/data/key").and_then(Value::as_str) {
                            state.insert("program_name".into(), json!(short_hc_label(pkey)));
                        }
                        if let Some(opts) =
                            pg_json.pointer("/data/options").and_then(Value::as_array)
                        {
                            for opt in opts {
                                let key = opt.get("key").and_then(Value::as_str).unwrap_or("");
                                if key == "BSH.Common.Option.ProgramProgress"
                                    && let Some(v) = opt.get("value").and_then(Value::as_i64)
                                {
                                    state.insert("progress_pct".into(), json!(v));
                                } else if key == "BSH.Common.Option.RemainingProgramTime"
                                    && let Some(v) = opt.get("value").and_then(Value::as_i64)
                                {
                                    state.insert("remaining_seconds".into(), json!(v));
                                }
                            }
                        }
                    }
                }

                out.push(DiscoveredResource {
                    external_id: ha_id.to_string(),
                    name,
                    kind: ResourceKind::Appliance,
                    manufacturer: Some(brand),
                    model,
                    firmware_version: None,
                    health: if connected {
                        ResourceHealth::Healthy
                    } else {
                        ResourceHealth::Unreachable
                    },
                    default_apple_home_mode: AppleHomeMode::NotApplicable,
                    capabilities: vec![
                        Capability::new(CapabilityKind::ApplianceControl)
                            .with_commands(["appliance.control"]),
                        Capability::new(CapabilityKind::ContactSensing),
                        Capability::new(CapabilityKind::HealthReporting),
                    ],
                    state: Value::Object(state),
                    metadata: BTreeMap::from([("appliance_type".into(), json!(app_type))]),
                });
            }
        }

        Ok(out)
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: BoschConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = reqwest::Client::builder()
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let token = Self::resolve_bearer(&client, &cfg).await?;
        let base = cfg.base_url.trim_end_matches('/');

        let mut resp = client
            .get(format!("{base}/api/homeappliances/events"))
            .bearer_auth(&token)
            .header("Accept", "text/event-stream")
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        if resp.status().as_u16() == 401
            && let Some(refreshed) = Self::refresh_bearer(&client, &cfg).await?
        {
            resp = client
                .get(format!("{base}/api/homeappliances/events"))
                .bearer_auth(&refreshed)
                .header("Accept", "text/event-stream")
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        }
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Home Connect SSE returned HTTP {}",
                resp.status()
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf = String::new();
        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                chunk = stream.next() => {
                    let Some(res) = chunk else { break };
                    let bytes = res.map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
                    buf.push_str(&String::from_utf8_lossy(&bytes));
                    while let Some(pos) = buf.find("\n\n") {
                        let frame = buf[..pos].to_string();
                        buf.drain(..pos + 2);
                        let mut ha_id: Option<String> = None;
                        let mut data_str: Option<String> = None;
                        for line in frame.lines() {
                            if let Some(id) = line.strip_prefix("id:") {
                                ha_id = Some(id.trim().to_string());
                            } else if let Some(d) = line.strip_prefix("data:") {
                                data_str = Some(d.trim().to_string());
                            }
                        }
                        if let (Some(id), Some(ds)) = (ha_id, data_str)
                            && let Ok(val) = serde_json::from_str::<Value>(&ds)
                            && let Some(items) = val.get("items").and_then(Value::as_array)
                        {
                            let mut patch = serde_json::Map::new();
                            for item in items {
                                let key = item.get("key").and_then(Value::as_str).unwrap_or("");
                                match key {
                                    "BSH.Common.Status.OperationState" => {
                                        if let Some(s) = item.get("value").and_then(Value::as_str) {
                                            patch.insert("operation_state".into(), json!(short_hc_label(s).to_ascii_lowercase()));
                                        }
                                    }
                                    "BSH.Common.Option.ProgramProgress" => {
                                        if let Some(v) = item.get("value").and_then(Value::as_i64) {
                                            patch.insert("progress_pct".into(), json!(v));
                                        }
                                    }
                                    "BSH.Common.Option.RemainingProgramTime" => {
                                        if let Some(v) = item.get("value").and_then(Value::as_i64) {
                                            patch.insert("remaining_seconds".into(), json!(v));
                                        }
                                    }
                                    "BSH.Common.Status.DoorState" => {
                                        if let Some(s) = item.get("value").and_then(Value::as_str) {
                                            let l = short_hc_label(s).to_ascii_lowercase();
                                            patch.insert("door_open".into(), json!(l == "open"));
                                            patch.insert("door_state".into(), json!(l));
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            if !patch.is_empty() {
                                let _ = tx.send(ProviderEvent {
                                    external_resource_id: Some(id),
                                    event_type: "appliance.updated".into(),
                                    state_patch: Some(Value::Object(patch)),
                                    health: Some(ResourceHealth::Healthy),
                                    payload: val,
                                }).await;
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
        if command_name != "appliance.control" {
            return Err(IntegrationError::UnsupportedCommand(
                command_name.to_string(),
            ));
        }
        let action = input
            .get("action")
            .and_then(Value::as_str)
            .ok_or_else(|| IntegrationError::InvalidConfig("missing 'action'".into()))?;
        let cfg: BoschConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let token = Self::resolve_bearer(&client, &cfg).await?;
        let base = cfg.base_url.trim_end_matches('/');

        let resp = match action {
            "stop" => client
                .delete(format!(
                    "{base}/api/homeappliances/{external_resource_id}/programs/active"
                ))
                .bearer_auth(&token)
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?,
            "pause" => client
                .put(format!(
                    "{base}/api/homeappliances/{external_resource_id}/commands/BSH.Common.Command.PauseProgram"
                ))
                .bearer_auth(&token)
                .header("Content-Type", "application/vnd.bsh.sdk.v1+json")
                .json(&json!({"data": {"key": "BSH.Common.Command.PauseProgram", "value": true}}))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?,
            "start" => client
                .put(format!(
                    "{base}/api/homeappliances/{external_resource_id}/commands/BSH.Common.Command.ResumeProgram"
                ))
                .bearer_auth(&token)
                .header("Content-Type", "application/vnd.bsh.sdk.v1+json")
                .json(&json!({"data": {"key": "BSH.Common.Command.ResumeProgram", "value": true}}))
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?,
            "power_on" | "power_off" => {
                let pval = if action == "power_on" {
                    "BSH.Common.EnumType.PowerState.On"
                } else {
                    "BSH.Common.EnumType.PowerState.Off"
                };
                client
                    .put(format!(
                        "{base}/api/homeappliances/{external_resource_id}/settings/BSH.Common.Setting.PowerState"
                    ))
                    .bearer_auth(&token)
                    .header("Content-Type", "application/vnd.bsh.sdk.v1+json")
                    .json(&json!({"data": {"key": "BSH.Common.Setting.PowerState", "value": pval}}))
                    .send()
                    .await
                    .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?
            }
            other => return Err(IntegrationError::UnsupportedCommand(other.to_string())),
        };

        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Home Connect command '{action}' returned HTTP {}",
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
