use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use chrono::{TimeZone, Utc};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::{Mutex, mpsc};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use sentinel_application::{AppService, RuntimeHub, RuntimeSignal, validate_json_schema};
use sentinel_core::{
    ActorContext, AppleHomeMode, Capability, CapabilityKind, CommandRequest, CommandStatus,
    CorrelationId, DomainError, ExecutionLocality, IntegrationDescriptor, IntegrationInstanceId,
    MetricValue, NativeAppleHomeSupport, NormalizedLanClient, ResourceHealth, ResourceKind,
    TelemetrySample, metrics,
};
use sentinel_homekit::HomeKitBridge;
use sentinel_integrations::{
    DiscoveredResource, IntegrationProvider, IntegrationRegistry, IntegrationResult,
    ProviderCommandResult, ProviderEvent, WeatherProvider,
};
use sentinel_storage::{
    Database, DatabaseConfig, MasterKey, SecretBox, Store, TelemetrySeriesQuery,
};

#[derive(Debug, Clone)]
struct RecordedCommand {
    external_id: String,
    command_name: String,
    input: Value,
}

#[derive(Clone)]
struct StubBusProvider {
    provider_key: String,
    resources: Vec<DiscoveredResource>,
    recorded: Arc<Mutex<Vec<RecordedCommand>>>,
}

impl StubBusProvider {
    fn new(provider_key: impl Into<String>, resources: Vec<DiscoveredResource>) -> Self {
        Self {
            provider_key: provider_key.into(),
            resources,
            recorded: Arc::new(Mutex::new(Vec::new())),
        }
    }

    async fn take_recorded(&self) -> Vec<RecordedCommand> {
        let mut guard = self.recorded.lock().await;
        std::mem::take(&mut *guard)
    }

    async fn count(&self) -> usize {
        self.recorded.lock().await.len()
    }
}

#[async_trait]
impl IntegrationProvider for StubBusProvider {
    fn descriptor(&self) -> IntegrationDescriptor {
        IntegrationDescriptor {
            provider_key: self.provider_key.clone(),
            display_name: format!("Stub {}", self.provider_key),
            description: "Deterministic offline provider stub for bus contract tests".into(),
            config_schema: json!({"type": "object"}),
            supported_capabilities: vec![
                CapabilityKind::Switchable,
                CapabilityKind::Dimmable,
                CapabilityKind::ColorControl,
                CapabilityKind::ClimateControl,
                CapabilityKind::ApplianceControl,
                CapabilityKind::SoundMachine,
                CapabilityKind::VehicleControl,
                CapabilityKind::Streamable,
            ],
            available_commands: vec![
                "switch.set_state".into(),
                "light.identify".into(),
                "light.set_label".into(),
                "light.set_room".into(),
                "climate.set_mode".into(),
                "climate.set_comfort_mode".into(),
                "appliance.control".into(),
                "vehicle.set_charge_limit".into(),
                "camera.set_hdr".into(),
                "mqtt.publish".into(),
            ],
            native_apple_home_compatibility: NativeAppleHomeSupport::None,
            capabilities_exposed_by_sentinel: vec![],
            capabilities_published_to_apple_home: vec![],
            vendor_app_dependencies: vec![],
            execution_locality: ExecutionLocality::FullyLocal,
            parity_and_limitations: vec![],
            network_requirements: vec![],
            ui_schema: json!({"category": "lighting"}),
            setup_flows: vec![],
        }
    }

    fn validate_config(&self, config: &Value) -> IntegrationResult<()> {
        if config.is_object() {
            Ok(())
        } else {
            Err(sentinel_integrations::IntegrationError::InvalidConfig(
                "expected object".into(),
            ))
        }
    }

    async fn discover_and_sync(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
    ) -> IntegrationResult<Vec<DiscoveredResource>> {
        Ok(self.resources.clone())
    }

