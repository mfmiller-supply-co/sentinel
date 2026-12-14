//! Universal Home Assistant Bridge Provider (Local REST + Real-Time WebSocket).
//!
//! Connects Sentinel to a local Home Assistant instance using a single Long-Lived
//! Access Token and automatically imports fans/air purifiers (Blueair, Dyson),
//! dehumidifiers/humidifiers (Frigidaire), climate units, lights, smart switches,
//! vacuums, and key environmental sensors with sub-second WebSocket state updates.

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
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

const DEFAULT_INCLUDE_DOMAINS: &[&str] = &[
    "fan",
    "humidifier",
    "climate",
    "light",
    "switch",
    "vacuum",
    "sensor",
    "binary_sensor",
];

const RELEVANT_SENSOR_CLASSES: &[&str] = &[
    "pm1",
    "pm25",
    "pm10",
    "aqi",
    "volatile_organic_compounds",
    "volatile_organic_compounds_parts",
    "carbon_dioxide",
    "temperature",
    "humidity",
    "power",
    "energy",
];

const RELEVANT_BINARY_CLASSES: &[&str] = &[
    "moisture",
    "problem",
    "smoke",
    "gas",
    "carbon_monoxide",
    "door",
    "window",
    "garage_door",
    "occupancy",
    "motion",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HomeAssistantConfig {
    base_url: String,
    access_token: String,
    #[serde(default)]
    include_domains: Option<String>,
    #[serde(default)]
    exclude_entity_prefixes: Option<String>,
    #[serde(default)]
    accept_invalid_certs: bool,
}

#[derive(Debug, Clone, Deserialize)]
struct HaStateObject {
    entity_id: String,
    state: String,
    #[serde(default)]
    attributes: serde_json::Map<String, Value>,
}

#[derive(Debug, Default, Clone)]
pub struct HomeAssistantProvider;

impl HomeAssistantProvider {
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    fn build_client(cfg: &HomeAssistantConfig) -> IntegrationResult<reqwest::Client> {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .danger_accept_invalid_certs(cfg.accept_invalid_certs)
            .build()
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))
    }

    fn normalized_base_url(raw: &str) -> String {
        let trimmed = raw.trim().trim_end_matches('/');
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            trimmed.to_string()
        } else {
            format!("http://{trimmed}")
        }
    }

    fn ws_url(base_url: &str) -> String {
        if let Some(rest) = base_url.strip_prefix("https://") {
            format!("wss://{rest}/api/websocket")
        } else if let Some(rest) = base_url.strip_prefix("http://") {
            format!("ws://{rest}/api/websocket")
        } else {
            format!("ws://{base_url}/api/websocket")
        }
    }

    fn parse_domains(cfg: &HomeAssistantConfig) -> Vec<String> {
        match cfg.include_domains.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => s
                .split(',')
                .map(|d| d.trim().to_ascii_lowercase())
                .filter(|d| !d.is_empty())
                .collect(),
            _ => DEFAULT_INCLUDE_DOMAINS
                .iter()
                .map(|d| (*d).to_string())
                .collect(),
        }
    }

    fn parse_excludes(cfg: &HomeAssistantConfig) -> Vec<String> {
        cfg.exclude_entity_prefixes
            .as_deref()
            .unwrap_or("")
            .split(',')
            .map(|p| p.trim().to_ascii_lowercase())
            .filter(|p| !p.is_empty())
            .collect()
    }
}

fn entity_domain(entity_id: &str) -> &str {
    entity_id.split('.').next().unwrap_or("")
}

fn attr_str<'a>(attrs: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a str> {
    attrs.get(key).and_then(Value::as_str)
}

fn attr_f64(attrs: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    attrs.get(key).and_then(|v| {
        v.as_f64()
            .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
    })
}

fn is_relevant_sensor(entity: &HaStateObject) -> bool {
    let lower_id = entity.entity_id.to_ascii_lowercase();
    let dc = attr_str(&entity.attributes, "device_class")
        .unwrap_or("")
        .to_ascii_lowercase();
    if RELEVANT_SENSOR_CLASSES.contains(&dc.as_str()) {
        return true;
    }
    let name = attr_str(&entity.attributes, "friendly_name")
        .unwrap_or("")
        .to_ascii_lowercase();
    for kw in ["pm2", "pm10", "voc", "aqi", "filter", "air_quality", "co2"] {
        if lower_id.contains(kw) || name.contains(kw) {
            return true;
        }
    }
    false
}

fn is_relevant_binary_sensor(entity: &HaStateObject) -> bool {
    let lower_id = entity.entity_id.to_ascii_lowercase();
    let dc = attr_str(&entity.attributes, "device_class")
        .unwrap_or("")
        .to_ascii_lowercase();
    if RELEVANT_BINARY_CLASSES.contains(&dc.as_str()) {
        return true;
    }
    let name = attr_str(&entity.attributes, "friendly_name")
        .unwrap_or("")
        .to_ascii_lowercase();
    for kw in ["bucket", "tank", "water", "filter", "leak", "full"] {
        if lower_id.contains(kw) || name.contains(kw) {
            return true;
        }
    }
    false
}

