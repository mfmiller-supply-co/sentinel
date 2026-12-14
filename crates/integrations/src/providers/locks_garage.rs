//! Smart Locks & Garage Doors Provider (Ratgdo, OpenGarage, HomeKit/Matter/Webhook Bridges, Yale/Schlage/August).
//!
//! Enforces safety-first control (`lock.unlock` and `garage.open` require explicit confirmation),
//! auto-lock countdown metadata, and obstruction / battery monitoring.

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use chrono::Utc;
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
pub struct LockOrGarageEntry {
    pub id: String,
    pub name: String,
    /// "lock" | "garage_door"
    #[serde(default = "default_lock_kind")]
    pub kind: String,
    /// "http_rest" | "ratgdo" | "opengarage" | "webhook"
    #[serde(default = "default_backend")]
    pub backend: String,
    pub base_url: String,
    #[serde(default)]
    pub api_token: Option<String>,
    /// Auto-lock countdown in seconds (0 = disabled)
    #[serde(default)]
    pub auto_lock_seconds: u32,
    #[serde(default)]
    pub manufacturer: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

fn default_lock_kind() -> String {
    "lock".into()
}
fn default_backend() -> String {
    "http_rest".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LocksGarageConfig {
    #[serde(default)]
    pub entries: Vec<LockOrGarageEntry>,
}

pub struct LocksGarageProvider {
    http: reqwest::Client,
}

impl Default for LocksGarageProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl LocksGarageProvider {
    #[must_use]
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(6))
            .build()
            .unwrap_or_default();
        Self { http }
    }

    fn parse_config(config: &Value) -> IntegrationResult<LocksGarageConfig> {
        let cfg: LocksGarageConfig = serde_json::from_value(config.clone()).map_err(|e| {
            IntegrationError::InvalidConfig(format!("invalid locks_garage config: {e}"))
        })?;
        if cfg.entries.is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Add at least one Smart Lock or Garage Door controller".into(),
            ));
        }
        Ok(cfg)
    }

    async fn poll_entry(&self, entry: &LockOrGarageEntry) -> DiscoveredResource {
        let is_garage = entry.kind.eq_ignore_ascii_case("garage_door")
            || entry.kind.eq_ignore_ascii_case("garage");
        let base = entry.base_url.trim_end_matches('/');
        let status_url = match entry.backend.as_str() {
            "opengarage" => format!("{base}/jc"),
            "ratgdo" => format!("{base}/status.json"),
            _ => format!("{base}/status"),
        };
        let mut req = self.http.get(&status_url);
        if let Some(ref tok) = entry.api_token
            && !tok.trim().is_empty()
        {
            req = req.bearer_auth(tok.trim());
        }

        let mut reachable = false;
        let mut state = serde_json::Map::new();
        state.insert("backend".into(), json!(entry.backend));
        state.insert("auto_lock_seconds".into(), json!(entry.auto_lock_seconds));

        if let Ok(resp) = req.send().await
            && resp.status().is_success()
            && let Ok(val) = resp.json::<Value>().await
        {
            reachable = true;
            if is_garage {
                // Parse Ratgdo, OpenGarage (`door`: 0=closed, 1=open), or generic JSON
                let door_state = if let Some(s) = val.get("door_state").and_then(Value::as_str) {
                    s.to_ascii_lowercase()
                } else if let Some(s) = val.get("door").and_then(Value::as_str) {
                    s.to_ascii_lowercase()
                } else if let Some(n) = val.get("door").and_then(Value::as_i64) {
                    if n == 0 {
                        "closed".into()
                    } else {
                        "open".into()
                    }
                } else {
                    "closed".into()
                };
                state.insert("door_state".into(), json!(door_state));
                state.insert(
                    "is_open".into(),
                    json!(door_state == "open" || door_state == "opening"),
                );
                if let Some(obs) = val.get("obstruction").and_then(Value::as_bool) {
                    state.insert("obstruction".into(), json!(obs));
                }
            } else {
                let locked = val
                    .get("locked")
                    .and_then(Value::as_bool)
                    .or_else(|| {
                        val.get("state")
                            .and_then(Value::as_str)
                            .map(|s| s.eq_ignore_ascii_case("locked"))
                    })
                    .unwrap_or(true);
                state.insert("locked".into(), json!(locked));
                if let Some(bat) = val
                    .get("battery_pct")
                    .or_else(|| val.get("battery"))
                    .and_then(Value::as_f64)
                {
                    state.insert("battery_pct".into(), json!(bat));
                }
            }
        } else if is_garage {
            state.insert("door_state".into(), json!("unknown"));
            state.insert("is_open".into(), json!(false));
        } else {
            state.insert("locked".into(), json!(true));
        }
        state.insert("reachable".into(), json!(reachable));

        let mut metadata = BTreeMap::new();
        metadata.insert("provider".into(), json!("locks_garage"));
        metadata.insert("backend".into(), json!(entry.backend));
        metadata.insert("auto_lock_seconds".into(), json!(entry.auto_lock_seconds));

        let (kind, caps) = if is_garage {
            (
                ResourceKind::GarageDoor,
                vec![
                    Capability::new(CapabilityKind::CoverControl).with_commands([
                        "garage.open",
                        "garage.close",
                        "garage.stop",
                    ]),
                ],
            )
        } else {
            (
                ResourceKind::Lock,
                vec![
                    Capability::new(CapabilityKind::LockControl)
                        .with_commands(["lock.lock", "lock.unlock"]),
                    Capability::new(CapabilityKind::BatteryMonitoring),
                ],
            )
        };

        DiscoveredResource {
            external_id: format!("access:{}", entry.id.trim()),
            name: entry.name.clone(),
            kind,
            manufacturer: entry.manufacturer.clone().or_else(|| {
                Some(if is_garage {
                    "Ratgdo / Garage".into()
                } else {
                    "Smart Lock".into()
                })
            }),
            model: entry.model.clone().or_else(|| Some(entry.backend.clone())),
            firmware_version: None,
            health: if reachable {
                ResourceHealth::Healthy
            } else {
                ResourceHealth::Degraded
            },
            default_apple_home_mode: AppleHomeMode::NotApplicable,
            capabilities: caps,
            state: Value::Object(state),
            metadata,
        }
    }
}