    async fn subscribe_events(
        &self,
        _instance_id: IntegrationInstanceId,
        _config: &Value,
        _tx: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> IntegrationResult<()> {
        cancel.cancelled().await;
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
        self.recorded.lock().await.push(RecordedCommand {
            external_id: external_resource_id.to_string(),
            command_name: command_name.to_string(),
            input: input.clone(),
        });
        Ok(ProviderCommandResult {
            confirmed: true,
            state_patch: Some(json!({ "last_command": command_name })),
            output: json!({ "ok": true, "command": command_name }),
        })
    }
}

fn setup_app_with_registry(registry: IntegrationRegistry) -> (TempDir, AppService) {
    let dir = TempDir::new().unwrap_or_else(|e| panic!("create tempdir: {e}"));
    let db = Database::open(&DatabaseConfig::file(dir.path().join("sentinel.sqlite")))
        .unwrap_or_else(|e| panic!("open sqlite db: {e}"));
    let store = Store::new(db, SecretBox::new(MasterKey::generate()));
    let hk = HomeKitBridge::new(store.clone(), false, "ffmpeg");
    let app = AppService::new(store, Arc::new(registry), hk, 24);
    (dir, app)
}

fn make_command_request(
    resource_id: Option<sentinel_core::ResourceId>,
    command_name: &str,
    input: Value,
) -> CommandRequest {
    CommandRequest {
        command_name: command_name.to_string(),
        resource_id,
        input,
        idempotency_key: None,
        correlation_id: CorrelationId::new(),
        deadline_ms: Some(5_000),
        confirmation_token: None,
    }
}

fn multi_cap_device_resource() -> DiscoveredResource {
    DiscoveredResource {
        external_id: "test-multi-device".into(),
        name: "Test Multi-Capability Device".into(),
        kind: ResourceKind::PhysicalDevice,
        manufacturer: Some("Sentinel Test".into()),
        model: Some("Bus-Test-1".into()),
        firmware_version: Some("1.0.0".into()),
        health: ResourceHealth::Healthy,
        default_apple_home_mode: AppleHomeMode::NotApplicable,
        capabilities: vec![
            Capability::new(CapabilityKind::Switchable),
            Capability::new(CapabilityKind::Dimmable),
            Capability::new(CapabilityKind::ColorControl),
            Capability::new(CapabilityKind::ClimateControl),
            Capability::new(CapabilityKind::ApplianceControl),
            Capability::new(CapabilityKind::SoundMachine),
            Capability::new(CapabilityKind::VehicleControl),
            Capability::new(CapabilityKind::Streamable),
        ],
        state: json!({ "on": false }),
        metadata: BTreeMap::new(),
    }
}

#[tokio::test]
async fn strict_input_schema_rejects_invalid_payloads_with_validation_error() {
    let stub = Arc::new(StubBusProvider::new(
        "stub_bus",
        vec![multi_cap_device_resource()],
    ));
    let mut reg = IntegrationRegistry::new();
    reg.register(stub.clone());
    let (_dir, app) = setup_app_with_registry(reg);
    let actor = ActorContext::system("test");

    let inst = app
        .create_integration(&actor, "stub_bus".into(), "Stub".into(), true, json!({}))
        .await
        .unwrap_or_else(|e| panic!("create integration: {e}"));
    let resources = app
        .store()
        .list_resources_by_instance(inst.id)
        .await
        .unwrap_or_else(|e| panic!("list resources: {e}"));
    let rid = resources
        .first()
        .unwrap_or_else(|| panic!("expected synced resource"))
        .id;

    let invalid_cases: Vec<(&str, Option<sentinel_core::ResourceId>, Value, &str)> = vec![
        // Wrong field types
        (
            "switch.set_state",
            Some(rid),
            json!({ "on": "true" }),
            "string instead of boolean",
        ),
        (
            "light.set_brightness",
            Some(rid),
            json!({ "brightness": 50.5 }),
            "fractional float instead of integer",
        ),
        (
            "light.set_brightness",
            Some(rid),
            json!({ "brightness": "75" }),
            "string instead of integer",
        ),
        // Missing required fields
        (
            "switch.set_state",
            Some(rid),
            json!({}),
            "missing required 'on'",
        ),
        (
            "appliance.control",
            Some(rid),
            json!({ "volume": 50 }),
            "missing required 'action'",
        ),
        (
            "mqtt.publish",
            Some(rid),
            json!({ "topic": "home/test" }),
            "missing required 'payload'",
        ),
        (
            "climate.set_comfort_mode",
            Some(rid),
            json!({}),
            "missing required 'comfort_mode'",
        ),
        (
            "vehicle.set_charge_limit",
            Some(rid),
            json!({}),
            "missing required 'percent'",
        ),
        // Invalid enum values
        (
            "climate.set_mode",
            Some(rid),
            json!({ "mode": "turbo" }),
            "invalid climate mode enum",
        ),
        (
            "climate.set_comfort_mode",
            Some(rid),
            json!({ "comfort_mode": "vacation" }),
            "invalid comfort_mode enum",
        ),
        (
            "appliance.control",
            Some(rid),
            json!({ "action": "self_destruct" }),
            "invalid appliance action enum",
        ),
        (
            "camera.set_hdr",
            Some(rid),
            json!({ "mode": "vivid" }),
            "invalid camera HDR mode enum",
        ),
        // Out-of-range numbers
        (
            "light.set_brightness",
            Some(rid),
            json!({ "brightness": 101 }),
            "brightness > 100",
        ),
        (
            "light.set_brightness",
            Some(rid),
            json!({ "brightness": -1 }),
            "brightness < 0",
        ),
        (
            "light.identify",
            Some(rid),
            json!({ "duration_sec": 0.1 }),
            "duration_sec < 0.5",
        ),
        (
            "light.identify",
            Some(rid),
            json!({ "count": 11 }),
            "count > 10",
        ),
        (
            "vehicle.set_charge_limit",
            Some(rid),
            json!({ "percent": 49 }),
            "charge limit < 50",
        ),
        (
            "vehicle.set_charge_limit",
            Some(rid),
            json!({ "percent": 101 }),
            "charge limit > 100",
        ),
        (
            "mqtt.publish",
            Some(rid),
            json!({ "topic": "home/plug", "payload": "ON", "qos": 3 }),
            "mqtt qos > 2",
        ),
        // Unknown additionalProperties when additionalProperties: false
        (
            "switch.set_state",
            Some(rid),
            json!({ "on": true, "unexpected": 1 }),
            "extra property on switch.set_state",
        ),
        (
            "light.identify",
            Some(rid),
            json!({ "duration_sec": 2, "unknown_flag": true }),
            "extra property on light.identify",
        ),
        (
            "light.set_room",
            Some(rid),
            json!({ "room_name": "Kitchen", "extra": "nope" }),
            "extra property on light.set_room",
        ),
        (
            "light.set_label",
            Some(rid),
            json!({ "label": "Sconce", "extra": "nope" }),
            "extra property on light.set_label",
        ),
        (
            "appliance.control",
            Some(rid),
            json!({ "action": "set_volume", "volume": 40, "mystery": 1 }),
            "extra property on appliance.control",
        ),
        (
            "climate.set_comfort_mode",
            Some(rid),
            json!({ "comfort_mode": "sleep", "extra": true }),
            "extra property on climate.set_comfort_mode",
        ),
        // Invalid anyOf branches
        (
            "light.set_room",
            Some(rid),
            json!({ "clear_room": false }),
            "clear_room=false without room_name",
        ),
        (
            "light.set_room",
            Some(rid),
            json!({ "room_name": "" }),
            "empty room_name without clear_room=true",
        ),
        (
            "light.set_label",
            Some(rid),
            json!({}),
            "light.set_label missing both name and label",
        ),
        // Invalid uuid formats
        (
            "integration.sync",
            None,
            json!({ "integration_id": "not-a-valid-uuid" }),
            "invalid uuid on integration.sync",
        ),
        (
            "automation.trigger",
            None,
            json!({ "automation_id": "12345" }),
            "invalid uuid on automation.trigger",
        ),
    ];

    for (cmd_name, target_id, input, desc) in invalid_cases {
        let res = app
            .execute_command(&actor, make_command_request(target_id, cmd_name, input))
            .await;
        match res {
            Err(DomainError::Validation(_)) => {}
            other => {
                panic!("expected DomainError::Validation for {cmd_name} ({desc}), got {other:?}")
            }
        }
    }

    assert_eq!(
        stub.count().await,
        0,
        "provider must never be invoked when input_schema validation rejects a payload"
    );

    // Also verify strict ipv4 format rejection & acceptance on schema validator
    let ipv4_schema = json!({
        "type": "object",
        "required": ["ip"],
        "properties": {
            "ip": { "type": "string", "format": "ipv4" }
        },
        "additionalProperties": false
    });
    assert!(validate_json_schema(&ipv4_schema, &json!({ "ip": "192.168.1.42" })).is_ok());
    assert!(validate_json_schema(&ipv4_schema, &json!({ "ip": "999.168.1.42" })).is_err());
    assert!(validate_json_schema(&ipv4_schema, &json!({ "ip": "not-an-ip" })).is_err());
    assert!(validate_json_schema(&ipv4_schema, &json!({ "ip": "::1" })).is_err());
}

#[tokio::test]
async fn strict_input_schema_accepts_canonical_command_payloads() {
    let stub = Arc::new(StubBusProvider::new(
        "stub_bus",
        vec![multi_cap_device_resource()],
    ));
    let mut reg = IntegrationRegistry::new();
    reg.register(stub.clone());
    let (_dir, app) = setup_app_with_registry(reg);
    let actor = ActorContext::system("test");

    let inst = app
        .create_integration(&actor, "stub_bus".into(), "Stub".into(), true, json!({}))
        .await
        .unwrap_or_else(|e| panic!("create integration: {e}"));
    let resources = app
        .store()
        .list_resources_by_instance(inst.id)
        .await
        .unwrap_or_else(|e| panic!("list resources: {e}"));
    let rid = resources
        .first()
        .unwrap_or_else(|| panic!("expected synced resource"))
        .id;

    let valid_device_commands: Vec<(&str, Value)> = vec![
        ("light.identify", json!({})),
        ("light.identify", json!({ "duration_sec": 3.5, "count": 4 })),
        ("light.set_room", json!({ "room_name": "Living Room" })),
        ("light.set_room", json!({ "clear_room": true })),
        (
            "light.set_room",
            json!({ "room_name": "", "clear_room": true }),
        ),
        ("light.set_label", json!({ "name": "Floor Lamp" })),
        ("light.set_label", json!({ "label": "Bedside Sconce" })),
        (
            "appliance.control",
            json!({ "action": "set_volume", "volume": 45 }),
        ),
        (
            "appliance.control",
            json!({ "action": "set_sound", "sound": "ocean" }),
        ),
        (
            "appliance.control",
            json!({ "action": "play_favorite", "favorite_id": 2 }),
        ),
        (
            "appliance.control",
            json!({ "action": "set_color", "r": 255, "g": 150, "b": 60, "brightness": 55 }),
        ),
        (
            "climate.set_comfort_mode",
            json!({ "comfort_mode": "home" }),
        ),
        (
            "climate.set_comfort_mode",
            json!({ "comfort_mode": "sleep" }),
        ),
        (
            "climate.set_comfort_mode",
            json!({ "comfort_mode": "away" }),
        ),
        ("vehicle.set_charge_limit", json!({ "percent": 80 })),
    ];

    for (cmd_name, input) in &valid_device_commands {
        let exec = app
            .execute_command(
                &actor,
                make_command_request(Some(rid), cmd_name, input.clone()),
            )
            .await
            .unwrap_or_else(|e| panic!("expected {cmd_name} with {input} to succeed: {e}"));
        assert_eq!(exec.status, CommandStatus::Confirmed);
    }

    let dispatched = stub.take_recorded().await;
    assert_eq!(dispatched.len(), valid_device_commands.len());

    // launcher.upsert_app: both flat & nested payloads execute end-to-end through AppService
    // (Use relative URLs + explicit non-globe icon so favicon fetch makes zero external network calls.)
    let flat_exec = app
        .execute_command(
            &actor,
            make_command_request(
                None,
                "launcher.upsert_app",
                json!({
                    "id": "app-flat",
                    "name": "Router Admin",
                    "url": "/network",
                    "icon": { "kind": "emoji", "value": "🌐" }
                }),
            ),
        )
        .await
        .unwrap_or_else(|e| panic!("flat launcher.upsert_app failed: {e}"));
    assert_eq!(flat_exec.status, CommandStatus::Confirmed);

    let nested_exec = app
        .execute_command(
            &actor,
            make_command_request(
                None,
                "launcher.upsert_app",
                json!({
                    "app": {
                        "id": "app-nested",
                        "name": "Media Hub",
                        "url": "/media",
                        "icon": { "kind": "emoji", "value": "📺" }
                    }
                }),
            ),
        )
        .await
        .unwrap_or_else(|e| panic!("nested launcher.upsert_app failed: {e}"));
    assert_eq!(nested_exec.status, CommandStatus::Confirmed);

    let apps = app
        .list_launcher_apps(&actor, false)
        .await
        .unwrap_or_else(|e| panic!("list launcher apps: {e}"));
    assert!(
        apps.iter()
            .any(|a| a.id == "app-flat" && a.name == "Router Admin")
    );
    assert!(
        apps.iter()
            .any(|a| a.id == "app-nested" && a.name == "Media Hub")
    );
}

#[tokio::test]
async fn runtime_hub_emit_telemetry_canonicalizes_updates_counters_broadcasts_and_introspects() {
    let hub = RuntimeHub::new(128);
    let mut rx = hub.subscribe_signals();
    let res_id = Uuid::now_v7();
    let inst_id = IntegrationInstanceId::new();

    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(StubBusProvider::new("mqtt_bridge", vec![])));
    reg.register(Arc::new(WeatherProvider::new()));

