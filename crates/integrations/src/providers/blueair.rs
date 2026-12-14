//! Native Blueair Air Purifier provider (AWS BlueCloud + Legacy fallback).
//!
//! Uses Sentinel's encrypted vault for credentials and drives the local `blueair-api`
//! runtime over stdin/stdout JSON so credentials never appear in process arguments or logs.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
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

const BLUEAIR_HELPER_PY: &str = r#"
import asyncio
import json
import sys
import aiohttp
from blueair_api import get_aws_devices, get_devices

def normalize_aws_device(dev):
    count = max(1, int(getattr(dev, "fan_speed_count", 100) or 100))
    raw_speed = getattr(dev, "fan_speed", None)
    if raw_speed is None:
        raw_speed = getattr(dev, "fan_speed_0", None)
    pct = None
    if raw_speed is not None:
        pct = max(0, min(100, round((float(raw_speed) / float(count)) * 100.0)))
    standby = bool(getattr(dev, "standby", False))
    on = not standby
    auto_mode = bool(getattr(dev, "fan_auto_mode", False))
    night_mode = bool(getattr(dev, "night_mode", False))
    preset_mode = "night" if night_mode else ("auto" if auto_mode else "manual")
    wifi_ok = getattr(dev, "wifi_working", True)
    return {
        "uuid": str(dev.uuid),
        "name": str(dev.name or dev.model_name or "Blueair Purifier"),
        "model": str(getattr(dev, "model_name", None) or getattr(dev, "sku", None) or getattr(dev, "type_name", None) or "Blueair"),
        "firmware": getattr(dev, "overall_firmware", None) or getattr(dev, "firmware", None),
        "mac": getattr(dev, "mac", None),
        "reachable": True if wifi_ok is None else bool(wifi_ok),
        "on": on,
        "percentage": pct,
        "preset_mode": preset_mode,
        "preset_modes": ["auto", "night", "manual"],
        "pm25": getattr(dev, "pm2_5", None),
        "pm1": getattr(dev, "pm1", None),
        "pm10": getattr(dev, "pm10", None),
        "voc": getattr(dev, "total_voc", None) if getattr(dev, "total_voc", None) is not None else getattr(dev, "voc", None),
        "temperature": getattr(dev, "temperature", None),
        "humidity": getattr(dev, "humidity", None),
        "filter_usage_pct": getattr(dev, "filter_usage_percentage", None),
        "brightness": getattr(dev, "brightness", None),
        "child_lock": getattr(dev, "child_lock", None),
        "germ_shield": getattr(dev, "germ_shield", None),
        "api_kind": "aws",
    }

def normalize_legacy_device(dev):
    raw_speed = getattr(dev, "fan_speed", None)
    speed_int = int(raw_speed) if raw_speed is not None else 0
    on = speed_int > 0
    pct = max(0, min(100, round((speed_int / 3.0) * 100.0)))
    auto_mode = str(getattr(dev, "fan_mode", "") or "").lower() == "auto"
    night_mode = bool(getattr(dev, "night_mode", False))
    preset_mode = "night" if night_mode else ("auto" if auto_mode else "manual")
    return {
        "uuid": str(dev.uuid),
        "name": str(dev.name or "Blueair Purifier"),
        "model": str(getattr(dev, "compatibility", None) or "Blueair"),
        "firmware": getattr(dev, "firmware", None),
        "mac": getattr(dev, "mac", None),
        "reachable": True,
        "on": on,
        "percentage": pct,
        "preset_mode": preset_mode,
        "preset_modes": ["auto", "night", "manual"],
        "pm25": getattr(dev, "pm25", None),
        "pm1": None,
        "pm10": getattr(dev, "pm10", None),
        "voc": getattr(dev, "voc", None),
        "temperature": getattr(dev, "temperature", None),
        "humidity": getattr(dev, "humidity", None),
        "filter_usage_pct": None,
        "brightness": getattr(dev, "brightness", None),
        "child_lock": getattr(dev, "child_lock", None),
        "germ_shield": None,
        "api_kind": "legacy",
    }