fn to_fahrenheit(value: f64, unit: Option<&str>) -> f64 {
    match unit {
        Some(u) if u.contains('C') || u.contains('c') => (value * 9.0 / 5.0) + 32.0,
        _ => value,
    }
}

fn ha_health(state: &str) -> ResourceHealth {
    match state.to_ascii_lowercase().as_str() {
        "unavailable" => ResourceHealth::Unreachable,
        "unknown" => ResourceHealth::Unknown,
        _ => ResourceHealth::Healthy,
    }
}

fn map_entity_state(entity: &HaStateObject) -> Option<(ResourceKind, Vec<Capability>, Value)> {
    let domain = entity_domain(&entity.entity_id);
    let attrs = &entity.attributes;
    let state_lower = entity.state.to_ascii_lowercase();
    let reachable = state_lower != "unavailable";
    let friendly = attr_str(attrs, "friendly_name")
        .unwrap_or(&entity.entity_id)
        .to_ascii_lowercase();

    match domain {
        "fan" => {
            let on = state_lower == "on";
            let pct = attr_f64(attrs, "percentage").map(|v| v.round() as i64);
            let preset_mode = attr_str(attrs, "preset_mode").map(str::to_string);
            let preset_modes = attrs
                .get("preset_modes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let app_type = if friendly.contains("blueair")
                || friendly.contains("purifier")
                || friendly.contains("air")
                || friendly.contains("hepa")
            {
                "air_purifier"
            } else {
                "fan"
            };
            let state = json!({
                "on": on,
                "reachable": reachable,
                "operation_state": if on { "running" } else { "idle" },
                "appliance_type": app_type,
                "percentage": pct,
                "preset_mode": preset_mode,
                "preset_modes": preset_modes,
                "program_name": preset_mode.clone().or_else(|| pct.map(|p| format!("{p}% speed"))),
                "ha_domain": "fan",
                "ha_entity_id": entity.entity_id,
            });
            let caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::ApplianceControl)
                    .with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            Some((ResourceKind::Appliance, caps, state))
        }
        "humidifier" => {
            let on = state_lower == "on";
            let dc = attr_str(attrs, "device_class")
                .unwrap_or("humidifier")
                .to_ascii_lowercase();
            let target_hum = attr_f64(attrs, "humidity").map(|v| v.round() as i64);
            let current_hum = attr_f64(attrs, "current_humidity").map(|v| v.round() as i64);
            let min_hum = attr_f64(attrs, "min_humidity")
                .map(|v| v.round() as i64)
                .unwrap_or(30);
            let max_hum = attr_f64(attrs, "max_humidity")
                .map(|v| v.round() as i64)
                .unwrap_or(80);
            let mode = attr_str(attrs, "mode").map(str::to_string);
            let available_modes = attrs
                .get("available_modes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let state = json!({
                "on": on,
                "reachable": reachable,
                "operation_state": if on { "running" } else { "idle" },
                "appliance_type": if dc == "dehumidifier" { "dehumidifier" } else { "humidifier" },
                "target_humidity": target_hum,
                "current_humidity": current_hum,
                "min_humidity": min_hum,
                "max_humidity": max_hum,
                "mode": mode,
                "available_modes": available_modes,
                "program_name": target_hum.map(|h| format!("Target {h}% RH")),
                "ha_domain": "humidifier",
                "ha_entity_id": entity.entity_id,
            });
            let caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::ApplianceControl)
                    .with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::HumiditySensing),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            Some((ResourceKind::Appliance, caps, state))
        }
        "climate" => {
            let temp_unit = attr_str(attrs, "temperature_unit");
            let current_temp_f = attr_f64(attrs, "current_temperature")
                .map(|t| (to_fahrenheit(t, temp_unit) * 10.0).round() / 10.0);
            let target_temp_f = attr_f64(attrs, "temperature")
                .map(|t| (to_fahrenheit(t, temp_unit) * 10.0).round() / 10.0);
            let humidity = attr_f64(attrs, "current_humidity");
            let hvac_action = attr_str(attrs, "hvac_action").unwrap_or("idle");
            let norm_mode = match state_lower.as_str() {
                "heat_cool" | "auto" => "auto",
                "heat" => "heat",
                "cool" | "dry" => "cool",
                _ => "off",
            };
            let state = json!({
                "current_temp_f": current_temp_f,
                "target_temp_f": target_temp_f,
                "mode": norm_mode,
                "ha_hvac_mode": entity.state,
                "hvac_state": hvac_action,
                "humidity_pct": humidity,
                "fan_mode": attr_str(attrs, "fan_mode"),
                "hvac_modes": attrs.get("hvac_modes").cloned().unwrap_or(json!([])),
                "ha_domain": "climate",
                "ha_entity_id": entity.entity_id,
            });
            let caps = vec![
                Capability::new(CapabilityKind::ClimateControl)
                    .with_commands(["climate.set_mode", "climate.set_target_temperature"]),
                Capability::new(CapabilityKind::TemperatureSensing),
                Capability::new(CapabilityKind::HumiditySensing),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            Some((ResourceKind::Thermostat, caps, state))
        }
        "light" => {
            let on = state_lower == "on";
            let brightness = attr_f64(attrs, "brightness")
                .map(|b| ((b / 255.0) * 100.0).round().clamp(0.0, 100.0) as i64)
                .unwrap_or(if on { 100 } else { 0 });
            let color_temp_k = attr_f64(attrs, "color_temp_kelvin")
                .map(|k| k.round() as i64)
                .or_else(|| {
                    attr_f64(attrs, "color_temp").and_then(|m| {
                        if m > 0.0 {
                            Some((1_000_000.0 / m).round() as i64)
                        } else {
                            None
                        }
                    })
                });
            let supported_modes: Vec<String> = attrs
                .get("supported_color_modes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_ascii_lowercase)
                        .collect()
                })
                .unwrap_or_default();
            let supports_dim = supported_modes.is_empty()
                || supported_modes.iter().any(|m| m != "onoff")
                || attrs.contains_key("brightness");
            let supports_ct = supported_modes
                .iter()
                .any(|m| m == "color_temp" || m == "rgbw" || m == "rgbww")
                || color_temp_k.is_some();
            let supports_color = supported_modes
                .iter()
                .any(|m| m == "hs" || m == "rgb" || m == "xy" || m == "rgbw" || m == "rgbww");

            let mut caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            if supports_dim {
                caps.push(
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                );
            }
            if supports_ct {
                caps.push(
                    Capability::new(CapabilityKind::ColorTempControl)
                        .with_commands(["light.set_color_temp"]),
                );
            }
            if supports_color {
                caps.push(
                    Capability::new(CapabilityKind::ColorControl)
                        .with_commands(["light.set_color"]),
                );
            }
            let state = json!({
                "on": on,
                "reachable": reachable,
                "brightness": brightness,
                "color_temp_k": color_temp_k,
                "ha_domain": "light",
                "ha_entity_id": entity.entity_id,
            });
            Some((ResourceKind::Light, caps, state))
        }
        "switch" => {
            let on = state_lower == "on";
            let dc = attr_str(attrs, "device_class")
                .unwrap_or("")
                .to_ascii_lowercase();
            let kind = if dc == "outlet" || friendly.contains("plug") || friendly.contains("outlet")
            {
                ResourceKind::Outlet
            } else {
                ResourceKind::Switch
            };
            let caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            let state = json!({
                "on": on,
                "reachable": reachable,
                "ha_domain": "switch",
                "ha_entity_id": entity.entity_id,
            });
            Some((kind, caps, state))
        }
        "vacuum" => {
            let running = matches!(state_lower.as_str(), "cleaning" | "returning");
            let battery = attr_f64(attrs, "battery_level").map(|v| v.round() as i64);
            let caps = vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::ApplianceControl)
                    .with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::BatteryMonitoring),
                Capability::new(CapabilityKind::HealthReporting),
            ];
            let state = json!({
                "on": running,
                "reachable": reachable,
                "operation_state": entity.state,
                "appliance_type": "vacuum",
                "battery_pct": battery,
                "fan_speed": attr_str(attrs, "fan_speed"),
                "ha_domain": "vacuum",
                "ha_entity_id": entity.entity_id,
            });
            Some((ResourceKind::Appliance, caps, state))
        }
        "sensor" => {
            if !is_relevant_sensor(entity) {
                return None;
            }
            let dc = attr_str(attrs, "device_class")
                .unwrap_or("")
                .to_ascii_lowercase();
            let unit = attr_str(attrs, "unit_of_measurement");
            let num = entity.state.parse::<f64>().ok();
            let mut caps = vec![Capability::new(CapabilityKind::HealthReporting)];
            let mut obj = serde_json::Map::new();
            obj.insert("value".into(), Value::String(entity.state.clone()));
            if let Some(n) = num {
                obj.insert("numeric_value".into(), json!(n));
            }
            if let Some(u) = unit {
                obj.insert("unit".into(), Value::String(u.to_string()));
            }
            obj.insert("device_class".into(), Value::String(dc.clone()));
            obj.insert("ha_domain".into(), Value::String("sensor".into()));
            obj.insert(
                "ha_entity_id".into(),
                Value::String(entity.entity_id.clone()),
            );

            match dc.as_str() {
                "temperature" => {
                    caps.push(Capability::new(CapabilityKind::TemperatureSensing));
                    if let Some(n) = num {
                        obj.insert(
                            "current_temp_f".into(),
                            json!((to_fahrenheit(n, unit) * 10.0).round() / 10.0),
                        );
                    }
                }
                "humidity" => {
                    caps.push(Capability::new(CapabilityKind::HumiditySensing));
                    if let Some(n) = num {
                        obj.insert("humidity_pct".into(), json!(n));
                    }
                }
                "power" | "energy" => {
                    caps.push(Capability::new(CapabilityKind::EnergyMonitoring));
                    if dc == "power"
                        && let Some(n) = num
                    {
                        let watts = if unit.is_some_and(|u| u.eq_ignore_ascii_case("kw")) {
                            n * 1000.0
                        } else {
                            n
                        };
                        obj.insert("power_w".into(), json!(watts));
                        obj.insert("power_watts".into(), json!(watts));
                    } else if dc == "energy"
                        && let Some(n) = num
                    {
                        let kwh = if unit.is_some_and(|u| u.eq_ignore_ascii_case("wh")) {
                            n / 1000.0
                        } else {
                            n
                        };
                        obj.insert("energy_kwh".into(), json!(kwh));
                    }
                }
                _ => {
                    caps.push(Capability::new(CapabilityKind::AirQualitySensing));
                    if dc == "pm25"
                        && let Some(n) = num
                    {
                        obj.insert("pm25".into(), json!(n));
                    }
                }
            }
            Some((ResourceKind::Sensor, caps, Value::Object(obj)))
        }
        "binary_sensor" => {
            if !is_relevant_binary_sensor(entity) {
                return None;
            }
            let active = state_lower == "on";
            let dc = attr_str(attrs, "device_class")
                .unwrap_or("")
                .to_ascii_lowercase();
            let mut caps = vec![Capability::new(CapabilityKind::HealthReporting)];
            if dc == "motion" {
                caps.push(Capability::new(CapabilityKind::MotionSensing));
            } else if dc == "occupancy" {
                caps.push(Capability::new(CapabilityKind::OccupancySensing));
            } else if matches!(dc.as_str(), "door" | "window" | "garage_door") {
                caps.push(Capability::new(CapabilityKind::ContactSensing));
            }
            let state = json!({
                "active": active,
                "state_raw": entity.state,
                "device_class": dc,
                "ha_domain": "binary_sensor",
                "ha_entity_id": entity.entity_id,
            });
            Some((ResourceKind::Sensor, caps, state))
        }
        _ => None,
    }
}