    // Non-finite and empty metric samples are safely ignored
    hub.emit_telemetry(TelemetrySample::new(
        "mqtt_bridge",
        "watts",
        MetricValue::Number(f64::NAN),
    ));
    hub.emit_telemetry(TelemetrySample::new(
        "mqtt_bridge",
        "   ",
        MetricValue::Number(10.0),
    ));
    assert_eq!(hub.telemetry_stats().0, 0);

    // Single emit_telemetry canonicalizes "watts" -> "power_w"
    let s1 = TelemetrySample::new("mqtt_bridge", "watts", MetricValue::Number(245.5))
        .with_resource_id(res_id)
        .with_integration_instance_id(inst_id.as_uuid())
        .with_unit("W");
    hub.emit_telemetry(s1);

    // Batch emit_telemetry_batch canonicalizes "current_temp_f" -> "temp_f" and preserves canonical keys
    let s2 = TelemetrySample::new("ecobee", "current_temp_f", MetricValue::Number(69.2))
        .with_resource_id(res_id)
        .with_unit("°F");
    let s3 = TelemetrySample::new(
        "weather",
        metrics::OUTDOOR_TEMP_F,
        MetricValue::Number(54.8),
    )
    .with_unit("°F");
    hub.emit_telemetry_batch(vec![s2, s3]);