async def run():
    req = json.loads(sys.stdin.read())
    op = req["op"]
    email = req["email"]
    password = req["password"]
    region = (req.get("region") or "us").lower()

    timeout = aiohttp.ClientTimeout(total=25)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        aws_devices = []
        legacy_devices = []
        aws_err = None
        try:
            _, aws_devices = await get_aws_devices(username=email, password=password, region=region, client_session=session)
        except Exception as exc:
            aws_err = str(exc)

        if not aws_devices:
            try:
                _, legacy_devices = await get_devices(username=email, password=password, client_session=session)
            except Exception as leg_exc:
                if aws_err:
                    raise RuntimeError(f"Blueair login failed: {aws_err}") from leg_exc
                raise

        if op == "sync":
            out = []
            for d in aws_devices:
                await d.refresh()
                out.append(normalize_aws_device(d))
            for d in legacy_devices:
                await d.refresh()
                out.append(normalize_legacy_device(d))
            print(json.dumps({"ok": True, "devices": out}))
            return

        if op == "command":
            target_id = req["device_id"]
            cmd = req["command"]
            payload = req.get("input") or {}

            for d in aws_devices:
                if str(d.uuid) != str(target_id):
                    continue
                await d.refresh()
                count = max(1, int(getattr(d, "fan_speed_count", 100) or 100))
                if cmd == "switch.set_state":
                    on = bool(payload.get("on", True))
                    await d.set_standby(not on)
                elif cmd == "appliance.control":
                    action = str(payload.get("action", "")).lower()
                    if action in ("start", "power_on"):
                        await d.set_standby(False)
                    elif action in ("stop", "pause", "power_off"):
                        await d.set_standby(True)
                    elif action == "set_percentage":
                        pct = max(0, min(100, int(round(float(payload.get("percentage", 50))))))
                        if pct <= 0:
                            await d.set_standby(True)
                        else:
                            if getattr(d, "standby", False):
                                await d.set_standby(False)
                            if getattr(d, "fan_auto_mode", False):
                                await d.set_fan_auto_mode(False)
                            if getattr(d, "night_mode", False):
                                await d.set_night_mode(False)
                            wire = max(1, min(count, int(round((pct / 100.0) * count))))
                            await d.set_fan_speed(wire)
                    elif action == "set_preset_mode":
                        mode = str(payload.get("mode") or payload.get("preset_mode") or "auto").lower()
                        if getattr(d, "standby", False):
                            await d.set_standby(False)
                        if mode == "auto":
                            if getattr(d, "night_mode", False):
                                await d.set_night_mode(False)
                            await d.set_fan_auto_mode(True)
                        elif mode == "night":
                            if getattr(d, "fan_auto_mode", False):
                                await d.set_fan_auto_mode(False)
                            await d.set_night_mode(True)
                        else:
                            if getattr(d, "fan_auto_mode", False):
                                await d.set_fan_auto_mode(False)
                            if getattr(d, "night_mode", False):
                                await d.set_night_mode(False)
                await d.refresh()
                print(json.dumps({"ok": True, "device": normalize_aws_device(d)}))
                return

            for d in legacy_devices:
                if str(d.uuid) != str(target_id):
                    continue
                await d.refresh()
                if cmd == "switch.set_state":
                    on = bool(payload.get("on", True))
                    await d.set_fan_speed("1" if on else "0")
                elif cmd == "appliance.control":
                    action = str(payload.get("action", "")).lower()
                    if action in ("start", "power_on"):
                        await d.set_fan_speed("1")
                    elif action in ("stop", "pause", "power_off"):
                        await d.set_fan_speed("0")
                    elif action == "set_percentage":
                        pct = max(0, min(100, int(round(float(payload.get("percentage", 50))))))
                        gear = 0 if pct <= 0 else (1 if pct <= 35 else (2 if pct <= 70 else 3))
                        await d.set_fan_speed(str(gear))
                    elif action == "set_preset_mode":
                        mode = str(payload.get("mode") or "auto").lower()
                        if mode == "auto":
                            await d.set_fan_mode("auto")
                        else:
                            await d.set_fan_mode("manual")
                await d.refresh()
                print(json.dumps({"ok": True, "device": normalize_legacy_device(d)}))
                return

            raise RuntimeError(f"Blueair device {target_id} not found on account")

try:
    asyncio.run(run())
except Exception as err:
    print(json.dumps({"ok": False, "error": str(err)}))
    sys.exit(1)
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BlueairConfig {
    email: String,
    password: String,
    #[serde(default = "default_region")]
    region: String,
    #[serde(default = "default_poll_secs")]
    poll_interval_secs: u64,
}

fn default_region() -> String {
    "us".into()
}

fn default_poll_secs() -> u64 {
    60
}

#[derive(Debug, Clone, Deserialize)]
struct BlueairDevicePayload {
    uuid: String,
    name: String,
    model: String,
    firmware: Option<String>,
    mac: Option<String>,
    reachable: bool,
    on: bool,
    percentage: Option<i64>,
    preset_mode: Option<String>,
    preset_modes: Vec<String>,
    pm25: Option<f64>,
    pm1: Option<f64>,
    pm10: Option<f64>,
    voc: Option<f64>,
    temperature: Option<f64>,
    humidity: Option<f64>,
    filter_usage_pct: Option<f64>,
    brightness: Option<i64>,
    child_lock: Option<bool>,
    germ_shield: Option<bool>,
    api_kind: String,
}