fn entity_to_discovered(entity: &HaStateObject) -> Option<DiscoveredResource> {
    let (kind, capabilities, state) = map_entity_state(entity)?;
    let domain = entity_domain(&entity.entity_id);
    let name = attr_str(&entity.attributes, "friendly_name")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&entity.entity_id)
        .to_string();

    let mut metadata = BTreeMap::new();
    metadata.insert(
        "ha_entity_id".into(),
        Value::String(entity.entity_id.clone()),
    );
    metadata.insert("ha_domain".into(), Value::String(domain.to_string()));
    if let Some(dc) = attr_str(&entity.attributes, "device_class") {
        metadata.insert("ha_device_class".into(), Value::String(dc.to_string()));
    }

    let default_apple_home_mode = match kind {
        ResourceKind::Light | ResourceKind::Outlet | ResourceKind::Switch => {
            AppleHomeMode::EligibleNotPublished
        }
        _ => AppleHomeMode::NotApplicable,
    };

    Some(DiscoveredResource {
        external_id: entity.entity_id.clone(),
        name,
        kind,
        manufacturer: Some("Home Assistant".into()),
        model: Some(
            attr_str(&entity.attributes, "device_class")
                .map(|dc| format!("{domain} · {dc}"))
                .unwrap_or_else(|| domain.to_string()),
        ),
        firmware_version: None,
        health: ha_health(&entity.state),
        default_apple_home_mode,
        capabilities,
        state,
        metadata,
    })
}