    let (total, _persisted, dropped) = hub.telemetry_stats();
    assert_eq!(total, 3);
    assert_eq!(dropped, 0);

    let mut broadcast_metrics = Vec::new();
    for _ in 0..3 {
        let sig = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .unwrap_or_else(|e| panic!("timed out waiting for RuntimeSignal::Telemetry: {e}"))
            .unwrap_or_else(|e| panic!("recv RuntimeSignal: {e}"));
        match sig {
            RuntimeSignal::Telemetry { sample, .. } => {
                broadcast_metrics.push((sample.metric, sample.value));
            }
            other => panic!("expected RuntimeSignal::Telemetry, got {other:?}"),
        }
    }
    assert_eq!(
        broadcast_metrics,
        vec![
            (metrics::POWER_W.to_string(), MetricValue::Number(245.5)),
            (metrics::TEMP_F.to_string(), MetricValue::Number(69.2)),
            (
                metrics::OUTDOOR_TEMP_F.to_string(),
                MetricValue::Number(54.8)
            ),
        ]
    );

    let topo = hub.architecture_snapshot(&reg, 42, 3).await;
    let telemetry_lane = topo
        .lanes
        .iter()
        .find(|l| l.lane_id == "telemetry")
        .unwrap_or_else(|| panic!("telemetry lane missing in architecture_snapshot"));
    assert_eq!(telemetry_lane.status, "flowing");
    assert_eq!(telemetry_lane.total_count, 3);
    assert_eq!(telemetry_lane.throughput_per_min, 3);

