//! Native Frigidaire Smart Appliance provider (Dehumidifiers & Air Conditioners).
//!
//! Uses Sentinel's encrypted vault for credentials, persists session tokens locally
//! via `JsonFileSessionStore` to avoid Electrolux/Frigidaire session caps and 429s,
//! and maps dehumidifiers and ACs to native Sentinel controls and schedules.

use std::collections::BTreeMap;
use std::path::PathBuf;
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
use crate::providers::blueair::run_python_helper;

const FRIGIDAIRE_HELPER_PY: &str = r#"
import asyncio
import json
import os
import sys
from frigidaire import AsyncFrigidaire, PasswordBackend, JsonFileSessionStore, Mode, FanSpeed, Unit, ApplianceState, Destination

def enum_str(val):
    if val is None:
        return None
    return str(getattr(val, "value", val))

def normalize_appliance(app):
    dest = app._resolve_destination() if hasattr(app, "_resolve_destination") else None
    is_ac = dest == Destination.AIR_CONDITIONER or (app.target_temperature is not None and app.target_humidity is None)
    state_enum = app.state
    on = state_enum == ApplianceState.RUNNING
    conn = str(getattr(app, "connection_state", "") or "").lower()
    reachable = conn != "disconnected"
    mode_val = (enum_str(app.mode) or ("off" if not on else ("cool" if is_ac else "dry"))).lower()
    fan_val = (enum_str(app.fan_speed) or "auto").lower()
    return {
        "appliance_id": str(app.appliance_id),
        "name": str(app.nickname or app.appliance_type or "Frigidaire"),
        "model": str(app.appliance_type or "Frigidaire"),
        "kind": "ac" if is_ac else "dehumidifier",
        "reachable": reachable,
        "on": on,
        "mode": mode_val,
        "fan_speed": fan_val,
        "ambient_temp_f": app.ambient_temperature,
        "target_temp_f": app.target_temperature,
        "current_humidity": app.humidity,
        "target_humidity": app.target_humidity,
        "bucket_full": bool(app.bucket_full) if app.bucket_full is not None else False,
        "filter_needs_attention": bool(app.filter_needs_attention) if app.filter_needs_attention is not None else False,
        "compressor_running": bool(app.compressor_running) if app.compressor_running is not None else False,
        "sleep_mode": bool(app.sleep_mode) if app.sleep_mode is not None else False,
        "clean_air_mode": bool(app.clean_air_mode) if app.clean_air_mode is not None else False,
        "pm25": app.pm25,
    }

def parse_mode(raw):
    key = str(raw or "").strip().lower()
    mapping = {
        "off": Mode.OFF,
        "cool": Mode.COOL,
        "heat": Mode.HEAT,
        "fan": Mode.FAN,
        "fanonly": Mode.FAN,
        "eco": Mode.ECO,
        "auto": Mode.AUTO,
        "dry": Mode.DRY,
        "continuous": Mode.CONTINUOUS,
        "quiet": Mode.QUIET,
        "smart": Mode.SMART,
    }
    return mapping.get(key)

