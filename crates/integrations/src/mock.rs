use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc};
use tokio_util::sync::CancellationToken;

use sentinel_core::{
    AppleHomeMode, Capability, CapabilityKind, DetectionKind, ExecutionLocality,
    IntegrationDescriptor, IntegrationInstanceId, MetricValue, NativeAppleHomeSupport,
    NetworkRequirement, ResourceHealth, ResourceKind, SetupFlowDescriptor, StreamSource,
    TelemetrySample, metrics,
};

use crate::contract::{
    CameraMediaProvider, DiscoveredResource, IntegrationError, IntegrationProvider,
    IntegrationResult, ProviderCommandResult, ProviderEvent, StreamEndpoint,
};

/// Minimal valid 1x1 JPEG bytes for deterministic offline snapshot testing.
const SYNTHETIC_JPEG: &[u8] = &[
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
    0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0A, 0x0C, 0x14, 0x0D, 0x0C, 0x0B, 0x0B, 0x0C, 0x19, 0x12,
    0x13, 0x0F, 0x14, 0x1D, 0x1A, 0x1F, 0x1E, 0x1D, 0x1A, 0x1C, 0x1C, 0x20, 0x24, 0x2E, 0x27, 0x20,
    0x22, 0x2C, 0x23, 0x1C, 0x1C, 0x28, 0x37, 0x29, 0x2C, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1F, 0x27,
    0x39, 0x3D, 0x38, 0x32, 0x3C, 0x2E, 0x33, 0x34, 0x32, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x01,
    0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xC4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0xFF, 0xDA, 0x00, 0x08,
    0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, 0x37, 0xFF, 0xD9,
];

/// Representative household infrastructure & device simulator for development, demos, and CI.
#[derive(Clone, Default)]
pub struct MockHouseholdProvider {
    states: Arc<RwLock<BTreeMap<String, Value>>>,
    telemetry_sink: Arc<std::sync::RwLock<Option<mpsc::Sender<TelemetrySample>>>>,
}

impl MockHouseholdProvider {
    #[must_use]
    pub fn new() -> Self {
        let mut init = BTreeMap::new();
        init.insert(
            "home-server-host".to_string(),
            json!({"online": true, "cpu_percent": 14.2, "memory_used_gb": 11.4, "memory_total_gb": 64.0, "uptime_hours": 812, "power_w": 85.0}),
        );
        init.insert(
            "nas-zfs-tank".to_string(),
            json!({"online": true, "used_tb": 14.2, "total_tb": 32.0, "pool_health": "ONLINE", "scrub_errors": 0}),
        );
        init.insert(
            "hallway-thermostat".to_string(),
            json!({"online": true, "temperature_c": 21.4, "target_c": 21.0, "humidity_pct": 46, "mode": "heat", "matter_direct": true}),
        );
        init.insert(
            "driveway-floodlight".to_string(),
            json!({"online": true, "on": false, "brightness": 85, "motion_detected": false}),
        );
        init.insert(
            "front-door-cam".to_string(),
            json!({"online": true, "recording": true, "motion_detected": false, "smart_detect": ["person", "package"], "status_led": true, "hdr": true}),
        );
        init.insert(
            "garage-contact-sensor".to_string(),
            json!({"online": true, "open": false, "temperature_c": 16.8, "battery_pct": 94}),
        );
        Self {
            states: Arc::new(RwLock::new(init)),
            telemetry_sink: Arc::new(std::sync::RwLock::new(None)),
        }
    }

    fn emit_telemetry(&self, sample: TelemetrySample) {
        if let Ok(guard) = self.telemetry_sink.read()
            && let Some(tx) = guard.as_ref()
        {
            let _ = tx.try_send(sample);
        }
    }
}