    let power_summary = telemetry_lane
        .active_metrics
        .iter()
        .find(|m| m.metric == metrics::POWER_W)
        .unwrap_or_else(|| panic!("power_w missing in active_metrics"));
    assert_eq!(power_summary.sample_count, 1);
    assert_eq!(power_summary.rate_per_min, 1);
    assert_eq!(power_summary.unit.as_deref(), Some("W"));
    assert_eq!(power_summary.latest_value, Some(MetricValue::Number(245.5)));

    let temp_summary = telemetry_lane
        .active_metrics
        .iter()
        .find(|m| m.metric == metrics::TEMP_F)
        .unwrap_or_else(|| panic!("temp_f missing in active_metrics"));
    assert_eq!(temp_summary.latest_value, Some(MetricValue::Number(69.2)));

    let mqtt_node = topo
        .providers
        .iter()
        .find(|p| p.provider_key == "mqtt_bridge")
        .unwrap_or_else(|| panic!("mqtt_bridge missing in architecture providers"));
    assert_eq!(mqtt_node.telemetry_samples_last_min, 1);
    assert!(mqtt_node.active_lanes.contains(&"telemetry".to_string()));
}

#[tokio::test]
async fn runtime_hub_lan_clients_deduplicates_without_raw_active_clients_scraping() {
    let hub = RuntimeHub::new(64);
    let inst_a = Uuid::now_v7();
    let inst_b = Uuid::now_v7();
    let older = Utc
        .with_ymd_and_hms(2026, 12, 14, 0, 0, 0)
        .single()
        .unwrap_or_else(|| panic!("valid timestamp"));
    let newer = Utc
        .with_ymd_and_hms(2026, 12, 14, 1, 0, 0)
        .single()
        .unwrap_or_else(|| panic!("valid timestamp"));

    hub.update_lan_clients(
        inst_a,
        vec![
            NormalizedLanClient {
                mac: "D0:73:D5:11:22:33".into(),
                ip: Some("192.168.20.15".into()),
                hostname: Some("kitchen-bulb".into()),
                vendor: Some("LIFX".into()),
                ssid: Some("IoT".into()),
                vlan_id: Some(20),
                vlan_name: Some("IoT".into()),
                rssi_dbm: Some(-54),
                wired: false,
                ap_or_switch_id: Some("ap-main".into()),
                last_seen: older,
                source_provider: "unifi_network".into(),
            },
            NormalizedLanClient {
                mac: "AA:BB:CC:DD:EE:01".into(),
                ip: Some("192.168.1.50".into()),
                hostname: Some("alpha-nas".into()),
                vendor: Some("TrueNAS".into()),
                ssid: None,
                vlan_id: Some(1),
                vlan_name: Some("Default".into()),
                rssi_dbm: None,
                wired: true,
                ap_or_switch_id: Some("sw-core".into()),
                last_seen: older,
                source_provider: "unifi_network".into(),
            },
        ],
    );

    // Second provider/instance reports same MAC with different separator and newer timestamp
    hub.update_lan_clients(
        inst_b,
        vec![NormalizedLanClient {
            mac: "d0-73-d5-11-22-33".into(),
            ip: Some("192.168.20.99".into()),
            hostname: Some("kitchen-bulb".into()),
            vendor: Some("LIFX".into()),
            ssid: Some("IoT".into()),
            vlan_id: Some(20),
            vlan_name: Some("IoT".into()),
            rssi_dbm: Some(-49),
            wired: false,
            ap_or_switch_id: Some("ap-loft".into()),
            last_seen: newer,
            source_provider: "alder_ridge_demo".into(),
        }],
    );

    let clients = hub.list_lan_clients();
    assert_eq!(clients.len(), 2);
    assert_eq!(clients[0].hostname.as_deref(), Some("alpha-nas"));
    assert_eq!(clients[1].hostname.as_deref(), Some("kitchen-bulb"));
    // Newer entry wins on MAC deduplication
    assert_eq!(clients[1].ip.as_deref(), Some("192.168.20.99"));
    assert_eq!(clients[1].source_provider, "alder_ridge_demo");

    let reg = IntegrationRegistry::new();
    let topo = hub.architecture_snapshot(&reg, 0, 0).await;
    let state_lane = topo
        .lanes
        .iter()
        .find(|l| l.lane_id == "state")
        .unwrap_or_else(|| panic!("state lane missing"));
    assert_eq!(state_lane.tracked_lan_clients, 2);

    hub.clear_lan_clients(inst_a);
    let remaining = hub.list_lan_clients();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].ip.as_deref(), Some("192.168.20.99"));
}

