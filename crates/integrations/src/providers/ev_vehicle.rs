//! Connected EV / Vehicle Telemetry & Climate/Charging Provider (Tessie, Tesla Fleet, Custom REST).

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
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
pub struct EvVehicleConfig {
    /// "tessie" | "tesla_fleet" | "custom_rest"
    #[serde(default = "default_ev_backend")]
    pub backend: String,
    pub vin: String,
    pub name: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub api_token: String,
    #[serde(default = "default_off_peak_start")]
    pub off_peak_start_hhmm: String,
    #[serde(default = "default_off_peak_end")]
    pub off_peak_end_hhmm: String,
    #[serde(default = "default_charge_limit")]
    pub default_charge_limit_pct: u8,
}

fn default_ev_backend() -> String {
    "tessie".into()
}
fn default_off_peak_start() -> String {
    "23:00".into()
}
fn default_off_peak_end() -> String {
    "06:00".into()
}
fn default_charge_limit() -> u8 {
    80
}

pub struct EvVehicleProvider {
    http: reqwest::Client,
}

impl Default for EvVehicleProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl EvVehicleProvider {
    #[must_use]
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default();
        Self { http }
    }

    fn parse_config(config: &Value) -> IntegrationResult<EvVehicleConfig> {
        let cfg: EvVehicleConfig = serde_json::from_value(config.clone()).map_err(|e| {
            IntegrationError::InvalidConfig(format!("invalid ev_vehicle config: {e}"))
        })?;
        if cfg.vin.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Vehicle VIN / ID is required".into(),
            ));
        }
        if cfg.name.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Vehicle display name is required".into(),
            ));
        }
        Ok(cfg)
    }

    fn effective_base_url(cfg: &EvVehicleConfig) -> String {
        if !cfg.base_url.trim().is_empty() {
            return cfg.base_url.trim_end_matches('/').to_string();
        }
        match cfg.backend.as_str() {
            "tesla_fleet" => "https://fleet-api.prd.na.vn.cloud.tesla.com".into(),
            _ => "https://api.tessie.com".into(),
        }
    }

    async fn fetch_state(&self, cfg: &EvVehicleConfig) -> DiscoveredResource {
        let base = Self::effective_base_url(cfg);
        let vin = cfg.vin.trim();
        let url = match cfg.backend.as_str() {
            "tesla_fleet" => format!("{base}/api/1/vehicles/{vin}/vehicle_data"),
            "custom_rest" => format!("{base}/state"),
            _ => format!("{base}/{vin}/state?use_cache=true"),
        };

        let mut req = self.http.get(&url);
        if !cfg.api_token.trim().is_empty() {
            req = req.bearer_auth(cfg.api_token.trim());
        }

        let mut state = serde_json::Map::new();
        state.insert("backend".into(), json!(cfg.backend));
        state.insert(
            "vin_suffix".into(),
            json!(
                vin.chars()
                    .rev()
                    .take(6)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect::<String>()
            ),
        );
        state.insert("off_peak_start_hhmm".into(), json!(cfg.off_peak_start_hhmm));
        state.insert("off_peak_end_hhmm".into(), json!(cfg.off_peak_end_hhmm));
        state.insert(
            "charge_limit_pct".into(),
            json!(cfg.default_charge_limit_pct),
        );

        let mut reachable = false;
        if let Ok(resp) = req.send().await
            && resp.status().is_success()
            && let Ok(val) = resp.json::<Value>().await
        {
            reachable = true;
            let root = val.get("response").unwrap_or(&val);
            let charge = root.get("charge_state").unwrap_or(root);
            let climate = root.get("climate_state").unwrap_or(root);
            let veh = root.get("vehicle_state").unwrap_or(root);

            if let Some(soc) = charge
                .get("battery_level")
                .or_else(|| charge.get("usable_battery_level"))
                .and_then(Value::as_f64)
            {
                state.insert("battery_pct".into(), json!(soc));
            }
            if let Some(rng) = charge
                .get("battery_range")
                .or_else(|| charge.get("est_battery_range"))
                .and_then(Value::as_f64)
            {
                state.insert("range_miles".into(), json!(rng.round()));
            }
            if let Some(cs) = charge.get("charging_state").and_then(Value::as_str) {
                state.insert("charging_state".into(), json!(cs));
                state.insert(
                    "is_charging".into(),
                    json!(cs.eq_ignore_ascii_case("Charging")),
                );
                state.insert(
                    "plugged_in".into(),
                    json!(!cs.eq_ignore_ascii_case("Disconnected")),
                );
            }
            if let Some(lim) = charge.get("charge_limit_soc").and_then(Value::as_u64) {
                state.insert("charge_limit_pct".into(), json!(lim));
            }
            if let Some(kw) = charge.get("charger_power").and_then(Value::as_f64) {
                state.insert("charger_kw".into(), json!(kw));
            }
            if let Some(climate_on) = climate.get("is_climate_on").and_then(Value::as_bool) {
                state.insert("climate_on".into(), json!(climate_on));
            }
            if let Some(inside_c) = climate.get("inside_temp").and_then(Value::as_f64) {
                state.insert(
                    "inside_temp_f".into(),
                    json!((inside_c * 9.0 / 5.0 + 32.0).round()),
                );
            }
            if let Some(outside_c) = climate.get("outside_temp").and_then(Value::as_f64) {
                state.insert(
                    "outside_temp_f".into(),
                    json!((outside_c * 9.0 / 5.0 + 32.0).round()),
                );
            }
            if let Some(locked) = veh.get("locked").and_then(Value::as_bool) {
                state.insert("locked".into(), json!(locked));
            }
            if let Some(sentry) = veh.get("sentry_mode").and_then(Value::as_bool) {
                state.insert("sentry_mode".into(), json!(sentry));
            }
        }
        state.insert("reachable".into(), json!(reachable));

        let mut metadata = BTreeMap::new();
        metadata.insert("provider".into(), json!("ev_vehicle"));
        metadata.insert("backend".into(), json!(cfg.backend));

        DiscoveredResource {
            external_id: format!("ev:{vin}"),
            name: cfg.name.clone(),
            kind: ResourceKind::Vehicle,
            manufacturer: Some(if cfg.backend == "custom_rest" {
                "Connected EV".into()
            } else {
                "Tesla / Tessie".into()
            }),
            model: Some(cfg.backend.clone()),
            firmware_version: None,
            health: if reachable {
                ResourceHealth::Healthy
            } else {
                ResourceHealth::Degraded
            },
            default_apple_home_mode: AppleHomeMode::NotApplicable,
            capabilities: vec![
                Capability::new(CapabilityKind::VehicleControl).with_commands([
                    "vehicle.climate_start",
                    "vehicle.climate_stop",
                    "vehicle.charge_start",
                    "vehicle.charge_stop",
                    "vehicle.set_charge_limit",
                    "vehicle.lock",
                ]),
                Capability::new(CapabilityKind::BatteryMonitoring),
            ],
            state: Value::Object(state),
            metadata,
        }
    }
}