pub(crate) fn resolve_python_bin() -> PathBuf {
    if let Ok(explicit) = std::env::var("SENTINEL_PYTHON_BIN")
        && !explicit.trim().is_empty()
    {
        return PathBuf::from(explicit);
    }
    if let Ok(home) = std::env::var("HOME") {
        let venv_py = PathBuf::from(home).join(".local/share/homeassistant-venv/bin/python");
        if venv_py.exists() {
            return venv_py;
        }
    }
    PathBuf::from("python3")
}

pub(crate) async fn run_python_helper(script: &str, payload: &Value) -> IntegrationResult<Value> {
    let py_bin = resolve_python_bin();
    let mut child = Command::new(&py_bin)
        .arg("-c")
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            IntegrationError::ConnectionFailed(format!(
                "Failed to launch Python helper ({}): {e}",
                py_bin.display()
            ))
        })?;

    if let Some(mut stdin) = child.stdin.take() {
        let bytes = serde_json::to_vec(payload)
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        stdin
            .write_all(&bytes)
            .await
            .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;
        drop(stdin);
    }

    let output = tokio::time::timeout(Duration::from_secs(40), child.wait_with_output())
        .await
        .map_err(|_| IntegrationError::ConnectionFailed("Cloud API request timed out".into()))?
        .map_err(|e| IntegrationError::ConnectionFailed(e.to_string()))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if let Ok(parsed) = serde_json::from_str::<Value>(&stdout) {
        if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
            return Ok(parsed);
        }
        let msg = parsed
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Unknown cloud error");
        let lower = msg.to_ascii_lowercase();
        if lower.contains("auth")
            || lower.contains("login")
            || lower.contains("password")
            || lower.contains("401")
            || lower.contains("403")
        {
            return Err(IntegrationError::AuthFailed(msg.to_string()));
        }
        return Err(IntegrationError::Upstream(msg.to_string()));
    }

    Err(IntegrationError::Upstream(if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("Helper exited with status {}", output.status)
    }))
}

fn device_to_state(dev: &BlueairDevicePayload) -> Value {
    let program = dev
        .preset_mode
        .as_deref()
        .filter(|m| *m != "manual")
        .map(str::to_string)
        .or_else(|| dev.percentage.map(|p| format!("{p}% speed")));
    json!({
        "on": dev.on,
        "reachable": dev.reachable,
        "operation_state": if dev.on { "running" } else { "idle" },
        "appliance_type": "air_purifier",
        "percentage": dev.percentage,
        "preset_mode": dev.preset_mode,
        "preset_modes": dev.preset_modes,
        "program_name": program,
        "pm25": dev.pm25,
        "pm1": dev.pm1,
        "pm10": dev.pm10,
        "voc": dev.voc,
        "temperature": dev.temperature,
        "humidity": dev.humidity,
        "filter_usage_pct": dev.filter_usage_pct,
        "brightness": dev.brightness,
        "child_lock": dev.child_lock,
        "germ_shield": dev.germ_shield,
        "api_kind": dev.api_kind,
    })
}

fn device_to_discovered(dev: &BlueairDevicePayload) -> DiscoveredResource {
    let mut metadata = BTreeMap::new();
    if let Some(ref mac) = dev.mac {
        metadata.insert("mac".into(), Value::String(mac.clone()));
    }
    metadata.insert("blueair_api".into(), Value::String(dev.api_kind.clone()));

    let mut caps = vec![
        Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
        Capability::new(CapabilityKind::ApplianceControl).with_commands(["appliance.control"]),
        Capability::new(CapabilityKind::AirQualitySensing),
        Capability::new(CapabilityKind::HealthReporting),
    ];
    if dev.temperature.is_some() {
        caps.push(Capability::new(CapabilityKind::TemperatureSensing));
    }
    if dev.humidity.is_some() {
        caps.push(Capability::new(CapabilityKind::HumiditySensing));
    }

    DiscoveredResource {
        external_id: dev.uuid.clone(),
        name: dev.name.clone(),
        kind: ResourceKind::Appliance,
        manufacturer: Some("Blueair".into()),
        model: Some(dev.model.clone()),
        firmware_version: dev.firmware.clone(),
        health: if dev.reachable {
            ResourceHealth::Healthy
        } else {
            ResourceHealth::Unreachable
        },
        default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
        capabilities: caps,
        state: device_to_state(dev),
        metadata,
    }
}