#[tokio::test]
async fn configure_lifx_and_hue_bulb_route_through_execute_command_with_audit_rows() {
    let lifx_stub = Arc::new(StubBusProvider::new(
        "lifx",
        vec![DiscoveredResource {
            external_id: "light:d073d5001122".into(),
            name: "Office LIFX".into(),
            kind: ResourceKind::Light,
            manufacturer: Some("LIFX".into()),
            model: Some("LIFX Color".into()),
            firmware_version: Some("3.90".into()),
            health: ResourceHealth::Healthy,
            default_apple_home_mode: AppleHomeMode::BridgedBySentinel,
            capabilities: vec![Capability::new(CapabilityKind::Switchable)],
            state: json!({ "on": true, "ip": "192.168.20.41" }),
            metadata: BTreeMap::from([("serial".into(), json!("d073d5001122"))]),
        }],
    ));
    let hue_stub = Arc::new(StubBusProvider::new(
        "philips_hue",
        vec![DiscoveredResource {
            external_id: "hue-light-1".into(),
            name: "Kitchen Hue".into(),
            kind: ResourceKind::Light,
            manufacturer: Some("Philips Hue".into()),
            model: Some("Hue Color".into()),
            firmware_version: Some("1.116.0".into()),
            health: ResourceHealth::Healthy,
            default_apple_home_mode: AppleHomeMode::NativeDirect,
            capabilities: vec![Capability::new(CapabilityKind::Switchable)],
            state: json!({ "on": true }),
            metadata: BTreeMap::new(),
        }],
    ));

    let mut reg = IntegrationRegistry::new();
    reg.register(lifx_stub.clone());
    reg.register(hue_stub.clone());
    let (_dir, app) = setup_app_with_registry(reg);
    let actor = ActorContext::system("test-lighting");

    let lifx_inst = app
        .create_integration(&actor, "lifx".into(), "LIFX".into(), true, json!({}))
        .await
        .unwrap_or_else(|e| panic!("create lifx integration: {e}"));
    let hue_inst = app
        .create_integration(
            &actor,
            "philips_hue".into(),
            "Philips Hue".into(),
            true,
            json!({ "host": "192.168.1.2", "api_key": "test" }),
        )
        .await
        .unwrap_or_else(|e| panic!("create hue integration: {e}"));

    let lifx_res = app
        .store()
        .list_resources_by_instance(lifx_inst.id)
        .await
        .unwrap_or_else(|e| panic!("list lifx resources: {e}"));
    let lifx_rid = lifx_res
        .first()
        .unwrap_or_else(|| panic!("expected lifx resource"))
        .id;

    let hue_res = app
        .store()
        .list_resources_by_instance(hue_inst.id)
        .await
        .unwrap_or_else(|e| panic!("list hue resources: {e}"));
    let hue_rid = hue_res
        .first()
        .unwrap_or_else(|| panic!("expected hue resource"))
        .id;

    // 1. LIFX identify + rename + room assignment + clear room
    app.configure_lifx_bulb(
        &actor,
        Some(lifx_rid),
        None,
        None,
        None,
        None,
        None,
        true,
        false,
    )
    .await
    .unwrap_or_else(|e| panic!("configure_lifx_bulb identify: {e}"));

    app.configure_lifx_bulb(
        &actor,
        Some(lifx_rid),
        None,
        None,
        Some("Studio LIFX".into()),
        Some("Studio".into()),
        None,
        false,
        false,
    )
    .await
    .unwrap_or_else(|e| panic!("configure_lifx_bulb rename+room: {e}"));

    app.configure_lifx_bulb(
        &actor,
        Some(lifx_rid),
        None,
        None,
        None,
        None,
        None,
        false,
        true,
    )
    .await
    .unwrap_or_else(|e| panic!("configure_lifx_bulb clear_room: {e}"));

    // 2. Hue identify + rename + room assignment + clear room
    app.configure_hue_bulb(&actor, hue_rid, None, None, true, false)
        .await
        .unwrap_or_else(|e| panic!("configure_hue_bulb identify: {e}"));

    app.configure_hue_bulb(
        &actor,
        hue_rid,
        Some("Island Pendant".into()),
        Some("Kitchen".into()),
        false,
        false,
    )
    .await
    .unwrap_or_else(|e| panic!("configure_hue_bulb rename+room: {e}"));

    app.configure_hue_bulb(&actor, hue_rid, None, None, false, true)
        .await
        .unwrap_or_else(|e| panic!("configure_hue_bulb clear_room: {e}"));

    let lifx_cmds = lifx_stub.take_recorded().await;
    assert_eq!(
        lifx_cmds
            .iter()
            .map(|c| c.command_name.as_str())
            .collect::<Vec<_>>(),
        vec![
            "light.identify",
            "light.set_label",
            "light.set_room",
            "light.set_room"
        ]
    );
    assert!(
        lifx_cmds
            .iter()
            .all(|c| c.external_id == "light:d073d5001122")
    );
    assert_eq!(lifx_cmds[1].input["name"], json!("Studio LIFX"));
    assert_eq!(lifx_cmds[2].input["room_name"], json!("Studio"));
    assert_eq!(lifx_cmds[3].input["clear_room"], json!(true));

    let hue_cmds = hue_stub.take_recorded().await;
    assert_eq!(
        hue_cmds
            .iter()
            .map(|c| c.command_name.as_str())
            .collect::<Vec<_>>(),
        vec![
            "light.identify",
            "light.set_label",
            "light.set_room",
            "light.set_room"
        ]
    );
    assert!(hue_cmds.iter().all(|c| c.external_id == "hue-light-1"));
    assert_eq!(hue_cmds[1].input["name"], json!("Island Pendant"));
    assert_eq!(hue_cmds[2].input["room_name"], json!("Kitchen"));
    assert_eq!(hue_cmds[3].input["clear_room"], json!(true));

    // AppService::execute_command persists command_executions asynchronously via tokio::spawn
    // when idempotency_key is None; poll briefly until all 8 rows land in SQLite.
    let mut executions = Vec::new();
    for _ in 0..50 {
        executions = app
            .list_command_executions(&actor, 50)
            .await
            .unwrap_or_else(|e| panic!("list_command_executions: {e}"));
        if executions.len() >= 8 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        executions.len(),
        8,
        "expected 8 command_executions audit rows (4 LIFX + 4 Hue)"
    );
    assert!(
        executions
            .iter()
            .all(|e| e.status == CommandStatus::Confirmed)
    );
    assert_eq!(
        executions
            .iter()
            .filter(|e| e.resource_id == Some(lifx_rid))
            .count(),
        4
    );
    assert_eq!(
        executions
            .iter()
            .filter(|e| e.resource_id == Some(hue_rid))
            .count(),
        4
    );
}