#[async_trait]
impl IntegrationProvider for MockHouseholdProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: "mock_household".to_string(),
            display_name: "Household Infrastructure Simulator".to_string(),
            description: "Deterministic local fixture providing compute nodes, storage pools, native Matter devices, and bridgeable security hardware for development and verification.".to_string(),
            config_schema: json!({
                "type": "object",
                "properties": {
                    "emit_interval_seconds": {
                        "type": "integer",
                        "minimum": 0,
                        "default": 0,
                        "description": "Optional interval for synthetic motion/telemetry events (0 disables periodic noise)."
                    }
                }
            }),
            supported_capabilities: vec![
                CapabilityKind::Streamable,
                CapabilityKind::Recordable,
                CapabilityKind::MotionSensing,
                CapabilityKind::Doorbell,
                CapabilityKind::MultiLens,
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ContactSensing,
                CapabilityKind::TemperatureSensing,
                CapabilityKind::EnergyMonitoring,
                CapabilityKind::BatteryMonitoring,
                CapabilityKind::StorageMonitoring,
                CapabilityKind::HealthReporting,
                CapabilityKind::Restartable,
            ],
            available_commands: vec![
                "switch.set_state".to_string(),
                "light.set_brightness".to_string(),
                "camera.set_privacy".to_string(),
                "camera.set_status_led".to_string(),
                "device.reboot".to_string(),
            ],
            ui_schema: json!({
                "category": "bridge",
                "submit_label": "Enable Simulator",
                "supports_test_connection": true,
                "fields": [
                    { "key": "emit_interval_seconds", "label": "Synthetic Event Interval (s)", "type": "number", "default": 0 }
                ]
            }),
            setup_flows: vec![SetupFlowDescriptor {
                id: "mock_household_form".into(),
                title: "Configure Mock Household".into(),
                description: "Deterministic fixture for local development and tests.".into(),
                flow_type: "form".into(),
                endpoint: Some("/api/v1/integrations".into()),
                method: Some("POST".into()),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "emit_interval_seconds": { "type": "integer", "minimum": 0, "default": 0 }
                    }
                }),
                ui_schema: json!({ "submit_label": "Enable Simulator" }),
            }],
            native_apple_home_compatibility: NativeAppleHomeSupport::Partial,
            capabilities_exposed_by_sentinel: vec![
                "Compute node & ZFS pool telemetry".to_string(),
                "Native Matter thermostat diagnostics without proxying".to_string(),
                "Simulated camera, doorbell, floodlight, and contact sensor".to_string(),
            ],
            capabilities_published_to_apple_home: vec![
                "Bridgeable cameras, floodlights, and contact sensors only".to_string(),
            ],
            vendor_app_dependencies: vec!["None (local simulator)".to_string()],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![
                "Deterministic fixture intended for local development, tests, and demos.".to_string(),
            ],
            network_requirements: vec![NetworkRequirement {
                direction: "local".into(),
                protocol: "in-process".into(),
                port: "none".into(),
                multicast: false,
                target: "loopback".into(),
                purpose: "Offline deterministic simulation with zero network egress".into(),
            }],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        if !config.is_object() {
            return Err(IntegrationError::InvalidConfig(
                "configuration must be a JSON object".to_string(),
            ));
        }
        Ok(())
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        let states = self.states.read().await;
        let get_state = |k: &str| states.get(k).cloned().unwrap_or_else(|| json!({}));

        if let Some(p) = get_state("home-server-host")
            .get("power_w")
            .and_then(Value::as_f64)
        {
            self.emit_telemetry(
                TelemetrySample::new("mock_household", metrics::POWER_W, MetricValue::Number(p))
                    .with_integration_instance_id(_instance_id.as_uuid())
                    .with_tag("external_id", "home-server-host"),
            );
        }

        Ok(vec![
            DiscoveredResource {
                external_id: "home-server-host".into(),
                name: "Home Server (Host)".into(),
                kind: ResourceKind::VirtualMachine,
                manufacturer: Some("Custom Homelab".into()),
                model: Some("Proxmox VE Node".into()),
                firmware_version: Some("8.3.1".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::HealthReporting),
                    Capability::new(CapabilityKind::NetworkConnectivity),
                    Capability::new(CapabilityKind::EnergyMonitoring),
                    Capability::new(CapabilityKind::Restartable).with_commands(["device.reboot"]),
                ],
                state: get_state("home-server-host"),
                metadata: BTreeMap::from([("role".into(), json!("household-compute"))]),
            },
            DiscoveredResource {
                external_id: "nas-zfs-tank".into(),
                name: "Household ZFS Tank".into(),
                kind: ResourceKind::StorageVolume,
                manufacturer: Some("OpenZFS".into()),
                model: Some("RAIDZ2 Pool".into()),
                firmware_version: Some("2.2.6".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NotApplicable,
                capabilities: vec![
                    Capability::new(CapabilityKind::StorageMonitoring),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get_state("nas-zfs-tank"),
                metadata: BTreeMap::from([("mount".into(), json!("/tank"))]),
            },
            DiscoveredResource {
                external_id: "hallway-thermostat".into(),
                name: "Hallway Thermostat".into(),
                kind: ResourceKind::PhysicalDevice,
                manufacturer: Some("Ecobee".into()),
                model: Some("Smart Thermostat Premium".into()),
                firmware_version: Some("4.9.1".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::NativeDirect,
                capabilities: vec![
                    Capability::new(CapabilityKind::TemperatureSensing),
                    Capability::new(CapabilityKind::HumiditySensing),
                    Capability::new(CapabilityKind::HealthReporting),
                ],
                state: get_state("hallway-thermostat"),
                metadata: BTreeMap::from([(
                    "apple_home_note".into(),
                    json!(
                        "Paired natively via HomeKit/Matter; Sentinel observes without proxying."
                    ),
                )]),
            },
            DiscoveredResource {
                external_id: "front-door-cam".into(),
                name: "Front Entry Doorbell".into(),
                kind: ResourceKind::Doorbell,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("G4 Doorbell Pro (Simulated)".into()),
                firmware_version: Some("4.73.88".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
                capabilities: vec![
                    Capability::new(CapabilityKind::Streamable)
                        .with_commands(["camera.set_privacy", "camera.set_status_led"]),
                    Capability::new(CapabilityKind::Recordable),
                    Capability::new(CapabilityKind::Doorbell).with_events(["doorbell.ring"]),
                    Capability::new(CapabilityKind::MultiLens),
                    Capability::new(CapabilityKind::MotionSensing)
                        .with_events(["motion.detected", "smart.detected"]),
                    Capability::new(CapabilityKind::TwoWayAudio),
                    Capability::new(CapabilityKind::Restartable).with_commands(["device.reboot"]),
                ],
                state: get_state("front-door-cam"),
                metadata: BTreeMap::from([
                    ("hksv_supported".into(), json!(true)),
                    (
                        "lenses".into(),
                        json!([
                            { "id": "main", "label": "Main Camera", "default": true },
                            { "id": "package", "label": "Package Camera", "default": false }
                        ]),
                    ),
                ]),
            },
            DiscoveredResource {
                external_id: "driveway-floodlight".into(),
                name: "Driveway Floodlight".into(),
                kind: ResourceKind::Floodlight,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("UP Floodlight (Simulated)".into()),
                firmware_version: Some("1.14.2".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
                capabilities: vec![
                    Capability::new(CapabilityKind::Switchable).with_commands(["switch.set_state"]),
                    Capability::new(CapabilityKind::Dimmable)
                        .with_commands(["light.set_brightness"]),
                    Capability::new(CapabilityKind::Floodlight),
                    Capability::new(CapabilityKind::MotionSensing).with_events(["motion.detected"]),
                ],
                state: get_state("driveway-floodlight"),
                metadata: BTreeMap::new(),
            },
            DiscoveredResource {
                external_id: "garage-contact-sensor".into(),
                name: "Garage Overhead Door Sensor".into(),
                kind: ResourceKind::Sensor,
                manufacturer: Some("Ubiquiti".into()),
                model: Some("UP Sense (Simulated)".into()),
                firmware_version: Some("1.3.0".into()),
                health: ResourceHealth::Healthy,
                default_apple_home_mode: AppleHomeMode::EligibleNotPublished,
                capabilities: vec![
                    Capability::new(CapabilityKind::ContactSensing)
                        .with_events(["contact.changed"]),
                    Capability::new(CapabilityKind::TemperatureSensing),
                    Capability::new(CapabilityKind::BatteryMonitoring),
                ],
                state: get_state("garage-contact-sensor"),
                metadata: BTreeMap::new(),
            },
        ])
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        config: &Value,
        tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        let interval_secs = config
            .get("emit_interval_seconds")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if interval_secs == 0 {
            cancel.cancelled().await;
            return Ok(());
        }
        let mut ticker = tokio::time::interval(Duration::from_secs(interval_secs.max(5)));
        let mut toggle = false;
        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = ticker.tick() => {
                    toggle = !toggle;
                    let kind = if toggle {
                        Some(DetectionKind::Person)
                    } else {
                        None
                    };
                    let detection_label = kind.as_ref().map_or("none", DetectionKind::as_str);
                    let ev = ProviderEvent {
                        external_resource_id: Some("front-door-cam".to_string()),
                        event_type: "motion.detected".to_string(),
                        state_patch: Some(json!({
                            "motion_detected": toggle,
                            "detection_kind": detection_label,
                        })),
                        health: Some(ResourceHealth::Healthy),
                        payload: json!({
                            "motion": toggle,
                            "detection_kind": detection_label,
                            "smart_detect_type": detection_label,
                            "detection_kinds": kind.as_ref().map(|k| vec![k.as_str()]).unwrap_or_default(),
                        }),
                    };
                    if let Some(k) = kind {
                        self.emit_telemetry(
                            TelemetrySample::new(
                                "mock_household",
                                metrics::CAMERA_DETECTION_COUNT,
                                MetricValue::Number(1.0),
                            )
                            .with_integration_instance_id(_instance_id.as_uuid())
                            .with_tag("external_id", "front-door-cam")
                            .with_tag("detection_kind", k.as_str()),
                        );
                    }
                    if tx.send(ev).await.is_err() {
                        break;
                    }
                }
            }
        }
        Ok(())
    }

    async fn execute_command(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        external_resource_id: &str,
        command_name: &str,
        input: &Value,
    ) -> IntegrationResult<ProviderCommandResult> {
        let mut states = self.states.write().await;
        let current = states
            .entry(external_resource_id.to_string())
            .or_insert_with(|| json!({}));

        let patch = match command_name {
            "switch.set_state" => {
                let on = input.get("on").and_then(Value::as_bool).ok_or_else(|| {
                    IntegrationError::InvalidConfig("missing boolean 'on'".into())
                })?;
                json!({"on": on})
            }
            "light.set_brightness" => {
                let level = input
                    .get("brightness")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig(
                            "missing integer 'brightness' (0..=100)".into(),
                        )
                    })?
                    .min(100);
                json!({"brightness": level, "on": level > 0})
            }
            "camera.set_privacy" => {
                let enabled = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig("missing boolean 'enabled'".into())
                    })?;
                json!({"privacy_mode": enabled})
            }
            "camera.set_status_led" => {
                let enabled = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| {
                        IntegrationError::InvalidConfig("missing boolean 'enabled'".into())
                    })?;
                json!({"status_led": enabled})
            }
            "device.reboot" => json!({"last_reboot_requested": true}),
            other => return Err(IntegrationError::UnsupportedCommand(other.to_string())),
        };

        if let (Some(base), Some(p)) = (current.as_object_mut(), patch.as_object()) {
            for (k, v) in p {
                base.insert(k.clone(), v.clone());
            }
        }

        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(patch.clone()),
            output: json!({"applied": patch, "resource": external_resource_id}),
        })
    }

    fn as_media_provider(&self) -> Option<&dyn CameraMediaProvider> {
        Some(self)
    }

    fn attach_telemetry_sink(&self, tx: mpsc::Sender<TelemetrySample>) {
        if let Ok(mut guard) = self.telemetry_sink.write() {
            *guard = Some(tx);
        }
    }
}

#[async_trait]
impl CameraMediaProvider for MockHouseholdProvider {
    async fn fetch_snapshot(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _external_resource_id: &str,
        _lens_id: &str,
    ) -> IntegrationResult<Vec<u8>> {
        Ok(SYNTHETIC_JPEG.to_vec())
    }

    async fn provision_stream(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        external_resource_id: &str,
        lens_id: &str,
        _quality: &str,
    ) -> IntegrationResult<StreamEndpoint> {
        let lens = if lens_id.trim().is_empty() {
            "main".to_string()
        } else {
            lens_id.trim().to_string()
        };
        Ok(StreamEndpoint {
            source: StreamSource::Rtsp {
                url: format!("rtsp://127.0.0.1:7447/mock/{external_resource_id}/{lens}"),
            },
            lens_id: lens,
            codec_video: "H264".into(),
            codec_audio: Some("AAC".into()),
            width: 1920,
            height: 1080,
            fps: 24,
        })
    }
}