#[async_trait]
impl IntegrationProvider for HomeAssistantProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "home_assistant".into(),
            display_name: "Home Assistant Bridge".into(),
            description: "Universal bridge to a local Home Assistant instance (REST + real-time WebSocket). Unlocks 3,000+ brands including Blueair, Frigidaire, Dyson, Govee, Roborock, LG, Bosch, and Tuya with one token.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["base_url", "access_token"],
                "properties": {
                    "base_url": {
                        "type": "string",
                        "title": "Home Assistant URL",
                        "default": "http://homeassistant.local:8123",
                        "description": "Local URL of your Home Assistant instance (e.g. http://192.168.1.50:8123)"
                    },
                    "access_token": {
                        "type": "string",
                        "format": "password",
                        "title": "Long-Lived Access Token"
                    },
                    "include_domains": {
                        "type": "string",
                        "title": "Entity Domains (comma-separated)",
                        "default": "fan,humidifier,climate,light,switch,vacuum,sensor,binary_sensor"
                    },
                    "exclude_entity_prefixes": {
                        "type": "string",
                        "title": "Exclude Entity Prefixes (optional)",
                        "description": "Comma-separated entity_id prefixes to skip (e.g. light.hue_,climate.ecobee_)"
                    },
                    "accept_invalid_certs": {
                        "type": "boolean",
                        "default": false,
                        "title": "Allow self-signed HTTPS certificate"
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorControl,
                CapabilityKind::ColorTempControl,
                CapabilityKind::ClimateControl,
                CapabilityKind::ApplianceControl,
                CapabilityKind::AirQualitySensing,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HumiditySensing,
                CapabilityKind::EnergyMonitoring,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.set_brightness".into(),
                "light.set_color".into(),
                "light.set_color_temp".into(),
                "climate.set_mode".into(),
                "climate.set_target_temperature".into(),
                "appliance.control".into(),
            ],
            ui_schema: json!({
                "category": "bridge",
                "submit_label": "Connect Home Assistant",
                "supports_test_connection": true,
                "fields": [
                    { "key": "base_url", "label": "Home Assistant URL", "type": "url", "required": true, "default": "http://homeassistant.local:8123" },
                    { "key": "access_token", "label": "Long-Lived Access Token", "type": "password", "required": true },
                    { "key": "include_domains", "label": "Entity Domains", "type": "text", "default": "fan,humidifier,climate,light,switch,vacuum,sensor,binary_sensor" },
                    { "key": "exclude_entity_prefixes", "label": "Exclude Entity Prefixes", "type": "text" },
                    { "key": "accept_invalid_certs", "label": "Allow Self-Signed TLS", "type": "boolean", "default": false }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "home_assistant_form".into(),
                title: "Connect Local Home Assistant".into(),
                description: "Paste your Home Assistant URL and Long-Lived Access Token for local REST discovery and WebSocket state sync.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["base_url", "access_token"],
                    "properties": {
                        "base_url": { "type": "string" },
                        "access_token": { "type": "string", "format": "password" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Home Assistant" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::Partial,
            capabilities_exposed_by_sentinel: vec![
                "Air purifiers & fans (Blueair, Dyson): power, fan speed %, Auto/Night presets".into(),
                "Dehumidifiers & humidifiers (Frigidaire): power, target RH %, current RH, bucket alerts".into(),
                "Climate/AC units, smart lights, plugs, vacuums, and PM2.5/VOC/temp/humidity sensors".into(),
                "Sub-second real-time state sync over Home Assistant WebSocket API".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Bridged switches, outlets, and lights can be published to Apple Home via Sentinel".into(),
            ],
            vendor_app_dependencies: vec![
                "Generate a Long-Lived Access Token in Home Assistant → Profile → Security.".into(),
            ],
            execution_locality: ExecutionLocality::LocalPreferredCloudOptional,
            parity_and_limitations: vec![
                "All Sentinel ↔ Home Assistant communication stays 100% local on your LAN.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "8123".into(),
                multicast: false,
                target: "Home Assistant LAN host".into(),
                purpose: "Home Assistant REST & WebSocket API".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: HomeAssistantConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.base_url.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Home Assistant URL is required".into(),
            ));
        }
        if cfg.access_token.trim().is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Long-Lived Access Token is required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: HomeAssistantConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = Self::build_client(&cfg)?;
        let base = Self::normalized_base_url(&cfg.base_url);
        let domains = Self::parse_domains(&cfg);
        let excludes = Self::parse_excludes(&cfg);

        let resp = client
            .get(format!("{base}/api/states"))
            .bearer_auth(cfg.access_token.trim())
            .send()
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "Cannot reach Home Assistant at {base}: {e}"
                ))
            })?;

        if resp.status() == reqwest::StatusCode::UNAUTHORIZED
            || resp.status() == reqwest::StatusCode::FORBIDDEN
        {
            return Err(IntegrationError::AuthFailed(
                "Home Assistant rejected the Long-Lived Access Token (401/403)".into(),
            ));
        }
        if !resp.status().is_success() {
            return Err(IntegrationError::Upstream(format!(
                "Home Assistant /api/states returned HTTP {}",
                resp.status()
            )));
        }

        let entities: Vec<HaStateObject> = resp
            .json()
            .await
            .map_err(|e| IntegrationError::Upstream(format!("Invalid HA /api/states JSON: {e}")))?;

        let mut resources = Vec::new();
        for entity in &entities {
            let dom = entity_domain(&entity.entity_id);
            if !domains.iter().any(|d| d == dom) {
                continue;
            }
            let lower_id = entity.entity_id.to_ascii_lowercase();
            if excludes.iter().any(|p| lower_id.starts_with(p)) {
                continue;
            }
            if let Some(res) = entity_to_discovered(entity) {
                resources.push(res);
            }
        }
        Ok(resources)
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: HomeAssistantConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let base = Self::normalized_base_url(&cfg.base_url);
        let ws_endpoint = Self::ws_url(&base);
        let domains = Self::parse_domains(&cfg);
        let excludes = Self::parse_excludes(&cfg);

        let (ws_stream, _) = tokio_tungstenite::connect_async(&ws_endpoint)
            .await
            .map_err(|e| {
                IntegrationError::ConnectionFailed(format!(
                    "Home Assistant WebSocket connect failed ({ws_endpoint}): {e}"
                ))
            })?;

        let (mut write, mut read) = ws_stream.split();

        // 1. Wait for auth_required and authenticate
        let first_msg = tokio::select! {
            _ = cancel.cancelled() => return Ok(()),
            msg = read.next() => msg,
        };
        if first_msg.is_none() {
            return Err(IntegrationError::ConnectionFailed(
                "Home Assistant WebSocket closed before handshake".into(),
            ));
        }

        let auth_payload = json!({
            "type": "auth",
            "access_token": cfg.access_token.trim(),
        });
        write
            .send(Message::Text(auth_payload.to_string().into()))
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        // Wait for auth_ok / auth_invalid
        let auth_resp = tokio::select! {
            _ = cancel.cancelled() => return Ok(()),
            msg = read.next() => msg,
        };
        match auth_resp {
            Some(Ok(Message::Text(txt))) => {
                let v: Value = serde_json::from_str(&txt).unwrap_or(Value::Null);
                match v.get("type").and_then(Value::as_str) {
                    Some("auth_ok") => {}
                    Some("auth_invalid") => {
                        return Err(IntegrationError::AuthFailed(
                            v.get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("Home Assistant WebSocket authentication failed")
                                .to_string(),
                        ));
                    }
                    other => {
                        return Err(IntegrationError::ConnectionFailed(format!(
                            "Unexpected HA WebSocket auth response: {other:?}"
                        )));
                    }
                }
            }
            Some(Err(e)) => return Err(IntegrationError::ConnectionFailed(e.to_string())),
            _ => {
                return Err(IntegrationError::ConnectionFailed(
                    "Home Assistant WebSocket closed during auth".into(),
                ));
            }
        }

        // 2. Subscribe to state_changed events
        let sub_msg = json!({
            "id": 1,
            "type": "subscribe_events",
            "event_type": "state_changed",
        });
        write
            .send(Message::Text(sub_msg.to_string().into()))
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

        let mut ping_id: u64 = 2;
        let mut ping_interval = tokio::time::interval(Duration::from_secs(30));
        ping_interval.tick().await;

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = ping_interval.tick() => {
                    let ping = json!({ "id": ping_id, "type": "ping" });
                    ping_id += 1;
                    if write.send(Message::Text(ping.to_string().into())).await.is_err() {
                        break;
                    }
                }
                incoming = read.next() => {
                    match incoming {
                        Some(Ok(Message::Text(txt))) => {
                            let Ok(val) = serde_json::from_str::<Value>(&txt) else { continue };
                            if val.get("type").and_then(Value::as_str) != Some("event") {
                                continue;
                            }
                            let Some(new_state_val) = val.pointer("/event/data/new_state") else {
                                continue;
                            };
                            let Ok(entity) = serde_json::from_value::<HaStateObject>(new_state_val.clone()) else {
                                continue;
                            };
                            let dom = entity_domain(&entity.entity_id);
                            if !domains.iter().any(|d| d == dom) {
                                continue;
                            }
                            let lower_id = entity.entity_id.to_ascii_lowercase();
                            if excludes.iter().any(|p| lower_id.starts_with(p)) {
                                continue;
                            }
                            let Some((_, _, state_patch)) = map_entity_state(&entity) else {
                                continue;
                            };
                            let ev = ProviderEvent {
                                external_resource_id: Some(entity.entity_id.clone()),
                                event_type: format!("home_assistant.{dom}.updated"),
                                state_patch: Some(state_patch),
                                health: Some(ha_health(&entity.state)),
                                payload: json!({
                                    "entity_id": entity.entity_id,
                                    "state": entity.state,
                                }),
                            };
                            if tx.send(ev).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(Message::Ping(data))) => {
                            let _ = write.send(Message::Pong(data)).await;
                        }
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Err(err)) => {
                            return Err(IntegrationError::ConnectionFailed(format!(
                                "Home Assistant WebSocket stream error: {err}"
                            )));
                        }
                        _ => {}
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
        let cfg: HomeAssistantConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let client = Self::build_client(&cfg)?;
        let base = Self::normalized_base_url(&cfg.base_url);
        let domain = entity_domain(external_resource_id);

        let (service_domain, service_name, mut body, state_patch) = match command_name {
            "switch.set_state" => {
                let on = input.get("on").and_then(Value::as_bool).ok_or_else(|| {
                    IntegrationError::InvalidConfig("switch.set_state requires boolean 'on'".into())
                })?;
                let svc = if on { "turn_on" } else { "turn_off" };
                let target_dom = match domain {
                    "light" | "switch" | "fan" | "humidifier" | "climate" => domain,
                    "vacuum" => return call_ha_service(&client, &base, cfg.access_token.trim(), "vacuum", if on { "start" } else { "return_to_base" }, json!({ "entity_id": external_resource_id }), Some(json!({ "on": on, "operation_state": if on { "cleaning" } else { "returning" } }))).await,
                    _ => "homeassistant",
                };
                (
                    target_dom,
                    svc,
                    json!({ "entity_id": external_resource_id }),
                    Some(
                        json!({ "on": on, "operation_state": if on { "running" } else { "idle" } }),
                    ),
                )
            }
            "light.set_brightness" => {
                let brightness = input
                    .get("brightness")
                    .and_then(Value::as_f64)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig(
                            "light.set_brightness requires numeric 'brightness'".into(),
                        )
                    })?
                    .round()
                    .clamp(0.0, 100.0) as i64;
                if brightness <= 0 {
                    (
                        "light",
                        "turn_off",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": false, "brightness": 0 })),
                    )
                } else {
                    (
                        "light",
                        "turn_on",
                        json!({ "entity_id": external_resource_id, "brightness_pct": brightness }),
                        Some(json!({ "on": true, "brightness": brightness })),
                    )
                }
            }
            "light.set_color_temp" => {
                let k = input
                    .get("color_temp_k")
                    .and_then(Value::as_f64)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig(
                            "light.set_color_temp requires 'color_temp_k'".into(),
                        )
                    })?
                    .round()
                    .clamp(1500.0, 6500.0) as i64;
                let mut payload = json!({
                    "entity_id": external_resource_id,
                    "color_temp_kelvin": k,
                });
                if let Some(bri) = input.get("brightness").and_then(Value::as_f64) {
                    payload["brightness_pct"] = json!(bri.round().clamp(1.0, 100.0) as i64);
                }
                (
                    "light",
                    "turn_on",
                    payload,
                    Some(json!({ "on": true, "color_temp_k": k })),
                )
            }
            "light.set_color" => {
                let hue = input
                    .get("hue")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
                    .clamp(0.0, 360.0);
                let sat = input
                    .get("saturation")
                    .and_then(Value::as_f64)
                    .unwrap_or(90.0)
                    .clamp(0.0, 100.0);
                (
                    "light",
                    "turn_on",
                    json!({
                        "entity_id": external_resource_id,
                        "hs_color": [hue, sat],
                    }),
                    Some(json!({ "on": true })),
                )
            }
            "climate.set_mode" => {
                let mode = input.get("mode").and_then(Value::as_str).ok_or_else(|| {
                    IntegrationError::InvalidConfig("climate.set_mode requires 'mode'".into())
                })?;
                let ha_mode = match mode {
                    "auto" => "heat_cool",
                    other => other,
                };
                (
                    "climate",
                    "set_hvac_mode",
                    json!({ "entity_id": external_resource_id, "hvac_mode": ha_mode }),
                    Some(json!({ "mode": mode })),
                )
            }
            "climate.set_target_temperature" => {
                let target_f = input
                    .get("target_temp_f")
                    .and_then(Value::as_f64)
                    .or_else(|| {
                        input
                            .get("target_temp_c")
                            .and_then(Value::as_f64)
                            .map(|c| c * 9.0 / 5.0 + 32.0)
                    })
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig(
                            "climate.set_target_temperature requires 'target_temp_f'".into(),
                        )
                    })?;
                (
                    "climate",
                    "set_temperature",
                    json!({ "entity_id": external_resource_id, "temperature": target_f.round() }),
                    Some(json!({ "target_temp_f": target_f.round() })),
                )
            }
            "appliance.control" => {
                let action = input.get("action").and_then(Value::as_str).ok_or_else(|| {
                    IntegrationError::InvalidConfig("appliance.control requires 'action'".into())
                })?;
                match (domain, action) {
                    ("fan", "set_percentage") => {
                        let pct = input
                            .get("percentage")
                            .and_then(Value::as_f64)
                            .unwrap_or(50.0)
                            .round()
                            .clamp(0.0, 100.0) as i64;
                        (
                            "fan",
                            "set_percentage",
                            json!({ "entity_id": external_resource_id, "percentage": pct }),
                            Some(json!({
                                "on": pct > 0,
                                "percentage": pct,
                                "operation_state": if pct > 0 { "running" } else { "idle" },
                            })),
                        )
                    }
                    ("fan", "set_preset_mode") => {
                        let preset = input
                            .get("mode")
                            .or_else(|| input.get("preset_mode"))
                            .or_else(|| input.get("program"))
                            .and_then(Value::as_str)
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig(
                                    "set_preset_mode requires 'mode'".into(),
                                )
                            })?;
                        (
                            "fan",
                            "set_preset_mode",
                            json!({ "entity_id": external_resource_id, "preset_mode": preset }),
                            Some(json!({
                                "on": true,
                                "preset_mode": preset,
                                "program_name": preset,
                                "operation_state": "running",
                            })),
                        )
                    }
                    ("fan", "start" | "power_on") => (
                        "fan",
                        "turn_on",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": true, "operation_state": "running" })),
                    ),
                    ("fan", "stop" | "pause" | "power_off") => (
                        "fan",
                        "turn_off",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": false, "operation_state": "idle" })),
                    ),
                    ("humidifier", "set_humidity") => {
                        let hum = input
                            .get("humidity")
                            .or_else(|| input.get("target_humidity"))
                            .and_then(Value::as_f64)
                            .unwrap_or(50.0)
                            .round()
                            .clamp(20.0, 90.0) as i64;
                        (
                            "humidifier",
                            "set_humidity",
                            json!({ "entity_id": external_resource_id, "humidity": hum }),
                            Some(json!({
                                "target_humidity": hum,
                                "program_name": format!("Target {hum}% RH"),
                            })),
                        )
                    }
                    ("humidifier", "set_mode") => {
                        let mode = input
                            .get("mode")
                            .or_else(|| input.get("program"))
                            .and_then(Value::as_str)
                            .ok_or_else(|| {
                                IntegrationError::InvalidConfig("set_mode requires 'mode'".into())
                            })?;
                        (
                            "humidifier",
                            "set_mode",
                            json!({ "entity_id": external_resource_id, "mode": mode }),
                            Some(json!({ "mode": mode, "on": true, "operation_state": "running" })),
                        )
                    }
                    ("humidifier", "start" | "power_on") => (
                        "humidifier",
                        "turn_on",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": true, "operation_state": "running" })),
                    ),
                    ("humidifier", "stop" | "pause" | "power_off") => (
                        "humidifier",
                        "turn_off",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": false, "operation_state": "idle" })),
                    ),
                    ("vacuum", "start" | "power_on") => (
                        "vacuum",
                        "start",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": true, "operation_state": "cleaning" })),
                    ),
                    ("vacuum", "pause") => (
                        "vacuum",
                        "pause",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": false, "operation_state": "paused" })),
                    ),
                    ("vacuum", "stop" | "power_off") => (
                        "vacuum",
                        "return_to_base",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": false, "operation_state": "returning" })),
                    ),
                    (_, "start" | "power_on") => (
                        "homeassistant",
                        "turn_on",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": true, "operation_state": "running" })),
                    ),
                    (_, "stop" | "pause" | "power_off") => (
                        "homeassistant",
                        "turn_off",
                        json!({ "entity_id": external_resource_id }),
                        Some(json!({ "on": false, "operation_state": "idle" })),
                    ),
                    _ => {
                        return Err(IntegrationError::UnsupportedCommand(format!(
                            "Unsupported action '{action}' for HA entity '{external_resource_id}'"
                        )));
                    }
                }
            }
            _ => {
                return Err(IntegrationError::UnsupportedCommand(format!(
                    "Home Assistant provider does not support command '{command_name}'"
                )));
            }
        };

        // Ensure entity_id is always set
        if let Some(obj) = body.as_object_mut() {
            obj.entry("entity_id")
                .or_insert_with(|| Value::String(external_resource_id.to_string()));
        }

        call_ha_service(
            &client,
            &base,
            cfg.access_token.trim(),
            service_domain,
            service_name,
            body,
            state_patch,
        )
        .await
    }
}