async def run():
    req = json.loads(sys.stdin.read())
    op = req["op"]
    email = req["email"]
    password = req["password"]
    country = req.get("country_code") or "US"
    session_path = req["session_path"]
    os.makedirs(os.path.dirname(session_path), exist_ok=True)

    store = JsonFileSessionStore(session_path)
    backend = PasswordBackend(email, password, country_code=country, session_store=store)
    client = AsyncFrigidaire(backend)
    try:
        await client.connect()
        appliances = await client.get_appliances()

        if op == "sync":
            print(json.dumps({"ok": True, "appliances": [normalize_appliance(a) for a in appliances]}))
            return

        if op == "command":
            target_id = str(req["device_id"])
            cmd = req["command"]
            payload = req.get("input") or {}
            target = next((a for a in appliances if str(a.appliance_id) == target_id), None)
            if target is None:
                raise RuntimeError(f"Frigidaire appliance {target_id} not found on account")

            if cmd == "switch.set_state":
                await client.set_power(target, bool(payload.get("on", True)))
            elif cmd == "climate.set_target_temperature":
                temp_f = payload.get("target_temp_f")
                if temp_f is None and payload.get("target_temp_c") is not None:
                    temp_f = float(payload["target_temp_c"]) * 9.0 / 5.0 + 32.0
                if temp_f is None:
                    raise ValueError("target_temp_f required")
                await client.set_temperature(target, int(round(float(temp_f))), Unit.FAHRENHEIT)
            elif cmd == "climate.set_mode":
                mode_raw = str(payload.get("mode", "")).lower()
                if mode_raw == "off":
                    await client.set_power(target, False)
                else:
                    m = parse_mode(mode_raw)
                    if m is None:
                        raise ValueError(f"Unsupported mode {mode_raw}")
                    await client.set_mode(target, m)
            elif cmd == "appliance.control":
                action = str(payload.get("action", "")).lower()
                if action in ("start", "power_on"):
                    await client.set_power(target, True)
                elif action in ("stop", "pause", "power_off"):
                    await client.set_power(target, False)
                elif action == "set_humidity":
                    hum = int(round(float(payload.get("humidity") or payload.get("target_humidity") or 50)))
                    hum = max(35, min(85, hum))
                    await client.set_humidity(target, hum)
                elif action == "set_mode":
                    m = parse_mode(payload.get("mode") or payload.get("program"))
                    if m is None:
                        raise ValueError("Unsupported Frigidaire mode")
                    if m == Mode.OFF:
                        await client.set_power(target, False)
                    else:
                        await client.set_mode(target, m)
                elif action == "set_fan_speed":
                    fs = str(payload.get("fan_speed", "auto")).lower()
                    fs_map = {"low": FanSpeed.LOW, "medium": FanSpeed.MEDIUM, "middle": FanSpeed.MEDIUM, "high": FanSpeed.HIGH, "auto": FanSpeed.AUTO}
                    if fs in fs_map:
                        await client.set_fan_speed(target, fs_map[fs])
            refreshed = await client.refresh(target)
            print(json.dumps({"ok": True, "appliance": normalize_appliance(refreshed)}))
    finally:
        await client.close()

try:
    asyncio.run(run())
except Exception as err:
    print(json.dumps({"ok": False, "error": str(err)}))
    sys.exit(1)
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FrigidaireConfig {
    email: String,
    password: String,
    #[serde(default = "default_country")]
    country_code: String,
    #[serde(default = "default_poll_secs")]
    poll_interval_secs: u64,
}

fn default_country() -> String {
    "US".into()
}

fn default_poll_secs() -> u64 {
    90
}

#[derive(Debug, Clone, Deserialize)]
struct FrigidaireAppliancePayload {
    appliance_id: String,
    name: String,
    model: String,
    kind: String,
    reachable: bool,
    on: bool,
    mode: String,
    fan_speed: String,
    ambient_temp_f: Option<f64>,
    target_temp_f: Option<f64>,
    current_humidity: Option<f64>,
    target_humidity: Option<f64>,
    bucket_full: bool,
    filter_needs_attention: bool,
    compressor_running: bool,
    sleep_mode: bool,
    clean_air_mode: bool,
    pm25: Option<f64>,
}

fn session_store_path(instance_id: IntegrationInstanceId) -> String {
    let base = std::env::var("HOME")
        .map(|h| PathBuf::from(h).join(".local/share/sentinel"))
        .unwrap_or_else(|_| PathBuf::from("/tmp/sentinel"));
    base.join(format!("frigidaire-session-{instance_id}.json"))
        .to_string_lossy()
        .to_string()
}