#[derive(Debug, Default, Clone)]
pub struct BlueairProvider;

impl BlueairProvider {
    #[must_use]
    pub fn new() -> Self {
        Self
    }
}

#[async_trait]
impl IntegrationProvider for BlueairProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "blueair".into(),
            display_name: "Blueair Air Purifiers".into(),
            description: "Native Blueair integration for Blue Pure Max, HealthProtect, DustMagnet, and Classic purifiers with fan speed, Auto/Night mode, PM2.5, VOC, and filter tracking.".into(),
            config_schema: json!({
                "type": "object",
                "required": ["email", "password"],
                "properties": {
                    "email": { "type": "string", "title": "Blueair Account Email" },
                    "password": { "type": "string", "format": "password", "title": "Blueair Account Password" },
                    "region": { "type": "string", "enum": ["us", "eu", "au", "cn"], "default": "us", "title": "Account Region" }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::ApplianceControl,
                CapabilityKind::AirQualitySensing,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::HumiditySensing,
                CapabilityKind::HealthReporting,
            ],
            available_commands: vec!["switch.set_state".into(), "appliance.control".into()],
            ui_schema: json!({
                "category": "climate",
                "submit_label": "Connect Blueair",
                "supports_test_connection": true,
                "fields": [
                    { "key": "email", "label": "Blueair Account Email", "type": "email", "required": true },
                    { "key": "password", "label": "Blueair Account Password", "type": "password", "required": true },
                    { "key": "region", "label": "Account Region", "type": "select", "options": ["us", "eu", "au", "cn"], "default": "us" }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "blueair_form".into(),
                title: "Sign In with Blueair Account".into(),
                description: "Authenticate with your Blueair app credentials to monitor PM2.5, VOC, filter usage, and fan speeds.".into(),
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
                ui_schema: json!({ "submit_label": "Connect Blueair" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![
                "Power On/Off, Fan Speed %, Auto & Night presets".into(),
                "Live PM2.5, PM10, VOC, humidity, and filter life %".into(),
                "Clock, Sunrise & Sunset schedules".into(),
            ],
            capabilities_published_to_apple_home: vec![
                "Power control bridgeable to Apple Home via Sentinel".into(),
            ],
            vendor_app_dependencies: vec![
                "Sign in with your Blueair mobile app email and password.".into(),
            ],
            execution_locality: ExecutionLocality::CloudRequired,
            parity_and_limitations: vec![
                "Uses Blueair's AWS BlueCloud & legacy APIs; credentials are encrypted at rest in Sentinel's vault.".into(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "outbound".into(),
                protocol: "TCP".into(),
                port: "443".into(),
                multicast: false,
                target: "Blueair Gigya & AWS BlueCloud API".into(),
                purpose: "Blueair purifier telemetry and control".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        let cfg: BlueairConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        if cfg.email.trim().is_empty() || cfg.password.is_empty() {
            return Err(IntegrationError::InvalidConfig(
                "Blueair email and password are required".into(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let cfg: BlueairConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let res = run_python_helper(
            BLUEAIR_HELPER_PY,
            &json!({
                "op": "sync",
                "email": cfg.email.trim(),
                "password": cfg.password,
                "region": cfg.region,
            }),
        )
        .await?;

        let devices: Vec<BlueairDevicePayload> =
            serde_json::from_value(res.get("devices").cloned().unwrap_or_else(|| json!([])))
                .map_err(|e| {
                    IntegrationError::Upstream(format!("Invalid Blueair response: {e}"))
                })?;

        Ok(devices.iter().map(device_to_discovered).collect())
    }

    async fn subscribe_events(
        &self,
        instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let cfg: BlueairConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let secs = cfg.poll_interval_secs.clamp(30, 600);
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
                                    event_type: "blueair.state.updated".into(),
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
                            tracing::warn!(error = %err, "Blueair periodic poll failed");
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
        let cfg: BlueairConfig = serde_json::from_value(config.clone())
            .map_err(|e| IntegrationError::InvalidConfig(e.to_string()))?;
        let res = run_python_helper(
            BLUEAIR_HELPER_PY,
            &json!({
                "op": "command",
                "email": cfg.email.trim(),
                "password": cfg.password,
                "region": cfg.region,
                "device_id": external_resource_id,
                "command": command_name,
                "input": input,
            }),
        )
        .await?;

        let state_patch = res
            .get("device")
            .and_then(|v| serde_json::from_value::<BlueairDevicePayload>(v.clone()).ok())
            .map(|d| device_to_state(&d));

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch,
            output: json!({ "ok": true }),
        })
    }
}
