//! First-class native Ecobee Smart Thermostat Premium provider.
//!
//! Primary mode: 100% local Apple HomeKit Controller (`HAP-IP`) directly over the LAN
//! — zero cloud dependency, zero vendor API key, instant local temperature/mode/humidity/air-quality
//! and remote SmartSensor readings.
//!
//! Optional mode: legacy Ecobee Cloud API if an existing OAuth `access_token` is provided.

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
use sentinel_homekit::{HapPairingCredentials, HapVerifiedSession, normalize_hap_uuid};

use crate::contract::{
    DiscoveredResource, IntegrationError, IntegrationProvider, IntegrationResult,
    ProviderCommandResult, ProviderEvent,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EcobeeConfig {
    /// Local HAP-IP pairing credentials (primary mode for Ecobee Smart Thermostat Premium).
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    controller_id: Option<String>,
    #[serde(default)]
    controller_private_key_hex: Option<String>,
    #[serde(default)]
    accessory_id: Option<String>,
    #[serde(default)]
    accessory_ltpk_hex: Option<String>,
    /// Optional legacy Ecobee Cloud OAuth token.
    #[serde(default)]
    access_token: Option<String>,
    /// Poll interval in seconds for local HAP state refresh (default 15s).
    #[serde(default = "default_poll_secs")]
    poll_interval_secs: u64,
}

fn default_poll_secs() -> u64 {
    15
}

impl EcobeeConfig {
    fn hap_creds(&self) -> Option<HapPairingCredentials> {
        Some(HapPairingCredentials {
            host: self.host.clone().filter(|s| !s.trim().is_empty())?,
            port: self.port.filter(|&p| p > 0)?,
            controller_id: self
                .controller_id
                .clone()
                .filter(|s| !s.trim().is_empty())?,
            controller_private_key_hex: self
                .controller_private_key_hex
                .clone()
                .filter(|s| !s.trim().is_empty())?,
            accessory_id: self.accessory_id.clone().filter(|s| !s.trim().is_empty())?,
            accessory_ltpk_hex: self
                .accessory_ltpk_hex
                .clone()
                .filter(|s| !s.trim().is_empty())?,
        })
    }
}

#[derive(Debug, Default, Clone)]
pub struct EcobeeProvider;

impl EcobeeProvider {
    #[must_use]
    pub fn new() -> Self {
        Self
    }
}

fn c_to_f(c: f64) -> f64 {
    ((c * 9.0 / 5.0 + 32.0) * 10.0).round() / 10.0
}

fn f_to_c(f: f64) -> f64 {
    (((f - 32.0) * 5.0 / 9.0) * 10.0).round() / 10.0
}

fn hap_hvac_state_str(code: i64) -> &'static str {
    match code {
        1 => "heating",
        2 => "cooling",
        _ => "idle",
    }
}

fn hap_target_mode_str(code: i64) -> &'static str {
    match code {
        1 => "heat",
        2 => "cool",
        3 => "auto",
        _ => "off",
    }
}

fn target_mode_to_hap(mode: &str) -> Option<i64> {
    match mode.trim().to_ascii_lowercase().as_str() {
        "off" => Some(0),
        "heat" => Some(1),
        "cool" => Some(2),
        "auto" => Some(3),
        _ => None,
    }
}

fn hap_air_quality_label(code: i64) -> &'static str {
    match code {
        1 => "excellent",
        2 => "good",
        3 => "fair",
        4 => "inferior",
        5 => "poor",
        _ => "unknown",
    }
}

fn hap_ecobee_comfort_str(code: i64) -> &'static str {
    match code {
        0 => "home",
        1 => "sleep",
        2 => "away",
        _ => "custom",
    }
}

fn ecobee_comfort_to_hap(mode: &str) -> Option<i64> {
    match mode.trim().to_ascii_lowercase().as_str() {
        "home" => Some(0),
        "sleep" => Some(1),
        "away" => Some(2),
        _ => None,
    }
}