fn appliance_to_state(app: &FrigidaireAppliancePayload) -> Value {
    if app.kind == "ac" {
        let norm_mode = match app.mode.as_str() {
            "cool" | "dry" => "cool",
            "heat" => "heat",
            "eco" | "auto" | "smart" => "auto",
            _ if !app.on => "off",
            _ => "cool",
        };
        json!({
            "on": app.on,
            "reachable": app.reachable,
            "current_temp_f": app.ambient_temp_f,
            "target_temp_f": app.target_temp_f,
            "mode": norm_mode,
            "frigidaire_mode": app.mode,
            "hvac_state": if app.compressor_running { "cooling" } else { "idle" },
            "humidity_pct": app.current_humidity,
            "fan_speed": app.fan_speed,
            "sleep_mode": app.sleep_mode,
            "clean_air_mode": app.clean_air_mode,
            "filter_needs_attention": app.filter_needs_attention,
        })
    } else {
        json!({
            "on": app.on,
            "reachable": app.reachable,
            "operation_state": if app.on { "running" } else { "idle" },
            "appliance_type": "dehumidifier",
            "mode": app.mode,
            "available_modes": ["dry", "continuous", "quiet"],
            "current_humidity": app.current_humidity,
            "target_humidity": app.target_humidity,
            "min_humidity": 35,
            "max_humidity": 85,
            "bucket_full": app.bucket_full,
            "door_open": app.bucket_full,
            "filter_needs_attention": app.filter_needs_attention,
            "fan_speed": app.fan_speed,
            "pm25": app.pm25,
            "program_name": app.target_humidity.map(|h| format!("Target {}% RH", h.round() as i64)),
        })
    }
}

fn appliance_to_discovered(app: &FrigidaireAppliancePayload) -> DiscoveredResource {
    let mut metadata = BTreeMap::new();
    metadata.insert("frigidaire_kind".into(), Value::String(app.kind.clone()));

    let (kind, caps, default_apple_home_mode) = if app.kind == "ac" {
        (
            ResourceKind::Thermostat,
            vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::ClimateControl)
                    .with_commands(["climate.set_mode", "climate.set_target_temperature"]),
                Capability::new(CapabilityKind::TemperatureSensing),
                Capability::new(CapabilityKind::HealthReporting),
            ],
            AppleHomeMode::NotApplicable,
        )
    } else {
        (
            ResourceKind::Appliance,
            vec![
                Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                Capability::new(CapabilityKind::ApplianceControl)
                    .with_commands(["appliance.control"]),
                Capability::new(CapabilityKind::HumiditySensing),
                Capability::new(CapabilityKind::HealthReporting),
            ],
            AppleHomeMode::EligibleNotPublished,
        )
    };

    DiscoveredResource {
        external_id: app.appliance_id.clone(),
        name: app.name.clone(),
        kind,
        manufacturer: Some("Frigidaire".into()),
        model: Some(app.model.clone()),
        firmware_version: None,
        health: if app.reachable {
            ResourceHealth::Healthy
        } else {
            ResourceHealth::Unreachable
        },
        default_apple_home_mode,
        capabilities: caps,
        state: appliance_to_state(app),
        metadata,
    }
}

#[derive(Debug, Default, Clone)]
pub struct FrigidaireProvider;

impl FrigidaireProvider {
    #[must_use]
    pub fn new() -> Self {
        Self
    }
}