#[tokio::test]
async fn weather_provider_bootstraps_and_ingests_station_telemetry_and_supervisor_contract_holds() {
    // 1. Verify supervisor.rs matches "unifi_network" (not "unifi") and avoids raw active_clients/lifx_ip
    let supervisor_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or_else(|| panic!("crates dir"))
        .join("runtime/src/supervisor.rs");
    let supervisor_src = std::fs::read_to_string(&supervisor_path)
        .unwrap_or_else(|e| panic!("read supervisor.rs: {e}"));
    assert!(
        supervisor_src.contains("other.provider_key == \"unifi_network\""),
        "supervisor.rs must match provider_key == \"unifi_network\""
    );
    assert!(
        !supervisor_src.contains("other.provider_key == \"unifi\""),
        "supervisor.rs must not contain legacy provider_key == \"unifi\" bug"
    );
    assert!(
        !supervisor_src.contains("active_clients") && !supervisor_src.contains("lifx_ip"),
        "supervisor.rs must not scrape active_clients or lifx_ip"
    );

    // 2. Without WeatherProvider registered, ensure_default_weather_integration returns Ok(None)
    let (_dir_no_weather, app_no_weather) = setup_app_with_registry(IntegrationRegistry::new());
    let none_inst = app_no_weather
        .ensure_default_weather_integration()
        .await
        .unwrap_or_else(|e| panic!("ensure_default_weather_integration without provider: {e}"));
    assert!(none_inst.is_none());

    // 3. With WeatherProvider registered, ensure_default_weather_integration seeds an enabled
    //    default instance using home_location preference and is idempotent on subsequent calls.
    let mut reg = IntegrationRegistry::new();
    reg.register(Arc::new(WeatherProvider::new()));
    let (_dir, app) = setup_app_with_registry(reg);
    let actor = ActorContext::system("test-weather");

    app.store()
        .set_preference(
            "home_location".into(),
            json!({ "latitude": 47.6062, "longitude": -122.3321 }),
        )
        .await
        .unwrap_or_else(|e| panic!("set home_location pref: {e}"));

    let first = app
        .ensure_default_weather_integration()
        .await
        .unwrap_or_else(|e| panic!("bootstrap default weather integration: {e}"))
        .unwrap_or_else(|| panic!("expected weather instance to be created"));
    assert_eq!(first.provider_key, "weather");
    assert!(first.enabled);

    let (_, cfg) = app
        .store()
        .get_integration_decrypted_config(first.id)
        .await
        .unwrap_or_else(|e| panic!("get weather config: {e}"));
    assert_eq!(cfg["latitude"], json!(47.6062));
    assert_eq!(cfg["longitude"], json!(-122.3321));

    let second = app
        .ensure_default_weather_integration()
        .await
        .unwrap_or_else(|e| panic!("idempotent weather bootstrap: {e}"))
        .unwrap_or_else(|| panic!("expected existing weather instance"));
    assert_eq!(first.id, second.id);

    // 4. Weather AppService seam: local PWS ingest persists reading, emits TelemetrySamples,
    //    stores telemetry_points, and clear_station clears the persisted reading.
    let mut rx = app.runtime().subscribe_signals();
    let pws_payload = serde_json::to_vec(&json!({
        "station_name": "Backyard Tempest",
        "station_type": "Tempest",
        "temp_f": 61.4,
        "humidity_pct": 58.0,
        "pressure_inhg": 29.92,
        "wind_speed_mph": 6.5,
        "rain_rate_in": 0.02,
        "uv_index": 3.1
    }))
    .unwrap_or_else(|e| panic!("serialize pws payload: {e}"));

    let reading = app
        .weather_ingest_station(&actor, "application/json", &pws_payload)
        .await
        .unwrap_or_else(|e| panic!("weather_ingest_station failed: {e}"));
    assert_eq!(reading.station_name, "Backyard Tempest");
    assert_eq!(reading.temp_f, Some(61.4));
    assert!(app.runtime().telemetry_stats().0 > 0);

    let mut saw_outdoor_temp = false;
    while let Ok(Ok(sig)) = tokio::time::timeout(Duration::from_millis(50), rx.recv()).await {
        if let RuntimeSignal::Telemetry { sample, .. } = sig
            && sample.metric == metrics::OUTDOOR_TEMP_F
            && sample.value == MetricValue::Number(61.4)
        {
            saw_outdoor_temp = true;
            break;
        }
    }
    assert!(
        saw_outdoor_temp,
        "weather_ingest_station should broadcast outdoor_temp_f telemetry"
    );

    let series = app
        .store()
        .query_telemetry_series(TelemetrySeriesQuery {
            metric: Some(metrics::OUTDOOR_TEMP_F.to_string()),
            metrics: vec![],
            resource_id: None,
            asset_id: None,
            provider_key: Some("weather".to_string()),
            from: Utc::now() - chrono::Duration::hours(1),
            to: Utc::now() + chrono::Duration::minutes(5),
            resolution: Some("raw".to_string()),
            bucket_minutes: None,
            limit: Some(50),
        })
        .await
        .unwrap_or_else(|e| panic!("query weather telemetry_points: {e}"));
    assert!(
        series.iter().any(|p| p.value_num == Some(61.4)),
        "expected persisted outdoor_temp_f point in telemetry_points"
    );

    app.weather_clear_station(&actor)
        .await
        .unwrap_or_else(|e| panic!("weather_clear_station failed: {e}"));
    let cleared_pref = app
        .store()
        .get_preference(sentinel_integrations::LOCAL_STATION_PREF_KEY)
        .await
        .unwrap_or_else(|e| panic!("get cleared station pref: {e}"));
    assert!(
        matches!(cleared_pref, None | Some(Value::Null)),
        "expected station pref cleared to null, got {cleared_pref:?}"
    );
}