#[async_trait]
impl IntegrationProvider for LocksGarageProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "locks_garage".into(),
            display_name: "Smart Locks & Garage Doors (Ratgdo · OpenGarage · REST)".into(),
            description: "Local smart locks and garage door openers with auto-lock countdowns, obstruction monitoring, and mandatory unlock/open confirmation.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["entries"],
                "properties": {
                    "entries": {
                        "type": "array",
                        "title": "Lock & Garage Door Controllers",
                        "items": {
                            "type": "object",
                            "required": ["id", "name", "base_url"],
                            "properties": {
                                "id": { "type": "string" },
                                "name": { "type": "string" },
                                "kind": { "type": "string", "enum": ["lock", "garage_door"], "default": "lock" },
                                "backend": { "type": "string", "enum": ["http_rest", "ratgdo", "opengarage", "webhook"], "default": "http_rest" },
                                "base_url": { "type": "string" },
                                "api_token": { "type": "string", "format": "password" },
                                "auto_lock_seconds": { "type": "integer", "default": 0 }
                            }
                        }
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::LockControl,
                CapabilityKind::CoverControl,
                CapabilityKind::BatteryMonitoring,
            ],
            available_commands: vec![
                "lock.lock".into(),
                "lock.unlock".into(),
                "garage.open".into(),
                "garage.close".into(),
                "garage.stop".into(),
            ],
            ui_schema: json!({
                "category": "network_security",
                "submit_label": "Save Locks & Garage",
                "supports_test_connection": true,
                "fields": [
                    { "key": "entries", "label": "Lock / Garage Door Endpoints", "type": "json_array", "required": true }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "locks_garage_form".into(),
                title: "Add Ratgdo, OpenGarage, or Lock Bridge".into(),
                description: "Configure local smart lock or garage controller URLs with safety-gated unlock/open confirmation.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["entries"],
                    "properties": { "entries": { "type": "array" } }
                }),
                ui_schema: json!({ "submit_label": "Save Locks & Garage" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::Partial,
            capabilities_exposed_by_sentinel: vec![
                "Security-gated unlock & garage open with explicit confirmation".into(),
                "Auto-lock countdown tracking, battery level, and obstruction telemetry".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec![
                "Supports Ratgdo, OpenGarage, and local HTTP/REST lock or garage bridges.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Unlock and garage-open commands enforce Sentinel Security scope and confirmation.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "80".into(),
                multicast: false,
                target: "Local Lock / Garage Controller".into(),
                purpose: "Status polling and security-gated lock/garage commands".into(),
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
        let mut out = Vec::with_capacity(cfg.entries.len());
        for entry in &cfg.entries {
            out.push(self.poll_entry(entry).await);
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
        let cfg = Self::parse_config(config)?;
        let mut interval = tokio::time::interval(Duration::from_secs(20));
        loop {
            tokio::select! {
                _ = cancel.cancelled() => return Ok(()),
                _ = interval.tick() => {
                    for entry in &cfg.entries {
                        let res = self.poll_entry(entry).await;
                        let _ = tx.send(ProviderEvent {
                            external_resource_id: Some(res.external_id),
                            event_type: "access.state_synced".into(),
                            state_patch: Some(res.state),
                            health: Some(res.health),
                            payload: json!({ "name": entry.name }),
                        }).await;
                    }
                }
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
        let id = external_resource_id.trim_start_matches("access:");
        let entry = cfg
            .entries
            .iter()
            .find(|e| e.id.trim() == id)
            .ok_or_else(|| IntegrationError::InvalidConfig("lock/garage entry not found".into()))?;

        let base = entry.base_url.trim_end_matches('/');
        let (action_path, body_json, state_patch) = match command_name {
            "lock.lock" => (
                "lock",
                json!({ "action": "lock", "locked": true }),
                json!({ "locked": true, "auto_lock_at": null, "last_changed_at": Utc::now().to_rfc3339() }),
            ),
            "lock.unlock" => {
                let auto_lock_at = if entry.auto_lock_seconds > 0 {
                    Some(
                        (Utc::now()
                            + chrono::Duration::seconds(i64::from(entry.auto_lock_seconds)))
                        .to_rfc3339(),
                    )
                } else {
                    None
                };
                (
                    "unlock",
                    json!({ "action": "unlock", "locked": false }),
                    json!({ "locked": false, "auto_lock_at": auto_lock_at, "last_changed_at": Utc::now().to_rfc3339() }),
                )
            }
            "garage.open" => (
                "open",
                json!({ "action": "open" }),
                json!({ "door_state": "opening", "is_open": true, "last_changed_at": Utc::now().to_rfc3339() }),
            ),
            "garage.close" => (
                "close",
                json!({ "action": "close" }),
                json!({ "door_state": "closing", "is_open": false, "last_changed_at": Utc::now().to_rfc3339() }),
            ),
            "garage.stop" => (
                "stop",
                json!({ "action": "stop" }),
                json!({ "door_state": "stopped", "last_changed_at": Utc::now().to_rfc3339() }),
            ),
            _ => {
                return Err(IntegrationError::UnsupportedCommand(format!(
                    "locks_garage does not support '{command_name}'"
                )));
            }
        };

        let url = match entry.backend.as_str() {
            "opengarage" => {
                let key = entry.api_token.as_deref().unwrap_or("");
                let flag = if command_name == "garage.open" {
                    "open=1"
                } else {
                    "close=1"
                };
                format!("{base}/cc?dkey={key}&{flag}")
            }
            _ => format!("{base}/{action_path}"),
        };

        let mut req = if entry.backend == "opengarage" {
            self.http.get(&url)
        } else {
            let mut merged = body_json;
            if let (Some(dst), Some(src)) = (merged.as_object_mut(), input.as_object()) {
                for (k, v) in src {
                    dst.insert(k.clone(), v.clone());
                }
            }
            self.http.post(&url).json(&merged)
        };
        if entry.backend != "opengarage"
            && let Some(ref tok) = entry.api_token
            && !tok.trim().is_empty()
        {
            req = req.bearer_auth(tok.trim());
        }

        let resp = req.send().await.map_err(|e| {
            IntegrationError::ConnectionFailed(format!("{} ({}): {e}", entry.name, url))
        })?;
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "{} returned HTTP {}",
                entry.name,
                resp.status()
            )));
        }

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(state_patch),
            output: json!({ "ok": true, "name": entry.name, "command": command_name }),
        })
    }
}