#[async_trait]
impl IntegrationProvider for FrigidaireProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "frigidaire".into(),
            display_name: "Frigidaire Smart Appliances".into(),
            description: "Native Frigidaire integration for Wi-Fi dehumidifiers and window/portable air conditioners with humidity targets, modes, temperature control, and bucket-full alerts.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["email", "password"],
                "properties": {
                    "email": { "type": "string", "title": "Frigidaire Account Email" },
                    "password": { "type": "string", "format": "password", "title": "Frigidaire Account Password" },
                    "country_code": { "type": "string", "default": "US", "title": "Country Code (ISO-2)" }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::ApplianceControl,
                CapabilityKind::ClimateControl,
                CapabilityKind::HumiditySensing,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "appliance.control".into(),
                "climate.set_mode".into(),
                "climate.set_target_temperature".into(),
            ],
            ui_schema: json!({
                "category": "climate",
                "submit_label": "Connect Frigidaire",
                "supports_test_connection": true,
                "fields": [
                    { "key": "email", "label": "Frigidaire Account Email", "type": "email", "required": true },
                    { "key": "password", "label": "Frigidaire Account Password", "type": "password", "required": true },
                    { "key": "country_code", "label": "Country Code (ISO-2)", "type": "text", "default": "US" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "frigidaire_form".into(),
                title: "Sign In with Frigidaire 2.0 Account".into(),
                description: "Connect Frigidaire dehumidifiers and air conditioners with locally cached session tokens.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "required": ["email", "password"],
                    "properties": {
                        "email": { "type": "string" },
                        "password": { "type": "string", "format": "password" }
                    }
                }),
                ui_schema: json!({ "submit_label": "Connect Frigidaire" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Dehumidifiers: power, target RH %, live humidity, Dry/Continuous/Quiet modes, bucket-full alerts".into(),
                "Air conditioners: power, target temperature, Cool/Eco/Fan/Auto modes".into(),
                "Clock, Sunrise & Sunset schedules".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Power control bridgeable to Apple Home via Sentinel".into(),
            ],
            vendor_app_dependencies: vec![
                "Sign in with your Frigidaire 2.0 app email and password.".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Caches your session token locally to respect Electrolux/Frigidaire rate limits.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "Electrolux / Frigidaire Cloud API".into(),
                purpose: "Frigidaire dehumidifier and AC telemetry and control".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: FrigidaireConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.email.trim().is_empty() || cfg.password.is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Frigidaire email and password are required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: FrigidaireConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let res = run_python_helper(
            FRIGIDAIRE_HELPER_PY,
            &json!({
                "op": "sync",
                "email": cfg.email.trim(),
                "password": cfg.password,
                "country_code": cfg.country_code,
                "session_path": session_store_path(instance_id),
            }),
        )
        .await?;

        let appliances: Vec<FrigidaireAppliancePayload> =
            serde_json::from_value(res.get("appliances").cloned().unwrap_or_else(|| json!([])))
                .map_err(|e| {
                    IntegrationError::Upstream(format!("Invalid Frigidaire response: {e}"))
                })?;

        Ok(appliances.iter().map(appliance_to_discovered).collect())
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: FrigidaireConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let secs = cfg.poll_interval_secs.clamp(45, 600);
        let mut interval = tokio::time::interval(Duration::from_secs(secs));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        interval.tick().await;

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = interval.tick() => {
                    match self.discover_and_sync(instance_id, config).await {
                        Ok(resources) => {
                            for r in resources {
                                let ev = ProviderEvent {
                                    external_resource_id: Some(r.external_id),
                                    event_type: "frigidaire.state.updated".into(),
                                    state_patch: Some(r.state),
                                    health: Some(r.health),
                                    payload: json!({ "name": r.name }),
                                };
                                if tx.send(ev).await.is_err() {
                                    return Ok(());
                                }
                            }
                        }
                        Err(err) => {
                            tracing::warn!(error = %err, "Frigidaire periodic poll failed");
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
        let cfg: FrigidaireConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let res = run_python_helper(
            FRIGIDAIRE_HELPER_PY,
            &json!({
                "op": "command",
                "email": cfg.email.trim(),
                "password": cfg.password,
                "country_code": cfg.country_code,
                "session_path": session_store_path(instance_id),
                "device_id": external_resource_id,
                "command": command_name,
                "input": input,
            }),
        )
        .await?;

        let state_patch = res
            .get("appliance")
            .and_then(|v| serde_json::from_value::<FrigidaireAppliancePayload>(v.clone()).ok())
            .map(|a| appliance_to_state(&a));

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch,
            output: json!({ "ok": true }),
        })
    }
}