#[async_trait]
impl IntegrationProvider for EvVehicleProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "ev_vehicle".into(),
            display_name: "EV & Connected Vehicle (Tessie · Tesla Fleet · REST)".into(),
            description: "Monitor EV charge level, range, cabin temperature, and off-peak charging schedule, plus pre-condition climate and control charging via Sentinel AI or iPhone Action Button.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["vin", "name"],
                "properties": {
                    "backend": { "type": "string", "enum": ["tessie", "tesla_fleet", "custom_rest"], "default": "tessie" },
                    "vin": { "type": "string", "title": "VIN / Vehicle ID" },
                    "name": { "type": "string", "title": "Vehicle Name" },
                    "base_url": { "type": "string" },
                    "api_token": { "type": "string" },
                    "off_peak_start_hhmm": { "type": "string", "default": "23:00" },
                    "off_peak_end_hhmm": { "type": "string", "default": "06:00" },
                    "default_charge_limit_pct": { "type": "integer", "default": 80 }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::VehicleControl,
                CapabilityKind::BatteryMonitoring,
            ],
            available_commands: vec![
                "vehicle.climate_start".into(),
                "vehicle.climate_stop".into(),
                "vehicle.charge_start".into(),
                "vehicle.charge_stop".into(),
                "vehicle.set_charge_limit".into(),
                "vehicle.lock".into(),
            ],
            ui_schema: json!({
                "category": "appliance",
                "submit_label": "Connect Vehicle",
                "supports_test_connection": true,
                "fields": [
                    { "key": "backend", "label": "Telemetry Backend", "type": "select", "options": ["tessie", "tesla_fleet", "custom_rest"], "default": "tessie" },
                    { "key": "vin", "label": "VIN / Vehicle ID", "type": "text", "required": true },
                    { "key": "name", "label": "Vehicle Name", "type": "text", "required": true },
                    { "key": "api_token", "label": "API Token", "type": "password" },
                    { "key": "base_url", "label": "Custom REST Base URL", "type": "url" },
                    { "key": "default_charge_limit_pct", "label": "Default Charge Limit (%)", "type": "number", "default": 80 }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "ev_vehicle_form".into(),
                title: "Connect EV Telemetry".into(),
                description: "Link a Tessie, Tesla Fleet, or custom REST vehicle endpoint.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["vin", "name"],
                    "properties": {
                        "vin": { "type": "string" },
                        "name": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Vehicle" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Live battery SoC %, range (mi), charging kW & cabin temperature".into(),
                "One-tap cabin pre-conditioning, start/stop charging, charge limit & lock".into(),
            ],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec![
                "Connect using a Tessie API token, Tesla Fleet token, or self-hosted TeslaMate/custom REST bridge.".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Uses cached vehicle state by default to avoid waking a sleeping EV battery.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "api.tessie.com / Tesla Fleet / Local EV Bridge".into(),
                purpose: "EV telemetry sync, cabin pre-conditioning, and charging commands".into(),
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
        Ok(vec![self.fetch_state(&cfg).await])
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg = Self::parse_config(config)?;
        let mut interval = tokio::time::interval(Duration::from_secs(120));
        loop {
            tokio::select! {
                _ = cancel.cancelled() => return Ok(()),
                _ = interval.tick() => {
                    let res = self.fetch_state(&cfg).await;
                    let _ = tx.send(ProviderEvent {
                        external_resource_id: Some(res.external_id),
                        event_type: "vehicle.state_synced".into(),
                        state_patch: Some(res.state),
                        health: Some(res.health),
                        payload: json!({ "name": cfg.name }),
                    }).await;
                }
            }
        }
    }

    async fn execute_command(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        _external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let cfg = Self::parse_config(config)?;
        let base = Self::effective_base_url(&cfg);
        let vin = cfg.vin.trim();

        let (tessie_cmd, fleet_cmd, body, state_patch) = match command_name {
            "vehicle.climate_start" => (
                "start_climate",
                "auto_conditioning_start",
                json!({}),
                json!({ "climate_on": true }),
            ),
            "vehicle.climate_stop" => (
                "stop_climate",
                "auto_conditioning_stop",
                json!({}),
                json!({ "climate_on": false }),
            ),
            "vehicle.charge_start" => (
                "start_charging",
                "charge_start",
                json!({}),
                json!({ "is_charging": true, "charging_state": "Charging" }),
            ),
            "vehicle.charge_stop" => (
                "stop_charging",
                "charge_stop",
                json!({}),
                json!({ "is_charging": false, "charging_state": "Stopped" }),
            ),
            "vehicle.set_charge_limit" => {
                let pct = input
                    .get("percent")
                    .or_else(|| input.get("limit_pct"))
                    .and_then(Value::as_u64)
                    .unwrap_or(u64::from(cfg.default_charge_limit_pct))
                    .clamp(50, 100);
                (
                    "set_charge_limit",
                    "set_charge_limit",
                    json!({ "percent": pct }),
                    json!({ "charge_limit_pct": pct }),
                )
            }
            "vehicle.lock" => ("lock", "door_lock", json!({}), json!({ "locked": true })),
            _ => {
                return Err(IntegrationError::UnsupportedCommand(format!(
                    "ev_vehicle does not support '{command_name}'"
                )));
            }
        };

        let url = match cfg.backend.as_str() {
            "tesla_fleet" => format!("{base}/api/1/vehicles/{vin}/command/{fleet_cmd}"),
            "custom_rest" => format!("{base}/command/{tessie_cmd}"),
            _ => {
                if command_name == "vehicle.set_charge_limit" {
                    let pct = body.get("percent").and_then(Value::as_u64).unwrap_or(80);
                    format!("{base}/{vin}/command/{tessie_cmd}?percent={pct}")
                } else {
                    format!("{base}/{vin}/command/{tessie_cmd}")
                }
            }
        };

        let mut req = self.http.post(&url).json(&body);
        if !cfg.api_token.trim().is_empty() {
            req = req.bearer_auth(cfg.api_token.trim());
        }
        let resp = req
            .send()
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(format!("EV command failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "EV provider returned HTTP {}",
                resp.status()
            )));
        }

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(state_patch),
            output: json!({ "ok": true, "vehicle": cfg.name, "command": command_name }),
        })
    }
}