fn inspect_ecobee_custom_chars(
    chars: &[Value],
    char_iids: &mut BTreeMap<String, Value>,
    state_map: &mut serde_json::Map<String, Value>,
) {
    for ch in chars {
        let ctype = ch
            .get("type")
            .and_then(Value::as_str)
            .map(normalize_hap_uuid)
            .unwrap_or_default()
            .to_ascii_uppercase();
        let desc = ch
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let iid = ch.get("iid").and_then(Value::as_u64).unwrap_or(0);
        if iid == 0 {
            continue;
        }
        if ctype == "1B529F45-0617-4A6D-94D0-94E770C15F74"
            || ctype == "B6000001-0000-1000-8000-0026BB765291"
            || desc == "current mode"
            || desc == "ecobee current mode"
        {
            char_iids.insert("ecobee_current_mode".into(), json!(iid));
            if let Some(code) = ch.get("value").and_then(Value::as_i64) {
                state_map.insert("ecobee_mode".into(), json!(hap_ecobee_comfort_str(code)));
            }
        } else if ctype == "33F32110-1699-4150-B4E5-9E4222841621"
            || ctype == "E08F4F4E-51E2-4F55-8222-B35A029A4574"
            || desc == "target mode"
            || desc == "ecobee target mode"
        {
            char_iids.insert("ecobee_target_mode".into(), json!(iid));
            state_map.insert("supports_native_comfort".into(), json!(true));
            if !state_map.contains_key("ecobee_mode")
                && let Some(code) = ch.get("value").and_then(Value::as_i64)
            {
                state_map.insert("ecobee_mode".into(), json!(hap_ecobee_comfort_str(code)));
            }
        } else if ctype == "8E42B917-9F11-4090-90D2-286E406F976E"
            || desc.contains("clear hold")
            || desc.contains("resume schedule")
        {
            char_iids.insert("ecobee_clear_hold".into(), json!(iid));
            state_map.insert("supports_resume_schedule".into(), json!(true));
        } else if desc.contains("hold status") || desc == "hold" {
            char_iids.insert("ecobee_hold_status".into(), json!(iid));
            if let Some(v) = ch.get("value") {
                let active = v
                    .as_bool()
                    .or_else(|| v.as_i64().map(|n| n != 0))
                    .or_else(|| {
                        v.as_str().map(|s| {
                            let l = s.trim().to_ascii_lowercase();
                            !l.is_empty() && l != "none" && l != "false" && l != "0"
                        })
                    })
                    .unwrap_or(false);
                state_map.insert("hold_active".into(), json!(active));
            }
        }
    }
}