async fn call_ha_service(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    service_domain: &str,
    service_name: &str,
    body: Value,
    state_patch: Option<Value>,
) -> IntegrationResult<ProviderCommandResult> {
    let url = format!("{base}/api/services/{service_domain}/{service_name}");
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|e| IntegrationError::ConnectionFailed(format!("HA service call failed: {e}")))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(IntegrationError::Upstream(format!(
            "HA service {service_domain}.{service_name} failed ({status}): {text}"
        )));
    }

    Ok(ProviderCommandResult {
        confirmed: true,
        state_patch,
        output: json!({
            "service": format!("{service_domain}.{service_name}"),
            "ok": true,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_blueair_fan_and_frigidaire_dehumidifier_entities() {
        let blueair = HaStateObject {
            entity_id: "fan.bedroom_blueair_purifier".into(),
            state: "on".into(),
            attributes: serde_json::from_value(json!({
                "friendly_name": "Bedroom Blueair 311i Max",
                "percentage": 66,
                "preset_mode": "auto",
                "preset_modes": ["auto", "night"],
            }))
            .unwrap_or_default(),
        };
        let Some(res) = entity_to_discovered(&blueair) else {
            panic!("blueair fan should map");
        };
        assert_eq!(res.kind, ResourceKind::Appliance);
        assert_eq!(res.state["appliance_type"], "air_purifier");
        assert_eq!(res.state["percentage"], 66);
        assert_eq!(res.state["preset_mode"], "auto");

        let frigidaire = HaStateObject {
            entity_id: "humidifier.basement_frigidaire".into(),
            state: "on".into(),
            attributes: serde_json::from_value(json!({
                "friendly_name": "Basement Dehumidifier",
                "device_class": "dehumidifier",
                "humidity": 45,
                "current_humidity": 52,
                "min_humidity": 35,
                "max_humidity": 85,
                "mode": "normal",
                "available_modes": ["normal", "continuous"],
            }))
            .unwrap_or_default(),
        };
        let Some(dehum) = entity_to_discovered(&frigidaire) else {
            panic!("frigidaire dehumidifier should map");
        };
        assert_eq!(dehum.kind, ResourceKind::Appliance);
        assert_eq!(dehum.state["appliance_type"], "dehumidifier");
        assert_eq!(dehum.state["target_humidity"], 45);
        assert_eq!(dehum.state["current_humidity"], 52);

        // High-signal bucket full alert maps; noisy diagnostic sensor is skipped
        let bucket = HaStateObject {
            entity_id: "binary_sensor.basement_dehumidifier_water_tank_full".into(),
            state: "off".into(),
            attributes: serde_json::from_value(json!({
                "friendly_name": "Basement Dehumidifier Bucket Full",
            }))
            .unwrap_or_default(),
        };
        assert!(entity_to_discovered(&bucket).is_some());

        let noisy = HaStateObject {
            entity_id: "sensor.ha_uptime_seconds".into(),
            state: "12345".into(),
            attributes: serde_json::Map::new(),
        };
        assert!(entity_to_discovered(&noisy).is_none());
    }
}