/// Parses a HAP `/accessories` JSON payload into Sentinel `DiscoveredResource` entries
/// (Thermostat + built-in Air Quality + remote SmartSensors).
pub fn parse_hap_accessories_to_resources(accessories_json: &Value) -> Vec<DiscoveredResource> {
    let Some(accessories) = accessories_json
        .get("accessories")
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    let mut out = Vec::new();

    for acc in accessories {
        let aid = acc.get("aid").and_then(Value::as_u64).unwrap_or(1);
        let Some(services) = acc.get("services").and_then(Value::as_array) else {
            continue;
        };

        let mut acc_name = format!("Ecobee Accessory {aid}");
        let mut manufacturer: Option<String> = Some("ecobee".into());
        let mut model: Option<String> = None;
        let mut firmware: Option<String> = None;
        let mut serial: Option<String> = None;

        // First pass: AccessoryInformation (3E)
        for svc in services {
            let stype = svc
                .get("type")
                .and_then(Value::as_str)
                .map(normalize_hap_uuid)
                .unwrap_or_default();
            if stype == "3E"
                && let Some(chars) = svc.get("characteristics").and_then(Value::as_array)
            {
                for ch in chars {
                    let ctype = ch
                        .get("type")
                        .and_then(Value::as_str)
                        .map(normalize_hap_uuid)
                        .unwrap_or_default();
                    let val_s = ch.get("value").and_then(Value::as_str).map(str::to_string);
                    match ctype.as_str() {
                        "23" => {
                            if let Some(n) = val_s.filter(|s| !s.trim().is_empty()) {
                                acc_name = n;
                            }
                        }
                        "20" => manufacturer = val_s,
                        "21" => model = val_s,
                        "30" => serial = val_s,
                        "52" => firmware = val_s,
                        _ => {}
                    }
                }
            }
        }

        // Second pass: collect Thermostat (4A), AirQuality (8D), Occupancy (86), TemperatureSensor (8A), HumiditySensor (82)
        let mut has_thermostat = false;
        let mut char_iids: BTreeMap<String, Value> = BTreeMap::new();
        let mut state_map = serde_json::Map::new();
        let mut capabilities = Vec::new();

        for svc in services {
            let stype = svc
                .get("type")
                .and_then(Value::as_str)
                .map(normalize_hap_uuid)
                .unwrap_or_default();
            let Some(chars) = svc.get("characteristics").and_then(Value::as_array) else {
                continue;
            };

            match stype.as_str() {
                "4A" => {
                    has_thermostat = true;
                    for ch in chars {
                        let ctype = ch
                            .get("type")
                            .and_then(Value::as_str)
                            .map(normalize_hap_uuid)
                            .unwrap_or_default();
                        let iid = ch.get("iid").and_then(Value::as_u64).unwrap_or(0);
                        let val = ch.get("value");
                        match ctype.as_str() {
                            "F" => {
                                char_iids.insert("current_hvac_state".into(), json!(iid));
                                if let Some(v) = val.and_then(Value::as_i64) {
                                    state_map
                                        .insert("hvac_state".into(), json!(hap_hvac_state_str(v)));
                                }
                            }
                            "33" => {
                                char_iids.insert("target_mode".into(), json!(iid));
                                if let Some(v) = val.and_then(Value::as_i64) {
                                    state_map.insert("mode".into(), json!(hap_target_mode_str(v)));
                                }
                            }
                            "11" => {
                                char_iids.insert("current_temp".into(), json!(iid));
                                if let Some(c) = val.and_then(Value::as_f64) {
                                    state_map.insert("current_temp_c".into(), json!(c));
                                    state_map.insert("current_temp_f".into(), json!(c_to_f(c)));
                                }
                            }
                            "35" => {
                                char_iids.insert("target_temp".into(), json!(iid));
                                if let Some(c) = val.and_then(Value::as_f64) {
                                    state_map.insert("target_temp_c".into(), json!(c));
                                    state_map.insert("target_temp_f".into(), json!(c_to_f(c)));
                                }
                            }
                            "12" => {
                                char_iids.insert("heat_setpoint".into(), json!(iid));
                                if let Some(c) = val.and_then(Value::as_f64) {
                                    state_map.insert("heat_setpoint_c".into(), json!(c));
                                    state_map.insert("heat_setpoint_f".into(), json!(c_to_f(c)));
                                }
                            }
                            "D" => {
                                char_iids.insert("cool_setpoint".into(), json!(iid));
                                if let Some(c) = val.and_then(Value::as_f64) {
                                    state_map.insert("cool_setpoint_c".into(), json!(c));
                                    state_map.insert("cool_setpoint_f".into(), json!(c_to_f(c)));
                                }
                            }
                            "10" => {
                                char_iids.insert("humidity".into(), json!(iid));
                                if let Some(h) = val.and_then(Value::as_f64) {
                                    state_map.insert("humidity_pct".into(), json!(h.round()));
                                }
                            }
                            _ => {}
                        }
                    }
                    inspect_ecobee_custom_chars(chars, &mut char_iids, &mut state_map);
                }
                "8D" => {
                    // Air Quality Sensor (Ecobee Premium built-in!)
                    for ch in chars {
                        let ctype = ch
                            .get("type")
                            .and_then(Value::as_str)
                            .map(normalize_hap_uuid)
                            .unwrap_or_default();
                        let iid = ch.get("iid").and_then(Value::as_u64).unwrap_or(0);
                        match ctype.as_str() {
                            "95" => {
                                char_iids.insert("air_quality".into(), json!(iid));
                                if let Some(code) = ch.get("value").and_then(Value::as_i64) {
                                    state_map.insert("air_quality_level".into(), json!(code));
                                    state_map.insert(
                                        "air_quality".into(),
                                        json!(hap_air_quality_label(code)),
                                    );
                                }
                            }
                            "C8" => {
                                if let Some(voc) = ch.get("value").and_then(Value::as_f64) {
                                    state_map.insert("voc_ug_m3".into(), json!(voc));
                                }
                            }
                            "93" => {
                                if let Some(co2) = ch.get("value").and_then(Value::as_f64) {
                                    state_map.insert("co2_ppm".into(), json!(co2));
                                }
                            }
                            _ => {}
                        }
                    }
                }
                "86" => {
                    // Occupancy Sensor (built-in radar on Ecobee Premium or remote SmartSensor)
                    for ch in chars {
                        let ctype = ch
                            .get("type")
                            .and_then(Value::as_str)
                            .map(normalize_hap_uuid)
                            .unwrap_or_default();
                        if ctype == "71" {
                            let iid = ch.get("iid").and_then(Value::as_u64).unwrap_or(0);
                            char_iids.insert("occupancy".into(), json!(iid));
                            let occ = ch
                                .get("value")
                                .and_then(|v| v.as_i64().map(|n| n != 0).or_else(|| v.as_bool()))
                                .unwrap_or(false);
                            state_map.insert("occupied".into(), json!(occ));
                        }
                    }
                }
                "8A" if !has_thermostat => {
                    for ch in chars {
                        let ctype = ch
                            .get("type")
                            .and_then(Value::as_str)
                            .map(normalize_hap_uuid)
                            .unwrap_or_default();
                        if ctype == "11" {
                            let iid = ch.get("iid").and_then(Value::as_u64).unwrap_or(0);
                            char_iids.insert("current_temp".into(), json!(iid));
                            if let Some(c) = ch.get("value").and_then(Value::as_f64) {
                                state_map.insert("current_temp_c".into(), json!(c));
                                state_map.insert("current_temp_f".into(), json!(c_to_f(c)));
                            }
                        }
                    }
                }
                "82" => {
                    for ch in chars {
                        let ctype = ch
                            .get("type")
                            .and_then(Value::as_str)
                            .map(normalize_hap_uuid)
                            .unwrap_or_default();
                        if ctype == "10" {
                            let iid = ch.get("iid").and_then(Value::as_u64).unwrap_or(0);
                            char_iids.insert("humidity".into(), json!(iid));
                            if let Some(h) = ch.get("value").and_then(Value::as_f64) {
                                state_map.insert("humidity_pct".into(), json!(h.round()));
                            }
                        }
                    }
                }
                _ => {
                    inspect_ecobee_custom_chars(chars, &mut char_iids, &mut state_map);
                }
            }
        }

        if !has_thermostat && state_map.is_empty() {
            continue;
        }

        let kind = if has_thermostat {
            capabilities.push(
                Capability::new(CapabilityKind::ClimateControl)
                    .with_commands([
                        "climate.set_mode",
                        "climate.set_target_temperature",
                        "climate.set_comfort_mode",
                        "climate.resume_schedule",
                    ])
                    .with_events(["climate.updated"]),
            );
            capabilities.push(Capability::new(CapabilityKind::TemperatureSensing));
            capabilities.push(
                Capability::new(CapabilityKind::ClimateSchedule)
                    .with_commands(["climate.set_comfort_mode", "climate.resume_schedule"]),
            );
            if state_map.contains_key("humidity_pct") {
                capabilities.push(Capability::new(CapabilityKind::HumiditySensing));
            }
            if state_map.contains_key("air_quality") {
                capabilities.push(Capability::new(CapabilityKind::AirQualitySensing));
            }
            if state_map.contains_key("occupied") {
                capabilities.push(Capability::new(CapabilityKind::OccupancySensing));
            }
            ResourceKind::Thermostat
        } else {
            if state_map.contains_key("current_temp_f") {
                capabilities.push(Capability::new(CapabilityKind::TemperatureSensing));
                capabilities.push(
                    Capability::new(CapabilityKind::ClimateSchedule)
                        .with_commands(["climate.set_comfort_mode", "climate.resume_schedule"]),
                );
            }
            if state_map.contains_key("occupied") {
                capabilities.push(Capability::new(CapabilityKind::OccupancySensing));
            }
            if state_map.contains_key("humidity_pct") {
                capabilities.push(Capability::new(CapabilityKind::HumiditySensing));
            }
            ResourceKind::Sensor
        };

        let mut metadata = BTreeMap::new();
        metadata.insert("hap_aid".into(), json!(aid));
        metadata.insert(
            "hap_chars".into(),
            Value::Object(char_iids.into_iter().collect()),
        );
        if let Some(s) = serial {
            metadata.insert("serial".into(), json!(s));
        }

        out.push(DiscoveredResource {
            external_id: format!("hap-aid-{aid}"),
            name: acc_name,
            kind,
            manufacturer,
            model,
            firmware_version: firmware,
            health: ResourceHealth::Healthy,
            default_apple_home_mode: AppleHomeMode::NativeDirect,
            capabilities,
            state: Value::Object(state_map),
            metadata,
        });
    }

    out
}

#[async_trait]
impl IntegrationProvider for EcobeeProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "ecobee".into(),
            display_name: "Ecobee Smart Thermostat (Local HAP)".into(),
            description: "100% local native controller for Ecobee Smart Thermostat Premium and remote SmartSensors via HomeKit Accessory Protocol (HAP-IP) — no cloud or vendor API key required.".into(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "host": {"type": "string", "title": "Thermostat IP / Hostname"},
                    "port": {"type": "integer", "title": "HAP Port", "default": 3689},
                    "controller_id": {"type": "string", "title": "HAP Controller ID (auto-filled by Pair)"},
                    "controller_private_key_hex": {"type": "string", "format": "password", "title": "HAP Controller Private Key (auto-filled by Pair)"},
                    "accessory_id": {"type": "string", "title": "Accessory ID (auto-filled by Pair)"},
                    "accessory_ltpk_hex": {"type": "string", "title": "Accessory Public Key (auto-filled by Pair)"},
                    "poll_interval_secs": {"type": "integer", "default": 15, "title": "Poll Interval (seconds)"}
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::ClimateControl,
                CapabilityKind::ClimateSchedule,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HumiditySensing,
                CapabilityKind::AirQualitySensing,
                CapabilityKind::OccupancySensing,
            ],
            available_commands: vec![
                "climate.set_mode".into(),
                "climate.set_target_temperature".into(),
                "climate.set_comfort_mode".into(),
                "climate.resume_schedule".into(),
            ],
            ui_schema: json!({
                "category": "climate",
                "submit_label": "Save Ecobee Config",
                "supports_test_connection": true,
                "fields": [
                    { "key": "host", "label": "Thermostat IP / Hostname", "type": "text" },
                    { "key": "port", "label": "HAP Port", "type": "number", "default": 3689 },
                    { "key": "poll_interval_secs", "label": "Poll Interval (seconds)", "type": "number", "default": 15 }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "ecobee_hap_pair".into(),
                title: "Pair Locally via 8-Digit HomeKit Code".into(),
                description: "Reveal the 8-digit HomeKit setup code on your Ecobee thermostat screen and pair directly over local HAP-IP.".into(),
                flow_type: "hap_pin".into(),
                endpoint: Some("/api/v1/integrations/hap/pair".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["host", "port", "pin"],
                    "properties": {
                        "host": { "type": "string" },
                        "port": { "type": "integer", "default": 3689 },
                        "pin": { "type": "string" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Pair Ecobee" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::Full,
            capabilities_exposed_by_sentinel: vec![
                "Current & target temperature (°F/°C)".into(),
                "Heat / Cool / Auto / Off mode control".into(),
                "Relative humidity & indoor Air Quality (VOC/CO2)".into(),
                "Built-in radar & remote SmartSensor occupancy".into(),
                "Live HVAC observations synced to House Registry".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Direct HomeKit accessory (optional re-bridging supported)".into(),
            ],
            vendor_app_dependencies: vec![
                "None for daily operation (100% local LAN). Use Ecobee screen once to reveal the 8-digit HomeKit pairing code.".into(),
            ],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Runs 100% locally over encrypted HAP-IP (ChaCha20-Poly1305) — works even with internet disconnected.".into(),
                "Supports Ecobee Smart Thermostat Premium, Enhanced, SmartThermostat with Voice Control, and Ecobee3/4.".into(),
            ],
            network_requirements: vec![
                NetworkRequirement {
                    direction: "inbound".into(),
                    protocol: "UDP".into(),
                    port: "5353".into(),
                    multicast: true,
                    target: "LAN (_hap._tcp.local.)".into(),
                    purpose: "Automatic mDNS discovery of Ecobee thermostats".into(),
                },
                NetworkRequirement {
                    direction: "outbound".into(),
                    protocol: "TCP".into(),
                    port: "dynamic (mDNS advertised)".into(),
                    multicast: false,
                    target: "Ecobee Thermostat LAN IP".into(),
                    purpose: "Encrypted local HAP-IP control and telemetry".into(),
                },
            ],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: EcobeeConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.hap_creds().is_none()
            && cfg
                .access_token
                .as_deref()
                .is_none_or(|t| t.trim().is_empty())
        {
            return Err(IntegrationError::InvalidConfig(
                "Pair your Ecobee via the 8-digit HomeKit code (recommended) or provide a legacy Ecobee access_token".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: EcobeeConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;

        if let Some(creds) = cfg.hap_creds() {
            let mut session = HapVerifiedSession::connect(&creds)
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            let accs = session
                .get_accessories()
                .await
                .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
            let resources = parse_hap_accessories_to_resources(&accs);
            return Ok(resources);
        }

        // Optional legacy Ecobee Cloud fallback
        if let Some(token) = cfg.access_token.as_deref() {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(12))
                .build()
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            let url = r#"https://api.ecobee.com/1/thermostat?format=json&body={"selection":{"selectionType":"registered","selectionMatch":"","includeRuntime":true,"includeSettings":true,"includeSensors":true}}"#;
            let resp = client
                .get(url)
                .bearer_auth(token)
                .send()
                .await
                .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
            if !resp.status().is_success() {
                return Err(IntegrationError::AuthFailed(format!(
                    "Ecobee Cloud returned HTTP {}",
                    resp.status()
                )));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
            let mut resources = Vec::new();
            if let Some(list) = body.get("thermostatList").and_then(Value::as_array) {
                for t in list {
                    let id = t
                        .get("identifier")
                        .and_then(Value::as_str)
                        .unwrap_or("ecobee");
                    let name = t
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Ecobee Thermostat");
                    let cur_f = t
                        .pointer("/runtime/actualTemperature")
                        .and_then(Value::as_f64)
                        .map(|v| (v / 10.0 * 10.0).round() / 10.0);
                    let heat_f = t
                        .pointer("/runtime/desiredHeat")
                        .and_then(Value::as_f64)
                        .map(|v| v / 10.0);
                    let cool_f = t
                        .pointer("/runtime/desiredCool")
                        .and_then(Value::as_f64)
                        .map(|v| v / 10.0);
                    let hum = t.pointer("/runtime/actualHumidity").and_then(Value::as_f64);
                    let mode = t
                        .pointer("/settings/hvacMode")
                        .and_then(Value::as_str)
                        .unwrap_or("auto");
                    let target_f = match mode {
                        "cool" => cool_f,
                        _ => heat_f,
                    };
                    resources.push(DiscoveredResource {
                        external_id: format!("cloud-{id}"),
                        name: name.to_string(),
                        kind: ResourceKind::Thermostat,
                        manufacturer: Some("ecobee".into()),
                        model: t
                            .get("modelNumber")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        firmware_version: t
                            .pointer("/version/thermostatFirmwareVersion")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        health: ResourceHealth::Healthy,
                        default_apple_home_mode: AppleHomeMode::NativeDirect,
                        capabilities: vec![
                            Capability::new(CapabilityKind::ClimateControl).with_commands([
                                "climate.set_mode",
                                "climate.set_target_temperature",
                            ]),
                            Capability::new(CapabilityKind::TemperatureSensing),
                            Capability::new(CapabilityKind::ClimateSchedule),
                            Capability::new(CapabilityKind::HumiditySensing),
                        ],
                        state: json!({
                            "mode": mode,
                            "hvac_state": "idle",
                            "current_temp_f": cur_f,
                            "target_temp_f": target_f,
                            "heat_setpoint_f": heat_f,
                            "cool_setpoint_f": cool_f,
                            "humidity_pct": hum,
                        }),
                        metadata: BTreeMap::new(),
                    });
                }
            }
            return Ok(resources);
        }

        Err(IntegrationError::InvalidConfig(
            "no Ecobee credentials configured".into(),
        ))
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: EcobeeConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let poll_secs = cfg.poll_interval_secs.clamp(5, 300);
        let mut tick = tokio::time::interval(Duration::from_secs(poll_secs));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        tick.tick().await;

        let mut last_states: BTreeMap<String, Value> = BTreeMap::new();

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tick.tick() => {
                    let discovered = self.discover_and_sync(instance_id, config).await?;
                    for res in discovered {
                        let changed = last_states.get(&res.external_id) != Some(&res.state);
                        if changed {
                            last_states.insert(res.external_id.clone(), res.state.clone());
                            let _ = tx.send(ProviderEvent {
                                external_resource_id: Some(res.external_id),
                                event_type: "climate.updated".into(),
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
        let cfg: EcobeeConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;

        let Some(creds) = cfg.hap_creds() else {
            return Err(IntegrationError::UnsupportedCommand(
                "Local HAP pairing is required to control Ecobee commands".into(),
            ));
        };

        let mut session = HapVerifiedSession::connect(&creds)
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        let accs = session
            .get_accessories()
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;
        let parsed = parse_hap_accessories_to_resources(&accs);
        let target = parsed
            .iter()
            .find(|r| r.external_id == external_resource_id)
            .ok_or_else(|| {
                IntegrationError::Upstream(format!(
                    "Ecobee accessory '{external_resource_id}' not found on HAP device"
                ))
            })?;

        let aid = target
            .metadata
            .get("hap_aid")
            .and_then(Value::as_u64)
            .unwrap_or(1);
        let chars_meta = target.metadata.get("hap_chars").and_then(Value::as_object);

        let mut writes = Vec::new();
        let mut patch = serde_json::Map::new();

        match command_name {
            "climate.set_mode" => {
                let mode_str = input
                    .get("mode")
                    .and_then(Value::as_str)
                    .ok_or_else(|| IntegrationError::InvalidConfig("missing 'mode'".into()))?;
                let hap_val = target_mode_to_hap(mode_str).ok_or_else(|| {
                    IntegrationError::InvalidConfig(format!("invalid mode '{mode_str}'"))
                })?;
                let iid = chars_meta
                    .and_then(|m| m.get("target_mode"))
                    .and_then(Value::as_u64)
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "thermostat lacks target_mode characteristic".into(),
                        )
                    })?;
                writes.push(json!({"aid": aid, "iid": iid, "value": hap_val}));
                patch.insert("mode".into(), json!(hap_target_mode_str(hap_val)));
            }
            "climate.set_target_temperature" => {
                if let Some(mode_str) = input.get("mode").and_then(Value::as_str)
                    && let Some(hap_val) = target_mode_to_hap(mode_str)
                    && let Some(iid) = chars_meta
                        .and_then(|m| m.get("target_mode"))
                        .and_then(Value::as_u64)
                {
                    writes.push(json!({"aid": aid, "iid": iid, "value": hap_val}));
                    patch.insert("mode".into(), json!(hap_target_mode_str(hap_val)));
                }
                if let Some(f) = input.get("target_temp_f").and_then(Value::as_f64) {
                    let c = f_to_c(f).clamp(10.0, 35.0);
                    if let Some(iid) = chars_meta
                        .and_then(|m| m.get("target_temp"))
                        .and_then(Value::as_u64)
                    {
                        writes.push(json!({"aid": aid, "iid": iid, "value": c}));
                        patch.insert("target_temp_c".into(), json!(c));
                        patch.insert("target_temp_f".into(), json!(c_to_f(c)));
                    }
                } else if let Some(c) = input.get("target_temp_c").and_then(Value::as_f64) {
                    let c = c.clamp(10.0, 35.0);
                    if let Some(iid) = chars_meta
                        .and_then(|m| m.get("target_temp"))
                        .and_then(Value::as_u64)
                    {
                        writes.push(json!({"aid": aid, "iid": iid, "value": c}));
                        patch.insert("target_temp_c".into(), json!(c));
                        patch.insert("target_temp_f".into(), json!(c_to_f(c)));
                    }
                }
                if let Some(hf) = input.get("heat_setpoint_f").and_then(Value::as_f64)
                    && let Some(iid) = chars_meta
                        .and_then(|m| m.get("heat_setpoint"))
                        .and_then(Value::as_u64)
                {
                    let c = f_to_c(hf).clamp(10.0, 32.0);
                    writes.push(json!({"aid": aid, "iid": iid, "value": c}));
                    patch.insert("heat_setpoint_c".into(), json!(c));
                    patch.insert("heat_setpoint_f".into(), json!(c_to_f(c)));
                }
                if let Some(cf) = input.get("cool_setpoint_f").and_then(Value::as_f64)
                    && let Some(iid) = chars_meta
                        .and_then(|m| m.get("cool_setpoint"))
                        .and_then(Value::as_u64)
                {
                    let c = f_to_c(cf).clamp(12.0, 35.0);
                    writes.push(json!({"aid": aid, "iid": iid, "value": c}));
                    patch.insert("cool_setpoint_c".into(), json!(c));
                    patch.insert("cool_setpoint_f".into(), json!(c_to_f(c)));
                }
                if writes.is_empty() {
                    return Err(IntegrationError::InvalidConfig(
                        "provide target_temp_f, target_temp_c, heat_setpoint_f, or cool_setpoint_f"
                            .into(),
                    ));
                }
            }
            "climate.set_comfort_mode" => {
                let comfort = input
                    .get("comfort_mode")
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig(
                            "missing 'comfort_mode' ('home', 'sleep', or 'away')".into(),
                        )
                    })?;
                let hap_val = ecobee_comfort_to_hap(comfort).ok_or_else(|| {
                    IntegrationError::InvalidConfig(format!("invalid comfort_mode '{comfort}'"))
                })?;
                let iid = chars_meta
                    .and_then(|m| m.get("ecobee_target_mode"))
                    .and_then(Value::as_u64)
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "thermostat firmware did not expose native HAP comfort mode characteristic"
                                .into(),
                        )
                    })?;
                writes.push(json!({"aid": aid, "iid": iid, "value": hap_val}));
                patch.insert("ecobee_mode".into(), json!(hap_ecobee_comfort_str(hap_val)));
            }
            "climate.resume_schedule" => {
                let iid = chars_meta
                    .and_then(|m| m.get("ecobee_clear_hold"))
                    .and_then(Value::as_u64)
                    .ok_or_else(|| {
                        IntegrationError::UnsupportedCommand(
                            "thermostat firmware did not expose native HAP Clear Hold characteristic"
                                .into(),
                        )
                    })?;
                writes.push(json!({"aid": aid, "iid": iid, "value": true}));
                patch.insert("hold_active".into(), json!(false));
            }
            other => {
                return Err(IntegrationError::UnsupportedCommand(other.to_string()));
            }
        }

        session
            .put_characteristics(&writes)
            .await
            .map_err(|e| IntegrationError::Upstream(e.to_string()))?;

        let state_val = Value::Object(patch);
        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(state_val.clone()),
            output: json!({"applied": state_val}),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ecobee_premium_hap_database() {
        let sample = json!({
            "accessories": [
                {
                    "aid": 1,
                    "services": [
                        {
                            "iid": 1,
                            "type": "0000003E-0000-1000-8000-0026BB765291",
                            "characteristics": [
                                {"iid": 2, "type": "20", "value": "ecobee Inc."},
                                {"iid": 3, "type": "21", "value": "ecobee Smart Thermostat Premium"},
                                {"iid": 4, "type": "23", "value": "Main Floor Thermostat"},
                                {"iid": 5, "type": "52", "value": "4.8.7.216"}
                            ]
                        },
                        {
                            "iid": 10,
                            "type": "0000004A-0000-1000-8000-0026BB765291",
                            "characteristics": [
                                {"iid": 11, "type": "F", "value": 1},
                                {"iid": 12, "type": "33", "value": 3},
                                {"iid": 13, "type": "11", "value": 21.0},
                                {"iid": 14, "type": "35", "value": 21.5},
                                {"iid": 15, "type": "12", "value": 20.5},
                                {"iid": 16, "type": "D", "value": 24.0},
                                {"iid": 17, "type": "10", "value": 44.0}
                            ]
                        },
                        {
                            "iid": 30,
                            "type": "8D",
                            "characteristics": [
                                {"iid": 31, "type": "95", "value": 1},
                                {"iid": 32, "type": "C8", "value": 120.0}
                            ]
                        },
                        {
                            "iid": 40,
                            "type": "86",
                            "characteristics": [
                                {"iid": 41, "type": "71", "value": 1}
                            ]
                        }
                    ]
                }
            ]
        });

        let resources = parse_hap_accessories_to_resources(&sample);
        assert_eq!(resources.len(), 1);
        let r = &resources[0];
        assert_eq!(r.name, "Main Floor Thermostat");
        assert_eq!(r.kind, ResourceKind::Thermostat);
        assert_eq!(r.state["mode"], "auto");
        assert_eq!(r.state["hvac_state"], "heating");
        assert_eq!(r.state["current_temp_f"], 69.8);
        assert_eq!(r.state["humidity_pct"], 44.0);
        assert_eq!(r.state["air_quality"], "excellent");
        assert_eq!(r.state["occupied"], true);
    }

    #[test]
    fn parses_ecobee_native_comfort_and_clear_hold_characteristics() {
        let sample = json!({
            "accessories": [
                {
                    "aid": 1,
                    "services": [
                        {
                            "iid": 1,
                            "type": "3E",
                            "characteristics": [
                                {"iid": 4, "type": "23", "value": "Main Floor"}
                            ]
                        },
                        {
                            "iid": 10,
                            "type": "4A",
                            "characteristics": [
                                {"iid": 11, "type": "F", "value": 0},
                                {"iid": 12, "type": "33", "value": 1},
                                {"iid": 13, "type": "11", "value": 21.1},
                                {"iid": 14, "type": "35", "value": 21.1}
                            ]
                        },
                        {
                            "iid": 50,
                            "type": "3E292589-F16C-4C13-9638-B3F9B7F509D2",
                            "characteristics": [
                                {"iid": 51, "type": "1B529F45-0617-4A6D-94D0-94E770C15F74", "description": "Current Mode", "value": 1},
                                {"iid": 52, "type": "33F32110-1699-4150-B4E5-9E4222841621", "description": "Target Mode", "value": 1},
                                {"iid": 53, "type": "8E42B917-9F11-4090-90D2-286E406F976E", "description": "Clear Hold", "value": false}
                            ]
                        }
                    ]
                }
            ]
        });

        let resources = parse_hap_accessories_to_resources(&sample);
        assert_eq!(resources.len(), 1);
        let r = &resources[0];
        assert_eq!(r.state["ecobee_mode"], "sleep");
        assert_eq!(r.state["supports_native_comfort"], true);
        assert_eq!(r.state["supports_resume_schedule"], true);
        assert_eq!(r.metadata["hap_chars"]["ecobee_target_mode"], 52);
        assert_eq!(r.metadata["hap_chars"]["ecobee_clear_hold"], 53);
    }
}
